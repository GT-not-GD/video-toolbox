#!/usr/bin/env node
// 播放器默认 100% 音量测试：抽取模块 P 的 applyDefaultVolume/bindVolume，用假 video
// 验证「绑定即 100%、首次播放前播放器回设的低音量被纠正、首次 playing 取消静音、
// 之后用户自己调的音量不再被干预」，并静态检查它在进度开关判断之前绑定。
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

// ── 按名字抽取函数源码（大括号配对，容忍行/块注释与字符串）──────────────
function extractFunction(name) {
  const marker = 'function ' + name + '(';
  const at = src.indexOf(marker);
  if (at < 0) throw new Error('未找到函数 ' + name);
  let i = src.indexOf('{', at + marker.length - 1);
  let depth = 0;
  let inStr = null;
  let inLineComment = false;
  let inBlockComment = false;
  for (let j = i; j < src.length; j++) {
    const c = src[j];
    const next = src[j + 1];
    if (inLineComment) { if (c === '\n') inLineComment = false; continue; }
    if (inBlockComment) { if (c === '*' && next === '/') { inBlockComment = false; j++; } continue; }
    if (inStr) {
      if (c === '\\') { j++; continue; }
      if (c === inStr) inStr = null;
      continue;
    }
    if (c === '/' && next === '/') { inLineComment = true; j++; continue; }
    if (c === '/' && next === '*') { inBlockComment = true; j++; continue; }
    if (c === '"' || c === "'" || c === '`') { inStr = c; continue; }
    if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) return src.slice(at, j + 1);
    }
  }
  throw new Error('函数 ' + name + ' 大括号不配对');
}

// 模块内的两个状态变量在工厂作用域里补声明（与源码同一对变量）
const parts = [
  'var volumeBoundVideo = null, volumeInitDone = false;',
  extractFunction('applyDefaultVolume'),
  extractFunction('bindVolume')
].join('\n');
const api = new Function(parts + '; return { applyDefaultVolume: applyDefaultVolume, bindVolume: bindVolume };')();

console.log('播放器默认 100% 音量测试');

function fakeVideo(volume, muted) {
  const listeners = {};
  return {
    volume: volume,
    muted: muted,
    addEventListener: function (type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    fire: function (type) { (listeners[type] || []).forEach(function (fn) { fn(); }); },
    listenerCount: function (type) { return (listeners[type] || []).length; }
  };
}

{
  const v = fakeVideo(0.4, true);
  api.bindVolume(v);
  check(v.volume === 1, '绑定主视频时立刻设为 100% 音量');
  check(v.muted === true, '绑定时不贸然取消静音（避免影响自动播放策略）');

  v.volume = 0.3; v.fire('volumechange');
  check(v.volume === 1, '首次播放前播放器回设的低音量被纠正回来（volumechange）');
  v.volume = 0.6; v.fire('loadedmetadata');
  check(v.volume === 1, 'loadedmetadata 回设的音量被纠正');
  v.volume = 0.7; v.fire('canplay');
  check(v.volume === 1, 'canplay 回设的音量被纠正');

  v.fire('playing');
  check(v.volume === 1 && v.muted === false, '首次 playing 时 100% 音量并取消静音');

  v.volume = 0.5; v.fire('volumechange');
  check(v.volume === 0.5, '首次播放后用户自己调的音量不再被改回');
  v.muted = true; v.fire('playing');
  check(v.muted === true && v.volume === 0.5, '之后再次 playing 也不干预用户静音/音量');

  api.bindVolume(v);
  check(v.listenerCount('playing') === 1 && v.listenerCount('volumechange') === 1,
    '同一视频重复绑定不重复加监听');

  const v2 = fakeVideo(0.2, true);
  api.bindVolume(v2);
  check(v2.volume === 1 && v2.muted === true, '换了新视频元素重新按默认音量绑定');
  v2.fire('playing');
  check(v2.muted === false, '新视频首次 playing 同样取消静音');
}

// ── 静态接线：模块 P 的 bindVideo 里先绑音量、再判进度开关 ─────────────
const pStart = src.indexOf('function recordCurrent()');
const bindAt = src.indexOf('function bindVideo()', pStart);
const recAt = src.indexOf("v.addEventListener('timeupdate'", bindAt);
check(pStart >= 0 && bindAt > pStart && recAt > bindAt, '找到模块 P 的 bindVideo 与记录绑定点');
const segment = src.slice(bindAt, recAt);
check(segment.indexOf('bindVolume(v);') >= 0, 'bindVideo 里接了默认音量绑定');
check(segment.indexOf('bindVolume(v);') < segment.indexOf('if (!enabled() || v === boundVideo) return;'),
  '音量绑定在进度开关判断之前（进度关着音量仍默认 100%）');
check(src.indexOf("applyDefaultVolume(v, true)") >= 0, '首次 playing 时取消静音的接线存在');

if (failures) {
  console.error('\n播放器默认音量测试失败：' + failures + ' 项');
  process.exit(1);
}
console.log('\n播放器默认音量测试通过：绑定即 100% / 首次播放前纠正回设 / 之后不干预用户音量');
