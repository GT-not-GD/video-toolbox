# 我的影片整理库桌面端（方案与架构说明）

本方案用于将现有的 `video-library/pages/` 静态前端封装为独立桌面端应用（Windows / macOS / Linux），解决「不停弹网页标签页」「不想电脑常开」「平时不希望看到验证弹窗」三个问题，同时为后续 Android 端（Capacitor）保留统一接口。

## 1. 背景与现有痛点（基于源码 `video-toolbox.user.js` 模块 Q）

1. **验证完 4 秒就关闭标签页**（`KEEPALIVE_IDLE_MS = 4000`），导致稍后翻页/切集/测线需要反复重开。
2. **关闭后未清理心跳**（`PEER_TTL = 90000`），导致 90 秒内请求先空等 8 秒超时，再触发 `autoTab()` 重开新页。
3. **跨页防重失效 + 冷却过短**（`warmups` 仅存在于单页内存、`AUTOTAB_GAP = 5000`）。
4. **`drainJobs()` 缺少在途去重**，1 秒轮询可能重复发起同一 `jobId`。
5. **云端 VPS 不可行**：已知目标站 WAF 拦截机房 IP。

## 2. 核心架构（零改动复用现有前端）

```text
[ 主窗口 BrowserWindow ]  <-- 加载 127.0.0.1 本地托管的 video-library/pages/
        |
        |  preload.js（contextIsolation + sandbox）
        |  ├─ 暴露 window.VTB_HOST（面向未来 Android Capacitor 等端）
        |  └─ 兼容现有 window.postMessage({ __vtbBridge: 1 }) 协议
        v
[ 主进程 IPC 路由 (src/main.js) ]
        |
        ├─ HtmlCache (src/cache.js)              --> 分层磁盘 LRU 缓存（重启保留）
        └─ HiddenBrowserBridge (src/hidden-browser.js)
                ├─ 第 1 层：默认 Session.fetch 直连（零渲染开销、复用 Cookie）
                ├─ 第 2 层：唯一常驻隐藏 BrowserWindow({ show: false }) 串行加载
                └─ 第 3 层：静默等待超时后发 need_manual 提示，仅用户点击时临时 show()
```

### 为什么选 Electron 而不是 Tauri？
- Electron 自带完整 Chromium 与统一的 `session.fromPartition('')` 默认会话 API，隐藏窗口、Cookie 共享、`net/session.fetch` 与 `Service Worker` 在 Windows / macOS / Linux 行为一致。
- Tauri 依赖系统 WebView（WebView2 / WKWebView），在隐藏窗口会话复用和脚本行为上差异较大，且当前前端重度依赖 Chromium 行为。

### 为什么用 `127.0.0.1` 静态服务而不是 `file://`？
- `video-library/pages/sw.js`（Service Worker）、ES Modules、`Cache API`、`IndexedDB` 与 `crypto.subtle` 在 `http://127.0.0.1:8791/`（安全上下文）下才能完整工作。**端口必须固定**：端口属于 origin，随机端口会让每次启动都变成新站点，localStorage / Cache API / Service Worker 里的数据全部丢失；被占用时明确报错，不偷偷换端口。

## 3. 抓取状态机与“零弹窗”策略

1. **缓存命中**：目录 5 分钟、详情/选集 30 分钟、播放页 5 分钟；命中直接返回（收紧过，避免新剧集半天看不到、防盗链 m3u8 复用过期）。
2. **并发去重**：相同 URL 的在途请求合并为同一个 Promise（`_inFlightByUrl`）。
3. **直连优先**：使用与主窗口、隐藏窗口相同的**默认 Session** 发起 `fetch`，成功即写缓存返回，**不启动隐藏窗口**。
4. **隐藏窗口静默处理**：仅当直连返回 403/503 或命中挑战页特征时，才入串行队列（`_queue`），交给**唯一一个** `show: false` 的工作窗口加载，并静默轮询 `SILENT_VERIFY_WAIT_MS`（默认 25 秒）；加载超时会 `webContents.stop()` 并清理定时器，避免与队列下一项导航互相打断。
5. **人工兜底（不强行弹窗）**：如果 25 秒后仍停留在需要人工操作的验证页，应用**不会自己弹窗**，只在右上角显示一条极简提示栏「显示验证窗口」。用户点击后才 `win.show()`；等待期间每 20 秒补发一次 `verifying` 给页面续期桥超时，一旦检测到真实 DOM 就绪，立刻自动 `win.hide()` 并把焦点还给主窗口。人工验证窗口上限 90 秒，与 `pages/app.js` 的 `BRIDGE_VERIFY_TIMEOUT` 对齐。
6. **失败退避冷却**：失败后按 `30s → 60s → 120s` 冷却，避免无限重试。

## 4. 安全边界与配置

