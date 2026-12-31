# 影片整理库 · GitHub Pages 静态版

同一个片库的浏览器版，部署在 `https://gt-not-gd.github.io/video-toolbox/video-library/pages/`。GitHub Pages 只发静态文件，跑不了 `server.mjs`，所以这一版把后端三件事搬到浏览器：

| 服务端版做的事 | Pages 版怎么做的 |
| --- | --- |
| 抓四站 HTML | 浏览器经 CORS 代理模板取页面；`app.js` 的 `fetchViaProxy()` 按模板顺序重试 |
| HLS 代理 + m3u8 改写 + Referer | `sw.js`（Service Worker）拦截 `__vtb__/asset`，取上游并把分片/子列表/`#EXT-X-KEY URI` 改写成同域地址；hls.js 1.7.4 从 `vendor/hls.min.js` 本地加载 |
| `data/library.json` | `localStorage` 的 `vtb_library_v1`，整库靠「导出 / 恢复」JSON 备份 |

`lib/sites.js`、`lib/extract.js`、`lib/playlist.js` 由 `../tools/build-pages.mjs` 从 `../lib/*.mjs` 生成，和本地版共用同一套站点规则与解析逻辑。改了 `lib/` 后跑 `node tools/build-pages.mjs` 再提交。

## 启动与验证

1. 打开 `https://gt-not-gd.github.io/video-toolbox/video-library/pages/`（GitHub Pages 从 `main` 根目录发布，推上去后约 1 分钟生效）。检查页面出现「我的影片整理库」，状态栏显示 `Service Worker 就绪 · m3u8 本地改写`；浏览器需 Chrome / Edge 等支持 Service Worker 的 HTTPS 环境。
2. 点「代理设置」→「测试代理」。检查每行结果：`✓ 主机名 → HTTP 200, N 字节` 表示该模板可用；`✗` 表示代理不通或返回内容不对。测试探针是 `raw.githubusercontent.com` 上本仓库的 README。
3. 点「导入链接」，粘贴四站详情页或频道列表页地址 →「开始导入」。检查结果框出现 `完成：新增/合并「站名」N 集` 或 `完成：翻 X 页找到 Y 部…`。
4. 点卡片 → 选集按钮 → 检查列出播放地址；点一条 → 检查出现播放窗口与画面。进度存本地，下次打开同集续播。

## 代理模板

模板是含 `{url}` 的 https 地址，可选 `{referer}`；`{url}` 会被替换成经 `encodeURIComponent` 编码的目标地址。默认 `https://api.allorigins.win/raw?url={url}`，备用 `https://corsproxy.io/?url={url}` 与 `https://api.codetabs.com/v1/proxy?quest={url}`。

公共代理**不转发 Referer**、会限流、常被目标站或代理自身拦截。要稳定用，部署 `worker.js`：

1. 在 Cloudflare Workers 新建 Worker，把 `worker.js` 全文粘进去，部署，记下 `https://xxx.yyy.workers.dev`。
2. 在「代理设置」把第一个模板填成 `https://xxx.yyy.workers.dev/proxy?url={url}&referer={referer}`，备用模板清空。
3. 点「测试代理」，确认 `✓`，保存。

`worker.js` 做的事：`/proxy?url=…&referer=…` 按目标站补 `Referer`、透传 `Range`、返回 `Access-Control-Allow-Origin: *`，拒绝内网主机名，25 秒超时。它不记日志、不存数据。

**两条实情**：公共代理能否取到四站页面取决于当天代理和目标站的状态，没在这里验证过；Service Worker 目前把上游响应当整块 `ArrayBuffer` 缓冲再返回（分片通常几 MB），超大分片会占内存，且不做 `Range`/`206` 透传。要完整的流式转发与 Referer 控制，用本地 `npm start` 版或自建 Worker。

## 数据与隐私

库、黑名单、进度、代理设置全在这个浏览器的 localStorage 里，不上传；清浏览器数据会清掉库，先「导出」。恢复会覆盖当前库。四站页面与视频流由浏览器经你配置的代理取回，代理运营方能看到请求。

## 本地改静态版

```bash
cd video-library
npm install
node tools/build-pages.mjs     # 重新生成 pages/lib 与 vendor/hls.min.js
python3 -m http.server 8792 -d /tmp/pages-root   # /tmp/pages-root/video-toolbox 指向仓库根目录
npm test                      # 本地版单测与端到端仍要全绿
```

`index.html` 全用相对路径，放在任意子目录都能工作；Service Worker 的 scope 是脚本所在目录。
