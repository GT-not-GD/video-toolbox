import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

// 播放器「选集」抽屉里完成换源 / 整线广告标记；缓存要能说出「哪一集缓冲好了」。
const ROOT = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'pages');
const app = await fs.readFile(path.join(ROOT, 'app.js'), 'utf8');
const html = await fs.readFile(path.join(ROOT, 'index.html'), 'utf8');
const css = await fs.readFile(path.join(ROOT, 'style.css'), 'utf8');

const slice = (a, b) => {
  const i = app.indexOf(a), j = app.indexOf(b, i);
  assert.ok(i > 0 && j > i, `找不到源码段 ${a}`);
  return app.slice(i, j);
};
const code = [
  slice('function cacheLabel(c)', '/* ── 哪一集已经缓冲好'),
  slice('/* ── 哪一集已经缓冲好', '// 每次起播重置进度并开一条新的缓存任务'),
  slice('function renderPlayerEpisodes()', '// 逐条探活'),
  slice('// 换源与标记广告都在播放器内的独立面板', "const LINE_PREFS_KEY = 'vtb_line_prefs_v1';"),
  slice("const LINE_PREFS_KEY = 'vtb_line_prefs_v1';", 'function lineRanking('),
  slice('async function toggleLineAds()', "$('#btn-line-ads').addEventListener"),
].join('\n');

class El {
  constructor(id = '') {
    this.id = id; this.title = ''; this.textContent = ''; this.children = [];
    this.dataset = {}; this.style = {}; this.classes = new Set(); this.listeners = {};
    this.classList = {
      add: (...c) => c.forEach((x) => this.classes.add(x)),
      remove: (...c) => c.forEach((x) => this.classes.delete(x)),
      contains: (c) => this.classes.has(c),
      toggle: (c, on) => { if (on) this.classes.add(c); else this.classes.delete(c); },
    };
  }
  set className(v) { String(v).split(/\s+/).filter(Boolean).forEach((c) => this.classes.add(c)); }
  get className() { return [...this.classes].join(' '); }
  setAttribute(k, v) { this[k] = v; }
  addEventListener(t, fn) { (this.listeners[t] ||= []).push(fn); }
  async fire(t) { for (const fn of this.listeners[t] || []) await fn(); }
  replaceChildren(...nodes) { this.children = nodes.slice(); }
  appendChild(n) { this.children.push(n); return n; }
  querySelector(sel) {
    if (sel === '.cache-label') return (this.label ||= new El('label'));
    if (sel === '.cache-bar > i') return (this.bar ||= new El('bar'));
    return null;
  }
  querySelectorAll(sel) {
    if (sel === '.pe-fixed') return this.children.filter((c) => c.classes.has('pe-fixed'));
    if (sel === 'button[data-cache-key]') return this.children.filter((c) => c.dataset.cacheKey !== undefined);
    return [];
  }
}
const els = new Map();
const $ = (sel) => { if (!els.has(sel)) els.set(sel, new El(sel)); return els.get(sel); };
const drawer = $('#player-episodes');
const meter = $('#cache-meter'), done = $('#cache-done'), lines = $('#player-lines');
for (const e of [meter, done]) e.classList.add('pe-fixed');
drawer.replaceChildren(meter, done);

const linesOf = ['GX', 'FB'];
const eps = linesOf.flatMap((s) => [1, 2, 3].map((n) => ({
  ep: n, source: s, label: `第${n}集`, href: `https://gqc2.top/bofang/7-${s}-${n}.html`,
})));
const item = { id: 'lib-7', siteId: '7', title: '测试片', episodes: eps };
const storage = new Map();
const loadCalls = [], toasts = [];
const segs = ['https://cdn/ep1-1.ts', 'https://cdn/ep1-2.ts'];
const cacheMap = new Map();
const fakeCache = {
  keys: async () => [...cacheMap.keys()].map((u) => ({ url: u })),
  match: async (u) => cacheMap.get(u) || null,
};
const state = {
  detail: item, episode: eps[0], source: 'GX', lineChosenFor: '', lineChosen: '',
  cache: null, cacheTracks: new Map(),
};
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
  logEvent: () => {}, episodeBelongs: () => true, detailEpisodes: (it) => (it?.episodes || []), streamOwnerKey: (it, url) => `${it?.id || it?.siteId || ''}|${String(url || '')}`,
  console, URL, String, Number, Object, Array, Set, Map, Promise, Error, JSON, Math, Date,
  document: { createElement: () => new El('div') }, $,
  localStorage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)) },
  settings: { cacheMB: 300, autoLine: false }, state, playCtx: null,
  caches: {}, openCache: async () => fakeCache,
  episodeSequence: (it, ep) => (it?.episodes || [])
    .filter((e) => (e.source || '默认') === (ep?.source || '默认')),
  findEpisode: (it, ref) => (it?.episodes || []).find((e) => e.ep === ref.ep && (e.source || '默认') === ref.source) || null,
  loadEpisode: async (ref) => { loadCalls.push(ref); return {}; },
  renderEpisodes: () => {}, syncLineBadge: () => {}, playerHint: () => {},
  pickBestLine: async () => null, esc: (x) => String(x),
  toast: (m) => toasts.push(m),
  renderCacheMeter: null, // 真源码里的同名函数会覆盖
};
vm.createContext(ctx);
vm.runInContext(code, ctx, { filename: 'pages-player-lines-cache.js' });
// 1. 选集抽屉只留缓存两行；换源是独立面板，每条线路一行完整信息。
ctx.renderPlayerEpisodes();
assert.equal(drawer.children[0].classList.contains('pe-head'), true);
assert.deepEqual(drawer.children.slice(1, 3), [meter, done], '固定行要原样保留');
assert.equal(drawer.children.length, 3 + 3, '3 集按钮 + 2 个固定行 + 表头');
assert.equal(lines.children.length, 2, '换源面板：GX + FB 各一行');
const rowOf = (i) => lines.children[i];
const useOf = (i) => rowOf(i).children[0];
const nameOf = (i) => useOf(i).children[0].textContent;
assert.equal(nameOf(0), 'GX · 当前');
assert.equal(nameOf(1), 'FB');
assert.match(useOf(0).children[1].textContent, /无广告标记/);
assert.match(useOf(0).title, /画质未验证.*整条线路/);
assert.equal(rowOf(0).classList.contains('on'), true, '当前线路高亮');
assert.match(rowOf(0).children[1].textContent, /标记画面广告/);
assert.match(rowOf(0).children[1].textContent, /标记画面广告/, '标记广告只留在每行的按钮');
assert.match(rowOf(0).children[1].title, /整条线路/);
assert.match($('#player-lines-info').textContent, /当前线路：GX 线/);
assert.equal(drawer.children[3].dataset.cacheKey, 'lib-7:GX:1');
assert.equal(drawer.children[4].dataset.cacheKey, 'lib-7:GX:2');

