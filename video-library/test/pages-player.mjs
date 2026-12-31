import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

// 把 app.js 的播放段真源码放进 vm，用假的 DOM / 上游跑一遍：
// 下一集自动播放、片尾预取与无缝衔接、出错换线路、全屏按钮合并。
const ROOT = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'pages');
const app = await fs.readFile(path.join(ROOT, 'app.js'), 'utf8');
const start = app.indexOf('// 解析 + 探活一次搞定');
const end = app.indexOf('// ── 事件绑定', start);
assert.ok(start > 0 && end > start, '未找到播放段');
const code = app.slice(start, end);

class El {
  constructor(id = '') {
    this.id = id;
    this.textContent = '';
    this.innerHTML = '';
    this.style = {};
    this.children = [];
    this.listeners = {};
    this.duration = 0;
    this.currentTime = 0;
    const set = new Set();
    this.classList = {
      add: (...c) => c.forEach((x) => set.add(x)),
      remove: (...c) => c.forEach((x) => set.delete(x)),
      contains: (c) => set.has(c),
      toggle: (c, force) => { const on = force === undefined ? !set.has(c) : !!force; if (on) set.add(c); else set.delete(c); return on; },
    };
  }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter((f) => f !== fn); }
  append(...nodes) { this.children.push(...nodes); }
  appendChild(n) { n.parent = this; this.children.push(n); return n; }
  replaceChildren(...nodes) { this.children = nodes.slice(); }
  querySelectorAll() { return []; }
  querySelector() { return null; }
  removeAttribute() {}
  pause() {}
  load() {}
  play() { return Promise.resolve(); }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); }
}

const els = new Map();
const $ = (sel) => {
  if (!els.has(sel)) els.set(sel, new El(sel));
  return els.get(sel);
};
let fsEl = null;
const docListeners = {};
const document = {
  get fullscreenElement() { return fsEl; },
  addEventListener: (t, fn) => { (docListeners[t] ||= []).push(fn); },
  createElement: (tag) => { const e = new El(tag); e.tagName = tag; return e; },
  body: new El('body'),
  exitFullscreen: () => { fsEl = null; (docListeners.fullscreenchange || []).forEach((f) => f()); return Promise.resolve(); },
};
const player = $('#modal-player');
player.requestFullscreen = () => { fsEl = player; (docListeners.fullscreenchange || []).forEach((f) => f()); return Promise.resolve(); };

const eps = [1, 2, 3].map((n) => ({ ep: n, sid: '1', source: '1', label: `第${n}集`, href: `https://gqc2.top/bofang/7-1-${n}.html` }));
const streams = [
  { type: 'mp4', source: '页面脚本', url: 'https://cdn.example.net/line1.mp4', referer: eps[0].href },
  { type: 'mp4', source: '页面脚本', url: 'https://cdn.example.net/line2.mp4', referer: eps[0].href },
];
const item = { id: 'lib-1', title: '测试片', site: 'gqc', siteId: '7', episodes: eps, streams: {}, progress: { ep: 1, pos: 0, dur: 0 } };

const fastTimeout = (fn, ms) => setTimeout(fn, Math.min(ms || 0, 1));
const ctx = {
  console, URL, Uint8Array, TextDecoder, Response, AbortSignal, Date, Error, JSON, String, Number, Set, Map,
  Math, Array, Object, Promise, setTimeout: fastTimeout, clearTimeout, setInterval, clearInterval,
  document, $, window: { Hls: null },
  NEXT_LEAD: 60, PROBE_TIMEOUT: 6000, PROBE_CONCURRENCY: 3, PROGRESS_SYNC_GAP: 30000,
  settings: { playProxy: true },
  assetUrl: (u) => `asset:${u}`,
  esc: (x) => String(x),
  toast: () => {},
  modal: (id, show) => $(id).classList.toggle('hidden', !show),
  ensureSW: async () => true,
  renderEpisodes: () => {},
  renderPlayerEpisodes: () => {},
  findEpisode: (it, ref) => typeof ref === 'object' && ref ? ref : (it?.episodes || []).find((e) => e.href === ref) || null,
  episodeSequence: (it, ep) => (it?.episodes || []).filter((e) => (e.source || '默认') === (ep?.source || ctx.state.source || '默认'))
    .reduce((out, e) => (out.some((x) => x.ep === e.ep) ? out : [...out, e]), []).sort((a, b) => a.ep - b.ep),
  nextEpisode: (it, ep) => {
    const seq = ctx.episodeSequence ? ctx.episodeSequence(it, ep) : [];
    return seq.find((e) => e.ep > ep.ep) || null;
  },
  resolveEpisode: async () => streams.slice(),
  probeStream: async () => ({ cls: 'ok', label: '可用', detail: '206' }),
  mapLimit: (items, limit, fn) => Promise.all(items.map(fn)),
  store: { get: () => null, progress: () => false, setOverlayProgress: () => false, data: { overlays: { progress: [] } } },
  makeKey: () => '',
  persist: () => {},
  syncMessage: async () => ({}),
  bridgeVersion: 0, lastProgressSyncAt: 0,
  state: { detail: item, episode: null, source: '1', nextPlan: null, prefetching: false, nextFailed: 0 },
  probeRun: 0, playGen: 0, hintTimer: null, playCtx: null, hls: null, progressTimer: null,
};
vm.createContext(ctx);
vm.runInContext(code, ctx, { filename: 'pages-player.js' });

