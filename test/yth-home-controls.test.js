#!/usr/bin/env node
// 模块 N 首页过滤控制入口测试（静态）：
// 「显示看过的 / 显示会员专享」已从首页列表上方移到工具箱 YouTube 面板，
// 面板说明文案已缩短；首页不再插入筛选条。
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

const panelAt = src.indexOf('id="vtb-panel-youtube"');
const panelEnd = panelAt >= 0 ? src.indexOf('vtb-panel-scroll', panelAt) : -1;
const panelSeg = panelAt >= 0 && panelEnd > panelAt ? src.slice(panelAt, panelEnd) : '';

console.log('模块N 首页过滤按钮迁移测试');

// 1. 两个筛选按钮已在工具箱 YouTube 面板里
check(panelSeg.indexOf('id="vtb-yth-watched"') >= 0 && panelSeg.indexOf('data-vtb-act="yth-watched"') >= 0,
  '面板里有「显示看过的」按钮');
check(panelSeg.indexOf('id="vtb-yth-members"') >= 0 && panelSeg.indexOf('data-vtb-act="yth-members"') >= 0,
  '面板里有「显示会员专享」按钮');

// 2. 面板说明已缩短为一句话，不再带旧的长串细节
check(panelSeg.indexOf('首页自动隐藏看过的、会员专享、会员推广区和「游戏大本营」（专页除外）。') >= 0,
  '面板说明为短句');
check(panelSeg.indexOf('措辞随活动变化也能识别') < 0 && panelSeg.indexOf('列表上方两个按钮') < 0 &&
  panelSeg.indexOf('展开 / 迷你两种形态') < 0,
  '面板里不再有旧的长说明');

// 3. 首页列表上方的筛选条已拆除（不再插入 #vtb-yth-bar）
check(!/function ensureBar/.test(src) && src.indexOf('vtb-yth-bar') < 0 && src.indexOf('vtb-yth-chip') < 0,
  'ensureBar 与筛选条样式已删除');

// 4. apply() 不再等筛选条才能过滤
const modAt = src.indexOf('模块N：YouTube 首页过滤（已看过');
const applyAt = modAt >= 0 ? src.indexOf('function apply(force)', modAt) : -1;
const applySeg = applyAt >= 0 ? src.slice(applyAt, applyAt + 300) : '';
check(applyAt >= 0 && applySeg.indexOf('ensureBar') < 0, 'apply() 不再依赖筛选条');

// 5. 面板按钮点击后调用模块 N 的开关并刷新按钮状态
check(src.indexOf("a === 'yth-watched'") >= 0 && src.indexOf('VTB_YTHIDE.toggleWatched(); refreshYthUI();') >= 0,
  '点按钮 → toggleWatched → 刷新面板');
check(src.indexOf("a === 'yth-members'") >= 0 && src.indexOf('VTB_YTHIDE.toggleMembers(); refreshYthUI();') >= 0,
  '点按钮 → toggleMembers → 刷新面板');
check(src.indexOf('toggleWatched: function') >= 0 && src.indexOf('toggleMembers: function') >= 0,
  'VTB_YTHIDE 对外提供两个 toggle');

// 6. refreshYthUI 同步按钮文案/选中态，状态行只剩计数
const refAt = src.indexOf('function refreshYthUI()');
const refSeg = refAt >= 0 ? src.slice(refAt, src.indexOf('function refreshWebfsUI()', refAt)) : '';
check(refSeg.indexOf("hw ? '显示看过的' : '隐藏看过的'") >= 0 &&
  refSeg.indexOf("hm ? '显示会员专享' : '隐藏会员专享'") >= 0,
  '按钮文案随隐藏/显示状态切换');
check(refSeg.indexOf('本页：看过 ') >= 0 && refSeg.indexOf('正在显示看过的') < 0,
  '状态行已简化为本页计数');

if (failures) {
  console.error('\nYouTube 首页过滤按钮迁移测试失败：' + failures + ' 项');
  process.exit(1);
}
console.log('\nYouTube 首页过滤按钮迁移测试通过：按钮在设置面板 / 说明已缩短 / 首页筛选条已拆除 / 点击接线完整');
