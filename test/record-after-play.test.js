#!/usr/bin/env node
// 观看记录「播过才记」测试：抽取模块P 的自动记录段（playedOnceId / markPlayed /
// validVideoPosition / saveCurrent），用桩替换 enabled/current/record/get/document，
// 验证打开播放页还没播（或加载慢没播起来）时不落任何记录，真正播过之后才保存；
// 跨域播放器拿不到秒数的「只记集数」兜底仍在，但不会覆盖已有秒数进度。
'use strict';

const fs = require('fs');
const path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', 'video-toolbox.user.js'), 'utf8');

let failures = 0;
function check(cond, label) {
  if (cond) {
    console.log('  ✓ ' + label);
  } else {
    failures += 1;
    console.error('  ✗ ' + label);
  }
}

const startMark = "var boundVideo = null, lastSavedAt = 0, lastSavedPos = 0, lastSavedId = '';";
const start = src.indexOf(startMark);
const end = src.indexOf('// 播放器默认 100% 音量', start);
check(start >= 0 && end > start, '自动记录段可抽取');
const SLICE = src.slice(start, end);
check(SLICE.indexOf('function markPlayed(') >= 0, 'markPlayed 在记录段内');
check(SLICE.indexOf('function saveCurrent(') >= 0, 'saveCurrent 在记录段内');
check(SLICE.indexOf('function effectiveEp(') >= 0 && SLICE.indexOf('function notePlayback(') >= 0,
  '连播进位辅助（effectiveEp/notePlayback）在记录段内');
check(SLICE.indexOf('function onPlayerBridgeMessage(') >= 0, '跨域播放器回传接收端在记录段内');

function makeCtx(opts) {
  opts = opts || {};
  const ctx = {
    calls: [],
    ep: opts.ep || 3,
    video: Object.assign({ duration: 2400, currentTime: 120 }, opts.video || {})
  };
  const enabled = function () { return opts.enabled !== false; };
  const current = function () {
    if (opts.notPlay) return { kind: 'detail', key: 'san-ti', siteId: '42', ep: ctx.ep, title: '三体' };
    return { kind: 'play', key: 'san-ti', siteId: '42', ep: ctx.ep, title: '三体' };
  };
  const record = function (input) { ctx.calls.push(Object.assign({}, input)); return true; };
  const get = function () { return opts.existing || null; };
  const documentStub = {
    querySelector: function (sel) { return sel === 'video' ? (opts.noVideo ? null : ctx.video) : null; },
    querySelectorAll: function (sel) {
      if (sel === 'iframe') return opts.frames || [];
      return [];
    }
  };
  const fn = new Function('enabled', 'current', 'record', 'get', 'document',
    SLICE + '\n; return { saveCurrent: saveCurrent, markPlayed: markPlayed, validVideoPosition: validVideoPosition, notePlaying: notePlaying, noteEnded: noteEnded, notePlayback: notePlayback, recordCurrent: recordCurrent, onPlayerBridgeMessage: onPlayerBridgeMessage, findVideo: findVideo };');
  ctx.api = fn(enabled, current, record, get, documentStub);
  return ctx;
}

console.log('观看记录「播过才记」测试');

// 1. 还没播：秒数有效也不要记（打开播放页就关页/切后台）
{
  const ctx = makeCtx();
  check(ctx.api.saveCurrent(false) === false, '未播 timeupdate 不记录');
  check(ctx.api.saveCurrent(true) === false, '未播 pause/pagehide 补存不记录');
  check(ctx.calls.length === 0, '未播没有任何落盘记录');
}

// 2. 还没播 + 加载慢（duration 还是 NaN）：不记 0 秒集数记录
{
  const ctx = makeCtx({ video: { duration: NaN, currentTime: 0 } });
  ctx.api.saveCurrent(true);
  check(ctx.calls.length === 0, '未播且没加载完不记 0 秒假记录');
}

// 3. 播过之后：正常保存秒数进度
{
  const ctx = makeCtx();
  ctx.api.markPlayed();
  check(ctx.api.saveCurrent(false) === true, '播过后 timeupdate 保存');
  check(ctx.calls.length === 1 && ctx.calls[0].ep === 3 && ctx.calls[0].pos === 120 && ctx.calls[0].dur === 2400,
    '保存的是当前秒数与总时长');
}

// 4. 播过后播放器不给秒数（跨域/直播流）：仍只记集数兜底
{
  const ctx = makeCtx({ video: { duration: Infinity, currentTime: 30 } });
  ctx.api.markPlayed();
  check(ctx.api.saveCurrent(true) === true, '播过后无秒数仍记集数');
  check(ctx.calls.length === 1 && ctx.calls[0].pos === 0 && ctx.calls[0].ep === 3, '集数兜底记录为 0 秒');
}

