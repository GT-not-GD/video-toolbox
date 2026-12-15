#!/usr/bin/env node
// 跨站观看进度纯逻辑测试：直接抽取用户脚本中的 PROG 内核。
'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const src = fs.readFileSync(path.join(__dirname, '..', 'video-toolbox.user.js'), 'utf8');
const start = src.indexOf('const PROG=(function(){');
const end = src.indexOf('\n})();', start);
assert(start >= 0 && end > start, 'PROG kernel exists');
const prog = new Function(src.slice(start, end + '\n})();'.length) + '; return PROG;')();

const entry = (overrides = {}) => Object.assign({
  key: '三体', title: '三体', ep: 2, pos: 120, dur: 2400,
  site: 'gqc', siteId: '123', updatedAt: 1000
}, overrides);
let checks = 0;
function test(name, fn) {
  fn(); checks++;
  console.log(`  ✓ ${name}`);
}

console.log('跨站观看进度核心测试');
test('片名去除站点、画质与集数后缀，且不同站标题可归一匹配', () => {
  assert.strictEqual(prog.cleanTitle('三体 - 网飞猫 高清 第12集'), '三体');
  assert.strictEqual(prog.makeKey('三体 第12集'), prog.makeKey('三体'));
  assert.strictEqual(prog.makeKey('오징어 게임'), '오징어게임');
});
test('电影人生 p 参数从零开始，正确转换为可见集数', () => {
  assert.strictEqual(prog.episodeFromIndex('0'), 1);
  assert.strictEqual(prog.episodeFromIndex('2'), 3);
  assert.strictEqual(prog.episodeFromIndex(null), 1);
  assert.strictEqual(prog.episodeFromIndex('not-a-number'), 1);
});
test('播放器不暴露播放时间时，集数记录允许位置为零', () => {
  assert.strictEqual(prog.validateEntry(entry({ pos: 0, dur: 0 })).pos, 0);
});
test('同一标题的更新按更新时间覆盖', () => {
  const merged = prog.mergeSnapshot(
    { schema: 'vtb-progress-snapshot-v1', entries: [entry()], cleared: [] },
    { schema: 'vtb-progress-snapshot-v1', entries: [entry({ site: 'dyrs', siteId: '456', ep: 3, updatedAt: 2000 })], cleared: [] }
  );
  assert.strictEqual(merged.entries.length, 1);
  assert.strictEqual(merged.entries[0].ep, 3);
  assert.strictEqual(merged.entries[0].site, 'dyrs');
});
test('冲突更新时间相同时确定性地选择较高集数与位置', () => {
  const merged = prog.mergeSnapshot(
    { schema: 'vtb-progress-snapshot-v1', entries: [entry({ ep: 4, pos: 50 })], cleared: [] },
    { schema: 'vtb-progress-snapshot-v1', entries: [entry({ ep: 5, pos: 20 })], cleared: [] }
  );
  assert.strictEqual(merged.entries[0].ep, 5);
});
test('清除墓碑阻止旧快照让进度复活', () => {
  const removed = prog.removeKey({ schema: 'vtb-progress-snapshot-v1', entries: [entry()], cleared: [] }, '三体', 2000);
  const merged = prog.mergeSnapshot(removed, { schema: 'vtb-progress-snapshot-v1', entries: [entry({ updatedAt: 1000 })], cleared: [] });
  assert.strictEqual(merged.entries.length, 0);
  assert.strictEqual(merged.cleared.length, 1);
});
test('清除全部可容纳最大活动记录数的墓碑', () => {
  const entries = Array.from({ length: 1500 }, (_, i) => entry({
    key: `片名${i}`, title: `片名${i}`, siteId: String(i + 1), updatedAt: i + 1
  }));
  const doc = prog.mergeSnapshot({ schema: 'vtb-progress-snapshot-v1', entries, cleared: [] });
  const cleared = doc.entries.map(e => ({ key: e.key, updatedAt: 5000 }));
  const after = prog.mergeSnapshot(doc, { schema: 'vtb-progress-snapshot-v1', entries: [], cleared });
  assert.strictEqual(after.entries.length, 0);
  assert.strictEqual(after.cleared.length, 1500);
});
test('快照导入要求合法 schema、字段和站点编号', () => {
  assert.throws(() => prog.validateSnapshot({ schema: 'wrong', entries: [], cleared: [] }));
  assert.throws(() => prog.validateSnapshot({ schema: 'vtb-progress-snapshot-v1', entries: [entry({ site: 'unknown' })], cleared: [] }));
  assert.throws(() => prog.validateSnapshot({ schema: 'vtb-progress-snapshot-v1', entries: [entry({ extra: true })], cleared: [] }));
});
test('清除不会移除不同于匹配标题的记录', () => {
  const next = prog.upsert(prog.empty(), entry());
  const removed = prog.removeKey(next, '另一部片', 2000);
  assert.strictEqual(removed.entries.length, 1);
});
test('播放中自动保存且离开不弹窗拦截，手动按钮留在工具箱面板', () => {
  const moduleStart = src.indexOf('/* ═══════════ 模块P');
  const moduleEnd = src.indexOf('/* ═══════════ 模块H', moduleStart);
  const module = src.slice(moduleStart, moduleEnd);
  assert(module.includes('function recordCurrent()'));
  assert(module.includes("addEventListener('pagehide'"));
  assert(module.includes("addEventListener('timeupdate'"));
  assert(module.includes("addEventListener('pause'"));
  assert(module.includes('pos: 0, dur: 0'));
  assert(!module.includes("addEventListener('beforeunload'"));
  assert(src.includes('data-vtb-act="prog-record-current"'));
  assert(!src.includes("id = 'vtb-progress-record'"));
});

console.log(`通过 ${checks} 项跨站进度测试`);
