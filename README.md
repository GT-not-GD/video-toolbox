# 视频工具箱

单文件 Tampermonkey 用户脚本，安装一个脚本即可使用；连接 Google Drive 不需要自己创建 Google Cloud 项目或填 API Key。

## 安装

1. 安装并启用 [Tampermonkey](https://www.tampermonkey.net/)。
2. 点击 **[安装视频工具箱](https://raw.githubusercontent.com/GT-not-GD/video-toolbox/refs/heads/main/video-toolbox.user.js)**（也可先[查看源码](./video-toolbox.user.js)）。
3. 已安装过请覆盖更新，不要同时启用两个版本。脚本会按 `@version` 自动检查更新；是否生效看设置抽屉「诊断」里的脚本版本。

## 使用

页面右侧边缘的小圆球是入口：鼠标靠近时滑出（可上下拖动，位置按站点记住），点击打开设置抽屉。默认只显示当前网页可用的功能图标，顶部「显示全部功能」可查看全部。

## 功能

- **通用**：画面缩放/旋转/翻转、屏幕常亮、悬停自动滚屏、回顶/回底、HLS 音频修复；Arena AI 页面自动点「继续工作」及 txt.jpg 快捷上传。
- **YouTube**：原声音轨、去广告、「影院模式 = 网页全屏」、首页过滤（看过的、会员专享、会员推广区、「游戏大本营」游戏架与侧栏入口）。
- **Google 搜索**：结果无限翻页；搜索屏蔽（兼容 uBlacklist 规则，支持预览与逐条解除）。
- **共青春影院 / 网飞猫**：影片黑名单、影片列表自动翻页、跨站观看进度、列表卡片集数徽章，以及各站页面整理（导航与悬浮元素清理、共青春播放页影院模式等）。功能按站点生效；嘀嗒影视（didahd）与电影人生（dyrs）的代码、站点识别、Drive 分池标签和文档已全部删除。
- **影片整理库抓取桥与云端同步**：v3.35.45 起（v3.35.46 加固抓取、v3.35.47 自动关闭验证标签页、v3.35.48 等验证真正完成、v3.35.49 同域名验证单飞与快起播），脚本在 [Pages 版影片整理库](https://gt-not-gd.github.io/video-toolbox/video-library/pages/) 上替页面取两个影片站的 HTML（浏览器出口 + 站点 cookie），必要时由同站标签页回传 DOM 或接力，仍不通就后台开真实标签页让浏览器完成验证；v3.35.46 会把 Cloudflare 验证页判为无效内容、放宽后台标签页等待并缩短重开间隔；v3.35.47 在验证完成或失败后自动关掉自己开的后台标签页，避免留下验证页；v3.35.48 只在站点 DOM 真的出现（`htmlLike()`）后才写心跳/接任务，把验证等待放宽到 45 秒并重试接力，验证页不再被提前关掉（背景标签页会被浏览器限速），同域名已有验证页时后续请求等它就绪后用自己的 URL 接力，不串页；v3.35.49 让同域名并发共用一次验证、合并重复抓取、桥失败即报错不再喷公共代理 404，并让选集立刻起播（线路测速改后台）；并复用同一次 Google 授权，把影片黑名单（两端共用 v1 池操作日志）、观看进度与整理库快照双向同步到 Drive，取代「导出 / 恢复」。抓取只允许两站域名，同步只认白名单命令；Pages 版还有按 MB 可调的分片预缓冲（默认 300 MB），本集缓存完自动接下一集做无缝连播并在播放器显示缓存进度；「代理设置」里有同步信息（上次状态、摘要、失败原因），规范摘要稳定后两端一致时不再重复写 Drive，见 [video-library/pages/README.md](./video-library/pages/README.md)。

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
