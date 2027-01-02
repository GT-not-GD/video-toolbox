import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

// 「在视频内操作」：整合线路/重新解析选集/诊断/删除都在播放器换源面板，广告线路仍是备选。
const ROOT = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'pages');
const app = await fs.readFile(path.join(ROOT, 'app.js'), 'utf8');
const html = await fs.readFile(path.join(ROOT, 'index.html'), 'utf8');
const css = await fs.readFile(path.join(ROOT, 'style.css'), 'utf8');
const slice = (a, b) => {
  const i = app.indexOf(a), j = app.indexOf(b, i);
  assert.ok(i > 0 && j > i, `找不到源码段 ${a}`);
  return app.slice(i, j);
};

// 1. 详情弹层只留「自动最佳线路」开关；四个操作都搬进播放器换源面板。
for (const id of ['btn-line-test', 'btn-fetch-ep', 'btn-diagnostics', 'btn-delete']) {
  assert.doesNotMatch(html, new RegExp(`id="${id}"`), `${id} 不该还留在详情弹层`);
}
for (const id of ['btn-player-line-test', 'btn-player-fetch-ep', 'btn-player-diagnostics',
  'btn-player-log-export', 'btn-player-delete', 'player-diag-view']) {
  assert.match(html, new RegExp(`id="${id}"`), `播放器里缺少 ${id}`);
}
assert.match(html, /id="btn-line-auto"/, '自动最佳线路开关仍在详情');
assert.match(css, /\.plp-actions \{/);
assert.match(css, /\.plp-diag \{/);
assert.match(app, /\$\('#btn-player-diagnostics'\)\.addEventListener/);
assert.match(app, /\$\('#btn-player-log-export'\)\.addEventListener\('click', \(\) => downloadLog\(\)\)/);
assert.match(app, /\$\('#btn-player-fetch-ep'\)\.addEventListener\('click', \(\) => refetchEpisodes\(\)\)/);
assert.match(app, /\$\('#btn-player-delete'\)\.addEventListener\('click', \(\) => deleteDetailItem\(\)\)/);
assert.match(app, /async function refetchEpisodes\(\)/);
assert.match(app, /function deleteDetailItem\(\)/);
assert.match(app, /if \(playCtx\) closePlayer\(\);/, '播放中删除要先收掉播放器');

// 2. 广告只软扣分，广告线路仍是自动/手动可选项；出错会真的换本集其它线路。
assert.match(app, /const ADS_PENALTY = 35/);
assert.doesNotMatch(app, /if \(pref\.ads === true\) return -1000/);
assert.match(app, /if \(pref\.ads === true\) score = Math\.max\(1, score - ADS_PENALTY\)/);
assert.match(app, /p\.ads === true \? -ADS_PENALTY : 0/);
assert.match(app, /viable\.find\(\(r\) => r\.cls === 'ok'\)\s*\|\| viable\.find\(\(r\) => linePrefs\[r\.key\]\?\.ads !== true\)/);
assert.match(app, /async function onPlaybackError\(/);
assert.match(app, /for \(let i = 0; i < 100 && !sw\.controller/,
  '要等 SW 真正接管本页，首个清单请求才不会撞 404');
assert.match(app, /controllerchange/, '接管发生时要立刻醒过来，不必等满 10 秒');
assert.match(app, /postMessage\?\.\(\{ type: 'claim' \}\)/);
assert.match(app, /if \(swReady === pending\) swReady = null/, '没接管不能钉死一整场');
assert.match(app, /Service Worker 未接管，改用直连地址起播/);
assert.match(app, /直连抓取被浏览器拦下（播放不受影响），仍可选用/);
assert.match(app, /const viaSW = await ensureSW\(\)/, 'SW 没接管要探播放器真正用的直连地址');
assert.doesNotMatch(app, /Service Worker 未接管，跳过预缓冲/, 'SW 没接管也要按直连地址缓存，不能跳过');
assert.match(app, /SW 没接管时改用直连地址（播放器本来就在用），不再跳过预缓冲/);
assert.match(app, /async function mediaSource\(/);
assert.match(app, /async function segmentResponse\(/);
assert.match(app, /播放出错自动换 \$\{e\.source/);
assert.match(app, /const lines = detailEpisodes\(ctx\.item\)\.filter\(\(e\) => e\.ep === ctx\.number/);
assert.match(app, /playbackFailoverGen === gen/);
assert.match(app, /画面广告 · 仍可选用（快进不了）/);
assert.doesNotMatch(app, /仅手动选用/);
assert.doesNotMatch(app, /没有可自动选用的无广告线路/, '广告线路已是备选，别再显示旧文案');

// 3. 播放器内「诊断」：真源码把线路评分和最近日志写进 #player-diag-view。
{
  class El {
    constructor() {
      this.textContent = ''; this.classes = new Set(); this.scrollTop = 0; this.scrollHeight = 0;
      this.classList = {
        add: (c) => this.classes.add(c), remove: (c) => this.classes.delete(c),
        contains: (c) => this.classes.has(c),
        toggle: (c, on) => { if (on) this.classes.add(c); else this.classes.delete(c); },
      };
    }
  }
  const els = new Map();
  const $ = (sel) => { if (!els.has(sel)) els.set(sel, new El()); return els.get(sel); };
  const logLines = [{ at: Date.now(), level: 'info', kind: 'line', detail: '整合线路选最佳 3 · 可用' }];
  const state = { showDiagnostics: false, lineRanked: [
    { name: '3', label: '可用', height: 608, score: 120 },
    { name: '2', label: '本次没测到', height: 0, score: 55 },
  ] };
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
    console, Date, String, Number, Object, Array, Math, JSON,
    $, state, logLines,
    logText: (e) => `${new Date(e.at).toLocaleTimeString('zh-CN', { hour12: false })} [${e.level}] ${e.kind} · ${e.detail}`,
    renderPlayerDiagnostics: null,
  };
  vm.createContext(ctx);
  vm.runInContext(slice('/* 详情默认只留封面、简介与选集', 'function epStatus'), ctx,
    { filename: 'pages-player-diagnostics.js' });
  const view = $('#player-diag-view'), btn = $('#btn-player-diagnostics');
  ctx.syncDiagnostics();
  assert.equal(view.classList.contains('hidden'), true, '默认收起');
  assert.equal(btn.textContent, '诊断');
  state.showDiagnostics = true;
  ctx.syncDiagnostics();
  assert.equal(view.classList.contains('hidden'), false, '诊断在播放器内展开');
  assert.equal(btn.textContent, '收起诊断');
  assert.match(view.textContent, /线路评分（本集全部线路）/);
  assert.match(view.textContent, /3 · 可用 · 608p · 120 分/);
  assert.match(view.textContent, /2 · 本次没测到 · 画质未知 · 55 分/);
  assert.match(view.textContent, /\[info\] line · 整合线路选最佳 3/);
  assert.equal(view.scrollTop, view.scrollHeight);
  state.showDiagnostics = false;
  ctx.syncDiagnostics();
  assert.equal(view.classList.contains('hidden'), true);
  assert.match(app, /function renderLogView\(\)[\s\S]{0,300}renderPlayerDiagnostics\(\)/,
    '新日志要实时刷进播放器诊断区');
}

console.log('Pages 播放器内操作通过：四按钮移入视频、广告线路仍可选、出错真换线、诊断在视频里可看');
