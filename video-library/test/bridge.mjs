import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const USERSCRIPT = path.join(ROOT, '..', 'video-toolbox.user.js');
const source = await fs.readFile(USERSCRIPT, 'utf8');
const app = await fs.readFile(path.join(ROOT, 'pages', 'app.js'), 'utf8');

// 抽出发给用户的那一份模块 Q 源码来测，不测复制品。
const start = source.indexOf('/* ═══════════ 模块Q');
const end = source.indexOf("try { console.log('[视频工具箱] 已加载", start);
assert.ok(start > 0 && end > start, '未找到模块 Q');
const bridgeCode = source.slice(start, end);

assert.match(source, /^\/\/ @version\s+3\.35\.51$/m);
assert.match(source, /^\/\/ @connect\s+\*$/m);
assert.match(source, /: '3\.35\.51';/);
assert.match(source, /function closeNow\(/);
assert.doesNotMatch(source, /countdownClose/);
assert.match(bridgeCode, /var TAG = '__vtbBridge'/);
assert.match(app, /const BRIDGE_TAG = '__vtbBridge'/);
assert.match(app, /kind: 'req'/);
assert.match(app, /kind: 'ping'/);
assert.match(bridgeCode, /kind: 'syncres'/);
assert.match(bridgeCode, /action: 'libList'/);
assert.match(app, /kind: 'sync', id, action/);
// 七项改动在真实源码里都要落地
assert.match(bridgeCode, /GM_openInTab\(u\.href/);
assert.match(bridgeCode, /respond\(dom, 200, 'dom'\)/);
assert.match(bridgeCode, /async function syncBlock/);
assert.match(bridgeCode, /async function syncProgress/);
assert.match(bridgeCode, /VTB_BLACKLIST\.syncNow/);
assert.match(bridgeCode, /if \(!htmlLike\(t\)\) return null;/);
assert.match(bridgeCode, /var AUTOTAB_VERIFY_MS = 45000;/);
assert.match(bridgeCode, /function pageReady\(\)/);
assert.match(bridgeCode, /function drainJobs\(\)/);
assert.match(bridgeCode, /function attempt\(\)/);
assert.match(bridgeCode, /var AUTOTAB_GAP = 5000;/);
assert.match(bridgeCode, /function closeTab\(\)/);
assert.match(bridgeCode, /var KEEPALIVE_IDLE_MS = 4000;/);
assert.match(bridgeCode, /var KEEPALIVE_MAX_MS = 180000;/);
assert.match(bridgeCode, /function jobsPending\(\)/);
assert.match(bridgeCode, /function holdTabUntilQuiet\(/);
assert.match(bridgeCode, /holdTabUntilQuiet\(closeTab\)/);
assert.match(bridgeCode, /inFlight\+\+/);
assert.match(bridgeCode, /phase: 'verifying'/);
assert.match(bridgeCode, /phase: 'ready'/);
assert.match(bridgeCode, /phase: 'failed'/);
assert.match(bridgeCode, /post\(\{ kind: 'status', phase: 'ready', origin: u\.origin \}\)/);
assert.match(bridgeCode, /function verifyOnce\(/);
assert.match(bridgeCode, /var warmups = \{\}/);
assert.match(app, /async function openContinue/);
assert.match(app, /function episodeStats/);
assert.match(app, /async function probeStream/);
assert.match(app, /function toggleCinema/);
assert.match(app, /syncMessage\('block'/);
assert.match(app, /syncMessage\('progress'/);
// 第二十五轮 BUG 修复：真源码里必须保留这些防回归标记
assert.match(bridgeCode, /JSON\.parse\(local\)/);
assert.match(bridgeCode, /var runningJobs = Object\.create\(null\)/);
assert.match(bridgeCode, /delete runningJobs\[id\]/);
assert.match(bridgeCode, /var QUEUE_LIMIT = 50/);
assert.match(bridgeCode, /if \(!Array\.isArray\(files\)\) return \{ id: created\.id/);
assert.match(bridgeCode, /win\.postMessage\(out, origin \|\| '\*'\)/);
assert.match(bridgeCode, /HTTP 200：返回了验证页或非 HTML 内容/);
assert.match(bridgeCode, /已更新到 v' \+ VTB_VERSION/);
assert.doesNotMatch(bridgeCode, /v3\.35\.50/);
assert.match(bridgeCode, /slice\(1 - QUEUE_LIMIT\)/);

const HTML = `<!doctype html><html><body>${'<a href="/neirong/102611.html">凡人修仙传</a>'.repeat(8)}</body></html>`;

class Harness {
  constructor() {
    this.store = new Map();
    this.listeners = new Map();
    this.next = 0;
    this.opened = [];
    this.closed = [];
    this.onOpen = null;
    this.wakeups = { blacklist: 0, progress: 0 };
  }

  gmSet(k, v) {
    this.store.set(k, v);
    for (const [id, l] of [...this.listeners]) {
      if (l.key === k) l.fn(k, undefined, v, true);
    }
  }

  tab({ host, pathname, site, gmXhr, html = HTML, fetchImpl = null, sync = null }) {
    const posted = [];
    const handlers = {};
    const win = {
      location: { hostname: host, pathname, href: `https://${host}${pathname}`, origin: `https://${host}` },
      postMessage: (m) => posted.push(m),
      addEventListener: (type, fn) => { (handlers[type] || (handlers[type] = [])).push(fn); },
      fetch: fetchImpl || (async () => ({ ok: true, status: 200, text: async () => html })),
    };
    win.top = win;
    const h = this;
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
      win, host, VTB_SITE: site,
      document: { documentElement: { outerHTML: html } },
      URL, console, setTimeout, clearTimeout, setInterval: () => 0,
      crypto: webcrypto, TextEncoder,
      gmGet: (k, d) => (h.store.has(k) ? h.store.get(k) : d),
      gmSet: (k, v) => h.gmSet(k, v),
      GM_deleteValue: (k) => h.store.delete(k),
      GM_addValueChangeListener: (key, fn) => {
        const id = ++h.next;
        h.listeners.set(id, { key, fn });
        return id;
      },
      GM_removeValueChangeListener: (id) => h.listeners.delete(id),
      GM_openInTab: (url) => {
        h.opened.push(url);
        if (h.onOpen) h.onOpen(url);
        return { close: () => h.closed.push(url) };
      },
      VTB_BLACKLIST: { syncNow: async () => { h.wakeups.blacklist++; return true; } },
      VTB_PROGRESS: { syncNow: async () => { h.wakeups.progress++; return true; } },
      GM_xmlhttpRequest: gmXhr,
      ...(sync || {}),
    };
    vm.createContext(ctx);
    vm.runInContext(bridgeCode, ctx, { filename: 'module-Q.js' });
    return { win, posted, handlers, document: ctx.document };
  }

  send(tab, data) {
    for (const fn of tab.handlers.message || []) fn({ data, source: tab.win, origin: `https://${tab.win.location.hostname}` });
  }

  async waitFor(fn, ms = 2000) {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      if (fn()) return;
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.fail('等待桥响应超时');
  }
}

// 场景一：Pages 页 + GM_xmlhttpRequest 直接成功
{
  const h = new Harness();
  const gmXhr = (o) => o.onload({ status: 200, responseText: HTML });
  const tab = h.tab({ host: 'gt-not-gd.github.io', pathname: '/video-toolbox/video-library/pages/', site: null, gmXhr });
  assert.ok(tab.posted.some((m) => m.__vtbBridge === 1 && m.kind === 'pong' && m.version === 1));
  h.send(tab, { __vtbBridge: 1, kind: 'req', id: 'a1', url: 'https://gqc2.top/vodshow/dongman--hits---------.html', referer: 'https://gqc2.top/' });
  await h.waitFor(() => tab.posted.some((m) => m.kind === 'res'));
  const res = tab.posted.find((m) => m.kind === 'res');
  assert.equal(res.id, 'a1');
  assert.equal(res.ok, true);
  assert.match(res.text, /\/neirong\/102611\.html/);
}

// 场景一之二：GM 200 但返回 Cloudflare 验证页 → 不能当播放页 HTML，交给同站标签页接力
{
  const h = new Harness();
  const challenge = '<!doctype html><html><head><title>Just a moment...</title></head><body>'
    + 'checking your browser cdn-cgi/challenge ' + 'x'.repeat(200) + '</body></html>';
  const gmXhr = (o) => o.onload({ status: 200, responseText: challenge });
  h.tab({ host: 'gqc2.top', pathname: '/', site: 'gqc', gmXhr });
  const pages = h.tab({ host: 'gt-not-gd.github.io', pathname: '/video-toolbox/video-library/pages/', site: null, gmXhr });
  h.send(pages, { __vtbBridge: 1, kind: 'req', id: 'a2', url: 'https://gqc2.top/bofang/102611-6-1.html' });
  await h.waitFor(() => pages.posted.some((m) => m.kind === 'res' && m.id === 'a2'));
  const res = pages.posted.find((m) => m.kind === 'res' && m.id === 'a2');
  assert.equal(res.ok, true, res.error);
  assert.match(res.text, /neirong/);
  assert.doesNotMatch(res.text, /Just a moment/);
}

// 场景二：GM 403 → 同站标签页接力（页面自己的 fetch，带 cookie）
{
  const h = new Harness();
  const gmXhr = (o) => o.onload({ status: 403, responseText: 'blocked' });
  const siteTab = h.tab({ host: 'gqc2.top', pathname: '/', site: 'gqc' });
  const pages = h.tab({ host: 'gt-not-gd.github.io', pathname: '/video-toolbox/video-library/pages/', site: null, gmXhr });
  assert.ok(h.store.has('vtb_bridge_peer_https://gqc2.top'), '同站标签页未写心跳');
  h.send(pages, { __vtbBridge: 1, kind: 'req', id: 'b2', url: 'https://gqc2.top/vodshow/dongman--hits---------.html' });
  await h.waitFor(() => pages.posted.some((m) => m.kind === 'res'));
  const res = pages.posted.find((m) => m.kind === 'res');
  assert.equal(res.ok, true, res.error);
  assert.match(res.text, /neirong/);
  assert.equal(h.store.size >= 1, true);
  assert.ok(siteTab.win.location.origin === 'https://gqc2.top');
}

// 场景二之二：标签页正停在目标页且 fetch 被 WAF 挡 → 直接回传已有 DOM，不再发会被拦的 XHR
{
  const h = new Harness();
  const gmXhr = (o) => o.onload({ status: 403, responseText: 'blocked' });
  const listPath = '/vodshow/dongman--hits---------.html';
  let fetches = 0;
  h.tab({
    host: 'gqc2.top', pathname: listPath, site: 'gqc',
    fetchImpl: async () => { fetches++; throw Error('HTTP 403'); },
    gmXhr,
  });
  const pages = h.tab({ host: 'gt-not-gd.github.io', pathname: '/video-toolbox/video-library/pages/', site: null, gmXhr });
  h.send(pages, { __vtbBridge: 1, kind: 'req', id: 'b3', url: `https://gqc2.top${listPath}` });
  await h.waitFor(() => pages.posted.some((m) => m.kind === 'res' && m.id === 'b3'));
  const res = pages.posted.find((m) => m.kind === 'res' && m.id === 'b3');
  assert.equal(res.ok, true, res.error);
  assert.match(res.text, /neirong/);
  assert.equal(fetches, 0, 'DOM 回传不该再发页面 fetch');
  const job = [...h.store.entries()].filter(([k]) => k.startsWith('vtb_bridge_job_'));
  assert.equal(job.length, 0, '任务键应已清理');
}

// 场景二之三：没有同站标签页 → 后台开真实标签页完成浏览器验证，等心跳后取 DOM
{
  const h = new Harness();
  const gmXhr = (o) => o.onload({ status: 403, responseText: 'blocked' });
  const listPath = '/vodshow/dongman--hits---------.html';
  h.onOpen = (url) => {
    assert.equal(url, `https://gqc2.top${listPath}`);
    h.tab({ host: 'gqc2.top', pathname: listPath, site: 'gqc', gmXhr,
      fetchImpl: async () => { throw Error('HTTP 403'); } });
  };
  const pages = h.tab({ host: 'gt-not-gd.github.io', pathname: '/video-toolbox/video-library/pages/', site: null, gmXhr });
  h.send(pages, { __vtbBridge: 1, kind: 'req', id: 'b4', url: `https://gqc2.top${listPath}` });
  await h.waitFor(() => pages.posted.some((m) => m.kind === 'res' && m.id === 'b4'), 4000);
  const res = pages.posted.find((m) => m.kind === 'res' && m.id === 'b4');
  assert.equal(res.ok, true, res.error);
  assert.match(res.text, /neirong/);
  assert.equal(h.opened.length, 1);
  await h.waitFor(() => h.closed.length === 1, 9000);
  assert.deepEqual(h.closed, [`https://gqc2.top${listPath}`], '验证通过后（安静下来）自动关掉自己开的后台标签页');
  const phases = pages.posted.filter((m) => m.kind === 'status').map((m) => m.phase);
  assert.deepEqual(phases, ['verifying', 'ready'], '验证开始与完成都要通知页面，好自动重试');
}

// 场景二之四：Cloudflare 验证页还没过验证时不写心跳、不接任务，更不能提前关掉标签页；
// 等浏览器自己验证完、站点 DOM 出现后才回传内容并关标签页（修「太快关了，还没验证好」）。
{
  const h = new Harness();
  const gmXhr = (o) => o.onload({ status: 403, responseText: 'blocked' });
  const listPath = '/vodshow/dongman--hits---------.html';
  const challenge = '<!doctype html><html><head><title>Just a moment...</title></head><body>'
    + 'checking your browser cdn-cgi/challenge ' + 'x'.repeat(200) + '</body></html>';
  let verifyTab = null;
  h.onOpen = (url) => {
    assert.equal(url, `https://gqc2.top${listPath}`);
    verifyTab = h.tab({ host: 'gqc2.top', pathname: listPath, site: 'gqc', gmXhr,
      html: challenge, fetchImpl: async () => { throw Error('HTTP 403'); } });
  };
  const pages = h.tab({ host: 'gt-not-gd.github.io', pathname: '/video-toolbox/video-library/pages/', site: null, gmXhr });
  h.send(pages, { __vtbBridge: 1, kind: 'req', id: 'b5', url: `https://gqc2.top${listPath}` });
  await new Promise((r) => setTimeout(r, 1600));
  assert.equal(h.store.has('vtb_bridge_peer_https://gqc2.top'), false, '验证页不该写心跳');
  assert.deepEqual(h.closed, [], '验证还没完成不能提前关标签页');
  assert.deepEqual(pages.posted.filter((m) => m.kind === 'status').map((m) => m.phase), ['verifying'],
    '验证期间要通知页面延长超时');
  assert.equal(pages.posted.some((m) => m.kind === 'res' && m.id === 'b5'), false, '验证页内容不能当站点 HTML');
  // 模拟浏览器完成验证：站点 DOM 出现，新文档 load 触发心跳并清挂起任务。
  verifyTab.document.documentElement.outerHTML = HTML;
  for (const fn of verifyTab.handlers.load || []) fn();
  await h.waitFor(() => pages.posted.some((m) => m.kind === 'res' && m.id === 'b5'), 4000);
  const res = pages.posted.find((m) => m.kind === 'res' && m.id === 'b5');
  assert.equal(res.ok, true, res.error);
  assert.match(res.text, /neirong/);
  await h.waitFor(() => h.closed.length === 1, 9000);
  assert.deepEqual(h.closed, [`https://gqc2.top${listPath}`], '验证成功且请求都测完才关标签页');
  assert.deepEqual(pages.posted.filter((m) => m.kind === 'status').map((m) => m.phase), ['verifying', 'ready']);
}

// 场景二之六：验证标签页不能在「第一个请求刚回包」时就关掉；线路测试会连续发多个请求，
// 要等全部请求都拿到结果、队列清空且安静一阵才关，否则后面全部写成解析失败。
{
  const h = new Harness();
  const gmXhr = (o) => o.onload({ status: 403, responseText: 'blocked' });
  const listPath = '/vodshow/dongman--hits---------.html';
  const challenge = '<!doctype html><html><head><title>Just a moment...</title></head><body>'
    + 'checking your browser cdn-cgi/challenge ' + 'x'.repeat(200) + '</body></html>';
  let verifyTab = null;
  h.onOpen = (url) => {
    verifyTab = h.tab({ host: 'gqc2.top', pathname: listPath, site: 'gqc', gmXhr,
      html: challenge, fetchImpl: async (u) => ({ ok: true, status: 200, text: async () =>
        `<!doctype html><html><body>${'<a href="/neirong/102611.html">x</a>'.repeat(8)}<b>${u}</b></body></html>` }) });
  };
  const pages = h.tab({ host: 'gt-not-gd.github.io', pathname: '/video-toolbox/video-library/pages/', site: null, gmXhr });
  h.send(pages, { __vtbBridge: 1, kind: 'req', id: 'q1', url: `https://gqc2.top${listPath}` });
  await new Promise((r) => setTimeout(r, 100));
  const urls = ['/bofang/102611-2-1.html', '/bofang/102611-6-1.html', '/bofang/102611-7-1.html'];
  urls.forEach((p, i) => h.send(pages, { __vtbBridge: 1, kind: 'req', id: `q${i + 2}`, url: `https://gqc2.top${p}` }));
  verifyTab.document.documentElement.outerHTML = HTML;
  for (const fn of verifyTab.handlers.load || []) fn();
  await h.waitFor(() => pages.posted.some((m) => m.kind === 'res' && m.id === 'q1'), 4000);
  assert.deepEqual(h.closed, [], '还有线路没测完，验证标签页不能关');
  const ids = ['q1', 'q2', 'q3', 'q4'];
  await h.waitFor(() => ids.every((id) => pages.posted.some((m) => m.kind === 'res' && m.id === id)), 12000);
  for (const id of ids) {
    const res = pages.posted.find((m) => m.kind === 'res' && m.id === id);
    assert.equal(res.ok, true, `${id} 不该因为没有标签页接力而失败：${res.error}`);
    assert.match(res.text, /neirong/);
    if (id !== 'q1') assert.match(res.text, new RegExp(urls[Number(id.slice(1)) - 2]), '每个请求只拿自己 URL 的内容');
  }
  assert.deepEqual(pages.posted.filter((m) => m.kind === 'status').map((m) => m.phase), ['verifying', 'ready']);
  await h.waitFor(() => h.closed.length === 1, 9000);
  assert.deepEqual(h.closed, [`https://gqc2.top${listPath}`], '全部请求安静下来后才关验证标签页');
}

// 场景二之五：同域名已有验证标签页在跑时，后续请求等它就绪后用自己 URL 接力，不串页、不掉代理
{
  const h = new Harness();
  const gmXhr = (o) => o.onload({ status: 403, responseText: 'blocked' });
  h.gmSet('vtb_bridge_autotab_https://gqc2.top', Date.now());
  const other = '/bofang/102611-6-17.html';
  h.send(h.tab({ host: 'gt-not-gd.github.io', pathname: '/video-toolbox/video-library/pages/', site: null, gmXhr }),
    { __vtbBridge: 1, kind: 'req', id: 'b6', url: `https://gqc2.top${other}` });
  await new Promise((r) => setTimeout(r, 50));
  const siteTab = h.tab({ host: 'gqc2.top', pathname: other, site: 'gqc', gmXhr,
    fetchImpl: async () => { throw Error('HTTP 403'); } });
  assert.ok(h.store.has('vtb_bridge_peer_https://gqc2.top'));
  const pages2 = h.tab({ host: 'gt-not-gd.github.io', pathname: '/video-toolbox/video-library/pages/', site: null, gmXhr });
  h.send(pages2, { __vtbBridge: 1, kind: 'req', id: 'b7', url: `https://gqc2.top${other}` });
  await h.waitFor(() => pages2.posted.some((m) => m.kind === 'res' && m.id === 'b7'), 4000);
  const res = pages2.posted.find((m) => m.kind === 'res' && m.id === 'b7');
  assert.equal(res.ok, true, res.error);
  assert.equal(h.opened.length, 0, '防重开窗口内不该再开第二个验证标签页');
  assert.ok(siteTab.win.location.pathname === other);
}

// 场景二之六：并发多个不同 URL 只共用一次验证标签页，且各自回传自己的 HTML（不串页）。
{
  const h = new Harness();
  const gmXhr = (o) => o.onload({ status: 403, responseText: 'blocked' });
  const challenge = '<!doctype html><html><head><title>Just a moment...</title></head><body>'
    + 'checking your browser cdn-cgi/challenge ' + 'x'.repeat(200) + '</body></html>';
  const paths = ['/vodshow/dongman--hits---------.html', '/bofang/7-1-1.html', '/bofang/7-1-2.html'];
  let verifyTab = null;
  h.onOpen = (url) => {
    verifyTab = h.tab({ host: 'gqc2.top', pathname: new URL(url).pathname, site: 'gqc', gmXhr,
      html: challenge,
      fetchImpl: async (u) => ({ ok: true, status: 200, text: async () =>
        `<!doctype html><html><body>${'<a href="/neirong/102611.html">x</a>'.repeat(8)}<b>${u}</b></body></html>` }) });
  };
  const pages = h.tab({ host: 'gt-not-gd.github.io', pathname: '/video-toolbox/video-library/pages/', site: null, gmXhr });
  paths.forEach((path, i) => h.send(pages,
    { __vtbBridge: 1, kind: 'req', id: `v${i}`, url: `https://gqc2.top${path}` }));
  await new Promise((r) => setTimeout(r, 1200));
  assert.equal(h.opened.length, 1, '同域名并发只开一个验证标签页');
  assert.deepEqual(h.closed, [], '验证未完成不能关页');
  verifyTab.document.documentElement.outerHTML = HTML;
  for (const fn of verifyTab.handlers.load || []) fn();
  await h.waitFor(() => paths.every((_, i) => pages.posted.some((m) => m.kind === 'res' && m.id === `v${i}`)), 6000);
  paths.forEach((path, i) => {
    const res = pages.posted.find((m) => m.kind === 'res' && m.id === `v${i}`);
    assert.equal(res.ok, true, res.error);
    assert.match(res.text, /neirong/);
    if (i > 0) assert.match(res.text, new RegExp(path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), '每个请求只能拿到自己 URL 的内容');
  });
  await h.waitFor(() => h.closed.length === 1, 9000);
  assert.equal(h.closed.length, 1, '验证结束后只关自己开的那一页');
}

// 场景三：白名单外域名直接拒绝，不会被当任意代理用
{
  const h = new Harness();
  let calls = 0;
  const gmXhr = () => { calls++; };
  const tab = h.tab({ host: 'gt-not-gd.github.io', pathname: '/video-toolbox/video-library/pages/', site: null, gmXhr });
  h.send(tab, { __vtbBridge: 1, kind: 'req', id: 'c3', url: 'https://example.com/admin' });
  await h.waitFor(() => tab.posted.some((m) => m.kind === 'res'));
  const res = tab.posted.find((m) => m.kind === 'res');
  assert.equal(res.ok, false);
  assert.match(res.error, /白名单/);
  assert.equal(calls, 0);
}

// 场景四：同站标签页不接跨 origin 的任务
{
  const h = new Harness();
  h.tab({ host: 'gqc2.top', pathname: '/', site: 'gqc' });
  h.gmSet('vtb_bridge_job_x9', { url: 'https://example.com/x', origin: 'https://example.com' });
  h.gmSet('vtb_bridge_jobs_v1', ['x9']);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(h.store.has('vtb_bridge_res_x9'), false);
}

// 场景五：Drive 同步——pull 合并三类快照，push 只写本类型文件并清理旧快照
{
  const h = new Harness();
  const calls = [];
  const digest = 'a'.repeat(64);
  const libDoc = { schema: 'vtb-library-snapshot-v1', version: 1, items: [], blacklist: [], overlays: { blacklist: [], progress: [] } };
  const send = async (cmd) => {
    calls.push(cmd);
    switch (cmd.action) {
      case 'identity': return { account: 'acc', folder: 'folder' };
      case 'list': return [{ id: 'b1', appProperties: { vtbSnapshot: 'v1', vtbDigest: digest } }];
      case 'read': return { schema: 'vtb-sync-snapshot-v1', operations: [{ actor: 'a', clock: 1, id: '102611', kind: 'add', title: '凡人修仙传' }] };
      case 'progressList': return [{ id: 'p1', appProperties: {} }];
      case 'progressRead': return { schema: 'vtb-progress-snapshot-v1', entries: [{ key: 'x', title: 'X', ep: 3, pos: 10, dur: 100, site: 'gqc', siteId: '7', updatedAt: 1000 }], cleared: [] };
      case 'libList': return [{ id: 'l1', modifiedTime: '2026-12-31T00:00:00Z', appProperties: { vtbLibrary: 'v1', vtbDigest: digest } }];
      case 'libRead': return libDoc;
      case 'libCreate': return { id: 'l2' };
      case 'libDelete': return { deleted: true };
      default: throw Error('未知同步命令 ' + cmd.action);
    }
  };
  let connected = false;
  const sync = {
    PRIVATE_SYNC: { ensureSession: async () => send, connect: () => { connected = true; } },
    CORE: {
      merge: (...logs) => logs.flat(),
      materialize: (ops) => ops.filter((o) => o.kind === 'add').map((o) => ({ id: o.id, title: o.title })),
    },
    PROG: {
      empty: () => ({ schema: 'vtb-progress-snapshot-v1', entries: [], cleared: [] }),
      mergeSnapshot: (...docs) => ({ schema: 'vtb-progress-snapshot-v1', entries: docs.flatMap((d) => d.entries || []), cleared: [] }),
    },
  };
  const pages = h.tab({ host: 'gt-not-gd.github.io', pathname: '/video-toolbox/video-library/pages/', site: null, sync });
  h.send(pages, { __vtbBridge: 1, kind: 'sync', id: 's1', action: 'pull' });
  await h.waitFor(() => pages.posted.some((m) => m.kind === 'syncres' && m.id === 's1'));
  const pulled = pages.posted.find((m) => m.kind === 'syncres' && m.id === 's1');
  assert.equal(pulled.ok, true, pulled.error);
  assert.equal(pulled.data.identity.folder, 'folder');
  assert.equal(pulled.data.blacklist[0].id, '102611');
  assert.equal(pulled.data.progress.entries.length, 1);
  assert.equal(pulled.data.library.digest, digest);
  assert.ok(calls.some((c) => c.action === 'list' && c.pool === 'v1'));
  assert.ok(calls.some((c) => c.action === 'libList'));

  const snapshot = JSON.stringify(libDoc);
  h.send(pages, { __vtbBridge: 1, kind: 'sync', id: 's2', action: 'push', snapshot, digest });
  await h.waitFor(() => pages.posted.some((m) => m.kind === 'syncres' && m.id === 's2'));
  const pushed = pages.posted.find((m) => m.kind === 'syncres' && m.id === 's2');
  assert.equal(pushed.ok, true, pushed.error);
  assert.equal(pushed.data.id, 'l2');
  assert.ok(calls.some((c) => c.action === 'libCreate' && c.snapshot === snapshot && c.digest === digest));
  assert.ok(calls.some((c) => c.action === 'libDelete' && c.id === 'l1'));

  h.send(pages, { __vtbBridge: 1, kind: 'sync', id: 's3', action: 'connect' });
  await h.waitFor(() => pages.posted.some((m) => m.kind === 'syncres' && m.id === 's3'));
  assert.equal(connected, true);

  h.send(pages, { __vtbBridge: 1, kind: 'sync', id: 's4', action: 'evil' });
  await h.waitFor(() => pages.posted.some((m) => m.kind === 'syncres' && m.id === 's4'));
  assert.equal(pages.posted.find((m) => m.id === 's4').ok, false);
}

// 场景六：站点标签页不处理同步消息，Drive 会话只在 Pages 页开放
{
  const h = new Harness();
  const siteTab = h.tab({ host: 'gqc2.top', pathname: '/', site: 'gqc' });
  h.send(siteTab, { __vtbBridge: 1, kind: 'sync', id: 's5', action: 'pull' });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(siteTab.posted.some((m) => m.kind === 'syncres'), false);
}

// 场景七：屏蔽名单写同一份 v1 池操作日志，解除与进度回写也走同一条桥
{
  const h = new Harness();
  const calls = [];
  const digest = 'a'.repeat(64), actor = 'b'.repeat(32);
  const ops = [{ actor, clock: 1, id: '102611', kind: 'add', title: '凡人修仙传' }];
  const files = [{ id: 'b1', appProperties: { vtbSnapshot: 'v1', vtbDigest: digest } }];
  const send = async (cmd) => {
    calls.push(cmd);
    switch (cmd.action) {
      case 'list': return files;
      case 'read': return { schema: 'vtb-sync-snapshot-v1', operations: ops };
      case 'create': return { id: 'b2' };
      case 'delete': return { deleted: true };
      case 'progressList': return [];
      case 'progressRead': return null;
      case 'progressCreate': return { id: 'p2' };
      case 'progressDelete': return { deleted: true };
      default: throw Error('未知同步命令 ' + cmd.action);
    }
  };
  const sync = {
    PRIVATE_SYNC: { ensureSession: async () => send },
    CORE: {
      merge: (...logs) => logs.flat(),
      append: (log, a, id, kind, title, at) => {
        assert.match(a, /^[a-f0-9]{32}$/);
        return log.concat([{ actor: a, clock: log.length + 1, id: String(id), kind, title: kind === 'remove' ? '' : title, at }]);
      },
      materialize: (log) => log.filter((o) => o.kind === 'add').map((o) => ({ id: o.id, title: o.title })),
    },
    PROG: {
      validateEntry: (e) => e,
      mergeSnapshot: (...docs) => ({ schema: 'vtb-progress-snapshot-v1', entries: docs.flatMap((d) => (d && d.entries) || []), cleared: [] }),
    },
  };
  const site = h.tab({ host: 'gqc2.top', pathname: '/', site: 'gqc' });
  const pages = h.tab({ host: 'gt-not-gd.github.io', pathname: '/video-toolbox/video-library/pages/', site: null, sync });
  h.send(pages, { __vtbBridge: 1, kind: 'sync', id: 'k1', action: 'block', siteId: '237278', title: '仙逆' });
  await h.waitFor(() => pages.posted.some((m) => m.kind === 'syncres' && m.id === 'k1'));
  const blocked = pages.posted.find((m) => m.id === 'k1');
  assert.equal(blocked.ok, true, blocked.error);
  assert.deepEqual(blocked.data.blacklist.map((x) => x.id), ['102611', '237278']);
  const created = calls.find((c) => c.action === 'create');
  assert.ok(created && created.pool === 'v1' && /^[a-f0-9]{64}$/.test(created.digest));
  assert.equal(typeof created.snapshot, 'object', 'create 收文档对象，不是 JSON 文本');
  assert.deepEqual(Object.keys(created.snapshot).sort(), ['operations', 'schema']);
  assert.equal(created.snapshot.schema, 'vtb-sync-snapshot-v1');
  assert.equal(created.snapshot.operations.length, 2, '新操作应写进同一份 v1 池快照');
  assert.equal(await webcrypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(created.snapshot)))
    .then((b) => Buffer.from(b).toString('hex')), created.digest, '摘要必须匹配规范化后的文档');
  assert.ok(calls.some((c) => c.action === 'delete' && c.id === 'b1' && c.pool === 'v1'));
  assert.equal(h.wakeups.blacklist >= 1, true, '站点标签页应被唤醒同步');

  h.send(pages, { __vtbBridge: 1, kind: 'sync', id: 'k2', action: 'unblock', siteId: '237278' });
  await h.waitFor(() => pages.posted.some((m) => m.kind === 'syncres' && m.id === 'k2'));
  const unblocked = pages.posted.find((m) => m.id === 'k2');
  assert.equal(unblocked.ok, true, unblocked.error);
  assert.equal(unblocked.data.removed, true);
  assert.deepEqual(unblocked.data.blacklist.map((x) => x.id), ['102611']);

  const entry = { key: '仙逆', title: '仙逆', ep: 173, pos: 44, dur: 1325, site: 'gqc', siteId: '237278', updatedAt: Date.now() };
  h.send(pages, { __vtbBridge: 1, kind: 'sync', id: 'k3', action: 'progress', entry });
  await h.waitFor(() => pages.posted.some((m) => m.kind === 'syncres' && m.id === 'k3'));
  const progress = pages.posted.find((m) => m.id === 'k3');
  assert.equal(progress.ok, true, progress.error);
  assert.equal(progress.data.count, 1);
  assert.ok(calls.some((c) => c.action === 'progressCreate' && c.snapshot.entries[0].ep === 173));
  assert.ok(h.store.has('vtb_progress_v1'), '进度应写回脚本共用存储');
  assert.equal(h.wakeups.progress >= 1, true);

  h.send(pages, { __vtbBridge: 1, kind: 'sync', id: 'k4', action: 'block', siteId: 'not-a-number', title: 'X' });
  await h.waitFor(() => pages.posted.some((m) => m.kind === 'syncres' && m.id === 'k4'));
  assert.equal(pages.posted.find((m) => m.id === 'k4').ok, false);
}


// 场景六（BUG-01）：本机进度键存的是 JSON 字符串，pull 必须解析后一起合并，不能静默丢掉
{
  const h = new Harness();
  const local = { schema: 'vtb-progress-snapshot-v1', entries: [
    { key: '本机片', title: '本机片', ep: 2, pos: 33, dur: 900, updatedAt: 9000 }], cleared: [] };
  h.gmSet('vtb_progress_v1', JSON.stringify(local));
  const send = async (cmd) => {
    switch (cmd.action) {
      case 'identity': return { account: 'a', folder: 'f' };
      case 'list': return [];
      case 'progressList': return [];
      case 'libList': return [];
      default: throw Error('未知命令 ' + cmd.action);
    }
  };
  const sync = {
    PRIVATE_SYNC: { ensureSession: async () => send },
    CORE: { merge: (...logs) => logs.flat(), materialize: () => [] },
    PROG: {
      empty: () => ({ schema: 'vtb-progress-snapshot-v1', entries: [], cleared: [] }),
      mergeSnapshot: (...docs) => ({ schema: 'vtb-progress-snapshot-v1',
        entries: docs.flatMap((d) => (d && Array.isArray(d.entries)) ? d.entries : []), cleared: [] }),
    },
  };
  const pages = h.tab({ host: 'gt-not-gd.github.io', pathname: '/video-toolbox/video-library/pages/', site: null, sync });
  h.send(pages, { __vtbBridge: 1, kind: 'sync', id: 'p1', action: 'pull' });
  await h.waitFor(() => pages.posted.some((m) => m.kind === 'syncres' && m.id === 'p1'));
  const res = pages.posted.find((m) => m.id === 'p1');
  assert.equal(res.ok, true, res.error);
  assert.ok(res.data.progress.entries.some((x) => x.key === '本机片' && x.pos === 33),
    '本地 JSON 字符串进度必须进合并结果');
}

// 场景七（BUG-14）：libList 返回非数组时，push 建好快照后仍要成功返回
{
  const h = new Harness();
  const digest = 'b'.repeat(64);
  const libDoc = { schema: 'vtb-library-snapshot-v1', version: 1, items: [], blacklist: [], overlays: { blacklist: [], progress: [] } };
  const send = async (cmd) => {
    switch (cmd.action) {
      case 'identity': return {};
      case 'list': return [];
      case 'progressList': return [];
      case 'libList': return { unexpected: true };
      case 'libCreate': return { id: 'new1' };
      default: throw Error('未知命令 ' + cmd.action);
    }
  };
  const sync = {
    PRIVATE_SYNC: { ensureSession: async () => send },
    CORE: { merge: (...logs) => logs.flat(), materialize: () => [] },
    PROG: { empty: () => ({ entries: [], cleared: [] }),
      mergeSnapshot: () => ({ entries: [], cleared: [] }) },
  };
  const pages = h.tab({ host: 'gt-not-gd.github.io', pathname: '/video-toolbox/video-library/pages/', site: null, sync });
  h.send(pages, { __vtbBridge: 1, kind: 'sync', id: 'p2', action: 'push', snapshot: JSON.stringify(libDoc), digest });
  await h.waitFor(() => pages.posted.some((m) => m.kind === 'syncres' && m.id === 'p2'));
  const res = pages.posted.find((m) => m.id === 'p2');
  assert.equal(res.ok, true, res.error);
  assert.equal(res.data.id, 'new1');
}

// 场景八（BUG-02）：在途任务不能被反复 drainJobs 重发；结束后还能接新任务
{
  const h = new Harness();
  let fetches = 0;
  const slow = async () => {
    fetches++;
    await new Promise((r) => setTimeout(r, 350));
    return { ok: true, status: 200, text: async () => HTML };
  };
  h.tab({ host: 'gqc2.top', pathname: '/', site: 'gqc', fetchImpl: slow });
  h.gmSet('vtb_bridge_job_slow1', { url: 'https://gqc2.top/bofang/1-1-1.html', origin: 'https://gqc2.top' });
  h.gmSet('vtb_bridge_jobs_v1', ['slow1']);
  for (let i = 0; i < 6; i++) h.gmSet('vtb_bridge_jobs_v1', ['slow1']); // 队列变更监听反复触发 drainJobs
  assert.equal(fetches, 1, '同一个在途任务只能发一次 fetch');
  await h.waitFor(() => h.store.has('vtb_bridge_res_slow1'), 3000);
  assert.equal(fetches, 1);
  assert.equal(h.store.get('vtb_bridge_res_slow1').ok, true);
  h.gmSet('vtb_bridge_job_slow2', { url: 'https://gqc2.top/bofang/1-1-2.html', origin: 'https://gqc2.top' });
  h.gmSet('vtb_bridge_jobs_v1', ['slow1', 'slow2']);
  await h.waitFor(() => h.store.has('vtb_bridge_res_slow2'), 3000);
  assert.equal(fetches, 2, '旧任务结束后新任务仍可被接走');
}

// 场景九（BUG-14）：25 路并发接力，旧任务不会被固定上限挤出队列
{
  const h = new Harness();
  const gmXhr = (o) => o.onload({ status: 403, responseText: 'blocked' });
  let pending = 0;
  const slow = async () => {
    pending++;
    await new Promise((r) => setTimeout(r, 300));
    return { ok: true, status: 200, text: async () => HTML };
  };
  h.tab({ host: 'gqc2.top', pathname: '/', site: 'gqc', gmXhr, fetchImpl: slow });
  const pages = h.tab({ host: 'gt-not-gd.github.io', pathname: '/video-toolbox/video-library/pages/', site: null, gmXhr });
  for (let i = 0; i < 25; i++) {
    h.send(pages, { __vtbBridge: 1, kind: 'req', id: `z${i}`,
      url: `https://gqc2.top/bofang/102611-6-${i + 1}.html` });
  }
  await h.waitFor(() => {
    const q = h.store.get('vtb_bridge_jobs_v1');
    return Array.isArray(q) && q.length === 25;
  }, 3000);
  const q = h.store.get('vtb_bridge_jobs_v1');
  assert.equal(q.length, 25, '25 个活跃任务都应留在队列里');
  assert.equal(new Set(q).size, 25);
  assert.ok(q.slice(0, 5).every((id) => h.store.has('vtb_bridge_job_' + id)), '前 5 个任务不能丢');
  await h.waitFor(() => pages.posted.filter((m) => m.kind === 'res' && m.ok).length === 25, 8000);
}

console.log('用户脚本桥通过：协议契约、GM 成功、403 后同站接力与 DOM 回传、后台标签页、白名单与跨站拒绝、Drive 同步与动作白名单、同一份屏蔽日志/进度回写');
