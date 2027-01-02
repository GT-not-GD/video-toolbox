import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'pages');
const app = await fs.readFile(path.join(ROOT, 'app.js'), 'utf8');
const html = await fs.readFile(path.join(ROOT, 'index.html'), 'utf8');
const css = await fs.readFile(path.join(ROOT, 'style.css'), 'utf8');
const storeSource = await fs.readFile(path.join(ROOT, 'store.js'), 'utf8');

// 抽取 app.js 里真正发出去的辅助函数源码来跑，不复制一份逻辑到测试里。
const start = app.indexOf('// 并发上限固定的有界映射');
const mid = app.indexOf('async function fetchViaProxy', start);
const probeStart = app.indexOf('// 逐条探活', mid);
const end = app.indexOf('async function resolvePlayPage', probeStart);
assert.ok(start > 0 && mid > start && probeStart > mid && end > probeStart, '未找到辅助函数区间');
// 只取纯函数，避开顶层 await、DOM 绑定与 import.meta（这些由 DOM/链路测试覆盖）。
const helpers = app.slice(start, mid) + app.slice(probeStart, end);

const TPL = 'https://proxy.example.net/proxy?url={url}&referer={referer}';
// 与线上 assetUrl() 等价：探活走 __vtb__/asset（Service Worker 会把清单里的分片改写成同域地址）。
const assetUrl = (target, referer = '') =>
  'https://pages.example/__vtb__/asset?url=' + encodeURIComponent(target) +
  (referer ? '&referer=' + encodeURIComponent(referer) : '');
let calls = [];
let rules = [];
const ctx = {
  togglePlayerLines: () => {},
  togglePlayerEpisodes: () => {},
  renderSkipList: () => {},
  enforceSkipRanges: () => {},
  renderSkipTime: () => {},
  togglePlayerSkip: () => {},
  holdPlayerPanels: () => {},
  wakeControls: () => {},
  renderActivity: () => {},
  logEvent: () => {}, episodeBelongs: () => true, detailEpisodes: (it) => (it?.episodes || []),
  console, URL, Uint8Array, TextDecoder, Response, AbortSignal, Date, Error, JSON, String, Number, Set, Map,
  PROBE_TIMEOUT: 6000,
  ensureSW: async () => true,
  assetUrl,
  settings: { tpl: TPL, playProxy: true },
  fetch: async (url, opts) => {
    calls.push({ url, opts });
    const rule = rules.find((r) => url.includes(r.match));
    if (!rule) throw Error('意外的探活地址 ' + url);
    if (rule.throw) { const e = new Error(rule.throw); e.name = rule.name || 'TimeoutError'; throw e; }
    return new Response(rule.body, { status: rule.status || 200, headers: { 'content-type': rule.type || 'application/octet-stream' } });
  },
};
vm.createContext(ctx);
vm.runInContext(helpers, ctx, { filename: 'pages-app-helpers.js' });
const episodeStats = vm.runInContext('episodeStats', ctx);
const probeStream = vm.runInContext('probeStream', ctx);
const mapLimit = vm.runInContext('mapLimit', ctx);
const mediaBytes = vm.runInContext('mediaBytes', ctx);
const firstMediaLine = vm.runInContext('firstMediaLine', ctx);

// 第九轮：把选集相关的纯函数也抽真源码跑，验证「选中哪一集」不再靠地址反查落到第 1 集。
const epStart = app.indexOf('function findEpisode(item, ref) {');
const epEnd = app.indexOf('function renderPlayerEpisodes()', epStart);
assert.ok(epStart > 0 && epEnd > epStart, '未找到选集辅助函数区间');
ctx.state = { source: '' };
ctx.parseSiteUrl = (u) => {
  const m = /\/bofang\/(\d+)-(\d+)-(\d+)\.html/.exec(String(u));
  return m ? { kind: 'play', site: 'gqc', id: m[1], sid: m[2], ep: Number(m[3]) } : null;
};
vm.runInContext(app.slice(epStart, epEnd), ctx, { filename: 'pages-episode-helpers.js' });
const findEpisode = vm.runInContext('findEpisode', ctx);
const episodeSequence = vm.runInContext('episodeSequence', ctx);
const nextEpisode = vm.runInContext('nextEpisode', ctx);

