#!/usr/bin/env node
// Drive 快照文件命名测试：抽取 PROG→WORKER 段真实执行 buildWorker，
// 用假 request 拦截上传，验证新建文件名带站点标签（屏蔽规则按池分站、
// 搜索规则与观看进度标「全局」），且 appProperties 池值不变（匹配只认池不认名）。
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

const start = src.indexOf('const OPLOG=(function(){'); // OPLOG/CORE/UBL/PROG/WORKER 一整段
const buildAt = src.indexOf('return {buildWorker};', start);
const end = src.indexOf('\n})();', buildAt);
check(start >= 0 && buildAt > start && end > buildAt, 'OPLOG→WORKER 段可抽取');
const SLICE = src.slice(start, end + '\n})();'.length);
check(SLICE.indexOf('function poolLabel(') >= 0, 'poolLabel 在抽取段内');

const api = new Function(SLICE + '\n; return { buildWorker: WORKER.buildWorker };')();
const SCHEMA = (SLICE.match(/const SCHEMA='([^']+)'/) || [])[1];
const RULE_SCHEMA = (SLICE.match(/const RULE_SCHEMA='([^']+)'/) || [])[1];
check(!!SCHEMA && !!RULE_SCHEMA, '取到黑名单与规则的快照 schema');

const DIGEST = 'a'.repeat(64);
const captured = [];
async function fakeRequest(opts) {
  captured.push(opts);
  return { status: 200, text: JSON.stringify({ id: 'fileABC123' }) };
}
const handler = api.buildWorker(fakeRequest, 'token-xyz', 'fold123', 'acc123', async () => DIGEST);

function lastMeta() {
  const body = String(captured[captured.length - 1].body || '');
  const name = (body.match(/"name":"([^"]+)"/) || [])[1] || '';
  const props = {};
  const pm = body.match(/"appProperties":\{([^}]*)\}/);
  if (pm) {
    pm[1].split(',').forEach(function (kv) {
      const m = kv.match(/"([^"]+)":"([^"]*)"/);
      if (m) props[m[1]] = m[2];
    });
  }
  return { name: name, props: props };
}

async function main() {
  console.log('Drive 快照文件命名测试');

  const blacklistDoc = { schema: SCHEMA, operations: [] };
  const pools = [
    [null, '共青春影院', 'v1'],
    ['ncat-v1', '网飞猫', 'ncat-v1'],
    ['didahd-v1', '嘀嗒影视', 'didahd-v1'],
    ['dyrs-v1', '电影人生', 'dyrs-v1']
  ];
  for (const [pool, label, propValue] of pools) {
    const cmd = { action: 'create', digest: DIGEST, snapshot: blacklistDoc };
    if (pool) cmd.pool = pool;
    const before = captured.length;
    await handler(cmd);
    check(captured.length === before + 1, '屏蔽规则创建发出一次上传（池 ' + propValue + '）');
    const meta = lastMeta();
    check(meta.name === '视频工具箱-屏蔽规则-' + label + '-' + DIGEST.slice(0, 12) + '.json',
      '屏蔽规则文件名带「' + label + '」（实际：' + meta.name + '）');
    check(meta.props.vtbSnapshot === propValue && meta.props.vtbDigest === DIGEST,
      '屏蔽规则 appProperties 池仍为 ' + propValue);
  }

  await handler({ action: 'rulesCreate', digest: DIGEST, snapshot: { schema: RULE_SCHEMA, operations: [] } });
  let meta = lastMeta();
  check(meta.name === '视频工具箱-搜索屏蔽规则-全局-' + DIGEST.slice(0, 12) + '.json',
    '搜索屏蔽规则文件名标全局（实际：' + meta.name + '）');
  check(meta.props.vtbUbl === 'v1', '搜索规则池仍为 v1');

  await handler({
    action: 'progressCreate', digest: DIGEST,
    snapshot: { schema: 'vtb-progress-snapshot-v1', entries: [], cleared: [] }
  });
  meta = lastMeta();
  check(meta.name === '视频工具箱-观看进度-全局-' + DIGEST.slice(0, 12) + '.json',
    '观看进度文件名标全局（实际：' + meta.name + '）');
  check(meta.props.vtbProgress === 'v1', '观看进度池仍为 v1');

  if (failures) {
    console.error('\nDrive 快照文件命名测试失败：' + failures + ' 项');
    process.exit(1);
  }
  console.log('\nDrive 快照文件命名测试通过：屏蔽规则带站点标签 / 搜索规则与观看进度标全局 / 池匹配不变');
  process.exit(0);
}

main().catch(function (e) {
  console.error('测试异常：', e);
  process.exit(1);
});
