# 视频工具箱

单文件 Tampermonkey 用户脚本，安装一个脚本即可使用；连接 Google Drive 不需要自己创建 Google Cloud 项目或填 API Key。

## 安装

1. 安装并启用 [Tampermonkey](https://www.tampermonkey.net/)。
2. 点击 **[安装视频工具箱](https://raw.githubusercontent.com/GT-not-GD/video-toolbox/refs/heads/main/video-toolbox.user.js)**（也可先[查看源码](./video-toolbox.user.js)）。
3. 已安装过请覆盖更新，不要同时启用两个版本。脚本会按 `@version` 自动检查更新；是否生效看设置抽屉「诊断」里的脚本版本。

## 桌面版影片整理库（当前主入口：免安装 EXE）

**直接下载 [VideoLibrary-1.3.0-portable.exe](https://github.com/GT-not-GD/video-toolbox/releases/download/desktop-v1.3-exe/VideoLibrary-1.3.0-portable.exe) 双击运行即可**（约 106 MB，来自 [Release desktop-v1.3-exe](https://github.com/GT-not-GD/video-toolbox/releases/tag/desktop-v1.3-exe)）。**不需要安装 Node.js、npm、Electron，也不需要配置环境变量或端口**：Electron 运行时与前端界面都已打进这个单文件便携版，由 [Windows 打包工作流](./.github/workflows/build-windows-exe.yml) 在 GitHub Actions 的 Windows 构建机上自动产出。Windows 首次运行若出现 SmartScreen「未知发布者」，点「更多信息 → 仍要运行」（未做代码签名，属正常）。

桌面端把 `video-library/pages/` 前端装进 Electron 壳，用单一隐藏窗口完成站点验证与抓取，片库/进度/设置/分片缓存都保存在本机固定 origin（`127.0.0.1:8791`），关窗即退出、不留后台进程；v1.3 还带本机直连媒体代理（`desktop/src/server.js` 接管 `/__vtb__/asset`，不依赖第三方 CORS 代理，也不经过自建 Worker；因此桌面版「代理设置」里的主模板对播放不生效）与「视图 → 兼容渲染」黑屏修复开关。自建 Worker 模板 `https://vtb-proxy.mairiji.workers.dev/proxy?url={url}&referer={referer}` 仍是 Pages 网页版的默认代理、以及「SW 未接管且直连分片被 CORS 拦下」时唯一的兜底；已实测全 403/404 的公共代理（allorigins / corsproxy.io / codetabs）不再列入任何默认模板。源码与开发说明见 [video-library/desktop/README.md](./video-library/desktop/README.md)，"源码 + 启动脚本" 形态的旧包 `video-library-desktop-v1.1.zip` 需要 Node.js ≥ 20，仅保留作开发/备用入口。

`video-library/pages/` 与 GitHub Pages 网页版**保留为桌面版的界面资源与备用入口**（桌面版本质就是它的本地壳，删掉就跑不起来），`video-toolbox.user.js` 的抓取桥只在继续用网页版时才需要。桌面端 v1.1 未接入 Google Drive OAuth，数据存本地。

## 使用

页面右侧边缘的小圆球是入口：鼠标靠近时滑出（可上下拖动，位置按站点记住），点击打开设置抽屉。默认只显示当前网页可用的功能图标，顶部「显示全部功能」可查看全部。

## 功能

- **通用**：画面缩放/旋转/翻转、屏幕常亮、悬停自动滚屏、回顶/回底、HLS 音频修复；Arena AI 页面自动点「继续工作」及 txt.jpg 快捷上传。
- **YouTube**：原声音轨、去广告、「影院模式 = 网页全屏」、首页过滤（看过的、会员专享、会员推广区、「游戏大本营」游戏架与侧栏入口）。
- **Google 搜索**：结果无限翻页；搜索屏蔽（兼容 uBlacklist 规则，支持预览与逐条解除）。
- **共青春影院 / 网飞猫**：影片黑名单、影片列表自动翻页、跨站观看进度、列表卡片集数徽章，以及各站页面整理（导航与悬浮元素清理、共青春播放页影院模式等）。功能按站点生效；嘀嗒影视（didahd）与电影人生（dyrs）的代码、站点识别、Drive 分池标签和文档已全部删除。
- **影片整理库抓取桥与云端同步**：v3.35.45 起（v3.35.46 加固抓取、v3.35.47 自动关闭验证标签页、v3.35.48 等验证真正完成、v3.35.49 同域名验证单飞与快起播、v3.35.50 验证完成自动重试、v3.35.51 验证标签页等全部请求测完才关），脚本在 [Pages 版影片整理库](https://gt-not-gd.github.io/video-toolbox/video-library/pages/) 上替页面取两个影片站的 HTML（浏览器出口 + 站点 cookie），必要时由同站标签页回传 DOM 或接力，仍不通就后台开真实标签页让浏览器完成验证；v3.35.46 会把 Cloudflare 验证页判为无效内容、放宽后台标签页等待并缩短重开间隔；v3.35.47 在验证完成或失败后自动关掉自己开的后台标签页，避免留下验证页；v3.35.48 只在站点 DOM 真的出现（`htmlLike()`）后才写心跳/接任务，把验证等待放宽到 45 秒并重试接力，验证页不再被提前关掉（背景标签页会被浏览器限速），同域名已有验证页时后续请求等它就绪后用自己的 URL 接力，不串页；v3.35.49 让同域名并发共用一次验证、合并重复抓取、桥失败即报错不再喷公共代理 404，并让选集立刻起播（线路测速改后台）；v3.35.50 脚本会在验证开始/完成时通知页面，页面延长在途请求超时并自动重试目录或同一集，不用刷新或再点一次；v3.35.51 起首屏目录在验证期间按间隔自动重拉（ready 状态丢了也能恢复），验证标签页会等所有线路/目录请求都回包、队列清空后再关，线路测试期间页面给足 90 秒桥超时、探活与代理同为 8 秒，不再「测源测一半就全失败」；并复用同一次 Google 授权，把影片黑名单（两端共用 v1 池操作日志）、观看进度与整理库快照双向同步到 Drive，取代「导出 / 恢复」。抓取只允许两站域名，同步只认白名单命令；Pages 版还有按 MB 可调的分片预缓冲（默认 300 MB），本集缓存完自动接下一集做无缝连播、缓存进度与「已缓冲完哪几集」收进「选集」抽屉，换源已移出选集抽屉、改成播放器内可一览全部线路的独立面板（附分辨率/广告简介，每条线路可直接标记广告）；线路测试覆盖全部线路、广告标记只降优先度、仍是备选、桥/验证抖动不再误报解析失败，验证通过后自动重测并重试起播；卡片与详情按同一份观看进度对齐，换源面板内可直接「测试所有源信息」；「整合线路 · 测速选最佳 / 重新解析选集 / 诊断 / 删除」都搬进播放器换源面板操作，播放器只留逐行广告标记并去掉控制条蓝色线路徽标；广告线路只软扣分仍是备选，播放出错会自动解析并改试本集其它线路；顶部与播放器内有状态条写明当前阶段、`n/N` 进度与已进行秒数（播放器内平时收起、鼠标靠近顶部才出现），实际起播会实测画质/耗时并写回线路信息；片中插播广告可标记起止自动快进，换源面板的「标记画面广告」专指快进不了的赌博横幅等，另有「下载影片」把缓存打包成可剪辑文件，发现页一次加载 10 页、滚过本批 5 页再加载下一批 10 页且即使站方没写「下页」也按 URL 规则续页，详情页按 id 过滤相关推荐避免不同剧串戏，代理设置里可导出诊断日志（只在本机、不上传）；下方会闪一下的状态横条已删、短提示并入顶部状态条，验证过但清单没写分辨率时不再谎称「画质未验证」；Service Worker 未接管时预缓冲与「下载影片」改用直连地址（CORS 拦下再走代理模板），换源面板用中性类名与「已列出 N/N 行」保证 6 条线路都看得见；「代理设置」里有同步信息（上次状态、摘要、失败原因），规范摘要稳定后两端一致时不再重复写 Drive，第二十五轮再按 BUG 修复清单核对基线后落地 17 项：云端拉取不再丢本机进度、接力请求不再每秒重复轰炸站点、共青春影院详情链接改回 `/neirong/`、筛选标签/页码/片名解析不再串台、`pages/worker.js` 补齐私网地址与 302 逐跳 SSRF 校验、预缓冲与 SW 预算/统计/Range 口径统一、异常路径不再拖垮本地服务，并新增第 26 组防回归单测；清单中「下载影片按错集打包」一条在当前基线已不成立，见 [video-library/pages/README.md](./video-library/pages/README.md)。

## 云端备份

设置抽屉最后一行「云端备份」→「连接 Google」，用自己账号授权一次，同一浏览器的所有网站共用；令牌到期会自动静默续期。可备份黑名单（按站点分池）、搜索屏蔽规则、观看进度与 Pages 影片整理库，同步时合并快照并只保留最新一份。

隐私：只申请 `drive.file` 权限，令牌存在脚本管理器存储里、不传给视频网站；本地黑名单存在视频网站存储中，不要当作保密数据。「断开本次连接」不撤销 Google 账号授权。建议先导出本地副本，并确认用途符合 [Google Drive API 条款](https://developers.google.com/workspace/drive/api/terms)（备份内容需 Google 事先明确书面同意）。

## 开发者配置

在 Google Cloud 启用 Drive API，配置已获授权的 JavaScript 来源 `https://gt-not-gd.github.io` 与重定向 URI `https://gt-not-gd.github.io/video-toolbox/callback.html`（须与脚本一致）；OAuth 应用处于测试状态时需加入测试用户。不要提交客户端密钥、令牌或密码。

## 仓库文件

- `video-toolbox.user.js`：用户脚本本体
- `callback.html`：OAuth 回调页
- `video-library/`：影片整理库（本机 Node 版 + Pages 静态版）
- `README.md`：本说明
