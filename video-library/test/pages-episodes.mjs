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
const start = app.indexOf('// 一条线路的一集只有 1 个播放地址');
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
  togglePlayerLines: () => {},
  togglePlayerEpisodes: () => {},
  renderSkipList: () => {},
  enforceSkipRanges: () => {},
  renderSkipTime: () => {},
  togglePlayerSkip: () => {},
  holdPlayerPanels: () => {},
  wakeControls: () => {},
  renderActivity: () => {},
  logEvent: () => {}, episodeBelongs: () => true, detailEpisodes: (it) => (it?.episodes || []),
  console, URL, URLSearchParams, Date, Error, JSON, String, Number, Set, Map, Math, Promise, Object, Array,
  PROBE_CONCURRENCY: 3,
  extractStreams,
  parseSiteUrl,
  episodeSequence: (it, ep) => (it?.episodes || []).filter((e) => (e.source || '默认') === (ep?.source || '默认')),
  streamOwners: new Map(),
  streamOwnerKey: (it, url) => `${it?.id || it?.siteId || ''}|${String(url || '')}`,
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
  ctx.streamOwners.set(ctx.streamOwnerKey(item, plan.best.url), ep.href); // 模拟 play() 记下的地址归属
}

// 2b. 只有整剧播放列表、没有 iframe / 配置里的本集地址时，也要按 URL 集号取本集那一条。
const listOnlyItem = { ...item, streams: {} };
ctx.streamOwners.clear();
ctx.fetchViaProxy = async () => `<script>var play_list={"data":${JSON.stringify(playlist)}};</script>`;
for (const ep of eps) {
  const plan = await resolveAndProbe(ep, listOnlyItem);
  assert.equal(plan.best.url, epUrl(ep.ep), `只有播放列表时第${ep.ep}集也要拿到自己的地址`);
  assert.equal(plan.streams.length, 1, '不能把整剧列表当成本集的多条线路');
  ctx.streamOwners.set(ctx.streamOwnerKey(item, plan.best.url), ep.href);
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
assert.equal(item.streams[eps[2].href].v, 4, '旧缓存要换成每集一条地址的新缓存');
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
ctx.streamOwners.set(ctx.streamOwnerKey(item, epUrl(2)), eps[1].href);
ctx.fetchViaProxy = async () => playHtml(3) + `<iframe src="https://play.gqc.ink/player/ec.php?url=${epUrl(2)}"></iframe>`;
delete item.streams[eps[2].href];
const guarded = await resolveAndProbe(eps[2], item);
assert.equal(guarded.best.url, epUrl(3), '不能选回第 2 集播过的地址');
assert.ok(!guarded.streams.some((s) => s.url === epUrl(2)), '别集地址要挡在探活之前');

// 5b. 用户实测：选第 172 / 144 集却播第 1 集。播放列表写在普通脚本里，
// 没有 play_list 对象也没有 player_aaaa，绝不能拿列表第一条当本集地址。
{
  const bigEps = [144, 172].map((n) => ({ ep: n, sid: '6', source: '6', label: `第${n}集`,
    href: `${ORIGIN}/bofang/102611-6-${n}.html` }));
  const bigList = Array.from({ length: 172 }, (_, i) => `第${i + 1}集$${epUrl(i + 1)}`).join('#');
  const plainScript = (n) => `<!doctype html><html><body>
<script>var vod_play_list="${bigList}";</script>
<script>var page_label="凡人修仙传第${n}集";</script>
</body></html>`;
  const bigItem = { ...item, episodes: bigEps, streams: {} };
  ctx.streamOwners.clear();
  ctx.fetchViaProxy = async (url) => plainScript(Number(/\/bofang\/102611-6-(\d+)\.html/.exec(url)?.[1]) || 1);
  for (const ep of bigEps) {
    const out = extractStreams(plainScript(ep.ep), ep.href);
    assert.equal(out.playlist.length, 172, '普通脚本里的整剧列表也要按集号解析');
    assert.equal(out.playlist.find((x) => x.ep === ep.ep)?.url, epUrl(ep.ep));
    assert.ok(out.streams.every((x) => x.playlist), '整剧列表地址不能留在页面候选里');
    const plan = await resolveAndProbe(ep, bigItem);
    assert.equal(plan.best.url, epUrl(ep.ep), `第${ep.ep}集必须播自己的地址，不能是第 1 集`);
    assert.equal(plan.streams.length, 1);
    assert.match(plan.streams[0].source, new RegExp(`第${ep.ep}集`));
  }
  // v3 缓存里已经写错的「第 1 集地址」必须作废。
  bigItem.streams[bigEps[1].href] = { v: 3, streams: [{ url: epUrl(1), type: 'm3u8', source: '页面脚本' }], next: '' };
  const fixed = await resolveAndProbe(bigEps[1], bigItem);
  assert.equal(fixed.best.url, epUrl(172), '旧缓存里的第 1 集地址不能继续用');
  assert.equal(bigItem.streams[bigEps[1].href].v, 4);
  // 列表里没有的集号明确报错，不再退回列表第一条。
  const missing = { ep: 200, sid: '6', source: '6', label: '第200集', href: `${ORIGIN}/bofang/102611-6-200.html` };
  await assert.rejects(() => resolveAndProbe(missing, bigItem), /没解析出第200集的地址/);
  // 播放器配置写明的集号与 URL 不符 → 判串页。
  ctx.fetchViaProxy = async () => `<script>var player_aaaa={"nid":1,"link":"/bofang/102611-6-1.html","url":"${epUrl(1)}"};</script>`;
  delete bigItem.streams[bigEps[1].href];
  await assert.rejects(() => resolveAndProbe(bigEps[1], bigItem), /取到的播放页是第1集，不是第172集/);
  // 真实的 MacCMS 配置：nid=当前集数序号、link=本集播放页，nid_num 可能是总集数，
  // 不能把 206 误当集号；本集 iframe 的 url= 与列表共存时优先本集地址。
  ctx.fetchViaProxy = async () => `${plainScript(172)}
<script>var player_aaaa={"nid":172,"nid_num":206,"link":"/bofang/102611-6-172.html","url":"${epUrl(172)}","jump":"/bofang/102611-6-173.html"};</script>
<iframe src="https://play.gqc.ink/player/ec.php?url=${epUrl(172)}&jump=${encodeURIComponent(nextUrl(172))}"></iframe>`;
  delete bigItem.streams[bigEps[1].href];
  const macPlan = await resolveAndProbe(bigEps[1], bigItem);
  assert.equal(extractStreams(await ctx.fetchViaProxy(), bigEps[1].href).pageEp, 172);
  assert.equal(macPlan.best.url, epUrl(172), 'nid_num 是总集数时不能误判串页');
  // 列表里明确标成别集的地址，即使出现在 iframe 里也不能当本集地址。
  ctx.fetchViaProxy = async () => `${plainScript(172)}
<iframe src="https://play.gqc.ink/player/ec.php?url=${epUrl(1)}"></iframe>`;
  delete bigItem.streams[bigEps[1].href];
  const mismatch = await resolveAndProbe(bigEps[1], bigItem);
  assert.equal(mismatch.best.url, epUrl(172), 'iframe 里写着第 1 集地址时改按播放列表取本集');
  ctx.fetchViaProxy = async (url) => {
    const m = /\/bofang\/102611-6-(\d+)\.html/.exec(url);
    if (!m) throw Error('假上游没有 ' + url);
    return playHtml(Number(m[1]));
  };
}

// 5c. 用户实测「测试每一集都失败」：页面只有播放列表，且没有「第NN集」标签。
// 这时 MacCMS 的 nid 就是列表里的第几条，必须能按集号定位，而不是一律报「没找到该集条目」。
{
  const cases = [1, 17, 20].map((n) => ({ ep: n, sid: '6', source: '6', label: `第${n}集`,
    href: `${ORIGIN}/bofang/102611-6-${n}.html` }));
  const urls = Array.from({ length: 20 }, (_, i) => epUrl(i + 1));
  const bareHtml = `<script>var play_list_data="${urls.join('#')}";</script>`;
  const bareItem = { ...item, episodes: cases, streams: {} };
  ctx.streamOwners.clear();
  ctx.fetchViaProxy = async () => bareHtml;
  const bare = extractStreams(bareHtml, cases[1].href);
  assert.equal(bare.playlist.length, 20, '无集号标签的整剧列表也要落成条目');
  assert.ok(bare.playlist.every((x) => !x.explicit));
  assert.equal(bare.playlist[16].url, epUrl(17));
  assert.ok(bare.streams.every((x) => x.playlist), '列表地址不能留成页面候选');
  for (const ep of cases) {
    const plan = await resolveAndProbe(ep, bareItem);
    assert.equal(plan.best.url, epUrl(ep.ep), `第${ep.ep}集按列表位置取自己的地址`);
    assert.equal(plan.streams.length, 1);
    assert.match(plan.streams[0].source, new RegExp(`整剧列表第${ep.ep}条`));
  }
  // 带集号标签的多线路列表（$$$ 分隔）与 [{name,url}] 数组也能按集号取本集。
  const labelled = Array.from({ length: 20 }, (_, i) => `第${i + 1}集$${epUrl(i + 1)}`).join('#');
  const multi = `${labelled}$$$${Array.from({ length: 20 }, (_, i) => `第${i + 1}集$https://cdn2.example/ep${i + 1}/index.m3u8`).join('#')}`;
  ctx.fetchViaProxy = async () => `<script>var play_list_data="${multi}";</script>`;
  delete bareItem.streams[cases[1].href];
  const multiPlan = await resolveAndProbe(cases[1], bareItem);
  assert.equal(multiPlan.best.url, epUrl(17), '多线路里也要按集号取本集');
  const arr = Array.from({ length: 20 }, (_, i) => ({ name: `第${i + 1}集`, url: epUrl(i + 1) }));
  ctx.fetchViaProxy = async () => `<script>var list=${JSON.stringify(arr)};</script>`;
  delete bareItem.streams[cases[1].href];
  const jsonPlan = await resolveAndProbe(cases[1], bareItem);
  assert.equal(jsonPlan.best.url, epUrl(17), '结构化 [{name,url}] 列表也要按集号取本集');
  // 页面只写唯一一条地址（没有整剧列表）时，允许当「未确认」地址用。
  ctx.fetchViaProxy = async () => `<script>var playurl="${epUrl(17)}";</script>`;
  delete bareItem.streams[cases[1].href];
  const single = await resolveAndProbe(cases[1], bareItem);
  assert.equal(single.best.url, epUrl(17));
  assert.match(single.streams[0].source, /未确认 · 页面脚本|本集播放器/, '唯一地址应被认成本集或未确认地址');
  // 多条无归属候选且没有播放列表时仍要报错，但错误信息带上诊断数量。
  ctx.fetchViaProxy = async () => `<script>var a="${epUrl(1)}"; var b="${epUrl(2)}";</script>`;
  delete bareItem.streams[cases[1].href];
  await assert.rejects(() => resolveAndProbe(cases[1], bareItem), /播放列表 0 条.*页面候选 2 条/);
  ctx.fetchViaProxy = async (url) => {
    const m = /\/bofang\/102611-6-(\d+)\.html/.exec(url);
    if (!m) throw Error('假上游没有 ' + url);
    return playHtml(Number(m[1]));
  };
}

// 5d. 用户实测诊断：「播放列表 1 条/带集号 0 条/按顺序 1 条，页面候选 172 条，框架 0 个」。
// 站方把整剧 172 个地址写成普通脚本里的一整个数组，没有「第NN集$」标签也没有 # 分隔。
{
  const total = 172;
  const bigEps = Array.from({ length: total }, (_, i) => ({
    ep: i + 1, sid: '6', source: '6', label: `第${i + 1}集`,
    href: `${ORIGIN}/bofang/102611-6-${i + 1}.html`,
  }));
  const bigItem = { ...item, episodes: bigEps, streams: {} };
  const arrJson = JSON.stringify(Array.from({ length: total }, (_, i) => epUrl(i + 1)));
  const arrayHtml = `<!doctype html><html><body><script>var play_data = ${arrJson};\nvar a=1;</script></body></html>`;
  ctx.streamOwners.clear();
  ctx.fetchViaProxy = async () => arrayHtml;
  const out = extractStreams(arrayHtml, bigEps[150].href);
  assert.equal(out.playlist.length, total, '脚本地址数组要整份落成按顺序的播放列表');
  assert.ok(out.playlist.every((x) => !x.explicit));
  assert.equal(out.playlist[150].url, epUrl(151));
  assert.equal(out.streams.filter((x) => !x.playlist).length, 0, '地址数组不能留成页面候选');
  for (const n of [1, 151, 172]) {
    const plan = await resolveAndProbe(bigEps[n - 1], bigItem);
    assert.equal(plan.best.url, epUrl(n), `第${n}集要拿到数组里第${n}条地址`);
    assert.equal(plan.streams.length, 1);
    assert.match(plan.streams[0].source, new RegExp(`整剧列表第${n}条`));
  }
  // 提取器连一条列表都没认出（单行脚本）时，客户端按候选顺序 + 选集数量旁证兜底。
  const single = `<!doctype html><html><body><script>var play_data = ${arrJson};</script></body></html>`;
  ctx.fetchViaProxy = async () => single;
  const sOut = extractStreams(single, bigEps[150].href);
  assert.equal(sOut.playlist.length, 0, '单行脚本不满足列表形状，提取器不收');
  assert.ok(sOut.streams.length >= 151);
  delete bigItem.streams[bigEps[150].href];
  const fallback = await resolveAndProbe(bigEps[150], bigItem);
  assert.equal(fallback.best.url, epUrl(151), '候选顺序兜底也要取第 151 条');
  assert.match(fallback.streams[0].source, /脚本地址第151条/);
  // 候选数与选集列表对不上、又无 pageEp/jump 旁证时，不许按位置猜。
  const wrongItem = { ...item, episodes: bigEps.slice(0, 3), streams: {} };
  await assert.rejects(() => resolveAndProbe(bigEps[150], wrongItem), /没解析出第151集的地址/);
  ctx.fetchViaProxy = async (url) => {
    const m = /\/bofang\/102611-6-(\d+)\.html/.exec(url);
    if (!m) throw Error('假上游没有 ' + url);
    return playHtml(Number(m[1]));
  };
}

// 6. 客户端接线：换集先停旧画面，播放时按地址归属拦截串集。
assert.match(app, /if \(playCtx && playCtx\.ep\.href !== ep\.href\)/);
assert.match(app, /stopPlayback\(\);\s*\n\s*playCtx = null;/);
assert.match(app, /const owner = streamOwners\.get\(streamOwnerKey\(item, stream\.url\)\)/);
assert.match(app, /function streamOwnerKey/);
assert.match(app, /streamOwners\.set\(streamOwnerKey\(item, stream\.url\), ep\.href\)/);
assert.match(app, /STREAMS_CACHE_V = 4/);
assert.match(app, /整剧列表第\$\{parsed\.ep\}条/);
assert.match(app, /未确认 · 页面脚本/);
assert.match(app, /脚本地址第\$\{parsed\.ep\}条/);
assert.match(app, /\$\{passed \? '可用' : '探活失败'\}/);
assert.match(app, /b\.title = `\[\$\{s\.type\.toUpperCase\(\)\}\] \$\{s\.url\}`/);
assert.match(app, /BRIDGE_TIMEOUT = 45000/);
assert.match(app, /BRIDGE_FAST_TIMEOUT = 12000/);
assert.match(app, /kind: 'ping' \}, '\*'\)/, '桥失败后要重 ping');
assert.match(app, /代理的 403\/404 是 WAF 拦截，不是地址失效/, '404 必须给出可操作的诊断');

