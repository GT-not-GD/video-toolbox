import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { extractStreams } from '../pages/lib/extract.js';
import { parseSiteUrl } from '../pages/lib/sites.js';

// 回归「无论点哪集都播同一集」：用站方真实形状的播放页（整剧 play_list + 本集 iframe 的
// url= 参数 + jump= 下集链接），把 app.js 的解析→缓存→探活→选线路整段真源码跑一遍。
const ROOT = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'pages');
const app = await fs.readFile(path.join(ROOT, 'app.js'), 'utf8');
const start = app.indexOf('// 只取「本页这一集」的地址');
const end = app.indexOf('function renderStreamList', start);
assert.ok(start > 0 && end > start, '未找到解析段');
const code = app.slice(start, end);

const ORIGIN = 'https://gqc2.top';
const eps = [1, 2, 3, 4].map((n) => ({
  ep: n, sid: '6', source: '6', label: `第0${n}集`,
  href: `${ORIGIN}/bofang/102611-6-${n}.html`,
}));
const epUrl = (n) => `https://svip.xgplay13.com/2025-02-15/ep${n}/index.m3u8`;
const nextUrl = (n) => `${ORIGIN}/bofang/102611-6-${n + 1}.html`;
const playlist = eps.map((e) => `第0${e.ep}集$${epUrl(e.ep)}`);

// 每一集页面都带着同一份整剧播放列表，只有 iframe / player_aaaa 的 url= 与 jump= 是本集专属。
const playHtml = (n) => `<!doctype html><html><body>
<script>var player_aaaa={"url":"https://play.gqc.ink/player/ec.php?code=xg&if=1&url=${encodeURIComponent(epUrl(n))}&auto=0&jump=${encodeURIComponent(nextUrl(n))}","from":"gqc"};</script>
<script>var play_list={"data":${JSON.stringify(playlist)}};</script>
<iframe src="https://play.gqc.ink/player/ec.php?code=xg&url=${epUrl(n)}&jump=${nextUrl(n)}"></iframe>
</body></html>`;

const item = { id: 'lib-102611', title: '凡人修仙传', episodes: eps, streams: {} };
const ctx = {
  console, URL, URLSearchParams, Date, Error, JSON, String, Number, Set, Map, Math, Promise, Object, Array,
  PROBE_CONCURRENCY: 3,
  extractStreams,
  parseSiteUrl,
  episodeSequence: (it, ep) => (it?.episodes || []).filter((e) => (e.source || '默认') === (ep?.source || '默认')),
  streamOwners: new Map(),
  state: { detail: item },
  store: { get: () => null },
  persist: () => {},
  fetchViaProxy: async (url) => {
    const m = /\/bofang\/102611-6-(\d+)\.html/.exec(url);
    if (!m) throw Error('假上游没有 ' + url);
    return playHtml(Number(m[1]));
  },
  mapLimit: (items, _n, fn) => Promise.all(items.map(fn)),
  probeStream: async () => ({ cls: 'ok', label: '可用', detail: '206' }),
};
vm.createContext(ctx);
vm.runInContext(code, ctx, { filename: 'pages-episode-resolve.js' });
const resolveAndProbe = vm.runInContext('resolveAndProbe', ctx);
const resolveEpisode = vm.runInContext('resolveEpisode', ctx);

// 1. 提取器：本集地址从 iframe / 配置里认出来，整剧播放列表被标成 playlist。
for (const ep of eps) {
  const out = extractStreams(playHtml(ep.ep), ep.href);
  assert.equal(out.current.length, 1, `第${ep.ep}集应只认出一条本集地址`);
  assert.equal(out.current[0].url, epUrl(ep.ep));
  assert.equal(out.next, nextUrl(ep.ep), '下集链接可交叉校验集号');
  assert.equal(out.streams.filter((s) => s.playlist).length, eps.length, '整剧播放列表不能被当成本集线路');
  assert.equal(out.playlist.length, eps.length, '播放列表要按集号落成条目');
  assert.equal(out.playlist.find((x) => x.ep === ep.ep).url, epUrl(ep.ep));
}

