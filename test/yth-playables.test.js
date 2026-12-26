#!/usr/bin/env node
// 模块 N（YouTube 首页过滤）「游戏大本营」识别测试：
// 游戏架抽取 findPlayablesSections 验证结构识别与本地化标题兜底；
// 左侧栏入口抽取 findPlayablesGuideEntries 验证展开/迷你入口识别与全页生效接线。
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

function makeSection(text, children) {
  return {
    textContent: text,
    contains: function (o) { return Array.isArray(children) && children.indexOf(o) >= 0; }
  };
}
// 架子本人带 is-mini-game-card-shelf、但标签不在已知容器名单里时靠属性认出
function makeShelfSelf(text) {
  return {
    textContent: text,
    contains: function () { return false; },
    closest: function () { return null; },
    hasAttribute: function (n) { return n === 'is-mini-game-card-shelf'; }
  };
}
// 游戏卡 / 指向 /playables 的链接：closest(宿主选择器) 返回所在架子（传 null 表示不在架子里，如侧栏入口）
function makeCard(host) {
  return {
    closest: function () { return host; },
    hasAttribute: function () { return false; }
  };
}
function makeAnchor(href) {
  return { getAttribute: function (n) { return n === 'href' ? href : ''; } };
}
// 左侧栏入口（展开 ytd-guide-entry-renderer / 迷你 ytd-mini-guide-entry-renderer）假元素
function makeGuideEntry(opts) {
  opts = opts || {};
  return {
    textContent: opts.text || '',
    innerText: opts.innerText,
    querySelector: function (sel) { return opts.link ? {} : null; },
    querySelectorAll: function (sel) { return opts.anchors || []; }
  };
}
function findGuideWith(opts) {
  opts = opts || {};
  const entries = opts.entries || [];
  const links = opts.links || [];
  const fakeDoc = {
    querySelectorAll: function (sel) {
      if (sel.indexOf('a[href^="/playables"]') >= 0) return links;
      return entries;
    }
  };
  const factory = new Function('document', 'return ' + extractFunction('findPlayablesGuideEntries') + ';');
  return factory(fakeDoc)();
}

function findWith(opts) {
  opts = opts || {};
  const containers = opts.containers || [];
  const cards = opts.cards || [];
  const links = opts.links || [];
  const fakeDoc = {
    querySelectorAll: function (sel) {
      // 与源码的三次查询一一对应：游戏卡查询 /playables 链接查询 / 容器文案查询
      if (sel.indexOf('[is-mini-game-card-shelf]') >= 0 && sel.indexOf('ytd-rich-section-renderer') < 0) return cards;
      if (sel.indexOf('a[href^="/playables"]') >= 0) return links;
      return containers;
    }
  };
  const factory = new Function('document', 'return ' + extractFunction('findPlayablesSections') + ';');
  return factory(fakeDoc)();
}

console.log('模块N 「游戏大本营」游戏架识别测试');

// 1. 截图实测文案（简中标题 + 副标题 + 开始游戏卡）→ 文案兜底命中
const shot = makeSection('YouTube 游戏大本营 无需下载和安装，即时畅玩游戏 查看全部 犯罪现场ASMR清理 开始游戏 玩了 1442万次 装饰生活 - 家居设计游戏 玩了 4122万次');
check(findWith({ containers: [shot] }).has(shot), '截图简中文案「YouTube 游戏大本营」命中');

// 2. 只有副标题（标题若改名）→ 命中
const subOnly = makeSection('无需下载和安装，即时畅玩游戏 查看全部 开始游戏');
check(findWith({ containers: [subOnly] }).has(subOnly), '仅副标题「无需下载和安装，即时畅玩游戏」命中');

// 3. 英文 / 繁中架标题 → 命中
const en = makeSection('YouTube Playables See all');
check(findWith({ containers: [en] }).has(en), '英文「YouTube Playables」命中');
const zhTw = makeSection('YouTube 遊戲角落 查看全部');
check(findWith({ containers: [zhTw] }).has(zhTw), '繁中「遊戲角落」命中');

