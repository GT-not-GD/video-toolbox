#!/usr/bin/env node
// 共青春搜索栏居中测试：抽取源码的表单定位与居中助手，用假 DOM 复刻
// 「整宽顶栏 → 内层容器 → 搜索表单 + 看过/登录」结构，验证宽屏时搜索表单被
// 绝对定位到顶栏正中央且右侧入口不动；窄屏与找不到搜索表单时都不处理。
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

const NAMES = ['gqcInTopArea', 'gqcFindSearchForm', 'centerGqcSearch'];
const parts = NAMES.map(extractFunction).join('\n');
const api = new Function(parts + '; return {' + NAMES.map(function (n) { return n + ':' + n; }).join(',') + '};')();

console.log('共青春搜索栏居中测试');

// ── 极简假 DOM（与 gqc-top-nav.test.js 同法，额外带 style 与 offsetHeight）─
function matchPart(node, part) {
  const m = part.trim().match(/^([a-zA-Z][\w-]*)(?:\[([\w-]+)\])?$/);
  if (!m) return false;
  if (node.tagName !== m[1].toUpperCase()) return false;
  if (m[2]) return node.getAttribute(m[2]) !== null;
  return true;
}
function matchesSel(node, sel) {
  return String(sel).split(',').some(function (part) { return matchPart(node, part); });
}
function makeEl(tag, opts) {
  opts = opts || {};
  const e = {
    tagName: tag.toUpperCase(),
    children: [],
    parentElement: null,
    parentNode: null,
    isConnected: true,
    className: opts.className || '',
    style: {},
    _attrs: opts.attrs || {},
    _text: opts.text || '',
    _rect: opts.rect || { width: 40, height: 20, top: 10, bottom: 30, left: 0, right: 40 }
  };
  Object.defineProperty(e, 'offsetHeight', { get: function () { return e._rect.height; } });
  e.getAttribute = function (n) {
    return Object.prototype.hasOwnProperty.call(e._attrs, n) ? e._attrs[n] : null;
  };
  e.getBoundingClientRect = function () { return e._rect; };
  e.appendChild = function (c) { c.parentElement = e; c.parentNode = e; e.children.push(c); return c; };
  e.removeChild = function (c) {
    const i = e.children.indexOf(c);
    if (i >= 0) e.children.splice(i, 1);
    c.parentElement = null; c.parentNode = null; c.isConnected = false;
    return c;
  };
  Object.defineProperty(e, 'textContent', {
    get: function () { return e._text + e.children.map(function (c) { return c.textContent; }).join(''); }
  });
  e.querySelectorAll = function (sel) {
    const out = [];
    (function walk(n) {
      n.children.forEach(function (c) { if (matchesSel(c, sel)) out.push(c); walk(c); });
    })(e);
    return out;
  };
  e.querySelector = function (sel) { return e.querySelectorAll(sel)[0] || null; };
  e.closest = function (sel) {
    let n = e;
    while (n) { if (matchesSel(n, sel)) return n; n = n.parentElement; }
    return null;
  };
  return e;
}
function rect(width, height, top, left) {
  return { width: width, height: height, top: top, bottom: top + height, left: left || 0, right: (left || 0) + width };
}
function fakeWin(innerWidth) {
  return {
    innerWidth: innerWidth,
    getComputedStyle: function () { return { position: 'static' }; }
  };
}
function buildHeader(inputAttrs, formTop) {
  const body = makeEl('body', { rect: rect(1356, 900, 0) });
  const header = makeEl('header', { rect: rect(1356, 64, 0) });
  const wrap = makeEl('div', { rect: rect(1200, 64, 0, 78) });
  const form = makeEl('form', { rect: rect(360, 40, formTop === undefined ? 12 : formTop, 700) });
  form.appendChild(makeEl('select', { text: '视频' }));
  form.appendChild(makeEl('input', { attrs: inputAttrs }));
  form.appendChild(makeEl('button', { text: '搜索' }));
  const user = makeEl('div', { rect: rect(160, 30, 17, 1150), text: '看过登录' });
  wrap.appendChild(form);
  wrap.appendChild(user);
  header.appendChild(wrap);
  body.appendChild(header);
  return {
    body: body, header: header, wrap: wrap, form: form, user: user,
    doc: { querySelectorAll: function (sel) { return body.querySelectorAll(sel); } }
  };
}

{
  const f = buildHeader({ name: 'wd', placeholder: '尽量别写错字，不然搜不到啦' });
  check(api.gqcFindSearchForm(f.doc) === f.form, '按输入框特征认出顶部搜索表单');
  check(api.centerGqcSearch(f.doc, fakeWin(1356)) === true, '宽屏时执行居中');
  check(f.form.style.position === 'absolute' && f.form.style.left === '50%' &&
    f.form.style.top === '50%' && f.form.style.transform === 'translate(-50%, -50%)',
    '搜索表单被钉在顶栏正中央');
  check(f.header.style.position === 'relative' && f.header.style.minHeight === '64px',
    '整宽顶栏容器补定位上下文并保住高度');
  check(f.user.style.position === undefined, '右侧看过/登录区域不被改动');
}

{
  const f = buildHeader({ name: 'wd', placeholder: '尽量别写错字，不然搜不到啦' });
  check(api.centerGqcSearch(f.doc, fakeWin(500)) === false, '窄屏（<760px）不强制居中');
  check(f.form.style.position === undefined, '窄屏时搜索表单样式不变');
}

{
  const f = buildHeader({ name: 'q', type: 'text', placeholder: '搜片名' });
  check(api.gqcFindSearchForm(f.doc) === null, '特征不符的表单不认作站内搜索');
  check(api.centerGqcSearch(f.doc, fakeWin(1356)) === false, '找不到搜索表单时不处理');
}

{
  const f = buildHeader({ name: 'wd', placeholder: '尽量别写错字，不然搜不到啦' }, 400);
  check(api.centerGqcSearch(f.doc, fakeWin(1356)) === false, '不在顶部的同名表单不居中');
}

// ── 静态接线 ─────────────────────────────────────────────────────────────
check(src.split('tryCenterSearch();').length - 1 === 2, '居中在首次执行与观察器兜底中各接一次');
check(src.indexOf("form.style.left = '50%'") >= 0, '居中用左右各半加位移的绝对定位');
check(src.indexOf('搜索栏居中') >= 0, '模块标题写明搜索栏居中');

if (failures) {
  console.error('\n共青春搜索栏居中测试失败：' + failures + ' 项');
  process.exit(1);
}
console.log('\n共青春搜索栏居中测试通过：宽屏钉中央 / 窄屏不动 / 右侧入口保留 / 认错表单不处理');
