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
    querySelector: function (sel) { return sel === 'video' ? ctx.video : null; },
    querySelectorAll: function () { return []; }
  };
  const fn = new Function('enabled', 'current', 'record', 'get', 'document',
    SLICE + '\n; return { saveCurrent: saveCurrent, markPlayed: markPlayed, validVideoPosition: validVideoPosition };');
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

// ── 静态接线 ─────────────────────────────────────────────────────────────
check(src.indexOf("addEventListener('playing', markPlayed)") >= 0, 'playing 事件接到 markPlayed');
check(src.indexOf('if (id !== playedOnceId) return false;') >= 0, 'saveCurrent 有「播过才记」闸门');

if (failures) {
  console.error('\n观看记录「播过才记」测试失败：' + failures + ' 项');
  process.exit(1);
}
console.log('\n观看记录「播过才记」测试通过：未播不记 / 播过才存 / 无秒数记集数兜底 / 不覆盖已有秒数');
