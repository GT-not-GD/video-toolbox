import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

// 片中广告片段快进、广告新语义、面板跟随控制条隐藏、播放器状态条与下载影片。
const ROOT = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'pages');
const app = await fs.readFile(path.join(ROOT, 'app.js'), 'utf8');
const html = await fs.readFile(path.join(ROOT, 'index.html'), 'utf8');
const css = await fs.readFile(path.join(ROOT, 'style.css'), 'utf8');
const slice = (a, b) => {
  const i = app.indexOf(a), j = app.indexOf(b, i);
  assert.ok(i > 0 && j > i, `找不到源码段 ${a}`);
  return app.slice(i, j);
};

// 1. 新 UI 与隐藏逻辑都在页面上。
for (const id of ['btn-player-download', 'btn-skip-segment', 'player-skip-panel', 'psp-time',
  'btn-skip-start', 'btn-skip-end', 'btn-skip-clear', 'player-skip-list']) {
  assert.match(html, new RegExp(`id="${id}"`), `缺少 ${id}`);
}
assert.match(html, /赌博横幅/, '换源标记的新语义要写清楚：无法快进屏蔽的画面广告');
assert.match(css, /\.activity\.in-player \{[^}]*opacity: 0/, '播放器内状态条默认隐藏');
assert.match(css, /\.activity\.in-player\.show \{[^}]*opacity: 1/);
assert.match(css, /controls-hidden \.player-lines-panel/);
assert.match(css, /controls-hidden \.player-episodes/);
assert.match(css, /controls-hidden \.player-skip-panel/);
assert.match(css, /\.player-skip-panel \{/);
assert.match(app, /e\.clientY <= 72/, '鼠标接近顶部才显示播放器状态条');
assert.match(app, /statusStrip\.classList\.add\('show'\)/);
assert.match(app, /holdPlayerPanels\(15000\)/, '标记画面广告时不要让面板淡出');
assert.match(app, /if \(panelWasOpen\) \{ togglePlayerLines\(true\)/);
assert.match(app, /phase = 'download'/, '打包下载也要进状态条进度');
assert.match(app, /if \(show\) \{ togglePlayerLines\(false\); togglePlayerSkip\(false\);/);
assert.match(app, /enforceSkipRanges\(\);/, 'timeupdate 要检查广告片段');
assert.match(app, /state\.skipStart = null; \/\/ 换集\/换线/, '换集后旧的广告起点要作废');
assert.match(app, /无法快进屏蔽的画面广告/, '广告标记语义：快进不了的画面广告');
assert.match(app, /画面广告 · 仍可选用（快进不了）/);

class El {
  constructor(sel = '') {
    this.sel = sel; this.textContent = ''; this.title = ''; this.href = ''; this.download = '';
    this.children = []; this.style = {}; this.disabled = false; this.value = '0';
    this.classes = new Set(); this.listeners = {};
    this.currentTime = 0; this.duration = 600; this.readyState = 2;
    this.classList = {
      add: (...c) => c.forEach((x) => this.classes.add(x)),
      remove: (...c) => c.forEach((x) => this.classes.delete(x)),
      contains: (c) => this.classes.has(c),
      toggle: (c, on) => { if (on) this.classes.add(c); else this.classes.delete(c); },
    };
  }
  addEventListener(t, fn) { (this.listeners[t] ||= []).push(fn); }
  fire(t, arg = {}) { for (const fn of this.listeners[t] || []) fn({ preventDefault() {}, ...arg }); }
  append(...nodes) { this.children.push(...nodes); }
  appendChild(n) { this.children.push(n); return n; }
  replaceChildren(...nodes) { this.children = nodes.slice(); }
  click() { this.clicked = true; }
  remove() { this.removed = true; }
  querySelector() { return null; }
}
const els = new Map();
const $ = (s) => { if (!els.has(s)) els.set(s, new El(s)); return els.get(s); };
const video = $('#video');
const anchors = [], logs = [], toasts = [], hints = [], activity = [];
const store = new Map();
const localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) };
class FakeBlob { constructor(parts, opts) { this.parts = parts; this.type = opts?.type; } }
let objectUrls = 0;
class URL extends globalThis.URL {}
URL.createObjectURL = () => `blob:${++objectUrls}`;
URL.revokeObjectURL = () => {};
let cacheMap = new Map();
const cache = { match: async (u) => cacheMap.get(u) || null };
let manifestText = '#EXTM3U\nhttps://cdn.example.net/seg.ts\n';
const res = (body, text = '') => ({ ok: true, text: async () => text,
  arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) });
