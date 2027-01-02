# 影片整理库 · GitHub Pages 静态版

> **现在的主入口是 [桌面版](../desktop/README.md)**：本目录被 Electron 壳托管在 `http://127.0.0.1:8791/`，是桌面版实际加载的界面，不能删除。GitHub Pages 网页版保留为备用入口，只有继续用网页版时才需要 `video-toolbox.user.js` 的抓取桥。

部署在 `https://gt-not-gd.github.io/video-toolbox/video-library/pages/`。打开就是**内置的共青春影院频道目录**，不用粘任何链接：选频道、排序、类型、地区、年代，一次加载 10 页，向下滚动超过本批 5 页后再自动加载下一批 10 页（真无限翻页：站方没写「下页」也会按 URL 规则推下一页），点卡片看详情和选集，点集数直接播。想留的按「加入片库」，之后在「我的片库」里看续播进度（状态「在看 / 看完」与标签编辑都已删除）；播放器一点进去就是网页内铺满，片尾前会自动后台预取下一集并无缝衔接；选集、下一集、网页全屏与播放/进度/音量/浏览器全屏同在一条自绘控制栏上，不再叠在原生控件上，每一集都解析自己那条播放地址；多线路可用「整合线路 · 测速选最佳」把**全部线路**（最多 16 条）都验证一遍，比速度与画质并合成一条最佳路线；被标记有广告的线路绝不会被自动选中。继续观看只显示在下方的卡片上，卡片不再写「N 线路」。发现栏的「暂时恢复屏蔽」可临时显示被屏蔽的影片并逐条解除，刷新后恢复隐藏。

GitHub Pages 只发静态文件，跑不了 `server.mjs`，所以这一版把后端三件事搬到浏览器：

| 服务端版做的事 | Pages 版怎么做的 |
| --- | --- |
| 抓两站 HTML | **用户脚本桥**（工具箱 v3.35.51+ 的模块 Q，本轮更新）：`GM_xmlhttpRequest` 从浏览器出口取；403 时让同站标签页回传已渲染 DOM 或用它自己的 `fetch` 接力，都没有就后台开一个真实标签页完成浏览器验证；最后才回落 CORS 代理模板 |
| HLS 代理 + m3u8 改写 + Referer | `sw.js`（Service Worker）拦截 `__vtb__/asset`，取上游并把分片/子列表/`#EXT-X-KEY URI` 改写成同域地址；hls.js 1.7.4 从 `vendor/hls.min.js` 本地加载 |
| `data/library.json` 与导出恢复 | `localStorage` 的 `vtb_library_v1` + **Google Drive 自动同步**（同一条用户脚本桥，复用工具箱已有的 `drive.file` 授权） |

共青春影院的 WAF 挡云厂商机房 IP 的 HTML 请求：`/robots.txt` 放行，`/vodshow/…`、`/neirong/…`、`/rss.xml` 经 Cloudflare Worker 一律 403。所以抓取必须走浏览器出口；云代理只用于 CDN/跨域播放器那些不受该 WAF 管的域名。用户脚本桥只允许两个影片站的域名，不会把浏览器当任意代理使。

`catalog.js` 负责内置目录：拼 URL、认卡片（含懒加载封面）、读分页与筛选链接。`lib/sites.js`、`lib/extract.js`、`lib/playlist.js` 由 `../tools/build-pages.mjs` 从 `../lib/*.mjs` 生成，与本地版共用站点规则和解析逻辑。改了 `lib/` 后跑 `node tools/build-pages.mjs` 再提交。

## 启动与验证

