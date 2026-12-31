# 影片整理库 · GitHub Pages 静态版

部署在 `https://gt-not-gd.github.io/video-toolbox/video-library/pages/`。打开就是**内置的共青春影院频道目录**，不用粘任何链接：选频道、排序、类型、地区、年代，翻页，点卡片看详情和选集，点集数直接播。想留的按「加入片库」，之后在「我的片库」里记状态、标签和续播进度。

GitHub Pages 只发静态文件，跑不了 `server.mjs`，所以这一版把后端三件事搬到浏览器：

| 服务端版做的事 | Pages 版怎么做的 |
| --- | --- |
| 抓四站 HTML | **用户脚本桥**（工具箱 v3.35.44+ 的模块 Q）：`GM_xmlhttpRequest` 从浏览器出口取；403 时让同站标签页回传已渲染 DOM 或用它自己的 `fetch` 接力，都没有就后台开一个真实标签页完成浏览器验证；最后才回落 CORS 代理模板 |
| HLS 代理 + m3u8 改写 + Referer | `sw.js`（Service Worker）拦截 `__vtb__/asset`，取上游并把分片/子列表/`#EXT-X-KEY URI` 改写成同域地址；hls.js 1.7.4 从 `vendor/hls.min.js` 本地加载 |
| `data/library.json` 与导出恢复 | `localStorage` 的 `vtb_library_v1` + **Google Drive 自动同步**（同一条用户脚本桥，复用工具箱已有的 `drive.file` 授权） |

共青春影院的 WAF 挡云厂商机房 IP 的 HTML 请求：`/robots.txt` 放行，`/vodshow/…`、`/neirong/…`、`/rss.xml` 经 Cloudflare Worker 一律 403。所以抓取必须走浏览器出口；云代理只用于 CDN/跨域播放器那些不受该 WAF 管的域名。用户脚本桥只允许四个影片站的域名，不会把浏览器当任意代理使。

`catalog.js` 负责内置目录：拼 URL、认卡片（含懒加载封面）、读分页与筛选链接。`lib/sites.js`、`lib/extract.js`、`lib/playlist.js` 由 `../tools/build-pages.mjs` 从 `../lib/*.mjs` 生成，与本地版共用站点规则和解析逻辑。改了 `lib/` 后跑 `node tools/build-pages.mjs` 再提交。

## 启动与验证

