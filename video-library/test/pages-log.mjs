import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

// 换线路要有广告/分辨率简介；看片时不报「正在等待浏览器验证」；诊断日志可导出。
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
  slice('/* ── 诊断日志：', 'function toast(msg)'),
  slice('// 用户脚本桥：工具箱', 'function syncMessage'),
  slice('// 换源与标记广告都在播放器内的独立面板', "const LINE_PREFS_KEY = 'vtb_line_prefs_v1';"),
  slice('function lineKey(item, ep)', 'function lineScore('),
].join('\n');

class El {
  constructor(id = '') {
    this.id = id; this.textContent = ''; this.title = ''; this.children = [];
    this.dataset = {}; this.style = {}; this.classes = new Set(); this.listeners = {};
    this.scrollTop = 0; this.scrollHeight = 0; this.href = ''; this.download = '';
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
  fire(t) { for (const fn of this.listeners[t] || []) fn(); }
  replaceChildren(...nodes) { this.children = nodes.slice(); }
  appendChild(n) { this.children.push(n); return n; }
  append(...nodes) { this.children.push(...nodes); }
  querySelector() { return null; }
  querySelectorAll(sel) {
    if (sel === '.pe-fixed') return this.children.filter((c) => c.classes.has('pe-fixed'));
    if (sel === 'button[data-cache-key]') return this.children.filter((c) => c.dataset.cacheKey !== undefined);
    return [];
  }
  click() { this.clicked = true; }
  remove() { this.removed = true; }
}
const els = new Map();
const $ = (sel) => { if (!els.has(sel)) els.set(sel, new El(sel)); return els.get(sel); };
const statusEl = $('#ep-status');
statusEl.textContent = '第1集 · 已就绪 · GX线';
$('#modal-settings').classList.remove('hidden');

const toasts = [], statuses = [], clipboard = [], revoked = [];
const anchors = [];
const bridge = {};
const document = {
  createElement: () => { const a = new El('a'); anchors.push(a); return a; },
  body: new El('body'),
};
class FakeBlob { constructor(parts) { this.text = parts.join(''); } }
const URL = { createObjectURL: (blob) => { URL.lastBlob = blob; return 'blob:log'; }, revokeObjectURL: (u) => revoked.push(u) };
const ep = { ep: 1, source: 'GX', label: '第1集', href: 'https://gqc2.top/bofang/7-GX-1.html' };
const item = { id: 'lib-7', siteId: '7', title: '测试片', episodes: [ep, { ...ep, source: 'FB' }] };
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
  saveLinePrefs: () => {}, detailEpisodes: (it) => (it?.episodes || []), renderPlayerDiagnostics: () => {},
  pendingEpisodeRetry: null, settings: { cacheMB: 300, playProxy: true, autoLine: true }, measureLinesInBackground: () => {}, pickBestLine: async () => null,
  console, Error, String, Number, Object, Array, Set, Map, Promise, Math, Date, JSON, AbortSignal,
  document, $, URL, Blob: FakeBlob,
  location: { href: 'https://gt-not-gd.github.io/video-toolbox/video-library/pages/' },
  navigator: { userAgent: 'TestBrowser/1.0', serviceWorker: {}, clipboard: { writeText: async (t) => clipboard.push(t) } },
  caches: {},
  setTimeout: (fn) => { fn(); return 1; }, clearTimeout: () => {},
  bridgeVersion: 1, bridgeWarm: false, bridgeVerifying: false, bridgeStatusShown: false,
  verifyFailed: null, bridgeGraceUntil: 0, BRIDGE_TAG: '__vtbBridge',
  BRIDGE_TIMEOUT: 45000, BRIDGE_FAST_TIMEOUT: 12000, BRIDGE_VERIFY_TIMEOUT: 90000,
  CATALOG_RETRY_MS: 3000, CATALOG_RETRY_MAX: 20,
  bridgePending: new Map(), syncPending: new Map(), bridgeReadyResolve: () => {},
  window: { addEventListener: (t, f) => { if (t === 'message') bridge.handler = f; }, postMessage: () => {} },
  state: { view: 'library', cards: [], busy: false, detail: item, episode: ep, source: 'GX',
    lineChosenFor: 'lib-7', lineChosen: '7:GX', cacheTracks: new Map(), lineMeasureFor: '', lineMeasureAt: 0 },
  playCtx: null,
  toast: (m) => toasts.push(m), epStatus: (m) => statuses.push(m),
  playerHint: () => {}, restartCatalog: () => {}, loadCatalog: () => { ctx.catalogCalls = (ctx.catalogCalls || 0) + 1; },
  loadEpisode: async () => {}, renderEpisodes: () => {}, renderPlayerEpisodes: () => {},
  syncLineBadge: () => {},
  findEpisode: () => ep, esc: (x) => String(x),
  linePrefs: {
    '7:GX': { name: 'GX', ads: false, height: 1080, bandwidth: 8000000, ms: 220, okRate: 0.65 },
    '7:FB': { name: 'FB', ads: true, height: 480, bandwidth: 1200000, ms: 1800, okRate: 0.2 },
  },
};
vm.createContext(ctx);
vm.runInContext(code, ctx, { filename: 'pages-log.js' });
// message handler 在源码段里通过 window.addEventListener 注册，用注入的引用触发。
assert.ok(bridge.handler, '要注册 message 监听');
const fire = (d) => bridge.handler({ data: { __vtbBridge: 1, ...d }, source: ctx.window });