// 5. 26 集 × 6 条线路 = 156 个链接，但集数是 26；卡片上不再显示线路数。
{
  const links = [];
  for (let ep = 1; ep <= 26; ep++) {
    for (let sid = 1; sid <= 6; sid++) {
      links.push({ ep, sid: String(sid), source: `线路${sid}`, href: `https://gqc2.top/bofang/7-${sid}-${ep}.html` });
    }
  }
  assert.equal(links.length, 156);
  const plain = (x) => JSON.parse(JSON.stringify(x));
  assert.deepEqual(plain(episodeStats({ episodes: links })), { episodes: 26, sources: 6, links: 156 });
  assert.deepEqual(plain(episodeStats({ episodes: [] })), { episodes: 0, sources: 0, links: 0 });
  assert.deepEqual(plain(episodeStats({})), { episodes: 0, sources: 0, links: 0 });
}

// 6. 逐条探活：并发上限、真实分片字节、错误页与假 206 一律不算可用。
{
  let active = 0, peak = 0;
  const out = await mapLimit(Array.from({ length: 9 }, (_, i) => i), 3, async (x) => {
    active++; peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, 5));
    active--;
    return x * 2;
  });
  assert.equal(peak, 3);
  assert.equal(out.length, 9);
  assert.equal(out[8], 16);
}
{
  const href = 'https://gqc2.top/bofang/7-1-1.html';
  const stream = (url, type = 'mp4') => ({ url, type, source: '页面脚本', referer: href });
  // TS 分片：0 与 188 字节都是 0x47 同步字节；其余是典型「清单能取但播不了」的响应。
  const ts = new Uint8Array(376); ts[0] = 0x47; ts[188] = 0x47;
  const fmp4 = new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
  const list = (seg) => `#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:10\n${assetUrl(seg)}\n`;
  const cases = [
    { match: 'good.mp4', body: 'video-bytes', type: 'video/mp4', status: 206 },
    { match: 'blocked.mp4', body: 'no', status: 403 },
    { match: 'page.mp4', body: '<!doctype html><html>验证页</html>', type: 'text/html' },
    { match: 'slow.mp4', throw: 'The operation was aborted due to timeout' },
    { match: 'good.m3u8', body: list('https://cdn.example.net/good.ts'), type: 'application/vnd.apple.mpegurl' },
    { match: 'good.ts', body: ts },
    { match: 'html.m3u8', body: list('https://cdn.example.net/html.ts'), type: 'application/vnd.apple.mpegurl' },
    { match: 'html.ts', body: '<!doctype html><html>错误页</html>', type: 'text/html' },
    { match: 'fake.m3u8', body: list('https://cdn.example.net/fake.ts'), type: 'application/vnd.apple.mpegurl' },
    { match: 'fake.ts', body: 'not-video-bytes-at-all' },
    { match: 'denied.m3u8', body: list('https://cdn.example.net/denied.ts'), type: 'application/vnd.apple.mpegurl' },
    { match: 'denied.ts', body: 'no', status: 403 },
    { match: 'master.m3u8', body: '#EXTM3U\n' + assetUrl('https://cdn.example.net/variant.m3u8'), type: 'application/vnd.apple.mpegurl' },
    { match: 'variant.m3u8', body: list('https://cdn.example.net/good.ts'), type: 'application/vnd.apple.mpegurl' },
    { match: 'fmp4.m3u8', body: list('https://cdn.example.net/init.mp4'), type: 'application/vnd.apple.mpegurl' },
    { match: 'init.mp4', body: fmp4 },
    { match: 'moof.m3u8', body: list('https://cdn.example.net/moof.mp4'), type: 'application/vnd.apple.mpegurl' },
    { match: 'moof.mp4', body: new Uint8Array([0, 0, 0, 24, 0x6d, 0x6f, 0x6f, 0x66, 0, 0, 0, 0]) },
    { match: 'm2ts.m3u8', body: list('https://cdn.example.net/m2ts.ts'), type: 'application/vnd.apple.mpegurl' },
    { match: 'm2ts.ts', body: (() => { const b = new Uint8Array(384); b[0] = 0x47; b[192] = 0x47; return b; })() },
    { match: 'direct.m3u8', body: list('https://cdn.example.net/direct.ts'), type: 'application/vnd.apple.mpegurl' },
    { match: 'direct.ts', body: ts },
    { match: 'corsfail.m3u8', throw: 'Failed to fetch', name: 'TypeError' },
  ];
  rules = cases; calls = [];
  const good = await probeStream(stream('https://cdn.example.net/good.mp4'), href);
  assert.equal(good.cls, 'ok');
  assert.match(good.label, /可用/);
  assert.equal(calls[0].opts.headers.Range, 'bytes=0-8191');
  assert.match(calls[0].url, /__vtb__\/asset/, '探活必须复用播放通道');
  assert.equal((await probeStream(stream('https://cdn.example.net/blocked.mp4'), href)).label, '防盗链 403');
  assert.equal((await probeStream(stream('https://cdn.example.net/page.mp4'), href)).label, '返回网页（不是视频）');
  assert.equal((await probeStream(stream('https://cdn.example.net/slow.mp4'), href)).label, '超时');

  const okList = await probeStream(stream('https://cdn.example.net/good.m3u8', 'm3u8'), href);
  assert.equal(okList.cls, 'ok', JSON.stringify(okList));
  assert.ok(calls.some((c) => c.url.includes('good.ts')), 'm3u8 应探第一片分片');
  assert.equal((await probeStream(stream('https://cdn.example.net/html.m3u8', 'm3u8'), href)).label, '分片返回错误页');
  assert.equal((await probeStream(stream('https://cdn.example.net/fake.m3u8', 'm3u8'), href)).label, '分片不是视频数据');
  assert.equal((await probeStream(stream('https://cdn.example.net/denied.m3u8', 'm3u8'), href)).label, '分片 403');
  assert.equal((await probeStream(stream('https://cdn.example.net/master.m3u8', 'm3u8'), href)).cls, 'ok', '主清单跟一跳到 variant');
  assert.equal((await probeStream(stream('https://cdn.example.net/fmp4.m3u8', 'm3u8'), href)).cls, 'ok', 'fMP4 分片');
  assert.equal((await probeStream(stream('https://cdn.example.net/moof.m3u8', 'm3u8'), href)).cls, 'ok', 'fMP4 moof 媒体分片也是能播的视频');
  assert.equal((await probeStream(stream('https://cdn.example.net/m2ts.m3u8', 'm3u8'), href)).cls, 'ok', '192 字节 TS 包也是能播的视频');
  assert.equal(mediaBytes(new Uint8Array([0x47])), false, '不足 8 字节不算视频');
  assert.equal(mediaBytes(new Uint8Array([0, 0, 0, 16, 0x73, 0x74, 0x79, 0x70])), true, 'styp 分片头');
  assert.equal(firstMediaLine('#EXTM3U\n#EXT-X-VERSION:3\n/a.ts\n'), '/a.ts');

  ctx.settings.playProxy = false;
  assert.equal((await probeStream(stream('https://cdn.example.net/good.m3u8', 'm3u8'), href)).cls, 'untested');
  ctx.settings.playProxy = true;
  // SW 没接管时探的是播放器真正用的直连地址：能取到清单就照常实测画质/速度。
  ctx.ensureSW = async () => false;
  const direct = await probeStream(stream('https://cdn.example.net/direct.m3u8', 'm3u8'), href);
  assert.equal(direct.cls, 'ok', 'SW 未接管时也要用直连地址实测出可播线路');
  assert.equal(direct.label, '可用');
  const cors = await probeStream(stream('https://cdn.example.net/corsfail.m3u8', 'm3u8'), href);
  assert.equal(cors.cls, 'unknown', '直连 CORS 拦下 fetch 不算坏线，播放仍可能正常');
  assert.match(cors.label, /播放不受影响/);
  ctx.ensureSW = async () => true;
  ctx.settings.playProxy = true;
}

