import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import {
  CACHE_NAME, DEFAULT_CACHE_MB, MAX_CACHE_MB, cacheBudgetMB, cacheBudgetBytes,
  playlistSegments, isMasterPlaylist, cacheSegments, cacheUsage, clearCache, segmentUrls,
} from '../pages/cache.js';

const ROOT = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'pages');
const app = await fs.readFile(path.join(ROOT, 'app.js'), 'utf8');
const html = await fs.readFile(path.join(ROOT, 'index.html'), 'utf8');
const css = await fs.readFile(path.join(ROOT, 'style.css'), 'utf8');

const keyOf = (k) => k instanceof Request ? k.url : String(k);
class FakeCache {
  constructor() { this.map = new Map(); }
  async match(k) { return this.map.get(keyOf(k)) || null; }
  async put(k, v) { this.map.set(keyOf(k), v); }
  async keys() { return [...this.map.keys()].map((k) => new Request(k)); }
  async delete(k) { this.map.delete(keyOf(k)); }
}
const cache = new FakeCache();
const fakeCaches = { open: async () => cache, delete: async (name) => { assert.equal(name, CACHE_NAME); cache.map.clear(); } };
const fetchImpl = async (url) => new Response(new Uint8Array(100), {
  status: 200, headers: { 'Content-Type': 'video/mp2t', 'Content-Length': '100' },
});

// 1. 上限可以关、可以调，最大 2000 MB；预算按 MiB 计算。
assert.equal(cacheBudgetMB(0), 0);
assert.equal(cacheBudgetMB(-5), 0);
assert.equal(cacheBudgetMB(7), 10);
assert.equal(cacheBudgetMB(300), 300);
assert.equal(cacheBudgetMB(99999), MAX_CACHE_MB);
assert.equal(cacheBudgetBytes(10), 10 * 1024 * 1024);
assert.equal(DEFAULT_CACHE_MB, 300);

// 2. 清单解析：只收分片行，相对地址按 base 转绝对；主清单认得出来。
const text = '#EXTM3U\n#EXTINF:10,\nseg1.ts\nhttps://cdn/x/seg2.ts\n#EXT-X-ENDLIST\n';
assert.deepEqual(playlistSegments(text, 'https://cdn/x/index.m3u8'),
  ['https://cdn/x/seg1.ts', 'https://cdn/x/seg2.ts']);
assert.equal(isMasterPlaylist('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\nsub.m3u8\n'), true);
assert.equal(isMasterPlaylist(text), false);

// 3. 主清单跟一跳 variant 拿到真正分片，且不无限递归。
let calls = [];
const playlists = {
  'asset:master': '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\nasset:variant\n',
  'asset:variant': '#EXTM3U\n#EXTINF:10,\nasset:s1\n#EXTINF:10,\nasset:s2\n',
};
const segs = await segmentUrls('asset:master', {
  fetchImpl: async (u) => { calls.push(u); return new Response(playlists[u] || '', { status: 200 }); },
});
assert.deepEqual(calls, ['asset:master', 'asset:variant']);
assert.deepEqual(segs, ['asset:s1', 'asset:s2']);

// 4. 按预算顺序缓存；已缓存的跳过；进度每次变化都回调。
const urls = Array.from({ length: 10 }, (_, i) => `https://cdn/s${i}.ts`);
const seen = [], progress = [];
let fetches = 0;
const out = await cacheSegments(urls, {
  cache, budget: 500, usedBytes: 0, concurrency: 1,
  fetchImpl: async (u) => { fetches++; seen.push(u); return fetchImpl(u); },
  onProgress: (p) => progress.push({ ...p }),
});
assert.equal(out.done, 5, '预算 500B、每片 100B → 只能缓存 5 片');
assert.equal(out.stopped, true);
assert.equal(out.bytes, 500);
assert.equal(fetches, 6, '第 6 片读出大小后发现超预算即停');
assert.equal(progress.at(-1).done, 5);
assert.equal(progress.at(-1).total, 10);
assert.deepEqual(seen, urls.slice(0, 6), '按集顺序缓存，不跳着抓');
assert.equal((await cacheUsage(cache)).bytes, 500);
// 并发时也绝不超预算：同步预留字节，两个 worker 不会各自算一次。
const concurrent = await cacheSegments(Array.from({ length: 8 }, (_, i) => `https://cdn/c${i}.ts`), {
  cache, budget: 700, usedBytes: 0, concurrency: 2, fetchImpl,
});
assert.ok(concurrent.bytes <= 700, `并发缓存不得超预算：${concurrent.bytes}`);
cache.map.clear();
cache.map = new Map([...Array(5)].map((_, i) => [urls[i], new Response(new Uint8Array(100), { headers: { 'Content-Length': '100' } })]));
assert.equal((await cacheUsage(cache)).bytes, 500);