// 4. 结构层：容器文案认不出，但里面有 mini-game 卡片 → 靠卡片爬到宿主命中
const structHost = makeSection('热门推荐 最新上传 菜狗强');
check(findWith({ containers: [structHost], cards: [makeCard(structHost)] }).has(structHost),
  'mini-game 卡片所在架子命中（与标题语言无关）');

// 5. 结构层：「查看全部」/ 游戏卡的 /playables 链接所在架子命中
const linkHost = makeSection('本周热门');
check(findWith({ containers: [linkHost], links: [makeCard(linkHost)] }).has(linkHost),
  '/playables 链接所在架子命中');

// 6. 结构层：架子本人带 is-mini-game-card-shelf（标签未知、不在容器名单里） → 靠属性命中
const selfShelf = makeShelfSelf('');
check(findWith({ containers: [], cards: [selfShelf] }).has(selfShelf),
  '带 is-mini-game-card-shelf 的架子本人命中');

// 7. 普通架子不误伤：视频架、以及标题只带「游戏」二字的游戏视频架都不命中
const plain = makeSection('最近上传 新片速递 菜狗强 石川luya');
const gameVideos = makeSection('游戏 最新游戏影片实况直播 玩了 100万次');
const resPlain = findWith({ containers: [plain, gameVideos] });
check(!resPlain.has(plain) && !resPlain.has(gameVideos), '普通视频架 /「游戏」视频架不误伤');

// 8. 游戏架识别不处理不在架子里的 /playables 链接（左侧栏入口由下面的 guide finder 单独处理）
check(findWith({ containers: [], links: [makeCard(null)] }).size === 0,
  '游戏架识别不误伤无架子宿主的 /playables 链接');

// 9. 嵌套同命中 → 只留最内层
const inner = makeSection('YouTube 游戏大本营 查看全部');
const outer = makeSection('YouTube 游戏大本营 查看全部 外层包裹', [inner]);
const resNested = findWith({ containers: [outer, inner] });
check(!resNested.has(outer) && resNested.has(inner), '嵌套命中只保留最内层');

// 10. 左侧栏入口：展开/迷你两种形态、链接优先、入口文案兜底（全页生效，不只首页）
const guideExpanded = makeGuideEntry({ text: '游戏大本营', link: true });
const guideMini = makeGuideEntry({ link: true });
const guideRes1 = findGuideWith({ entries: [guideExpanded, guideMini] });
check(guideRes1.has(guideExpanded) && guideRes1.has(guideMini), '展开/迷你左侧栏入口靠 /playables 链接命中');
const guideAbs = makeGuideEntry({ anchors: [makeAnchor('https://www.youtube.com/playables')] });
check(findGuideWith({ entries: [guideAbs] }).has(guideAbs), '绝对 URL 的 /playables 链接命中');
const guideText = makeGuideEntry({ text: '游戏大本营' });
const guideTextEn = makeGuideEntry({ text: 'Playables' });
const guideRes2 = findGuideWith({ entries: [guideText, guideTextEn] });
check(guideRes2.has(guideText) && guideRes2.has(guideTextEn), '无链接时靠入口文案兜底命中（简中/英文）');
const guideHome = makeGuideEntry({ text: '首页', anchors: [makeAnchor('/')] });
const guideSubs = makeGuideEntry({ text: '订阅', anchors: [makeAnchor('/feed/subscriptions')] });
const guideGaming = makeGuideEntry({ text: '游戏', anchors: [makeAnchor('/gaming')] });
const guideNearMiss = makeGuideEntry({ anchors: [makeAnchor('https://www.youtube.com/playablesXYZ')] });
const guideRes3 = findGuideWith({ entries: [guideHome, guideSubs, guideGaming, guideNearMiss] });
check(!guideRes3.has(guideHome) && !guideRes3.has(guideSubs) && !guideRes3.has(guideGaming) && !guideRes3.has(guideNearMiss),
  '普通入口与「游戏」入口、易混链接不误伤');