// 2. 真链路：每一集都选出自己的地址，且不带别集的地址。
const used = new Set();
for (const ep of eps) {
  const plan = await resolveAndProbe(ep, item);
  assert.ok(plan, `第${ep.ep}集应有解析计划`);
  assert.equal(plan.best.url, epUrl(ep.ep), `第${ep.ep}集必须播自己的地址`);
  assert.ok(!used.has(plan.best.url), '不同集不能落到同一条地址');
  used.add(plan.best.url);
  for (const s of plan.streams) assert.equal(s.url, epUrl(ep.ep), `第${ep.ep}集的线路里混进了别集地址`);
  assert.equal(plan.next, nextUrl(ep.ep));
  ctx.streamOwners.set(plan.best.url, ep.href); // 模拟 play() 记下的地址归属
}

// 2b. 只有整剧播放列表、没有 iframe / 配置里的本集地址时，也要按 URL 集号取本集那一条。
const listOnlyItem = { ...item, streams: {} };
ctx.streamOwners.clear();
ctx.fetchViaProxy = async () => `<script>var play_list={"data":${JSON.stringify(playlist)}};</script>`;
for (const ep of eps) {
  const plan = await resolveAndProbe(ep, listOnlyItem);
  assert.equal(plan.best.url, epUrl(ep.ep), `只有播放列表时第${ep.ep}集也要拿到自己的地址`);
  assert.equal(plan.streams.length, 1, '不能把整剧列表当成本集的多条线路');
  ctx.streamOwners.set(plan.best.url, ep.href);
}
ctx.fetchViaProxy = async (url) => {
  const m = /\/bofang\/102611-6-(\d+)\.html/.exec(url);
  if (!m) throw Error('假上游没有 ' + url);
  return playHtml(Number(m[1]));
};

// 3. 旧版缓存（没有 v=2）必须作废，否则用户浏览器里存的第 1 集地址会一直复用。
item.streams[eps[2].href] = { streams: [{ url: epUrl(1), type: 'm3u8', source: '页面脚本' }], resolvedAt: Date.now() };
const again = await resolveAndProbe(eps[2], item);
assert.equal(again.best.url, epUrl(3), '旧版缓存里存的第 1 集地址不能继续用');
assert.equal(item.streams[eps[2].href].v, 2, '旧缓存要换成带版本的新缓存');
assert.equal(item.streams[eps[2].href].streams[0].url, epUrl(3));

// 4. 桥/标签页回传错集时宁可报错：jump 指向的集号不晚于所选集。
ctx.streamOwners.clear();
ctx.fetchViaProxy = async () => playHtml(1);
delete item.streams[eps[2].href];
await assert.rejects(() => resolveAndProbe(eps[2], item), /取到的播放页不是第03集/);
assert.equal(item.streams[eps[2].href], undefined, '串页结果不能进缓存');

// 4b. 最后一集的下集链接常指向自己，不能误判成串页而把最后一集判成解析失败。
ctx.streamOwners.clear();
ctx.fetchViaProxy = async () => playHtml(3).replaceAll(nextUrl(3), eps[2].href);
const shortItem = { ...item, episodes: eps.slice(0, 3), streams: {} };
const lastPlan = await resolveAndProbe(eps[2], shortItem);
assert.equal(lastPlan.best.url, epUrl(3), '最后一集仍要拿到自己的地址');

// 5. 页面里混进上一集已播过的地址时，探活选路阶段就把它挡掉。
ctx.streamOwners.set(epUrl(2), eps[1].href);
ctx.fetchViaProxy = async () => playHtml(3) + `<iframe src="https://play.gqc.ink/player/ec.php?url=${epUrl(2)}"></iframe>`;
delete item.streams[eps[2].href];
const guarded = await resolveAndProbe(eps[2], item);
assert.equal(guarded.best.url, epUrl(3), '不能选回第 2 集播过的地址');
assert.ok(!guarded.streams.some((s) => s.url === epUrl(2)), '别集地址要挡在探活之前');

// 6. 客户端接线：换集先停旧画面，播放时按地址归属拦截串集。
assert.match(app, /if \(playCtx && playCtx\.ep\.href !== ep\.href\)/);
assert.match(app, /stopPlayback\(\);\s*\n\s*playCtx = null;/);
assert.match(app, /const owner = streamOwners\.get\(stream\.url\)/);
assert.match(app, /streamOwners\.set\(stream\.url, ep\.href\)/);
assert.match(app, /STREAMS_CACHE_V/);

console.log('Pages 选集身份通过：整剧播放列表不当成本集线路、每集解析出自己的地址、错页与旧缓存不串集');
