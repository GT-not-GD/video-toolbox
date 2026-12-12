#!/usr/bin/env node
// 模块 N（YouTube 首页过滤）会员福利推广区识别测试：
// 从源码抽取 findMembershipPromoSections，用假 document 验证容器选择器与文案匹配。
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

let capturedSelector = '';
function findWith(sections) {
  const fakeDoc = {
    querySelectorAll: function (sel) { capturedSelector = sel; return sections; }
  };
  const factory = new Function('document', 'return ' + extractFunction('findMembershipPromoSections') + ';');
  return factory(fakeDoc)();
}

console.log('模块N 会员福利推广区识别测试');

// 1. 当前文案（截图实测：「订阅会员方案，享享更多福利」）→ 命中
const nowText = makeSection('订阅会员方案，享享更多福利 YouTube 精选 畅享会员视频、忠实粉丝专享内容 菜狗强 MYR 7');
let res = findWith([nowText]);
check(res.has(nowText), '新措辞「订阅会员方案，享享更多福利」命中');

// 2. 旧措辞 → 命中（历史兼容）
const oldText = makeSection('订阅会员方案，获得更多福利 畅享会员视频');
res = findWith([oldText]);
check(res.has(oldText), '旧措辞「订阅会员方案，获得更多福利」命中');

// 3. 另一变体 → 命中
const variant = makeSection('解锁更多会员专属福利 立即加入');
res = findWith([variant]);
check(res.has(variant), '「解锁更多会员专属福利」命中');

// 4. 英文（空白会被剥掉后匹配 unlockmore…）
const en = makeSection('Unlock more membership perks');
res = findWith([en]);
check(res.has(en), '英文 Unlock more membership perks 命中');

// 5. 普通货架 → 不命中
const plain = makeSection('最近上传 新片速递 菜狗强 石川luya 言院长');
res = findWith([plain]);
check(!res.has(plain), '普通货架不误伤');

// 6. 嵌套同命中 → 只留最内层
const inner = makeSection('订阅会员方案，享享更多福利');
const outer = makeSection('订阅会员方案，享享更多福利 外层包裹', [inner]);
res = findWith([outer, inner]);
check(!res.has(outer) && res.has(inner), '嵌套命中只保留最内层');

// 7. 静态：容器选择器与缓存失效选择器都包含改版后的宿主
const hostHits = src.split('ytd-rich-grid-row,ytd-brand-video-shelf-renderer').length - 1;
check(hostHits === 2, 'findMembershipPromoSections 与 TOUCH_SEL 均含 ytd-brand-video-shelf-renderer');
check(capturedSelector.indexOf('ytd-brand-video-shelf-renderer') >= 0 || hostHits === 2,
  '选择器覆盖品牌货架容器（改版后推广架的宿主）');
check(src.indexOf('解锁更多会员专属福利|订阅会员方案|unlockmore') >= 0, '文案正则锚定稳定前缀「订阅会员方案」');

if (failures) {
  console.error('\nYouTube 首页过滤推广区测试失败：' + failures + ' 项');
  process.exit(1);
}
console.log('\nYouTube 首页过滤推广区测试通过：新旧措辞 / 英文 / 不误伤 / 嵌套最内层 / 容器与失效选择器');