// 7. 抓播放页 HTML：桥单飞验证、失败立即报错不喷公共代理；同 URL 并发合并成一次。
{
  const fStart = app.indexOf('// 同一 URL 的并发');
  const fEnd = app.indexOf('function assetUrl', fStart);
  assert.ok(fStart > 0 && fEnd > fStart, '未找到 fetchViaProxy 源码');
  const pings = [];
  let bridgeCalls = 0, proxyCalls = 0, bridgeSucceedsOn = 0, delay = 0;
  const fctx = {
    logEvent: () => {}, episodeBelongs: () => true, detailEpisodes: (it) => (it?.episodes || []),
    URL, Error, String, Array, Object, Promise, AbortSignal, Map,
    BRIDGE_TAG: '__vtbBridge', BRIDGE_TIMEOUT: 45000, BRIDGE_FAST_TIMEOUT: 12000,
    BRIDGE_HOSTS: [/^(?:www\.)?gqc2\.top$/i],
    bridgeVersion: 1, bridgeWarm: false, bridgeVerifying: false, verifyFailed: null,
    htmlPending: new Map(), state: { episode: null },
    window: { postMessage: (m) => pings.push(m) },
    bridgeFetch: async () => {
      bridgeCalls++;
      if (delay) await new Promise((r) => setTimeout(r, delay));
      if (bridgeSucceedsOn && bridgeCalls === bridgeSucceedsOn) return '<!doctype html><html>播放页</html>';
      throw Error('用户脚本桥无响应');
    },
    templates: () => ['https://vtb-proxy.example/proxy?url={url}&referer={referer}', 'https://api.codetabs.com/v1/proxy?quest={url}'],
    proxyHref: (url, tpl) => tpl.replace('{url}', encodeURIComponent(url)),
    decodeBody: () => '<!doctype html><html>404</html>',
    fetch: async () => { proxyCalls++; return { ok: false, status: proxyCalls === 1 ? 403 : 404 }; },
  };
  vm.createContext(fctx);
  vm.runInContext(app.slice(fStart, fEnd), fctx, { filename: 'pages-fetch-via-proxy.js' });
  const fetchViaProxy = vm.runInContext('fetchViaProxy', fctx);
  const target = 'https://gqc2.top/bofang/102611-6-1.html';
  await assert.rejects(() => fetchViaProxy(target, 'https://gqc2.top/'), (err) => {
    assert.match(err.message, /影片站页面抓取失败/);
    assert.match(err.message, /工具箱 v3\.35\.51\+/);
    assert.match(err.message, /代理的 403\/404 是 WAF 拦截，不是地址失效/);
    assert.match(err.message, /用户脚本桥:/);
    assert.doesNotMatch(err.message, /HTTP 404/, '桥在时不该再打必被 WAF 拦的公共代理');
    return true;
  });
  assert.equal(bridgeCalls, 1, '不再重复打两次桥');
  assert.equal(pings.length, 1, '桥失败后重新 ping');
  assert.equal(pings[0].kind, 'ping');
  assert.equal(proxyCalls, 0, '桥在却失败时不回落代理模板');
  assert.ok(fctx.verifyFailed, '验证期间超时的操作要记下来，ready 后自动重试');

  // 桥恢复后直接返回页面，且同 URL 并发只走一次桥。
  bridgeCalls = 0; proxyCalls = 0; bridgeSucceedsOn = 1; delay = 20;
  const both = await Promise.all([fetchViaProxy(target, 'https://gqc2.top/'), fetchViaProxy(target, 'https://gqc2.top/')]);
  assert.deepEqual(both, ['<!doctype html><html>播放页</html>', '<!doctype html><html>播放页</html>']);
  assert.equal(bridgeCalls, 1, '同 URL 并发合并成一次');
  assert.equal(proxyCalls, 0);
  assert.equal(fctx.bridgeWarm, true, '成功后走快速超时');
}

// 6. 旧版把「这次没解析到」缓存成永久空结果；现在遇到空缓存必须重新抓一次。
{
  const href = `${ORIGIN}/bofang/102611-6-3.html`;
  const it = { ...item, streams: { [href]: { v: 4, streams: [], next: '' } } };
  let tries = 0;
  ctx.fetchViaProxy = async () => { tries++; return playHtml(3); };
  const out = await resolveEpisode(it, href);
  assert.equal(tries, 1, '空缓存不能当命中，要真的重新抓播放页');
  assert.equal(out.streams.length, 1, '这条线路其实能播');
  assert.equal(it.streams[href].streams.length, 1, '重新解出的地址才写进缓存');
}

console.log('Pages 选集身份通过：整剧播放列表不当成本集线路、每集解析出自己的地址、错页与旧缓存不串集');
