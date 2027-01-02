import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { Store } from '../pages/store.js';
import { makeKey } from '../pages/lib/sites.js';

// 卡片与详情必须是同一集；换源面板里直接能测全部线路，重复的广告按钮与蓝色徽标要删掉。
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
  slice('// 卡片「继续观看」用的是', '/* 未在片库的观看记录'),
  slice('function renderEpisodes()', '// 选集一律以'),
].join('\n');

// 一部 26 集、6 条线路的片：卡片读到的是脚本同步来的第 12 集，片库条目却还停在第 5 集。
const sources = ['2', '4', '6', '7', '12', '1'];
const eps = sources.flatMap((s) => Array.from({ length: 26 }, (_, i) => ({
  ep: i + 1, sid: s, source: s, label: `第${String(i + 1).padStart(2, '0')}集`,
  href: `https://gqc2.top/bofang/7-${s}-${i + 1}.html`,
})));
const key = makeKey('云深不知梦');
const item = {
  id: 'lib-7', key, title: '云深不知梦', site: 'gqc', siteId: '7', episodes: eps,
  progress: { ep: 5, pos: 60, dur: 1200, updatedAt: 1000 },
};
const store = new Store();
store.data.items = [item];
store.data.overlays.progress = [{ key, title: '云深不知梦', ep: 12, pos: 300, dur: 1200,
  site: 'gqc', siteId: '7', updatedAt: 9000 }];
const card = store.continueEntries()[0];
assert.equal(card.ep, 12, '卡片上的继续观看是第 12 集');
assert.equal(card.item, item);

const dom = new JSDOM(html);
const $ = (sel) => dom.window.document.querySelector(sel);
const calls = [], timers = [], toasts = [];
const state = { detail: item, episode: null, source: '', lineChosenFor: '', lineBusy: false };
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
  console, URL, String, Number, Math, Date, Object, Array, Set, Map, Promise, JSON,
  document: dom.window.document, $, store, makeKey, state,
  detailEpisodes: (it) => (it?.episodes || []),
  episodeStats: (it) => ({ episodes: 26, sources: sources.length, links: eps.length }),
  esc: (x) => String(x),
  toast: (m) => toasts.push(m),
  openDetail: (id) => { calls.push({ type: 'openDetail', id }); state.detail = item; },
  renderPlayerEpisodes: () => {},
  loadEpisode: async (ep) => { calls.push({ type: 'loadEpisode', ep }); return {}; },
  openContinue: (x) => { calls.push({ type: 'openContinue', x }); },
  setTimeout: (fn) => { timers.push(fn); return 1; },
};
vm.createContext(ctx);
vm.runInContext(code, ctx, { filename: 'pages-progress-ui.js' });

// 1. 卡片的那份记录就是详情用的进度，不再被旧的 item.progress 顶成第 5 集。
assert.equal(ctx.effectiveProgress(item).ep, 12);
assert.equal(ctx.effectiveProgress(item).pos, 300);
assert.equal(ctx.progressEpisode(item).ep, 12, '详情默认选中卡片那一集');
assert.equal(ctx.effectiveProgress({ ...item, key: '', title: '另一部片' }).ep, 5,
  '没有同步记录时退回条目自己的进度');

// 2. 详情棋盘：每条线路都高亮同一集（第 12 集），第 5 集只算已看。
ctx.renderEpisodes();
const current = () => [...$('#ep-list').querySelectorAll('button.current')].map((b) => b.textContent);
assert.deepEqual(current(), ['第12集']);
assert.equal($('#ep-list').querySelectorAll('button.watched').length, 11, '前 11 集算已看');
assert.equal($('#ep-sources').querySelectorAll('button').length, 6);
state.source = '12';
ctx.renderEpisodes();
assert.deepEqual(current(), ['第12集'], '切到线路 12 仍高亮第 12 集');
state.source = '2';
state.episode = ctx.progressEpisode(item);
ctx.renderEpisodes();
assert.deepEqual(current(), ['第12集']);
assert.equal(state.episode.source, '2', '同一集落在当前线路上');

