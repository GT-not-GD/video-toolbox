import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { parseSiteUrl } from '../pages/lib/sites.js';

// 第十七轮：无限翻页要真的按 URL 规则继续追加；一部片的选集/线路/地址只属于自己。
// 这里跑的是 app.js 里抽出来的真源码，不复制一份实现到测试里。
const ROOT = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'pages');
const app = await fs.readFile(path.join(ROOT, 'app.js'), 'utf8');
const html = await fs.readFile(path.join(ROOT, 'index.html'), 'utf8');
const css = await fs.readFile(path.join(ROOT, 'style.css'), 'utf8');
const extract = await fs.readFile(path.join(ROOT, 'lib', 'extract.js'), 'utf8');
const slice = (a, b) => {
  const from = app.indexOf(a), to = app.indexOf(b, from + a.length);
  assert.ok(from > 0 && to > from, `找不到源码段 ${a}`);
  return app.slice(from, to);
};
const code = [
  slice('const CAT_MAX_PAGE = 200;', 'function changeFilter'),
  slice('// 无限翻页：', 'function switchView'),
  slice('// 一条选集链接只属于一部片', 'async function fetchDetail'),
  slice('const streamOwners = new Map();', 'let bridgeVersion = 0'),
].join('\n');

class El {
  constructor(sel) {
    this.sel = sel; this.textContent = ''; this.disabled = false;
    this.classes = new Set();
    this.classList = { toggle: (c, on) => (on ? this.classes.add(c) : this.classes.delete(c)) };
  }
}
const els = new Map();
const $ = (sel) => { if (!els.has(sel)) els.set(sel, new El(sel)); return els.get(sel); };
const pageCards = new Map([
  [1, [{ siteId: '7' }]], [2, [{ siteId: '8' }]], [6, [{ siteId: '9' }]],
]);
const failPages = new Set();
const loadUrls = [], warns = [];
const pageOf = (url) => Number(/------(\d+)---\.html/.exec(String(url))?.[1] || 0);
let ioCallback = null, scrollHandler = null;
const state = {
  view: 'catalog', cat: { page: 1 }, pager: null, cards: [], catSeen: new Set(),
  catEnd: false, catMisses: 0, catFailAt: 0, catRetryTimer: null, busy: false, moreTimer: null,
  limit: 120, error: '', filters: {}, blockPreview: false,
};
const ctx = {
  togglePlayerEpisodes: () => {},
  renderSkipList: () => {},
  enforceSkipRanges: () => {},
  renderSkipTime: () => {},
  togglePlayerSkip: () => {},
  holdPlayerPanels: () => {},
  wakeControls: () => {},
  renderActivity: () => {},
  console: { warn: (m) => warns.push(String(m)), log: () => {} },
  URL, String, Number, Object, Array, Set, Map, Promise, Error, JSON, Math, Date,
  setTimeout, clearTimeout, parseSiteUrl,
  document: { documentElement: { scrollHeight: 1000 } }, $,
  window: {
    innerHeight: 800, scrollY: 500,
    addEventListener: (t, f) => { if (t === 'scroll') scrollHandler = f; },
  },
  IntersectionObserver: class { constructor(cb) { ioCallback = cb; } observe() {} },
  state, filtered: () => [],
  GQC_ORIGIN: 'https://gqc2.top',
  buildListUrl: ({ page }) => `https://gqc2.top/vodshow/------${page}---.html`,
  fetchViaProxy: async (url) => {
    loadUrls.push(url);
    const p = pageOf(url);
    if (failPages.has(p)) throw new Error('同站标签页接力超时');
    return `fake-html-${p}`;
  },
  parseCatalog: (text, url) => {
    const p = pageOf(url);
    return { pager: { current: p, totalPages: 0, next: '' }, cards: pageCards.get(p) || [], filters: {} };
  },
  parseListPath: (url) => ({ page: pageOf(url) }),
  populateFilters: () => {}, saveFilter: () => {}, render: () => {}, logEvent: () => {},
  scheduleCatalogRetry: () => {}, htmlPending: new Map(),
};
vm.createContext(ctx);
vm.runInContext(code, ctx, { filename: 'pages-infinite-isolation.js' });

