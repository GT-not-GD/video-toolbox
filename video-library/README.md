# 我的影片整理库

把共青春影院、网飞猫的片单与播放地址抓到本机，合到一个片库里整理和观看。不用再逐个网站翻页。只在本机监听，数据落本地 JSON，抓取到的播放地址不上传、不共享。

另有 **[pages/](pages/README.md)** 静态版，可发到 GitHub Pages（`https://gt-not-gd.github.io/video-toolbox/video-library/pages/`）：打开即内置的共青春影院频道目录（无需粘链接），抓取优先走视频工具箱 v3.35.51+ 的用户脚本桥（浏览器出口 + 站点 cookie），播放由 Service Worker 改写 m3u8、CDN 域名走代理模板；数据存 localStorage，并由同一条桥把影片黑名单（共青春影院 v1 池操作日志，两端一份数据）、观看进度与整理库双向同步到 Google Drive（不再有导出 / 恢复）；播放地址按真实分片字节严格探活、播放器一点进去就是网页全屏，分片预缓冲上限可调（默认 300 MB）且本集缓存完自动接下一集做无缝连播、进度常显，「继续观看」只落在下方卡片且只在本页起播，发现/片库都有无限翻页（站方没写「下页」也按 URL 规则续页）与「暂时恢复屏蔽」，播放器内的换源改成独立面板可一览全部线路并逐条标记广告，线路评估会测全部线路且把广告标记当硬排除（验证/桥抖动不误报解析失败，ready 后自动重测与重跑起播），换源面板内可一键「测试所有源信息」，整合线路/重新解析选集/诊断/删除也都搬进播放器内操作，广告标记只留逐行按钮且控制条不再有蓝色线路徽标；广告线路只降优先度仍是备选，播放出错自动改试本集其它线路，卡片与详情按同一份观看进度对齐（不再「卡片第12集、进去第5集」），详情页按 id 过滤相关推荐、选集/线路/缓存/进度不再混入另一部剧；首次进场遇到浏览器验证时目录会自动重拉到出现卡片（不用点刷新），脚本 v3.35.51 起验证标签页会等全部源测完才关、线路测试也不再被短超时掐断。共青春影院的 WAF 挡机房 IP，云代理取不到它的 HTML；`pages/worker.js` 只用于播放链路。改过 `lib/*.mjs` 后跑 `node tools/build-pages.mjs` 同步静态版的共享模块。

**组成**：`server.mjs`（Node HTTP 服务 + 抓取/代理）、`lib/sites.mjs`（两站 URL 规则）、`lib/extract.mjs`（页面解析）、`lib/importer.mjs`（导入流程）、`lib/store.mjs`（片库与进度）、`lib/playlist.mjs`（HLS 改写）、`lib/fetch.mjs`（带边界的 HTTP 客户端）、`public/`（单页界面）、`test/run.mjs`（9 组测试）。

## 1. 启动

**环境**：Node.js ≥ 20（开发用 22.22.3）、npm ≥ 10、`hls.js` 1.7.4（npm 装，vendor 路由从 `node_modules/hls.js/dist/hls.min.js` 读）。

1. 进目录：`cd video-library`
2. 装依赖：`npm install`
3. 跑测试：`npm test` → 检查输出 `# pass 10`、`# fail 0`，以及 `端到端通过：详情导入 → 选集解析 → m3u8 改写 → 分片转发 → 封面 → 进度 → 列表翻页 → 导出恢复`。`test/integration.mjs` 会起一个本地假上游（形状照两站模板），把整条链路真跑一遍。
4. 启动：`npm start` → 检查终端打印 `影片整理库已启动：http://127.0.0.1:8787`。
5. 浏览器开 `http://127.0.0.1:8787` → 检查页面出现「我的影片整理库」、顶部「导入链接」按钮、空库提示。
6. 局域网/容器预览时用 `HOST=0.0.0.0 PORT=8787 npm start`，浏览器指向宿主机的 8787 端口。若环境用中间人代理做 TLS，Node 自带 CA 不认时加 `NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt`，否则抓取会报 `unable to verify the first certificate`。

**环境变量**：`PORT`（默认 8787）、`HOST`（默认 127.0.0.1）、`VTB_DATA_DIR`（默认 `./data`）。域名轮换时可用 `VTB_HOST_GQC`、`VTB_HOST_NCAT` 覆盖识别规则。`VTB_ALLOW_PRIVATE=1` 关闭内网目标校验，只给本地假上游端到端测试用；开着它时 `/api/stream` 能访问本机与网段内的其他服务，别在正常使用时开。

## 2. 导入

1. 在原站打开任意影片详情页或频道/列表页，复制地址栏完整链接。
2. 点「导入链接」，粘到输入框。详情页导入一部；频道列表页按「列表页最多翻 N 页」翻页，单页最多 200 部，N 上限 20。
3. 点「开始导入」。检查结果框：`完成：翻页后找到 X 部，新增 A，合并 B，黑名单跳过 C，失败 D`；详情页则显示 `完成：新增/合并「站名」N 集`。
4. 关掉弹窗，检查卡片网格出现封面、片名、站点徽章、集数。

**链接样式**（与 `video-toolbox.user.js` 模块 G/P 一致）：