// 1. 线路简介：分辨率/带宽、测速、成功率与整线广告标记；抽屉里有可读的一行说明。
const gx = vm.runInContext("lineIntro('GX', state.detail, state.episode)", ctx);
assert.equal(gx.quality, '1080p（8 Mbps）');
assert.equal(gx.short, '1080p · 无广告');
assert.match(gx.full, /220 ms · 无广告标记 · 成功率 65%/);
const fb = vm.runInContext("lineIntro('FB', state.detail, state.episode)", ctx);
assert.equal(fb.ads, true);
assert.match(fb.full, /480p（1\.2 Mbps） · 1800 ms · 已标记画面广告（快进不了） · 成功率 20%/);
assert.equal(vm.runInContext("lineIntro('画质未测', state.detail, state.episode).quality", ctx), '画质未验证');
vm.runInContext('renderPlayerSources()', ctx);
const lineBox = $('#player-lines');
assert.equal(lineBox.children.length, 2, '换源面板每条线路一行');
const rowOf = (i) => lineBox.children[i];
const useOf = (i) => rowOf(i).children[0];
assert.equal(useOf(0).children[0].textContent, 'GX · 当前');
assert.equal(useOf(1).children[0].textContent, 'FB');
assert.match(useOf(0).children[1].textContent, /1080p（8 Mbps） · 220 ms · 无广告标记 · 成功率 65%/);
assert.match(useOf(1).children[1].textContent, /480p（1\.2 Mbps） · 1800 ms · 画面广告 · 仍可选用（快进不了） · 成功率 20%/);
assert.equal(rowOf(1).classes.has('marked-line'), true);
assert.equal(/\bad-/.test(rowOf(1).className || ''), false, '换源行不能带 ad-* 类名，否则广告拦截扩展会整行隐藏');
assert.match(useOf(1).title, /480p（1\.2 Mbps）.+已标记画面广告/);
assert.equal(rowOf(1).children[1].textContent, '取消画面广告标记');
assert.match($('#plp-title').textContent, /换源 · 2 条线路/);
const info = $('#player-lines-info');
assert.match(info.textContent, /当前线路：GX 线 · 1080p（8 Mbps） · 220 ms · 无广告标记 · 成功率 65%/);
assert.match(info.textContent, /自动最佳线路：开（已选 GX）/);
useOf(1).fire('mouseenter');
assert.match(info.textContent, /预备切换：FB 线 .*已标记画面广告/);
useOf(1).fire('mouseleave');
assert.match(info.textContent, /当前线路：GX 线/);
// 面板里可以直接给任意线路标记/取消广告，不必先切过去。
rowOf(0).children[1].fire('click');
assert.equal(vm.runInContext("linePrefs['7:GX'].ads", ctx), true);
assert.match(toasts.at(-1), /已把 GX 线标记为快进不了的画面广告/);
rowOf(0).children[1].fire('click');
assert.equal(vm.runInContext("linePrefs['7:GX'].ads", ctx), false);

