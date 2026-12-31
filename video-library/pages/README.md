# 影片整理库 · GitHub Pages 静态版

部署在 `https://gt-not-gd.github.io/video-toolbox/video-library/pages/`。打开就是**内置的共青春影院频道目录**，不用粘任何链接：选频道、排序、类型、地区、年代，翻页，点卡片看详情和选集，点集数直接播。想留的按「加入片库」，之后在「我的片库」里记状态、评分、收藏、标签、备注和续播进度。

GitHub Pages 只发静态文件，跑不了 `server.mjs`，所以这一版把后端三件事搬到浏览器：

| 服务端版做的事 | Pages 版怎么做的 |
| --- | --- |
| 抓四站 HTML | 浏览器经 CORS 代理模板取页面；`app.js` 的 `fetchViaProxy()` 按模板顺序重试 |
| HLS 代理 + m3u8 改写 + Referer | `sw.js`（Service Worker）拦截 `__vtb__/asset`，取上游并把分片/子列表/`#EXT-X-KEY URI` 改写成同域地址；hls.js 1.7.4 从 `vendor/hls.min.js` 本地加载 |
| `data/library.json` | `localStorage` 的 `vtb_library_v1`，整库靠「导出 / 恢复」JSON 备份 |

`catalog.js` 负责内置目录：拼 URL、认卡片、读分页与筛选链接。`lib/sites.js`、`lib/extract.js`、`lib/playlist.js` 由 `../tools/build-pages.mjs` 从 `../lib/*.mjs` 生成，与本地版共用站点规则和解析逻辑。改了 `lib/` 后跑 `node tools/build-pages.mjs` 再提交。

## 启动与验证

1. 打开 `https://gt-not-gd.github.io/video-toolbox/video-library/pages/`（Pages 从 `main` 根目录发布，推上去后约 1 分钟生效）。检查默认停在「发现」页，状态栏显示 `Service Worker 就绪 · m3u8 本地改写`；浏览器需 Chrome / Edge 等支持 Service Worker 的 HTTPS 环境。
2. 点「代理设置」→「测试代理」。检查每行结果：`✓ 主机名 → HTTP 200, N 字节` 表示该模板可用，`✗` 表示代理不通或返回内容不对。测试探针是 `raw.githubusercontent.com` 上本仓库的 README。至少有一行 `✓` 就点「保存」。
3. 回「发现」页，等列表出现。检查 `第 1 / 762 页 · 共 36569 个影片 · 本页 N 部` 这类计数，卡片有封面、片名、角标（如 `2023更新至196集`）；没有则说明代理取不到站或模板没认出来，页面会写明原因。
4. 换频道（动漫/电影/连续剧/综艺/短剧）、排序（人气/时间/评分）、类型/地区/年代，或点「下一页」，检查卡片跟着换。
5. 点一张卡片 → 检查详情抽屉出现简介、封面和选集按钮 → 点「第1集」→ 检查列出播放地址 → 点一条 → 检查播放窗口出画面。
6. 在详情抽屉点「加入片库」→ 检查该卡片出现 `✓ 已在片库`；切到「我的片库」→ 检查能改状态/评分/标签，看过的片出现在「继续观看」。

内置目录是**只看不入库**：浏览和播放不写片库，只有「加入片库」才落 localStorage。黑名单、进度、评分都归片库条目管。

## URL 规则（`catalog.js`）

共青春影院的频道页是 12 段、用 `-` 分隔的 MacCMS 风格路径：

```
/vodshow/{channel}-{region}-{sort}-{type}------{page}---{year}.html
```

段下标：0 频道、1 地区、2 排序、3 类型、8 页码、11 年代，其余留空。默认 `dongman--hits---------.html`（动漫 / 人气 / 第 1 页），页面写成 `dongman--hits------2---.html`，年代写成 `dongman--hits---------2026.html`。`buildListUrl()` 负责拼装并 `encodeURIComponent` 中文段；`parseListPath()` 负责反解。

`parseCatalog()` 用 `DOMParser` 解析列表页，卡片识别沿用 `video-toolbox.user.js` 模块 H 的思路：从 `a[href*="/neirong/"]` 向上爬到「只含一个影片编号」的容器（认 `li`、`.stui-vodlist__box`、`.module-item` 等），再取标题、封面、角标、演员文字。分页读「下页/上页」锚点与 `当前第 1 页，共 36569 个影片`、`1/762` 文案；筛选项从页面上的 `/vodshow/` 链接现场学，学不到的用内置兜底值。所以模板改类名不影响，改 URL 段结构才需要动 `SEG`。

## 代理模板

模板是含 `{url}` 的 https 地址，可选 `{referer}`；`{url}` 会被替换成经 `encodeURIComponent` 编码的目标地址。默认 `https://api.allorigins.win/raw?url={url}`，备用 `https://corsproxy.io/?url={url}` 与 `https://api.codetabs.com/v1/proxy?quest={url}`。

公共代理**不转发 Referer**、会限流、常被目标站或代理自身拦截。要稳定用，部署 `worker.js`：

1. 在 Cloudflare Workers 新建 Worker，把 `worker.js` 全文粘进去，部署，记下 `https://xxx.yyy.workers.dev`。
2. 在「代理设置」把第一个模板填成 `https://xxx.yyy.workers.dev/proxy?url={url}&referer={referer}`，备用模板清空。
3. 点「测试代理」，确认 `✓`，保存。

`worker.js` 做的事：`/proxy?url=…&referer=…` 按目标站补 `Referer`、透传 `Range`、返回 `Access-Control-Allow-Origin: *`，拒绝内网主机名，25 秒超时。它不记日志、不存数据。

**两条实情**：公共代理能否取到站页面取决于当天代理和目标站的状态；Service Worker 目前把上游响应当整块 `ArrayBuffer` 缓冲再返回（分片通常几 MB），超大分片会占内存，且不做 `Range`/`206` 透传。要完整的流式转发与 Referer 控制，用本地 `npm start` 版或自建 Worker。

## 数据与隐私

库、黑名单、进度、代理设置、目录筛选状态全在这个浏览器的 localStorage 里，不上传；清浏览器数据会清掉库，先「导出」。恢复会覆盖当前库。四站页面与视频流由浏览器经你配置的代理取回，代理运营方能看到请求。

## 本地开发与测试

```bash
cd video-library
npm install                    # 含 devDependency jsdom，供目录解析测试用
node tools/build-pages.mjs     # 重新生成 pages/lib 与 vendor/hls.min.js
npm test                      # 10 组单测 + Node 版端到端 + SW 改写 + 内置目录 + Pages 目录链路
python3 -m http.server 8792 -d /tmp/pages-root   # /tmp/pages-root/video-toolbox 指向仓库根目录
```

`test/catalog.mjs` 用 jsdom 夹具验证 12 段 URL、卡片/封面/角标、分页与筛选解析；`test/pages-flow.mjs` 用本地假上游跑通 频道列表 → 卡片 → 详情预览 → 选集 → 播放地址 → m3u8 改写；`test/sw.mjs` 验证 Pages 专有的 Service Worker 改写与参数校验。

`index.html` 全用相对路径，放在任意子目录都能工作；Service Worker 的 scope 是脚本所在目录。
