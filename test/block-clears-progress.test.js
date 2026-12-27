#!/usr/bin/env node
// 屏蔽时删观看记录测试：从源码抽取 clearProgressForTitle 助手，用假进度模块验证
// 「有记录才删、没记录不写墓碑、无模块不报错」；并静态检查 change() 两条路径的接线与
// 「状态调试」入口已从 UI 删除。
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

// ── 按名字抽取函数源码（与 card-episode-badge.test.js 同法，大括号配对）──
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

const helperSrc = extractFunction('clearProgressForTitle');
function makeHelper(progress) {
  return new Function('VTB_PROGRESS', 'return ' + helperSrc + ';')(progress);
}

console.log('屏蔽加入时删除观看记录测试');

// ── 有记录 → 按归一化键删除 ────────────────────────────────────────────
{
  const cleared = [];
  const fn = makeHelper({
    makeKey: function (t) { return 'k:' + t; },
    get: function (k) { return { key: k }; },
    clear: function (k) { cleared.push(k); return true; }
  });
  check(fn('某部剧') === true && cleared.join(',') === 'k:某部剧', '有观看记录时删掉该片进度并返回真');
}

// ── 没记录 → 不写墓碑 ──────────────────────────────────────────────────
{
  const cleared = [];
  const fn = makeHelper({
    makeKey: function (t) { return 'k:' + t; },
    get: function () { return null; },
    clear: function (k) { cleared.push(k); return true; }
  });
  check(fn('没看过的剧') === false && cleared.length === 0, '没有观看记录时不调用清除、不写墓碑');
}

// ── 没有 get 时退回 list 查找 ──────────────────────────────────────────
{
  const cleared = [];
  const fn = makeHelper({
    makeKey: function (t) { return 'k:' + t; },
    list: function () { return [{ key: 'k:别的剧' }, { key: 'k:目标剧' }]; },
    clear: function (k) { cleared.push(k); return true; }
  });
  check(fn('目标剧') === true && cleared.join(',') === 'k:目标剧', '无 get 时用列表找到该片并删除');
  const cleared2 = [];
  const fn2 = makeHelper({
    makeKey: function (t) { return 'k:' + t; },
    list: function () { return []; },
    clear: function (k) { cleared2.push(k); return true; }
  });
  check(fn2('目标剧') === false && cleared2.length === 0, '无 get 且列表无此片时不清除');
}

// ── 进度模块未就绪 / 键为空 / 清除失败都不抛错 ────────────────────────
check(makeHelper(null)('某剧') === false, '进度模块未就绪时安静跳过');
{
  let calls = 0;
  const fn = makeHelper({
    makeKey: function () { return ''; },
    get: function () { calls++; return {}; },
    clear: function () { calls++; return true; }
  });
  check(fn('某剧') === false && calls === 0, '归一化键为空时不查不删');
}
{
  const fn = makeHelper({
    makeKey: function () { throw new Error('boom'); },
    get: function () { return {}; },
    clear: function () { return true; }
  });
  check(fn('某剧') === false, '删除过程抛错时吞掉异常（不影响屏蔽结果）');
}

// ── 静态接线：change() 两个成功路径都接了，解除不接 ────────────────────
const guarded = src.split('if (!remove) clearProgressForTitle(title);').length - 1;
check(guarded === 2, '本地直写与同步锁两条路径都接了删除（共 2 处、均带 !remove 守卫）');
check(src.indexOf('function clearProgressForTitle(title)') < src.indexOf('async function change('),
  '删除助手定义在 change() 前面');
check(src.indexOf('VTB_PROGRESS.clear(key)') >= 0, '通过进度模块 clear 写墓碑删除（可同步、防复活）');

// 导入黑名单（bulkAdd）不走删除助手，避免批量导入误删一堆进度
const bulkStart = src.indexOf('async function bulkAdd(');
const bulkEnd = src.indexOf('function cardId(card)', bulkStart);
check(bulkStart >= 0 && bulkEnd > bulkStart && src.slice(bulkStart, bulkEnd).indexOf('clearProgressForTitle') < 0,
  '批量导入黑名单不删观看记录');

// ── 状态调试入口已从 UI 删除 ───────────────────────────────────────────
check(!src.includes('状态调试'), '界面上不再有「状态调试」字样');
check(src.indexOf("appTile('diagnostics'") < 0, '启动台不再有状态调试图标');
check(src.indexOf('vtb-panel-diagnostics') < 0, '状态调试面板已删除');
check(src.indexOf('refreshStatus') < 0, '运行状态刷新逻辑已拆除');
check(src.indexOf('reset-all') < 0, '「恢复全部默认」入口随面板一并删除');

// ── 面板说明点了这个新行为 ─────────────────────────────────────────────
check(src.indexOf('加入屏蔽时也会同时删除这部片的观看记录（点「解除」恢复时不删）') >= 0,
  '黑名单面板说明写明加入屏蔽删进度、解除不删');

if (failures) {
  console.error('\n屏蔽删进度测试失败：' + failures + ' 项');
  process.exit(1);
}
console.log('\n屏蔽删进度测试通过：有记录才删 / 无记录不写墓碑 / 异常不影响屏蔽 / 状态调试入口已删');
