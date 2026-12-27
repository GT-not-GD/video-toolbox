#!/usr/bin/env node
// 模块 O（电影人生页面整理）测试：从源码抽取 vtbDyrsBadFloat 做行为断言，
// 并静态检查抽屉/二维码样式、页脚时序与版本号。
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

// ── 按名字抽取函数源码（大括号配对，支持函数体内嵌套）─────────────────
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

// ── 造一个假的悬浮元素 ────────────────────────────────────────────────
function fakeEl(opts) {
  return {
    nodeType: 1,
    id: opts.id || '',
    _cs: opts.cs || { position: 'fixed', display: 'block', visibility: 'visible' },
    _inExcluded: !!opts.inExcluded,
    closest: function () { return this._inExcluded ? {} : null; },
    getBoundingClientRect: function () {
      return opts.rect || { width: 48, height: 48, right: 1140, left: 1092, top: 200, bottom: 248 };
    }
  };
}

const gcs = function (el) { return el._cs; };
const VW = 1200;
const VH = 800;
const bad = eval('(' + extractFunction('vtbDyrsBadFloat') + ')');

console.log('模块O 单元测试：悬浮控件识别');
check(bad(fakeEl({}), VW, VH, gcs) === true, '普通右缘悬浮圆钮 → 移除');
check(bad(fakeEl({ id: 'qrCodeWidget' }), VW, VH, gcs) === false, '二维码 #qrCodeWidget 排除');
check(bad(fakeEl({ id: 'backToTop' }), VW, VH, gcs) === true, '回顶钮 #backToTop 纳入移除（结构匹配）');
check(bad(fakeEl({ id: 'vtb-fab' }), VW, VH, gcs) === false, '工具箱悬浮球 #vtb-fab 排除');
check(bad(fakeEl({ inExcluded: true }), VW, VH, gcs) === false, '页头/弹层内元素（如通知铃铛）排除');
check(bad(fakeEl({ cs: { position: 'static', display: 'block', visibility: 'visible' } }), VW, VH, gcs) === false,
  '普通内容元素（static）不误删');
check(bad(fakeEl({ rect: { width: 200, height: 48, right: 1180, left: 980, top: 200, bottom: 248 } }), VW, VH, gcs) === false,
  '超宽元素不误删');
check(bad(fakeEl({ rect: { width: 48, height: 48, right: 900, left: 852, top: 200, bottom: 248 } }), VW, VH, gcs) === false,
  '不贴右缘（right ≤ vw-160）不误删');
check(bad(fakeEl({ rect: { width: 48, height: 48, right: 1140, left: 1092, top: -60, bottom: -12 } }), VW, VH, gcs) === false,
  '视口外（上方）不误删');
check(bad(fakeEl({ cs: { position: 'fixed', display: 'none', visibility: 'visible' } }), VW, VH, gcs) === false,
  'display:none 不误删');

console.log('模块O 静态检查：样式 / 时序 / 门控');
check(src.indexOf("if (VTB_SITE !== 'dyrs') return;") >= 0, '模块仅在电影人生站点启用');
check(src.indexOf('html body{padding-left:0!important;}') >= 0, '压过站内 body 16rem 占位的样式存在');
check(src.indexOf('.vtb-dyrs-zone:hover~aside{transform:translateX(0);}') >= 0, '热区接力 hover 的抽屉展开样式存在');
check(src.indexOf('#qrCodeWidget{display:none!important;}') >= 0, '二维码立即隐藏样式存在');
check(src.indexOf('#backToTop{display:none!important;}') >= 0, '回顶钮立即隐藏样式存在');
check(src.indexOf("getElementById('backToTop')") >= 0, '回顶钮有延迟摘除（与二维码同一时序）');
check(src.indexOf('function onReady() { setTimeout(initUi, 0); }') >= 0,
  '二维码摘除排在页脚 footerfunc 之后（DOMContentLoaded 后再 setTimeout）');
check(src.indexOf('window.__vtbDyrsFloatMO = new MutationObserver') >= 0, '公告喇叭有 MutationObserver 兜底晚到注入');
check(/\/\/ @version\s+3\.35\.13/.test(src), '版本号为 3.35.13');

check(src.indexOf('GM_info.script.version') >= 0, '版本徽标从 GM_info（即 @version）读取，自动联动');
check(!src.includes("var VTB_VERSION = '"), 'VTB_VERSION 不再是硬编码字面量');
const fbMatch = src.match(/VTB_VERSION = \(typeof GM_info[\s\S]{0,200}?:\s*'(\d+\.\d+\.\d+)'/);
const verMatch = src.match(/\/\/ @version\s+(\d+\.\d+\.\d+)/);
check(!!fbMatch && !!verMatch && fbMatch[1] === verMatch[1], 'GM_info 兜底字面量与 @version 一致（防漂移）');

if (failures) {
  console.error('\ndyrs 页面整理测试失败：' + failures + ' 项');
  process.exit(1);
}
console.log('\ndyrs 页面整理测试通过：悬浮控件识别 / 抽屉与二维码样式 / 页脚时序 / 版本联动 3.35.13');