1. 打开 `https://gt-not-gd.github.io/video-toolbox/video-library/pages/`（Pages 从 `main` 根目录发布，推上去后约 1 分钟生效），检查默认停在「发现」页。浏览器需 Chrome / Edge 等支持 Service Worker 的 HTTPS 环境；页面不再显示状态栏文案。
2. 确认已安装/更新 [视频工具箱](https://raw.githubusercontent.com/GT-not-GD/video-toolbox/refs/heads/main/video-toolbox.user.js) 到 **v3.35.51+**（设置抽屉「诊断」里看脚本版本），然后刷新本页。进场首屏与线路测试的完整恢复依赖这一版：旧版会在第一个请求回包时就关掉验证标签页。
3. 点「代理设置」→「测试代理」。检查第一行是 `✓ 用户脚本桥 → 共青春影院列表 N 字节，含影片链接`；后面 `✓ 主机名 → HTTP 200, N 字节` 是代理模板的探针（本仓库 README）。第一行不通时按下面「抓取通道与代理模板」排查。
4. 回「发现」页，等列表出现。检查 `已追加到第 1 / 762 页 · 共 36569 个影片 · 已加载 N 部` 这类计数；向下滚动到底会自动追加下一页，卡片有封面、片名、角标（如 `2023更新至196集`）；没有则页面会写明失败原因。列表页用懒加载属性放封面，`catalog.js` 的 `pickCover()` 会读 `data-original`、`data-src`、背景图 `url(...)`；点开详情时用 `og:image` 回填卡片封面。
5. 换频道（动漫/电影/连续剧/综艺/短剧）、排序（人气/时间/评分）、类型/地区/年代，检查卡片跟着换并从第 1 页重新无限追加；点「暂时恢复屏蔽」检查被屏蔽的影片带琥珀描边回来，点卡片上的「解除屏蔽」撤销，刷新后恢复隐藏。
6. 点一张卡片 → 检查详情抽屉出现简介、封面和选集按钮 → 可点「整合线路 · 测速选最佳」看各线路评分，或开「自动最佳线路」让它选集时自动选；线路面板里「标记有广告」会把整条线路降为低优先度 → 点「第1集」→ 检查每条播放地址右边出现「可用 / 分片 403 / 分片不是视频数据 / 超时」等状态，只有清单和分片都是真视频字节才算可用，第一条可用地址自动起播 → 播放器一点进去就铺满网页（不会自己变成浏览器真全屏）；Esc 第一次退回普通面板、第二次才关播放器。控制条上的「选集」按钮在播放器内直接换集，「下一集」自动解析/选线路/起播；换集后详情里的地址列表会写明「第 N 集 · 本集线路 · 首选域名」，能一眼看出有没有串集。
7. 在详情抽屉点「加入片库」→ 检查该卡片出现 `✓ 已在片库`；切到「我的片库」→ 检查只剩站点筛选与排序，详情页不再有标签编辑与保存按钮（状态「在看 / 看完」也已删除），卡片只写「N 集」，继续观看以卡片上的「▶ 继续观看 第 N 集」按钮出现（未在片库的观看记录也排成下方卡片），向下滚动继续加载更多卡片。点续看只在本页起播，不会跳原站。「发现」页每张卡片右下角有「屏蔽」，点一下卡片立刻消失，站点标签页同步后共青春影院也会隐藏它。
8. 点顶部「云端同步」→ 检查 `云端同步完成：N 部 · 屏蔽 M 项 · 记录 K 条`；「代理设置」底部的「同步信息」会显示状态、上次同步时间、摘要前 16 位、本次是否写入 Drive 以及失败原因。两端一致时状态是「完成 · 两端一致」，Drive 不会每分钟被重写；再去 Drive 的 `视频工具箱` 文件夹核对 `视频工具箱-影片整理库-全局-<摘要前12位>.json`。首次没连接 Google 时按钮会变成「连接 Google」，点它完成授权后再点一次同步。

内置目录是**只看不入库**：浏览和播放不写片库，只有「加入片库」才落 localStorage。

## 云端同步（Google Drive）

复用工具箱设置抽屉「云端备份」里那次 Google 授权：`callback.html` 回调、`drive.file` 权限、令牌缓存与静默续期都在脚本里，Pages 页拿不到令牌；授权回调页连接成功后立即关闭，不再倒数 5 秒。模块 Q 在本页接受 `kind:'sync'` 消息，动作只有 `pull`、`push`、`block`、`unblock`、`progress`、`connect`；`PRIVATE_SYNC.ensureSession()` 返回的 `send()` 只能调 WORKER 里白名单命令，令牌从不进入网页 DOM。

- `pull` 读三类云端快照，合并后回传：共青春影院 v1 池的**影片黑名单**（`vtb-sync-snapshot-v1` 操作日志，物化成 `{id,title}`）、全局**观看进度**（`vtb-progress-snapshot-v1`，与本机 `vtb_progress_v1` 按 `updatedAt`/墓碑合并）、以及最新的**整理库快照**（`vtb-library-snapshot-v1`，`appProperties.vtbLibrary=v1`，带 SHA-256 摘要校验）。
- `push` 把 `store.syncDoc()` 的规范 JSON 文本发过去，页面按 UTF-8 字节算摘要，WORKER 重算并校验形状、摘要与规范顺序后才写盘，文件名 `视频工具箱-影片整理库-全局-<摘要前12位>.json`，随后清理同类型的旧快照（只留最新一份）。`syncDoc()` 把条目、黑名单、叠加层的数组顺序也归一化：pull 回来的物化名单按编号排序、进度按 key 排序、`applySync()` 又会按时间重排，不做归一化会每轮算出不同摘要，于是每分钟重写一份新快照（看着就像同步失败）。只有本地摘要与 `pulled.library.digest` 不同才 push。
- **屏蔽名单只有一份数据**：共青春影院 v1 池的 `vtb-sync-snapshot-v1` 操作日志（`actor/clock/id/kind/title`）。本页点「加入黑名单」发 `block`，模块 Q 追加一条 `add` op 写回 v1 池并唤醒站点标签页同步；站点上点屏蔽走同一个池，本页 `pull` 拿到的物化名单是权威值，整体替换本地缓存（站点解除屏蔽后本页也会恢复显示）。整理库快照里的 `overlays.blacklist` 只是缓存。
- **观看记录也只有一份**：网页起播的进度发 `progress`，写回 `vtb_progress_v1` 与全局进度快照，站点标签页同步后「播放记录」立刻能见到；`overlays.progress` 让脚本的记录出现在「继续观看」，点开在站内起播。
- 客户端把合并结果写进 `vtb_library_v1` 的 `overlays`：`blacklist` 按数字 `siteId` 隐藏「发现」卡片并挡住入库，`progress` 用于「继续观看」。条目按 `updatedAt` 后写胜，观看记录按 `updatedAt` 与墓碑合并。
- 时机：启动时、本地改动落盘后 4 秒（去抖）、每 60 秒，以及手动点「云端同步」；自动同步至少间隔 30 秒，避免播放中反复读云端快照。同步失败保留本地库，把失败原因写进 `vtb_sync_v1` 的同步信息并显示 toast 或控制台警告，不会用脏数据覆盖。

## URL 规则（`catalog.js`）

共青春影院的频道页是 12 段、用 `-` 分隔的 MacCMS 风格路径：

```
/vodshow/{channel}-{region}-{sort}-{type}------{page}---{year}.html
```

段下标：0 频道、1 地区、2 排序、3 类型、8 页码、11 年代，其余留空。默认 `dongman--hits---------.html`（动漫 / 人气 / 第 1 页），页面写成 `dongman--hits------2---.html`，年代写成 `dongman--hits---------2026.html`。`buildListUrl()` 负责拼装并 `encodeURIComponent` 中文段；`parseListPath()` 负责反解。

`parseCatalog()` 用 `DOMParser` 解析列表页，卡片识别沿用 `video-toolbox.user.js` 模块 H 的思路：从 `a[href*="/neirong/"]` 向上爬到「只含一个影片编号」的容器（认 `li`、`.stui-vodlist__box`、`.module-item` 等），再取标题、封面、角标、演员文字。分页读「下页/上页」锚点与 `当前第 1 页，共 36569 个影片`、`1/762` 文案；筛选项从页面上的 `/vodshow/` 链接现场学，学不到的用内置兜底值。所以模板改类名不影响，改 URL 段结构才需要动 `SEG`。

## 抓取通道与代理模板

`fetchViaProxy()` 的顺序：目标域名在两站白名单内且桥可用 → 用户脚本桥；否则按代理模板顺序重试。桥的模块 Q 在 `video-toolbox.user.js`：Pages 页用 `win.postMessage` 收发 `__vtbBridge` 消息，脚本用 `GM_xmlhttpRequest`（`@connect *`）从浏览器出口取；403 或拿不到 cookie 时把任务写进脚本管理器存储，由同站标签页先试着回传当前页面 DOM，再用 `win.fetch(..., {credentials:'include'})` 与 GM 出口接力（心跳键 `vtb_bridge_peer_<origin>`，90 秒有效，队列 `vtb_bridge_jobs_v1`，8 秒超时）。全都不行时 `GM_openInTab` 后台开一个真实标签页，让浏览器自己完成 Cloudflare 验证，脚本只取现成 DOM，不去解挑战；同一域名 5 秒内只开一次，且 v3.35.50 起由 `verifyOnce()` 让并发请求共用**一次**验证。v3.35.47 起 `tab.close()` 只关**自己开的**这个验证标签页，不动用户已开的站点标签页。

**验证标签页为什么曾经「太快关掉」（v3.35.48 修复）**：Cloudflare 验证页和站点同一个域名，模块 Q 在 `@run-at document-start` 就会执行，旧版立刻写心跳，Pages 以为标签页已就绪 → 接力拿到验证页 HTML 判失败 → 马上 `close()`，此时验证还没做完；同域名 20 秒防重开又挡住下一次尝试，于是桥一直不通、回落公共代理全 403/404，看起来就是「全部又 404 了」。背景标签页还会被浏览器限速，旧的 15 秒等待也太短。现在站点标签页用 `pageReady()`（`htmlLike(document.documentElement.outerHTML)`）判定：**只有站点 DOM 真出现**才写心跳、才接队列任务；验证页既不写心跳也不写「失败」结果。`waitForPeer()` / `autoTab()` 有 45 秒验证预算并不断重试接力，只有拿到内容或预算耗尽才关标签页；页面重新加载后 `drainJobs()` 会主动清挂起任务，不必等下一次队列变更。防重开窗口内到达的其它请求不会炸开第二个标签页，而是等就绪后**用自己的 URL** 再接力一次（不复用别的请求 HTML，避免串页/串集）。桥超时从 30 秒放宽到 75 秒（v3.35.48），v3.35.50 收敛为首个请求 45 秒、之后 12 秒。GM 返回的 Cloudflare 验证页会被 `htmlLike()` 判为无效并转入接力。所以桥不通时先确认：工具箱已更新到 v3.35.51+、本页刷新过、并开着该站标签页。

模板是含 `{url}` 的 https 地址，可选 `{referer}`；`{url}` 会被替换成经 `encodeURIComponent` 编码的目标地址。**默认就是已部署的自建 Worker `https://vtb-proxy.mairiji.workers.dev/proxy?url={url}&referer={referer}`**（`app.js` 的 `DEFAULT_TPL` 与 `sw.js` 的 `DEFAULT_TPL` 一致），备用模板默认留空。旧的公共代理 `https://api.allorigins.win/raw?url={url}` / `https://corsproxy.io/?url={url}` / `https://api.codetabs.com/v1/proxy?quest={url}` 不转发 Referer、会限流，2026-12-31 实测对共青春影院的 HTML 全 403/404，**已从默认配置与文档默认值中移除**；旧版本写进 localStorage 的这几个模板会在 `loadSettings()` 时自动剔除，主模板回落到自建 Worker，用户手填的其它 Worker 不受影响。桌面版 exe 则完全不用外部代理：`desktop/src/server.js` 在本机接管 `/__vtb__/asset` 直连转发，并把 `/sw.js` 换成空直通版本（见 [desktop/ARCHITECTURE.md](../desktop/ARCHITECTURE.md)）。

播放地址、m3u8、图片这些不在两站白名单内的 CDN 域名仍走代理模板，`sw.js` 会把 m3u8 改写成本域地址、hls.js 只与本站通信。要让这些稳定，部署 `worker.js`：

1. 在 Cloudflare Workers 新建 Worker，把 `worker.js` 全文粘进去，部署，记下 `https://xxx.yyy.workers.dev`。
2. 在「代理设置」把第一个模板填成 `https://xxx.yyy.workers.dev/proxy?url={url}&referer={referer}`（当前默认已填好 `https://vtb-proxy.mairiji.workers.dev/proxy?url={url}&referer={referer}`），备用模板默认留空、不要再填公共代理。
3. 点「测试代理」，确认 `✓`，保存。

`worker.js` 做的事：`/proxy?url=…&referer=…` 按目标站补 `Referer`、透传 `Range`、返回 `Access-Control-Allow-Origin: *`，拒绝内网主机名，25 秒超时。它不记日志、不存数据。

**两条实情**：公共代理已确认不可用、不再作为回退，站页面只能靠用户脚本桥或自建 Worker；Pages 版 Service Worker 会把上游响应当整块 `ArrayBuffer` 缓冲再返回（分片通常几 MB），超大分片占内存且不做 `Range`/`206` 透传。要完整的流式转发与 Referer 控制，用桌面版 exe（本机 `/__vtb__/asset` 已实现 m3u8 改写、逐跳 SSRF 防护与 `Range`/`206` 流式转发）、本地 `npm start` 版或自建 Worker。

## 一条线路的一集只有一个地址

共青春影院的播放页会把**整部剧的播放列表**（所有集数、往往还含各线路）和**本集播放器地址**一起塞进页面脚本。旧实现把所有像 `m3u8` 的字符串收成候选再截前 8 条，于是「第 N 集」的地址列表其实是前 8 集的地址——不是这一集的 8 条线路，这也是换集恒播同一集的根因。现在 `resolvePlayPage()` 严格**只返回一条**：本集播放器配置 / iframe 的 `url=` 参数优先，其次按播放页 URL 的集号取整剧列表里那一条，再退到 `<video|source>` 标签，最后只试一个播放器框架；**绝不拿「页面脚本候选第一条」兜底**，因为那条正是整剧列表里的第 1 集地址（用户实测「标题第 172/144 集、画面却是第一集」的根因）。`extractStreams()` 现在对普通 `<script>` 里的整剧列表也跑 `playlistEntries()`，把「第NN集$地址」解析成 `{ep,url,explicit}` 并标 `playlist:true`；`player_aaaa.nid`/`link` 里的集号作为 `pageEp` 与 URL 集号比对，不一致直接判串页。出现在播放列表里却属于别集的地址一律不算本集地址，找不到该集条目就明确报错。缓存带 `v: 4`，v1/v2/v3 缓存（含已把第 1 集地址写到 172/144 名下的错数据）自动作废；地址列表还会写明「来源 本集播放列表 · 第N集」便于核对。

播放列表的写法不止「第NN集$地址#…」：还支持 `$$$` 分隔的多线路、没有集号标签的纯地址列表、`[{name:"第17集",url:"…"}]` 结构化数组，以及**普通脚本里一整个 m3u8 地址数组**（用户实测「页面候选 172 条」就属于这种，数组顺序即集号顺序）。**没有集号标签时，MacCMS 的 `nid` 就是列表里的第几条**，`resolvePlayPage()` 会按位置取本集（要求列表从第 1 条连续，或 `pageEp`/下集链接旁证），不会因为「没找到该集条目」而让每一集都解析失败；普通脚本必须长得像一份列表才收，避免把播放器配置里的单条地址误认成「列表第 1 条」。若提取器没能认出数组，客户端还有一层兜底：候选顺序 + 选集列表数量吻合（或 `pageEp`/下集链接旁证）时按 `nid` 取第 N 条，地址行标注「脚本地址第N条」；页面只有唯一一条不属于列表的地址时允许当「未确认 · 页面脚本」使用。仍然无解时，错误信息会带上「播放列表 N 条/带集号 M 条/按顺序 K 条，页面候选 X 条，框架 Y 个」的诊断数量，便于回报。

另外要分清两种「404」：如果报错是 `影片站页面抓取失败：…（代理的 403/404 是 WAF 拦截，不是地址失效）`，那是**抓播放页 HTML** 的浏览器验证没过，跟 m3u8 地址无关。v3.35.50 起桥在却失败时**不再回落必被 WAF 拦的 CORS 代理**（以前会喷一串 403/404 并拖几十秒），只重 ping 一次桥并给出可操作提示；打开一个共青春影院标签页、确认工具箱 v3.35.51+ 已启用并刷新本页即可。

## 为什么慢 / 怎么变快（v3.35.50）

1. **验证单飞**：模块 Q 的 `verifyOnce()` 按 `origin` 记忆一条「GM → 同站接力 → 后台验证标签页」链。同一域名的并发请求共享这次验证，只共享验证过程，**每个请求仍按自己的 URL 取内容**（不串页/串集）。心跳 2 秒、任务清理 1 秒，GM/接力超时 8 秒，防重开窗口 5 秒，验证预算仍 45 秒（背景标签页会被限速）。
2. **网页快点开**：`cloudSync()` 延后 4 秒，云端同步不与首屏目录 / 首次验证 / 起播抢同一条桥。
3. **快拿权限、快开视频**：`fetchViaProxy()` 把同 URL 并发/短时重复请求合并成一次；首个桥请求给 45 秒容纳一次验证，之后一律 12 秒快速失败；**线路测试整轮（`state.lineBusy`）与「正在验证」期间一律给 90 秒**，因为 16 条线路分 2 并发要连发多轮请求，12 秒会把还在途的线路整批掐断。`loadEpisode()` 不再 `await pickBestLine()` 等 8 条线路测速（就是那句「正在验证各线路是否可播 / 测速 / 读清晰度…」卡住的原因）：`guessLineEpisode()` 用已有评分立即挑一条起播，`measureLinesInBackground()` 后台测速（全部线路、上限 16 条、并发 2、`PROBE_TIMEOUT` 8 秒，与代理超时对齐），结果只影响后续选集；`resolveAndProbe(ep, {probe:false})` 在起播关键路径只做串集身份校验，跳过会打公共代理的严格分片探活。公共代理超时 20 → 8 秒，SW 上游 25 → 12 秒。

## 验证通过后不用刷新 / 不用再点一次（v3.35.50 / v3.35.51）

之前「自动开页过验证 → 页面卡住 / 解析失败，刷新或再点一次才好」的原因是**两侧超时不对齐**：脚本侧的链路（GM 8 秒 → 接力 8 秒 → 后台验证标签页最多 45 秒 → 再接力）可能超过页面给首个桥请求的 45 秒；页面超时后把 `bridgePending` 里的任务删掉，验证其实成功了、回包也到了，却被当成无人认领的消息丢弃，于是错误留在屏幕上，直到用户手动重试。

现在脚本模块 Q 在 `autoTab()` 开页和成功/失败时分别 `postMessage({kind:'status',phase:'verifying'|'ready'|'failed'})`。页面的 `onBridgeStatus()` 收到 `verifying` 会用 `extendBridgeTimers(BRIDGE_VERIFY_TIMEOUT = 90000)` 把在途请求的超时延长、提示「正在等待浏览器验证，完成后会自动重试」；收到 `ready` 就置 `bridgeWarm = true`，并调用 `retryAfterVerification()` 把此前因验证超时失败的操作自动重跑一次：目录页没卡片就重新 `loadCatalog()`，详情里失败的那一集（记录 `epHref` 且尚未起播）就重新 `loadEpisode()`。所以验证通过后会自己接着走，不需要刷新或再点一次；`fetchViaProxyRaw()` 在验证期间超时时还会记下 `verifyFailed`，只有它才会触发自动重试。刚验证完的 20 秒是宽限期（`bridgeGraceUntil`），新请求给 45 秒而不是 12 秒，因为脚本侧的 GM 8 秒 + 接力 8 秒可能刚好占满快超时；宽限期过后仍是「暖桥 12 秒快失败」。若验证预算耗尽，脚本发 `failed`，页面把在途超时收回 12 秒并自动继续重试目录，不会挂 90 秒。

**v3.35.51 补上两处「打开共青春就没然后 / 源测试测一半就全失败」**：
1. 旧版 `autoTab()` 一拿到**第一个**接力结果就 `closeTab()` 并发 `ready`。目录重试、换源面板「测试所有源信息」发出的后续请求还在 `gmFetch → relayFetch` 链上，队列里的任务已无人接（标签页没了），于是整批超时、被页面记成「本次没测到 / 解析失败」。现在脚本用 `holdTabUntilQuiet()` 统计 `inFlight`（Pages 页未回包的 `req` 数）与 `jobsPending()`（队列里还没被站点标签页接走的任务），**连续 4 秒没有在途请求且队列清空**（最多再留 3 分钟）才关标签页；`ready` 仍立刻通知页面，好延长超时与自动重试。
2. 页面侧新增 `scheduleCatalogRetry()`：`verifying`、`failed`、`ready` 与首屏 `loadCatalog()` 失败都会接上一条每 3 秒、最多 20 次的自动重试链，直到卡片出现就停；`restartCatalog()` 每次先删掉 `htmlPending` 里那个还挂在验证标签页上的旧请求，再重新发桥请求。空白页提示也改成「正在等浏览器验证并自动重试目录，不用点刷新」。换源面板测试按钮在测速中显示「测试中… 已测/共几条」，方便确认没有中途收工。

## 播放器内的线路简介、验证状态与诊断日志

**换线路时有简单介绍**：播放器内独立的 `换源` 面板（`#player-lines-panel`，点控制条的「换源」小按钮 `#btn-player-lines` 打开）给每条线路一整行：线路名与「当前」、画质/带宽、测速、广告标记、成功率；旁边就是「标记有广告 / 取消广告标记」。鼠标移上去或键盘聚焦时，顶上 `#player-lines-info` 给出「当前线路/预备切换：GX 线 · 1080p（8 Mbps）· 220 ms · 无广告标记 · 成功率 65% · 自动最佳线路：开」，完整文字也在 `title` 里。数据来自 `linePrefs`（`siteId:source` 的整条线路偏好），由 `measureLines()` 严格探活、量测耗时和读主清单分辨率/带宽后写入；没测过的线路会老实写「画质未验证 · 未测速 · 未验证可播」，不会编一个分辨率。开着「自动最佳线路」时后台测速结束会 `renderPlayerEpisodes()` 刷新这些介绍，标记/取消广告也会立刻刷新。面板竖向滚动可一览全部线路，不与 173 集棋盘挤在一起；`#player-lines-info` 在面板里，标记广告只保留每行自己的那颗按钮（面板顶部重复的 `#btn-player-ads` 与控制条蓝色「线路 X」徽标都已删除）。**详情页的四个操作已搬进播放器**：`#btn-player-line-test`（整合线路 · 测速选最佳，即「测试所有源信息」）、`#btn-player-fetch-ep`（重新解析选集）、`#btn-player-diagnostics` + `#player-diag-view`（诊断：线路评分与最近日志）与 `#btn-player-log-export`（导出日志）、`#btn-player-delete`（删除本片，会先收起播放器）；详情只留「自动最佳线路」开关。面板头部的 **「测试所有源信息」**（`#btn-player-line-test`）直接对当前这一集跑 `pickBestLine()`/`measureLines()`，把画质、速度、成功率与广告标记刷新到每行简介，并报出最佳线路；不用退回详情页点「整合线路 · 测速选最佳」。后台正好在测时会等它收尾再刷新，不重复打桥。

**「正在等待浏览器验证」不再在看片时出现**：这句 `#ep-status` 旧行为任何 `verifying` 都写，验证完成后也不清，于是一边在影院态看片、一边详情页还挂着「等待验证」。现在 `onBridgeStatus()` 检测到 `playCtx`（已有画面在播）就只记日志、不弹 toast、不写详情状态；`ready`/`failed` 时 `clearVerifyStatus()` 只在状态行仍是那句提示时恢复之前的内容（如「第1集 · 已就绪 · GX线」），期间更新过的「解析失败」等状态不会被抹掉。看片期间的验证多半是目录/下一集预取的后台任务，没必要扰民。

**可以导出日志**：`代理设置` 底部有「诊断日志」区，`<pre id="log-view">` 显示最近 14 条，旁边「导出日志 / 复制日志 / 清空日志」。`logEvent(kind, detail, level)` 是 400 条环形内存缓冲（刷新即清空，**不写 localStorage、不进 Drive、不上传**），记录：验证开始/完成/失败、桥抓取与代理模板失败（含 WAF 403/404 提示）、频道/选集解析失败、换源与广告标记、后台测速/最佳线路、播放错误换线路、每集缓冲完毕与失败片数、UI toast。导出为 `vtb-log-YYYYMMDD-HHMMSS.txt`，开头有时间、页面地址、脚本桥版本、浏览器 UA、缓存上限/播放代理/自动线路设置与 SW/Cache Storage 可用性，随后是带时间戳的逐条事件。**日志里可能有影片站 URL（抓取失败会带目标地址），导出是你自己点、下载到本机，交给排查前可自行删减。** 这样出问题不用再靠截图猜，回一份 txt 就能看出卡在哪一步。

## 详情保持简单：诊断折叠

详情弹窗默认只显示封面、两行简介、线路切换、`173 集` 这样的简短集数、选集棋盘，以及一行 `#ep-status` 状态（如「第172集 · 已就绪 · GX线」）。线路评分与地址诊断收在 `#diagnostics` 里，点「诊断」才展开；线路行是单行省略号、完整评分放 `title`，地址行只写「线路 · 可用」，完整 m3u8 放 `title`。这一来不会因为几行长长的诊断文字把选集棋盘挤变形，也不会让整块详情滚来滚去。「整合线路 · 测速选最佳」会自动展开诊断看结果，之后再点「收起诊断」即可。

## 无限翻页、跨剧隔离与换源独立面板

**发现页一次 10 页、滚过 5 页再 10 页**：`loadCatalogBatch(true)` 进场（切换筛选/刷新/桥补连也走它）顺序加载第 1～10 页，每页仍由 `loadCatalog(true, page)` 追加卡片而不清空已有结果；`catalogNextPage()` 按 `pager.current + 1` 和 `buildListUrl()` 推导下一页，站方分页条认不出「下页」也不会把 `pager.next` 为空当成已经到底。批次结束时记下内容高度 `catBatch.span` 与新增页页数，`catalogBatchThreshold()` 用 `base + span × 5 / pages` 算出「滚过 5 页」的位置；`scroll` 与 `IntersectionObserver` 双保险，一旦 `scrollY + innerHeight` 越过阈值就 `maybeLoadNextBatch()` 再拉下一批 10 页（11～20，依此类推）。本批卡片不足 5 页高度时滚到底也直接开下一批，而不是一次只追加 1 页；批次进度写进顶部状态条，哨兵提示写「自动加载更多（滚过 5 页再加载 10 页）… / 已经到底啦」。连续 3 页没有新卡片、到已知总页数或 200 页硬上限才停；单次桥失败只记 3 秒退避并自动再试一次（一批全空时退避后最多自动再拉 3 批），不会永久把翻页判死，手动「下一页」仍走追加。

**一部片的状态只属于一部片**：详情页的「相关推荐 / 猜你喜欢」常带别部剧的 `/bofang/{id}-{sid}-{ep}.html`，旧版 `extractMeta()` 把这些也收进 `episodes`，于是一部片的详情会出现另一部片的名字、集数与线路编号。现在按详情页自己的 `parseSiteUrl(canonical).id` 过滤（源文件 `lib/extract.mjs`，构建到 `pages/lib/extract.js`），`previewItem()`、`openDetailItem()` 再按 `detailEpisodes()` 洗一遍旧片库快照；`episodeStats()`、`findEpisode()`、`episodeSequence()`、`renderEpisodes()`、`playerLineNames()` 也统一走它。`loadEpisode()` 与 `resolveEpisode()` 遇到 id 不符的链接直接拦下，开另一部片详情时先 `closePlayer()` 收掉旧 `playCtx`；`streamOwners` 的 key 带上片 id，两部片共用一个 CDN 地址也不会被误判成串集。日志会写明「已剔除 N 条其它影片的选集链接」与每部片的集数/线路数，方便从导出的 txt 核对。

## 分片预缓冲与无缝连播

**允许缓冲多少：`代理设置 → 分片预缓冲上限（MB）`，默认 300 MB，填 0 关闭，最大 2000 MB；「清空缓存」可立即清掉。** 300 MB 按实测主清单 `BANDWIDTH=800000`（约 0.8 Mbps）算，约等于一整集 28 分钟（≈170 MB）再加下一集前半段；想缓存两整集就填 600 MB 以上。播放本身也会经 Service Worker 顺手缓存分片，所以这个上限是「主动预缓冲」的预算，播放器即时需要的分片不受它限制；缓存条目另有 1600 片的硬上限，超出淘汰最旧的。缓存只在本浏览器 Cache Storage（`vtb-segments-v1`），不进 Drive、不写 localStorage。

链路是 `app.js` 的 `runSegmentCache()` + `pages/cache.js` + `sw.js`：起播后读 m3u8（主清单最多跟一跳 variant），按集顺序、并发 2、低优先级地 `fetch` 每片并写进 Cache Storage；已缓存的直接跳过，从当前播放位置附近开始，避免和正在播的分片抢带宽。`sw.js` 在 hls.js 请求分片时先 `cache.match()`，命中就不打上游。**播放、探活、预缓冲、下载统一由 `mediaSource()` 决定地址口径**：Service Worker 已接管时用 `__vtb__/asset`，没接管（首装/浏览器验证期间，播放器本来就用直连地址起播）时直接用原始 m3u8/CDN 地址，不会再撞 Pages 的 404 而「什么都没缓存到」；直连分片被页面 CORS 拦下时 `segmentResponse()` 会退回播放代理同款的公共代理模板取二进制。`downloadCachedVideo()` 也按同一口径读本集清单，缓存没跑完甚至没有本集缓存账本时也能现取分片打包下载。**本集分片全部缓冲完后，如果有下一集会先备好下一集的播放计划（`resolveAndProbe` + `warmNext` 的片头即时缓冲），再接着缓存下一集的分片**，片尾 `onEnded()` 直接 `playPrepared()` 无缝衔接，不用等解析。换集 / 关播放器 / 改上限都会用 `cacheToken` 作废旧任务；预算满、清单读不到或分片失败都不会影响正在播的那一集。

进度**不再浮在画面上**，收进播放器的「选集」抽屉顶部：点选集才看到 `#cache-meter`，形如「第172集 34/86 片 · 68 MB/300 MB · 本集」加一条细进度条；切到下一集时会变成「第173集 … · 下一集」，`代理设置` 里还有「缓存内 N 片」的占用统计。

**哪一集缓冲好了**：`#cache-done` 一行直接写「已缓冲完 2 集：第172集、第173集」，抽屉里的集数按钮也会给整集缓存完的那一集加青色边框（`button.cached`，悬停写「✓ 整集已缓冲完，可无缝起播」），只缓冲了一部分的写 `预缓冲 34/86 片`（`button.caching`）。判定不是靠猜：`cacheSnapshot()` 记下每集的分片 URL 清单，`refreshCachedBadges()` 用 Cache Storage 的**真实条目**重新数一遍；被 1600 片上限淘汰、点「清空缓存」或预算改动后，标记会自动撤掉，不谎报已缓冲完。`代理设置` 的占用统计也附上「已缓冲完 N 集：…」。账本只存内存里的清单（不把视频写进 localStorage、不进 Drive），页面重载后重新缓冲时才会再认识这些集；缓存本身仍在 `vtb-segments-v1`。若某集有几片下载失败，进度条会写「本集完（N 片失败）」且不标为已缓冲完。

## 选集身份与串集防护

站方播放页里既有本集地址，也有整部剧的播放列表（MacCMS 的 `play_list`），旧版把候选地址截前 8 条再挑第一条可用，于是每一集都拿到第 1 集那条 `m3u8`——外部详情选集、播放器内选集、「下一集」全都播同一集。

- `extractStreams()` 现在额外返回 `current`（本集地址）、`playlist`（`{ep,url}` 整剧列表）与 `next`（`jump`/`link_next` 下集链接）：从 `player_aaaa` 等播放器配置的 `url`/`link` 字段、`<iframe src>` 的 `url=` 参数（含 URL 编码）里认本集地址，非严格 JSON 配置再从脚本的 `url=` 赋值兜底；`play_list` 等整剧列表打上 `playlist: true` 并按「第NN集$地址」解析出集号，`<video|source>` 标签打上 `trusted: true`。
- `resolvePlayPage()` 只认本集播放器地址、播放列表里按集号或按 `nid` 位置标出的那一条与 `video` 标签，全程只保留一条地址；播放器壳递归只试一个框架，且用 `pageEp` 与 `next` 交叉校验集号。`resolveEpisode()` 的缓存带 `v: 4`，v1/v2/v3 旧版缓存自动作废。
- `resolveAndProbe()` 先用 `jump` 交叉校验集号：下集链接落在所选集或更早，说明桥/标签页回传了错集，删缓存并明确报错；再用 `streamOwners`（地址 → 集链接）把已被别集播过的地址挡在探活之前，优先选 `current`，才选其他可用线路。
- `play()` 起播时登记地址归属并再次拦截串集；`loadEpisode()` 换集先 `stopPlayback()` 停掉旧画面，所以解析失败也不会继续播上一集。`renderStreamList()` 写明「第 N 集 · 本集 N 条线路 · 首选域名」，短提示也带上集号与 CDN 域名。

## 自动下一集与无缝衔接

- **选集一律以选中的那一集对象为准**：`findEpisode()` 把按钮点击、续看、预取都归一成 `ep` 对象，不再靠播放地址反查（同名/相对地址过去会错配到第 1 集）。`episodeSequence()` 按当前线路把集号去重排序，`nextEpisode()` 找下一集。`loadEpisode(ep)` 解析 → 并发探活 → 自动选第一条可用 → `play()`，解析失败会给出「重试这一集」，不会退回第 1 集。
- **下集播放**：进度条上的「下一集」小 icon 与 `ended` 事件都走 `playNext()`：自动解析下一集的播放页、自动选线路、自动起播，不需要回到详情抽屉。已经是最后一集时只提示，不跳转。
- **无缝衔接**：距片尾 `NEXT_LEAD = 60` 秒时 `prefetchNext()` 在后台跑 `resolveAndProbe()`，把下一集的地址解析、探活与 `warmNext()` 预缓冲（隐藏 video / 小缓冲 hls.js）做完，命中失败有 20 秒冷却避免反复打代理；`ended` 时若下一集计划已就绪，直接 `playPrepared()` 换源起播，不重新等解析。换集、出错换线路、关播放器都会清掉预缓冲，避免留下后台流量。
- **播放出错**：`onPlaybackError()` 先在本集剩下的线路里自动换一条（`tried` 记已试过的 URL），全试过才显示短提示并打开播放器内的「选集」抽屉；抽屉里可直接回退/改选任意集，`closePlayer()` 后详情抽屉的选集高亮也会同步，不必重新打开影片。
- 控制条自绘：原生 `<video controls>` 是浏览器 shadow DOM，没法往里插按钮，浮在上面的小 icon 又会和原生按钮重叠；现在 `.player-controls` 占真实布局高度，播放/暂停、进度、时间、静音/音量、`.player-tools` 三枚 24px 小 icon（选集 / 下一集 / 网页全屏）与「浏览器全屏」按钮全在同一行，彼此不重叠；头部只剩标题和关闭。`#btn-player-episodes` 列当前线路全部集数，`#btn-next-ep` 叫下一集，`#btn-fullscreen` 一个 icon 管网页内铺满的进入和退出（不申请浏览器真全屏）；`#btn-native-fs` 才申请 `requestFullscreen()`，`fullscreenchange` 把两种全屏状态绑在一起；两态用 `ico-in`/`ico-out` 与 `title`/`aria-label` 表示。点画面、空格/`k`、左右方向键、`m` 也都接到同一套控制，焦点在按钮/滑块上时不重复触发。

## 整合线路 · 自动最佳路线

一条线路的一集仍只有 1 个播放地址；这里是把**同一集在各线路的那一条**都取来比较，然后合成一条统一路线，不会再把整剧播放列表当成本集的 8 条线路。

- 「整合线路 · 测速选最佳」：并发抓该集在**所有**线路上的播放页（`LINE_LIMIT = 16`、并发 2，先测已知好用/没标广告的），每条用 `probeStream()` 探活（清单 + 分片真视频字节），记录耗时 `ms`；主清单里的 `BANDWIDTH` / `RESOLUTION` 由 `playlistQuality()` 读成带宽与分辨率。`mediaBytes()` 现在也认 fMP4 的 `moof`/`styp`/`sidx` 分片与 192/204 字节 TS 包，不会把能播的线路写成「分片不是视频数据」。`measureLines()` 只把确实验证成功/确实坏掉的结果按指数滑动平均写进 `vtb_line_prefs_v1`。
- `lineScore()`：确实不可播才是 `-1000`；有广告只扣 `ADS_PENALTY = 35` 分且分数保底为正，**依然是可选项**；可播 100 / 未探活或「本次没测到」 55 / 有警告 20，再加速度（最多 +30）、分辨率（最多 +20）、带宽（最多 +12）与历史成功率，最后排名。`pickBestLine()` / 后台选路优先「探活通过且无广告」，再退到「探活通过但有广告」，最后才是没测到的线路；`guessLineEpisode()` 与播放出错换线也用同样的软扣分。
- 广告没法自动验证：线路面板每行有「标记有广告 / 取消广告标记」，标记后**整条线路**只扣 35 分（保底为正），仍是自动/手动可选项；没有能播的无广告线路时会退到它，并清空 `lineChosenFor`/测速标记让全部线路重测；刚给当前线路标记广告且开着「自动最佳线路」，会立刻改用一条无广告线路播同一集。用户仍可在换源面板手动选用广告线路。
- 「自动最佳线路」开关写进 `settings.autoLine`：开启后本片第一次选集跑一次评估并锁定最佳线路，之后所有入口（详情选集、续看、下一集、片尾预取）都沿用这条线路的同一集号，不必每集重打所有播放页。手动「用这条」也能直接切换。
- 评分面板与广告标记目前只存本浏览器（不进 Drive 快照）；清晰度只能读主清单声明的带宽/分辨率，无法判断实际编码质量或片中广告。

**线路测试不再误判**：旧版只测前 4 条线路，且把桥/验证超时、WAF 403/404、空解析都写成「解析失败」并把成功率刷低；于是明明能播的线路被淘汰，只剩一条有广告的线路「可用」，自动最佳线路就每次都选它。现在全部线路都测（`LINE_LIMIT = 16`），`isTransientLineError()` 识别桥/验证/代理抖动，这类行只标 `cls: 'unknown'`、显示「本次没测到（桥/验证），稍后自动重测」，评分 55 且**不改动旧成功率**；`probeStream()` 的超时/连接失败同样降级为「本次探活未通过，仍可手动选用」，只有确实返回网页或不是清单才算坏线。`resolveEpisode()` 不再缓存空解析结果（旧缓存里的空结果也会被忽略重抓），`mediaBytes()` 认得 fMP4 媒体分片。脚本发 `ready` 后会清空 `lineMeasureFor`、在 30 秒冷却后重测全部线路，并自动重跑验证期间失败的那次「点集起播」（`pendingEpisodeRetry`），不用刷新也不用连点。`resumeEntry()` 续播前把卡片上的观看记录与 `item.progress` 对齐，避免「卡片写第12集、进去高亮第5集」；片库视图也不再挂发现页的「正在加载第 N 页…」提示。

全站滚动条是 6px 细条、透明轨道、滑块平时隐形，滚动/悬停时淡入（`bindScrollbarHints()` 临时加 `.scrolling` 约 700ms）。注意 Chrome 121+ 只要标准属性 `scrollbar-width`/`scrollbar-color` 非 `auto` 就会**忽略** `::-webkit-scrollbar-*` 伪类、画出系统默认的白色滚动条，所以标准属性只放在 `@supports (-moz-appearance: none)`（Firefox）里，Chrome 走 WebKit 伪类；v3.35.50 修掉了「还是白白一条」。

播放器里换源按钮的简介（分辨率/带宽、测速、成功率、广告标记）来自同一份 `linePrefs`，需要数字时开「自动最佳线路」、点换源面板里的「测试所有源信息」或详情页的「整合线路 · 测速选最佳」；详见「播放器内的线路简介、验证状态与诊断日志」。

**卡片与详情同一集**：卡片「继续观看」读 `store.continueEntries()`（`overlays.progress` 与 `item.progress` 按归一化片名取较新的一条），详情棋盘以前只看 `item.progress` 和残留的 `state.episode`，于是「卡片写第12集、进去高亮第5集」。现在 `effectiveProgress()` 用同样的键与较新规则取同一份进度，`progressEpisode()` 据此选集；`openDetailItem()` 打开详情就按它重设 `state.episode`，`renderEpisodes()` 按集号高亮（`curEp`）而不是按 `href`，切线路也保持同一集；`play()` 的续播位置与 `resumeEntry()` 的起播、详情页「整合线路」的兜底选集、验证完成后的重试都用这份进度。

播放器里也能直接标记：控制条有 `#btn-line-ads` 小按钮，标题写明当前线路，选集抽屉头写明线路名与广告状态；换源面板每行各有「标记有广告 / 取消广告标记」，不再有第二枚顶部广告按钮，控制条也不再有蓝色线路徽标。**换源同样在播放器里完成**：`#player-lines` 现在在独立换源面板里逐行列出所有线路，当前线路高亮、被标记广告的线路显示为橙色，点线路名就 `switchPlayerSource()` 把 `state.source`/`lineChosenFor` 设好并 `loadEpisode()` 播**当前同一集**的该线路地址（不是回到第 1 集、也不是只改默认线路），手动换源优先于后台测速；每行自己的广告按钮可直接给任意线路标记/取消，不必先切过去，标记当前线路会立刻避开广告线路。面板与选集抽屉互斥、都可关闭，173 集的棋盘不再被换源行压扁。点广告按钮标记的是**整条线路**（按 `siteId:source` 存偏好），不是单一一集；开启「自动最佳线路」时标记后会立刻重新评估并切到同一集的更佳线路，取消标记则恢复这条线路的优先级；诊断面板和换源面板都会写明「仍可选用」。全站滚动条统一为 6px 细条、平时隐形，滚动/悬停时才淡入（`bindScrollbarHints()` 给滚动元素临时加 `.scrolling`），Firefox 走 `scrollbar-color`。

## 数据与隐私

库、黑名单、观看记录、代理设置、目录筛选状态和同步摘要都在本浏览器 localStorage；云端副本只写你自己的 Google Drive `视频工具箱` 文件夹（`drive.file` 权限，脚本只能读写自己创建的文件），由工具箱的 Google 授权控制，令牌存在脚本管理器存储里、不传给网页。清浏览器数据会从 Drive 快照重新拉回来。两站页面与视频流由浏览器经你配置的代理取回，代理运营方能看到请求。

## 播放出错不再停在黑屏

`loadEpisode()` 一次只解析一条线路的播放页，所以 `plan.streams` 通常只有 1 条：旧版 `onPlaybackError()` 写着「尝试本集其它线路」却无路可换，`networkError / manifestLoadError` 之后就一直黑屏。现在 `onPlaybackError()` 会按 `linePrefs` 的评分把**同一集在其它线路上的播放页**逐条 `resolveEpisode()` 并直接起播（广告线路只排后面，照样会试到），用 `playbackFailoverGen` 避免 hls.js 同一次 fatal 连发多条时重复切换；还会跳过已被别集占用或本次试过的地址，全部试完才提示并打开选集抽屉。广告线路不再 `-1000` 硬排除，因此「唯一能播的那条恰好被标了广告」时也不会被自动选路排掉。

另外 `ensureSW()` 现在会等 `navigator.serviceWorker.controller` 真正出现（最多 3 秒），因为 `clients.claim()` 晚一拍时首个 `__vtb__/asset` 请求会拿到 GitHub Pages 的 404，表现为整批 `networkError / manifestLoadError`。等不到时 `attachMedia()` 直接退回原始 m3u8 起播，`probeStream()` 记 `unknown`（不写「解析失败」），`runSegmentCache()` 跳过预缓冲。

## 状态条：页面在做什么一目了然

顶部（与播放器内各镜像一条）`#activity` / `#player-activity` 直接由真实状态推导：**当前阶段文字 + `n/N` 进度条 + 已进行秒数**，每秒自己跳动一次，没有新日志也能看出没卡住。阶段依次为 Service Worker 接管、浏览器验证（显示目录自动重试 `n/20`）、测线路（`n/N` 条）、抓目录、后台缓冲分片（`n/N` 片）、正在播放、就绪（最近一条日志与多久之前）；空白目录页的提示也会写成「现在：…」，不再只留一句「这一页没有卡片」。验证完自动继续、测完自动选最佳线路都写在状态文字里，不用用户猜或点刷新。

## 播放成功就是最硬的验证

日志里出现过「Service Worker 已就绪但还没接管本页」，此时 `probeStream()` 旧版一律返回 `unknown`，于是六条线路全显示「画质未验证 · 未测速」，而画面其实已经用直连地址播起来了。现在：

- `ensureSW()` 等 `controllerchange` 并主动让 SW `claim()`（最多 10 秒），失败结论 15 秒后可重试，不把「没接管」钉死一整场；`sw.js` 增加 `message` → `clients.claim()`。
- SW 没接管时 `probeStream()` 改探**播放器真正用的直连地址**，照常量测画质/速度；只有浏览器 CORS 拦下这次 `fetch` 才记 `unknown`（`<video>`/hls.js 仍可能播得了），绝不误报坏线。
- `notePlaybackVerified()` 在 `loadedmetadata` / `timeupdate` / hls.js `LEVEL_LOADED` 时把**真实 `videoHeight`、起播耗时、hls.js 带宽估计、已实测可播**写回 `linePrefs`，`lineIntro()` 就显示 `608p（2.4 Mbps） · 起播 1.2 s（实测） · 已实测可播 · 成功率 …`，不再说「画质未验证 · 未测速」。
- `syncLineTestButton()` 在测速结束时还原按钮文字，不再留着「测试中… 6/6」。
- **通过验证却没画质**：媒体清单通常没有 `#EXT-X-STREAM-INF` 的 `BANDWIDTH/RESOLUTION`，`probeStream()` 现在用 `#EXTINF` 时长 + 分片 `Content-Length` 估出一个带宽线索（`segmentBitrateHint()`）；`measureLines()` 本轮没读到画质时保留上一轮的实测值，`linePrefs` 写 `probed: true`。于是 `lineIntro()` 对「验过但清单没写分辨率」显示 `画质未读到（清单没写分辨率）`，不再自相矛盾地写「画质未验证」；有 `608p（0.8 Mbps）` 这类线索时照常显示。

## 广告：能快进的和快进不了的

两类广告分开处理，语义不再混在一起：

- **片中插播广告（可快进屏蔽）**：播放器控制条新增「屏蔽广告片段」icon，打开面板后点「标记广告起点」，播到广告结束点「标记终点并保存」。片段按 `片id:集号:线路` 存在 `vtb_skip_ranges_v1`，排序合并重叠、单集最多 20 段；`timeupdate` 里 `enforceSkipRanges()` 一旦落进片段就把 `currentTime` 直接跳到终点后 0.08 秒，并用 gen+3 秒去重防抖。因为 `runSegmentCache()` 已经把本集分片按序写进 Cache Storage，跳过去通常已在缓冲区，属于无缝续播。换集/换线会清掉未完成的「起点」。
- **画面广告（快进不了）**：换源面板逐行的「标记画面广告」现在专指赌博横幅、叠在画面上的浮层等快进也躲不掉的广告；标记后只把整条线路降优先度、仍可选用，文案写明「快进不了」。控制条那颗广告 icon 的提示同步改成「无法快进屏蔽的画面广告」。点标记时 `holdPlayerPanels()` 会保住换源面板不跟着控制条淡出，标记完仍留在面板里。
- **样本广告视频到手之后的路线**：用户可用换源面板的「下载影片」把本集缓存拼出来剪一段广告发来；届时可在这份缓存上比对画面（按分片/时间点）自动生成屏蔽片段，不必每次手动标记。当前缓存是**逐分片**存在 Cache Storage（`vtb-segments-v1`，上限 2000 MB），不是一个整 mp4：下载时按清单顺序把分片合成 `.ts`，fMP4 清单会读 `#EXT-X-MAP` 补上初始化片并输出 `.mp4`；缓存里缺的片才现取，打包进度 `n/N` 走状态条。

## 面板与状态条的隐藏规则

影院态静置 2.6 秒后 `controls-hidden` 同时淡出控制条、标题栏、**换源面板 / 选集抽屉 / 屏蔽片段面板**；鼠标一动就一起回来。三个面板互斥（换源、选集、屏蔽片段）。在换源面板里点按钮、尤其是标记画面广告时 `holdPlayerPanels()` 会暂缓这次淡出，避免「一标记广告面板就没了」。播放器内的状态条默认隐藏，只有鼠标靠近顶部（≤72px）才淡入，离开（>140px）或 2.5 秒后收起；顶部全局状态条不受影响。**状态条全站只留这一条**：原先在下方闪一下就消失的 `#toast` 横条连同样式已删除，`toast()` 改成把短提示写进 `state.uiNote`，由 `activityStatus()` 的 `notice` 阶段显示在顶部状态条，4 秒后自动过期。换源面板每行改用中性类名 `marked-line`（不再叫 `ad-line`，避免广告拦截扩展按 `ad-*` 规则把已标记广告的整行隐藏），`.plp-row` 显式 `display/visibility/opacity`，面板头 `#plp-count` 写「已列出 6/6 行」方便一眼看出是否又被扩展挡掉。

## 本地开发与测试

```bash
cd video-library
npm install                    # 含 devDependency jsdom，供目录解析测试用
node tools/build-pages.mjs     # 重新生成 pages/lib 与 vendor/hls.min.js
npm test                      # 26 组单测 + Node 版端到端 + SW 改写 + 内置目录 + Pages 链路 + DOM + 桥 + 云端同步 + 新功能 + 控制条 + 播放器逻辑 + 选集身份 + 线路整合 + 分片预缓冲 + 快起播 + 验证状态 + 播放器换源/广告与按集缓存 + 线路简介/验证状态/诊断日志 + 无限翻页/跨剧隔离 + 进度对齐/换源面板测试 + 进场自动恢复/完整源测试 + 播放器内操作/广告备选 + 状态条/实测验证 + 广告片段快进/下载影片 + 批量翻页/单状态条/画质说明/直连缓存下载/换源 6 行 + 第二十五轮 BUG 修复契约/双端镜像/Worker SSRF
python3 -m http.server 8792 -d /tmp/pages-root   # /tmp/pages-root/video-toolbox 指向仓库根目录
```

`test/catalog.mjs` 用 jsdom 夹具验证 12 段 URL、卡片/封面/角标、懒加载封面、分页与筛选解析；`test/pages-flow.mjs` 用本地假上游跑通 频道列表 → 卡片 → 详情预览 → 选集 → 播放地址 → m3u8 改写；`test/sw.mjs` 验证 Pages 专有的 Service Worker 改写与参数校验；`test/bridge.mjs` 把 `video-toolbox.user.js` 模块 Q 的**实际源码**抽出来放进 vm 里，用两个模拟标签页验证协议契约、GM 成功、403 后同站接力、白名单与跨站拒绝、Drive 同步与动作白名单；`test/pages-sync.mjs` 验证 `store.js` 的叠加层/双向合并、废弃 UI 清理，并把 WORKER 的真实源码放进 vm 验证 Drive 快照的形状/摘要/规范顺序校验与命令白名单；`test/pages-player.mjs` 把 `app.js` 播放段的真源码放进 vm，用假 DOM 跑通进场铺满、片尾预取、无缝衔接、自动下集、出错换线路与全屏按钮合并（每集用不同地址）；`test/pages-controls.mjs` 把 `bindPlayerControls()` 真源码放进 vm，用假 DOM 验证播放/进度/音量/全屏同行且真全屏只由按钮申请；`test/pages-lines.mjs` 把选路真源码放进 vm，用 4 条与 10 条线路的假上游验证可播/速度/画质评分、广告软扣分、更好的第 7 条线路胜出、桥超时不写成解析失败、验证完成后重测全部线路与「整合成一条路线」；`test/pages-verify.mjs` 用真源码验证延长在途超时、`ready` 自动重试目录/同集、回包不丢，并核对缓存进度确实收进选集；`test/pages-speed.mjs` 把起播段真源码放进 vm，验证自动线路开启时后台测速挂着也能立刻起播、关键路径不探活；`test/pages-cache.mjs` 用真的 `pages/cache.js` 与 `app.js` 预缓冲段验证预算钳制、顺序缓存、并发不超预算、进度刷新、本集完接下一集并备好无缝衔接计划，还核对 `sw.js` 分片缓存命中；`test/pages-player-lines-cache.mjs` 用真源码 + 假 DOM 验证抽屉内换源播同一集、整线广告标记可切换、缓存账本按 Cache Storage 真实条目给出「已缓冲完哪几集」并在淘汰后撤销标记；`test/pages-log.mjs` 把日志模块、桥状态段与换源简介段的**真源码**放进 vm，验证分辨率/广告简介、看片时不写「正在等待浏览器验证」、验证完成/失败恢复集状态，以及日志环形上限、视图、导出/复制的环境头与内容；`test/pages-progress-ui.mjs` 用真的 `Store`/`continueEntries()`、jsdom 的 `index.html` 与 `effectiveProgress`/`progressEpisode`/`renderEpisodes`/`resumeEntry` 真源码，验证卡片第12集与详情/续播/各线路高亮一致、重复广告按钮与蓝色徽标已删，并把换源面板「测试所有源信息」的绑定放进 vm 跑一遍；`test/pages-infinite-isolation.mjs` 把目录追加/哨兵/归属函数的真源码放进 vm，验证无「下页」链接时按 URL 规则继续翻、桥超时不永久判死、已知总页数/200 页硬上限，以及别部剧的播放链接不会成为选集/线路/地址归属；`test/pages-boot-lines.mjs` 用桥状态段、首屏重试链、`restartCatalog()` 与 `fetchViaProxyRaw` 的真源码配合可控定时器，验证 verifying/failed/ready 下目录自动重拉到出现卡片、不复用旧请求、线路测试与验证期间给 90 秒、探活 8 秒，并核对脚本 3.35.51 的标签页保持常量；`test/bridge.mjs` 新增「多个线路请求连续发出时标签页不能先关」场景；`test/pages-episodes.mjs` 用站方形状的播放页夹具（整剧 `play_list` + 本集 iframe 的 `url=` + `jump=`）把 `resolvePlayPage`→`resolveEpisode`→`resolveAndProbe` 真源码跑一遍，验证每集解析出自己的地址、错页与旧缓存不串集、空解析结果不会被永久缓存。

`test/pages-skip-download.mjs` 验证广告片段合并/快进/删除、面板互斥、状态条靠近顶部、缓存打包下载（含 fMP4 初始化片）；`test/pages-batch-cache-visibility.mjs` 用真源码 + vm 验证进场 1～10 页、滚过 5 页触发 11～20 页、`toast()` 短提示并入顶部状态条、画质说明与旧画质保留、换源 6 条线路（3 条已标广告）全列出且无 `ad-*` 类名、SW 未接管时直连缓存/代理回退/打包下载；`test/pages-activity.mjs` 验证状态条各阶段（验证/测线路 n/N/抓目录/缓冲/播放/空闲）、空白页提示、测速按钮还原与「实测起播写回分辨率/耗时/带宽」；`test/pages-player-actions.mjs` 验证「整合线路/重新解析选集/诊断/删除」都搬进播放器换源面板、广告线路只软扣分仍可选、播放出错真的解析本集其它线路，以及播放器内诊断区显示线路评分与日志；`index.html` 全用相对路径，放在任意子目录都能工作；Service Worker 的 scope 是脚本所在目录。

## 播放地址探活与集数口径

`loadEpisode()` 解析出地址后并发上限 3、单条 6 秒超时逐条探活：请求走与播放完全相同的 `__vtb__/asset` 通道（`sw.js` 会把清单里的分片改写成同域地址），带 `Range: bytes=0-8191` 取一小段；`m3u8` 额外探第一片分片，主清单最多跟一跳到 variant。**HTTP 206 只说明清单能取**：分片还必须返回真视频字节（MPEG-TS 同步字节 `0x47`、fMP4 `ftyp`、WebM、ID3 或嵌套清单），网页/JSON 错误页、普通文本和假分片一律标成坏地址。状态分「可用 / 分片 403 / 分片返回错误页 / 分片不是视频数据 / 分片不可达 / 超时 / 防盗链 403」，坏地址置灰但仍可手动点，自动播放只挑第一条「可用」。

集数与链接数分开：`episodeStats()` 按 `new Set(episodes.map(e => e.ep)).size` 算集数，按 `source` 算线路数，`episodes.length` 只是链接总数。一部 26 集、6 条线路的片在卡片上只显示「26 集」，详情里显示「26 集 / 156 个链接」，不再把 156 当集数，也不在卡片上写线路数。

`play()` 一打开播放器就调 `enterCinema()`：加 `.cinema` 铺满视口（控制条在底部占真实高度、video 用 `object-fit: contain` 填满剩余空间），`enterCinema()`/`toggleCinema()` 都**不申请 `requestFullscreen()`**，所以网页全屏不会自己变成浏览器真全屏；影院态下标题栏与自绘控制条在停止操作约 2.6 秒后淡出，鼠标移动、暂停或悬停控制条立即回来；控制条上的「网页全屏」小 icon 管进入和退出铺满态，「浏览器全屏」按钮才申请真全屏，`fullscreenchange` 把两者绑在一起（进入保持铺满、Esc 退出一起收掉），图标与提示文字随之切换；关播放器时先退出全屏，影院态 Esc 第一次退回普通面板、第二次才关播放器。播放器下方不再有常驻的「线路：1…」详情行，短提示浮在画面上方且 `pointer-events:none`，不遮挡控制条。

详情抽屉的布局是稳定的：`.detail-body` 与 `.ep-list`/`.stream-list` 都用 `scrollbar-gutter: stable` 预留滚动条槽位，`.detail-body > *` 设 `flex: 0 0 auto` 不让选集棋盘被压缩，`.stream-list` 自己 `max-height: 116px; overflow-y: auto`。所以选完集后出现地址诊断区时，上方格子不会被挤压、列数也不会因为滚动条出现而重排变形。

## 第二十五轮 BUG 修复（逐条核真后落地）

对照 `video_toolbox_bug_fix_plan.md` 核对 `a8b0c90` 基线：18 条里 **17 条属实**，只有 **BUG-04 已不成立**——当前 `downloadCachedVideo()` 用 `state.cache?.key === epKey` 取本集清单，缺记录时 `await mediaSource(ctx.stream, ctx.ep.href)`，没有计划里说的「无 key 校验 `state.cache?.src`」兜底，因此没有照抄会回退直连缓存/下载的 `assetUrl()` 方案。计划的「`lib/*` 与 `pages/lib/*` 全为镜像」也不准确：服务端 `lib` 有 6 个模块、静态版只镜像其中 3 个；`test/bugfix-25.mjs` 会对 `pages/lib` 里实际存在的每一份做逐字比对。

已修的行为：桥的 `syncPull()` 解析本机 JSON 进度、`drainJobs()` 在途去重、接力队列先清完成项再按 50 条限长、同步快照 `files` 形状校验、`postMessage` 限定同源、200 验证页明确报错与冷却时间戳只在开标签页成功后写；`buildDetailUrl('gqc')` 改回 `/neirong/`（双端镜像）；目录解析的筛选标签只登记真正变化的字段、页码优先读分页容器、片名放宽到精确角标匹配；`worker.js` 拦私网/十进制/十六进制/IPv4 映射地址并逐跳校验 302；预缓冲中途续播不再谎报「已缓冲完」、缓存字节与失败数分开、SW 不缓存 HTML 错误页且尊重预算开关/Range、关播放器收起广告片段面板；服务端畸形路径与非法 URL 返回 400、已发头异常直接断连；`pulled.progress.entries` 复用 `normalizeOverlays()` 校验；DNS rebinding 时间差只在 `lib/fetch.mjs` 注释里说明（纯本地工具，暂不改连接层）。`test/bugfix-25.mjs` 是这些契约的第 26 组单测。
