# video-library-desktop（桌面版）

「我的影片整理库」的 Electron 桌面端：把 `../pages/` 的前端界面装进本地壳里，用**固定 origin + 单实例隐藏窗口 + 统一 Session + 分层磁盘缓存**替代浏览器里频繁弹标签页的用户脚本桥。这份代码是本仓库现在的**主入口**，网页版（GitHub Pages）只作为界面资源与备用入口保留。

## 直接运行（下载 zip 的用户看这里）

1. 安装 **Node.js ≥ 20**（<https://nodejs.org/>），安装时勾上 npm。
2. 解压 `video-library-desktop-v1.1.zip`，保持目录结构不变（`video-library/desktop` 与 `video-library/pages` 必须同级）。
3. Windows 双击 **`启动桌面版.bat`**；macOS / Linux 双击或运行 **`启动桌面版.command`**（Linux 也可 `sh 启动桌面版.command`）。
   - 首次运行会自动 `npm install`（需联网下载 Electron，约 1–3 分钟），之后直接启动。
   - 端口固定为 `127.0.0.1:8791`。被占用时会明确报错并退出，不会偷偷换端口 —— 因为端口属于 origin，换端口等于换一套片库数据。确需改端口用环境变量 `VTB_DESKTOP_PORT`（旧数据不会自动迁移）。

等价的手动方式：

```bash
cd video-library/desktop
npm install
npm start          # 开发运行
npm test           # 不依赖 Electron 的两组核心单测
npm run dist:win   # Windows NSIS + Portable
npm run dist:mac   # macOS DMG + ZIP
npm run dist:linux # Linux AppImage
```

> 本仓库的 CI/沙箱里下载不到 Electron 二进制，无法替你生成 `.exe/.dmg/.AppImage`；上面 `npm run dist:*` 在你自己的电脑上执行即可产出安装包。zip 里是修好 BUG、可直接运行的源码 + 一键启动脚本。

## 目录结构

```text
video-library/
├─ pages/                    # 桌面版实际加载的前端界面（必须保留）
└─ desktop/
   ├─ ARCHITECTURE.md        # 方案、状态机、已知限制与复查清单
   ├─ 启动桌面版.bat / .command # 一键启动（自动装依赖）
   ├─ package.json           # Electron 45 / electron-builder 26 配置
   ├─ src/
   │  ├─ config.js           # 白名单、固定端口、超时、冷却、缓存 TTL
   │  ├─ security.js         # URL 白名单、挑战页识别、按字节截断
   │  ├─ cache.js            # 分层磁盘 LRU（索引原子写 + 孤儿清理）
   │  ├─ server.js           # 仅 127.0.0.1 的静态服务
   │  ├─ hidden-browser.js   # 直连优先 + 唯一隐藏窗口串行加载 + 按需显示兜底
   │  ├─ preload.js          # 安全桥：VTB_HOST 与 __vtbBridge 兼容层
   │  └─ main.js             # 主进程入口、单实例锁、IPC 路由与优雅退出
   └─ test/
      ├─ core.test.js        # security / cache / server
      └─ bridge.test.js      # 用假 electron 模块跑 hidden-browser 真源码
```

## 与网页版的关系（重要）

桌面版**不是**另写一套界面：`src/server.js` 把 `../pages/` 托管在 `http://127.0.0.1:8791/`，主窗口用 `preload.js` 伪装成原来的 `__vtbBridge`（`pong / req / res / status / sync`），因此 `pages/app.js` 一行都不用改，Service Worker、Cache API、localStorage、HLS 播放照常工作。所以 `pages/` 不能删；"移除网页版"指的是不再把 GitHub Pages 当主入口，桌面版也不需要 `video-toolbox.user.js` 的抓取桥。

桌面版 v1.1 的抓取由主进程完成（同分区 `session.fetch` 直连 → 唯一隐藏窗口 → 用户点「显示验证窗口」兜底），Google Drive OAuth 同步暂未接入（`kind:'sync'` 返回 `unsupported`），数据存本地；HLS 分片仍走 `pages/sw.js` 的代理模板，后续可在主进程加本地 `__vtb__/asset` 路由彻底去掉第三方代理。

## v1.1 修复清单（对照试做版核真后）

| 级别 | 修了什么 |
|---|---|
| P0 | 固定端口 8791（原来端口 0 → 每次启动 origin 变化，片库/进度/设置/分片缓存全丢）；被占用明确报错而非偷换端口 |
| P0 | 关主窗口主动 `shutdown()` + `app.quit()`（原来隐藏窗口 `close` 永远 `preventDefault`，`window-all-closed` 不触发，进程常驻） |
| P0 | 统一默认 Session（原 `persist:vtb` 分区下 `ses.fetch` 读不到隐藏窗口的 clearance Cookie，electron/electron#44456）；Electron 升到 45.8.3 / builder 26.18.0 |
| P1 | `decodeURIComponent` 加 try/catch（畸形路径曾直接抛 `URIError` 崩掉主进程）；EADDRINUSE 可读报错 + 弹错误框 |
| P1 | `task.finally` 改成 `then(cleanup, cleanup)`（每次抓取失败都留一条 unhandledRejection）；移除死代码 `_verifyResolvers` |
| P1 | 加载竞态定时器的清理 + `webContents.stop()`；加载异常也进冷却并发 `failed`；人工验证每 20 秒发 `verifying` 续期，`MANUAL_VERIFY_WAIT_MS` 与 app.js 的 90 秒桥超时对齐 |
| P1 | 缓存 `lastAccessAt` 落盘、断电孤儿文件清理、写缓存失败不再把已抓到的页面变成失败；目录/详情/播放 TTL 收紧到 5/30/5 分钟 |
| P2 | `clipHtml` 按字节截断；静态资源 `no-cache`；`showVerifyWindow` 只在真的等待验证时可显示；`sync` 返回 `unsupported`；新增 `bridge.test.js` 与 `.gitignore` |

详见 `ARCHITECTURE.md` 的复查清单。
