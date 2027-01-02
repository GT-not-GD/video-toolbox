import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

// 把 app.js 的播放段真源码放进 vm，用假的 DOM / 上游跑一遍：
// 下一集自动播放、片尾预取与无缝衔接、出错换线路、全屏按钮合并、集身份与地址归属。
const ROOT = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'pages');
const app = await fs.readFile(path.join(ROOT, 'app.js'), 'utf8');
const html = await fs.readFile(path.join(ROOT, 'index.html'), 'utf8');
const start = app.indexOf('// 解析 + 探活一次搞定');
const end = app.indexOf('// ── 事件绑定', start);
assert.ok(start > 0 && end > start, '未找到播放段');
const progStart = app.indexOf('function effectiveProgress(item)');
const progEnd = app.indexOf('function progressEpisode', progStart);
assert.ok(progStart > 0 && progEnd > progStart, '未找到进度对齐函数');
const code = app.slice(progStart, progEnd) + app.slice(start, end);

class El {
  constructor(id = '') {
    this.id = id;
    this.textContent = '';
    this.innerHTML = '';
    this.title = '';
    this.attributes = {};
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
  setAttribute(name, value) { this.attributes[name] = value; if (name === 'title') this.title = value; }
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
// 每集必须解析出自己的地址：旧实现把整剧播放列表的前几条当本集线路，选哪集都播第 1 集。
const epStreams = (n) => [1, 2].map((line) => ({
  type: 'mp4', source: '本集播放器', current: line === 1,
  url: `https://cdn.example.net/ep${n}-line${line}.mp4`, referer: eps[n - 1].href,
}));
const item = { id: 'lib-1', title: '测试片', site: 'gqc', siteId: '7', episodes: eps, streams: {}, progress: { ep: 1, pos: 0, dur: 0 } };

const fastTimeout = (fn, ms) => setTimeout(fn, Math.min(ms || 0, 1));
const ctx = {
  togglePlayerLines: () => {},
  togglePlayerEpisodes: () => {},
  renderSkipList: () => {},
  enforceSkipRanges: () => {},
  renderSkipTime: () => {},
  togglePlayerSkip: (show) => { ctx.skipCalls = (ctx.skipCalls || 0) + 1; ctx.lastSkipShow = show; },
  holdPlayerPanels: () => {},
  wakeControls: () => {},
  renderActivity: () => {},
  logEvent: () => {}, episodeBelongs: () => true, detailEpisodes: (it) => (it?.episodes || []), streamOwnerKey: (it, url) => `${it?.id || it?.siteId || ''}|${String(url || '')}`,
  console, URL, Uint8Array, TextDecoder, Response, AbortSignal, Date, Error, JSON, String, Number, Set, Map,
  Math, Array, Object, Promise, setTimeout: fastTimeout, clearTimeout, setInterval, clearInterval,
  document, $, window: { Hls: null },
  NEXT_LEAD: 60, PROBE_TIMEOUT: 6000, PROBE_CONCURRENCY: 3, PROGRESS_SYNC_GAP: 30000,
  settings: { playProxy: true },
  assetUrl: (u) => `asset:${u}`,
  mediaSource: async (s) => `asset:${s.url}`,
  esc: (x) => String(x),
  toast: () => {},
  modal: (id, show) => $(id).classList.toggle('hidden', !show),
  ensureSW: async () => true,
  renderEpisodes: () => {},
  renderPlayerEpisodes: () => {},
  startSegmentCache: () => {}, renderCacheMeter: () => {}, syncDiagnostics: () => {}, epStatus: () => {},
  refreshCachedBadges: () => {},
  cacheToken: 0,
  findEpisode: (it, ref) => typeof ref === 'object' && ref ? ref : (it?.episodes || []).find((e) => e.href === ref) || null,
  episodeSequence: (it, ep) => (it?.episodes || []).filter((e) => (e.source || '默认') === (ep?.source || ctx.state.source || '默认'))
    .reduce((out, e) => (out.some((x) => x.ep === e.ep) ? out : [...out, e]), []).sort((a, b) => a.ep - b.ep),
  nextEpisode: (it, ep) => {
    const seq = ctx.episodeSequence ? ctx.episodeSequence(it, ep) : [];
    return seq.find((e) => e.ep > ep.ep) || null;
  },
  resolveEpisode: async (_it, href) => {
    const n = Number(/-(\d+)\.html/.exec(String(href))?.[1]) || 1;
    return { streams: epStreams(n), next: '' };
  },
  parseSiteUrl: (u) => {
    const m = /\/bofang\/(\d+)-(\d+)-(\d+)\.html/.exec(String(u));
    return m ? { kind: 'play', site: 'gqc', id: m[1], sid: m[2], ep: Number(m[3]) } : null;
  },
  streamOwners: new Map(),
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
const first = epStreams(1);
ctx.play(item, eps[0], first[0], { item, ep: eps[0], streams: first, results: first.map(() => ({ cls: 'ok' })), best: first[0] });
assert.equal(ctx.playCtx.number, 1);
assert.equal(ctx.playCtx.stream.url, first[0].url);
assert.equal(player.classList.contains('cinema'), true);
assert.equal(fsEl, null, '进场不得自己变成浏览器全屏');
assert.equal($('#btn-fullscreen').title, '退出全屏');
assert.equal($('#btn-fullscreen').classList.contains('on'), true);
assert.equal($('#player-title').textContent, '测试片 · 第1集 · 1线', '标题要写明自动选的线路');
// 续播位置读的是卡片同一份进度（云端 overlays.progress 较新时以它为准）。
ctx.store.data.overlays.progress.push({ key: '', title: '测试片', ep: 1, pos: 123, dur: 600, updatedAt: 9000 });
ctx.play(item, eps[0], first[0], { item, ep: eps[0], streams: first, results: first.map(() => ({ cls: 'ok' })), best: first[0] });
assert.equal(ctx.playCtx.saved, 123, '起播续播位置与卡片记录一致');
ctx.store.data.overlays.progress.length = 0;
assert.match(html, /class="player-tools"/, '按钮要做成进度条上的小 icon');
assert.doesNotMatch(html, /<div class="head-actions">/);
assert.doesNotMatch(app, /#player-status/);
assert.doesNotMatch(html, /id="player-status"/);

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
assert.equal(ctx.state.nextPlan.best.url, epStreams(2)[0].url, '预取必须拿到第 2 集自己的地址');
assert.equal($('#btn-next-ep').classList.contains('ready'), true);
assert.ok(ctx.state.nextPlan.preload?.video, '下一集应已预缓冲');
const pre = ctx.state.nextPlan.preload.video;
assert.ok(document.body.children.includes(pre));

// 3. ended 直接用预取计划无缝衔接，不再等解析。
ctx.onEnded();
assert.equal(ctx.playCtx.number, 2);
assert.equal(ctx.playCtx.stream.url, epStreams(2)[0].url, '无缝衔接不能还是第 1 集的地址');
assert.equal(ctx.state.nextPlan, null);
assert.equal(document.body.children.includes(pre), false, '预缓冲要清理掉');
assert.equal($('#player-title').textContent, '测试片 · 第2集 · 1线');

// 4. 手动「下一集」也会自动解析、自动选线路、自动播放。
await ctx.playNext();
assert.equal(ctx.playCtx.number, 3);
assert.equal(ctx.playCtx.stream.url, epStreams(3)[0].url, '详情/播放器内选集与下一集都必须是对应集数');
assert.equal($('#player-title').textContent, '测试片 · 第3集 · 1线');
await ctx.playNext();
assert.equal(ctx.playCtx.number, 3, '最后一集不跳转');

// 4b. 从外部选集回退到第 1 集：旧画面先停掉，播回第 1 集自己的地址。
await ctx.loadEpisode(eps[0]);
assert.equal(ctx.playCtx.number, 1);
assert.equal(ctx.playCtx.stream.url, first[0].url);
await ctx.loadEpisode(eps[2]);
assert.equal(ctx.playCtx.number, 3);
assert.equal(ctx.playCtx.stream.url, epStreams(3)[0].url);

// 5. 播放出错先在本集剩下的线路里自动换一条；全试过才开选集抽屉。
ctx.onPlaybackError('MEDIA_ERROR');
assert.equal(ctx.playCtx.stream.url, epStreams(3)[1].url);
assert.equal(ctx.playCtx.number, 3, '换线路不能掉回第 1 集');
ctx.onPlaybackError('MEDIA_ERROR');
assert.equal($('#player-episodes').classList.contains('hidden'), false, '线路用尽后打开播放器内选集');

// 5b. plan.streams 只有一条线路时，出错要解析本集其它线路并起播（含广告线路作最后备选）。
{
  const eps2 = [1, 2, 3].flatMap((n) => ['1', '2', '3'].map((src) => ({
    ep: n, sid: src, source: src, label: `第${n}集`, href: `https://gqc2.top/bofang/7-${src}-${n}.html`,
  })));
  const item2 = { ...item, episodes: eps2 };
  const lineStream = (src, n) => ({ type: 'm3u8', source: '本集播放器', current: true,
    url: `https://line${src}.example.net/ep${n}/index.m3u8`,
    referer: eps2.find((e) => e.ep === n && e.source === src).href });
  const oldResolve = ctx.resolveEpisode;
  ctx.resolveEpisode = async (_it, href) => {
    const m = /-(\d+)-(\d+)\.html/.exec(String(href));
    return { streams: [lineStream(m?.[1] || '1', Number(m?.[2]) || 1)], next: '' };
  };
  vm.runInContext("linePrefs['7:2'] = { ads: true, okRate: 0.9 };", ctx);
  const ep3 = eps2.find((e) => e.ep === 3 && e.source === '1');
  const s3 = lineStream('1', 3);
  ctx.play(item2, ep3, s3, { item: item2, ep: ep3, streams: [s3], results: [{ cls: 'untested' }], best: s3 });
  await ctx.onPlaybackError('networkError / manifestLoadError');
  const switched = ctx.playCtx;
  assert.equal(switched.number, 3, '自动换线路不能掉回第 1 集');
  assert.notEqual(switched.ep.source, '1', '要真的解析并切到别的线路');
  assert.equal(switched.ep.source, '3', '广告线路只排后面，先试无广告的 3 线');
  assert.match(switched.stream.url, /line3\.example\.net/);
  // 再来一次错误：连广告线路也要试到，不会只剩黑屏。
  await ctx.onPlaybackError('networkError');
  assert.equal(ctx.playCtx.number, 3);
  assert.equal(ctx.playCtx.ep.source, '2', '无广告线路都失败后，广告线路依然是可选项');
  ctx.resolveEpisode = oldResolve;
}

// 6. 同一个按钮进入/退出网页内铺满，全程不申请浏览器真全屏；原生全屏按钮与 Esc 同步状态。
ctx.toggleCinema();
assert.equal(fsEl, null, '退出网页全屏不应触发浏览器全屏');
assert.equal(player.classList.contains('cinema'), false);
assert.equal($('#btn-fullscreen').title, '网页全屏');
ctx.toggleCinema();
assert.equal(player.classList.contains('cinema'), true);
assert.equal(fsEl, null, '进入网页全屏也不应触发浏览器全屏');
await player.requestFullscreen();
assert.equal($('#btn-fullscreen').title, '退出全屏');
assert.equal(player.classList.contains('cinema'), true, '原生全屏时保持网页内铺满');
await document.exitFullscreen();
assert.equal(player.classList.contains('cinema'), false, '原生全屏退出要一起收掉铺满态');
ctx.play(item, eps[0], first[0], null);

// 6b. 已被别的集占用过的地址不能再拿来播当前集，宁可停播也不能串集。
const before = ctx.playCtx;
ctx.play(item, eps[2], epStreams(1)[0], null);
assert.equal(ctx.playCtx, before, '别集的地址不能当本集线路');
assert.match($('#player-hint').textContent, /串集/);

// 7. 关播放器清干净播放上下文与预取计划。
ctx.closePlayer();
assert.equal(ctx.playCtx, null);
assert.equal(ctx.state.nextPlan, null);
assert.equal($('#modal-player').classList.contains('hidden'), true);
// BUG-11：关闭播放器也要收起广告片段面板，不能留到下一次打开。
assert.ok(ctx.skipCalls >= 1, 'closePlayer 应调用 togglePlayerSkip');
assert.equal(ctx.lastSkipShow, false);

console.log('Pages 播放器通过：不同集解析不同地址、下集自动解析/起播、片尾预取与无缝衔接、出错换线路、播放器内选集、进度条小 icon 全屏按钮');
