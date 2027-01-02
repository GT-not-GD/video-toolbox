import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startMockUpstream } from './mock-upstream.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const upstream = await startMockUpstream();
const upPort = upstream.address().port;
const appPort = 20000 + Math.floor(Math.random() * 20000);
const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vtb-e2e-'));
const base = `http://127.0.0.1:${appPort}`;

const child = spawn(process.execPath, ['server.mjs'], {
  cwd: ROOT,
  env: {
    ...process.env,
    PORT: String(appPort),
    HOST: '127.0.0.1',
    VTB_DATA_DIR: dataDir,
    VTB_ALLOW_PRIVATE: '1',
    VTB_HOST_GQC: '127.0.0.1',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let logs = '';
child.stdout.on('data', (d) => { logs += d; });
child.stderr.on('data', (d) => { logs += d; });

async function api(p, options = {}) {
  const res = await fetch(base + p, {
    ...options,
    headers: options.body ? { 'Content-Type': 'application/json' } : {},
  });
  const text = await res.text();
  let body;
  try { body = JSON.parse(text); } catch { body = text; }
  return { status: res.status, body, headers: res.headers };
}

async function waitReady() {
  for (let i = 0; i < 60; i++) {
    if (child.exitCode !== null) throw new Error(`服务提前退出：${logs}`);
    try {
      const r = await api('/api/items');
      if (r.status === 200) return;
    } catch { /* 端口还没起来 */ }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`服务启动超时：${logs}`);
}

let failed = false;
try {
  await waitReady();
  const up = `http://127.0.0.1:${upPort}`;

  const imported = await api('/api/import', { method: 'POST', body: JSON.stringify({ url: `${up}/neirong/7.html` }) });
  assert.equal(imported.status, 200, JSON.stringify(imported.body));
  assert.equal(imported.body.siteName, '共青春影院');
  assert.equal(imported.body.reason, 'created');
  assert.equal(imported.body.episodes, 2);

  const items = (await api('/api/items')).body.items;
  assert.equal(items.length, 1);
  assert.equal(items[0].title, '测试深海');
  assert.equal(items[0].meta.year, '2025');
  const id = items[0].id;
  const href = `${up}/bofang/7-1-1.html`;

  const cover = await api(`/api/cover?url=${encodeURIComponent(`${up}/cover/7.jpg`)}`);
  assert.equal(cover.status, 200);
  assert.equal(cover.headers.get('content-type'), 'image/jpeg');

  const resolved = await api('/api/resolve', { method: 'POST', body: JSON.stringify({ id, href }) });
  assert.equal(resolved.status, 200, JSON.stringify(resolved.body));
  assert.equal(resolved.body.streams.length, 1);
  const stream = resolved.body.streams[0];
  assert.equal(stream.url, `${up}/hls/1.m3u8`);

  const q = new URLSearchParams({ url: stream.url, kind: 'playlist', referer: href });
  const playlist = await api(`/api/stream?${q}`);
  assert.equal(playlist.status, 200);
  assert.match(playlist.body, /URI="\/api\/stream\?url=/);
  const segLine = playlist.body.split('\n').find((l) => l.startsWith('/api/stream') && l.includes('seg1'));
  assert.ok(segLine, `播放列表未改写分片：${playlist.body}`);
  const seg = await api(segLine);
  assert.equal(seg.status, 200);
  assert.equal(seg.headers.get('content-type'), 'video/mp2t');

  const patched = await api(`/api/items/${id}`, { method: 'PATCH',
    body: JSON.stringify({ status: 'watching', rating: 5, favorite: true, tags: ['剧情'], notes: 'e2e' }) });
  assert.equal(patched.body.item.rating, 5);
  const progress = await api(`/api/items/${id}/progress`, { method: 'POST',
    body: JSON.stringify({ ep: 1, pos: 42, dur: 600 }) });
  assert.equal(progress.body.progress.pos, 42);
  const exported = (await api('/api/export')).body;
  assert.equal(exported.items[0].progress.pos, 42);

  const list = await api('/api/import', { method: 'POST', body: JSON.stringify({ url: `${up}/vodshow/1.html`, maxPages: 2 }) });
  assert.equal(list.status, 200, JSON.stringify(list.body));
  assert.equal(list.body.pagesScanned, 2);
  assert.equal(list.body.found, 2);
  assert.equal(list.body.created, 1);
  assert.equal(list.body.merged, 1);
  assert.equal(list.body.failed.length, 0);

  // BUG-12：畸形路径与非法 URL 都要返回 400，而不是 502 或未捕获异常崩掉服务。
  const badPath = await api('/%E0%A4%A');
  assert.equal(badPath.status, 400, JSON.stringify(badPath.body));
  assert.match(JSON.stringify(badPath.body), /请求路径无效/);
  const badUrl = await api('/api/import', { method: 'POST', body: JSON.stringify({ url: 'http://[invalid' }) });
  assert.equal(badUrl.status, 400, JSON.stringify(badUrl.body));
  assert.match(JSON.stringify(badUrl.body), /URL 格式无效/);
  assert.equal((await api('/api/items')).status, 200, '畸形请求后服务仍存活');
  const restored = await api('/api/restore', { method: 'POST', body: JSON.stringify({ doc: exported }) });
  assert.equal(restored.body.items, 1);
  console.log('端到端通过：详情导入 → 选集解析 → m3u8 改写 → 分片转发 → 封面 → 进度 → 列表翻页 → 导出恢复');
} catch (err) {
  failed = true;
  console.error('端到端失败：', err.message);
  console.error(logs);
} finally {
  child.kill('SIGTERM');
  upstream.close();
  await fs.rm(dataDir, { recursive: true, force: true });
}
if (failed) process.exitCode = 1;