const ts = (n) => { const b = new Uint8Array(376); b[0] = 0x47; b[188] = 0x47; b[200] = n; return b; };
const fmp4Init = new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
const fetchCalls = [];
const ctx = {
  console, Date, Math, Number, String, Object, Array, Map, Set, JSON, Promise, Error,
  Uint8Array, TextDecoder, AbortSignal, Blob: FakeBlob, URL, localStorage,
  setTimeout: (fn) => { fn(); return 1; }, clearTimeout: () => {},
  document: { createElement: () => { const a = new El('a'); anchors.push(a); return a; }, body: new El('body') },
  $, state: { detail: null, episode: null, skipStart: null, download: null, cache: null, panelHoldUntil: 0 },
  playCtx: null,
  fmtTime: (sec) => { const n = Math.max(0, Math.floor(Number(sec) || 0)); return `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`; },
  logEvent: (kind, detail) => logs.push(`${kind} · ${detail}`),
  toast: (m) => toasts.push(m), playerHint: (m) => hints.push(m),
  renderActivity: () => activity.push(1),
  togglePlayerLines: () => { ctx.closedLines = (ctx.closedLines || 0) + 1; },
  togglePlayerEpisodes: () => { ctx.closedEpisodes = (ctx.closedEpisodes || 0) + 1; },
  holdPlayerPanels: () => { ctx.held = (ctx.held || 0) + 1; },
  wakeControls: () => { ctx.woke = (ctx.woke || 0) + 1; },
  cacheEpisodeKey: (it, e) => `${it?.id || it?.siteId || ''}:${e?.source || e?.sid || '默认'}:${e?.ep || ''}`,
  openCache: async () => cache,
  segmentUrls: async () => ['u1', 'u2', 'u3'],
  assetUrl: (u) => `asset:${u}`,
  mediaSource: async (s) => `asset:${s.url}`,
  fetch: async (u) => {
    fetchCalls.push(u);
    if (u.startsWith('asset:')) return res(new Uint8Array(), manifestText);
    if (u.includes('init.mp4')) return res(fmp4Init);
    return res(ts(fetchCalls.length));
  },
};
vm.createContext(ctx);
const code = slice('/* ── 片中插播广告', "/* 下载影片：") + slice('/* 下载影片：', "$('#btn-fullscreen')");
vm.runInContext(code, ctx, { filename: 'pages-skip-download.js' });

const ep = { ep: 12, source: '6', label: '第12集', href: 'https://gqc2.top/bofang/7-6-12.html' };
const item = { id: 'lib-7', siteId: '7', title: '云深不知梦', episodes: [ep],
  streams: { [ep.href]: { streams: [], next: '' } } };
ctx.state.detail = item; ctx.state.episode = ep;
ctx.playCtx = { item, ep, number: 12, gen: 3, stream: { url: 'https://cdn.example.net/ep12.m3u8', referer: ep.href } };
const ranges = () => JSON.parse(vm.runInContext('JSON.stringify(skipRanges)', ctx));

// 2. 标记起止 → 合并重叠 → 写盘 → 列表可删除。
vm.runInContext('addSkipRange(10, 40)', ctx);
assert.deepEqual(ranges()['lib-7:12:6'], [[10, 40]]);
vm.runInContext('addSkipRange(35, 50)', ctx);
assert.deepEqual(ranges()['lib-7:12:6'], [[10, 50]], '重叠片段合并成一段');
assert.ok(store.get('vtb_skip_ranges_v1'), '片段要写进 localStorage');
vm.runInContext('renderSkipList()', ctx);
const list = $('#player-skip-list');
assert.equal(list.children.length, 1);
assert.match(list.children[0].children[0].textContent, /00:10 – 00:50（40 秒，自动快进）/);
assert.equal($('#btn-skip-start').textContent, '标记广告起点');
vm.runInContext('state.skipStart = 12; renderSkipList()', ctx);
assert.equal($('#btn-skip-start').textContent, '起点 00:12');
assert.equal($('#btn-skip-start').classList.contains('on'), true);
list.children[0].children[1].fire('click');
assert.deepEqual(ranges()['lib-7:12:6'], [], '逐段删除');

