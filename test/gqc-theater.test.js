#!/usr/bin/env node
// 共青春播放页影院模式测试：抽取 findTheaterPlayer / applyTheater，按真实结构
// （顶栏搜索表单在上、内容容器内是跨域播放器 iframe 或直连 video、容器居中限宽）
// 搭假 DOM，验证祖先容器被拉宽到整宽、播放框按 16:9 且宽高受可视区限制、
// 含搜索表单的祖先停手（搜索栏所在顶栏不受影响）、无播放器时不处理。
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

const NAMES = ['findTheaterPlayer', 'applyTheater', 'findTheaterHeader', 'applyTheaterHeader', 'headerBarColor'];
const parts = NAMES.map(extractFunction).join('\n');
const api = new Function(parts + '; return {' + NAMES.map(function (n) { return n + ':' + n; }).join(',') + '};')();

console.log('共青春播放页影院模式测试');

// ── 极简假 DOM（祖先链、classList、矩形、按标签找后代）────────────────────
function makeEl(tag, opts) {
  opts = opts || {};
  const classes = new Set((opts.className || '').split(/\s+/).filter(Boolean));
  const e = {
    tagName: tag.toUpperCase(),
    children: [],
    parentElement: null,
    isConnected: true,
    _rect: opts.rect || { width: 800, height: 450, top: 40, bottom: 490, left: 0, right: 800 },
    style: {
      props: {},
      setProperty: function (k, v) { this.props[k] = v; }
    },
    classList: {
      add: function (c) { classes.add(c); },
      remove: function (c) { classes.delete(c); },
      contains: function (c) { return classes.has(c); }
    }
  };
  e.getBoundingClientRect = function () { return e._rect; };
  e.appendChild = function (c) { c.parentElement = e; e.children.push(c); return c; };
  e.querySelector = function (sel) { return e.querySelectorAll(sel)[0] || null; };
  e.querySelectorAll = function (sel) {
    const out = [];
    (function walk(n) {
      n.children.forEach(function (c) {
        if (c.tagName === String(sel).toUpperCase()) out.push(c);
        walk(c);
      });
    })(e);
    return out;
  };
  return e;
}

function makeDoc(body) {
  var de = makeEl('html');
  de.clientWidth = 1525;
  return {
    body: body,
    defaultView: { innerWidth: 1540 },
    documentElement: de,
    createElement: function (tag) { return makeEl(tag); },
    getElementById: function (id) {
      var found = null;
      (function walk(n) {
        if (found) return;
        if (n.id === id) { found = n; return; }
        (n.children || []).forEach(walk);
      })(body);
      return found;
    },
    querySelector: function (s) { return body.querySelector(s); },
    querySelectorAll: function (s) { return body.querySelectorAll(s); }
  };
}

function rect(w, h, top) {
  return { width: w, height: h, top: top || 0, bottom: (top || 0) + h, left: 0, right: w };
}

