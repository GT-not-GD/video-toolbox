#!/usr/bin/env node
// 网飞猫侧栏精简测试：抽取源码助手，按站点真实结构（.t-p-side 三组菜单、
// .nav-swiper 移动导航、.tab-box 频道页签）搭假 DOM，验证「首页」与
// 「今日更新…APP」被删、频道入口改直达「库」、频道「首页」页签删除而「库」保留。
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

function extractVar(name) {
  const m = src.match(new RegExp('var ' + name + ' = [\\s\\S]*?;'));
  if (!m) throw new Error('未找到变量 ' + name);
  return m[0];
}

const NAMES = ['ncatNormText', 'ncatRemoveNode', 'ncatSideAnchors', 'cleanNcatSidebar', 'cleanNcatChannelTabs', 'cleanNcatFilters', 'cleanNcatFixedGroup', 'cleanNcatHeaderPromo'];
const parts = [extractVar('NCAT_SIDE_DELETE'), extractVar('NCAT_CHANNEL_LIBRARY'), extractVar('NCAT_FILTER_DELETE'), extractVar('NCAT_HEADER_PROMO')]
  .concat(NAMES.map(extractFunction)).join('\n');
const api = new Function(parts + '; return {' + NAMES.map(function (n) { return n + ':' + n; }).join(',') + '};')();
const norm = api.ncatNormText;

console.log('网飞猫侧栏精简与频道直达测试');

