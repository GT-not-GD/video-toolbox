import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

// 验证通过后页面卡住 / 解析失败：脚本的 verifying→ready 状态要延长桥超时并自动重试。
const ROOT = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'pages');
const app = await fs.readFile(path.join(ROOT, 'app.js'), 'utf8');
const html = await fs.readFile(path.join(ROOT, 'index.html'), 'utf8');
const css = await fs.readFile(path.join(ROOT, 'style.css'), 'utf8');
const start = app.indexOf('// 用户脚本桥：');
const end = app.indexOf('function syncMessage', start);
assert.ok(start > 0 && end > start, '未找到桥状态处理段');
const code = app.slice(start, end);

const posted = [], timers = [], toasts = [], hints = [], statuses = [];
let handler = null, catalogCalls = 0, episodeCalls = 0;
const els = new Map();
const makeEl = () => ({ classList: { contains: () => false, toggle: () => {}, add: () => {}, remove: () => {} }, textContent: '' });
const $ = (s) => { if (!els.has(s)) els.set(s, makeEl()); return els.get(s); };
let tid = 0;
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
  console, Error, String, Number, Object, Array, Math, Promise, Date, Map, Set,
  window: {
    addEventListener: (type, fn) => { if (type === 'message') handler = fn; },
    postMessage: (m) => posted.push(m),
  },
  setTimeout: (fn, ms) => { timers.push({ id: ++tid, fn, ms, cleared: false }); return tid; },
  clearTimeout: (id) => { const t = timers.find((x) => x.id === id); if (t) t.cleared = true; },
  BRIDGE_TAG: '__vtbBridge', BRIDGE_TIMEOUT: 45000, BRIDGE_FAST_TIMEOUT: 12000,
  BRIDGE_VERIFY_TIMEOUT: 90000, CATALOG_RETRY_MS: 3000, CATALOG_RETRY_MAX: 20,
  bridgeVersion: 1, bridgeReadyResolve: () => {}, bridgePending: new Map(), syncPending: new Map(),
  bridgeWarm: false, bridgeVerifying: false, verifyFailed: null, bridgeStatusShown: false, bridgeGraceUntil: 0,
  pendingEpisodeRetry: null, settings: { autoLine: false }, measureLinesInBackground: () => {},
  state: { view: 'catalog', cards: [], busy: false, episode: null, lineMeasureFor: '', lineMeasureAt: 0 },
  $, playCtx: null,
  toast: (m) => toasts.push(m), playerHint: (m) => hints.push(m), epStatus: (m) => statuses.push(m),
  loadCatalog: () => { catalogCalls++; }, restartCatalog: () => { catalogCalls++; },
  loadEpisode: () => { episodeCalls++; },
};
vm.createContext(ctx);
vm.runInContext(code, ctx, { filename: 'pages-verify.js' });
assert.ok(handler, '要注册 message 监听');

const fire = (d) => handler({ data: { __vtbBridge: 1, ...d }, source: ctx.window });

// 1. 在途请求遇到「正在验证」→ 超时从 12 秒延长到 90 秒，回包不会被丢掉。
const pending = ctx.bridgeFetch('https://gqc2.top/bofang/7-1-1.html', 'https://gqc2.top/', 12000);
const req = posted.at(-1);
assert.equal(req.kind, 'req');
assert.equal(timers.at(-1).ms, 12000);
fire({ kind: 'status', phase: 'verifying', origin: 'https://gqc2.top' });
assert.equal(ctx.bridgeVerifying, true);
assert.ok(timers.some((t) => t.ms === 90000), '验证期间延长在途请求超时');
assert.match(toasts.at(-1), /验证/);
assert.match(statuses.at(-1), /自动重试/);

// 2. 验证期间超时的那次操作被记下，ready 后自动重试目录，不用用户刷新。
ctx.verifyFailed = { target: req.url, referer: req.referer, at: Date.now(), epHref: '' };
fire({ kind: 'status', phase: 'ready', origin: 'https://gqc2.top' });
assert.equal(ctx.bridgeVerifying, false);
assert.equal(ctx.bridgeWarm, true, '验证过后走快速超时');
assert.equal(ctx.verifyFailed, null);
assert.equal(catalogCalls, 1, '要自动重新拉目录');
assert.match(toasts.at(-1), /自动重试/);

// 3. 验证完成后稍晚到达的 res 仍能兑现原始请求（不丢回包）。
fire({ kind: 'res', id: req.id, ok: true, status: 200, text: '<!doctype html><html>ok</html>' });
assert.equal(await pending, '<!doctype html><html>ok</html>');
assert.equal(ctx.bridgePending.size, 0);

// 4. 解析失败那一集在 ready 后自动重播，不用再点一次。
ctx.state.detail = { id: '7' };
ctx.state.view = 'library';
ctx.state.episode = { href: 'https://gqc2.top/bofang/7-1-2.html' };
ctx.verifyFailed = { target: ctx.state.episode.href, referer: '', at: Date.now(), epHref: ctx.state.episode.href };
fire({ kind: 'status', phase: 'ready' });
assert.equal(episodeCalls, 1, '要自动重试同一集');

// 4b. 验证期间点集失败（桥没抛超时但页面解析失败）也在 ready 后自动重跑同一次点击。
ctx.state.episode = { ep: 3, href: 'https://gqc2.top/bofang/7-1-3.html' };
ctx.pendingEpisodeRetry = { ep: ctx.state.episode, at: Date.now() };
ctx.verifyFailed = null;
fire({ kind: 'status', phase: 'ready' });
assert.equal(episodeCalls, 2, '验证完成后自动重播刚才失败的那一集');
assert.equal(ctx.pendingEpisodeRetry, null);

// 5. 缓存进度确实收进「选集」抽屉，不再浮在画面上。
assert.match(html, /id="player-episodes" class="player-episodes hidden">\s*<div id="cache-meter" class="cache-meter pe-fixed"/);
assert.match(css, /\.player-episodes \.pe-fixed \{ grid-column: 1 \/ -1; \}/);
assert.match(css, /\.player-episodes \.cache-meter \{ position: static/);
assert.doesNotMatch(css, /#modal-player\.cinema \.cache-meter/);
assert.match(app, /function onBridgeStatus/);
assert.match(app, /function retryAfterVerification/);
assert.match(app, /BRIDGE_VERIFY_TIMEOUT = 90000/);
assert.match(app, /bridgeGraceUntil = Date\.now\(\) \+ 20000/);

console.log('Pages 验证状态通过：延长在途超时、ready 自动重试目录/同集、缓存进度收进选集');
