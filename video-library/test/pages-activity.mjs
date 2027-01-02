import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

// 「不知道你在做什么」+「都播放了还说画质未验证」：状态条与实测起播验证。
const ROOT = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'pages');
const app = await fs.readFile(path.join(ROOT, 'app.js'), 'utf8');
const html = await fs.readFile(path.join(ROOT, 'index.html'), 'utf8');
const css = await fs.readFile(path.join(ROOT, 'style.css'), 'utf8');
const sw = await fs.readFile(path.join(ROOT, 'sw.js'), 'utf8');
const slice = (a, b) => {
  const i = app.indexOf(a), j = app.indexOf(b, i);
  assert.ok(i > 0 && j > i, `找不到源码段 ${a}`);
  return app.slice(i, j);
};

// 1. 两个状态条与进度条真的在页面上，播放时也有同一条。
assert.match(html, /id="activity"[^>]*role="status"/);
assert.match(html, /id="player-activity"[^>]*role="status"/);
assert.match(html, /id="activity-bar"[^>]*><i id="activity-fill"><\/i>/);
assert.match(css, /\.activity-bar\.indeterminate > i/);
assert.match(css, /@keyframes act-slide/);
assert.match(app, /if \(typeof setInterval === 'function'\) setInterval\(renderActivity, 1000\)/,
  '秒数要自己跳，不能等日志才动');
assert.match(app, /现在：\$\{st\.text\}/, '空白目录页也要写清现在在做什么');
assert.match(sw, /e\.data\?\.type === 'claim'/);

class El {
  constructor(sel = '') {
    this.sel = sel; this.textContent = ''; this.title = ''; this.style = {};
    this.classes = new Set(); this.children = []; this.disabled = false;
    this.classList = {
      add: (...c) => c.forEach((x) => this.classes.add(x)),
      remove: (...c) => c.forEach((x) => this.classes.delete(x)),
      contains: (c) => this.classes.has(c),
      toggle: (c, on) => { if (on) this.classes.add(c); else this.classes.delete(c); },
    };
  }
  querySelector(sel) {
    if (sel === '.activity-text') return (this.tx ||= new El('.activity-text'));
    if (sel === '.activity-time') return (this.tm ||= new El('.activity-time'));
    if (sel === '.activity-bar') return (this.bar ||= new El('.activity-bar'));
    if (sel === 'i') return (this.fill ||= new El('i'));
    return null;
  }
}
const els = new Map();
const $ = (s) => { if (!els.has(s)) els.set(s, new El(s)); return els.get(s); };
const activityEl = $('#activity'), playerActivityEl = $('#player-activity');
const testBtn = $('#btn-player-line-test');
testBtn.textContent = '测试中… 6/6';
const code = [
  slice('/* ── 诊断日志：', 'function toast(msg)'),
  slice('function lineIntro(', 'function syncPlayerLineInfo'),
  slice('/* 画面真的出来了', 'function onLoadedMetadata'),
  slice("const LINE_TEST_LABEL = '测试所有源信息';", '// 换源面板里直接测全部线路'),
].join('\n');
const saved = [];
const ep = { ep: 12, source: '6', label: '第12集', href: 'https://gqc2.top/bofang/7-6-12.html' };
const item = { id: 'lib-7', siteId: '7', title: '云深不知梦', episodes: [ep] };
const ctx = {
  togglePlayerLines: () => {},
  togglePlayerEpisodes: () => {},
  renderSkipList: () => {},
  enforceSkipRanges: () => {},
  renderSkipTime: () => {},
  togglePlayerSkip: () => {},
  holdPlayerPanels: () => {},
  wakeControls: () => {},
  console, Date, Math, Number, String, Object, Array, Set, Map, JSON, Error, Promise, URL: globalThis.URL,
  Blob: class {}, AbortSignal, setTimeout: () => 1, clearTimeout: () => {},
  document: { createElement: () => new El('a'), body: new El('body') },
  location: { href: 'https://gt-not-gd.github.io/video-toolbox/video-library/pages/' },
  navigator: { userAgent: 'Test/1', serviceWorker: {}, clipboard: {} },
  window: { addEventListener: () => {} },
  $, renderLogView: () => {}, renderPlayerDiagnostics: () => {},
  bridgeVersion: 1, bridgeVerifying: false, bridgeWarm: false, bridgeStatusShown: false,
  verifyFailed: null, catalogBootTries: 0, CATALOG_RETRY_MAX: 20,
  settings: { cacheMB: 2000, playProxy: true, autoLine: true },
  state: { view: 'catalog', cat: { page: 1 }, cards: [], busy: false, lineBusy: false,
    lineTestTotal: 0, lineTestDone: 0, cache: null },
  playCtx: null, hls: null,
  linePrefs: {},
  lineKey: (it, e) => `${it?.siteId || it?.id || ''}:${e?.source || e?.sid || '默认'}`,
  saveLinePrefs: () => saved.push(1),
  syncLineBadge: () => {}, renderPlayerSources: () => {},
  logText: (e) => `${e.kind} · ${e.detail}`,
  logFileName: () => 'log.txt',
};
vm.createContext(ctx);
vm.runInContext(code, ctx, { filename: 'pages-activity.js' });
const status = () => vm.runInContext('activityStatus()', ctx);
const render = () => vm.runInContext('renderActivity()', ctx);
const fill = activityEl.querySelector('.activity-bar').querySelector('i');
const bar = activityEl.querySelector('.activity-bar');