// 5. 已有秒数进度时，0 秒集数记录不覆盖它
{
  const ctx = makeCtx({ video: { duration: NaN, currentTime: 0 }, existing: { ep: 3, pos: 1200, dur: 2400 } });
  ctx.api.markPlayed();
  check(ctx.api.saveCurrent(true) === false, '已有秒数进度不被 0 秒覆盖');
  check(ctx.calls.length === 0, '没有产生覆盖记录');
}

// 6. 切到下一集后，没播过新集不记；播过才记新集
{
  const ctx = makeCtx();
  ctx.api.markPlayed();
  ctx.ep = 4;
  check(ctx.api.saveCurrent(true) === false && ctx.calls.length === 0, '换集后未播不记');
  ctx.api.markPlayed();
  check(ctx.api.saveCurrent(true) === true && ctx.calls.length === 1 && ctx.calls[0].ep === 4, '换集播过后记新集');
}

// 7. 详情页不参与自动记录
{
  const ctx = makeCtx({ notPlay: true });
  ctx.api.markPlayed();
  check(ctx.api.saveCurrent(true) === false && ctx.calls.length === 0, '详情页不记录');
}

// 8. 站内连播换源：播完切到下一集源后，记录集号跟着进位（地址栏仍是第 1 集）
{
  const ctx = makeCtx({ video: { currentSrc: 'http://x/ep1.mp4', duration: 2400, currentTime: 2300, paused: false, readyState: 4 } });
  ctx.api.notePlaying(ctx.video);
  ctx.api.saveCurrent(false);
  ctx.video.currentTime = 2399;
  ctx.api.noteEnded(ctx.video);
  ctx.api.saveCurrent(true);
  ctx.video.currentSrc = 'http://x/ep2.mp4';
  ctx.video.currentTime = 3;
  ctx.api.notePlaying(ctx.video);
  ctx.api.saveCurrent(true);
  const last = ctx.calls[ctx.calls.length - 1];
  check(ctx.calls.some(function (c) { return c.ep === 3; }) && last.ep === 4,
    '连播换源后记录进位到第 4 集（地址栏第 3 集，实际尾数：' + ctx.calls.map(function (c) { return c.ep; }).join(',') + '）');
}

// 9. 同源换流（MSE blob 地址不变、时长变化）：同样进位
{
  const ctx = makeCtx({ video: { currentSrc: 'blob:x', duration: 2400, currentTime: 2300, paused: false, readyState: 4 } });
  ctx.api.notePlaying(ctx.video);
  ctx.api.saveCurrent(false);
  ctx.video.currentTime = 2399;
  ctx.api.noteEnded(ctx.video);
  ctx.api.saveCurrent(true);
  ctx.video.duration = 2510;
  ctx.video.currentTime = 2;
  ctx.api.notePlaying(ctx.video);
  ctx.api.saveCurrent(true);
  const last = ctx.calls[ctx.calls.length - 1];
  check(last.ep === 4, '同源换流时长变化也进位（尾数：' + ctx.calls.map(function (c) { return c.ep; }).join(',') + '）');
}

// 10. 播完重播同一集：不进位
{
  const ctx = makeCtx({ video: { currentSrc: 'blob:x', duration: 2400, currentTime: 2300, paused: false, readyState: 4 } });
  ctx.api.notePlaying(ctx.video);
  ctx.api.saveCurrent(false);
  ctx.video.currentTime = 2399;
  ctx.api.noteEnded(ctx.video);
  ctx.api.saveCurrent(true);
  ctx.video.currentTime = 1;
  ctx.api.notePlaying(ctx.video);
  ctx.api.saveCurrent(true);
  const last = ctx.calls[ctx.calls.length - 1];
  check(last.ep === 3, '重播同一集不进位（尾数：' + ctx.calls.map(function (c) { return c.ep; }).join(',') + '）');
}

// 11. playing 事件赶在绑定前：视频已在播时保存放行；暂停未播时仍拦截
{
  const ctx = makeCtx({ video: { duration: 2400, currentTime: 120, paused: false, readyState: 4 } });
  check(ctx.api.saveCurrent(false) === true && ctx.calls.length === 1, '已在播时补上播放标记并记录');
  const ctx2 = makeCtx({ video: { duration: 2400, currentTime: 120, paused: true, readyState: 4 } });
  check(ctx2.api.saveCurrent(true) === false && ctx2.calls.length === 0, '暂停未播时仍不记录');
}

// 12. 手动记录当前进度用的是进位后的实际集号
{
  const ctx = makeCtx({ video: { currentSrc: 'http://x/a.mp4', duration: 2400, currentTime: 2300, paused: false, readyState: 4 } });
  ctx.api.notePlaying(ctx.video);
  ctx.video.currentTime = 2399;
  ctx.api.noteEnded(ctx.video);
  ctx.video.currentSrc = 'http://x/b.mp4';
  ctx.video.currentTime = 300;
  ctx.api.notePlaying(ctx.video);
  const r = ctx.api.recordCurrent();
  check(r.ok === true && r.ep === 4, '手动记录为连播后的实际集号（实际：' + r.ep + '）');
}

