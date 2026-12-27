#!/usr/bin/env node
// 共青春筛选栏清理测试：抽取源码助手，用假 DOM 复刻列表页筛选面板，验证
// 「地区」整排被删除、「年代」只留纵向第一排的年份（按链接实际位置判定），
// 且类型行与搜索表单不受影响；年代拆多行容器时下面的行一并摘除，空行不留空壳。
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

const NAMES = ['gqcNavText', 'gqcContainsForm', 'gqcRemoveNode', 'gqcNormText', 'gqcFindFilterRow', 'cleanGqcFilterRows'];
const parts = NAMES.map(extractFunction).join('\n');
const api = new Function(parts + '; return {' + NAMES.map(function (n) { return n + ':' + n; }).join(',') + '};')();
const norm = function (el) { return api.gqcNormText(el); };

console.log('共青春筛选行清理测试');

// ── 极简假 DOM（与 gqc-top-nav.test.js 同法）──────────────────────────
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
    _attrs: opts.attrs || {},
    _text: opts.text || '',
    _rect: opts.rect || { width: 40, height: 20, top: 10, bottom: 30, left: 0, right: 40 }
  };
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
function topRect(top) {
  return { width: 50, height: 22, top: top, bottom: top + 22, left: 0, right: 50 };
}
function link(label, top) {
  return makeEl('a', { attrs: { href: '/vodshow/x.html' }, text: label, rect: topRect(top) });
}
function liOf(child) {
  const l = makeEl('li', {});
  if (child) l.appendChild(child);
  return l;
}
function rowWithLabel(label, labelsWithTops, wrapLi) {
  const row = makeEl('div', { className: 'filter-row' });
  if (label) row.appendChild(makeEl('span', { text: label }));
  labelsWithTops.forEach(function (pair) {
    const a = link(pair[0], pair[1]);
    row.appendChild(wrapLi ? liOf(a) : a);
  });
  return row;
}
function docOf(body) {
  return { querySelectorAll: function (sel) { return body.querySelectorAll(sel); } };
}

// ── 结构 1：类型 / 地区 / 年代 三行在同一个面板里（年代单容器折行）──────
function buildFixture1() {
  const body = makeEl('body', {});
  const header = makeEl('header', {});
  const form = makeEl('form', {});
  form.appendChild(makeEl('input', { attrs: { name: 'wd', placeholder: '尽量别写错字，不然搜不到啦' } }));
  header.appendChild(form);
  body.appendChild(header);

  const panel = makeEl('div', { className: 'filter-panel' });
  body.appendChild(panel);
  const typeRow = rowWithLabel('类型', [['全部', 12], ['动作片', 12], ['喜剧片', 12]], true);
  const regionRow = rowWithLabel('地区', [['全部', 40], ['内地', 40], ['中国香港', 40], ['中国台湾', 40],
    ['美国', 40], ['韩国', 40], ['日本', 40], ['俄罗斯', 40], ['泰国', 40], ['印度', 40], ['英国', 40],
    ['法国', 40], ['加拿大', 40], ['西班牙', 40], ['德国', 40], ['越南', 40], ['瑞典', 40],
    ['新加坡', 40], ['马来西亚', 64], ['其它', 64]], true);
  const yearRow = rowWithLabel('年代', [['全部', 90], ['2027', 90], ['2026', 90], ['2010', 90],
    ['2009', 114], ['2000', 114], ['1990', 138]], true);
  panel.appendChild(typeRow);
  panel.appendChild(regionRow);
  panel.appendChild(yearRow);
  return { body: body, panel: panel, form: form, regionRow: regionRow, yearRow: yearRow };
}

