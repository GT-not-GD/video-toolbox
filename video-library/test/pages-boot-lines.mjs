import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

// 进场「打开共青春就没然后」与「源测试太快关、全部失败」：真源码 + 可控定时器/桥超时。
const ROOT = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'pages');
const app = await fs.readFile(path.join(ROOT, 'app.js'), 'utf8');
const userScript = await fs.readFile(path.join(ROOT, '..', '..', 'video-toolbox.user.js'), 'utf8');
const slice = (a, b) => {
  const i = app.indexOf(a), j = app.indexOf(b, i);
  assert.ok(i > 0 && j > i, `找不到源码段 ${a}`);
  return app.slice(i, j);
};
const bootCode = [
  slice('// 用户脚本桥：工具箱', 'function timeoutBridgeJob'),
  slice('/* 首屏目录在浏览器验证期间', '// 脚本通知「正在开真实标签页过验证'),
  slice('const VERIFY_STATUS_TEXT', 'function syncMessage'),
  slice('// 自动重试/手动刷新都要重新发一次桥请求', 'async function loadCatalog'),
].join('\n');

// 1. 首屏目录自动恢复：verifying 之后再没收到 ready 也能自己重试到卡片出现；收到 ready 立刻重拉。
{
  const timers = [], toasts = [], statuses = [];
  let tid = 0, handler = null, catalogCalls = 0, succeedOn = 3;
  const els = new Map();
  const makeEl = () => ({ classList: { contains: () => false, toggle: () => {}, add: () => {}, remove: () => {} }, textContent: '' });
  const $ = (s) => { if (!els.has(s)) els.set(s, makeEl()); return els.get(s); };
  const state = { view: 'catalog', cards: [], busy: false, episode: null, cat: { page: 1 },
    lineMeasureFor: '', lineMeasureAt: 0 };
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
    logEvent: () => {}, console, Error, String, Number, Object, Array, Math, Promise, Date, Map, Set,
    window: {
      addEventListener: (t, fn) => { if (t === 'message') handler = fn; },
      postMessage: () => {},
    },
    setTimeout: (fn, ms) => { timers.push({ id: ++tid, fn, ms, cleared: false }); return tid; },
    clearTimeout: (id) => { const t = timers.find((x) => x.id === id); if (t) t.cleared = true; },
    BRIDGE_TAG: '__vtbBridge', BRIDGE_TIMEOUT: 45000, BRIDGE_FAST_TIMEOUT: 12000,
    BRIDGE_VERIFY_TIMEOUT: 90000, CATALOG_RETRY_MS: 3000, CATALOG_RETRY_MAX: 20,
    bridgeVersion: 1, bridgeReadyResolve: () => {}, bridgePending: new Map(), syncPending: new Map(),
    extendBridgeTimers: () => {},
    bridgeWarm: false, bridgeVerifying: false, verifyFailed: null, bridgeStatusShown: false, bridgeGraceUntil: 0,
    pendingEpisodeRetry: null, settings: { autoLine: false }, measureLinesInBackground: () => {},
    htmlPending: new Map([['https://gqc2.top/vodshow/1.html|https://gqc2.top/', Promise.resolve('旧请求')]]),
    GQC_ORIGIN: 'https://gqc2.top', buildListUrl: () => 'https://gqc2.top/vodshow/1.html',
    state, $, playCtx: null,
    toast: (m) => toasts.push(m), playerHint: () => {}, epStatus: (m) => statuses.push(m),
    // 真源码里的 restartCatalog 会清掉旧请求；让 loadCatalog 第 N 次才拿到卡片。
    loadCatalog: () => {
      assert.equal(ctx.htmlPending.size, 0, '重试不能复用还在等验证的旧请求');
      catalogCalls++;
      if (catalogCalls >= succeedOn) state.cards = [{ siteId: '7' }];
    },
    loadEpisode: () => {},
    loadCatalogBatch: () => ctx.loadCatalog(),
  };
  vm.createContext(ctx);
  vm.runInContext(bootCode, ctx, { filename: 'pages-boot.js' });
  assert.ok(handler, '要注册 message 监听');
  const fire = (d) => handler({ data: { __vtbBridge: 1, ...d }, source: ctx.window });
  const runTimers = (n = 20) => {
    for (let k = 0; k < n; k++) {
      const t = timers.filter((x) => !x.cleared && !x.ran).find((x) => x.fn.name === 'run');
      if (!t || state.cards.length) return;
      t.ran = true;
      t.fn();
    }
  };

  // 脚本开了【共青春】验证标签页，但 ready 状态丢了：目录仍按间隔自己重来，直到出现卡片。
  fire({ kind: 'status', phase: 'verifying', origin: 'https://gqc2.top' });
  assert.ok(timers.some((t) => t.ms === 3000 && t.fn.name === 'run'), '验证期间排好自动重试');
  for (let k = 0; k < 5 && !state.cards.length; k++) runTimers(2);
  assert.equal(state.cards.length, 1, '不用点刷新，卡片自己出现');
  assert.equal(catalogCalls, 3, '成功即停，不再重复打桥');
  const callsAtSuccess = catalogCalls;
  runTimers(8);
  assert.equal(catalogCalls, callsAtSuccess, '卡片出现后重试链停止');

  // 另一种：ready 一到立即重拉，不等 3 秒定时器。
  state.cards = []; catalogCalls = 0; succeedOn = 1;
  ctx.htmlPending.set('https://gqc2.top/vodshow/1.html|https://gqc2.top/', Promise.resolve('旧请求'));
  vm.runInContext('catalogBootTimer = null; catalogBootTries = 0;', ctx);
  fire({ kind: 'status', phase: 'verifying', origin: 'https://gqc2.top' });
  fire({ kind: 'status', phase: 'ready', origin: 'https://gqc2.top' });
  assert.equal(catalogCalls, 1, 'ready 立即重拉目录');
  assert.equal(state.cards.length, 1);

  // 验证失败也不能只弹提示「稍后再试」，要继续自动重试。
  state.cards = []; catalogCalls = 0; succeedOn = 2;
  ctx.htmlPending.set('https://gqc2.top/vodshow/1.html|https://gqc2.top/', Promise.resolve('旧请求'));
  vm.runInContext('catalogBootTimer = null; catalogBootTries = 0;', ctx);
  fire({ kind: 'status', phase: 'failed', origin: 'https://gqc2.top' });
  assert.match(toasts.at(-1), /自动重试目录/);
  runTimers(4);
  assert.equal(state.cards.length, 1, 'failed 之后也能自己恢复');
}