// 6b. 选集对象化：不同线路的同集链接、相对地址与未知链接都不能悄悄落到第 1 集。
{
  const eps = [];
  for (let sid = 1; sid <= 2; sid++) {
    for (let n = 1; n <= 3; n++) eps.push({ ep: n, sid: String(sid), source: String(sid),
      label: `第${n}集`, href: `https://gqc2.top/bofang/7-${sid}-${n}.html` });
  }
  const item = { episodes: eps };
  assert.equal(findEpisode(item, eps[3]), eps[3], '对象直接命中');
  assert.equal(findEpisode(item, 'https://gqc2.top/bofang/7-1-3.html'), eps[2]);
  assert.equal(findEpisode(item, '/bofang/7-2-2.html').ep, 2, '相对地址按集号与线路反解');
  assert.equal(findEpisode(item, { ep: 2, source: '2' }), eps[4]);
  assert.equal(findEpisode(item, 'https://gqc2.top/neirong/7.html'), null, '未知地址返回 null 而不是第 1 集');
  ctx.state.source = '1';
  assert.deepEqual(JSON.parse(JSON.stringify(episodeSequence(item, eps[0]).map((e) => e.ep))), [1, 2, 3]);
  assert.equal(nextEpisode(item, eps[1]), eps[2]);
  assert.equal(nextEpisode(item, eps[2]), null, '最后一集没有下一集');
  assert.equal(nextEpisode(item, eps[4]).ep, 3);
  ctx.state.source = '';
}