// 3. 从卡片「继续观看」进去也是这一集，不用再点选集。
state.episode = null; state.source = '2';
ctx.resumeEntry(card, item);
assert.equal(state.episode.ep, 12);
assert.deepEqual(current(), ['第12集'], '续播后详情棋盘还是第 12 集');
assert.equal(calls.filter((c) => c.type === 'openDetail').at(-1).id, 'lib-7');
assert.equal(timers.length, 1, '续播起播由定时器安排一次');
await timers[0]();
assert.equal(calls.filter((c) => c.type === 'loadEpisode').at(-1).ep.ep, 12);
assert.equal(calls.filter((c) => c.type === 'loadEpisode').length, 1);

// 4. 界面：重复的广告按钮与蓝色线路徽标删除，换源面板里新增「测试所有源信息」。
assert.doesNotMatch(html, /id="btn-player-ads"/);
assert.doesNotMatch(html, /id="player-line"/);
assert.doesNotMatch(css, /\.player-controls \.line-label/);
assert.match(html, /id="btn-player-line-test"[^>]*>测试所有源信息</);
assert.match(css, /\.plp-test \{/);
assert.doesNotMatch(app, /syncPlayerAdsButton/);
assert.doesNotMatch(app, /\$\('#player-line'\)\.addEventListener/);
assert.match(app, /state\.episode = progressEpisode\(item\)/, '详情打开时按卡片进度重新选集');
assert.doesNotMatch(app, /state\.episode = sameItem \? state\.episode/);
assert.match(app, /const curEp = state\.episode\?\.ep \|\| prog\?\.ep \|\| 1/);
assert.match(app, /const saved = prog\?\.ep === number && prog\?\.dur > 0 \? prog\.pos : 0/);

// 5. 真源码里的换源面板测试按钮：测全部线路后刷新每行简介并报出最佳线路。
class El {
  constructor(id = '') { this.id = id; this.textContent = ''; this.disabled = false; this.listeners = {}; }
  addEventListener(t, fn) { (this.listeners[t] ||= []).push(fn); }
  async fire(t) { for (const fn of this.listeners[t] || []) await fn(); }
}
const els = new Map();
const $2 = (sel) => { if (!els.has(sel)) els.set(sel, new El(sel)); return els.get(sel); };
$2('#btn-player-line-test').textContent = '测试所有源信息';
const picked = [], hints = [], testToasts = [], logs = [];
let rendered = 0;
const hItem = { id: 'lib-7', title: '云深不知梦' };
const hEp = { ep: 12, source: '2', label: '第12集' };
const hCtx = {
  console, String, Number, Object, Array, Set, Map, Promise, Math, Date, JSON,
  $: $2, logEvent: (...a) => logs.push(a), toast: (m) => testToasts.push(m),
  playerHint: (m) => hints.push(m),
  playerLineNames: () => sources,
  pickBestLine: async (it, ep) => { picked.push({ it, ep }); return { name: '7' }; },
  renderPlayerSources: () => { rendered++; }, syncLineBadge: () => {},
  playCtx: { item: hItem, ep: hEp },
  state: { detail: hItem, episode: hEp, lineBusy: false },
  setTimeout: (fn) => { fn(); return 0; },
};
vm.createContext(hCtx);
vm.runInContext(slice("$('#btn-player-line-test').addEventListener", "$('#tab-catalog').addEventListener"),
  hCtx, { filename: 'pages-player-line-test.js' });
const testBtn = $2('#btn-player-line-test');
await testBtn.fire('click');
assert.equal(picked.length, 1, '点一次就测全部线路');
assert.equal(picked[0].ep.ep, 12, '测的是当前同一集，不是第 1 集');
assert.equal(rendered, 1, '测完刷新换源面板每行简介');
assert.match(logs.at(-1)?.[1] || '', /测试全部 6 条线路/);
assert.match(hints.at(-1), /已测完 6 条线路，最佳 7/);
assert.match(testToasts.at(-1), /全部 6 条线路已测/);
assert.equal(testBtn.textContent, '测试所有源信息', '按钮文案复原');
assert.equal(testBtn.disabled, false);

// 后台正好在测时只等它收尾，不重复打一轮桥请求。
hCtx.state.lineBusy = true;
hCtx.setTimeout = (fn) => { hCtx.state.lineBusy = false; fn(); return 0; };
await testBtn.fire('click');
assert.equal(picked.length, 1, '不重复测速');
assert.equal(rendered, 2, '等后台测完仍刷新面板');
assert.equal(testBtn.disabled, false);

console.log('Pages 进度对齐与换源面板测试通过：卡片/详情同集、删重复标记与徽标、面板内测全部线路');
