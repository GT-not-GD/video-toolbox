import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { cacheBudgetBytes, cacheSegments, cacheUsage, segmentUrls } from '../pages/cache.js';

// 第二十四轮：发现页批量翻页、删底部状态横条、画质说明、直连缓存/下载、换源 6 条线路全列出。
const ROOT = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'pages');
const app = await fs.readFile(path.join(ROOT, 'app.js'), 'utf8');
const html = await fs.readFile(path.join(ROOT, 'index.html'), 'utf8');
const css = await fs.readFile(path.join(ROOT, 'style.css'), 'utf8');
const slice = (a, b) => {
  const i = app.indexOf(a), j = app.indexOf(b, i + a.length);
  assert.ok(i > 0 && j > i, `找不到源码段 ${a}`);
  return app.slice(i, j);
};
const settle = async (state) => {
  for (let i = 0; i < 200; i++) {
    if (!state.busy && !state.catBatchBusy && !state.moreTimer) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error('批量翻页没有收敛');
};

// ── 1. 静态契约 ─────────────────────────────────────────────────────────────
assert.match(app, /const CAT_BATCH_PAGES = 10;/);
assert.match(app, /const CAT_BATCH_TRIGGER_PAGES = 5;/);
assert.match(app, /async function loadCatalogBatch\(first = false\)/);
assert.match(app, /function catalogBatchThreshold\(\)/);
assert.match(app, /function maybeLoadNextBatch\(\)/);
assert.match(app, /loadCatalogBatch\(true\)/);
assert.match(app, /本批 \$\{state\.catBatch\?\.done \|\| 0\}\/\$\{CAT_BATCH_PAGES\} 页/);
assert.match(app, /滚过 \$\{CAT_BATCH_TRIGGER_PAGES\} 页再加载 \$\{CAT_BATCH_PAGES\} 页/);
assert.doesNotMatch(html, /id="toast"/, '下方那条闪一下就没的状态横条要删掉');
assert.doesNotMatch(css, /\.toast \{/, '底部 toast 的样式也要删掉');
assert.match(app, /短提示统一并入顶部状态条/);
assert.match(app, /phase = 'notice'/);
assert.match(app, /画质未读到（清单没写分辨率）/);
assert.match(app, /probed: true/);
assert.match(app, /function segmentBitrateHint\(/);
assert.match(app, /async function mediaSource\(/);
assert.match(app, /async function segmentResponse\(/);
assert.match(app, /fetchImpl: \(u\) => segmentResponse/);
assert.doesNotMatch(app, /Service Worker 未接管，跳过预缓冲/);
assert.match(app, /\|\| await mediaSource\(ctx\.stream, ctx\.ep\.href\)/);
assert.match(css, /\.plp-row\.marked-line \.plp-name/);
assert.match(css, /\.plp-row \{[^}]*display: flex !important/);
assert.match(html, /id="plp-count"/);
assert.doesNotMatch(app, /' ad-line'/, 'ad-* 类名会被广告拦截扩展整行隐藏');
assert.doesNotMatch(html, /ad-flag/);
assert.match(app, /已列出 \$\{names\.length\}\/\$\{names\.length\} 行/);

// ── 2. 发现页：一次 10 页，滚过 5 页后再 10 页 ────────────────────────────
{
  const pageOf = (url) => Number(/------(\d+)---\.html/.exec(String(url))?.[1] || 0);
  class El {
    constructor() { this.textContent = ''; this.disabled = false; this.classes = new Set();
      this.classList = { toggle: (c, on) => (on ? this.classes.add(c) : this.classes.delete(c)),
        add: (c) => this.classes.add(c), remove: (c) => this.classes.delete(c), contains: (c) => this.classes.has(c) }; }
  }
  const els = new Map();
  const $ = (s) => { if (!els.has(s)) els.set(s, new El()); return els.get(s); };
  const state = { view: 'catalog', cat: { page: 1 }, pager: null, cards: [], catSeen: new Set(),
    catEnd: false, catMisses: 0, catFailAt: 0, catRetryTimer: null, busy: false, moreTimer: null,
    catBatch: null, catBatchBusy: false, limit: 120, error: '', filters: {}, blockPreview: false,
    uiNote: '', uiNoteAt: 0, busyAt: 0 };
  const doc = { documentElement: { scrollHeight: 1200 } };
  const win = { innerHeight: 800, scrollY: 0, addEventListener: (t, f) => { if (t === 'scroll') win.scrollHandler = f; } };
  let ioCallback = null;
  const ctx = {
    renderActivity: () => {}, logEvent: () => {}, console: { warn: () => {} },
    URL, String, Number, Object, Array, Set, Map, Promise, Error, JSON, Math, Date,
    setTimeout, clearTimeout, document: doc, window: win, $, state,
    IntersectionObserver: class { constructor(cb) { ioCallback = cb; } observe() {} },
    GQC_ORIGIN: 'https://gqc2.top',
    buildListUrl: ({ page }) => `https://gqc2.top/vodshow/------${page}---.html`,
    fetchViaProxy: async (url) => `fake-html-${pageOf(url)}`,
    parseCatalog: (_text, url) => {
      const p = pageOf(url);
      return { pager: { current: p, totalPages: 0, next: '' }, cards: [{ siteId: String(p) }], filters: {} };
    },
    parseListPath: (url) => ({ page: pageOf(url) }),
    populateFilters: () => {}, saveFilter: () => {},
    render: () => { doc.documentElement.scrollHeight += state.cards.length ? 1000 : 0; },
    scheduleCatalogRetry: () => {}, htmlPending: new Map(), filtered: () => [],
  };
  vm.createContext(ctx);
  vm.runInContext(slice('const CAT_MAX_PAGE = 200;', 'function changeFilter')
    + slice('// 无限翻页：', 'function switchView'), ctx, { filename: 'pages-batch.js' });
  ctx.initInfiniteScroll();
  assert.equal(typeof ioCallback, 'function');
  assert.equal(typeof win.scrollHandler, 'function');

  const base = doc.documentElement.scrollHeight;
  await ctx.loadCatalogBatch(true);
  await settle(state);
  assert.equal(state.pager.current, 10, '进场一次加载 10 页');
  assert.equal(state.cards.length, 10);
  assert.equal(state.catBatch.done, 10);
  assert.equal(state.catBatch.pages, 10);
  assert.equal(state.catBatch.base, base);
  assert.equal(state.catBatch.span, 10000, '10 页卡片撑高的内容高度');
  const threshold = ctx.catalogBatchThreshold();
  assert.equal(threshold, base + 5000, '本批 5 页位置');

  // 没到 5 页：不触发下一批；滚过 5 页：立刻再拉 10 页（11～20）。
  win.scrollY = base + 5000 - win.innerHeight - 1;
  assert.equal(ctx.maybeLoadNextBatch(), false, '还差一点，别提前拉');
  assert.equal(state.pager.current, 10);
  win.scrollY = base + 5000 - win.innerHeight + 1;
  assert.equal(ctx.maybeLoadNextBatch(), true, '下拉进度超过 5 页就触发');
  await settle(state);
  assert.equal(state.pager.current, 20, '依然是 10 页一批');
  assert.equal(state.cards.length, 20);
  assert.equal(state.catBatch.startPage, 11);
  assert.equal(state.catBatch.done, 10);
  assert.match($('#scroll-sentinel').textContent, /滚过 5 页再加载 10 页/);
  // 观察器只应在「本批不足 5 页高度/到底」时开下一批，而不是每触发一次只追加 1 页。
  const before = state.cards.length;
  state.catBatch.span = 0;
  ctx.onSentinel([{ isIntersecting: true }]);
  await settle(state);
  assert.equal(state.pager.current, 30, '到底也是开一批 10 页');
  assert.equal(state.cards.length, before + 10);
}

// 记录每批真正抓了哪些 URL，验证「一次过 10 页」不是只改了文案
{
  const pageOf = (url) => Number(/------(\d+)---\.html/.exec(String(url))?.[1] || 0);
  const loadUrls = [];
  class El { constructor() { this.textContent = ''; this.classes = new Set();
    this.classList = { toggle: () => {}, add: () => {}, remove: () => {}, contains: () => false }; } }
  const els = new Map();
  const $ = (s) => { if (!els.has(s)) els.set(s, new El()); return els.get(s); };
  const state = { view: 'catalog', cat: { page: 1 }, pager: null, cards: [], catSeen: new Set(),
    catEnd: false, catMisses: 0, catFailAt: 0, catRetryTimer: null, busy: false, moreTimer: null,
    catBatch: null, catBatchBusy: false, error: '', filters: {}, busyAt: 0 };
  const ctx = {
    renderActivity: () => {}, logEvent: () => {}, console: { warn: () => {} },
    URL, String, Number, Object, Array, Set, Map, Promise, Error, JSON, Math, Date,
    setTimeout, clearTimeout, document: { documentElement: { scrollHeight: 1000 } },
    window: { innerHeight: 800, scrollY: 0, addEventListener: () => {} }, $, state,
    GQC_ORIGIN: 'https://gqc2.top',
    buildListUrl: ({ page }) => `https://gqc2.top/vodshow/------${page}---.html`,
    fetchViaProxy: async (url) => { loadUrls.push(pageOf(url)); return 'fake'; },
    parseCatalog: (_t, url) => ({ pager: { current: pageOf(url), totalPages: 0, next: '' },
      cards: [{ siteId: String(pageOf(url)) }], filters: {} }),
    parseListPath: (url) => ({ page: pageOf(url) }),
    populateFilters: () => {}, saveFilter: () => {}, render: () => {},
    scheduleCatalogRetry: () => {}, htmlPending: new Map(),
  };
  vm.createContext(ctx);
  vm.runInContext(slice('const CAT_MAX_PAGE = 200;', 'function changeFilter'), ctx, { filename: 'pages-batch-urls.js' });
  await ctx.loadCatalogBatch(true);
  await settle(state);
  assert.deepEqual(loadUrls, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  state.catBatch.base = 0; state.catBatch.span = 10000; state.catBatch.pages = 10;
  ctx.window.scrollY = 5000 - 800 + 1;
  assert.equal(ctx.maybeLoadNextBatch(), true);
  await settle(state);
  assert.deepEqual(loadUrls.slice(10), [11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
}

// ── 3. 底部横条删除后，短提示并入顶部状态条 ────────────────────────────────
{
  const timers = [];
  const texts = [];
  const els = new Map();
  class El {
    constructor(sel) { this.sel = sel; this.textContent = ''; this.classList = { toggle: () => {}, add: () => {}, remove: () => {}, contains: () => false }; }
    querySelector(s) { if (s === '.activity-text') { (this.text ||= new El('.activity-text')); texts.push(this.text); return this.text; }
      if (s === '.activity-time') return (this.time ||= new El('.activity-time'));
      if (s === '.activity-bar') return (this.bar ||= new El('.activity-bar'));
      return null; }
  }
  const $ = (s) => {
    assert.notEqual(s, '#toast', '不该再访问底部 toast 元素');
    if (!els.has(s)) els.set(s, new El(s)); return els.get(s);
  };
  const state = { swWaiting: false, download: null, busy: false, lineBusy: false, cache: null,
    cat: { page: 1 }, uiNote: '', uiNoteAt: 0 };
  const ctx = {
    $, state, playCtx: null, logLinesFake: null,
    setTimeout: (fn) => { timers.push(fn); return timers.length; }, clearTimeout: () => {},
    setInterval: () => 0, catalogBootTries: 0, CATALOG_RETRY_MAX: 20,
    renderPlayerDiagnostics: () => {}, emptyHintBase: '',
    bridgeVerifying: false, bridgeVerifyAt: 0, catalogBootTries: 0, toastTimer: null,
    console, Date, Math, Number, String, Object, Array, JSON, Error,
  };
  vm.createContext(ctx);
  vm.runInContext(slice('/* ── 诊断日志：', 'function esc(s)'), ctx, { filename: 'pages-notice.js' });
  ctx.toast('已换到 2 线 · 同一集');
  assert.equal(state.uiNote, '已换到 2 线 · 同一集');
  const st = ctx.activityStatus();
  assert.equal(st.phase, 'notice');
  assert.match(st.text, /已换到 2 线/);
  ctx.renderActivity();
  assert.ok(texts.some((t) => /已换到 2 线/.test(t.textContent)), '顶部状态条要显示短提示');
  timers.at(-1)();
  assert.equal(state.uiNote, '', '短提示会自动过期，不留第二个常驻横条');
}

// ── 4. 画质：验证过但清单没写分辨率，也要说清楚，且别把旧画质抹掉 ──────────
{
  const ctx = { linePrefs: { '7:2': { probed: true, ms: 1200, okRate: 0.9 },
    '7:3': { height: 608, bandwidth: 800000 }, '7:4': { okRate: 0.4 } },
  state: { detail: { id: 'lib-7', siteId: '7' }, episode: { ep: 13, source: '2' } },
  playCtx: null, String, Number, Math, Object, JSON, Date,
  lineKey: (i, e) => `${i.siteId}:${e.source || '默认'}` };
  vm.createContext(ctx);
  vm.runInContext(slice('// 换源与标记广告都在播放器内的独立面板', "const LINE_PREFS_KEY = 'vtb_line_prefs_v1';"), ctx,
    { filename: 'pages-quality.js' });
  const q = (n) => vm.runInContext(`lineIntro('${n}', state.detail, state.episode).quality`, ctx);
  assert.equal(q('2'), '画质未读到（清单没写分辨率）');
  assert.equal(q('3'), '608p（0.8 Mbps）');
  assert.equal(q('4'), '画质未验证');
  const info = vm.runInContext("lineIntro('2', state.detail, state.episode)", ctx);
  assert.match(info.full, /1200 ms · 无广告标记 · 成功率 90%/);
  assert.match(info.short, /画质未读到/);
}
{
  // 探活结果没带画质线索时保留已有 608p，不写 0
  const item = { id: 'lib-7', siteId: '7', episodes: [{ ep: 13, source: '2', href: 'https://gqc2.top/bofang/7-2-13.html' }] };
  const state = { lineBusy: false, lineTestTotal: 0, lineTestDone: 0, lineTestAt: 0, detail: item };
  const ctx = {
    linePrefs: { '7:2': { height: 608, bandwidth: 800000, okRate: 0.8 } },
    state, settings: { autoLine: true }, localStorage: { getItem: () => null, setItem: () => {} },
    probeStream: async () => ({ cls: 'ok', label: '可用', ms: 900 }),
    resolveEpisode: async () => ({ streams: [{ url: 'https://cdn/13.m3u8', type: 'm3u8' }], next: '' }),
    syncLineTestButton: () => {}, renderActivity: () => {}, toast: () => {},
    mapLimit: (a, _n, fn) => Promise.all(a.map(fn)), lineKey: (i, e) => `${i.siteId}:${e.source}`,
    saveLinePrefs: () => {}, lineRanking: (rows) => rows, isHardProbeFailure: () => false,
    isTransientLineError: () => false, stringLike: () => false,
    console, URL, String, Number, Object, Array, Set, Map, Promise, Error, JSON, Math, Date,
  };
  vm.createContext(ctx);
  vm.runInContext(slice("const LINE_PREFS_KEY = 'vtb_line_prefs_v1';", 'function renderLineRanking'), ctx,
    { filename: 'pages-prefs.js' });
  vm.runInContext("linePrefs['7:2'] = { height: 608, bandwidth: 800000, okRate: 0.8 };", ctx);
  await ctx.measureLines(item, item.episodes[0]);
  const prefs = vm.runInContext('linePrefs', ctx);
  assert.equal(prefs['7:2'].height, 608, '一轮没读到画质也不能抹掉实测分辨率');
  assert.equal(prefs['7:2'].bandwidth, 800000);
  assert.equal(prefs['7:2'].probed, true);
}

// ── 5. 换源：6 条线路（含 3 条已标记广告）都列出，且不用 ad-* 类名 ─────────
{
  class El {
    constructor(sel = '') { this.sel = sel; this.textContent = ''; this.title = ''; this.className = '';
      this.classes = new Set(); this.children = []; this.listeners = {};
      this.classList = { add: (...c) => c.forEach((x) => this.classes.add(x)),
        remove: (...c) => c.forEach((x) => this.classes.delete(x)),
        contains: (c) => this.classes.has(c), toggle: () => {} };
    }
    set className(v) { this._className = v; this.classes = new Set(String(v).split(/\s+/).filter(Boolean)); }
    get className() { return this._className || ''; }
    addEventListener(t, fn) { (this.listeners[t] ||= []).push(fn); }
    appendChild(n) { this.children.push(n); return n; }
    replaceChildren(...nodes) { this.children = nodes.slice(); }
  }
  const els = new Map();
  const $ = (s) => { if (!els.has(s)) els.set(s, new El(s)); return els.get(s); };
  const names = ['12', '2', '3', '4', '6', '7'];
  const eps = names.map((s) => ({ ep: 13, source: s }));
  const ctx = {
    $, document: { createElement: () => new El() },
    linePrefs: Object.fromEntries(['12', '3', '6'].map((n) => [`7:${n}`, { ads: true }])),
    state: { detail: { id: 'lib-7', siteId: '7' }, episode: eps[1], lineChosenFor: '', source: '2' },
    settings: { autoLine: true }, playCtx: null,
    detailEpisodes: () => eps, lineKey: (i, e) => `${i.siteId}:${e.source}`,
    logEvent: () => {}, syncLineBadge: () => {}, renderPlayerDiagnostics: () => {},
    String, Number, Object, Array, Set, Math, Date, JSON,
  };
  vm.createContext(ctx);
  vm.runInContext(slice('// 换源与标记广告都在播放器内的独立面板', "const LINE_PREFS_KEY = 'vtb_line_prefs_v1';"), ctx,
    { filename: 'pages-lines-visible.js' });
  ctx.renderPlayerSources();
  const rows = $('#player-lines').children;
  assert.equal(rows.length, 6, '6 条线路必须全部列出来，不能只剩 3 条');
  assert.equal($('#plp-title').textContent, '换源 · 6 条线路');
  assert.equal($('#plp-count').textContent, '已列出 6/6 行');
  assert.deepEqual(rows.map((r) => r.children[0].children[0].textContent),
    ['12', '2 · 当前', '3', '4', '6', '7']);
  assert.equal(rows.filter((r) => r.classes.has('marked-line')).length, 3);
  for (const r of rows) assert.doesNotMatch(r.className, /\bad-/, 'ad-* 类名会被扩展隐藏');
  assert.ok(rows[0].children[0].children[1].textContent.includes('画面广告 · 仍可选用（快进不了）'));
}

// ── 6. SW 没接管：直连地址照样缓存分片、能打包下载影片 ──────────────────────
{
  const direct = 'https://cdn.example.net/ep13.m3u8';
  const segs = ['https://cdn.example.net/ep13-1.ts', 'https://cdn.example.net/ep13-2.ts'];
  const ts = () => { const b = new Uint8Array(376); b[0] = 0x47; b[188] = 0x47; return b; };
  class El { constructor() { this.textContent = ''; this.style = {}; this.children = [];
    this.classes = new Set(); this.classList = { contains: () => false, toggle: () => {}, add: () => {}, remove: () => {} }; }
    querySelector(s) { if (s === '.cache-label') return (this.label ||= new El()); return null; }
    replaceChildren(...n) { this.children = n.slice(); }
  }
  const els = new Map();
  const $ = (s) => { if (!els.has(s)) els.set(s, new El()); return els.get(s); };
  const cacheMap = new Map();
  const cache = {
    match: async (u) => cacheMap.get(u) || null,
    put: async (u, r) => cacheMap.set(u, r),
    keys: async () => [...cacheMap.keys()].map((u) => ({ url: u })),
  };
  const fetchCalls = [];
  const ctx = {
    console, URL, Response, AbortSignal, Math, Number, Object, Array, Promise, Error, JSON, String, Date,
    Uint8Array, TextDecoder, Blob: class { constructor(parts, opts) { this.parts = parts; this.type = opts?.type; } },
    setTimeout, clearTimeout, $,
    state: { cache: null, cacheAt: 0, nextPlan: null, cacheTracks: new Map(), download: null },
    playCtx: { gen: 1 }, cacheToken: 1,
    settings: { cacheMB: 50, playProxy: true, tpl: 'https://proxy.example/?url={url}' },
    ensureSW: async () => false,
    assetUrl: (u) => `asset:${u}`,
    templates: () => ['https://proxy.example/?url={url}&referer={referer}'],
    proxyHref: (u, tpl, ref) => tpl.replace('{url}', encodeURIComponent(u)).replace('{referer}', encodeURIComponent(ref || '')),
    fetch: async (u) => {
      fetchCalls.push(u);
      if (u === direct) return new Response(`#EXTM3U\n#EXTINF:10,\n${segs[0]}\n#EXTINF:10,\n${segs[1]}\n`);
      if (u.startsWith('https://proxy.example/')) return new Response(ts());
      if (segs.includes(u)) throw new Error('CORS blocked direct segment');
      throw new Error('意外的地址 ' + u);
    },
    segmentUrls: async (u) => { (ctx.manifestCalls ||= []).push(u); return u === direct ? segs.slice() : []; },
    openCache: async () => cache, cacheUsage, cacheSegments, cacheBudgetBytes,
    nextEpisode: () => null, resolveAndProbe: async () => null, warmNext: () => {},
    renderCacheMeter: () => {}, renderActivity: () => {}, logEvent: () => {},
    paintCachedBadges: () => {}, refreshCachedBadges: () => {},
    renderPlayerDiagnostics: () => {}, syncLineBadge: () => {},
    episodeBelongs: () => true, detailEpisodes: (it) => it?.episodes || [],
    streamOwnerKey: () => '', cacheSnapshot: () => {},
  };
  vm.createContext(ctx);
  vm.runInContext(slice('/* ── 分片预缓冲', '/* 详情默认只留封面'), ctx, { filename: 'pages-direct-cache.js' });
  assert.equal(await ctx.mediaSource({ url: direct }, 'https://gqc2.top/bofang/7-2-13.html'), direct,
    'SW 没接管就该用播放器真正在播的直连地址');
  // 直连分片被 CORS 拦下时，走代理模板取二进制
  const proxied = await ctx.segmentResponse(segs[0], 'https://gqc2.top/');
  assert.equal(proxied.ok, true);
  assert.ok(fetchCalls.some((u) => u.startsWith('https://proxy.example/')));
  const plan = { item: { id: 'lib-7', siteId: '7', episodes: [] },
    ep: { ep: 13, label: '第13集', href: 'https://gqc2.top/bofang/7-2-13.html' },
    best: { type: 'm3u8', url: direct } };
  await ctx.runSegmentCache(plan, 1, 1);
  assert.equal(ctx.state.cache.done, 2, '直连口径下也能把本集分片缓存下来');
  assert.equal(ctx.state.cache.total, 2);
  assert.match(ctx.state.cache.note, /本集已缓冲完/);
  assert.equal(cacheMap.size, 2);
  assert.equal(ctx.state.cache.src, direct);
  assert.ok(ctx.manifestCalls.includes(direct), '清单按直连地址读，不再撞 Pages 404');
  assert.ok(!fetchCalls.some((u) => u.startsWith('asset:')), 'SW 没接管时不该再请求 __vtb__/asset');
}
{
  // 下载：没有本集 cacheTrack 时按 mediaSource 的直连清单现取分片打包
  const direct = 'https://cdn.example.net/ep13.m3u8';
  const segs = ['https://cdn.example.net/ep13-1.ts', 'https://cdn.example.net/ep13-2.ts'];
  const ts = () => { const b = new Uint8Array(376); b[0] = 0x47; b[188] = 0x47; return b; };
  class El { constructor() { this.textContent = ''; this.href = ''; this.download = ''; this.children = []; }
    appendChild() {} remove() {} click() { this.clicked = true; } addEventListener() {} }
  const anchors = [], logs = [], toasts = [];
  const els = new Map();
  const $ = (s) => { if (!els.has(s)) els.set(s, new El()); return els.get(s); };
  class URL extends globalThis.URL {}
  URL.createObjectURL = () => 'blob:1'; URL.revokeObjectURL = () => {};
  const res = (body, text = '') => ({ ok: true, text: async () => text,
    arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) });
  const state = { download: null, cache: null, cacheTracks: new Map() };
  const ep = { ep: 13, source: '2', label: '第13集', href: 'https://gqc2.top/bofang/7-2-13.html' };
  const item = { id: 'lib-7', siteId: '7', title: '云深不知梦', episodes: [ep] };
  const ctx = {
    console, Date, Math, Number, String, Object, Array, Map, Set, JSON, Promise, Error,
    Uint8Array, TextDecoder, AbortSignal, Blob: class { constructor(parts, opts) { this.parts = parts; this.type = opts?.type; } }, URL,
    setTimeout: (fn) => { fn(); return 1; }, clearTimeout: () => {},
    document: { createElement: () => { const a = new El(); anchors.push(a); return a; }, body: new El() },
    $, state, playCtx: { item, ep, number: 13, stream: { url: direct }, src: direct },
    logEvent: (k, d) => logs.push(`${k} · ${d}`), toast: (m) => toasts.push(m),
    renderActivity: () => {}, cacheEpisodeKey: (i, e) => `${i.id}:${e.source}:${e.ep}`,
    openCache: async () => ({ match: async () => null }),
    segmentUrls: async (u) => (u === direct ? segs.slice() : []),
    mediaSource: async (s) => s.url,
    renderSkipList: () => {}, toggleCinema: () => {}, playNext: () => {},
    togglePlayerEpisodes: () => {}, togglePlayerLines: () => {}, togglePlayerSkip: () => {},
    fmtTime: () => '00:00',
    fetch: async (u) => {
      if (u === direct) return res(new Uint8Array(), '#EXTM3U\n#EXTINF:10,\n' + segs.join('\n'));
      return res(ts());
    },
  };
  vm.createContext(ctx);
  vm.runInContext(slice('/* 下载影片：', "$('#btn-fullscreen')"), ctx, { filename: 'pages-direct-download.js' });
  await ctx.downloadCachedVideo();
  assert.equal(anchors.length, 1);
  assert.match(anchors[0].download, /云深不知梦-第13集-2线\.ts/);
  assert.equal(anchors[0].clicked, true);
  assert.ok(logs.some((l) => /已打包 2\/2 片/.test(l)), 'SW 没接管、没缓存时也能现取分片下载');
  assert.ok(toasts.some((t) => /已下载 2\/2 片/.test(t)));
}

console.log('Pages 批量翻页/单状态条/画质说明/直连缓存下载/换源 6 行通过：10 页一批、5 页触发、下方横条删除、画质不矛盾、缓存与下载不再空、广告标记行不被扩展隐藏');