- **域名白名单**：仅允许 `gqc2.top` 与 `ncat*.(com|app)`，拒绝内网地址、`file://` 与任意域名。
- **渲染进程隔离**：主窗口和隐藏工作窗口均开启 `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`。
- **防弹窗逃逸**：两个窗口的 `setWindowOpenHandler` 均拒绝在 App 内开新窗口（主窗口外链转系统浏览器，隐藏窗口直接拦截）。
- **防路径穿越**：`src/server.js` 严格校验解析路径必须位于 `PAGES_DIR` 内。
- **随开随关**：隐藏窗口的 `close` 事件会 `preventDefault()`，所以 `window-all-closed` 不会自己触发；主窗口 `closed` 时主动 `shutdown()`（销毁隐藏窗口、关静态服务）再 `app.quit()`，确保不驻留后台。

## 5. 已知限制与后续演进（供复查 AI 重点检查）

1. **打包路径已兼容**：`src/main.js` 已处理 `app.isPackaged ? path.join(process.resourcesPath, 'pages') : config.PAGES_DIR`，开发模式直接托管 `../pages`，打包后读 `extraResources` 中的 `pages/`。
2. **Google Drive OAuth 同步**：本包对 `kind: 'sync'` 返回明确的 `unsupported` 提示，本地功能不受影响；后续可在主进程接入 loopback OAuth 回调。
3. **HLS 分片代理（v1.3 已落地）**：`src/server.js` 直接接管 `/__vtb__/asset`，在本机完成 m3u8 改写（含 `#EXT-X-KEY`）、`Range`/`206` 流式转发、Referer 透传与逐跳 SSRF 防护；`/sw.js` 被替换成不注册 `fetch` 监听的空直通 Service Worker。所以桌面端**既不用第三方公共 CORS 代理，也不依赖用户的 Workers 代理**——桌面版没有 GitHub Pages 的跨域限制，本机直连更快也不吃 Worker 配额。用户的 `https://vtb-proxy.mairiji.workers.dev/proxy?url={url}&referer={referer}` 仍是 Pages 网页版默认模板，并作为「SW 未接管且直连分片被 CORS 拦下」时的唯一兜底；已确认全 403/404 的公共代理（allorigins / corsproxy.io / codetabs）不再列入任何默认模板。
4. **验证检测启发式**：`src/security.js` 的 `CHALLENGE_RE` 仅做基础关键词匹配，若目标站更换挑战页文案，需补充匹配规则。
5. **Android 端扩展**：未来 Android 端只需用 Capacitor 打包同一份 `pages/`，在原生 Kotlin 插件里实现 `window.VTB_HOST` 同名接口（持有一个离屏 `WebView`），前端代码无需重写。

## 6. 建议另一个 AI 重点复查的点

- `src/hidden-browser.js` 中 `win.loadURL` 重定向中断与轮询退出条件是否存在竞态或内存泄漏。
- `src/preload.js` 与 `video-library/pages/app.js` 现有 `__vtbBridge` 消息格式（`pong` / `req` / `res` / `status` / `sync`）是否完全对齐。
- `app.isPackaged` 下的 `PAGES_DIR` 解析与 `electron-builder` 资源路径配置。
- `src/cache.js` 在异常断电或并发写入时的索引原子性与清理策略。


## 7. v1.1 复查清单（试做版里发现并已修掉）

| 复查点 | 结论 |
|---|---|
| `src/hidden-browser.js` 的 `win.loadURL` 重定向中断与轮询退出条件竞态/泄漏 | 已修：race 定时器 `clearTimeout`、异常导航 `webContents.stop()`、加载失败也记录冷却并发 `failed`、`_verifyResolvers` 死代码删除、`task.then(cleanup, cleanup)` 消除 unhandledRejection |
| `src/preload.js` 与 `pages/app.js` 的 `__vtbBridge` 格式 | 已核对：`pong{version}` / `req{id,url,referer}` / `res{id,ok,text|error}` / `status{phase,origin}` / `syncres{id,ok,error}` 全部对齐；`need_manual` 映射 `verifying`，`window-all-closed`/`VTB_HOST` 的坑见 README |
| `app.isPackaged` 下的 `PAGES_DIR` 与 electron-builder 资源路径 | 已核对：`process.resourcesPath/pages` 与 `extraResources: ../pages → pages` 一致；`pages/vendor/hls.min.js` 在 Git 中，打包后播放器可用 |
| `src/cache.js` 断电/并发写入的索引原子性与清理 | 已修：tmp+rename 原子索引仍在，另补 `lastAccessAt` 落盘、启动时清无索引孤儿 `.html`、写文件失败不影响抓取结果 |
| origin 稳定性 / 关窗退出 / Session Cookie 分区 | 已修：固定 8791、主窗口 closed 主动 shutdown+quit、统一默认 Session；Electron 升到 45.8.3 |

**仍需真机验证**（本环境无 Chromium/Electron 二进制）：`sandbox:true` 隔离世界里 `window.postMessage` 后 `ev.source === window` 是否成立（`pages/app.js` 第 70 行硬校验）、`session.fetch` 的 Cookie 行为、`Service-Worker-Allowed` 与 `127.0.0.1` 安全上下文下 SW 接管、打包后 asar 内 preload 路径。