// 5. 预算加大后从中断处接着缓存，已缓存分片不重复下载。
fetches = 0;
const out2 = await cacheSegments(urls, {
  cache, budget: 1000, usedBytes: 500, concurrency: 2,
  fetchImpl: async (u) => { fetches++; return fetchImpl(u); },
});
assert.equal(out2.done, 10);
assert.equal(out2.stopped, false);
assert.equal(fetches, 5, '前 5 片命中缓存不再下载');
assert.equal((await cacheUsage(cache)).bytes, 1000);
await clearCache(fakeCaches);
assert.equal((await cacheUsage(cache)).bytes, 0);

// 6. app.js 真源码：本集缓冲完 → 备好下一集计划 → 接着缓存下一集，进度可见。
const start = app.indexOf('/* ── 分片预缓冲');
const end = app.indexOf('/* 详情默认只留封面', start);
assert.ok(start > 0 && end > start, '找不到预缓冲实现');
const code = app.slice(start, end);
class El {
  constructor() { this.textContent = ''; this.style = {}; this.classList = { contains: () => false, toggle: () => {}, add: () => {}, remove: () => {} }; }
  querySelector(sel) { if (sel === '.cache-label') return (this.label ||= new El()); return null; }
}
const els = new Map();
const $ = (sel) => { if (!els.has(sel)) els.set(sel, new El()); return els.get(sel); };
const nextPlan = { item: {}, ep: { ep: 2, label: '第2集' }, best: { type: 'm3u8', url: 'https://cdn/ep2.m3u8' } };
const state = { cache: null, nextPlan: null };
const segmentOf = { 'asset:https://cdn/ep1.m3u8': ['https://cdn/ep1-1.ts', 'https://cdn/ep1-2.ts'],
  'asset:https://cdn/ep2.m3u8': ['https://cdn/ep2-1.ts', 'https://cdn/ep2-2.ts'] };
const ctx = {
  togglePlayerLines: () => {},
  togglePlayerEpisodes: () => {},
  renderSkipList: () => {},
  enforceSkipRanges: () => {},
  renderSkipTime: () => {},
  togglePlayerSkip: () => {},
  holdPlayerPanels: () => {},
  wakeControls: () => {},
  renderActivity: () => {},
  logEvent: () => {}, episodeBelongs: () => true, detailEpisodes: (it) => (it?.episodes || []), streamOwnerKey: (it, url) => `${it?.id || it?.siteId || ''}|${String(url || '')}`,
  console, URL, Response, AbortSignal, Math, Number, Object, Array, Promise, Error, JSON, String, Date,
  settings: { cacheMB: 10, playProxy: true },
  state, playCtx: { gen: 1 }, cacheToken: 1, $,
  cacheBudgetBytes, cacheSegments, cacheUsage, openCache: async () => cache,
  segmentUrls: async (u) => segmentOf[u] || [],
  assetUrl: (u) => `asset:${u}`,
  nextEpisode: () => ({ ep: 2, label: '第2集' }),
  resolveAndProbe: async () => nextPlan,
  ensureSW: async () => true,
  warmNext: (p) => { ctx.warmed = p; },
  renderCacheMeter: () => { ctx.meters = (ctx.meters || 0) + 1; },
  fetchImpl: async (u) => fetchImpl(u),
};
vm.createContext(ctx);
vm.runInContext(code, ctx, { filename: 'pages-cache-run.js' });
const realMeter = ctx.renderCacheMeter;
ctx.renderCacheMeter = () => { ctx.meters = (ctx.meters || 0) + 1; return realMeter(); };
// cacheSegments 的默认 fetchImpl 在 vm 里取不到 node 的 fetch，用包装过的版本覆盖。
ctx.cacheSegments = (u, o) => cacheSegments(u, { ...o, fetchImpl: async (x) => fetchImpl(x) });
await ctx.runSegmentCache({ item: {}, ep: { ep: 1, label: '第1集' }, best: { type: 'm3u8', url: 'https://cdn/ep1.m3u8' } }, 1, 1);
assert.equal(state.nextPlan, nextPlan, '本集缓冲完要备好下一集播放计划（片尾无缝衔接）');
assert.equal(ctx.warmed, nextPlan, '下一集片头也有即时缓冲');
assert.equal($('#btn-next-ep').classList !== undefined, true);
assert.equal(state.cache.label, '第2集');
assert.equal(state.cache.done, 2);
assert.equal(state.cache.total, 2);
assert.ok(ctx.meters > 2, '进度要随每片刷新');
for (const u of Object.values(segmentOf).flat()) assert.ok(cache.map.has(u), `分片应已缓存：${u}`);
assert.match($('#cache-meter').querySelector('.cache-label').textContent, /第2集 2\/2 片/);
assert.match($('#cache-usage').textContent, /第2集 2\/2 片/);