1. 打开 `https://gt-not-gd.github.io/video-toolbox/video-library/pages/`（Pages 从 `main` 根目录发布，推上去后约 1 分钟生效），检查默认停在「发现」页。浏览器需 Chrome / Edge 等支持 Service Worker 的 HTTPS 环境；页面不再显示状态栏文案。
2. 确认已安装/更新 [视频工具箱](https://raw.githubusercontent.com/GT-not-GD/video-toolbox/refs/heads/main/video-toolbox.user.js) 到 **v3.35.44+**（设置抽屉「诊断」里看脚本版本），然后刷新本页。
3. 点「代理设置」→「测试代理」。检查第一行是 `✓ 用户脚本桥 → 共青春影院列表 N 字节，含影片链接`；后面 `✓ 主机名 → HTTP 200, N 字节` 是代理模板的探针（本仓库 README）。第一行不通时按下面「抓取通道与代理模板」排查。
4. 回「发现」页，等列表出现。检查 `第 1 / 762 页 · 共 36569 个影片 · 本页 N 部` 这类计数，卡片有封面、片名、角标（如 `2023更新至196集`）；没有则页面会写明失败原因。列表页用懒加载属性放封面，`catalog.js` 的 `pickCover()` 会读 `data-original`、`data-src`、背景图 `url(...)`；点开详情时用 `og:image` 回填卡片封面。
5. 换频道（动漫/电影/连续剧/综艺/短剧）、排序（人气/时间/评分）、类型/地区/年代，或点「下一页」，检查卡片跟着换。
6. 点一张卡片 → 检查详情抽屉出现简介、封面和选集按钮 → 点「第1集」→ 检查每条播放地址右边出现「可用 / 防盗链 403 / 超时 / 分片不可达」状态，第一条可用地址自动起播 → 点播放器右上角「网页全屏」检查铺满视口，Esc 只退出全屏不关播放器。
7. 在详情抽屉点「加入片库」→ 检查该卡片出现 `✓ 已在片库`；切到「我的片库」→ 检查能改状态/标签，集数按不同集号统计（线路只算链接数）。「继续观看」里未在片库的记录点开也只在本页起播，不会跳原站。「发现」页每张卡片右下角有「屏蔽」，点一下卡片立刻消失，站点标签页同步后共青春影院也会隐藏它。
8. 点顶部「云端同步」→ 检查 `云端同步完成：N 部 · 屏蔽 M 项 · 记录 K 条`；再去 Drive 的 `视频工具箱` 文件夹核对 `视频工具箱-影片整理库-全局-<摘要>.json`。首次没连接 Google 时按钮会变成「连接 Google」，点它完成授权后再点一次同步。

内置目录是**只看不入库**：浏览和播放不写片库，只有「加入片库」才落 localStorage。

## 云端同步（Google Drive）

复用工具箱设置抽屉「云端备份」里那次 Google 授权：`callback.html` 回调、`drive.file` 权限、令牌缓存与静默续期都在脚本里，Pages 页拿不到令牌；授权回调页连接成功后立即关闭，不再倒数 5 秒。模块 Q 在本页接受 `kind:'sync'` 消息，动作只有 `pull`、`push`、`block`、`unblock`、`progress`、`connect`；`PRIVATE_SYNC.ensureSession()` 返回的 `send()` 只能调 WORKER 里白名单命令，令牌从不进入网页 DOM。

- `pull` 读三类云端快照，合并后回传：共青春影院 v1 池的**影片黑名单**（`vtb-sync-snapshot-v1` 操作日志，物化成 `{id,title}`）、全局**观看进度**（`vtb-progress-snapshot-v1`，与本机 `vtb_progress_v1` 按 `updatedAt`/墓碑合并）、以及最新的**整理库快照**（`vtb-library-snapshot-v1`，`appProperties.vtbLibrary=v1`，带 SHA-256 摘要校验）。
- `push` 把 `store.syncDoc()` 的规范 JSON 文本发过去，页面按 UTF-8 字节算摘要，WORKER 重算并校验形状、摘要与规范顺序后才写盘，文件名 `视频工具箱-影片整理库-全局-<摘要前12位>.json`，随后清理同类型的旧快照（只留最新一份）。
- **屏蔽名单只有一份数据**：共青春影院 v1 池的 `vtb-sync-snapshot-v1` 操作日志（`actor/clock/id/kind/title`）。本页点「加入黑名单」发 `block`，模块 Q 追加一条 `add` op 写回 v1 池并唤醒站点标签页同步；站点上点屏蔽走同一个池，本页 `pull` 拿到的物化名单是权威值，整体替换本地缓存（站点解除屏蔽后本页也会恢复显示）。整理库快照里的 `overlays.blacklist` 只是缓存。
- **观看记录也只有一份**：网页起播的进度发 `progress`，写回 `vtb_progress_v1` 与全局进度快照，站点标签页同步后「播放记录」立刻能见到；`overlays.progress` 让脚本的记录出现在「继续观看」，点开在站内起播。
- 客户端把合并结果写进 `vtb_library_v1` 的 `overlays`：`blacklist` 按数字 `siteId` 隐藏「发现」卡片并挡住入库，`progress` 用于「继续观看」。条目按 `updatedAt` 后写胜，观看记录按 `updatedAt` 与墓碑合并。
- 时机：启动时、本地改动落盘后 4 秒（去抖）、每 60 秒，以及手动点「云端同步」；自动同步至少间隔 30 秒，避免播放中反复读云端快照。同步失败保留本地库，只把错误写成 toast 或控制台警告，不会用脏数据覆盖。

## URL 规则（`catalog.js`）

共青春影院的频道页是 12 段、用 `-` 分隔的 MacCMS 风格路径：

```
/vodshow/{channel}-{region}-{sort}-{type}------{page}---{year}.html
```

段下标：0 频道、1 地区、2 排序、3 类型、8 页码、11 年代，其余留空。默认 `dongman--hits---------.html`（动漫 / 人气 / 第 1 页），页面写成 `dongman--hits------2---.html`，年代写成 `dongman--hits---------2026.html`。`buildListUrl()` 负责拼装并 `encodeURIComponent` 中文段；`parseListPath()` 负责反解。

`parseCatalog()` 用 `DOMParser` 解析列表页，卡片识别沿用 `video-toolbox.user.js` 模块 H 的思路：从 `a[href*="/neirong/"]` 向上爬到「只含一个影片编号」的容器（认 `li`、`.stui-vodlist__box`、`.module-item` 等），再取标题、封面、角标、演员文字。分页读「下页/上页」锚点与 `当前第 1 页，共 36569 个影片`、`1/762` 文案；筛选项从页面上的 `/vodshow/` 链接现场学，学不到的用内置兜底值。所以模板改类名不影响，改 URL 段结构才需要动 `SEG`。

## 抓取通道与代理模板

`fetchViaProxy()` 的顺序：目标域名在四站白名单内且桥可用 → 用户脚本桥；否则按代理模板顺序重试。桥的模块 Q 在 `video-toolbox.user.js`：Pages 页用 `win.postMessage` 收发 `__vtbBridge` 消息，脚本用 `GM_xmlhttpRequest`（`@connect *`）从浏览器出口取；403 或拿不到 cookie 时把任务写进脚本管理器存储，由同站标签页先试着回传当前页面 DOM，再用 `win.fetch(..., {credentials:'include'})` 与 GM 出口接力（心跳键 `vtb_bridge_peer_<origin>`，90 秒有效，队列 `vtb_bridge_jobs_v1`，12 秒超时）。全都不行时 `GM_openInTab` 后台开一个真实标签页，让浏览器自己完成 Cloudflare 验证，脚本等心跳后取现成 DOM，不去解挑战；同一域名 60 秒内只开一次。所以桥不通时先确认：工具箱已更新到 v3.35.44+、本页刷新过。

模板是含 `{url}` 的 https 地址，可选 `{referer}`；`{url}` 会被替换成经 `encodeURIComponent` 编码的目标地址。默认 `https://api.allorigins.win/raw?url={url}`，备用 `https://corsproxy.io/?url={url}` 与 `https://api.codetabs.com/v1/proxy?quest={url}`。公共代理不转发 Referer、会限流、常被目标站或代理自身拦截；2026-12-31 实测三个公共代理对共青春影院的 HTML 全不通，所以别指望它们做主通道。

播放地址、m3u8、图片这些不在四站白名单内的 CDN 域名仍走代理模板，`sw.js` 会把 m3u8 改写成本域地址、hls.js 只与本站通信。要让这些稳定，部署 `worker.js`：

1. 在 Cloudflare Workers 新建 Worker，把 `worker.js` 全文粘进去，部署，记下 `https://xxx.yyy.workers.dev`。
2. 在「代理设置」把第一个模板填成 `https://xxx.yyy.workers.dev/proxy?url={url}&referer={referer}`，备用模板清空。
3. 点「测试代理」，确认 `✓`，保存。

`worker.js` 做的事：`/proxy?url=…&referer=…` 按目标站补 `Referer`、透传 `Range`、返回 `Access-Control-Allow-Origin: *`，拒绝内网主机名，25 秒超时。它不记日志、不存数据。

**两条实情**：公共代理能否取到站页面取决于当天代理和目标站的状态；Service Worker 目前把上游响应当整块 `ArrayBuffer` 缓冲再返回（分片通常几 MB），超大分片会占内存，且不做 `Range`/`206` 透传。要完整的流式转发与 Referer 控制，用本地 `npm start` 版或自建 Worker。

## 数据与隐私

库、黑名单、观看记录、代理设置、目录筛选状态和同步摘要都在本浏览器 localStorage；云端副本只写你自己的 Google Drive `视频工具箱` 文件夹（`drive.file` 权限，脚本只能读写自己创建的文件），由工具箱的 Google 授权控制，令牌存在脚本管理器存储里、不传给网页。清浏览器数据会从 Drive 快照重新拉回来。四站页面与视频流由浏览器经你配置的代理取回，代理运营方能看到请求。

## 本地开发与测试

```bash
cd video-library
npm install                    # 含 devDependency jsdom，供目录解析测试用
node tools/build-pages.mjs     # 重新生成 pages/lib 与 vendor/hls.min.js
npm test                      # 10 组单测 + Node 版端到端 + SW 改写 + 内置目录 + Pages 链路 + DOM + 桥 + 云端同步 + 新功能
python3 -m http.server 8792 -d /tmp/pages-root   # /tmp/pages-root/video-toolbox 指向仓库根目录
```

`test/catalog.mjs` 用 jsdom 夹具验证 12 段 URL、卡片/封面/角标、懒加载封面、分页与筛选解析；`test/pages-flow.mjs` 用本地假上游跑通 频道列表 → 卡片 → 详情预览 → 选集 → 播放地址 → m3u8 改写；`test/sw.mjs` 验证 Pages 专有的 Service Worker 改写与参数校验；`test/bridge.mjs` 把 `video-toolbox.user.js` 模块 Q 的**实际源码**抽出来放进 vm 里，用两个模拟标签页验证协议契约、GM 成功、403 后同站接力、白名单与跨站拒绝、Drive 同步与动作白名单；`test/pages-sync.mjs` 验证 `store.js` 的叠加层/双向合并、废弃 UI 清理，并把 WORKER 的真实源码放进 vm 验证 Drive 快照的形状/摘要/规范顺序校验与命令白名单。

`index.html` 全用相对路径，放在任意子目录都能工作；Service Worker 的 scope 是脚本所在目录。

## 播放地址探活与集数口径

`loadEpisode()` 解析出地址后并发上限 3、单条 6 秒超时逐条探活：带 `Range: bytes=0-8191` 取一小段（自建 Worker 会透传 Range），`m3u8` 额外探第一片分片。状态分「可用 / 防盗链 403 / 超时 / 返回网页 / 不是 m3u8 / 清单可用·分片不可达」，坏地址置灰但仍可手动点，自动播放只挑第一条「可用」。公共代理不处理带 `Range` 的预检请求时会显示「连接失败」，用 `worker.js` 作模板才准。

集数与链接数分开：`episodeStats()` 按 `new Set(episodes.map(e => e.ep)).size` 算集数，按 `source` 算线路数，`episodes.length` 只是链接总数。一部 26 集、6 条线路的片在卡片上显示「26 集 · 6 线路」，详情里显示「26 集 / 156 个链接」，不再把 156 当集数。

「网页全屏」按钮给播放器加 `.cinema` 并 `requestFullscreen()`：面板铺满视口、控制条浮在画面上、video 用 `object-fit: contain` 铺满；`fullscreenchange` 同步按钮状态，关播放器时先退出全屏，Esc 先交给浏览器退出全屏而不关播放器。