// A. 跨域播放器 iframe（共青春的真实形态）：容器拉宽、播放框 16:9、顶栏停手
{
  const body = makeEl('body');
  const page = makeEl('div', { className: 'page', rect: rect(1400, 2000, 0) });
  const header = makeEl('header', { rect: rect(1400, 80, 0) });
  const form = makeEl('form', { rect: rect(400, 40, 10) });
  header.appendChild(form);
  page.appendChild(header);
  const container = makeEl('div', { className: 'container', rect: rect(1200, 1600, 80) });
  const playerBox = makeEl('div', { className: 'player-box', rect: rect(1200, 675, 80) });
  const frame = makeEl('iframe', { rect: rect(1200, 675, 80) });
  playerBox.appendChild(frame);
  container.appendChild(playerBox);
  const below = makeEl('div', { className: 'player-info', rect: rect(1200, 800, 760) });
  container.appendChild(below);
  page.appendChild(container);
  body.appendChild(page);
  const doc = makeDoc(body);

  check(api.findTheaterPlayer(doc) === frame, 'A 找到播放器 iframe');
  check(api.applyTheater(doc) === true, 'A 影院布局已应用');
  check(frame.classList.contains('vtb-th-frame'), 'A iframe 本体被拉满播放框');
  check(playerBox.classList.contains('vtb-th-player'), 'A 播放框标记为影院播放区（不再按比例缩窄）');
  check(container.classList.contains('vtb-th-fit') && playerBox.classList.contains('vtb-th-fit'),
    'A 祖先容器去掉固定高度与裁切，满幅播放器不被切');
  check(doc.documentElement.style.props['--vtb-sbw'] === '15px',
    'A 记下滚动条宽 15px（实际：' + doc.documentElement.style.props['--vtb-sbw'] + '）');
  check(!playerBox.style.props.width, 'A 不再把播放框缩窄在居中容器里（无左右灰边）');
  check(container.classList.contains('vtb-th-wide'), 'A 内容容器拉宽到整宽');
  check(!page.classList.contains('vtb-th-wide') && !header.classList.contains('vtb-th-wide'),
    'A 含搜索表单的顶层停手，顶栏/搜索栏不受影响');
  check(api.applyTheater(doc) === true, 'A 重复应用不报错');
  check(header.classList.contains('vtb-th-hd'), 'A 导览栏已标记为可隐藏（vtb-th-hd）');
  check(page.classList.contains('vtb-th-fit'), 'A 导览栏父级去掉固定高/顶部间距，播放器顶到窗口最上方');
  check(!!doc.getElementById('vtb-th-hd-strip'), 'A 顶部感应条已创建（跨域播放器上方也能唤出导览栏）');
}

// B. 页面直连 <video>：同样拉宽
{
  const body = makeEl('body');
  const wrap = makeEl('div', { className: 'wrap', rect: rect(1100, 900, 0) });
  const box = makeEl('div', { className: 'player-box', rect: rect(1100, 619, 20) });
  const video = makeEl('video', { rect: rect(1100, 619, 20) });
  box.appendChild(video);
  wrap.appendChild(box);
  body.appendChild(wrap);
  const doc = makeDoc(body);

  check(api.findTheaterPlayer(doc) === video, 'B 找到直连 video');
  check(api.applyTheater(doc) === true && video.classList.contains('vtb-th-video'), 'B video 拉满播放框');
  check(wrap.classList.contains('vtb-th-wide') && wrap.classList.contains('vtb-th-fit'), 'B 外层容器拉宽并去固定高');
}

// C. 没有播放器：不处理
{
  const body = makeEl('body');
  body.appendChild(makeEl('div', { text: '详情页' }));
  const doc = makeDoc(body);
  check(api.findTheaterPlayer(doc) === null && api.applyTheater(doc) === false, 'C 无播放器时不处理');
}

// D. 导览栏定位：往上找到包含搜索栏的整条顶栏，而不是搜索框本身
{
  const body = makeEl('body');
  const page = makeEl('div', { rect: rect(1400, 2000, 0) });
  const header = makeEl('header', { rect: rect(1200, 72, 0) });
  const bar = makeEl('div', { rect: rect(1200, 72, 0) });
  const wrap = makeEl('div', { rect: rect(500, 56, 8) });
  const form = makeEl('form', { rect: rect(420, 40, 16) });
  const user = makeEl('div', { rect: rect(200, 40, 16) });
  wrap.appendChild(form);
  bar.appendChild(wrap);
  bar.appendChild(user);
  header.appendChild(bar);
  page.appendChild(header);
  body.appendChild(page);
  const outer = makeEl('div', { rect: rect(1525, 96, 0) });
  outer.appendChild(header);
  page.appendChild(outer);
  const doc = makeDoc(body);
  const playerTop = 80;
  check(api.findTheaterHeader(doc, playerTop) === outer, 'D 优先认满幅宽的整条导览栏（穿过搜索框外壳与内层）');
  check(api.findTheaterHeader(doc, 10) === null, 'D 搜索表单在播放器下方时不认作导览栏');
  check(api.applyTheaterHeader(doc, outer) === true && outer.classList.contains('vtb-th-hd'), 'D 导览栏标记为自动隐藏');
  check(outer.style.props.width === '100%' && outer.style.props.background === 'rgb(46, 46, 46)',
    'D 导览栏行内强制满幅同色（无取色时默认中间块颜色）');
  const bgEl = doc.getElementById('vtb-th-hd-bg');
  check(!!bgEl && bgEl.style.props.height === '96px' && bgEl.style.props.background === 'rgb(46, 46, 46)',
    'D 满幅底衬已创建、高度一致且与顶栏同色（实际：' + (bgEl && bgEl.style.props.height) + ' / ' + (bgEl && bgEl.style.props.background) + '）');
  const strip1 = doc.getElementById('vtb-th-hd-strip');
  api.applyTheaterHeader(doc, outer);
  check(!!strip1 && doc.getElementById('vtb-th-hd-strip') === strip1, 'D 感应条只创建一次，重复应用不报错');
}

