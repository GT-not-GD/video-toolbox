import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

// 线路整合：把 app.js 里解析/选路那一段真源码放进 vm，用多线路假数据验证
// 「自动验证可播 → 比速度与画质 → 广告标记降优先 → 自动选最佳并整合成一条路线」。
const ROOT = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'pages');
const app = await fs.readFile(path.join(ROOT, 'app.js'), 'utf8');
const html = await fs.readFile(path.join(ROOT, 'index.html'), 'utf8');
const css = await fs.readFile(path.join(ROOT, 'style.css'), 'utf8');
const start = app.indexOf('// 解析 + 探活一次搞定');
const end = app.indexOf('// ── 事件绑定', start);
assert.ok(start > 0 && end > start, '未找到选路代码段');
const qStart = app.indexOf('function playlistQuality(');
const qEnd = app.indexOf('\n}\n', qStart) + 3;
assert.ok(qStart > 0 && qEnd > qStart, '未找到画质解析函数');
const code = app.slice(qStart, qEnd) + app.slice(start, end);

class El {
  constructor(id = '') {
    this.id = id;
    this.textContent = '';
    this.innerHTML = '';
    this.title = '';
    this.disabled = false;
    this.children = [];
    this.listeners = new Map();
    this.classes = new Set();
    this.classList = {
      add: (...c) => c.forEach((x) => this.classes.add(x)),
      remove: (...c) => c.forEach((x) => this.classes.delete(x)),
      contains: (c) => this.classes.has(c),
      toggle: (c, on) => { if (on) this.classes.add(c); else this.classes.delete(c); },
    };
  }
  setAttribute(k, v) { this[k] = v; }
  addEventListener(ev, fn) {
    if (!this.listeners.has(ev)) this.listeners.set(ev, []);
    this.listeners.get(ev).push(fn);
  }
  fire(ev, arg = {}) { for (const fn of this.listeners.get(ev) || []) fn(arg); }
  append(...nodes) { this.children.push(...nodes); }
  appendChild(n) { this.children.push(n); return n; }
  replaceChildren(...nodes) { this.children = nodes.slice(); }
  querySelectorAll() { return []; }
}
const els = new Map();
const $ = (sel) => { if (!els.has(sel)) els.set(sel, new El(sel)); return els.get(sel); };
const document = {
  addEventListener: () => {},
  createElement: () => new El('div'),
  fullscreenElement: null,
};
const storage = new Map();
const localStorage = {
  getItem: (k) => storage.get(k) ?? null,
  setItem: (k, v) => storage.set(k, String(v)),
};

// 同一集在 4 条线路上各有一个播放页；每条线路每集只给 1 个地址。
const lines = [
  { source: 'GX', ms: 220, height: 1080, bandwidth: 8000000, cls: 'ok' },
  { source: 'FB', ms: 1800, height: 480, bandwidth: 1200000, cls: 'ok' },
  { source: 'ZY', ms: 120, height: 1080, bandwidth: 9000000, cls: 'bad' }, // 探活失败
  { source: 'ZL', ms: 200, height: 2160, bandwidth: 16000000, cls: 'ok', ads: true },
];
const eps = lines.flatMap((l) => [1, 2].map((n) => ({
  ep: n, sid: l.source, source: l.source, label: `第${n}集`,
  href: `https://gqc2.top/bofang/7-${l.source}-${n}.html`,
})));
const item = { id: 'lib-7', title: '测试片', siteId: '7', episodes: eps, streams: {}, progress: { ep: 1, pos: 0, dur: 0 } };
const cfg = (source) => lines.find((l) => l.source === source);
const streamOf = (e) => ({ type: 'm3u8', source: '本集播放器', current: true,
  url: `https://cdn.example/${e.source}/ep${e.ep}/index.m3u8`, referer: e.href });

