import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

// 自绘播放器控制条：把 app.js 里的真源码抽出来跑，验证播放/进度/音量/全屏都接在
// 同一条控制栏上，且「浏览器真全屏」只由用户点按钮申请。
const ROOT = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'pages');
const app = await fs.readFile(path.join(ROOT, 'app.js'), 'utf8');
const fmtStart = app.indexOf('function fmtTime(');
const fmtEnd = app.indexOf('// 并发上限固定的有界映射', fmtStart);
const cbStart = app.indexOf('function bindPlayerControls()');
const cbEnd = app.indexOf('\nbindPlayerControls();', cbStart);
assert.ok(fmtStart > 0 && fmtEnd > fmtStart && cbStart > fmtEnd && cbEnd > cbStart, '未找到控制条代码段');
const code = app.slice(fmtStart, fmtEnd) + app.slice(cbStart, cbEnd);

class El {
  constructor(id = '') {
    this.id = id;
    this.listeners = new Map();
    this.attrs = {};
    this.value = '0';
    this.textContent = '';
    this.title = '';
    this.paused = true;
    this.currentTime = 0;
    this.duration = NaN;
    this.volume = 1;
    this.muted = false;
    this.classes = new Set();
    this.classList = {
      add: (c) => this.classes.add(c),
      remove: (c) => this.classes.delete(c),
      contains: (c) => this.classes.has(c),
      toggle: (c, on) => { if (on) this.classes.add(c); else this.classes.delete(c); },
    };
    this.playCalls = 0;
    this.pauseCalls = 0;
    this.fsCalls = 0;
  }
  addEventListener(ev, fn) {
    if (!this.listeners.has(ev)) this.listeners.set(ev, []);
    this.listeners.get(ev).push(fn);
  }
  setAttribute(k, v) { this.attrs[k] = v; }
  fire(ev, arg = {}) {
    for (const fn of this.listeners.get(ev) || []) fn({ preventDefault() {}, ...arg });
  }
  play() { this.playCalls++; this.paused = false; return Promise.resolve(); }
  pause() { this.pauseCalls++; this.paused = true; }
  requestFullscreen() { this.fsCalls++; return Promise.resolve(); }
}

const ids = ['video', 'btn-play', 'seek', 'volume', 'btn-mute', 'time-now', 'time-dur',
  'btn-native-fs', 'modal-player', 'player-controls'];
const els = new Map(ids.map((id) => [id, new El(id)]));
const video = els.get('video'), playBtn = els.get('btn-play'), seek = els.get('seek');
const vol = els.get('volume'), mute = els.get('btn-mute'), fsBtn = els.get('btn-native-fs');
const modal = els.get('modal-player');
let leaveCalls = 0;
const document = {
  fullscreenElement: null,
  listeners: new Map(),
  addEventListener(ev, fn) {
    if (!this.listeners.has(ev)) this.listeners.set(ev, []);
    this.listeners.get(ev).push(fn);
  },
  fire(ev, arg = {}) { for (const fn of this.listeners.get(ev) || []) fn({ preventDefault() {}, ...arg }); },
};
const timers = [];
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
  $: (sel) => els.get(String(sel).replace('#', '')),
  document,
  leaveFullscreen: () => { leaveCalls++; },
  setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
  clearTimeout: () => {},
  console,
};
vm.createContext(ctx);
vm.runInContext(code, ctx, { filename: 'pages-controls.js' });
ctx.bindPlayerControls();

// 1. 初始态与播放/暂停状态同步。
assert.equal(playBtn.title, '播放');
assert.equal(els.get('time-now').textContent, '00:00');
assert.equal(vol.value, '1');
video.paused = false;
video.fire('play');
assert.equal(playBtn.title, '暂停');
assert.equal(playBtn.classList.contains('on'), true);
assert.equal(playBtn.attrs['aria-label'], '暂停');

// 2. 进度条与时间显示、拖动 seek 不把视频时间改错。
video.duration = 600;
video.currentTime = 150;
video.fire('timeupdate');
assert.equal(els.get('time-now').textContent, '02:30');
assert.equal(els.get('time-dur').textContent, '10:00');
assert.equal(seek.value, '250');
seek.value = '500';
seek.fire('pointerdown');
seek.fire('input');
assert.equal(video.currentTime, 300, '拖到一半应落在 5 分钟');

// 3. 静音与音量连动。
video.muted = true;
video.fire('volumechange');
assert.equal(mute.title, '取消静音');
assert.equal(vol.value, '0');
vol.value = '0.5';
vol.fire('input');
assert.equal(video.volume, 0.5);
assert.equal(video.muted, false);
mute.fire('click');
assert.equal(video.muted, true);

// 4. 浏览器真全屏只由控制条按钮申请，退出走 leaveFullscreen。
fsBtn.fire('click');
assert.equal(modal.fsCalls, 1);
assert.equal(leaveCalls, 0);
document.fullscreenElement = modal;
fsBtn.fire('click');
assert.equal(leaveCalls, 1);
assert.equal(modal.fsCalls, 1, '已在全屏时不重复申请');

// 5. 点画面 / 点播放键 / 空格与方向键都走同一套控制。
video.paused = true;
video.fire('click');
assert.equal(video.playCalls, 1);
playBtn.fire('click');
assert.equal(video.pauseCalls, 1);
video.paused = true;
document.fire('keydown', { key: ' ' });
assert.equal(video.playCalls, 2);
video.currentTime = 100;
document.fire('keydown', { key: 'ArrowRight' });
assert.equal(video.currentTime, 110);
document.fire('keydown', { key: 'ArrowLeft' });
assert.equal(video.currentTime, 100);
document.fire('keydown', { key: 'm' });
assert.equal(video.muted, false);
video.paused = true;
document.fire('keydown', { key: ' ', target: { tagName: 'BUTTON' } });
assert.equal(video.playCalls, 2, '焦点在按钮上时快捷键不重复触发');
modal.classList.add('hidden');
const before = video.currentTime;
document.fire('keydown', { key: 'ArrowRight' });
assert.equal(video.currentTime, before, '播放器关着时快捷键不生效');

// 6. 影院态控制条静止后淡出，鼠标移动/悬停控制条立即回来。
const bar = els.get('player-controls');
video.paused = false;
modal.classList.add('cinema');
modal.fire('pointermove');
assert.equal(modal.classList.contains('controls-hidden'), false, '刚移动要显示控制条');
const hide = timers.at(-1);
assert.equal(hide.ms, 2600);
hide.fn();
assert.equal(modal.classList.contains('controls-hidden'), true);
bar.fire('pointerenter');
assert.equal(modal.classList.contains('controls-hidden'), false, '悬停控制条时不再隐藏');
modal.fire('mouseleave');
assert.equal(modal.classList.contains('controls-hidden'), true);

console.log('Pages 控制条通过：播放/进度/音量/全屏同一行、真全屏仅用户点按钮申请、控制条自动隐藏');