| 站 | 域名 | 详情页 | 播放页 | 列表页 |
| --- | --- | --- | --- | --- |
| 共青春影院 | `gqc2.top` | `/neirong/{id}.html` | `/bofang/{id}-{线路}-{集}.html` | `/vodshow/` |
| 网飞猫 | `ncat\d*.(com\|app)` | `/detail/{id}.html` | `/play/{id}-{线路}-{集}.html` | `/show/` |

链接不匹配时接口返回 `链接不属于已适配的两个站点，或不是列表/详情页`。域名又换了就按上文用 `VTB_HOST_*` 覆盖；若 URL 结构也改了，改 `lib/sites.mjs` 里的 `detail`/`play`/`list` 正则，然后 `npm test`。

## 3. 整理

卡片点开详情抽屉，可改状态（待看/在看/看完）、0–5 评分、收藏、标签、备注；「加入黑名单」按归一化片名拉黑并从库里移除，之后导入同片自动跳过；「删除」只删当前条目；「重新解析选集」从原站详情页重抓一遍集数。

顶部按片名/简介/标签搜索，按站点、状态、只看收藏筛选，按最近更新/添加/片名/评分排序。有进度且未看完的片出现在「继续观看」，点进去直接跳那一集。备份用「导出」拿整库 JSON，「恢复」上传该文件——恢复会覆盖当前库，先导出一份再操作。

归一化键 `makeKey()` 剥掉防伪水印、站名、清晰度尾巴、`第N集` 后缀，全角转半角、小写、只留字母数字。同一部片在不同站命中同一条目，集数追加、不重复。

## 4. 观看

1. 详情抽屉里点一个集数按钮 → 检查出现「正在解析播放地址…」，随后列出找到的地址。
2. 只有一条地址时自动开始播放；多条时点其中一条 → 检查播放窗口出现 `<video>` 画面或 `线路：… · M3U8 · 通过本地代理播放`。
3. 播放中每 10 秒向 `/api/items/{id}/progress` 上报 `{ep, pos, dur}`；暂停、关窗口也上报。重新打开同集时从上次秒数续播（结尾 2 秒除外）。
4. 线路用「选集」上方的按钮切换；同一集在不同线路有独立链接。

**播放链路**：`/api/stream` 用站点身份去取 m3u8，把分片、子播放列表、`#EXT-X-KEY` 的 `URI` 全部改写成 `/api/stream?url=…&kind=…&referer=…`，浏览器只与本机通信；`.ts`/`.m4s`/`.mp4` 分片走流式转发并透传 `Range`/`206`；无扩展名的地址先缓冲至多 1 MB 嗅探 `#EXTM3U`，命中即当播放列表改写，避免嵌套列表漏改写。这样绕开原站的 Referer 校验和浏览器跨域限制。

上游响应上限：HTML/播放列表 3 MB/1 MB，图片 1 MB，单次请求 15–20 秒，重定向最多 5 跳，列表最多 20 页 × 200 部，并发 3。目标地址先做 DNS 解析，命中 127/10/192.168/169.254/::1/fc00 等内网段直接拒绝。

## 5. 接口

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| GET | `/api/items` | 全部条目 + 黑名单 + 站点表 |
| POST | `/api/import` | `{url, maxPages}` 导入详情或列表 |
| PATCH | `/api/items/{id}` | 改状态/评分/收藏/标签/备注 |
| POST | `/api/items/{id}/progress` | 上报 `{ep, pos, dur}` |
| DELETE | `/api/items/{id}` | 删除条目 |
| POST | `/api/resolve` | `{id, href}` 解析某集播放地址并缓存 |
| GET/POST | `/api/blacklist` | 查看 / 增删黑名单 |
| GET | `/api/export` | 导出整库 JSON |
| POST | `/api/restore` | 从备份恢复 |
| GET | `/api/cover?url=` | 图片代理 |
| GET | `/api/stream?url=&kind=&referer=` | HLS/媒体代理 |

## 6. 已知依赖现场状态的部分

- 2026-12-31 抓到过共青春影院的 `https://gqc2.top/vodshow/dongman--hits---------.html`：标题 `动漫_第1页 - 共青春影院`、`当前第 1 页，共 36569 个影片`、1/762 页，详情链接 `/neirong/{id}.html`，翻页 `dongman--hits------2---.html`。`pages/catalog.js` 按这个现场结构写；另外三站的线上模板**没验证**。
- `lib/extract.mjs` 的解析规则按 `video-toolbox.user.js` 里的站点结构写死，并用本地 HTML 夹具在 `npm test` 里验证。
- 现场核对方法：在浏览器打开任一详情页 → `Ctrl+U` 看源码，确认 `<h1>`/`<title>`、`og:image`、`a[href*=play]` 或 `/tv/{hex}/{n}.html?p=` 形态仍与 `lib/extract.mjs` 的规则吻合；再启动服务导入一次，看结果框的新增/集数。若某站把播放地址改成纯 JS 动态请求，`FILL:` 用 DevTools Network 过滤 `m3u8`，把生成地址的接口规则补进 `extractStreams()` 与 `resolvePlayPage()`。
- 遇到跨域播放器（共青春 `play.gqc.ink` 之类），导入器会跟随最多 2 层 iframe、每层最多 3 个框，共取 8 条候选地址；超过这个形状需要在 `lib/importer.mjs` 调 `depth`/`out.iframes.slice()`。

数据文件 `data/library.json` 是唯一状态，已加进 `.gitignore`；备份靠「导出」，别把 `data/` 提交进仓库。