let resolveCalls = 0;
const resolvedHrefs = [];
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
  console, URL, Uint8Array, TextDecoder, Date, Error, JSON, Math, Number, Object, String, Array, Set, Map, Promise,
  setTimeout: (fn) => { fn(); return 0; }, clearTimeout: () => {}, setInterval: () => 0, clearInterval: () => {},
  document, $, localStorage,
  mapLimit: (items, _n, fn) => Promise.all(items.map(fn)),
  settings: { playProxy: true, autoLine: false },
  state: { detail: item, episode: null, source: 'GX', lineBusy: false, lineMeasureFor: '', lineMeasureAt: 0,
    lineChosenFor: '', lineChosen: '', nextPlan: null },
  store: { get: () => null },
  toast: () => {},
  esc: (x) => String(x),
  playerHint: () => {},
  renderEpisodes: () => {},
  renderPlayerEpisodes: () => {}, syncLineTestButton: () => {},
  findEpisode: (it, ref) => {
    if (ref && typeof ref === 'object') {
      return (it?.episodes || []).find((e) => e.ep === ref.ep && (!ref.source || e.source === ref.source)) || null;
    }
    return (it?.episodes || []).find((e) => e.href === ref) || null;
  },
  episodeSequence: (it, ep) => (it?.episodes || []).filter((e) => e.source === (ep?.source || 'GX')).sort((a, b) => a.ep - b.ep),
  parseSiteUrl: () => null,
  streamOwners: new Map(),
  resolveEpisode: async (_it, href) => {
    resolveCalls++;
    resolvedHrefs.push(href);
    const e = eps.find((x) => x.href === href);
    if (!e) throw Error('未知播放页');
    return { streams: [streamOf(e)], next: '' };
  },
  probeStream: async (s) => {
    const c = cfg(s.url.split('/')[3]);
    return { cls: c.cls, label: c.cls === 'ok' ? '可用' : '超时', ms: c.ms,
      height: c.height, bandwidth: c.bandwidth };
  },
  resolveAndProbe: async (ep) => ({ item, ep, streams: [streamOf(ep)], results: [{ cls: 'ok' }], best: streamOf(ep), next: '' }),
  renderStreamList: () => {},
  syncDiagnostics: () => {}, epStatus: () => {},
  play: () => {},
  stopPlayback: () => {},
  cacheToken: 0,
  mediaSource: async (s) => `asset:${s.url}`,
  probeRun: 0,
  playCtx: null,
  hintTimer: null,
  PROBE_CONCURRENCY: 3,
};
// 偏好在源码顶层 IIFE 里读 localStorage，所以要在 vm 执行前放好。
storage.set('vtb_line_prefs_v1', JSON.stringify({ '7:ZL': { ads: true }, '7:ZY': { okRate: 0.9 } }));
vm.createContext(ctx);
vm.runInContext(code, ctx, { filename: 'pages-lines.js' });
// 选路测试只关心解析/评分，不跑真实播放器；函数声明会覆盖预置 stub，这里再固定回来。
ctx.play = () => {}; ctx.stopPlayback = () => {};

// 0. 纯函数：画质线索、评分与广告惩罚。
assert.equal(JSON.stringify(ctx.playlistQuality('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080\na.m3u8')),
  JSON.stringify({ bandwidth: 8000000, height: 1080 }));
assert.equal(JSON.stringify(ctx.playlistQuality('#EXTM3U\nseg1.ts')), JSON.stringify({ bandwidth: 0, height: 0 }));
const fast = { cls: 'ok', ms: 200, height: 1080, bandwidth: 8000000 };
const slow = { cls: 'ok', ms: 3000, height: 480, bandwidth: 1000000 };
assert.ok(ctx.lineScore(fast) > ctx.lineScore(slow), '快且高清的线路评分更高');
assert.equal(ctx.lineScore({ cls: 'bad', ms: 10, height: 2160 }), -1000);
assert.ok(ctx.lineScore(fast, { ads: true }) > 0 && ctx.lineScore(fast, { ads: true }) < ctx.lineScore(fast),
  '广告只软扣分，分数仍为正、依然是可选项');
assert.ok(ctx.lineScore({ cls: 'untested' }) < ctx.lineScore(fast));

// 1. 验证所有线路：各自只取一个地址，逐条探活、量测、写偏好并排名。
const saved = () => JSON.parse(storage.get('vtb_line_prefs_v1') || '{}');
const rows = await ctx.measureLines(item, eps[0]);
assert.equal(rows.length, 4, '每条线路各一条候选');
assert.equal(ctx.state.lineTestDone, 4, '每条线路都要真的测完，进度不提前收工');
assert.equal(resolveCalls, 4, '每条线路只解析自己那一集的一个播放页');
assert.equal(rows.find((r) => r.name === 'GX').stream.url, streamOf(eps[0]).url);
assert.equal(rows.find((r) => r.name === 'ZY').cls, 'unknown', '探活超时不算坏线');
assert.ok(rows.find((r) => r.name === 'ZY').score > -1000, '一次探活抖动不把能播的线路写成解析失败');
assert.match(rows.find((r) => r.name === 'ZY').label, /本次探活未通过/);
assert.equal(rows[0].name, 'GX', '可播且快、未被标记广告的线路排第一');
assert.ok(rows.find((r) => r.name === 'ZL').score < rows.find((r) => r.name === 'GX').score,
  '广告线路排在又快又清晰的无广告线路后面，但仍可被选');
assert.equal(saved()['7:GX'].height, 1080);
assert.equal(saved()['7:GX'].okRate, 0.65, '成功率按指数滑动平均更新');
assert.equal(saved()['7:ZL'].ads, true, '手动广告标记要保留');
assert.equal(saved()['7:ZY'].okRate, 0.9, '本次没测到时不改旧成功率');
assert.ok(rows.find((r) => r.name === 'ZL').score > 0, '有广告线路不再是 -1000 硬排除');
assert.ok(rows.find((r) => r.name === 'ZL').score < rows.find((r) => r.name === 'GX').score, '有广告线路排在可播线路后面');

