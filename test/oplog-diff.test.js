#!/usr/bin/env node
/**
 * CORE（影片黑名单）/ UBL（搜索屏蔽规则）操作日志内核差分测试。
 *
 * 以 git 基线提交里的实现为参照，与当前工作区实现对拍：
 *   node test/oplog-diff.test.js
 *
 * 覆盖 validate（合法/非法输入的报错文案与输出键序）、append 时钟推进、
 * merge 冲突仲裁、stamp/materialize/compact/prune/newest，以及限额报错。
 * 输出键序也参与比较——云同步快照按 JSON 摘要去重，键序变化会引发无谓重传。
 */
'use strict';

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const BASE_REF = 'dcaec3f2e266f1ed020c260460bf7877863bf1ec';
const FILE = 'video-toolbox.user.js';

/* ── 提取与加载 ── */
function extract(src, startMarker, endMarker) {
  const s = src.indexOf(startMarker);
  if (s < 0) throw new Error('start marker not found: ' + startMarker);
  const e = src.indexOf(endMarker, s);
  if (e < 0) throw new Error('end marker not found: ' + endMarker);
  return src.slice(s, e);
}

function loadPair(code) {
  const ctx = vm.createContext({});
  const wrapped = code + '\n;({ CORE: CORE, UBL: UBL })';
  const result = vm.runInContext(wrapped, ctx, { timeout: 20000 });
  if (!result.CORE || !result.UBL) throw new Error('CORE/UBL extraction failed');
  return result;
}

const baseSrc = execFileSync('git', ['show', BASE_REF + ':' + FILE], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 24 });
const headSrc = fs.readFileSync(path.join(ROOT, FILE), 'utf8');

const baseStart = 'const CORE=(function(){';
const newStart = headSrc.indexOf('const OPLOG=(function(){') >= 0 ? 'const OPLOG=(function(){' : baseStart;
const END = 'const DRIVE=(function(){';

const OLD = loadPair(extract(baseSrc, baseStart, END));
const NEW = loadPair(extract(headSrc, newStart, END));

/* ── 确定性伪随机 ── */
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

let failures = 0;
function check(label, fn) {
  try {
    fn();
  } catch (e) {
    failures++;
    console.error('FAIL ' + label + ': ' + (e && e.message));
  }
}
function both(label, fnOld, fnNew) {
  let ro, rn, eo, en;
  try { ro = { ok: true, v: fnOld() }; } catch (e) { eo = e; }
  try { rn = { ok: true, v: fnNew() }; } catch (e) { en = e; }
  if (!!eo !== !!en) {
    failures++;
    console.error('FAIL ' + label + ': 一侧抛错 旧=' + (eo && eo.message) + ' 新=' + (en && en.message));
    return;
  }
  if (eo) {
    if (eo.message !== en.message) {
      failures++;
      console.error('FAIL ' + label + ': 报错文案不一致 旧="' + eo.message + '" 新="' + en.message + '"');
    }
    return;
  }
  const so = JSON.stringify(ro.v), sn = JSON.stringify(rn.v);
  if (so !== sn) {
    failures++;
    console.error('FAIL ' + label + ': 输出不一致\n  旧=' + so + '\n  新=' + sn);
  }
}

/* ── 随机数据 ── */
const rnd = mulberry32(0xc0ffee);
function pick(arr) { return arr[Math.floor(rnd() * arr.length)]; }
function actor() {
  let s = '';
  for (let i = 0; i < 32; i++) s += '0123456789abcdef'[Math.floor(rnd() * 16)];
  return s;
}
function digitId() {
  const len = 1 + Math.floor(rnd() * 32);
  let s = '';
  for (let i = 0; i < len; i++) s += Math.floor(rnd() * 10);
  return s;
}
function text(maxLen) {
  const pool = 'abcdefghij中文字符测试xyz0123456789 _-#';
  const len = Math.floor(rnd() * (maxLen + 1));
  let s = '';
  for (let i = 0; i < len; i++) s += pool[Math.floor(rnd() * pool.length)];
  return s;
}
function maybeAt() {
  const r = rnd();
  if (r < 0.4) return undefined;
  if (r < 0.8) return Math.floor(rnd() * 4102444800000);
  if (r < 0.9) return -1;
  return 1e20;
}

