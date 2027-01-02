# video-library-desktop v1.2

「我的影片整理库」Electron 桌面端壳，复用现有的 `video-library/pages/` 前端界面。

## v1.2 主要更新

- **本机直连媒体代理（解决 `502` 无法播放）**：`src/server.js` 直接接管 `/__vtb__/asset`，在本机完成 `m3u8` 改写（含 `#EXT-X-KEY`）、`Range / 206` 分片流式转发与 SSRF 防护，并自动替换注销旧的第三方代理 `sw.js`。
- **兼容渲染切换（防显卡驱动黑屏）**：顶部「视图 → 兼容渲染（修复黑屏并重启）」可一键切换 GPU 硬件加速（状态保存在用户目录 `render-prefs.json`），也支持 `--disable-gpu` 参数启动。
- **无黑框启动**：新增 `启动桌面版.vbs`（Windows 双击零 CMD 黑框）；`启动桌面版.bat` 已改为纯 ASCII + Windows `CRLF` 换行符，用于首次装依赖或排查报错。
- **修复 4 个 v1.1 稳定性问题**：
  1. `src/hidden-browser.js`：队列内 `retryDirect` 失败后二次检查冷却时间，防止并发 403 绕过冷却连续打开验证。
  2. `src/hidden-browser.js`：`dispose()` 退出人工验证等待循环时直接早退，不再写冷却或发送 `failed`。
  3. `src/cache.js`：`get()` 改为 5 秒节流写盘 + 退出时 `flush()`，避免每次命中同步重写/重命名 `index.json`。
  4. `src/preload.js`：「显示验证窗口」按钮处理返回值，无等待窗口时不再静默无响应。

## 使用方法

1. **先关闭旧的桌面版窗口**，用本压缩包里的 `desktop/` 覆盖原来的 `video-library/desktop/`。
2. 如果之前已经跑过 `npm install`（`node_modules\electron\dist\electron.exe` 已存在），无需重装依赖：
   - **Windows（无黑框）**：直接双击 **`启动桌面版.vbs`**。
   - **Windows（首次安装依赖或查看报错）**：双击 **`启动桌面版.bat`**。
   - **macOS**：首次运行前执行 `chmod +x 启动桌面版.command`，然后双击启动。
3. 如果某台电脑播放时依然出现「有声音、纯黑画面」，打开窗口顶部菜单 **「视图 → 兼容渲染（修复黑屏并重启）」**。

## 开发与测试命令

```bash
npm install   # 首次安装依赖（Node.js >= 20）
npm test      # 运行全部核心与桥接回归测试
npm start     # 开发模式启动
npm run dist:win    # 打包 Windows 安装包与便携版（彻底无黑框）
npm run dist:mac    # 打包 macOS
npm run dist:linux  # 打包 Linux
```

## 目录结构

```text
desktop/
├─ ARCHITECTURE.md        # 架构与复查说明
├─ README.md              # v1.2 使用与更新说明
├─ package.json           # Electron 与 electron-builder 配置
├─ 启动桌面版.vbs          # Windows 无黑框启动器（UTF-16LE BOM）
├─ 启动桌面版.bat          # Windows 首次安装/排查启动器（CRLF）
├─ 启动桌面版.command      # macOS 启动器
├─ src/
│  ├─ config.js           # 白名单、固定端口 8791、超时、冷却与缓存 TTL
│  ├─ security.js         # URL 白名单校验、挑战页识别、HTML 校验
│  ├─ cache.js            # 分层磁盘 LRU 缓存（节流落盘 + flush）
│  ├─ server.js           # 127.0.0.1 静态服务 + /__vtb__/asset 本机代理 + 自注销 sw.js
│  ├─ hidden-browser.js   # 单隐藏窗口串行抓取桥 + 队列二次冷却检查
│  ├─ preload.js          # VTB_HOST 与 __vtbBridge 兼容桥
│  └─ main.js             # 主进程、兼容渲染切换、单实例锁与优雅退出
└─ test/
   ├─ core.test.js        # security / cache / server / proxy / SSRF 测试
   └─ bridge.test.js      # hidden-browser 桥接与并发冷却回归测试
```