// 2. 自动整合：选最佳线路后把本片锁定为「一条路线」，不每集重测。
const winner = await ctx.pickBestLine(item, eps[0]);
assert.equal(winner.name, 'GX');
assert.equal(ctx.state.source, 'GX');
assert.equal(ctx.state.lineChosenFor, item.id);
assert.equal(ctx.state.lineBusy, false);
const before = resolveCalls;
ctx.settings.autoLine = true;
await ctx.loadEpisode({ ep: 2, source: 'FB' });
assert.equal(resolveCalls, before + 1, '已选好路线后只解析这一条线路的播放页');
assert.ok(resolvedHrefs.at(-1).includes('-GX-2.html'), '选集入口也强制走最佳线路 GX 的第 2 集');

// 3. 手动「标记有广告」会写盘并让下次选集重新选路。
const ranking = $('#line-ranking');
const flag = ranking.children.flatMap((r) => r.children || []).find((b) => b.textContent === '标记画面广告');
assert.ok(flag, '线路面板要有广告标记按钮');
flag.fire('click');
assert.equal(saved()['7:GX'].ads, true);
assert.equal(ctx.state.lineChosenFor, '', '新标记后下次选集要重新选路');
const re = await ctx.measureLines(item, eps[0]);
assert.ok(re[0].name !== 'GX', '标记后最佳路线换到别的线路');

// 3b. 播放器里能看到自动选的是哪条线路，广告标记文案明确是「整条线路」而非单集。
ctx.state.episode = eps[0];
ctx.state.detail = item;
ctx.playCtx = { ep: eps[0], item, number: 1 };
// 前面第 3 步已把 GX 整条线路标记为有广告，徽标要同步反映。
ctx.syncLineBadge();
assert.equal($('#player-line').textContent, '', '蓝色线路徽标已删，不再写文案');
assert.equal($('#btn-line-ads').classList.contains('on'), true);
assert.match($('#btn-line-ads').title, /整条线路/);
vm.runInContext("linePrefs['7:GX'].ads = false;", ctx);
ctx.syncLineBadge();
assert.equal($('#player-line').textContent, '');
assert.match($('#btn-line-ads').title, /整条线路/);

// 5. 源测试要合理：10 条线路全测到，更好的第 7 条胜出；有广告线路只降优先度仍是备选；
//    桥超时/空解析只算「本次没测到」，不写成解析失败、不改旧成功率。
{
  const names = Array.from({ length: 10 }, (_, i) => `L${i + 1}`);
  const quality = names.map((n, i) => ({
    name: n, cls: 'ok', ms: 2000, height: 480, bandwidth: 1200000,
    ...(n === 'L7' ? { ms: 150, height: 1080, bandwidth: 12000000 } : {}),
    ...(n === 'L9' ? { ms: 100, height: 2160, bandwidth: 20000000 } : {}),
  }));
  const qOf = (n) => quality.find((q) => q.name === n);
  const manyEps = names.map((n) => ({ ep: 1, sid: n, source: n, label: '第1集',
    href: `https://gqc2.top/bofang/8-${n}-1.html` }));
  const item2 = { id: 'lib-8', title: '测试片2', siteId: '8', episodes: manyEps, streams: {},
    progress: { ep: 1, pos: 0, dur: 0 } };
  let manyCalls = 0;
  ctx.resolveEpisode = async (_it, href) => {
    manyCalls++;
    const e = manyEps.find((x) => x.href === href);
    if (!e) throw Error('未知播放页');
    if (e.source === 'L1') throw Error('影片站页面抓取失败：工具箱 v3.35.50+ 已启用的话，正在等浏览器验证 → 用户脚本桥: 无响应');
    if (e.source === 'L2') return { streams: [], next: '' }; // 空解析不能被永久缓存
    return { streams: [{ type: 'm3u8', url: `https://cdn.example/${e.source}/ep1/index.m3u8`,
      referer: e.href, current: true }], next: '' };
  };
  ctx.probeStream = async (s) => {
    const q = qOf(s.url.split('/')[3]);
    return { cls: q.cls, label: '可用', ms: q.ms, height: q.height, bandwidth: q.bandwidth };
  };
  vm.runInContext("linePrefs['8:L9'] = { ads: true }; linePrefs['8:L1'] = { okRate: 0.8 };", ctx);
  const rows = await ctx.measureLines(item2, manyEps[0]);
  assert.equal(rows.length, 10, '10 条线路都要测，不再只测前 4 条');
  assert.equal(manyCalls, 10, '每条线路各取自己那一集的播放页');
  assert.equal(rows[0].name, 'L7', '又快又清晰、没标广告的线路排第一');
  const failed = rows.find((r) => r.name === 'L1');
  assert.equal(failed.cls, 'unknown', '桥超时不是解析失败');
  assert.match(failed.label, /本次没测到/);
  assert.ok(failed.score > -1000, '一次桥抖动不把能播的线路判成坏线');
  assert.equal(vm.runInContext("linePrefs['8:L1'].okRate", ctx), 0.8, '旧成功率保留');
  assert.match(rows.find((r) => r.name === 'L2').label, /下次自动重测/);
  assert.ok(rows.find((r) => r.name === 'L9').score > 0, '有广告线路依然是可选项');
  assert.ok(rows.find((r) => r.name === 'L9').score < rows.find((r) => r.name === 'L7').score, '有广告线路排后面');
  const winner = await ctx.pickBestLine(item2, manyEps[0]);
  assert.equal(winner.name, 'L7', '自动最佳线路绝不选有广告的那条');
  assert.equal(ctx.state.source, 'L7');
  assert.equal(ctx.guessLineEpisode(item2, manyEps[0]).source, 'L7', '起播猜测优先无广告线路');

  // 验证完成后允许重测全部线路；冷却内不重复打桥。
  ctx.state.lineBusy = false;
  ctx.state.lineMeasureFor = item2.id;
  ctx.state.lineMeasureAt = Date.now();
  const before = manyCalls;
  ctx.measureLinesInBackground(item2, manyEps[0]);
  assert.equal(manyCalls, before, '冷却内不重复测');
  ctx.state.lineMeasureFor = ''; ctx.state.lineMeasureAt = 0;
  ctx.measureLinesInBackground(item2, manyEps[0]);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(manyCalls, before + 10, '验证完成后重新测过全部线路');
  ctx.state.lineBusy = false;
}