function coreOp() {
  const kind = rnd() < 0.5 ? 'add' : 'remove';
  const op = { actor: actor(), clock: 1 + Math.floor(rnd() * 60), id: digitId(), kind: kind, title: kind === 'remove' ? '' : text(250) };
  const at = maybeAt();
  if (at !== undefined) op.at = at;
  return op;
}
function ulbOp() {
  const kind = rnd() < 0.5 ? 'add' : 'remove';
  const op = { actor: actor(), clock: 1 + Math.floor(rnd() * 60), kind: kind, line: text(300) || 'x' };
  const at = maybeAt();
  if (at !== undefined) op.at = at;
  return op;
}
function corrupt(op) {
  const o = Object.assign({}, op);
  const r = rnd();
  if (r < 0.08) delete o[pick(Object.keys(o))];
  else if (r < 0.14) o.extra = 1;
  else if (r < 0.20) o.actor = 'nothex';
  else if (r < 0.26) o.clock = pick([0, -3, 1.5, '5']);
  else if (r < 0.32) o.kind = 'upsert';
  else if (r < 0.38 && 'id' in o) o.id = pick(['', 'abc', '1'.repeat(33), 7]);
  else if (r < 0.44 && 'title' in o) o.title = pick(['x'.repeat(201), 9, undefined]);
  else if (r < 0.50 && 'line' in o) o.line = pick(['', 'x'.repeat(301), 5]);
  else if (r < 0.56) o.at = pick([-1, 1e20, 'now', null]);
  else if (r < 0.62) { delete o.kind; o.kindx = 'add'; }
  return o;
}

/* ── 1) validate 对拍（合法 + 各类非法输入） ── */
for (let i = 0; i < 4000; i++) {
  const useCorrupt = rnd() < 0.5;
  const co = coreOp(); const uo = ulbOp();
  const c = useCorrupt ? corrupt(co) : co;
  const u = useCorrupt ? corrupt(uo) : uo;
  both('CORE.validate#' + i, () => OLD.CORE.validate(c), () => NEW.CORE.validate(c));
  both('UBL.validate#' + i, () => OLD.UBL.validate(u), () => NEW.UBL.validate(u));
}
both('CORE.validate 非对象', () => OLD.CORE.validate(null), () => NEW.CORE.validate(null));
both('UBL.validate 数组', () => OLD.UBL.validate([]), () => NEW.UBL.validate([]));
both('CORE.validate 字符串', () => OLD.CORE.validate('x'), () => NEW.CORE.validate('x'));

/* ── 2) 限额报错 ── */
const bigCore = new Array(100001).fill(coreOp());
const bigUbl = new Array(20001).fill(ulbOp());
both('CORE.merge 超限', () => OLD.CORE.merge(bigCore), () => NEW.CORE.merge(bigCore));
both('UBL.merge 超限', () => OLD.UBL.merge(bigUbl), () => NEW.UBL.merge(bigUbl));
both('CORE.merge 非数组', () => OLD.CORE.merge({}), () => NEW.CORE.merge({}));
{
  const validU = { actor: actor(), clock: 1, kind: 'add', line: 'x' }; // 固定合法首参，专测第二参
  both('UBL.merge 混入非数组', () => OLD.UBL.merge([validU], 'nope'), () => NEW.UBL.merge([validU], 'nope'));
}

/* ── 3) 冲突仲裁 ── */
function collisionPair(mk) {
  const a = mk(); const b = Object.assign({}, a);
  if ('id' in b) b.id = String(Number(b.id) + 1) || '9';
  else b.line = b.line + '#';
  if ('at' in a) delete b.at;
  return [a, b];
}
{
  const [a, b] = collisionPair(coreOp);
  both('CORE.merge 身份冲突', () => OLD.CORE.merge([a, b]), () => NEW.CORE.merge([a, b]));
}
{
  const [a, b] = collisionPair(ulbOp);
  both('UBL.merge 身份冲突', () => OLD.UBL.merge([a, b]), () => NEW.UBL.merge([a, b]));
}
/* 同键仅时间戳不同：应调和而非报错 */
{
  const a = coreOp(); const b = Object.assign({}, a); b.at = (a.at === undefined ? 1000 : a.at + 7);
  both('CORE.merge 时间戳调和', () => OLD.CORE.merge([a, b]), () => NEW.CORE.merge([a, b]));
}