// ── 支持 class 与后代选择器的极简假 DOM ─────────────────────────────────
function matchSimple(node, part) {
  const m = part.trim().match(/^([a-zA-Z][\w-]*)?(?:\.([\w-]+))?(?:\[([\w-]+)\])?$/);
  if (!m || (!m[1] && !m[2])) return false;
  if (m[1] && node.tagName !== m[1].toUpperCase()) return false;
  if (m[2] && (node.className || '').split(/\s+/).indexOf(m[2]) < 0) return false;
  if (m[3] && node.getAttribute(m[3]) === null) return false;
  return true;
}
function matchesSel(node, sel) {
  return String(sel).split(',').some(function (group) {
    const parts = group.trim().split(/\s+/);
    if (!matchSimple(node, parts[parts.length - 1])) return false;
    let anc = node.parentElement;
    for (let i = parts.length - 2; i >= 0; i--) {
      while (anc && !matchSimple(anc, parts[i])) anc = anc.parentElement;
      if (!anc) return false;
      anc = anc.parentElement;
    }
    return true;
  });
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
  e.getAttribute = function (n) {
    return Object.prototype.hasOwnProperty.call(e._attrs, n) ? e._attrs[n] : null;
  };
  e.setAttribute = function (n, v) { e._attrs[n] = v; };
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
function sideItem(label, href) {
  const a = makeEl('a', { attrs: { href: href } });
  a.appendChild(makeEl('div', { className: 'menu-item-icon' }));
  a.appendChild(makeEl('div', { className: 'menu-item-label', text: label }));
  const li = makeEl('li', { className: 'menu-item' });
  li.appendChild(a);
  return li;
}
function swiperItem(label, href) {
  const a = makeEl('a', { attrs: { href: href }, className: 'nav-item' });
  a.appendChild(makeEl('span', { className: 'nav-item-label', text: label }));
  const slide = makeEl('div', { className: 'swiper-slide nav-swiper-slide' });
  slide.appendChild(a);
  return slide;
}
function tabItem(label, href, active) {
  const a = makeEl('a', { attrs: { href: href }, className: 'tab-item' + (active ? ' tab-item-active' : '') });
  a.appendChild(makeEl('div', { className: 'tab-item-label', text: label }));
  a.appendChild(makeEl('div', { className: 'tab-item-dot' }));
  return a;
}

function buildPage() {
  const body = makeEl('body', {});
  const side = makeEl('div', { className: 't-p-side' });
  const inner = makeEl('div', { className: 't-p-side-inner' });
  side.appendChild(inner);
  body.appendChild(side);

  const head = makeEl('div', { className: 'header flex-center' });
  const logo = makeEl('a', { attrs: { href: '/' }, className: 'logo' });
  logo.appendChild(makeEl('img', { attrs: { src: '/logo.png', alt: '' } }));
  head.appendChild(logo);
  inner.appendChild(head);

  const main = makeEl('div', { className: 'main' });
  inner.appendChild(main);
  const ul1 = makeEl('ul', { className: 'fs-margin menu' });
  ul1.appendChild(sideItem('首页', '/'));
  main.appendChild(ul1);
  main.appendChild(makeEl('div', { className: 'hor-line' }));
  const ul2 = makeEl('ul', { className: 'fs-margin menu' });
  [['电影', '/channel/1.html'], ['连续剧', '/channel/2.html'], ['动漫', '/channel/3.html'],
   ['综艺纪录', '/channel/4.html'], ['短剧', '/channel/6.html']].forEach(function (pair) {
    ul2.appendChild(sideItem(pair[0], pair[1]));
  });
  main.appendChild(ul2);
  main.appendChild(makeEl('div', { className: 'hor-line' }));
  const ul3 = makeEl('ul', { className: 'fs-margin menu' });
  [['今日更新 54', '/label/new.html'], ['推荐专题', '/topic/home.html'], ['排行榜', '/ranking/index.html'],
   ['回家地址', 'https://dl.ncat1.app'], ['留言求片', '/feedback.html'], ['APP', 'https://dl.ncat1.app']].forEach(function (pair) {
    ul3.appendChild(sideItem(pair[0], pair[1]));
  });
  main.appendChild(ul3);

  const navBox = makeEl('div', { className: 'nav-box' });
  const swiper = makeEl('div', { className: 'swiper nav-swiper' });
  const wrapper = makeEl('div', { className: 'swiper-wrapper' });
  swiper.appendChild(wrapper);
  navBox.appendChild(swiper);
  body.appendChild(navBox);
  [['首页', '/'], ['电影', '/channel/1.html'], ['连续剧', '/channel/2.html'], ['今日更新', '/label/new.html'],
   ['APP', 'https://dl.ncat1.app']].forEach(function (pair) {
    wrapper.appendChild(swiperItem(pair[0], pair[1]));
  });

  const tabBox = makeEl('div', { className: 'tab-box' });
  tabBox.appendChild(tabItem('电影首页', '/channel/1.html', true));
  tabBox.appendChild(tabItem('电影库', '/show/1------.html', false));
  body.appendChild(tabBox);

  const filterBox = makeEl('div', { className: 'filter-box fs-margin-section' });
  [['类型', '剧情'], ['地区', '大陆'], ['语言', '国语'], ['年份', '2026'], ['排序', '最热']].forEach(function (pair) {
    const row = makeEl('div', { className: 'filter-row' });
    const sideDiv = makeEl('div', { className: 'filter-row-side' });
    sideDiv.appendChild(makeEl('strong', { text: pair[0] + ':' }));
    row.appendChild(sideDiv);
    const mainDiv = makeEl('div', { className: 'filter-row-main' });
    mainDiv.appendChild(makeEl('a', { attrs: { href: '/show/1------.html' }, className: 'filter-item', text: pair[1] }));
    row.appendChild(mainDiv);
    filterBox.appendChild(row);
  });
  body.appendChild(filterBox);

  const fixedGroup = makeEl('div', { className: 'fixedGroup' });
  const mascot = makeEl('div', { className: 'animate-item' });
  mascot.appendChild(makeEl('img', { attrs: { src: '/animal.gif', alt: '' } }));
  fixedGroup.appendChild(mascot);
  [['dl-app', '下载APP'], ['', '留言'], ['retop', '回到顶部']].forEach(function (pair) {
    const item = makeEl('div', { className: 'fixedGroup-item ' + pair[0] });
    item.appendChild(makeEl('div', { text: pair[1] }));
    fixedGroup.appendChild(item);
  });
  body.appendChild(fixedGroup);

  const headerPromo = makeEl('div', { className: 'header-actions' });
  const dlBtn = makeEl('div', { className: 'download-app-button' });
  dlBtn.appendChild(makeEl('a', { attrs: { href: 'https://dl.ncat1.app' }, className: 'label', text: '下载APP' }));
  headerPromo.appendChild(dlBtn);
  const historyBox = makeEl('div', { className: 'history-box' });
  const historyBtn = makeEl('a', { attrs: { href: 'javascript:;' }, className: 'history-btn', text: '观看记录' });
  historyBox.appendChild(historyBtn);
  historyBox.appendChild(makeEl('div', { className: 'his-popup-box', text: '我的观影记录' }));
  headerPromo.appendChild(historyBox);
  const profileBox = makeEl('div', { className: 'profile-box' });
  const avatarBtn = makeEl('a', { attrs: { href: 'javascript:;', id: 'user-avatar-btn' }, className: 'avatar' });
  avatarBtn.appendChild(makeEl('img', { attrs: { src: '/avatar.png' }, className: 'user-avatar-img' }));
  profileBox.appendChild(avatarBtn);
  profileBox.appendChild(makeEl('div', { className: 'popup-box', text: '个人主页' }));
  headerPromo.appendChild(profileBox);
  body.appendChild(headerPromo);

  const moreSide = makeEl('div', { className: 'side' });
  moreSide.appendChild(makeEl('a', {
    attrs: { href: 'https://dl.ncat1.app' }, className: 'more-download-link', text: '更多精彩内容，请安装APP'
  }));
  body.appendChild(moreSide);

  const content = makeEl('main', {});
  const contentLink = makeEl('a', { attrs: { href: '/channel/1.html' }, text: '电影' });
  content.appendChild(contentLink);
  body.appendChild(content);

  return {
    body: body, side: side, swiper: swiper, tabBox: tabBox, filterBox: filterBox, fixedGroup: fixedGroup, logo: logo, contentLink: contentLink,
    doc: {
      querySelector: function (sel) { return body.querySelector(sel); },
      querySelectorAll: function (sel) { return body.querySelectorAll(sel); }
    }
  };
}

{
  const f = buildPage();
  check(api.cleanNcatSidebar(f.doc) === true, '侧栏清理执行');
  check(api.cleanNcatChannelTabs(f.doc) === true, '频道页签清理执行');

  const sideLabels = f.side.querySelectorAll('a[href]').map(norm).filter(Boolean);
  check(sideLabels.join(',') === '电影,连续剧,动漫,综艺纪录,短剧',
    '桌面侧栏只剩五个频道（实际：' + sideLabels.join(',') + '）');
  check(sideLabels.indexOf('今日更新54') < 0 && norm(f.side).indexOf('今日更新') < 0 &&
    norm(f.side).indexOf('推荐专题') < 0 && norm(f.side).indexOf('排行榜') < 0 &&
    norm(f.side).indexOf('回家地址') < 0 && norm(f.side).indexOf('留言求片') < 0 &&
    norm(f.side).indexOf('APP') < 0, '今日更新到 APP 那组已整组删除');

  const swiperLabels = f.swiper.querySelectorAll('a[href]').map(norm).filter(Boolean);
  check(swiperLabels.join(',') === '电影,连续剧',
    '移动端横滑导航的首页/今日更新/APP 同步删除（实际：' + swiperLabels.join(',') + '）');

  const hrefOf = function (scope, label) {
    const hit = scope.querySelectorAll('a[href]').filter(function (a) { return norm(a) === label; })[0];
    return hit && hit.getAttribute('href');
  };
  check(hrefOf(f.side, '电影') === '/show/1------.html', '侧栏「电影」直达电影库 /show/1------.html');
  check(hrefOf(f.side, '连续剧') === '/show/2------.html', '侧栏「连续剧」直达剧集库 /show/2------.html');
  check(hrefOf(f.side, '动漫') === '/show/3------.html', '侧栏「动漫」直达动漫库 /show/3------.html');
  check(hrefOf(f.side, '综艺纪录') === '/show/4------.html', '侧栏「综艺纪录」直达综艺纪录库 /show/4------.html');
  check(hrefOf(f.side, '短剧') === '/show/6------.html', '侧栏「短剧」直达短剧库 /show/6------.html');
  check(hrefOf(f.swiper, '电影') === '/show/1------.html', '移动端「电影」同样直达电影库');

  const tabLabels = f.tabBox.querySelectorAll('a[href]').map(norm);
  check(tabLabels.join(',') === '电影库', '频道「电影首页」页签删除、「电影库」保留（实际：' + tabLabels.join(',') + '）');
  check(api.cleanNcatFilters(f.doc) === false, '筛选行清理首轮删掉类型/地区行');
  const rowLabels = f.filterBox.querySelectorAll('.filter-row .filter-row-side').map(norm);
  check(rowLabels.join(',') === '语言:,年份:,排序:',
    '筛选行只剩语言/年份/排序（实际：' + rowLabels.join(',') + '）');
  check(api.cleanNcatFilters(f.doc) === true, '筛选行清完后报告无剩余');
  check(api.cleanNcatFixedGroup(f.doc) === true && !f.doc.querySelector('.fixedGroup'),
    '右侧悬浮组（猫咪/下载APP/留言/回到顶部）整组删除');
  check(api.cleanNcatFixedGroup(f.doc) === true, '悬浮组删完后重复执行仍正常');
  check(api.cleanNcatHeaderPromo(f.doc) === true &&
    !f.doc.querySelector('.download-app-button') && !f.doc.querySelector('.history-box') &&
    !f.doc.querySelector('.profile-box') && !f.doc.querySelector('.more-download-link'),
    '顶栏下载APP/观看记录/头像与安装APP提示整块删除');
  check(api.cleanNcatHeaderPromo(f.doc) === true, '顶栏清理重复执行仍正常');
  check(f.logo.getAttribute('href') === '/' && f.logo.isConnected, '侧栏 logo 链接不受影响');
  check(f.contentLink.getAttribute('href') === '/channel/1.html',
    '侧栏范围外的同名链接（正文「电影」）不被误改');

  check(api.cleanNcatSidebar(f.doc) === true, '重复执行清理不报错');
}

{
  const body = makeEl('body', {});
  body.appendChild(makeEl('main', { text: '详情页正文' }));
  const doc = {
    querySelector: function (sel) { return body.querySelector(sel); },
    querySelectorAll: function (sel) { return body.querySelectorAll(sel); }
  };
  check(api.cleanNcatSidebar(doc) === false, '找不到侧栏时报告未处理');
  check(api.cleanNcatChannelTabs(doc) === false, '找不到频道页签时报告未处理');
  check(api.cleanNcatFilters(doc) === true, '无筛选行时报告已处理完');
  check(api.cleanNcatFixedGroup(doc) === true, '无悬浮组时报告已处理完');
  check(api.cleanNcatHeaderPromo(doc) === true, '无顶栏推广元素时报告已处理完');
  check(norm(body) === '详情页正文', '无侧栏页面正文不受影响');
}

// ── 卡片片名取自标题栏（跳过隐藏水印标题）────────────────────────────────
// 模块G findTitle：真实网飞猫卡片第一个 .v-item-title 是 display:none 的水印，
// 取错它会让片名变成「影片 #编号」，跨站观看记录（按片名键匹配）就显示不出来。
{
  function extractFrom(at) {
    let i = src.indexOf('{', at);
    let depth = 0, inStr = null, lc = false, bc = false;
    for (let j = i; j < src.length; j++) {
      const c = src[j], nx = src[j + 1];
      if (lc) { if (c === '\n') lc = false; continue; }
      if (bc) { if (c === '*' && nx === '/') { bc = false; j++; } continue; }
      if (inStr) { if (c === '\\') { j++; continue; } if (c === inStr) inStr = null; continue; }
      if (c === '/' && nx === '/') { lc = true; j++; continue; }
      if (c === '/' && nx === '*') { bc = true; j++; continue; }
      if (c === '"' || c === "'") { inStr = c; continue; }
      if (c === '{') depth++;
      else if (c === '}') { depth--; if (!depth) return src.slice(at, j + 1); }
    }
    throw new Error('大括号不配对');
  }
  // 注意：源码里有两个 cleanTitle（PROG 内核与模块G），这里要模块G 的那份。
  const gAt = src.indexOf('模块G');
  const cleanSrc = extractFrom(src.indexOf('function cleanTitle(', gAt));
  const findSrc = extractFrom(src.indexOf('function findTitle(', gAt));
  const findTitle = new Function('VTB_SITE', 'idFromURL', cleanSrc + '\n' + findSrc + '; return findTitle;')(
    'ncat',
    function (href) { const m = String(href).match(/\/detail\/(\d+)\.html/); return m ? m[1] : null; }
  );
  function ncatCard(withDecoy, titleText) {
    const a = makeEl('a', { attrs: { href: '/detail/352550.html' }, className: 'v-item' });
    const img = makeEl('img', { attrs: { title: '可可影视 kekys.com' } });
    a.appendChild(img);
    const bottom = makeEl('div', { className: 'v-item-bottom' });
    bottom.appendChild(makeEl('span', { text: '更新至30集' }));
    a.appendChild(bottom);
    const footer = makeEl('div', { className: 'v-item-footer' });
    if (withDecoy) {
      const decoy = makeEl('div', { className: 'v-item-title', text: '可可影视-kekys.com' });
      decoy.style.display = 'none';
      footer.appendChild(decoy);
    }
    footer.appendChild(makeEl('div', { className: 'v-item-title', text: titleText }));
    a.appendChild(footer);
    return a;
  }
  check(findTitle(ncatCard(true, '新聊斋'), '352550') === '新聊斋',
    '隐藏水印标题被跳过，取到真正的片名「新聊斋」');
  check(findTitle(ncatCard(false, '新聊斋'), '352550') === '新聊斋',
    '没有水印标题时照样取到片名');
  const onlyDecoy = ncatCard(true, '');
  check(findTitle(onlyDecoy, '352550') === '影片 #352550',
    '只剩水印标题时不拿水印当片名（实际：' + findTitle(onlyDecoy, '352550') + '）');
}

// ── 静态接线 ─────────────────────────────────────────────────────────────
check(src.indexOf("VTB_SITE !== 'ncat'") >= 0, '模块只在网飞猫站点生效');
check(src.indexOf("'/show/1------.html'") >= 0 && src.indexOf("'/show/6------.html'") >= 0,
  '五个频道的库地址都接上了');
check(src.split('tryCleanNcat();').length - 1 === 2, '清理在首次执行与观察器兜底中各接一次');

if (failures) {
  console.error('\n网飞猫侧栏精简测试失败：' + failures + ' 项');
  process.exit(1);
}
console.log('\n网飞猫侧栏精简测试通过：侧栏两组删除 / 频道直达库 / 首页页签删除保留库页签 / 筛选行删类型与地区');