// 7. 界面契约：可配置上限、进度条、诊断折叠、详情精简。
assert.match(html, /id="set-cachemb"/);
assert.match(html, /id="btn-cache-clear"/);
assert.match(html, /id="cache-meter"/);
assert.match(html, /id="btn-player-diagnostics"/);
assert.match(html, /id="player-diag-view"/);
assert.match(html, /id="ep-status"/);
assert.match(css, /\.cache-bar > i/);
assert.match(css, /\.diagnostics/);
assert.match(app, /function syncDiagnostics/);
assert.match(app, /function startSegmentCache/);
assert.match(app, /本集缓冲完 → 如有下一集/);
assert.match(app, /\$\('#ep-count'\)\.textContent = `\$\{eps\.length\} 集`/);
assert.match(app, /b\.title = `\[\$\{s\.type\.toUpperCase\(\)\}\] \$\{s\.url\}`/);

console.log('Pages 分片预缓冲通过：预算可调、顺序缓存、进度可见、本集完自动接下一集、详情精简');


// ── 第二十五轮 BUG-08 / 09 防回归 ─────────────────────────────────────────
// 缺少 Content-Length 的缓存条目仍要按真实字节统计，不能记成 0。
{
  const c = new FakeCache();
  await c.put('https://cdn/no-length.ts', new Response(new Uint8Array(37),
    { status: 200, headers: { 'Content-Type': 'video/mp2t' } }));
  assert.equal((await cacheUsage(c)).bytes, 37, '无 Content-Length 时按 arrayBuffer 实际长度算');
  const c2 = new FakeCache();
  await c2.put('https://cdn/zero-length.ts', new Response(new Uint8Array(12),
    { status: 200, headers: { 'Content-Length': '0' } }));
  // 假缓存复用同一个 Response 对象，重复读会耗尽 body；真实 Cache Storage 每次 match 给新对象。
  assert.equal((await cacheUsage(c2)).bytes, 12, 'Content-Length: 0 也要回退读实际长度');
}

// 失败分片只计入 failed，不能冒充已成功缓存的 done。
{
  const c = new FakeCache();
  const urls = ['https://cdn/ok1.ts', 'https://cdn/bad.ts', 'https://cdn/ok2.ts'];
  const out = await cacheSegments(urls, {
    cache: c, budget: 10000, concurrency: 1,
    fetchImpl: async (u) => u.includes('bad') ? new Response('', { status: 500 }) : fetchImpl(u),
  });
  assert.equal(out.done, 2, '两片成功，done 只数成功');
  assert.equal(out.failed, 1);
  assert.equal(out.bytes, 200);
  assert.equal((await cacheUsage(c)).bytes, 200);
}

// BUG-08：从 50% 位置起播，跳过的片头不算已缓冲完。
{
  const seen = [];
  const realMeter = ctx.renderCacheMeter;
  ctx.renderCacheMeter = () => { seen.push(ctx.state.cache && { ...ctx.state.cache }); return realMeter(); };
  $('#video').duration = 100;
  $('#video').currentTime = 50;
  ctx.segmentUrls = async (u) => u.includes('ep1.m3u8')
    ? Array.from({ length: 6 }, (_, i) => `https://cdn/ep1-${i}.ts`) : (segmentOf[u] || []);
  ctx.state.cache = null;
  ctx.state.nextPlan = nextPlan;
  await ctx.runSegmentCache({ item: {}, ep: { ep: 1, label: '第1集' },
    best: { type: 'm3u8', url: 'https://cdn/ep1.m3u8' } }, 1, 1);
  const first = seen.filter((c) => c && c.key && c.label === '第1集' && c.done >= c.total).at(-1);
  assert.ok(first, '应看到第一集缓存收尾状态');
  assert.equal(first.complete, false, '中途续播不能标 complete=true');
  assert.match(first.note, /片头未缓存/);
  assert.equal($('#video').duration, 100);
  delete $('#video').duration;
  delete $('#video').currentTime;
  ctx.segmentUrls = async (u) => segmentOf[u] || [];
  ctx.renderCacheMeter = realMeter;
}