// 6. 广告线路不是硬排除：没有能播的无广告线路时，它依然是自动可选项。
{
  const names = ['A', 'B', 'C'];
  const eps3 = names.map((s) => ({ ep: 1, sid: s, source: s, label: '第1集',
    href: `https://gqc2.top/bofang/9-${s}-1.html` }));
  const item3 = { id: 'lib-9', title: '测试片3', siteId: '9', episodes: eps3, streams: {} };
  ctx.resolveEpisode = async (_it, href) => {
    const e = eps3.find((x) => x.href === href);
    return { streams: [{ type: 'm3u8', url: `https://cdn.example/9/${e.source}/1.m3u8`,
      referer: href, current: true }], next: '' };
  };
  ctx.probeStream = async (s) => {
    const name = s.url.split('/')[4];
    return name === 'A' ? { cls: 'ok', label: '可用', ms: 200, height: 1080, bandwidth: 8000000 }
      : { cls: 'bad', label: '返回网页（不是视频）', ms: 0 };
  };
  vm.runInContext("linePrefs['9:A'] = { ads: true, okRate: 0.9 };", ctx);
  ctx.state.lineBusy = false;
  ctx.state.lineChosenFor = '';
  const ranked = await ctx.measureLines(item3, eps3[0]);
  const ad = ranked.find((r) => r.name === 'A');
  assert.equal(ad.cls, 'ok');
  assert.ok(ad.score > 0, '广告线路分数仍为正，不再是 -1000');
  assert.ok(ranked.find((r) => r.name === 'B').score < 0, '无广告但确实坏掉的线路才会垫底');
  const winner = await ctx.pickBestLine(item3, eps3[0]);
  assert.equal(winner.name, 'A', '唯一能播的线路有广告，也要能被自动选来播');
  assert.equal(ctx.state.source, 'A');
  // 全是广告线路时 guessLineEpisode 也必须给出一条，不能没有线路。
  vm.runInContext("linePrefs['9:B'] = { ads: true }; linePrefs['9:C'] = { ads: true };", ctx);
  assert.ok(ctx.guessLineEpisode(item3, eps3[0]), '全是广告线路也要能选一条起播');
}

// 4. UI 结构：按钮、面板与布局修复都在。
assert.doesNotMatch(html, /id="btn-line-test"/);
assert.match(html, /id="btn-player-line-test"/);
assert.match(html, /id="btn-line-auto"/);
assert.match(html, /id="line-ranking"/);
assert.match(app, /async function measureLines/);
assert.match(app, /function lineScore/);
assert.match(app, /ads: !ads/);
assert.match(css, /grid-auto-rows: 32px/, '播放器内选集按钮行不再被压扁');
assert.match(css, /\.player-controls input\[type="range"\] \{[^}]*padding: 0/, '音量/进度滑块不再继承全局 input 内边距');

console.log('Pages 线路整合通过：自动验证可播/速度/画质、广告降优先、自动选最佳并整合成一条路线');
