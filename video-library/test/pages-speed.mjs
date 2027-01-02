import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

// 起播关键路径：自动线路开启时不等整轮测速，也不等公共代理上的严格分片探活。
const ROOT = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'pages');
const app = await fs.readFile(path.join(ROOT, 'app.js'), 'utf8');
const html = await fs.readFile(path.join(ROOT, 'index.html'), 'utf8');
const start = app.indexOf('// 起播优先：自动线路不再等');
const end = app.indexOf('function playerHint', start);
assert.ok(start > 0 && end > start, '未找到起播段');
const code = app.slice(start, end);

class El {
  constructor() { this.textContent = ''; this.innerHTML = ''; this.title = ''; this.children = []; }
  classList = { add() {}, remove() {}, toggle() {}, contains: () => false };
  replaceChildren() {}
  append(...n) { this.children.push(...n); }
  addEventListener() {}
  querySelector() { return null; }
}
const els = new Map();
const $ = (s) => { if (!els.has(s)) els.set(s, new El()); return els.get(s); };
const lines = [
  { ep: 1, source: 'GX', href: 'https://gqc2.top/bofang/7-GX-1.html', label: '第1集' },
  { ep: 1, source: 'FB', href: 'https://gqc2.top/bofang/7-FB-1.html', label: '第1集' },
];
const item = { id: 'lib-7', title: '测试片', episodes: lines };
const ADS_PENALTY = 35;
const linePrefs = { '7:GX': { ads: true }, '7:FB': { okRate: 0.9, ms: 120 } };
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
  isTransientLineError: (e) => /超时|无响应|验证/.test(String(e?.message || e)), pendingEpisodeRetry: null,
  console, Error, String, Number, Object, Array, Math, Promise, Date, JSON,
  document: { createElement: () => new El() }, $,
  settings: { autoLine: true },
  state: { detail: item, episode: null, source: 'GX', lineBusy: false, lineMeasureFor: '', lineChosenFor: '' },
  linePrefs, lineKey: (_it, ep) => `7:${ep?.source || '默认'}`,
  ADS_PENALTY,
  toast: () => {}, playerHint: () => {}, renderEpisodes: () => {}, renderPlayerEpisodes: () => {},
  syncLineBadge: () => {}, syncDiagnostics: () => {}, epStatus: () => {}, renderStreamList: () => {},
  esc: (x) => String(x), stopPlayback: () => {}, probeRun: 0, playCtx: null,
  findEpisode: (it, ref) => (it?.episodes || []).find((e) => e.href === ref?.href || (ref?.ep === e.ep && (!ref.source || ref.source === e.source))) || null,
  measureLines: () => new Promise(() => {}), // 后台测速故意永不完成，起播不能被它挡住
};
let probeOpts = null, played = null, probes = 0;
ctx.resolveAndProbe = async (ep, _item, opts = {}) => {
  probeOpts = opts;
  probes++;
  const stream = { url: `https://cdn/${ep.source}/1.m3u8`, type: 'm3u8', source: ep.source };
  return { item, ep, streams: [stream], results: [{ cls: 'untested' }], best: stream, next: '' };
};
ctx.play = (...a) => { played = a; };
vm.createContext(ctx);
vm.runInContext(code, ctx, { filename: 'pages-speed.js' });

// 1. 已有评分挑线路：跳过整线标记有广告的 GX，直接选 FB。
assert.equal(ctx.guessLineEpisode(item, lines[0]).source, 'FB');

// 2. 选集立刻起播：后台测速挂着也不阻塞，且关键路径不做严格分片探活。
await Promise.race([
  ctx.loadEpisode(lines[0]),
  new Promise((_, rej) => setTimeout(() => rej(Error('起播被后台测速阻塞')), 500)),
]);
assert.equal(probes, 1);
assert.equal(probeOpts.probe, false, '起播只做串集身份校验，不做会在代理上卡住的探活');
assert.ok(played, '要立刻调用 play()');
assert.equal(played[1].source, 'FB');
assert.equal(ctx.state.lineBusy, true, '测速仍在后台跑');
assert.equal(ctx.state.lineMeasureFor, item.id);

// 2b. 验证期间点集失败要登记自动重试，不用用户连点几次。
ctx.state.lineMeasureFor = ''; ctx.state.lineMeasureAt = 0;
ctx.resolveAndProbe = async () => { throw Error('影片站页面抓取失败：用户脚本桥无响应'); };
await ctx.loadEpisode(lines[1]);
assert.ok(ctx.pendingEpisodeRetry, '点一次失败后登记自动重试');
assert.equal(ctx.pendingEpisodeRetry.ep, lines[1]);

// 3. 手动「整合线路」仍走完整的 pickBestLine，但不在起播关键路径上。
assert.match(app, /btn-player-line-test'\)\.addEventListener\('click', async \(\) =>/);
assert.match(app, /await pickBestLine\(item, ep\)/);
assert.match(app, /\{ probe: false \}/);
assert.match(app, /BRIDGE_FAST_TIMEOUT = 12000/);
assert.match(app, /setTimeout\(\(\) => cloudSync\(\), 4000\)/);
assert.match(html, /id="btn-player-line-test"/);

console.log('Pages 快起播通过：不等全量测速、跳过关键路径探活、同域名验证单飞、云端同步让路');