{
  const f = buildFixture1();
  const doc = docOf(f.body);
  check(api.gqcFindFilterRow(doc, '地区', ['内地', '中国香港', '其它'], '年代') === f.regionRow,
    '结构1：地区行定位到最里层行容器（不是整个面板）');
  check(api.gqcFindFilterRow(doc, '年代', ['全部'], '地区') === f.yearRow,
    '结构1：年代行定位到最里层行容器');

  check(api.cleanGqcFilterRows(doc) === true, '结构1：执行清理并报告已处理');
  const t = norm(f.panel);
  check(t.indexOf('内地') < 0 && t.indexOf('中国香港') < 0 && t.indexOf('其它') < 0,
    '结构1：「地区」整排已删除');
  check(t.indexOf('类型') >= 0 && t.indexOf('动作片') >= 0, '结构1：「类型」行不受影响');
  check(t.indexOf('年代全部2027') >= 0 && t.indexOf('2010') >= 0,
    '结构1：年代第一排（全部、2027…2010）保留');
  check(t.indexOf('2009') < 0 && t.indexOf('2000') < 0 && t.indexOf('1990') < 0,
    '结构1：年代第二排及以下全部删除');
  check(f.body.querySelector('form') === f.form, '结构1：顶部搜索表单不受影响');
}

// ── 结构 2：年代被拆成多个行容器（第一行带标签，下面各行没有标签）──────
{
  const body = makeEl('body', {});
  const panel = makeEl('div', { className: 'filter-panel' });
  body.appendChild(panel);
  panel.appendChild(rowWithLabel('类型', [['全部', 12], ['动作片', 12]], false));
  const yearRow1 = rowWithLabel('年代', [['全部', 40], ['2027', 40], ['2026', 40]], false);
  const yearRow2 = rowWithLabel(null, [['2009', 64], ['2008', 64]], false);
  const yearRow3 = rowWithLabel(null, [['1990', 88]], false);
  panel.appendChild(yearRow1);
  panel.appendChild(yearRow2);
  panel.appendChild(yearRow3);

  check(api.cleanGqcFilterRows(docOf(body)) === true, '结构2：拆行结构也能清理');
  const t = norm(panel);
  check(t.indexOf('年代') >= 0 && t.indexOf('2027') >= 0, '结构2：年代第一行保留');
  check(t.indexOf('2009') < 0 && t.indexOf('2008') < 0 && t.indexOf('1990') < 0,
    '结构2：下面几行的年份链接全部删除');
  check(yearRow2.parentNode === null && yearRow3.parentNode === null,
    '结构2：删空的行容器一并摘掉，不留空行');
}

// ── 无筛选栏的页面（详情/播放页）不误伤 ──────────────────────────────────
{
  const body = makeEl('body', {});
  const form = makeEl('form', {});
  form.appendChild(makeEl('input', { attrs: { name: 'wd' } }));
  body.appendChild(form);
  const main = makeEl('main', { text: '某部剧详情 2024' });
  body.appendChild(main);
  check(api.cleanGqcFilterRows(docOf(body)) === false, '无筛选栏时报告未处理');
  check(body.querySelector('form') === form && norm(body).indexOf('某部剧详情') >= 0,
    '无筛选栏时正文与搜索表单原样保留');
}

// ── 静态接线 ─────────────────────────────────────────────────────────────
check(src.indexOf("gqcFindFilterRow(doc, '地区', ['内地', '中国香港', '其它'], '年代')") >= 0,
  '地区行按行首标签与代表地区名定位');
check(src.indexOf('firstTop + 8') >= 0, '年代只留与第一行同纵向位置的年份');
check(src.split('tryCleanFilterRows();').length - 1 === 2, '筛选清理在首次执行与观察器兜底中各接一次');
check(src.indexOf('另删地区行、年代只留第一排') >= 0, '模块标题写明筛选行清理');

if (failures) {
  console.error('\n共青春筛选行清理测试失败：' + failures + ' 项');
  process.exit(1);
}
console.log('\n共青春筛选行清理测试通过：地区整排删除 / 年代只留第一排 / 拆行与空行兜底 / 无筛选栏不误伤');