// 7. 界面接线：继续观看上卡片、无限翻页、暂时恢复屏蔽、同步诊断、进场即网页全屏。
{
  assert.doesNotMatch(html, /id="continue"/, '顶部继续观看横条已删除');
  assert.match(html, /id="scroll-sentinel"/);
  assert.match(html, /id="btn-block-preview"/);
  assert.match(html, /id="sync-info"/);
  assert.match(css, /\.card-continue/);
  assert.match(css, /\.blocked-preview/);
  assert.match(app, /function renderLibrary\(\)/);
  assert.doesNotMatch(app, /function renderContinue/);
  assert.match(app, /class="card-continue"/);
  assert.match(app, /function resumeEntry/);
  assert.doesNotMatch(app, /\$\{episodeStats\(item\)\.sources\} 线路/);
  assert.match(app, /episodeStats\(item\)\.episodes\} 集/);
  assert.match(app, /async function loadCatalog\(append = false, forcedPage = 0\)/);
  assert.match(app, /function catalogNextPage\(\)/);
  assert.match(app, /const CAT_MAX_PAGE = 200/);
  assert.match(app, /window\.addEventListener\('scroll'/);
  assert.match(app, /\$\('#scroll-sentinel'\)\.classList\.add\('hidden'\)/, '片库视图不挂发现页的翻页提示');
  assert.match(app, /loadCatalog\(true\)/);
  assert.match(app, /function initInfiniteScroll/);
  assert.match(app, /syncMessage\('unblock'/);
  assert.match(app, /function commitUnblock/);
  assert.match(app, /function renderSyncInfo/);
  assert.match(app, /完成 · 已写入 Drive/);
  assert.match(app, /function enterCinema/);
  assert.match(app, /\n  enterCinema\(\);/);
  // 进场只做网页内铺满；真全屏只在用户点控制条上的「浏览器全屏」按钮时申请。
  const enterBody = app.slice(app.indexOf('function enterCinema()'), app.indexOf('function syncFullscreenButton()'));
  assert.doesNotMatch(enterBody, /requestFullscreen/);
  const toggleBody = app.slice(app.indexOf('function toggleCinema()'), app.indexOf('function leaveFullscreen()'));
  assert.doesNotMatch(toggleBody, /requestFullscreen/, '网页全屏按钮不得自己变成浏览器真全屏');
  const nativeFsBody = app.slice(app.indexOf("nativeFs.addEventListener('click'"), app.indexOf('bindPlayerControls();'));
  assert.match(nativeFsBody, /requestFullscreen/, '浏览器全屏由控制条上单独的按钮申请');
  assert.match(app, /if \(document\.fullscreenElement\) enterCinema\(\)/);
  assert.match(app, /async function playNext/);
  assert.match(app, /function playPrepared/);
  assert.match(app, /function warmNext/);
  assert.match(app, /onEnded/);
  assert.match(app, /id="btn-next-ep"|#btn-next-ep/);
  assert.match(html, /class="player-tools"/, '播放器按钮在进度条上');
  assert.doesNotMatch(html, /<div class="head-actions">/, '播放器头部不再放文字按钮');
  assert.match(css, /\.player-tools button\.tool/, '小 icon 样式');
  // 控制条自绘：视频不用原生控件，按钮同行不重叠；详情棋盘不再被地址区挤压。
  assert.match(html, /id="player-controls"/);
  assert.doesNotMatch(html, /<video id="video" controls/);
  assert.match(html, /id="btn-play"|id="btn-mute"|id="btn-native-fs"/);
  assert.match(css, /\.player-controls \{ flex: 0 0 auto/);
  assert.doesNotMatch(css, /\.player-tools \{ position: absolute/);
  assert.match(app, /function bindPlayerControls/);
  assert.match(css, /\.detail-body \{ scrollbar-gutter: stable/);
  assert.match(css, /\.detail-body > \* \{ flex: 0 0 auto/);
  assert.match(css, /\.stream-list \{[^}]*max-height: 116px/);
  assert.match(css, /\.ep-list \{[^}]*scrollbar-gutter: stable/);
  // 播放器内选集不被压扁、音量滑块能推满、线路整合 UI 齐全。
  assert.match(css, /\.player-episodes \{[^}]*grid-auto-rows: 32px/);
  assert.match(css, /\.player-episodes button \{[^}]*min-height: 30px/);
  assert.match(css, /\.player-controls input\[type="range"\] \{[^}]*padding: 0/);
  assert.doesNotMatch(html, /id="btn-line-test"/, '整合线路移到播放器内');
  assert.match(html, /id="btn-player-line-test"/);
  assert.match(html, /id="btn-line-auto"/);
  assert.match(html, /id="line-ranking"/);
  assert.match(app, /function lineScore/);
  assert.match(app, /async function measureLines/);
  assert.match(app, /async function pickBestLine/);
  assert.match(app, /autoLine: raw\.autoLine === true/);
  assert.match(app, /playlistQuality\(text\)/);
  // 播放器内广告标记、线路显示、控制条自动隐藏、滚动条美化与标签删除。
  assert.match(html, /id="btn-line-ads"/);
  assert.doesNotMatch(html, /id="player-line"/, '控制条蓝色线路徽标已删除');
  assert.doesNotMatch(html, /id="btn-player-ads"/, '换源面板顶部重复的广告按钮已删除');
  assert.match(html, /id="btn-player-line-test"/, '换源面板内可直接测试所有源信息');
  assert.match(app, /function syncLineBadge/);
  assert.match(app, /无法快进屏蔽的画面广告/);
  assert.match(app, /controls-hidden/);
  assert.match(app, /function bindScrollbarHints/);
  assert.match(css, /controls-hidden \.player-controls/);
  assert.match(css, /\*::-webkit-scrollbar \{ width: 6px/);
  // Chrome 121+ 见到标准 scrollbar-width/color 就会忽略 ::-webkit-scrollbar-*，标准属性必须只在 Firefox 生效。
  assert.match(css, /@supports \(-moz-appearance: none\)/);
  assert.doesNotMatch(css, /^\* \{ scrollbar-width: thin; \}$/m);
  assert.match(app, /BRIDGE_TIMEOUT = 45000/);
  assert.match(app, /BRIDGE_FAST_TIMEOUT = 12000/);
  assert.match(app, /function measureLinesInBackground/);
  assert.match(app, /function guessLineEpisode/);
  assert.match(app, /\{ probe: false \}/, '起播关键路径不做严格分片探活');
  assert.match(app, /function fetchViaProxyRaw/);
  // 详情精简：诊断可折叠、集数短文案、地址只在 title 里；缓存进度与上限可见。
  assert.doesNotMatch(html, /id="btn-diagnostics"/, '诊断移进播放器');
  assert.match(html, /id="btn-player-diagnostics"/);
  assert.match(html, /id="btn-player-fetch-ep"/);
  assert.match(html, /id="btn-player-delete"/);
  assert.match(html, /id="ep-status"/);
  assert.match(html, /id="cache-meter"/);
  assert.match(html, /id="set-cachemb"/);
  assert.match(app, /function syncDiagnostics/);
  assert.match(app, /function startSegmentCache/);
  assert.match(app, /from '.\/cache\.js'/);
  assert.match(css, /\.cache-bar > i/);
  assert.match(css, /-webkit-line-clamp: 2/);
  assert.match(css, /\.scrolling::-webkit-scrollbar-thumb/);
  assert.doesNotMatch(html, /id="detail-tags"|id="btn-save-detail"|标签（逗号分隔）/);
  assert.doesNotMatch(app, /#detail-tags|btn-save-detail/);
  assert.match(app, /btn\.setAttribute\('aria-label', label\)/, '全屏小 icon 用提示文字表达状态');
  assert.match(storeSource, /数组顺序也固定/);
  assert.doesNotMatch(storeSource, /VALID_STATUS/);
  assert.doesNotMatch(app, /status: '#detail-status'\.value|\.status === 'done'/);
}

// 8. 同步信息：规范摘要在 pull→applySync 反复跑后不抖动，避免每分钟重写一份 Drive 快照。
{
  const { Store } = await import('../pages/store.js');
  const dom = (await import('jsdom')).JSDOM;
  globalThis.localStorage = new dom('', { url: 'https://pages.example/' }).window.localStorage;
  const { webcrypto } = await import('node:crypto');
  Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
  const sha = (text) => createHash('sha256').update(text, 'utf8').digest('hex');
  const store = new Store();
  store.load();
  const { item } = store.upsert({ site: 'gqc', siteId: '102611', title: '凡人修仙传', detailUrl: 'https://gqc2.top/neirong/102611.html', episodes: [] });
  store.progress(item.id, { ep: 1, pos: 10, dur: 100 });
  store.setBlocklist([{ id: '9002', title: '屏蔽片' }, { id: '102611', title: '凡人修仙传' }]);
  const first = sha(JSON.stringify(store.syncDoc()));
  const doc = JSON.parse(JSON.stringify(store.syncDoc()));
  const pulled = {
    library: { doc, digest: first },
    blacklist: doc.overlays.blacklist.map(({ id, title }) => ({ id, title })),
    progress: { entries: doc.overlays.progress, cleared: [] },
  };
  for (let i = 0; i < 3; i++) store.applySync(doc, pulled);
  const second = sha(JSON.stringify(store.syncDoc()));
  assert.equal(second, first, '反复 pull+applySync 后摘要必须稳定');
}

console.log('Pages 新功能通过：继续观看上卡片/去掉线路数、无限翻页与暂时恢复屏蔽、同步摘要稳定与诊断、严格分片探活、进场网页全屏');