const guideViaLink = makeGuideEntry({});
check(findGuideWith({ entries: [], links: [makeCard(guideViaLink)] }).has(guideViaLink),
  '文档级 /playables 链接爬到左侧栏入口命中');
check(findGuideWith({ entries: [], links: [makeCard(null)] }).size === 0, '爬不到左侧栏入口的链接不误伤');

// 11. 静态：结构选择器、本次缓存失效与并入推广架隐藏都接好了
check(src.indexOf("document.querySelectorAll('a[href^=\"/playables\"]')") >= 0, '含 /playables 链接查询');
check(src.indexOf('ytd-mini-game-card-view-model,mini-game-card-view-model,[is-mini-game-card-shelf]') >= 0,
  '含 mini-game 卡片与 is-mini-game-card-shelf 查询');
check(src.indexOf('游戏大本营|遊戲角落') >= 0, '本地化标题兜底含简繁中文名');
const touchAt = src.indexOf('var TOUCH_SEL');
const touchSeg = touchAt >= 0 ? src.slice(touchAt, touchAt + 700) : '';
check(touchSeg.indexOf('mini-game-card-view-model') >= 0 && touchSeg.indexOf('[is-mini-game-card-shelf]') >= 0,
  'TOUCH_SEL 含游戏架选择器（动态注入能触发缓存失效重扫）');
check(src.split('playablesCache = null').length - 1 >= 3, 'playablesCache 在声明/清理/失效处均有重置');
check(src.indexOf('playablesCache.forEach') >= 0 && src.indexOf('findPlayablesSections()') >= 0,
  'applyShelfFilters 并入游戏架并统一隐藏');
const modAt = src.indexOf('模块N：YouTube 首页过滤（已看过');
const eligAt = modAt >= 0 ? src.indexOf('function eligible()', modAt) : -1;
check(eligAt >= 0 && src.slice(eligAt, eligAt + 200).indexOf('feed') >= 0 && src.slice(eligAt, eligAt + 200).indexOf('pathname') >= 0,
  '游戏架仅在首页/订阅页生效（/playables 专页本身不受影响）');
check(src.indexOf('ytd-guide-entry-renderer,ytd-mini-guide-entry-renderer') >= 0,
  '左侧栏入口选择器含展开/迷你两种形态');
check(touchSeg.indexOf('ytd-guide-entry-renderer') >= 0 && touchSeg.indexOf('ytd-mini-guide-entry-renderer') >= 0,
  'TOUCH_SEL 含左侧栏入口选择器（动态注入能触发缓存失效重扫）');
check(src.split('playablesGuideCache = null').length - 1 >= 3, 'playablesGuideCache 在声明/清理/失效处均有重置');
check(src.indexOf('function teardown(keepGuide)') >= 0 && src.indexOf('teardown(true)') >= 0,
  '非首页页面清理时保留左侧栏入口隐藏');
const applyAt = modAt >= 0 ? src.indexOf('function apply(force)', modAt) : -1;
const applySeg = applyAt >= 0 ? src.slice(applyAt, applyAt + 400) : '';
check(applySeg.indexOf('applyPlayablesGuideFilter();') >= 0 &&
  applySeg.indexOf('applyPlayablesGuideFilter();') < applySeg.indexOf('if (!eligible())'),
  '左侧栏入口在 eligible() 判断之前处理（所有页面生效）');

if (failures) {
  console.error('\nYouTube 首页过滤游戏大本营测试失败：' + failures + ' 项');
  process.exit(1);
}
console.log('\nYouTube 首页过滤游戏大本营测试通过：截图简中文案 / 副标题 / 英繁标题 / 结构卡片与链接 / 普通游戏视频架不误伤 / 嵌套最内层 / 左侧栏展开迷你入口 / 缓存失效');