/* ── 4) append / stamp / materialize / compact / prune / newest 全链路 ── */
/* at 一律给定值：undefined 会落到 Date.now()，两次调用跨毫秒会产生假失败。 */
function bothAdvance(label, advanceOld, advanceNew, setState) {
  let ro = null, rn = null, eo = null, en = null;
  try { ro = advanceOld(); } catch (e) { eo = e; }
  try { rn = advanceNew(); } catch (e) { en = e; }
  if (!!eo !== !!en) {
    failures++;
    console.error('FAIL ' + label + ': 一侧抛错 旧=' + (eo && eo.message) + ' 新=' + (en && en.message));
    return false;
  }
  if (eo && eo.message !== en.message) {
    failures++;
    console.error('FAIL ' + label + ': 报错文案不一致 旧="' + eo.message + '" 新="' + en.message + '"');
    return false;
  }
  const so = JSON.stringify(ro), sn = JSON.stringify(rn);
  if (so !== sn) {
    failures++;
    console.error('FAIL ' + label + ': 输出不一致\n  旧=' + so + '\n  新=' + sn);
    return false;
  }
  setState(ro, rn);
  return true;
}
{
  let lo = [], ln = [];
  for (let step = 0; step < 600; step++) {
    const id = digitId();
    const kind = rnd() < 0.4 ? 'remove' : 'add';
    const title = rnd() < 0.1 ? '' : text(240);
    const at = Math.floor(rnd() * 4102444800000);
    const floor = rnd() < 0.3 ? Math.floor(rnd() * 1000) : undefined;
    const actorId = actor();
    const ok = bothAdvance('CORE.append#' + step,
      () => OLD.CORE.append(lo, actorId, id, kind, title, at, floor),
      () => NEW.CORE.append(ln, actorId, id, kind, title, at, floor),
      (a, b) => { lo = a; ln = b; });
    if (!ok) break;
    if (step % 50 === 0) {
      const base = Math.floor(rnd() * 4102444800000);
      both('CORE.stamp@' + step, () => OLD.CORE.stamp(lo, base), () => NEW.CORE.stamp(ln, base));
      both('CORE.materialize@' + step, () => OLD.CORE.materialize(lo), () => NEW.CORE.materialize(ln));
      both('CORE.compact@' + step, () => OLD.CORE.compact(lo), () => NEW.CORE.compact(ln));
      both('CORE.newest@' + step, () => OLD.CORE.newest(lo), () => NEW.CORE.newest(ln));
      const cutoff = Math.floor(rnd() * 4102444800000);
      both('CORE.prune@' + step, () => OLD.CORE.prune(lo, cutoff, false), () => NEW.CORE.prune(ln, cutoff, false));
      both('CORE.prune全清@' + step, () => OLD.CORE.prune(lo, cutoff, true), () => NEW.CORE.prune(ln, cutoff, true));
      both('CORE.prune无cutoff@' + step, () => OLD.CORE.prune(lo, undefined, false), () => NEW.CORE.prune(ln, undefined, false));
      const extra = [coreOp(), coreOp()];
      both('CORE.merge多日志@' + step, () => OLD.CORE.merge(lo, extra), () => NEW.CORE.merge(ln, extra));
    }
  }
}
{
  let lo = [], ln = [];
  for (let step = 0; step < 600; step++) {
    const line = text(300) || 'rule';
    const kind = rnd() < 0.4 ? 'remove' : 'add';
    const at = Math.floor(rnd() * 4102444800000);
    const actorId = actor();
    const ok = bothAdvance('UBL.append#' + step,
      () => OLD.UBL.append(lo, actorId, kind, line, at),
      () => NEW.UBL.append(ln, actorId, kind, line, at),
      (a, b) => { lo = a; ln = b; });
    if (!ok) break;
    if (step % 50 === 0) {
      const base = Math.floor(rnd() * 4102444800000);
      both('UBL.stamp@' + step, () => OLD.UBL.stamp(lo, base), () => NEW.UBL.stamp(ln, base));
      both('UBL.materialize@' + step, () => OLD.UBL.materialize(lo), () => NEW.UBL.materialize(ln));
      both('UBL.compact@' + step, () => OLD.UBL.compact(lo), () => NEW.UBL.compact(ln));
      both('UBL.newest@' + step, () => OLD.UBL.newest(lo), () => NEW.UBL.newest(ln));
      const cutoff = Math.floor(rnd() * 4102444800000);
      both('UBL.prune@' + step, () => OLD.UBL.prune(lo, cutoff, false), () => NEW.UBL.prune(ln, cutoff, false));
      both('UBL.prune全清@' + step, () => OLD.UBL.prune(lo, cutoff, true), () => NEW.UBL.prune(ln, cutoff, true));
    }
  }
}

/* ── 5) 导出形状 ── */
check('UBL 导出 LIMIT/MAX_LINE', () => {
  if (OLD.UBL.LIMIT !== NEW.UBL.LIMIT || OLD.UBL.MAX_LINE !== NEW.UBL.MAX_LINE) {
    throw new Error('LIMIT/MAX_LINE 不一致: ' + OLD.UBL.LIMIT + '/' + OLD.UBL.MAX_LINE + ' vs ' + NEW.UBL.LIMIT + '/' + NEW.UBL.MAX_LINE);
  }
});
check('CORE 导出函数齐全', () => {
  for (const k of ['validate', 'merge', 'append', 'materialize', 'compact', 'prune', 'newest', 'stamp']) {
    if (typeof OLD.CORE[k] !== 'function' || typeof NEW.CORE[k] !== 'function') throw new Error('缺少 ' + k);
  }
});
check('UBL 导出函数齐全', () => {
  for (const k of ['validate', 'merge', 'append', 'materialize', 'compact', 'prune', 'newest', 'stamp']) {
    if (typeof OLD.UBL[k] !== 'function' || typeof NEW.UBL[k] !== 'function') throw new Error('缺少 ' + k);
  }
});

if (failures) {
  console.error('\n差分测试失败：' + failures + ' 项');
  process.exit(1);
}
console.log('差分测试通过：CORE/UBL 与基线 ' + BASE_REF.slice(0, 8) + ' 行为一致');