// 13. 总时长 Infinity 但有 seekable 末端（HLS）：按末端当总时长存秒数
{
  const ctx = makeCtx({ video: { duration: Infinity, currentTime: 120, seekable: { length: 1, end: function () { return 2510; } } } });
  ctx.api.markPlayed();
  check(ctx.api.saveCurrent(false) === true && ctx.calls[0].pos === 120 && ctx.calls[0].dur === 2510,
    'Infinity 时长用 seekable 末端存秒数');
}

// 14. 无 seekable 且时长 Infinity：仍只记集数（旧兜底不变）
{
  const ctx = makeCtx({ video: { duration: Infinity, currentTime: 120 } });
  ctx.api.markPlayed();
  check(ctx.api.saveCurrent(true) === true && ctx.calls[0].pos === 0, '无 seekable 时只记集数');
}

// 15. 跨域播放器回传（共青春 play.gqc.ink）：顶层无 <video> 时，回传的秒数照样落账；
//     非 gqc.ink 来源、或来源 frame 对不上的回传被忽略
{
  const SRCW = {};
  const ctx = makeCtx({ noVideo: true, frames: [{ contentWindow: SRCW }] });
  check(ctx.api.findVideo() === null, '回传前顶层找不到视频');
  ctx.api.onPlayerBridgeMessage({ origin: 'https://play.gqc.ink', source: SRCW,
    data: { vtb: 'gqc-player-progress', type: 'playing', pos: 24, dur: 336, src: 'blob:x' } });
  check(ctx.api.saveCurrent(false) === true && ctx.calls.length === 1 && ctx.calls[0].ep === 3 && ctx.calls[0].pos === 24 && ctx.calls[0].dur === 336,
    '播放器回传后按回传秒数记录（实际：' + JSON.stringify(ctx.calls) + '）');
  ctx.api.onPlayerBridgeMessage({ origin: 'https://evil.example', source: SRCW,
    data: { vtb: 'gqc-player-progress', type: 'pause', pos: 999, dur: 336 } });
  ctx.api.onPlayerBridgeMessage({ origin: 'https://play.gqc.ink', source: {},
    data: { vtb: 'gqc-player-progress', type: 'pause', pos: 999, dur: 336 } });
  check(ctx.calls.length === 1, '非 gqc.ink 来源与不匹配 frame 的回传被忽略');
  // 连播：播完 + 换源回传后进位到下一集
  ctx.api.onPlayerBridgeMessage({ origin: 'https://play.gqc.ink', source: SRCW,
    data: { vtb: 'gqc-player-progress', type: 'ended', pos: 336, dur: 336, src: 'blob:x' } });
  ctx.api.onPlayerBridgeMessage({ origin: 'https://play.gqc.ink', source: SRCW,
    data: { vtb: 'gqc-player-progress', type: 'playing', pos: 12, dur: 340, src: 'blob:y' } });
  ctx.api.saveCurrent(true);
  const last = ctx.calls[ctx.calls.length - 1];
  check(last.ep === 4 && last.pos === 12, '回传播完换源后记录进位到下一集（尾数集号：' + last.ep + '）');
}

// ── 静态接线 ─────────────────────────────────────────────────────────────
check(src.indexOf('function showBanner() { removeBanner(); }') >= 0, '续看横幅已删除（只清理旧横幅不再弹出）');
check(src.indexOf('bannerShownEp') < 0, '横幅集号刷新逻辑已移除');
check(src.indexOf('initPlayerBridge') >= 0 && src.indexOf("'gqc-player-progress'") >= 0, '播放器 iframe 进度回传桥已接线');
check(src.indexOf('播放页高亮「当前看到」的那一集') >= 0 && src.indexOf('targetEp = effectiveEp(cur);') >= 0, '播放页高亮当前看到的集（连播进位跟随）');
check(src.indexOf('.vtb-ep-cur{') >= 0, '当前集高亮样式（红底）已注入');
check(src.indexOf("if (typeof highlightEp === 'function') highlightEp();") >= 0, '保存成功后刷新选集高亮');
check(src.indexOf("addEventListener('playing', function () { notePlaying(v); })") >= 0, 'playing 事件接到连播感知再记已播');
check(src.indexOf("addEventListener('ended', function () { noteEnded(v); saveCurrent(true); })") >= 0, 'ended 先记播完再补存');
check(src.indexOf('if (id !== playedOnceId) {') >= 0, 'saveCurrent 有「播过才记」闸门');

if (failures) {
  console.error('\n观看记录「播过才记」测试失败：' + failures + ' 项');
  process.exit(1);
}
console.log('\n观看记录「播过才记」测试通过：未播不记 / 播过才存 / 无秒数记集数兜底 / 不覆盖已有秒数 / 跨域回传记账');