// 1. 进场只铺满网页，不自动申请浏览器真全屏；按钮与播放器内的全屏状态合并。
ctx.play(item, eps[0], streams[0], { item, ep: eps[0], streams, results: streams.map(() => ({ cls: 'ok' })), best: streams[0] });
assert.equal(ctx.playCtx.number, 1);
assert.equal(player.classList.contains('cinema'), true);
assert.equal(fsEl, null, '进场不得自己变成浏览器全屏');
assert.equal($('#btn-fullscreen').textContent, '退出全屏');
assert.equal($('#player-title').textContent, '测试片 · 第1集');
assert.doesNotMatch(app, /#player-status/);
assert.doesNotMatch(await fs.readFile(path.join(ROOT, 'index.html'), 'utf8'), /id="player-status"/);

// 2. 片尾前 60 秒后台预取下一集，并预热一份视频缓冲。
const video = $('#video');
video.duration = 600; video.currentTime = 560;
let prefetchPromise;
const originalPrefetch = ctx.prefetchNext;
ctx.prefetchNext = (...a) => { prefetchPromise = originalPrefetch(...a); return prefetchPromise; };
ctx.onTimeUpdate();
await prefetchPromise;
assert.equal($('#player-hint').textContent.includes('已后台就绪'), true);
assert.equal(ctx.state.nextPlan?.ep.ep, 2, '下一集计划应就绪');
assert.equal($('#btn-next-ep').classList.contains('ready'), true);
assert.ok(ctx.state.nextPlan.preload?.video, '下一集应已预缓冲');
const pre = ctx.state.nextPlan.preload.video;
assert.ok(document.body.children.includes(pre));

// 3. ended 直接用预取计划无缝衔接，不再等解析。
ctx.onEnded();
assert.equal(ctx.playCtx.number, 2);
assert.equal(ctx.state.nextPlan, null);
assert.equal(document.body.children.includes(pre), false, '预缓冲要清理掉');
assert.equal($('#player-title').textContent, '测试片 · 第2集');

// 4. 手动「下一集」也会自动解析、自动选线路、自动播放。
await ctx.playNext();
assert.equal(ctx.playCtx.number, 3);
assert.equal($('#player-title').textContent, '测试片 · 第3集');
await ctx.playNext();
assert.equal(ctx.playCtx.number, 3, '最后一集不跳转');

// 5. 播放出错先在本集剩下的线路里自动换一条；全试过才开选集抽屉。
ctx.onPlaybackError('MEDIA_ERROR');
assert.equal(ctx.playCtx.stream.url, streams[1].url);
assert.equal(ctx.playCtx.number, 3, '换线路不能掉回第 1 集');
ctx.onPlaybackError('MEDIA_ERROR');
assert.equal($('#player-episodes').classList.contains('hidden'), false, '线路用尽后打开播放器内选集');

// 6. 同一个按钮进入/退出网页内铺满，全程不申请浏览器真全屏；原生全屏按钮与 Esc 同步状态。
ctx.toggleCinema();
assert.equal(fsEl, null, '退出网页全屏不应触发浏览器全屏');
assert.equal(player.classList.contains('cinema'), false);
ctx.toggleCinema();
assert.equal(player.classList.contains('cinema'), true);
assert.equal(fsEl, null, '进入网页全屏也不应触发浏览器全屏');
await player.requestFullscreen();
assert.equal($('#btn-fullscreen').textContent, '退出全屏');
assert.equal(player.classList.contains('cinema'), true, '原生全屏时保持网页内铺满');
await document.exitFullscreen();
assert.equal(player.classList.contains('cinema'), false, '原生全屏退出要一起收掉铺满态');
ctx.play(item, eps[0], streams[0], null);

// 7. 关播放器清干净播放上下文与预取计划。
ctx.closePlayer();
assert.equal(ctx.playCtx, null);
assert.equal(ctx.state.nextPlan, null);
assert.equal($('#modal-player').classList.contains('hidden'), true);

console.log('Pages 播放器通过：下集自动解析/起播、片尾预取与无缝衔接、出错换线路、播放器内选集、唯一全屏按钮');