// 3. 播到片段里自动快进到终点，且同一次 fatal 不反复跳。
vm.runInContext('addSkipRange(10, 40)', ctx);
video.currentTime = 12;
vm.runInContext('enforceSkipRanges()', ctx);
assert.ok(video.currentTime > 40 && video.currentTime < 41, `应跳到终点，得到 ${video.currentTime}`);
assert.ok(logs.some((l) => /已快进屏蔽广告片段 00:10–00:40/.test(l)));
assert.ok(hints.some((h) => /已跳过广告片段/.test(h)));
video.currentTime = 12;
vm.runInContext('enforceSkipRanges()', ctx);
assert.equal(video.currentTime, 12, '3 秒内同一个片段不重复快进');
video.currentTime = 45;
vm.runInContext('enforceSkipRanges()', ctx);
assert.equal(video.currentTime, 45, '片段外不跳');

// 4. 面板互斥、标记起点/终点/清除按钮都接上了。
vm.runInContext('togglePlayerSkip(true)', ctx);
assert.equal($('#player-skip-panel').classList.contains('hidden'), false);
assert.ok(ctx.closedLines && ctx.closedEpisodes && ctx.held && ctx.woke);
$('#btn-skip-start').fire('click');
assert.equal(ctx.state.skipStart, 45);
video.currentTime = 70;
$('#btn-skip-end').fire('click');
assert.equal(ctx.state.skipStart, null);
assert.deepEqual(ranges()['lib-7:12:6'], [[10, 40], [45, 70]]);
$('#btn-skip-clear').fire('click');
assert.deepEqual(ranges()['lib-7:12:6'], []);
$('#psp-close').fire('click');
assert.equal($('#player-skip-panel').classList.contains('hidden'), true);

// 5. 下载影片：本地缓存优先，缺的片现取，按清单顺序打包成可剪辑文件。
vm.runInContext('addSkipRange(10, 40)', ctx);
ctx.state.cache = { urls: ['u1', 'u2', 'u3'], done: 2, total: 3 };
cacheMap = new Map([['u1', res(ts(1))], ['u2', res(ts(2))]]);
await vm.runInContext('downloadCachedVideo()', ctx);
assert.ok(fetchCalls.includes('u3'), '只补取缓存里缺的那一块');
assert.ok(fetchCalls[0].startsWith('asset:'), '下载前读一次清单以便补 fMP4 初始化片');
const a = anchors.at(-1);
assert.equal(a.download, '云深不知梦-第12集-6线.ts');
assert.match(a.href, /^blob:/);
assert.equal(URL.createObjectURL !== undefined, true);
assert.ok(logs.some((l) => /已打包 3\/3 片 · .* · 云深不知梦-第12集-6线\.ts/.test(l)));
assert.ok(toasts.at(-1).includes('已下载 3/3 片'));
assert.equal(ctx.state.download, null, '打包结束要清掉进度状态');
assert.ok(activity.length >= 4, '打包进度要不断刷状态条');

// 本集缓冲完、state.cache 已切到下一集时，仍要打包本集自己的分片清单。
ctx.state.cacheTracks = new Map([['lib-7:6:12', { urls: ['u1', 'u2', 'u3'], src: 'asset:https://cdn.example.net/ep12.m3u8' }]]);
ctx.state.cache = { key: 'lib-7:6:13', urls: ['next1', 'next2'], done: 0, total: 2 };
fetchCalls.length = 0;
await vm.runInContext('downloadCachedVideo()', ctx);
assert.ok(!fetchCalls.includes('next1'), '下载不能把下一集的分片打包进来');
assert.ok(logs.at(-1).includes('3/3 片') || logs.at(-1).includes('4/4 片'));
ctx.state.cacheTracks = new Map();

// fMP4 的 #EXT-X-MAP 初始化片要补进打包文件，并输出 .mp4。
manifestText = '#EXTM3U\n#EXT-X-MAP:URI="https://cdn.example.net/init.mp4"\nhttps://cdn.example.net/seg.m4s\n';
cacheMap = new Map([['https://cdn.example.net/init.mp4', res(fmp4Init)],
  ['u1', res(fmp4Init)], ['u2', res(fmp4Init)], ['u3', res(fmp4Init)]]);
await vm.runInContext('downloadCachedVideo()', ctx);
assert.equal(anchors.at(-1).download, '云深不知梦-第12集-6线.mp4');
assert.ok(logs.at(-1).includes('已打包 4/4 片'), '初始化片要算进打包总数');

console.log('Pages 广告片段/下载通过：片段快进与合并、面板互斥、播放器状态条隐藏、缓存打包下载影片');