// 2. 播放器内换源：同一集走另一条线路，手动换源锁定为当前路线。
await useOf(1).fire('click');
assert.equal(state.source, 'FB');
assert.equal(state.lineChosenFor, item.id, '手动换源不能被后台测速立刻覆盖');
assert.equal(state.lineChosen, '7:FB');
assert.equal(loadCalls.length, 1);
assert.equal(loadCalls[0].ep, 1, '换源仍播当前同一集，不掉回第 1 集之外的集');
assert.equal(loadCalls[0].source, 'FB');
assert.match(toasts.at(-1), /已换到 FB 线/);

// 3. 播放器内标记广告：写进整条线路的偏好，两个按钮文案同步；仍是 GX（换源只改了 state）。
assert.ok(vm.runInContext('linePrefs', ctx), 'linePrefs 初始化');
vm.runInContext("linePrefs['7:GX'] = { ads: false, name: 'GX' };", ctx);
await ctx.toggleLineAds();
assert.equal(vm.runInContext("linePrefs['7:GX'].ads", ctx), true, '标记的是整条线路，不是单一一集');
assert.match(lines.children[0].children[1].textContent, /取消画面广告标记/, '逐行按钮同步广告状态');
assert.equal(state.lineChosenFor, '', '标记后下次选集重新选路');
await ctx.toggleLineAds();
assert.equal(vm.runInContext("linePrefs['7:GX'].ads", ctx), false, '再点一次可取消');

// 4. 哪一集缓冲好了：进度回调写入账本，抽屉与设置信息都能说出集号。
state.cache = { key: 'lib-7:GX:1', urls: segs, complete: true, label: '第1集',
  done: 2, total: 2, bytes: 200, budget: 300 * 1024 * 1024, note: '本集已缓冲完' };
ctx.renderCacheMeter();
assert.equal(state.cacheTracks.get('lib-7:GX:1').complete, true);
assert.equal(drawer.children[3].classList.contains('cached'), true, '整集缓冲完的集要打标');
assert.match(drawer.children[3].title, /整集已缓冲完/);
assert.match(done.textContent, /已缓冲完 1 集：第1集/);
assert.match($('#cache-usage').textContent, /已缓冲完 1 集：第1集/);
assert.match(meter.querySelector('.cache-label').textContent, /第1集 2\/2 片/);

// 5. 缓存被淘汰/清空后标记会自动消失，不谎报「已缓冲完」。
cacheMap.set(segs[0], { headers: { get: () => '100' } });
await ctx.refreshCachedBadges();
assert.equal(state.cacheTracks.get('lib-7:GX:1').complete, false);
assert.equal(drawer.children[3].classList.contains('caching'), true, '只剩部分分片时显示缓冲中');
assert.match(drawer.children[3].title, /预缓冲 1\/2 片/);
assert.match(done.textContent, /暂无/);
cacheMap.clear();
await ctx.refreshCachedBadges();
assert.equal(state.cacheTracks.has('lib-7:GX:1'), false);
assert.equal(drawer.children[3].classList.contains('cached'), false);

// 6. 界面/源码契约：全站不浮出缓存条，换源与广告行都在抽屉里，格子不被挤扁。
assert.match(html, /id="player-lines" class="plp-list"/);
assert.doesNotMatch(html, /id="btn-player-ads"/, '换源面板只剩逐行广告按钮');
assert.match(html, /id="btn-player-line-test"/, '换源面板里能直接测试所有源信息');
assert.match(html, /id="cache-done" class="pe-cache-done pe-fixed"/);
assert.match(css, /\.plp-list \{[^}]*overflow-y: auto/);
assert.match(html, /id="player-lines-panel" class="player-lines-panel hidden">/);
assert.match(css, /\.player-episodes \.pe-fixed \{ grid-column: 1 \/ -1; \}/);
assert.match(css, /\.player-episodes \{[^}]*grid-auto-rows: 32px/);
assert.match(css, /\.player-episodes button\.cached/);
assert.match(app, /async function switchPlayerSource/);
assert.match(app, /function refreshCachedBadges/);

console.log('Pages 播放器独立换源/广告与按集缓存通过：逐行简介、整线标记、已缓冲集可查且不谎报');