// 2. 线路测试期间每条请求都给足超时；探活不再 3.5 秒掐断清单/分片。
{
  const fStart = app.indexOf('// 同一 URL 的并发');
  const fEnd = app.indexOf('function assetUrl', fStart);
  const fctx = {
    logEvent: () => {}, URL, Error, String, Array, Object, Promise, AbortSignal, Map, Date,
    BRIDGE_TAG: '__vtbBridge', BRIDGE_TIMEOUT: 45000, BRIDGE_FAST_TIMEOUT: 12000,
    BRIDGE_VERIFY_TIMEOUT: 90000,
    BRIDGE_HOSTS: [/^(?:www\.)?gqc2\.top$/i],
    bridgeVersion: 1, bridgeWarm: false, bridgeVerifying: false, verifyFailed: null,
    htmlPending: new Map(), state: { episode: null, lineBusy: false }, bridgeGraceUntil: 0,
    window: { postMessage: () => {} },
    bridgeFetch: async (_u, _r, ms) => { fctx.timeouts.push(ms); return '<!doctype html><html>ok</html>'; },
    templates: () => [], proxyHref: () => '', decodeBody: () => '', fetch: async () => ({ ok: false }),
    timeouts: [],
  };
  vm.createContext(fctx);
  vm.runInContext(app.slice(fStart, fEnd), fctx, { filename: 'pages-fetch-via-proxy.js' });
  const target = 'https://gqc2.top/bofang/7-2-1.html';
  await fctx.fetchViaProxy(target, 'https://gqc2.top/');
  fctx.bridgeWarm = true; fctx.bridgeGraceUntil = 0;
  await fctx.fetchViaProxy(target + '?x=1', 'https://gqc2.top/');
  fctx.state.lineBusy = true;
  await fctx.fetchViaProxy(target + '?x=2', 'https://gqc2.top/');
  fctx.state.lineBusy = false; fctx.bridgeVerifying = true;
  await fctx.fetchViaProxy(target + '?x=3', 'https://gqc2.top/');
  assert.deepEqual(fctx.timeouts, [45000, 12000, 90000, 90000],
    '首请求 45s / 暖桥 12s / 线路测试与验证期间 90s，不会把整批线路提前掐断');
  assert.match(app, /const PROBE_TIMEOUT = 8000/);
  assert.match(app, /state\.lineTestDone\+\+; syncLineTestButton\(\)/);
  assert.match(app, /function syncLineTestButton\(\)/);
}

// 3. 脚本侧：验证标签页等全部请求测完再关，版本与常量都要落地。
assert.match(userScript, /^\/\/ @version\s+3\.35\.51$/m);
assert.match(userScript, /var KEEPALIVE_IDLE_MS = 4000;/);
assert.match(userScript, /var KEEPALIVE_MAX_MS = 180000;/);
assert.match(userScript, /function holdTabUntilQuiet\(/);
assert.match(userScript, /holdTabUntilQuiet\(closeTab\)/);
assert.match(userScript, /if \(inFlight > 0 \|\| jobsPending\(\) > 0\) calm = 0;/);
assert.match(app, /const CATALOG_RETRY_MS = 3000, CATALOG_RETRY_MAX = 20/);
assert.match(app, /function scheduleCatalogRetry\(/);
assert.match(app, /function restartCatalog\(/);
assert.match(app, /htmlPending\.delete\(`\$\{url\}\|\$\{GQC_ORIGIN\}\/`\)/);
assert.match(app, /正在等浏览器验证并自动重试目录，不用点「刷新」/);

console.log('Pages 进场自动恢复与完整源测试通过：目录验证期自动重试、标签页测完才关、线路不再被短超时掐断');
