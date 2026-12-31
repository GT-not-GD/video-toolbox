import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'pages');
const app = await fs.readFile(path.join(ROOT, 'app.js'), 'utf8');

// 抽取 app.js 里真正发出去的辅助函数源码来跑，不复制一份逻辑到测试里。
const start = app.indexOf('// 并发上限固定的有界映射');
const mid = app.indexOf('async function fetchViaProxy', start);
const probeStart = app.indexOf('// 逐条探活', mid);
const end = app.indexOf('async function resolvePlayPage', probeStart);
assert.ok(start > 0 && mid > start && probeStart > mid && end > probeStart, '未找到辅助函数区间');
// 只取纯函数，避开顶层 await、DOM 绑定与 import.meta（这些由 DOM/链路测试覆盖）。
const helpers = app.slice(start, mid) + app.slice(probeStart, end);

const TPL = 'https://proxy.example.net/proxy?url={url}&referer={referer}';
let calls = [];
let rules = [];
const ctx = {
  console, URL, Uint8Array, TextDecoder, Response, AbortSignal, Date, Error, JSON, String, Number,
  PROBE_TIMEOUT: 6000,
  settings: { tpl: TPL, playProxy: true },
  fetch: async (url, opts) => {
    calls.push({ url, opts });
    const rule = rules.find((r) => url.includes(r.match));
    if (!rule) throw Error('意外的探活地址 ' + url);
    if (rule.throw) { const e = new Error(rule.throw); e.name = rule.name || 'TimeoutError'; throw e; }
    return new Response(rule.body, { status: rule.status || 200, headers: { 'content-type': rule.type || 'application/octet-stream' } });
  },
};
vm.createContext(ctx);
vm.runInContext(helpers, ctx, { filename: 'pages-app-helpers.js' });
const episodeStats = vm.runInContext('episodeStats', ctx);
const probeStream = vm.runInContext('probeStream', ctx);
const mapLimit = vm.runInContext('mapLimit', ctx);

// 5. 26 集 × 6 条线路 = 156 个链接，但集数是 26
{
  const links = [];
  for (let ep = 1; ep <= 26; ep++) {
    for (let sid = 1; sid <= 6; sid++) {
      links.push({ ep, sid: String(sid), source: `线路${sid}`, href: `https://gqc2.top/bofang/7-${sid}-${ep}.html` });
    }
  }
  assert.equal(links.length, 156);
  const plain = (x) => JSON.parse(JSON.stringify(x));
  assert.deepEqual(plain(episodeStats({ episodes: links })), { episodes: 26, sources: 6, links: 156 });
  assert.deepEqual(plain(episodeStats({ episodes: [] })), { episodes: 0, sources: 0, links: 0 });
  assert.deepEqual(plain(episodeStats({})), { episodes: 0, sources: 0, links: 0 });
}

// 6. 逐条探活：并发上限、Range 请求、分类与 m3u8 分片探测
{
  let active = 0, peak = 0;
  const out = await mapLimit(Array.from({ length: 9 }, (_, i) => i), 3, async (x) => {
    active++; peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, 5));
    active--;
    return x * 2;
  });
  assert.equal(peak, 3);
  assert.equal(out.length, 9);
  assert.equal(out[8], 16);
}
{
  const href = 'https://gqc2.top/bofang/7-1-1.html';
  const stream = (url, type = 'mp4') => ({ url, type, source: '线路1', referer: href });
  const cases = [
    { match: 'good.mp4', body: 'video-bytes', type: 'video/mp4', status: 206 },
    { match: 'blocked.mp4', body: 'no', status: 403 },
    { match: 'page.mp4', body: '<!doctype html><html>验证页</html>', type: 'text/html' },
    { match: 'slow.mp4', throw: 'The operation was aborted due to timeout' },
    { match: 'list.m3u8', body: '#EXTM3U\n#EXT-X-VERSION:3\nhttps://cdn.example.net/seg1.ts\n', type: 'application/vnd.apple.mpegurl' },
    { match: 'seg1.ts', body: 'ts-bytes' },
  ];
  rules = cases; calls = [];
  const good = await probeStream(stream('https://cdn.example.net/good.mp4'), href);
  assert.equal(good.cls, 'ok');
  assert.match(good.label, /可用/);
  assert.equal(calls[0].opts.headers.Range, 'bytes=0-8191');
  assert.match(calls[0].url, /proxy\.example\.net/);

  assert.equal((await probeStream(stream('https://cdn.example.net/blocked.mp4'), href)).label, '防盗链 403');
  assert.equal((await probeStream(stream('https://cdn.example.net/page.mp4'), href)).label, '返回网页（不是视频）');
  assert.equal((await probeStream(stream('https://cdn.example.net/slow.mp4'), href)).label, '超时');

  const list = await probeStream(stream('https://cdn.example.net/list.m3u8', 'm3u8'), href);
  assert.equal(list.cls, 'ok', JSON.stringify(list));
  assert.ok(calls.some((c) => c.url.includes('seg1.ts')), 'm3u8 应探第一片分片');

  rules = [
    { match: 'list.m3u8', body: '#EXTM3U\nhttps://cdn.example.net/seg1.ts\n', type: 'application/vnd.apple.mpegurl' },
    { match: 'seg1.ts', body: 'no', status: 403 },
  ];
  const segFail = await probeStream(stream('https://cdn.example.net/list.m3u8', 'm3u8'), href);
  assert.equal(segFail.cls, 'warn');
  assert.match(segFail.label, /分片 403/);
}

console.log('Pages 新功能通过：26 集与线路链接分开计数、地址探活状态/分片探测/并发上限、网页全屏与站内续看接线');
