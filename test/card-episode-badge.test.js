#!/usr/bin/env node
// 模块G 列表卡片集数徽章测试：从源码抽取 latestEpFromCard / epBadgeText，
// 验证卡片更新集数解析（更新至/全N集/N集全/话）与徽章文案；「看到的集数」来自观看进度记录。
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

const latestEpFromCard = new Function('return ' + extractFunction('latestEpFromCard') + ';')();
const epBadgeText = new Function('return ' + extractFunction('epBadgeText') + ';')();

function card(text) { return { textContent: text }; }

console.log('模块G 卡片集数徽章识别测试');

// ── 最新更新集数：卡片自带信息解析 ────────────────────────────────────
check(latestEpFromCard(card('某某剧 更新至第38集')) === 38, '「更新至第38集」→ 38');
check(latestEpFromCard(card('某某剧 更新到38集 2024')) === 38, '「更新到38集」→ 38');
check(latestEpFromCard(card('某某剧 全38集')) === 38, '「全38集」→ 38');
check(latestEpFromCard(card('某某剧 共 12 集')) === 12, '「共 12 集」→ 12');
check(latestEpFromCard(card('某某剧 38集全')) === 38, '「38集全」→ 38');
check(latestEpFromCard(card('某番 更新至第12话')) === 12, '「更新至第12话」→ 12');
check(latestEpFromCard(card('某某剧 8集更新')) === 8, '「8集更新」→ 8');
check(latestEpFromCard(card('2024 HD 完结')) === 0, '只有年份/完结标记 → 0');
check(latestEpFromCard(card('某某剧 第2季 全集')) === 0, '「第2季/全集」无集数 → 0');

// 解析时剔掉徽章自身的文字，避免二次读入徽章上的「更新到第N集」
const badgeFake = { textContent: '3/38集' };
check(latestEpFromCard(card('某某剧 3/38集'), badgeFake) === 0,
  '徽章文字被剔除后不再误读为更新集数');
check(latestEpFromCard(card('更新至第30集 3/38集'), badgeFake) === 30,
  '剔除徽章后仍能读到卡片真实更新信息');
// 回归（v3.35.13）：未看过的剧徽章只有总集数「38集」，卡片原文「更新至第38集」也含「38集」；
// 只能删末尾的徽章本身，删错位置会让总数在 38→0 间横跳、标签一直闪。
const badgeTotalOnly = { textContent: '38集' };
check(latestEpFromCard(card('某某剧 更新至第38集38集'), badgeTotalOnly) === 38,
  '未看剧：删末尾徽章后仍能读到卡片更新至第38集（徽章不闪）');
check(latestEpFromCard(card('某某剧 38集全38集'), badgeTotalOnly) === 38,
  '未看剧：「38集全」+徽章「38集」→ 仍读到 38');
check(latestEpFromCard(card('某某剧 更新至第38集'), { textContent: '' }) === 38,
  '徽章为空时直接读卡片总数 38');

// ── 徽章文案 ──────────────────────────────────────────────────────────
check(epBadgeText(172, 173) === '172/173集', '两边都有 → 短写法 172/173集');
check(epBadgeText(12, 0) === '看12集', '只有观看记录 → 看12集');
check(epBadgeText(0, 38) === '38集', '只有更新信息 → 38集');
check(epBadgeText(0, 0) === '', '都没有 → 空徽章');

// ── 静态接线 ──────────────────────────────────────────────────────────
check(src.indexOf('data-vtb-ep-badge') >= 0 && src.indexOf('rec.ctrl = wrap') >= 0,
  '徽章与按钮同属一个右上角控件');
check(src.indexOf('progMap[VTB_PROGRESS.makeKey(rec.title)]') >= 0,
  '扫描时按归一化片名查观看进度');
check(src.indexOf('makeKey: PROG.makeKey') >= 0 && src.indexOf('parsePlayHref: parsePlayHref') >= 0,
  '观看进度模块对外提供 makeKey / parsePlayHref');
check(src.indexOf('fetchLatestEp(rec)') >= 0 && src.indexOf('epFetchCache') >= 0,
  '卡片无更新信息时按需取详情页最高集数（每片一次）');
check(src.indexOf("badge.textContent = text") >= 0, '徽章文案由 epBadgeText 统一生成');
check(src.indexOf('text.lastIndexOf(bt)') >= 0,
  '剔除徽章文字删最后一处而非第一处（防未看剧徽章闪烁）');
check(src.indexOf('badge.textContent !== text') >= 0,
  '徽章文字没变化时不重复写入（避免触发观察器自激扫描）');

if (failures) {
  console.error('\n卡片集数徽章测试失败：' + failures + ' 项');
  process.exit(1);
}
console.log('\n卡片集数徽章测试通过：更新集数解析 / 徽章剔除防自读 / 文案组合 / 进度接线');