// 2. 已在看片时后台验证不再往详情里写「正在等待浏览器验证」。
toasts.length = 0; statuses.length = 0;
ctx.playCtx = { gen: 1, ep, item, number: 1 };
fire({ kind: 'status', phase: 'verifying', origin: 'https://gqc2.top' });
assert.equal(ctx.bridgeVerifying, true);
assert.equal(statuses.length, 0, '看片时不该出现误导性的验证提示');
assert.equal(toasts.length, 0, '看片时不弹验证 toast');
assert.equal(statusEl.textContent, '第1集 · 已就绪 · GX线');
ctx.playCtx = null;
fire({ kind: 'status', phase: 'verifying', origin: 'https://gqc2.top' });
assert.equal(statuses.at(-1), '正在等待浏览器验证（完成后自动重试）…');
assert.equal(statusEl.textContent, '第1集 · 已就绪 · GX线', '假 DOM 的 epStatus 只是记录，需手动同步');
statusEl.textContent = statuses.at(-1);
fire({ kind: 'status', phase: 'ready', origin: 'https://gqc2.top' });
assert.equal(statuses.at(-1), '第1集 · 已就绪 · GX线', '验证完成要恢复之前的集状态');
assert.equal(ctx.bridgeWarm, true);
assert.ok(ctx.bridgeGraceUntil > 0);
assert.match(vm.runInContext('logLines', ctx).at(-1).detail, /浏览器验证完成/);
statusEl.textContent = '正在等待浏览器验证（完成后自动重试）…';
vm.runInContext('verifyStatusShown = true; verifyStatusPrev = "";', ctx);
fire({ kind: 'status', phase: 'failed', origin: 'https://gqc2.top' });
assert.equal(statuses.at(-1), '', '验证失败也要清掉这句提示');
assert.match(toasts.at(-1), /正在自动重试目录/);

// 3. 日志：环形上限、视图只显示末尾、导出/复制内容含环境与事件，且是用户主动下载。
vm.runInContext('logLines.length = 0;', ctx);
for (let i = 0; i < 450; i++) vm.runInContext(`logEvent('tick', '第${i}条')`, ctx);
assert.equal(vm.runInContext('logLines.length', ctx), 400);
assert.equal(vm.runInContext('logLines[0].detail', ctx), '第50条');
const view = $('#log-view');
assert.equal(view.textContent.split('\n').length, 14, '设置里只展示最后 14 条');
assert.match(view.textContent, /\[info\] tick · 第449条/);
const text = vm.runInContext('logExportText()', ctx);
assert.match(text, /视频工具箱 · Pages 版诊断日志/);
assert.match(text, /脚本桥：已连接 v1/);
assert.match(text, /TestBrowser\/1\.0/);
assert.match(text, /缓存上限 300 MB/);
assert.match(text, /共 400 条/);
assert.match(text, /\[info\] tick · 第449条/);
assert.match(vm.runInContext('logFileName()', ctx), /^vtb-log-\d{8}-\d{6}\.txt$/);
vm.runInContext('downloadLog()', ctx);
assert.equal(anchors.at(-1).download.startsWith('vtb-log-'), true);
assert.equal(anchors.at(-1).clicked, true);
assert.equal(anchors.at(-1).removed, true);
assert.match(URL.lastBlob.text, /脚本桥：已连接 v1/);
assert.deepEqual(revoked, ['blob:log']);
await vm.runInContext('copyLog()', ctx);
assert.match(clipboard.at(-1), /\[info\] tick · 第50条/);
vm.runInContext("logEvent('dup', '同一条'); logEvent('dup', '同一条');", ctx);
assert.equal(vm.runInContext("logLines.filter((x) => x.kind === 'dup').length", ctx), 1, '重复消息不刷屏');

// 4. 界面与源码契约：日志按钮、简介行、状态修复都在。
for (const id of ['btn-log-export', 'btn-log-copy', 'btn-log-clear', 'log-view', 'player-lines-info']) {
  assert.ok(html.includes(`id="${id}"`), `缺少 ${id}`);
}
assert.match(css, /\.log-view \{[^}]*max-height/);
assert.match(css, /\.player-lines-panel \{[^}]*flex-direction: column/);
assert.match(html, /id="plp-close"/);
assert.match(app, /function clearVerifyStatus/);
assert.match(app, /function logExportText/);
assert.match(app, /function downloadLog/);
assert.match(app, /logEvent\('bridge', `浏览器验证/);
assert.match(app, /if \(playCtx\) return;/, '看片时不写验证提示');
assert.match(app, /绝不上传/);
assert.match(app, /日志不上传、不进 Drive/);

console.log('Pages 线路简介/验证状态/诊断日志通过：分辨率与广告可查、看片不误报、日志可导出');