const settle = async () => {
  for (let i = 0; i < 80; i++) {
    if (!state.busy && !state.moreTimer) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('无限翻页没有收敛');
};
const sentinel = async () => { ctx.onSentinel([{ isIntersecting: true }]); await settle(); };

// 1. 站方分页没写「下页」时，仍由 URL 规则推下一页；观察器与滚动兜底都接上。
ctx.initInfiniteScroll();
assert.equal(typeof ioCallback, 'function', 'IntersectionObserver 要观察哨兵');
assert.equal(typeof scrollHandler, 'function', '还要有 scroll 兜底，不依赖进入/离开事件');
assert.match($('#scroll-sentinel').textContent, /自动加载更多/);
assert.match(css, /\.scroll-sentinel \{[^}]*min-height: 30px/);
assert.match(html, /id="scroll-sentinel"/);
await ctx.loadCatalog();
assert.deepEqual(state.cards.map((c) => c.siteId), ['7']);
assert.equal(state.catEnd, false, '没有下一页链接不等于已经到底');
assert.equal(state.pager.current, 1);
assert.equal(state.pager.next, 'https://gqc2.top/vodshow/------2---.html', '推导出第 2 页');
assert.equal(ctx.catalogNextPage(), 2);

// 2. 滚到底自动追加且不清空旧卡片；连续三页没有新片才收尾，不是一页就停。
await sentinel();
assert.deepEqual(state.cards.map((c) => c.siteId), ['7', '8'], '追加而非替换');
assert.equal(state.pager.current, 2);
assert.equal(state.catEnd, false);
assert.equal(state.catMisses, 0);
for (let i = 0; i < 3; i++) await sentinel();
assert.equal(state.catMisses, 3);
assert.equal(state.catEnd, true);
assert.match($('#scroll-sentinel').textContent, /已经到底啦/);
assert.ok(loadUrls.some((u) => pageOf(u) === 5));
// 到底后观察器再来也不再打桥
const before = loadUrls.length;
await sentinel();
assert.equal(loadUrls.length, before);

// 3. 单次桥失败不能把无限翻页永久判死；恢复后继续追加，失败也不写进 state.error。
state.catEnd = false; state.catMisses = 0; state.catFailAt = 0;
state.pager.current = 5;
failPages.add(6);
await ctx.loadCatalog(true, 6);
assert.equal(state.catEnd, false, '一次超时不能变成已经到底');
assert.equal(state.error, '', '追加失败不影响已有的卡片');
assert.ok(state.catFailAt > 0, '记下失败时间，给滚动重试留退避');
assert.ok(warns.some((w) => /追加下一页失败/.test(w)));
assert.ok(state.catRetryTimer, '桥超时后要排一次自动重试，不用用户再滚一下');
clearTimeout(state.catRetryTimer); state.catRetryTimer = null;
failPages.delete(6);
await ctx.loadCatalog(true, 6);
assert.equal(state.cards.at(-1).siteId, '9');
assert.equal(state.catFailAt, 0);
assert.equal(state.catEnd, false, '有真实卡片就重置连续空页计数');
// 已知总页数与硬上限都是硬边界
state.pager = { current: 4, totalPages: 4 };
assert.equal(ctx.catalogNextPage(), 0);
state.pager = { current: 200, totalPages: 0 };
assert.equal(ctx.catalogNextPage(), 0);

// 4. 归属函数：别的片的播放页链接不算本片选集、线路或地址归属。
const item = { id: 'preview:gqc:7', siteId: '7', title: '万界独尊' };
const own = { ep: 1, source: '1', href: 'https://gqc2.top/bofang/7-1-1.html' };
const other1 = { ep: 1, source: 'GX', href: 'https://gqc2.top/bofang/8-9-1.html' };
const other2 = { ep: 12, source: '6', href: 'https://gqc2.top/bofang/301862-6-12.html' };
assert.equal(ctx.episodeBelongs(item, own), true);
assert.equal(ctx.episodeBelongs(item, other1), false);
assert.equal(ctx.episodeBelongs(item, other2), false);
assert.deepEqual(ctx.detailEpisodes({ ...item, episodes: [own, other1, other2] }), [own]);
assert.notEqual(ctx.streamOwnerKey({ id: 'lib-7' }, 'https://cdn/a.m3u8'),
  ctx.streamOwnerKey({ id: 'lib-8' }, 'https://cdn/a.m3u8'), '地址归属按片隔离');
assert.equal(ctx.streamOwnerKey({ id: 'lib-7' }, 'https://cdn/a.m3u8'),
  ctx.streamOwnerKey({ id: 'lib-7' }, 'https://cdn/a.m3u8'));

// 5. 真源码里的各处防线：详情页入口/缓存/播放/换源面板。
assert.match(extract, /const own = parseSiteUrl\(baseUrl\)/);
assert.match(extract, /if \(own\?\.kind === 'detail' && parsed\.id !== own\.id\) continue/);
assert.match(app, /item\.episodes = detailEpisodes\(item\)/);
assert.match(app, /if \(playCtx && playCtx\.item\?\.id !== item\.id\) closePlayer\(\)/);
assert.match(app, /if \(ep && !episodeBelongs\(item, ep\)\)/);
assert.match(app, /播放地址属于别的影片/);
assert.match(app, /episodes: detailEpisodes\(\{ siteId: parsed\.id/);
assert.match(html, /id="player-lines-panel" class="player-lines-panel hidden">/);
assert.match(app, /function togglePlayerLines\(force = null\)/);
assert.doesNotMatch(app, /\$\('#player-line'\)\.addEventListener/, '蓝色线路徽标不再绑定换源');
assert.match(app, /\$\('#btn-player-line-test'\)\.addEventListener/, '换源面板内测试全部线路');
assert.match(app, /\$\('#btn-player-lines'\)\.addEventListener\('click', \(\) => togglePlayerLines\(\)\)/);
assert.match(css, /\.plp-list \{[^}]*overflow-y: auto/);

console.log('Pages 无限翻页与跨剧隔离通过：URL 推导续页/失败可恢复、选集/线路/地址按片隔离、换源独立面板');
