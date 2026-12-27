#!/usr/bin/env node
// 共青春影院顶部导览栏删除测试：抽取源码里按文字+位置定位的助手，用假 DOM 搭一个
// 「logo + ul 导航（含导航下拉面板）+ 搜索表单 + 看过/登录」结构验证：整排导航与
// logo 被摘掉，搜索栏和看过/登录留着；另验证找不到整排容器时逐个摘链接的兜底。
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

const labelVar = src.match(/var GQC_NAV_LABELS = \[.*?\];/);
check(!!labelVar && labelVar[0] === "var GQC_NAV_LABELS = ['首页', '电影', '连续剧', '综艺', '动漫', '短剧', '音乐', '留言'];",
  '导航标签清单与顶部导览栏一致（8 项）');

const NAMES = ['gqcNavText', 'gqcInTopArea', 'gqcContainsForm', 'gqcRemoveNode',
  'gqcRemoveSoleWrapper', 'gqcIsNavAnchor', 'gqcFindTopNav', 'gqcFindChannelPanel', 'removeTopBrandAndNav'];
const parts = [labelVar[0]].concat(NAMES.map(extractFunction)).join('\n');
const api = new Function(parts + '; return {' + NAMES.map(function (n) { return n + ':' + n; }).join(',') + '};')();
const gqcNavText = api.gqcNavText;

console.log('共青春顶部导览栏删除测试');

// ── 纯助手 ──────────────────────────────────────────────────────────────
check(gqcNavText({ textContent: ' 首页 \n' }) === '首页', '标签文字去掉空白');
check(gqcNavText({ textContent: '导航▼' }) === '导航', '「导航▼」归一化为导航');
check(gqcNavText(null) === '', '空元素文字为空串');
function fakeRectEl(rect) { return { getBoundingClientRect: function () { return rect; } }; }
check(api.gqcInTopArea(fakeRectEl({ width: 10, height: 10, top: 199, bottom: 209 })) === true, '顶部 200px 内算顶部区域');
check(api.gqcInTopArea(fakeRectEl({ width: 10, height: 10, top: 200, bottom: 210 })) === false, '200px 起不算顶部区域');
check(api.gqcInTopArea(fakeRectEl({ width: 0, height: 10, top: 10, bottom: 20 })) === false, '不可见元素不算顶部区域');

// ── 极简假 DOM（只实现助手用到的选择器与遍历）──────────────────────────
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
function topRect(left, top) {
  left = left || 0; top = top === undefined ? 12 : top;
  return { width: 60, height: 24, top: top, bottom: top + 24, left: left, right: left + 60 };
}
function navLink(label, href, rect) {
  return makeEl('a', { attrs: { href: href }, text: label, rect: rect || topRect() });
}
function liOf(child, rect) {
  const l = makeEl('li', { rect: rect || topRect() });
  if (child) l.appendChild(child);
  return l;
}
const HREFS = { '首页': '/', '电影': '/fenlei/dianying.html', '连续剧': '/fenlei/lianxuju.html',
  '综艺': '/fenlei/zongyi.html', '动漫': '/fenlei/dongman.html', '短剧': '/fenlei/duanju.html',
  '音乐': '/label-gqcmusic.html', '留言': '/gbook.html' };
const LABELS = Object.keys(HREFS);

check(api.gqcContainsForm(liOf(navLink('电影', HREFS['电影']))) === false, '无表单的条目不含搜索表单');
{
  const wrap = makeEl('div', {});
  wrap.appendChild(makeEl('form', {}));
  check(api.gqcContainsForm(wrap) === true, '含 form 的容器被认作搜索区（跳过整排删除）');
  const boom = makeEl('div', {});
  boom.querySelector = function () { throw new Error('boom'); };
  check(api.gqcContainsForm(boom) === true, '查询表单抛错时按含表单保守处理');
}