// 2. 空闲：说清最近动作、多久之前，进度条收起。
ctx.logEvent('init', 'Pages 版已加载');
assert.equal(status().phase, 'idle');
assert.match(activityEl.querySelector('.activity-text').textContent, /就绪 · 最近：init/);
assert.match(activityEl.querySelector('.activity-time').textContent, /s 前/);
assert.equal(bar.classList.contains('done'), true);
assert.equal(fill.style.width, '100%');
assert.equal(playerActivityEl.querySelector('.activity-text').textContent,
  activityEl.querySelector('.activity-text').textContent, '播放器里是同一条状态');

// 3. 验证阶段：n/N 进度条 + 已进行秒数，明说不用刷新。
ctx.bridgeVerifying = true;
vm.runInContext('bridgeVerifyAt = Date.now() - 5000', ctx);
ctx.catalogBootTries = 3;
render();
let st = status();
assert.equal(st.phase, 'bridge');
assert.match(activityEl.querySelector('.activity-text').textContent, /正在等浏览器验证/);
assert.match(activityEl.querySelector('.activity-text').textContent, /3\/20 次.*不用|不用刷新|验证完成会自动继续/);
assert.match(activityEl.querySelector('.activity-time').textContent, /3\/20 · 已进行 5s/);
assert.equal(fill.style.width, '15%');
assert.equal(activityEl.classList.contains('busy'), true);

// 4. 测线路阶段：6 条线路测到 3 条，进度条 50%，不是「测试中…」一挂到底。
ctx.bridgeVerifying = false;
ctx.state.lineBusy = true; ctx.state.lineTestTotal = 6; ctx.state.lineTestDone = 3;
ctx.state.lineTestAt = Date.now() - 4000;
render();
st = status();
assert.equal(st.phase, 'lines');
assert.match(activityEl.querySelector('.activity-text').textContent, /正在测 6 条线路的可播 \/ 速度 \/ 画质/);
assert.match(activityEl.querySelector('.activity-time').textContent, /3\/6 · 已进行 4s/);
assert.equal(fill.style.width, '50%');
vm.runInContext('syncLineTestButton()', ctx);
assert.equal(testBtn.textContent, '测试中… 3/6');

// 5. 测完收尾：按钮还原、状态条回到就绪/播放中。
ctx.state.lineBusy = false;
vm.runInContext('syncLineTestButton()', ctx);
assert.equal(testBtn.textContent, '测试所有源信息', '不能再把「测试中… 6/6」留在按钮上');
render();
assert.equal(status().busy, false);

// 6. 目录抓取 / 缓冲 / 播放各有明确阶段；没 n/N 时用流动进度条。
ctx.state.busy = true; ctx.state.busyAt = Date.now() - 2000; render();
assert.equal(status().phase, 'catalog');
assert.match(activityEl.querySelector('.activity-text').textContent, /正在抓取频道目录第 1 页/);
assert.equal(bar.classList.contains('indeterminate'), true);
ctx.state.busy = false;
ctx.state.cache = { label: '第12集', done: 24, total: 240, bytes: 12 * 1024 * 1024 };
render();
assert.equal(status().phase, 'cache');
assert.equal(fill.style.width, '10%');
ctx.state.cache = null;
ctx.playCtx = { item, ep, number: 12, startedAt: Date.now() - 9000 };
render();
assert.equal(status().phase, 'playing');
assert.match(activityEl.querySelector('.activity-text').textContent, /正在播放 云深不知梦 · 第12集 · 6线/);
assert.match(activityEl.querySelector('.activity-time').textContent, /已播放 9s/);

// 7. 空白目录页不能只写「这一页没有卡片」，要说现在在做什么。
render();
assert.match($('#empty-hint').textContent, /^现在：正在播放/);

// 8. 真实画面起来了 → 把分辨率/起播耗时/带宽写回线路，简介不再说未验证。
const video = $('#video');
video.readyState = 2; video.videoHeight = 608;
ctx.hls = { currentLevel: 0, levels: [{ height: 608, bitrate: 800000 }], bandwidthEstimate: 2400000 };
ctx.playCtx = { item, ep, number: 12, gen: 1, startedAt: Date.now() - 1200, verified: false };
ctx.linePrefs['7:6'] = { name: '6', okRate: 0.4 };
vm.runInContext('notePlaybackVerified()', ctx);
const pref = ctx.linePrefs['7:6'];
assert.equal(pref.played, true);
assert.equal(pref.height, 608);
assert.equal(pref.bandwidth, 2400000);
assert.ok(pref.startMs >= 1200 && pref.startMs < 3000, `起播耗时应为实测值，得到 ${pref.startMs}`);
assert.equal(pref.okRate, 0.58);
assert.equal(ctx.playCtx.verified, true);
assert.ok(saved.length >= 1, '要写回本地线路偏好');
const info = vm.runInContext("lineIntro('6', playCtx.item, playCtx.ep)", ctx);
assert.equal(info.played, true);
assert.equal(info.quality, '608p（2.4 Mbps）');
assert.match(info.speed, /起播 \d+ ms（实测）/);
assert.match(info.rate, /已实测可播 · 成功率 58%/);
assert.doesNotMatch(info.quality, /画质未验证/);
assert.doesNotMatch(info.speed, /^未测速$/);
assert.ok(vm.runInContext('logLines', ctx).some((e) => /实测起播 6 线/.test(e.detail)), '诊断日志要留下实测记录');
// 同一集重复 timeupdate 不会反复抬高成功率。
vm.runInContext('notePlaybackVerified()', ctx);
assert.equal(ctx.linePrefs['7:6'].okRate, 0.58);

console.log('Pages 状态条与实测验证通过：阶段/进度条/秒数、空白页提示、按钮还原、起播实测画质与耗时');