// E. 取色：纯色背景优先，透明时取渐变首色，都没有时默认中间色
{
  const body = makeEl('body');
  const el = makeEl('div', { rect: rect(1200, 70, 0) });
  body.appendChild(el);
  const doc = makeDoc(body);
  const styles = new Map();
  doc.defaultView.getComputedStyle = function (n) { return styles.get(n) || { backgroundColor: 'transparent', backgroundImage: 'none' }; };
  check(api.headerBarColor(doc, el) === 'rgb(46, 46, 46)', 'E 无背景色时默认中间块颜色');
  styles.set(el, { backgroundColor: 'rgb(43, 43, 43)', backgroundImage: 'none' });
  check(api.headerBarColor(doc, el) === 'rgb(43, 43, 43)', 'E 取到纯色背景');
  styles.set(el, { backgroundColor: 'rgba(0, 0, 0, 0)', backgroundImage: 'linear-gradient(rgb(48, 48, 48), rgb(30, 30, 30))' });
  check(api.headerBarColor(doc, el) === 'rgb(48, 48, 48)', 'E 透明时取渐变首色');
}

// ── 静态接线 ─────────────────────────────────────────────────────────────
check(src.indexOf("VTB_SITE !== 'gqc'") >= 0 && src.indexOf('/bofang/') >= 0, '只在共青春播放页生效');
check(src.indexOf('width:calc(100vw - var(--vtb-sbw') >= 0, '播放器满幅宽并扣掉滚动条宽');
check(src.indexOf('height:100vh!important') >= 0 && src.indexOf('height:100dvh!important') >= 0, '播放器高度填满第一屏（网页全屏整屏高）');
check(src.indexOf('vtb-th-hd{position:fixed') >= 0 && src.indexOf('translateY(-105%)') >= 0, '导览栏默认藏到视口上方');
check(src.indexOf('vtb-th-hd-show') >= 0, '鼠标靠近顶部时导览栏滑出类已定义');
check(src.indexOf('.vtb-th-hd{') >= 0 && src.indexOf('width:100%!important;max-width:none!important;margin-top:0!important;margin-left:0!important') >= 0, '导览栏固定时占满整行宽度、底色统一');
check(src.indexOf('padding-top:0!important') >= 0, '播放器上方间距去掉，顶到窗口最上方');
check(src.indexOf('#vtb-th-hd-bg{') >= 0 && src.indexOf('vtb-th-hd-show #vtb-th-hd-bg') >= 0, '导览栏满幅底衬随滑出同步显示');
check(src.indexOf('overflow-x:clip') >= 0, '满幅不产生横向滚动');
check(src.indexOf('overflow-y:auto') >= 0, '页面保持可向下滚动');

if (failures) {
  console.error('\n共青春播放页影院模式测试失败：' + failures + ' 项');
  process.exit(1);
}
console.log('\n共青春播放页影院模式测试通过：满幅宽播放器 / 整屏高 / 导览栏自动隐藏 / 滚动条宽扣除 / 下方可滚动');