// ── 产品结构 1：logo 盒 + ul 导航（导航下拉面板在里头）+ 搜索 + 看过/登录 ──
{
  const body = makeEl('body', {});
  const header = makeEl('header', { rect: { width: 1200, height: 60, top: 0, bottom: 60, left: 0, right: 1200 } });
  body.appendChild(header);

  const logoBox = makeEl('div', { className: 'logo-box', rect: topRect(0) });
  const logoA = makeEl('a', { attrs: { href: '/' }, rect: topRect(0) });
  logoA.appendChild(makeEl('img', {
    attrs: { alt: '共青春影院', src: 'https://p0.meituan.net/logo.png' }, rect: topRect(0)
  }));
  logoBox.appendChild(logoA);
  header.appendChild(logoBox);

  const ul = makeEl('ul', { className: 'nav', rect: { width: 600, height: 30, top: 10, bottom: 40, left: 150, right: 750 } });
  header.appendChild(ul);
  LABELS.forEach(function (label, i) {
    ul.appendChild(liOf(navLink(label, HREFS[label], topRect(150 + i * 70))));
  });
  const navLi = liOf(null, topRect(710));
  navLi.appendChild(makeEl('span', { text: '导航▼', rect: topRect(710) }));
  const panel = makeEl('div', { className: 'channel-panel', rect: { width: 300, height: 200, top: 40, bottom: 240, left: 700, right: 1000 } });
  panel.appendChild(makeEl('span', { text: '选择频道' }));
  ['首页', '电影', '连续剧', '综艺', '动漫', '短剧', '明星', '专题', '留言'].forEach(function (label) {
    panel.appendChild(navLink(label, HREFS[label] || '/x.html', topRect(700, 80)));
  });
  navLi.appendChild(panel);
  ul.appendChild(navLi);

  const form = makeEl('form', { attrs: { action: '/sousuo/----.html' }, rect: topRect(800) });
  form.appendChild(makeEl('select', { text: '视频' }));
  form.appendChild(makeEl('input', { attrs: { name: 'wd', placeholder: '尽量别写错字，不然搜不到啦' } }));
  form.appendChild(makeEl('button', { text: '搜索' }));
  header.appendChild(form);

  const user = makeEl('div', {});
  user.appendChild(navLink('看过', '/user/plays.html', topRect(1050)));
  user.appendChild(navLink('登录', '/user/login.html', topRect(1120)));
  header.appendChild(user);

  const main = makeEl('main', {});
  main.appendChild(navLink('首页', '/', topRect(0, 600)));
  body.appendChild(main);
  const footer = makeEl('footer', {});
  footer.appendChild(navLink('首页', '/', topRect(0, 900)));
  body.appendChild(footer);

  const doc = { querySelectorAll: function (sel) { return body.querySelectorAll(sel); } };
  check(api.removeTopBrandAndNav(doc) === true, '结构1：导航整排被识别并删除');

  const remainLabels = body.querySelectorAll('a[href]').map(gqcNavText)
    .filter(function (t) { return LABELS.indexOf(t) >= 0; });
  check(remainLabels.join(',') === '首页,首页',
    '结构1：顶部导航链接全没了，只剩正文与页脚的「首页」链接（实际：' + remainLabels.join(',') + '）');
  check(body.querySelector('form') === form, '结构1：搜索表单原样保留');
  check(header.textContent.indexOf('选择频道') < 0 && gqcNavText(header).indexOf('导航') < 0,
    '结构1：「导航」触发与选择频道面板一并消失');
  check(body.querySelectorAll('img').length === 0 && logoBox.parentNode === null,
    '结构1：logo 图片连同外层盒子一起删除');
  check(header.textContent.indexOf('看过') >= 0 && header.textContent.indexOf('登录') >= 0,
    '结构1：右侧看过/登录保留');
}

// ── 产品结构 2：链接直接挂在顶栏里（没有整排容器）走兜底逐个摘 ──────────
{
  const body = makeEl('body', {});
  const header = makeEl('header', { rect: { width: 1200, height: 60, top: 0, bottom: 60, left: 0, right: 1200 } });
  body.appendChild(header);
  LABELS.forEach(function (label, i) {
    header.appendChild(navLink(label, HREFS[label], topRect(150 + i * 70)));
  });
  header.appendChild(makeEl('span', { text: '导航▼', rect: topRect(710) }));
  const form = makeEl('form', { rect: topRect(800) });
  form.appendChild(makeEl('input', { attrs: { name: 'wd', placeholder: '尽量别写错字，不然搜不到啦' } }));
  header.appendChild(form);

  const doc = { querySelectorAll: function (sel) { return body.querySelectorAll(sel); } };
  check(api.removeTopBrandAndNav(doc) === true, '结构2：无整排容器时逐个摘掉顶部导航（兜底）');
  const remainLabels = body.querySelectorAll('a[href]').map(gqcNavText)
    .filter(function (t) { return LABELS.indexOf(t) >= 0; });
  check(remainLabels.length === 0, '结构2：顶部导航链接清零');
  check(body.querySelector('form') === form && gqcNavText(header).indexOf('导航') < 0,
    '结构2：搜索保留、「导航」触发也摘掉了');
}

// ── 静态接线 ─────────────────────────────────────────────────────────────
check(src.indexOf('顶部 logo/导航（保留搜索栏）') >= 0, '模块标题写明保留搜索栏');
check(src.split('tryRemoveTopNav();').length - 1 === 2, '首次执行与 DOM 观察器兜底各接一次删除');
check(src.indexOf("a.closest('form, footer')") >= 0, '搜索表单与页脚里的同名链接不参与删除');
check(src.indexOf('/共青春|gqcyy|logo/i') >= 0, 'logo 按图片提示文字识别');

if (failures) {
  console.error('\n共青春顶部导览栏测试失败：' + failures + ' 项');
  process.exit(1);
}
console.log('\n共青春顶部导览栏测试通过：整排导航与 logo 删除 / 搜索与看过登录保留 / 无容器兜底');
