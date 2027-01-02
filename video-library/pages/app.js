'use strict';
import { Store } from './store.js';
import { SITES, parseSiteUrl, makeKey, buildPlayUrl } from './lib/sites.js';
import { extractMeta, extractStreams } from './lib/extract.js';
import { GQC_ORIGIN, DEFAULT_CATALOG, buildListUrl, parseCatalog, parseListPath } from './catalog.js';
import { cacheBudgetBytes, cacheBudgetMB, cacheSegments, cacheUsage, clearCache, openCache, segmentUrls, DEFAULT_CACHE_MB, MAX_CACHE_MB } from './cache.js';

const $ = (s) => document.querySelector(s);
const SCOPE = new URL('./', import.meta.url).href;
const SETTINGS_KEY = 'vtb_settings_v1';
const FILTER_KEY = 'vtb_catalog_v1';
const DEFAULT_TPL = 'https://vtb-proxy.mairiji.workers.dev/proxy?url={url}&referer={referer}';
/* 公共代理（api.allorigins.win / corsproxy.io / api.codetabs.com）在 2026-12-31 实测对两站 HTML 全 403/404，
   不转发 Referer、会限流，已被确认不可用。默认备用模板因此留空：主模板就是用户自建的 Worker，
   需要第二套代理时由用户在「代理设置」里填自己的 Worker，不再自动回落到公共代理。 */
const DEFAULT_FALLBACKS = [];
const LEGACY_PUBLIC_HOSTS = /^(?:www\.)?(?:api\.allorigins\.win|corsproxy\.io|api\.codetabs\.com)$/i;
function isLegacyPublicTpl(tpl) {
  try { return LEGACY_PUBLIC_HOSTS.test(new URL(String(tpl)).hostname); }
  catch { return false; }
}
const BRIDGE_TAG = '__vtbBridge';
const BRIDGE_TIMEOUT = 45000; // 首个请求容纳一次浏览器验证（脚本侧同域名单飞）
const BRIDGE_FAST_TIMEOUT = 12000; // 验证过之后的正常请求，慢就是不通，别拖着玩家
const BRIDGE_VERIFY_TIMEOUT = 90000; // 收到「正在验证」后延长在途请求的超时，别把验证成功的回包丢掉
let bridgeWarm = false, bridgeVerifying = false, verifyFailed = null, bridgeStatusShown = false;
let pendingEpisodeRetry = null; // 验证期间失败的「点集起播」，ready 后自己再跑一次，不用连点
let bridgeGraceUntil = 0; // 刚验证完的 20 秒内，GM/接力各 8 秒仍可能占满 12 秒快超时
const htmlPending = new Map();
const SYNC_TIMEOUT = 90000;
const SYNC_KEY = 'vtb_sync_v1';
const SYNC_INTERVAL = 60000;
const SYNC_DEBOUNCE = 4000;
const SYNC_MIN_GAP = 30000;
// 探活走 Service Worker → 代理模板，代理本身给 8 秒；以前 3.5 秒就把还在传的清单/分片掐断，
// 线路测试会整批「超时/连接失败」。跟代理超时对齐，别把能播的线路测成失败。
const PROBE_TIMEOUT = 8000, PROBE_CONCURRENCY = 3, PROGRESS_SYNC_GAP = 30000;
const CATALOG_RETRY_MS = 3000, CATALOG_RETRY_MAX = 20; // 首屏目录自动重试（验证期间不用点刷新）
const NEXT_LEAD = 60; // 距片尾 60 秒就开始在后台解析并预缓冲下一集
const BRIDGE_HOSTS = [
  /^(?:www\.)?gqc2\.top$/i,
  /^(?:www\.)?ncat\d*\.(?:com|app)$/i,
];

const store = new Store();
store.load();
let settings = loadSettings();
const state = {
  view: 'catalog',
  cat: loadFilter(),
  cards: [], pager: null, filters: null, busy: false, error: '',
  detail: null, detailIsLib: false, source: '', episode: null, limit: 120,
  catEnd: false, catSeen: new Set(), catMisses: 0, catFailAt: 0, catRetryTimer: null, blockPreview: false, moreTimer: null,
  catBatch: null, catBatchBusy: false, uiNote: '', uiNoteAt: 0,
  nextPlan: null, prefetching: false, nextFailed: 0,
 lineBusy: false, lineMeasureAt: 0, lineTestAt: 0, lineTestTotal: 0, lineTestDone: 0,
 lineChosenFor: '', lineChosen: '', swWaiting: false, swAt: 0, busyAt: 0, cacheAt: 0,
 skipStart: null, download: null, panelHoldUntil: 0,
  showDiagnostics: false, cache: null, cacheTracks: new Map(), lineMeasureFor: '',
};
let cacheToken = 0;
let hls = null, playCtx = null, progressTimer = null, toastTimer = null, swReady = null;
let playGen = 0, hintTimer = null;
let probeRun = 0, lastProgressSyncAt = 0;
// 一条播放地址只属于一部片的一集：别的集已经播过它，就不能再拿它当本集线路（防整剧播放列表串集）。
// key 带上片 id，避免两部片共用一个 CDN 地址时被误判成串集。
const streamOwners = new Map();
function streamOwnerKey(item, url) { return `${item?.id || item?.siteId || ''}|${String(url || '')}`; }
let bridgeVersion = 0, syncing = false, syncNeedsConnect = false, syncTimer = null, lastSyncAt = 0;
let syncMeta = loadSyncMeta();
const bridgePending = new Map(), syncPending = new Map();
let bridgeReadyResolve;
const bridgeReady = new Promise((r) => { bridgeReadyResolve = r; });

// 用户脚本桥：工具箱 v3.35.51+ 在本页注入的 GM_xmlhttpRequest / 同站标签页接力与 Drive 同步。
window.addEventListener('message', (ev) => {
  const d = ev && ev.data;
  if (!d || d[BRIDGE_TAG] !== 1 || ev.source !== window) return;
  if (d.kind === 'pong') {
    const wasOff = !bridgeVersion;
    bridgeVersion = Number(d.version) || 1;
    bridgeReadyResolve();
    // 桥比页面脚本晚挂载时，补一次目录加载，别让第一轮失败结果留在屏幕上。
    if (wasOff && state.view === 'catalog' && !state.cards.length && !state.busy) loadCatalogBatch(true);
    return;
  }
  if (d.kind === 'status') { onBridgeStatus(d); return; }
  if (d.kind === 'syncres') {
    const job = syncPending.get(d.id);
    if (!job) return;
    syncPending.delete(d.id);
    clearTimeout(job.timer);
    if (d.ok) job.resolve(d.data || {});
    else job.reject(new Error(d.error || '云端同步失败'));
    return;
  }
  if (d.kind !== 'res') return;
  const pending = bridgePending.get(d.id);
  if (!pending) return;
  bridgePending.delete(d.id);
  clearTimeout(pending.timer);
  if (d.ok) pending.resolve(String(d.text || ''));
  else pending.reject(new Error(d.error || '用户脚本桥请求失败'));
});

function timeoutBridgeJob(id, ms) {
  const job = bridgePending.get(id);
  if (!job) return;
  clearTimeout(job.timer);
  job.timer = setTimeout(() => {
    bridgePending.delete(id);
    job.reject(new Error('用户脚本桥无响应'));
  }, ms);
}
function extendBridgeTimers(ms) {
  for (const id of [...bridgePending.keys()]) timeoutBridgeJob(id, ms);
}
function bridgeFetch(target, referer = '', timeout = BRIDGE_TIMEOUT) {
  return new Promise((resolve, reject) => {
    const id = `b${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    bridgePending.set(id, { resolve, reject, timer: null });
    timeoutBridgeJob(id, timeout);
    window.postMessage({ [BRIDGE_TAG]: 1, kind: 'req', id, url: target, referer }, '*');
  });
}
/* 首屏目录在浏览器验证期间可能一次都拿不到：脚本开【共青春】标签页后，旧请求
   会一直等验证或直接超时，页面就停在空白。这里不靠用户点「刷新」，自己按间隔重拉，
   直到卡片出现（安静下来自动停），并且每次都绕开上一次还在等待的旧请求。 */
let catalogBootTimer = null, catalogBootTries = 0;
function scheduleCatalogRetry(delay = 0) {
  if (state.view !== 'catalog' || state.cards.length) return;
  if (catalogBootTries >= CATALOG_RETRY_MAX) return;
  // ready 一到就立刻跑，别让验证期间排的那个 3 秒后定时器挡住这一轮。
  if (delay <= 0 && catalogBootTimer) { clearTimeout(catalogBootTimer); catalogBootTimer = null; }
  if (catalogBootTimer) return;
  const run = () => {
    catalogBootTimer = null;
    if (state.view !== 'catalog' || state.cards.length) return;
    if (state.busy) { scheduleCatalogRetry(CATALOG_RETRY_MS); return; }
    catalogBootTries++;
    logEvent('retry', `首屏目录第 ${catalogBootTries} 次自动重试（不用点刷新）`);
    restartCatalog();
    scheduleCatalogRetry(CATALOG_RETRY_MS);
  };
  if (delay <= 0) run();
  else catalogBootTimer = setTimeout(run, delay);
}

// 脚本通知「正在开真实标签页过验证 / 已通过」：不再让页面在验证完成时还卡在超时错误上。
const VERIFY_STATUS_TEXT = '正在等待浏览器验证（完成后自动重试）…';
let verifyStatusShown = false, verifyStatusPrev = '';
function clearVerifyStatus() {
  const el = $('#ep-status');
  // 只在还留着这句提示时才清，别抹掉期间更新的「第N集 · 已就绪 / 解析失败」。
  if (verifyStatusShown && el?.textContent === VERIFY_STATUS_TEXT) epStatus(verifyStatusPrev || '');
  verifyStatusShown = false;
}
function onBridgeStatus(d) {
  const phase = String(d.phase || '');
  if (phase === 'verifying') {
    bridgeVerifying = true;
    bridgeVerifyAt = Date.now();
    bridgeWarm = false;
    extendBridgeTimers(BRIDGE_VERIFY_TIMEOUT);
    logEvent('bridge', `开始等浏览器验证（origin ${d.origin || '未知'}）`);
    // 就算 ready 状态丢了，目录也会在验证期间自己继续重试，不会「打开共青春就没然后」。
    scheduleCatalogRetry(CATALOG_RETRY_MS);
    // 已经在看片时，这次验证多半是目录/下一集预取的后台任务，不要在详情里报「卡住」。
    if (playCtx) return;
    if (!bridgeStatusShown) { bridgeStatusShown = true; toast('正在等待浏览器验证，完成后会自动重试'); }
    if (!$('#modal-detail').classList.contains('hidden')) {
      verifyStatusPrev = $('#ep-status').textContent;
      verifyStatusShown = true;
      epStatus(VERIFY_STATUS_TEXT);
    }
    return;
  }
  if (phase !== 'ready' && phase !== 'failed') return;
  bridgeVerifying = false;
  bridgeStatusShown = false;
  clearVerifyStatus();
  logEvent('bridge', `浏览器验证${phase === 'ready' ? '完成' : '未完成'}${d.error ? `（${d.error}）` : ''}`,
    phase === 'failed' ? 'warn' : 'info');
  if (phase === 'failed') {
    extendBridgeTimers(BRIDGE_FAST_TIMEOUT);
    toast('浏览器验证未完成，正在自动重试目录');
    scheduleCatalogRetry(CATALOG_RETRY_MS);
    return;
  }
  bridgeWarm = true;
  bridgeGraceUntil = Date.now() + 20000;
  // 验证期间被判「没测到」的线路不算坏线，清掉标记让下一次选集重测全部线路。
  state.lineMeasureFor = '';
  state.lineMeasureAt = 0;
  const f = verifyFailed;
  verifyFailed = null;
  // ready 一到就立刻重拉一次目录，哪怕之前没有登记过「验证失败的操作」。
  scheduleCatalogRetry(0);
  if ((f && Date.now() - f.at < 180000) || pendingEpisodeRetry) retryAfterVerification(f || {});
}
function retryAfterVerification(f) {
  logEvent('retry', '验证完成后自动重试之前超时的操作');
  toast(playCtx ? '浏览器验证完成，后台请求已恢复' : '浏览器验证完成，正在自动重试');
  const retry = pendingEpisodeRetry;
  pendingEpisodeRetry = null;
  if (f.epHref && state.detail && !playCtx && state.episode?.href === f.epHref) {
    loadEpisode(state.episode);
  } else if (retry && Date.now() - retry.at < 180000 && state.detail && !playCtx
    && state.episode?.href === retry.ep?.href) {
    loadEpisode(retry.ep);
  }
  if (settings.autoLine && state.detail && state.episode && !playCtx) {
    measureLinesInBackground(state.detail, state.episode);
  }
}

function syncMessage(action, payload = {}) {
  return new Promise((resolve, reject) => {
    const id = `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    const timer = setTimeout(() => {
      syncPending.delete(id);
      reject(new Error('云端同步无响应'));
    }, SYNC_TIMEOUT);
    syncPending.set(id, { resolve, reject, timer });
    window.postMessage({ [BRIDGE_TAG]: 1, kind: 'sync', id, action, ...payload }, '*');
  });
}

function loadSyncMeta() {
  try {
    const raw = JSON.parse(localStorage.getItem(SYNC_KEY) || 'null');
    if (!raw || typeof raw !== 'object') return { digest: '', at: 0, status: '未运行', error: '', pushed: false };
    return {
      digest: typeof raw.digest === 'string' ? raw.digest : '',
      at: Number(raw.at) || 0,
      status: typeof raw.status === 'string' ? raw.status : '未运行',
      error: typeof raw.error === 'string' ? raw.error.slice(0, 300) : '',
      pushed: raw.pushed === true,
    };
  } catch { return { digest: '', at: 0, status: '未运行', error: '', pushed: false }; }
}

// 同步信息写进 localStorage：代理设置里能直接看到上次结果、摘要、写入 Drive 与否和失败原因。
function setSyncStatus(status, error = '', pushed = false, digest = syncMeta.digest) {
  syncMeta = { digest, at: Date.now(), status, error: String(error || '').slice(0, 300), pushed };
  try { localStorage.setItem(SYNC_KEY, JSON.stringify(syncMeta)); } catch { /* 配额满不影响同步 */ }
  renderSyncInfo();
}

function renderSyncInfo() {
  const el = $('#sync-info');
  if (!el) return;
  const when = syncMeta.at ? new Date(syncMeta.at).toLocaleString('zh-CN') : '尚未运行';
  const lines = [
    `状态：${syncMeta.status || '未运行'}`,
    `上次同步：${when}`,
    `摘要：${syncMeta.digest ? syncMeta.digest.slice(0, 16) + '…' : '无'} · ${syncMeta.pushed ? '已写入 Drive' : '本次未写入'}`,
  ];
  if (syncMeta.error) lines.push(`失败原因：${syncMeta.error}`);
  el.textContent = lines.join('\n');
}

async function sha256hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// 本地改动落盘后延时同步；同步自己写的盘不再触发，避免来回推。
function persist() {
  store.write();
  scheduleSync();
}

function scheduleSync() {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => cloudSync(), SYNC_DEBOUNCE);
}

async function cloudSync(manual = false) {
  if (syncing || (!manual && Date.now() - lastSyncAt < SYNC_MIN_GAP)) return;
  if (!bridgeVersion) {
    setSyncStatus('失败', '未检测到视频工具箱 v3.35.51+ 的同步桥');
    if (manual) toast('未检测到视频工具箱 v3.35.51+，更新脚本后刷新本页');
    return;
  }
  syncing = true;
  lastSyncAt = Date.now();
  const btn = $('#btn-sync');
  btn.disabled = true;
  btn.textContent = '同步中…';
  try {
    const pulled = await syncMessage('pull');
    syncNeedsConnect = false;
    const before = JSON.stringify(store.syncDoc());
    const merged = store.applySync(pulled.library?.doc || null, pulled);
    if (JSON.stringify(store.syncDoc()) !== before) { store.write(); render(); }
    const text = JSON.stringify(store.syncDoc());
    const digest = await sha256hex(text);
    const pushed = digest !== (pulled.library?.digest || '');
    if (pushed) await syncMessage('push', { snapshot: text, digest });
    setSyncStatus(pushed ? '完成 · 已写入 Drive' : '完成 · 两端一致', '', pushed, digest);
    if (manual) toast(`云端同步完成：${merged.items} 部 · 屏蔽 ${merged.blacklist} 项 · 记录 ${merged.progress} 条`);
  } catch (err) {
    const msg = String(err?.message || err);
    syncNeedsConnect = /尚未连接 Google|授权|authorization/i.test(msg);
    setSyncStatus('失败', msg);
    if (manual) toast(`云端同步失败：${msg}`);
    else console.warn('云端同步失败：', msg);
  } finally {
    syncing = false;
    btn.disabled = false;
    btn.textContent = syncNeedsConnect ? '连接 Google' : '云端同步';
  }
}

function loadSettings() {
  const base = { tpl: DEFAULT_TPL, fallbacks: DEFAULT_FALLBACKS.slice(), playProxy: true, autoLine: false, cacheMB: DEFAULT_CACHE_MB };
  try {
    const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) || 'null');
    if (!raw) return base;
    // 旧版本把公共代理写进了 localStorage：升级后自动剔除，主模板回落到自建 Worker，
    // 用户手填的自定义 Worker 不受影响。
    const legacy = (x) => typeof x === 'string' && x.includes('{url}') && !isLegacyPublicTpl(x);
    return {
      tpl: legacy(raw.tpl) ? raw.tpl : base.tpl,
      fallbacks: Array.isArray(raw.fallbacks) ? raw.fallbacks.filter(legacy).slice(0, 4) : base.fallbacks,
      playProxy: raw.playProxy !== false,
      autoLine: raw.autoLine === true,
      cacheMB: cacheBudgetMB(raw.cacheMB ?? DEFAULT_CACHE_MB),
    };
  } catch { return base; }
}

function saveSettings() {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

function loadFilter() {
  try {
    const raw = JSON.parse(localStorage.getItem(FILTER_KEY) || 'null');
    if (!raw) return { ...DEFAULT_CATALOG };
    const out = { ...DEFAULT_CATALOG };
    for (const k of Object.keys(out)) {
      const v = raw[k];
      if (k === 'page') out.page = Math.max(1, parseInt(v, 10) || 1);
      else if (typeof v === 'string' && v.length <= 40) out[k] = v;
    }
    return out;
  } catch { return { ...DEFAULT_CATALOG }; }
}

function saveFilter() {
  localStorage.setItem(FILTER_KEY, JSON.stringify(state.cat));
}

function templates() { return [settings.tpl, ...settings.fallbacks]; }

/* ── 诊断日志：只留本页内存，用户主动导出，绝不上传 ──
   记录桥/验证、抓取失败、选路、广告标记、解析与缓存结果，方便把一份 txt 交给排查。 */
const LOG_LIMIT = 400;
const logLines = [];
function logEvent(kind, detail = '', level = 'info') {
  const text = String(detail || '').slice(0, 500), at = Date.now();
  const last = logLines[logLines.length - 1];
  // 同一条消息在 1.5 秒内重复出现（例如抽屉反复重绘）只记一次，别把日志刷满。
  if (last && last.kind === kind && last.detail === text && at - last.at < 1500) return;
  logLines.push({ at, level, kind, detail: text });
  if (logLines.length > LOG_LIMIT) logLines.splice(0, logLines.length - LOG_LIMIT);
  renderLogView();
  renderActivity();
}
/* ── 全站状态条 ──
   用户不该靠猜「页面是不是卡了」：把当前阶段的文字、n/N 进度条、已进行秒数
   直接从真实状态推导出来，长任务每有进展就刷新；播放器里也镜像同一条。 */
let bridgeVerifyAt = 0;
let activityPhase = '', activityPhaseAt = 0;
function activityStatus() {
  const now = Date.now();
  const last = logLines[logLines.length - 1];
  let phase = 'idle', text = '', detail = '', done = 0, total = 0, level = 'info', at = 0, busy = false;
  if (state.swWaiting) {
    phase = 'sw'; busy = true; at = state.swAt || now;
    text = '正在等 Service Worker 接管本页（播放代理准备中）';
    detail = '最多等 10 秒；等不到会改用直连地址起播并实测线路';
  } else if (state.download && Number(state.download.total)) {
    phase = 'download'; busy = true; at = state.download.at || now;
    done = Number(state.download.done) || 0; total = Number(state.download.total) || 0;
    text = `正在打包下载本集影片（${done}/${total} 片）`;
    detail = `${Math.round((Number(state.download.bytes) || 0) / 1024 / 1024)} MB · 从本地缓存拼出可剪辑的文件`;
  } else if (bridgeVerifying) {
    phase = 'bridge'; busy = true; at = bridgeVerifyAt || now;
    text = '正在等浏览器验证（工具箱打开【共青春】验证页）';
    detail = catalogBootTries
      ? `目录已自动重试 ${catalogBootTries}/${CATALOG_RETRY_MAX} 次，验证完成会自动继续`
      : '验证完成会自动继续，不用刷新';
    if (catalogBootTries) { done = catalogBootTries; total = CATALOG_RETRY_MAX; }
  } else if (state.lineBusy) {
    phase = 'lines'; busy = true; at = state.lineTestAt || state.lineMeasureAt || now;
    done = Number(state.lineTestDone) || 0; total = Number(state.lineTestTotal) || 0;
    text = total ? `正在测 ${total} 条线路的可播 / 速度 / 画质` : '正在测全部线路的可播 / 速度 / 画质';
    detail = '测完自动选最佳线路，广告线路仍是备选';
  } else if (state.busy) {
    phase = 'catalog'; busy = true; at = state.busyAt || now;
    text = `正在抓取频道目录第 ${state.cat?.page || 1} 页…`;
    detail = catalogBootTries ? `已自动重试 ${catalogBootTries}/${CATALOG_RETRY_MAX} 次，不用点刷新` : '通过工具箱桥读取原站，验证期会自动重试';
    if (state.catBatchBusy) detail = `本批 ${state.catBatch?.done || 0}/${CAT_BATCH_PAGES} 页 · ${detail}；滚过 ${CAT_BATCH_TRIGGER_PAGES} 页再拉下一批`;
  } else if (state.cache && Number(state.cache.total) > Number(state.cache.done || 0)) {
    phase = 'cache'; busy = true; at = state.cacheAt || now;
    done = Number(state.cache.done) || 0; total = Number(state.cache.total) || 0;
    text = `正在后台缓冲${state.cache.label || '本集'}分片`;
    detail = `${done}/${total} 片 · ${Math.round((Number(state.cache.bytes) || 0) / 1024 / 1024)} MB`;
  } else if (state.uiNote && now - (state.uiNoteAt || 0) < 4000) {
    phase = 'notice'; at = state.uiNoteAt || now;
    text = state.uiNote;
    detail = '短提示已并入本状态条，下方不再弹横条';
  } else if (playCtx) {
    phase = 'playing'; at = playCtx.startedAt || now;
    text = `正在播放 ${playCtx.item?.title || ''} · 第${playCtx.number}集 · ${playCtx.ep?.source || playCtx.ep?.sid || '默认'}线`;
    detail = '换源 / 诊断 / 重新解析选集都在视频内';
  } else {
    phase = 'idle'; at = last?.at || now;
    text = last ? `就绪 · 最近：${last.kind} · ${String(last.detail || '').slice(0, 64)}` : '就绪 · 正在准备目录';
    level = last?.level === 'warn' ? 'warn' : 'info';
  }
  if (phase !== activityPhase) { activityPhase = phase; activityPhaseAt = now; }
  const since = Math.max(0, Math.round((now - (at || activityPhaseAt)) / 1000));
  const progress = total ? `${done}/${total} · ` : '';
  const time = busy ? `${progress}已进行 ${since}s`
    : phase === 'playing' ? `已播放 ${since}s` : (last ? `${since}s 前` : '');
  return { phase, text, detail, done, total, level, busy, time };
}
function renderActivity() {
  if (typeof $ !== 'function') return;
  const st = activityStatus();
  for (const root of [$('#activity'), $('#player-activity')]) {
    if (!root) continue;
    const textEl = root.querySelector?.('.activity-text'), timeEl = root.querySelector?.('.activity-time');
    const bar = root.querySelector?.('.activity-bar'), fill = bar?.querySelector?.('i');
    if (textEl) textEl.textContent = st.text + (st.detail ? ` · ${st.detail}` : '');
    if (timeEl) timeEl.textContent = st.time;
    root.classList?.toggle?.('busy', st.busy);
    root.classList?.toggle?.('warn', st.busy && st.level === 'warn');
    bar?.classList?.toggle?.('indeterminate', st.busy && !st.total);
    bar?.classList?.toggle?.('done', !st.busy);
    if (fill?.style) fill.style.width = st.total
      ? `${Math.min(100, Math.round(st.done / st.total * 100))}%` : (!st.busy ? '100%' : '');
  }
  // 空目录页也要说清「现在在做什么」，别只留一句「这一页没有卡片」。
  const empty = $('#empty'), hint = $('#empty-hint');
  if (hint && empty && !empty.classList?.contains?.('hidden')) {
    hint.textContent = `现在：${st.text}${st.detail ? ` · ${st.detail}` : ''}${st.time ? `（${st.time}）` : ''}。`
      + `\n${typeof emptyHintBase === 'undefined' ? '换个频道或筛选条件，或检查同步过来的屏蔽名单。' : emptyHintBase}`;
  }
}
// 已进行秒数每秒跳动一次，即使没有新日志也能看出页面活着、没卡住。
if (typeof setInterval === 'function') setInterval(renderActivity, 1000);

function logText(e) {
  return `${new Date(e.at).toLocaleTimeString('zh-CN', { hour12: false })} [${e.level}] ${e.kind} · ${e.detail}`;
}
function renderLogView() {
  const box = $('#log-view');
  if (box && !$('#modal-settings').classList.contains('hidden')) {
    box.textContent = logLines.slice(-14).map(logText).join('\n') || '暂无日志';
    box.scrollTop = box.scrollHeight;
  }
  renderPlayerDiagnostics();
}
function logExportText() {
  const head = [
    '视频工具箱 · Pages 版诊断日志',
    `导出时间：${new Date().toISOString()}`,
    `页面：${location.href}`,
    `脚本桥：${bridgeVersion ? `已连接 v${bridgeVersion}` : '未检测到'}（需要工具箱 v3.35.51+）`,
    `浏览器：${navigator.userAgent}`,
    `设置：缓存上限 ${settings.cacheMB} MB · 播放代理 ${settings.playProxy ? '开' : '关'} · 自动最佳线路 ${settings.autoLine ? '开' : '关'}`,
    `环境：${navigator.serviceWorker ? 'Service Worker 可用' : 'Service Worker 不可用'} · ${typeof caches !== 'undefined' ? 'Cache Storage 可用' : 'Cache Storage 不可用'}`,
    `共 ${logLines.length} 条（环形上限 ${LOG_LIMIT} 条，刷新页面即清空；日志不上传、不进 Drive）`,
    '──────────────────────────────────────────',
  ];
  return head.join('\n') + '\n' + logLines.map(logText).join('\n');
}
function logFileName() {
  const d = new Date(), p = (n) => String(n).padStart(2, '0');
  return `vtb-log-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.txt`;
}
function downloadLog() {
  const url = URL.createObjectURL(new Blob([logExportText()], { type: 'text/plain;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url; a.download = logFileName();
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast('诊断日志已导出（只在本机，不上传）');
}
async function copyLog() {
  try {
    await navigator.clipboard.writeText(logExportText());
    toast('诊断日志已复制，可直接粘贴给排查');
  } catch { toast('复制失败，请点「导出日志」'); }
}

function toast(msg) {
  logEvent('ui', msg);
  // 下方那条会闪一下就没的横条已删除：短提示统一并入顶部状态条，不再有第二个状态条。
  state.uiNote = String(msg || '');
  state.uiNoteAt = Date.now();
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { state.uiNote = ''; renderActivity(); }, 4000);
  renderActivity();
}

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

function fmtTime(sec) {
  const n = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(n / 3600), m = Math.floor(n % 3600 / 60), s = n % 60;
  const pad = (x) => String(x).padStart(2, '0');
  return (h ? `${h}:` : '') + `${pad(m)}:${pad(s)}`;
}

// 并发上限固定的有界映射：探活不把代理和浏览器一次打满。
function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const i = cursor++;
      out[i] = await fn(items[i], i);
    }
  });
  return Promise.all(workers).then(() => out);
}

// 主清单里的 BANDWIDTH / RESOLUTION 是现成的画质线索，用来给线路排优先级。
// 媒体清单通常没有 BANDWIDTH/RESOLUTION：用 #EXTINF 时长与分片 Content-Length 估带宽，
// 让「通过验证」的线路也有画质线索可显示，而不是一律写画质未验证。
function segmentBitrateHint(text, length) {
  const dur = Number(/#EXTINF:\s*([0-9.]+)/i.exec(String(text || ''))?.[1] || 0);
  const bytes = Number(length) || 0;
  if (!(dur > 0) || !(bytes > 0)) return 0;
  const bw = Math.round(bytes * 8 / dur);
  return bw >= 100000 && bw <= 50000000 ? bw : 0;
}
function playlistQuality(text) {
  const inf = /#EXT-X-STREAM-INF:[^\n]*/i.exec(String(text || ''));
  if (!inf) return { bandwidth: 0, height: 0 };
  const bw = /BANDWIDTH=(\d+)/i.exec(inf[0]);
  const rs = /RESOLUTION=\d+x(\d+)/i.exec(inf[0]);
  return { bandwidth: bw ? Number(bw[1]) : 0, height: rs ? Number(rs[1]) : 0 };
}

// 集数 = 不同集号；链接数 = 线路 × 集数，两者不是一回事。
function episodeStats(item) {
  const eps = detailEpisodes(item);
  return {
    episodes: new Set(eps.map((e) => e.ep)).size,
    sources: new Set(eps.map((e) => e.source || '默认')).size,
    links: eps.length,
  };
}

function decodeBody(buf, contentType) {
  const head = new TextDecoder('latin1').decode(new Uint8Array(buf, 0, Math.min(2048, buf.byteLength)));
  let charset = /charset\s*=\s*["']?([a-z0-9_-]+)/i.exec(contentType || '')?.[1];
  if (!charset) charset = /<meta[^>]+charset\s*=\s*["']?([a-z0-9_-]+)/i.exec(head)?.[1] || 'utf-8';
  try { return new TextDecoder(charset).decode(new Uint8Array(buf)); }
  catch { return new TextDecoder('utf-8').decode(new Uint8Array(buf)); }
}

function proxyHref(target, tpl, referer) {
  return tpl.replace('{url}', encodeURIComponent(target))
    .replace('{referer}', encodeURIComponent(referer || new URL(target).origin + '/'));
}

// 同一 URL 的并发/短时重复请求合并成一次，别让 8 条线路把桥打成一堆重复的验证和接力。
async function fetchViaProxy(target, referer = '') {
  const key = `${target}|${referer}`;
  if (htmlPending.has(key)) return htmlPending.get(key);
  const p = fetchViaProxyRaw(target, referer).finally(() => htmlPending.delete(key));
  htmlPending.set(key, p);
  return p;
}
// 影片站 HTML 常被 WAF 挡机房 IP：用户脚本桥是主通道，公共代理已确认全 403/404、不再列入模板。
// 桥在却失败时直接报错，不再拿一串必被 WAF 拦的 404 当「地址失效」。
async function fetchViaProxyRaw(target, referer = '') {
  const errors = [];
  let bridgeHost = false;
  try { bridgeHost = BRIDGE_HOSTS.some((re) => re.test(new URL(target).hostname)); } catch { /* 非白名单域名直接走代理模板 */ }
  if (bridgeVersion && bridgeHost) {
    try {
      // 线路测试是一串连续请求（最多 16 条、并发 2），任何一条被 12 秒快超时掐掉
      // 都会被记成「本次没测到」，看起来就是「源测试没测完就关了」。整轮测试期间一律给足超时。
      const ms = bridgeVerifying || state.lineBusy ? BRIDGE_VERIFY_TIMEOUT
        : (bridgeWarm && Date.now() >= bridgeGraceUntil ? BRIDGE_FAST_TIMEOUT : BRIDGE_TIMEOUT);
      const text = await bridgeFetch(target, referer, ms);
      bridgeWarm = true; bridgeVerifying = false; verifyFailed = null;
      return text;
    } catch (err) {
      errors.push(`用户脚本桥: ${err.message}`);
      logEvent('bridge', `桥抓取失败 ${target}：${err.message}`, 'warn');
      window.postMessage({ [BRIDGE_TAG]: 1, kind: 'ping' }, '*');
      // 验证期间超时的那一次要记下来：脚本发 ready 后自动重试，不用用户刷新或再点一次。
      if (bridgeVerifying || /无响应/.test(err.message)) {
        verifyFailed = { target, referer, at: Date.now(), epHref: state.episode?.href || '' };
      }
      const wait = bridgeVerifying ? '正在等浏览器验证，通过后会自动重试' : '等浏览器验证完成再重试';
      throw new Error(`影片站页面抓取失败：工具箱 v3.35.51+ 已启用的话，${wait}（代理的 403/404 多为 WAF 拦截，不是地址失效） → ${errors.join(' | ')}`);
    }
  }
  for (const tpl of templates()) {
    try {
      const res = await fetch(proxyHref(target, tpl, referer), { signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = decodeBody(await res.arrayBuffer(), res.headers.get('content-type'));
      if (text.length < 100) throw new Error('响应过短，可能被代理拦截');
      if (!/<html|<!doctype/i.test(text)) throw new Error('响应不是页面');
      return text;
    } catch (err) {
      let host = tpl;
      try { host = new URL(tpl).hostname; } catch { /* 坏模板也记下来 */ }
      errors.push(`${host}: ${err.message}`);
      logEvent('proxy', `${host}: ${err.message}（403/404 多为 WAF 拦截）`, 'warn');
    }
  }
  const hint = bridgeHost
    ? '影片站页面抓取失败：请打开一个该站标签页、确认工具箱 v3.35.51+ 已启用后刷新本页；若正在浏览器验证，等验证标签页通过后再重试（代理的 403/404 是 WAF 拦截，不是地址失效）'
    : '抓取通道全部失败';
  throw new Error(`${hint} → ${errors.join(' | ')}`);
}

function assetUrl(target, referer = '') {
  const q = new URLSearchParams({ url: target });
  if (settings.tpl !== DEFAULT_TPL) q.set('tpl', settings.tpl);
  if (referer) q.set('referer', referer);
  return new URL('__vtb__/asset', SCOPE).href + '?' + q;
}

async function notifyCachePolicy() {
  try {
    navigator.serviceWorker?.controller?.postMessage?.({
      type: 'cachePolicy', enabled: !!settings.cacheMB,
      limit: Math.min(1600, Math.max(1, Math.floor(cacheBudgetBytes(settings.cacheMB) / (256 * 1024)) || 1)),
    });
  } catch { /* 老版 SW 不认，也不影响播放 */ }
}

function ensureSW() {
  if (!('serviceWorker' in navigator)) return false;
  if (swReady) return swReady;
  const sw = navigator.serviceWorker;
  // clients.claim() 接管当前页可能晚一拍：首个 __vtb__/asset 请求若在这之前发出，
  // 会拿到 GitHub Pages 的 404，hls.js 就报 networkError/manifestLoadError 整批播不了。
  const pending = sw.register(new URL('sw.js', import.meta.url))
    .then(() => sw.ready)
    .then(async (reg) => {
      if (sw.controller) return true;
      state.swWaiting = true; state.swAt = Date.now(); renderActivity();
      // 激活完再补一次 claim：首次安装时页面可能还没被 clients.claim() 覆盖。
      try { reg.active?.postMessage?.({ type: 'claim' }); } catch { /* 老版 SW 不认，也不影响 */ }
      let changed = false;
      const onChange = () => { changed = true; };
      sw.addEventListener?.('controllerchange', onChange, { once: true });
      try {
        for (let i = 0; i < 100 && !sw.controller && !changed; i++) {
          await new Promise((r) => setTimeout(r, 100));
        }
      } finally { sw.removeEventListener?.('controllerchange', onChange); }
      state.swWaiting = false; renderActivity();
      notifyCachePolicy();
      const ok = !!sw.controller;
      if (!ok) logEvent('bridge', 'Service Worker 已就绪但还没接管本页，播放/探活改用直连实测', 'warn');
      return ok;
    })
    .catch((err) => {
      state.swWaiting = false; renderActivity();
      console.warn('SW 注册失败：', err); return false;
    });
  swReady = pending;
  // 只在本次判定里缓存，不把「没接管」钉死一整场：15 秒后可以重新尝试接管。
  pending.then((ok) => {
    if (!ok) setTimeout(() => { if (swReady === pending) swReady = null; }, 15000);
  });
  return pending;
}

/* ── 分片预缓冲：按集顺序缓存 m3u8 分片，本集缓存完自动接下一集 ── */
/* 播放、探活、预缓冲与下载必须用同一个地址口径：SW 接管时走 __vtb__/asset，
   没接管（浏览器验证/首装）时用播放器真正在播的直连地址，否则会撞 Pages 404，
   看起来就是「缓存没缓到东西、下载影片也没反应」。 */
async function mediaSource(stream, href = '') {
  if (!stream?.url) return '';
  const viaSW = settings.playProxy && await ensureSW();
  return viaSW ? assetUrl(stream.url, stream.referer || href) : stream.url;
}
/* 直连分片可能被页面 CORS 拦下：先直取，再走与播放代理同款的自建 Worker 模板取二进制。 */
async function segmentResponse(url, referer = '') {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(20000) });
    if (r.ok) return r;
  } catch { /* 继续试代理通道 */ }
  for (const tpl of (typeof templates === 'function' ? templates() : [])) {
    try {
      const r = await fetch(proxyHref(url, tpl, referer), { signal: AbortSignal.timeout(20000) });
      if (r.ok) return r;
    } catch { /* 下一个模板 */ }
  }
  throw new Error(`分片取不到：${url}`);
}
function cacheLabel(c) {
  if (!settings.cacheMB) return '分片预缓冲：关（在「代理设置」里开启）';
  if (!c) return `预缓冲 · 上限 ${settings.cacheMB} MB · 等待本集清单`;
  const mb = (n) => `${Math.round(n / 1024 / 1024)} MB`;
  const pct = c.total ? Math.min(100, Math.round(c.done / c.total * 100)) : 0;
  return `${c.label} ${c.done}/${c.total} 片 · ${mb(c.bytes)}/${mb(c.budget)}${c.note ? ` · ${c.note}` : ` · ${pct}%`}`;
}
function renderCacheMeter() {
  const c = state.cache;
  cacheSnapshot(c);
  const info = $('#cache-usage');
  if (info && !$('#modal-settings').classList.contains('hidden')) info.textContent = cacheLabel(c) + cacheDoneText('；');
  const box = $('#cache-meter');
  if (!box) return;
  const label = box.querySelector('.cache-label');
  if (label) label.textContent = cacheLabel(c);
  else box.textContent = cacheLabel(c);
  const pct = c?.total ? Math.min(100, Math.round(c.done / c.total * 100)) : 0;
  const bar = box.querySelector('.cache-bar > i');
  if (bar) bar.style.width = `${pct}%`;
}
async function refreshCacheUsage() {
  try {
    const usage = await cacheUsage(await openCache());
    const info = $('#cache-usage');
    if (info) info.textContent = `${cacheLabel(state.cache)}（缓存内 ${usage.entries} 片）${cacheDoneText('；')}`;
  } catch { /* Cache Storage 不可用时静默 */ }
}

/* ── 哪一集已经缓冲好：按集记分片清单，用 Cache Storage 真实条目核对 ──
   只记清单，不把视频写进 localStorage；缓存被淘汰/清空后标记会自动消失。 */
function cacheEpisodeKey(item, ep) {
  return `${item?.id || item?.siteId || ''}:${ep?.source || ep?.sid || '默认'}:${ep?.ep || ''}`;
}
function cacheSnapshot(c) {
  if (!c?.key || !state.cacheTracks) return;
  const prev = state.cacheTracks.get(c.key) || {};
  state.cacheTracks.set(c.key, {
    ...prev, key: c.key, label: c.label || prev.label || '', urls: c.urls || prev.urls || [],
    src: c.src || prev.src || '',
    cached: c.done || 0, total: c.total || prev.total || 0, complete: c.complete === true,
  });
  paintCachedBadges();
}
function cacheDoneList() {
  const item = playCtx?.item || state.detail;
  const prefix = `${item?.id || item?.siteId || ''}:`;
  return [...(state.cacheTracks?.values() || [])]
    .filter((t) => t.complete && t.total > 0 && t.cached >= t.total && t.key.startsWith(prefix))
    .map((t) => t.label);
}
function cacheDoneText(sep = '') {
  const list = cacheDoneList();
  return list.length ? `${sep}已缓冲完 ${list.length} 集：${list.join('、')}` : '';
}
function paintCachedBadges() {
  const box = $('#player-episodes');
  const tracks = state.cacheTracks || new Map();
  for (const b of box?.querySelectorAll?.('button[data-cache-key]') || []) {
    const t = tracks.get(b.dataset.cacheKey);
    const full = !!(t && t.complete && t.total > 0 && t.cached >= t.total);
    b.classList.toggle('cached', full);
    b.classList.toggle('caching', !!t && !full && t.cached > 0);
    b.dataset.cacheTitle ||= b.title;
    const base = b.dataset.cacheTitle;
    b.title = full ? `${base}\n✓ 整集已缓冲完，可无缝起播`
      : (t?.cached ? `${base}\n预缓冲 ${t.cached}/${t.total} 片` : base);
  }
  const show = $('#cache-done');
  if (show) {
    const list = cacheDoneList();
    show.textContent = list.length ? `已缓冲完 ${list.length} 集：${list.join('、')}`
      : '已缓冲完：暂无（整集缓冲完会在这里列出）';
    show.title = list.length ? `这些集的分片都在本浏览器缓存里：${list.join('、')}` : '';
  }
}
async function refreshCachedBadges() {
  if (typeof caches === 'undefined' || !state.cacheTracks?.size) return;
  try {
    const cache = await openCache();
    const keys = await cache.keys();
    const present = new Set(keys.map((k) => k?.url || String(k)));
    for (const [key, t] of state.cacheTracks) {
      if (!t.urls?.length) continue;
      const n = t.urls.reduce((a, u) => a + (present.has(u) ? 1 : 0), 0);
      if (!n) { state.cacheTracks.delete(key); continue; }
      t.cached = n; t.total = t.urls.length; t.complete = n === t.urls.length;
    }
    paintCachedBadges();
  } catch { /* Cache Storage 不可用时静默 */ }
}

// 每次起播重置进度并开一条新的缓存任务；换集/关播放器会由 token 与 gen 作废旧任务。
function startSegmentCache(plan) {
  const gen = playCtx?.gen;
  state.cache = null; state.cacheAt = 0;
  renderCacheMeter();
  if (!settings.cacheMB || !plan?.best || plan.best.type !== 'm3u8'
      || typeof caches === 'undefined') return;
  const token = ++cacheToken;
  runSegmentCache(plan, gen, token).catch((err) => console.warn('分片预缓冲失败：', err.message));
}
async function runSegmentCache(plan, gen, token) {
  let cache;
  try { cache = await openCache(); } catch { return; }
  const alive = () => token === cacheToken && gen === playCtx?.gen;
  if (!alive()) return;
  const budget = cacheBudgetBytes(settings.cacheMB);
  const usage = await cacheUsage(cache);
  if (!alive()) return;
  const label = () => plan.ep.label || `第${plan.ep.ep}集`;
  const epKey = cacheEpisodeKey(plan.item, plan.ep);
  const withKey = (c) => ({ ...c, key: epKey, urls, src, complete: false });
  const src = await mediaSource(plan.best, plan.ep.href);
  if (!alive()) return;
  // SW 没接管时改用直连地址（播放器本来就在用），不再跳过预缓冲。
  let urls;
  try { urls = await segmentUrls(src); } catch (err) {
    state.cache = withKey({ label: label(), done: 0, total: 0, bytes: usage.bytes, budget, note: `清单读取失败：${err.message}` });
    renderCacheMeter(); return;
  }
  if (!alive() || !urls.length || usage.bytes >= budget) {
    state.cache = withKey({ label: label(), done: 0, total: urls.length, bytes: usage.bytes, budget,
      note: usage.bytes >= budget ? '已达上限，可点「清空缓存」' : '没有可缓存的分片' });
    renderCacheMeter(); return;
  }
  // 从当前播放位置附近开始，已缓存的直接跳过，避免和正在播的分片抢带宽。
  const video = $('#video'), dur = Number(video.duration);
  const start = Number.isFinite(dur) && dur > 0
    ? Math.max(0, Math.floor(video.currentTime / dur * urls.length) - 1) : 0;
  state.cache = withKey({ label: label(), done: Math.min(start, urls.length), total: urls.length,
    bytes: usage.bytes, budget, note: '本集' });
  renderCacheMeter();
  const progress = (p) => {
    if (!alive()) return;
    state.cache = withKey({ ...state.cache, ...p, label: label(), budget, note: '本集' });
    if (!state.cacheAt) state.cacheAt = Date.now();
    renderCacheMeter(); renderActivity();
  };
  const out = await cacheSegments(urls, { cache, budget, startIndex: start, usedBytes: usage.bytes,
    concurrency: 2, fetchImpl: (u) => segmentResponse(u, plan.best.referer || plan.ep.href),
    onProgress: progress, shouldStop: () => !alive() });
  if (!alive()) return;
  // out.done 从 start 起算；start > 0 时片头并未下载/验证，不能算整集已缓冲完。
  const firstDone = start === 0 && !out.stopped && !out.failed && out.done >= out.total;
  state.cache = { key: epKey, urls, src, complete: firstDone, label: label(), done: out.done, total: out.total,
    bytes: out.bytes, budget,
    note: out.stopped ? '已达上限' : out.failed ? `本集完（${out.failed} 片失败）`
      : start > 0 ? '本集后半段已缓冲（片头未缓存）' : '本集已缓冲完' };
  logEvent('cache', `${label()} ${state.cache.note} · ${out.done}/${out.total} 片 · ${Math.round(out.bytes / 1024 / 1024)} MB`,
    out.failed || out.stopped ? 'warn' : 'info');
  renderCacheMeter();
  // 本集缓冲完 → 如有下一集，先备好它的播放计划（片尾可直接无缝衔接），再接着缓存分片。
  const next = nextEpisode(plan.item, plan.ep);
  if (!next || out.stopped) return;
  let nextPlan = state.nextPlan && state.nextPlan.ep.ep === next.ep ? state.nextPlan : null;
  if (!nextPlan) {
    try { nextPlan = await resolveAndProbe(next, plan.item, { probe: false }); } catch { return; }
  }
  if (!alive() || !nextPlan?.best) return;
  if (!state.nextPlan || state.nextPlan.ep.ep !== next.ep) {
    state.nextPlan = nextPlan;
    await warmNext(nextPlan); // 片头也有一小段即时缓冲，衔接时不黑屏
    $('#btn-next-ep').classList.add('ready');
  }
  const nextSrc = await mediaSource(nextPlan.best, nextPlan.ep.href);
  let nextUrls;
  try { nextUrls = await segmentUrls(nextSrc); }
  catch { return; }
  if (!alive() || !nextUrls.length) return;
  const used = await cacheUsage(cache);
  if (!alive() || used.bytes >= budget) return;
  const nextLabel = nextPlan.ep.label || `第${nextPlan.ep.ep}集`;
  const nextKey = cacheEpisodeKey(plan.item, nextPlan.ep);
  const withNext = (c) => ({ ...c, key: nextKey, urls: nextUrls, src: nextSrc, complete: false });
  state.cache = withNext({ label: nextLabel, done: 0, total: nextUrls.length, bytes: used.bytes, budget, note: '下一集' });
  renderCacheMeter();
  const nextOut = await cacheSegments(nextUrls, { cache, budget, usedBytes: used.bytes, concurrency: 2,
    fetchImpl: (u) => segmentResponse(u, nextPlan.best.referer || nextPlan.ep.href),
    onProgress: (p) => {
      if (!alive()) return;
      state.cache = withNext({ ...state.cache, ...p, label: nextLabel, budget, note: '下一集' });
      renderCacheMeter();
    }, shouldStop: () => !alive() });
  if (!alive()) return;
  const nextDone = !nextOut.stopped && !nextOut.failed && nextOut.done >= nextOut.total;
  state.cache = { key: nextKey, urls: nextUrls, src: nextSrc, complete: nextDone,
    label: nextLabel, done: nextOut.done, total: nextOut.total, bytes: nextOut.bytes,
    budget, note: nextOut.stopped ? '已达上限' : nextOut.failed ? `下一集完（${nextOut.failed} 片失败）` : '下一集已缓冲完' };
  logEvent('cache', `${nextLabel} ${state.cache.note} · ${nextOut.done}/${nextOut.total} 片 · ${Math.round(nextOut.bytes / 1024 / 1024)} MB`,
    nextOut.failed || nextOut.stopped ? 'warn' : 'info');
  renderCacheMeter();
}

/* 详情默认只留封面、简介与选集；线路评分/地址诊断收进可展开的「诊断」。 */
function syncDiagnostics() {
  const on = state.showDiagnostics === true;
  const view = $('#player-diag-view');
  view.classList.toggle('hidden', !on);
  const btn = $('#btn-player-diagnostics');
  btn.classList.toggle('on', on);
  btn.textContent = on ? '收起诊断' : '诊断';
  if (on) renderPlayerDiagnostics();
}
// 「诊断」在播放器内：线路评分 + 最近日志，点「导出日志」能直接拿 txt，不用退出影片。
function renderPlayerDiagnostics() {
  const box = $('#player-diag-view');
  if (!box || box.classList.contains('hidden')) return;
  const ranked = state.lineRanked || [];
  const rank = ranked.map((r) => `${r.name} · ${r.label} · ${r.height ? `${r.height}p` : '画质未知'} · ${Math.round(r.score)} 分`).join('\n');
  box.textContent = `${rank ? `线路评分（本集全部线路）\n${rank}\n──────────────────\n` : ''}`
    + (logLines.slice(-30).map(logText).join('\n') || '暂无日志');
  box.scrollTop = box.scrollHeight;
}
function epStatus(text) {
  const el = $('#ep-status');
  el.textContent = text || '';
  el.classList.toggle('hidden', !text);
}

function coverSrc(item) {
  if (!item.cover) return '';
  return settings.playProxy ? assetUrl(item.cover, item.detailUrl || `${GQC_ORIGIN}/`) : item.cover;
}

function siteName(id) { return SITES[id]?.name || id || '未知'; }

function inLibrary(card) {
  return store.data.items.some((x) => x.site === card.site && x.siteId === card.siteId);
}

let emptyHintBase = '换个频道或筛选条件，或检查同步过来的屏蔽名单。';
function setEmpty(title, hint) {
  emptyHintBase = hint;
  $('#empty-text').textContent = title;
  $('#empty-hint').textContent = hint;
  $('#empty').classList.remove('hidden');
}

function hideEmpty() { $('#empty').classList.add('hidden'); }

// ── 内置频道目录 ────────────────────────────────────────────────────────────

function populateFilters(filters) {
  const map = { channel: '#cat-channel', sort: '#cat-sort', type: '#cat-type', region: '#cat-region', year: '#cat-year' };
  for (const [key, sel] of Object.entries(map)) {
    const el = $(sel);
    const prev = el.value || state.cat[key] || '';
    const opts = filters[key] || [];
    el.innerHTML = opts.map((o) => `<option value="${esc(o.value)}">${esc(o.label)}</option>`).join('');
    el.value = opts.some((o) => o.value === prev) ? prev : (opts[0]?.value || '');
    state.cat[key] = el.value;
  }
}

const CAT_MAX_PAGE = 200; // 无限翻页的硬上限，站点页码识别异常时不至于一直打桥
// 站方分页链接可能没写「下页」，没 next 也按 URL 规则推下一页；知道总页数时不越过它。
function catalogNextPage() {
  const page = Number(state.pager?.current || state.cat.page || 1) + 1;
  const total = Number(state.pager?.totalPages || 0);
  if (total > 0 && page > total) return 0;
  return page > CAT_MAX_PAGE ? 0 : page;
}
function setSentinelHint(text) {
  const el = $('#scroll-sentinel');
  if (el) el.textContent = text;
}
// 自动重试/手动刷新都要重新发一次桥请求：旧请求可能还挂在验证标签页上，
// 直接复用 htmlPending 里的旧 Promise 只会再等一轮超时。
function restartCatalog() {
  if (state.view !== 'catalog' || state.cards.length || state.busy) return false;
  const url = buildListUrl({ ...state.cat, page: state.cat.page });
  htmlPending.delete(`${url}|${GQC_ORIGIN}/`);
  loadCatalogBatch(true);
  return true;
}

/* ── 发现页批量翻页：进场一次加载 10 页；滚过本批 5 页后再加载下一批 10 页 ──
   以前滚动哨兵每触发一次只追加 1 页；现在用本批新增内容的高度算「5 页」位置，
   批次进度写进顶部状态条，桥抖动/空页也不会把无限翻页卡死。 */
const CAT_BATCH_PAGES = 10;
const CAT_BATCH_TRIGGER_PAGES = 5;
function catalogBatchThreshold() {
  const b = state.catBatch;
  if (!b || !(b.span > 0)) return 0;
  return b.base + b.span * (CAT_BATCH_TRIGGER_PAGES / Math.max(1, b.pages));
}
function maybeLoadNextBatch() {
  if (state.view !== 'catalog' || state.catEnd || state.busy || state.catBatchBusy) return false;
  const threshold = catalogBatchThreshold();
  if (!threshold) return false;
  const y = (Number(window.scrollY) || 0) + (Number(window.innerHeight) || 0);
  if (y < threshold) return false;
  loadCatalogBatch(false);
  return true;
}
async function loadCatalogBatch(first = false) {
  if (state.catBatchBusy || state.busy) return;
  const base = Number(document.documentElement?.scrollHeight) || 0;
  const startPage = first ? Number(state.cat.page || 1)
    : Number(state.pager?.current || state.cat.page || 1) + 1;
  const batch = { at: Date.now(), done: 0, added: 0, total: CAT_BATCH_PAGES, pages: 1,
    base, span: 0, startPage, auto: Number(state.catBatch?.auto) || 0 };
  state.catBatch = batch; state.catBatchBusy = true;
  try {
    const step = (fn) => { const before = state.cards.length; return fn().then(() => {
      batch.done++;
      if (state.cards.length > before) batch.added++;
      renderActivity();
    }); };
    if (first) await step(() => loadCatalog());
    while (batch.done < CAT_BATCH_PAGES && !state.catEnd) {
      const page = catalogNextPage();
      if (!page || (state.catFailAt && Date.now() - state.catFailAt < 3000)) break;
      await step(() => loadCatalog(true, page));
    }
  } finally {
    batch.pages = Math.max(1, batch.added || batch.done);
    batch.span = Math.max(0, (Number(document.documentElement?.scrollHeight) || 0) - base);
    state.catBatchBusy = false;
    renderActivity();
    if (batch.added) { batch.auto = 0; logEvent('catalog', `已一次加载 ${batch.done} 页（第 ${batch.startPage} 页起）· 滚过 ${CAT_BATCH_TRIGGER_PAGES} 页再拉下一批 ${CAT_BATCH_PAGES} 页`); }
    // 一批全空/桥抖动时不让用户干等：短暂退避后自动再拉一批，最多 3 次。
    if (!state.catEnd && !batch.added && batch.auto < 3) {
      batch.auto++;
      setTimeout(() => { if (!state.catEnd && state.view === 'catalog') loadCatalogBatch(false); }, 400);
    }
  }
}

async function loadCatalog(append = false, forcedPage = 0) {
  const next = catalogNextPage();
  if (state.busy || (append && (state.catEnd || !next))) return;
  state.busy = true; state.busyAt = Date.now(); renderActivity();
  const page = forcedPage || (append ? next : state.cat.page);
  if (append) setSentinelHint(`正在加载第 ${page} 页…`);
  const url = buildListUrl({ ...state.cat, page });
  $('#cat-meta').textContent = append ? `正在追加第 ${page} 页…` : '正在取共青春影院列表…';
  try {
    const html = await fetchViaProxy(url, `${GQC_ORIGIN}/`);
    const out = parseCatalog(html, url);
    const fromUrl = parseListPath(url);
    if (!append) {
      const total = Number(out.pager?.totalPages || 0);
      state.filters = out.filters;
      state.pager = { ...out.pager, current: out.pager.current || fromUrl?.page || 1,
        next: out.pager.next || (total > 0 && total <= 1 ? '' : buildListUrl({ ...state.cat, page: 2 })) };
      state.cards = out.cards.slice();
      state.catSeen = new Set(out.cards.map((c) => String(c.siteId)));
      state.error = '';
      state.cat.page = out.pager.current || fromUrl?.page || 1;
      state.catEnd = total > 0 && total <= 1;
      state.catMisses = 0;
      state.catFailAt = 0;
      clearTimeout(state.catRetryTimer); state.catRetryTimer = null;
      populateFilters(out.filters);
      saveFilter();
      if (!out.cards.length) state.error = '页面取到了，但没认出影片卡片（网站模板可能改了或代理返回了验证页）';
    } else {
      let added = 0;
      for (const card of out.cards) {
        const id = String(card.siteId);
        if (state.catSeen.has(id)) continue;
        state.catSeen.add(id);
        state.cards.push(card);
        added++;
      }
      const total = Number(out.pager?.totalPages || 0);
      state.pager = { ...out.pager, current: page,
        next: out.pager.next || (total > 0 && page + 1 > total ? '' : buildListUrl({ ...state.cat, page: page + 1 })) };
      state.cat.page = page;
      // 连续 3 页没有新卡片、或已到已知总页数/硬上限才停；不给站方分页链接缺失判死刑。
      state.catMisses = added ? 0 : state.catMisses + 1;
      state.catEnd = state.catMisses >= 3 || (total > 0 && page >= total) || page >= CAT_MAX_PAGE;
      state.catFailAt = 0;
      clearTimeout(state.catRetryTimer); state.catRetryTimer = null;
      if (!added && !state.catEnd) $('#cat-meta').textContent = `第 ${page} 页没有新影片，继续向下滚动`;
    }
  } catch (err) {
    logEvent('catalog', `频道第 ${page} 页抓取失败：${err.message}`, 'warn');
    if (append) {
      state.catFailAt = Date.now();
      state.catMisses++;
      if (state.catMisses >= 3) state.catEnd = true;
      // 退避结束后自动再试一次，用户不必为了一次桥超时再手动滚一下。
      if (!state.catEnd && !state.catRetryTimer) {
        state.catRetryTimer = setTimeout(() => {
          state.catRetryTimer = null;
          onSentinel([{ isIntersecting: true }]);
        }, 3200);
      }
      console.warn('追加下一页失败：', err.message);
    } else { state.cards = []; state.error = err.message; scheduleCatalogRetry(CATALOG_RETRY_MS); }
  } finally {
    state.busy = false;
    render();
    renderActivity();
    if (state.view === 'catalog') setSentinelHint(state.catEnd ? '已经到底啦'
      : `继续向下滚动，自动加载更多（滚过 ${CAT_BATCH_TRIGGER_PAGES} 页再加载 ${CAT_BATCH_PAGES} 页）…`);
  }
}

function changeFilter(key, value) {
  if (key === 'page') state.cat.page = Math.max(1, parseInt(value, 10) || 1);
  else { state.cat[key] = value; state.cat.page = 1; }
  saveFilter();
  loadCatalogBatch(true);
}

function renderCatalog() {
  const grid = $('#grid');
  grid.replaceChildren();
  const pager = state.pager;
  const hidden = store.hiddenIds();
  const cards = state.cards.filter((c) => state.blockPreview || !hidden.has(String(c.siteId)));
  $('#cat-meta').textContent = pager
    ? `已追加到第 ${pager.current} / ${pager.totalPages || '?'} 页 · 共 ${pager.totalItems || '?'} 个影片 · 已加载 ${state.cards.length} 部`
    : '';
  $('#pager').classList.remove('hidden');
  $('#page-info').textContent = `第 ${pager?.current || state.cat.page} 页`;
  $('#page-jump').value = String(pager?.current || state.cat.page);
  $('#page-jump').max = String(pager?.totalPages || 99999);
  $('#page-prev').disabled = !(pager?.prev || (pager?.current || 1) > 1);
  $('#page-next').disabled = state.catEnd;
  $('#scroll-sentinel').classList.toggle('hidden', state.view !== 'catalog');
  if (state.error) {
    const retryHint = catalogBootTries
      ? '正在等浏览器验证并自动重试目录，不用点「刷新」；确认视频工具箱 v3.35.51+ 已启用。'
      : '检查「代理设置」里测通的模板，或点「刷新」重试。';
    setEmpty('频道没加载出来', `${state.error}。${retryHint}`);
    return;
  }
  if (!cards.length) { setEmpty('这一页没有卡片', '换个频道或筛选条件，或检查同步过来的屏蔽名单。'); return; }
  hideEmpty();
  for (const card of cards) {
    const el = document.createElement('div');
    el.className = 'card catalog-card';
    const previewBlocked = state.blockPreview && hidden.has(String(card.siteId));
    if (previewBlocked) el.classList.add('blocked-preview');
    let cover;
    if (card.cover) {
      cover = document.createElement('img');
      cover.className = 'cover';
      cover.loading = 'lazy';
      cover.alt = '';
      cover.src = coverSrc({ cover: card.cover, detailUrl: card.href });
      cover.addEventListener('error', () => {
        if (settings.playProxy && cover.src !== card.cover) cover.src = card.cover;
        else cover.replaceWith(Object.assign(document.createElement('div'), { className: 'cover cover-fallback', textContent: '无封面' }));
      });
    } else {
      cover = Object.assign(document.createElement('div'), { className: 'cover cover-fallback', textContent: '无封面' });
    }
    const body = document.createElement('div');
    body.className = 'card-body';
    body.innerHTML = `<div class="card-title" title="${esc(card.title)}">${esc(card.title)}</div>
      <span class="card-badge" title="${esc(card.badge)}">${esc(card.badge || '共青春影院')}</span>
      <span class="card-note" title="${esc(card.note)}">${esc(card.note || '')}</span>
      ${inLibrary(card) ? '<span class="in-lib">✓ 已在片库</span>' : ''}
      ${previewBlocked
        ? '<button class="card-unblock" title="从共青春影院与本站的同一份名单里解除">解除屏蔽</button>'
        : '<button class="card-block" title="屏蔽这部片，并同步到共青春影院">屏蔽</button>'}`;
    el.append(cover, body);
    if (previewBlocked) {
      body.querySelector('.card-unblock').addEventListener('click', (e) => { e.stopPropagation(); commitUnblock(String(card.siteId)); });
    } else {
      body.querySelector('.card-block').addEventListener('click', (e) => { e.stopPropagation(); blockCard(card); });
    }
    el.addEventListener('click', () => openCatalogCard(card));
    grid.appendChild(el);
  }
}

// ── 我的片库 ────────────────────────────────────────────────────────────────

function filtered() {
  const q = $('#search').value.trim().toLowerCase();
  const site = $('#filter-site').value;
  const hay = (x) => `${x.title} ${x.description || ''} ${(x.tags || []).join(' ')}`.toLowerCase();
  const list = store.list().filter((x) => (!q || hay(x).includes(q)) && (!site || x.site === site));
  const sort = $('#sort').value;
  list.sort((a, b) => sort === 'title' ? a.title.localeCompare(b.title, 'zh')
    : sort === 'added' ? b.addedAt - a.addedAt : b.updatedAt - a.updatedAt);
  return list;
}

function renderLibrary() {
  const list = filtered();
  const cont = new Map(store.continueEntries().map((x) => [x.key, x]));
  $('#count').textContent = `共 ${store.data.items.length} 部 · 显示 ${Math.min(list.length, state.limit)} 部`;
  const grid = $('#grid');
  grid.replaceChildren();
  $('#pager').classList.add('hidden');
  // 片库视图不显示发现页的翻页哨兵，免得「正在加载第 N 页…」一直挂在卡片下方像卡死。
  $('#scroll-sentinel').classList.add('hidden');
  $('#scroll-sentinel').textContent = '';
  if (!store.data.items.length && !cont.size) {
    setEmpty('片库还是空的', '到「发现」里点开一部片，按「加入片库」；状态和标签会同步到 Drive。');
  } else hideEmpty();
  for (const item of list.slice(0, state.limit)) {
    const el = document.createElement('div');
    el.className = 'card';
    const c = cont.get(item.key || makeKey(item.title));
    const pct = c?.dur > 0 ? Math.min(100, c.pos / c.dur * 100)
      : (item.progress?.dur > 0 ? Math.min(100, item.progress.pos / item.progress.dur * 100) : 0);
    const bar = document.createElement('div');
    bar.className = 'progress-bar';
    const fill = document.createElement('i');
    fill.style.width = `${pct}%`;
    bar.appendChild(fill);
    let cover;
    if (item.cover) {
      cover = document.createElement('img');
      cover.className = 'cover';
      cover.loading = 'lazy';
      cover.alt = '';
      cover.src = coverSrc(item);
      cover.addEventListener('error', () => {
        if (settings.playProxy && cover.src !== item.cover) cover.src = item.cover;
        else cover.replaceWith(Object.assign(document.createElement('div'), { className: 'cover cover-fallback', textContent: '无封面' }));
      });
    } else {
      cover = Object.assign(document.createElement('div'), { className: 'cover cover-fallback', textContent: '无封面' });
    }
    const body = document.createElement('div');
    body.className = 'card-body';
    body.innerHTML = `<div class="card-title" title="${esc(item.title)}">${esc(item.title)}</div>
      <div class="card-meta"><span class="badge">${esc(siteName(item.site))}</span>
      <span>${episodeStats(item).episodes} 集</span></div>
      ${c ? `<button class="card-continue" title="从上次的位置继续看">▶ 继续观看 第 ${c.ep} 集 · ${fmtTime(c.pos)}</button>` : ''}`;
    el.append(cover, bar, body);
    if (c) body.querySelector('.card-continue').addEventListener('click', (e) => { e.stopPropagation(); resumeEntry(c, item); });
    el.addEventListener('click', () => openDetail(item.id));
    grid.appendChild(el);
  }
  // 脚本同步来的观看记录里，不在片库的也用下方卡片展示，不再占用顶部横条。
  for (const x of cont.values()) {
    if (x.item || list.slice(0, state.limit).some((i) => (i.key || makeKey(i.title)) === x.key)) continue;
    const el = document.createElement('div');
    el.className = 'card continue-card';
    const bar = document.createElement('div');
    bar.className = 'progress-bar';
    const fill = document.createElement('i');
    fill.style.width = `${x.dur > 0 ? Math.min(100, x.pos / x.dur * 100) : 0}%`;
    bar.appendChild(fill);
    const cover = Object.assign(document.createElement('div'), { className: 'cover cover-fallback', textContent: '继续观看' });
    const body = document.createElement('div');
    body.className = 'card-body';
    body.innerHTML = `<div class="card-title" title="${esc(x.title)}">${esc(x.title)}</div>
      <div class="card-meta"><span class="badge">${esc(siteName(x.site))}</span><span>第 ${x.ep} 集</span></div>
      <button class="card-continue" title="在本页起播">▶ 继续观看 ${fmtTime(x.pos)} / ${fmtTime(x.dur)}</button>`;
    el.append(cover, bar, body);
    const fn = () => resumeEntry(x);
    body.querySelector('.card-continue').addEventListener('click', (e) => { e.stopPropagation(); fn(); });
    el.addEventListener('click', fn);
    grid.appendChild(el);
  }
}

// 卡片「继续观看」用的是 store.continueEntries()：把脚本/云端同步来的
// overlays.progress 与 item.progress 按归一化片名合并，取时间戳较新的一条。
// 详情棋盘以前只看 item.progress 和上次残留的 state.episode，于是「卡片第12集、进去高亮第5集」。
// 这里用同样的键与较新规则取同一份进度，供详情高亮、续播位置、选路与自动重试用。
function effectiveProgress(item) {
  if (!item) return null;
  const key = item.key || makeKey(item.title);
  const local = item.progress || null;
  const remote = (store.data.overlays.progress || []).find((x) => x && x.key === key) || null;
  const x = remote && (!local || (remote.updatedAt || 0) > (local.updatedAt || 0)) ? remote : local;
  if (!x) return null;
  return {
    ep: Math.max(1, parseInt(x.ep, 10) || 1),
    pos: Math.max(0, Number(x.pos) || 0),
    dur: Math.max(0, Number(x.dur) || 0),
    updatedAt: x.updatedAt || 0,
  };
}
// 详情/播放器要选中的那一集：优先当前线路上的这一集，其次同集号的其它线路，最后第 1 集。
function progressEpisode(item, progress = effectiveProgress(item)) {
  const eps = detailEpisodes(item);
  if (!progress) return eps[0] || null;
  return eps.find((e) => e.ep === progress.ep && (e.source || '默认') === (state.source || '默认'))
    || eps.find((e) => e.ep === progress.ep) || eps[0] || null;
}

// 继续观看只落在卡片上：片库条目走站内选集，纯观看记录按站点编号在站内起播。
function resumeEntry(x, item) {
  const it = item || x.item;
  if (it) {
    // 以卡片「继续观看」用的那条记录为准（ep/pos/dur），详情与播放器都对齐到同一集。
    const p = { ep: Math.max(1, Number(x.ep) || 1), pos: Number(x.pos) || 0,
      dur: Number(x.dur) || 0, updatedAt: x.updatedAt || 0 };
    openDetail(it.id);
    const ep = progressEpisode(it, p);
    if (ep) {
      state.episode = ep;
      renderEpisodes(); renderPlayerEpisodes();
      setTimeout(() => loadEpisode(ep), 60);
    }
  } else if (/^\d{1,32}$/.test(String(x.siteId || ''))) {
    openContinue(x);
  } else toast('这条观看记录没有站点编号，无法续播');
}

/* 未在片库的观看记录也只在自己的网站上看：按记录里的集号取详情/选集，
   在本页起播，并把 {ep,pos,dur} 接到播放器的续播位置。 */
async function openContinue(x) {
  toast(`正在打开「${x.title}」第 ${x.ep} 集…`);
  try {
    const detailUrl = `${GQC_ORIGIN}/neirong/${x.siteId}.html`;
    const { meta, parsed } = await fetchDetail(detailUrl);
    const item = previewItem({ title: x.title, cover: '', note: '' }, meta, parsed);
    let ep = meta.episodes.find((e) => e.ep === x.ep);
    if (ep) item.episodes = meta.episodes.filter((e) => (e.source || '默认') === (ep.source || '默认'));
    else {
      const sid = meta.episodes[0]?.sid || '1';
      const href2 = buildPlayUrl('gqc', parsed.origin, String(x.siteId), x.ep, sid);
      if (!href2) throw new Error('这部片暂时没有可用的选集链接');
      ep = { ep: x.ep, label: `第${x.ep}集`, href: href2, source: sid };
      item.episodes = [ep];
    }
    const href = ep.href;
    item.progress = { ep: ep.ep || x.ep, pos: x.pos, dur: x.dur, updatedAt: x.updatedAt || 0 };
    openDetailItem(item, false);
    await loadEpisode(ep);
  } catch (err) {
    toast(`继续观看失败：${err.message}`);
  }
}

function render() {
  if (state.view === 'catalog') renderCatalog();
  else renderLibrary();
  renderActivity();
}

// 无限翻页：发现视图到底追加下一页，我的片库到底多渲染一批卡片。
function onSentinel(entries) {
  if (!entries.some((e) => e.isIntersecting) || state.moreTimer) return;
  state.moreTimer = setTimeout(() => {
    state.moreTimer = null;
    if (state.view === 'catalog') {
      if (state.catBatchBusy) return;
      if (maybeLoadNextBatch()) return;
      if (state.catBatch) { loadCatalogBatch(false); return; }
      const page = catalogNextPage();
      if (!state.busy && !state.catEnd && page && Date.now() - (state.catFailAt || 0) > 3000) loadCatalog(true, page);
    } else if (state.limit < filtered().length) {
      state.limit += 120;
      render();
    }
  }, 120);
}
function initInfiniteScroll() {
  const sentinel = $('#scroll-sentinel');
  if (typeof IntersectionObserver === 'function') {
    new IntersectionObserver(onSentinel, { rootMargin: '800px 0px' }).observe(sentinel);
  }
  // 观察器只在「进入/离开」时触发；再加一个滚动兜底，卡片被屏蔽或高度不变时也能继续翻页。
  window.addEventListener('scroll', () => {
    if (state.view === 'catalog') maybeLoadNextBatch();
    onSentinel([{ isIntersecting:
      window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 800 }]);
  }, { passive: true });
  setSentinelHint(`继续向下滚动，自动加载更多（滚过 ${CAT_BATCH_TRIGGER_PAGES} 页再加载 ${CAT_BATCH_PAGES} 页）…`);
}

function switchView(view) {
  state.view = view;
  $('#tab-catalog').classList.toggle('on', view === 'catalog');
  $('#tab-library').classList.toggle('on', view === 'library');
  $('#catalog-bar').classList.toggle('hidden', view !== 'catalog');
  $('#library-bar').classList.toggle('hidden', view !== 'library');
  render();
  if (view === 'catalog' && !state.cards.length && !state.busy) loadCatalogBatch(true);
}

// ── 详情 / 选集 / 播放 ──────────────────────────────────────────────────────

function modal(id, show) { $(id).classList.toggle('hidden', !show); }

// 一条选集链接只属于一部片：详情页/缓存里混进别部剧的播放页时，宁可丢掉也不能串戏。
function episodeBelongs(item, ep) {
  const own = String(item?.siteId || '');
  const parsed = ep?.href ? parseSiteUrl(ep.href) : null;
  if (!own || !parsed || parsed.kind !== 'play') return true;
  return String(parsed.id) === own;
}
function detailEpisodes(item) {
  return (item?.episodes || []).filter((e) => episodeBelongs(item, e));
}

async function fetchDetail(metaUrl) {
  const parsed = parseSiteUrl(metaUrl);
  if (!parsed || parsed.kind !== 'detail') throw new Error('详情页地址不符合共青春影院规则');
  const html = await fetchViaProxy(parsed.canonical, `${parsed.origin}/`);
  const meta = extractMeta(html, parsed.canonical, parsed.site);
  if (!meta.title) throw new Error('详情页上没找到片名');
  // 桥/代理万一回传了另一部片的详情页，选集已被 id 过滤清空；明确报错而不是显示别部剧的集数。
  if (!meta.episodes.length && /\/(?:bofang|vodplay)\//i.test(html)) {
    throw new Error('抓到的详情页没有本片的选集链接（可能是别部剧/验证页串页），请点卡片重试');
  }
  return { meta, parsed };
}

function previewItem(card, meta, parsed) {
  const now = Date.now();
  return {
    id: `preview:gqc:${parsed.id}`, site: 'gqc', siteId: parsed.id,
    title: meta.title || card.title, cover: meta.cover || card.cover,
    description: meta.description || card.note, meta: meta.meta || {},
    origin: parsed.origin, detailUrl: parsed.canonical,
    hex: '', prefix: '', episodes: detailEpisodes({ siteId: parsed.id, episodes: meta.episodes || [] }), streams: {},
    tags: [],
    progress: { ep: 1, pos: 0, dur: 0, updatedAt: 0 },
    addedAt: now, updatedAt: now, preview: true,
  };
}

async function openCatalogCard(card) {
  toast(`正在取「${card.title}」的详情…`);
  try {
    const { meta, parsed } = await fetchDetail(card.href);
    // 列表懒加载没给封面时，用详情页 og:image 回填到卡片，列表下次渲染就有图。
    if (meta.cover && !card.cover) {
      card.cover = meta.cover;
      if (state.view === 'catalog') render();
    }
    openDetailItem(previewItem(card, meta, parsed), false);
  } catch (err) {
    toast(`详情失败：${err.message}`);
  }
}

function openDetail(id) {
  const item = store.get(id);
  if (item) openDetailItem(item, true);
}

function openDetailItem(item, isLib) {
  // 旧片库快照里可能存着别部剧的选集链接，进详情前统一按 siteId 洗一遍。
  const before = (item.episodes || []).length;
  item.episodes = detailEpisodes(item);
  if (item.episodes.length !== before) logEvent('parse', `已剔除 ${before - item.episodes.length} 条其它影片的选集链接（${item.title}）`, 'warn');
  // 播放器还开着上一部片时先收掉，避免旧 playCtx 的集数/线路混进新详情。
  if (playCtx && playCtx.item?.id !== item.id) closePlayer();
  probeRun++;
  const sameItem = state.detail?.id === item.id;
  state.detail = item;
  state.detailIsLib = isLib;
  document.querySelectorAll('.lib-only').forEach((n) => { n.hidden = !isLib; });
  $('#btn-add-library').classList.toggle('hidden', isLib);
  $('#detail-title').textContent = item.title;
  const img = $('#detail-cover');
  if (item.cover) {
    img.style.display = '';
    img.onerror = () => { if (settings.playProxy && img.src !== item.cover) img.src = item.cover; };
    img.src = coverSrc(item);
  } else { img.removeAttribute('src'); img.style.display = 'none'; }
  $('#detail-info').innerHTML = `
    <div class="kv">${esc(siteName(item.site))} · ${esc(item.meta?.year || '')} ${esc(item.meta?.category || '')} ${esc(item.meta?.region || '')} · ${episodeStats(item).episodes} 集 / ${episodeStats(item).links} 个链接</div>
    <div class="kv"><a href="${esc(item.detailUrl)}" target="_blank" rel="noopener noreferrer">原站详情页 ↗</a> · ${isLib ? `加入 ${new Date(item.addedAt).toLocaleString('zh-CN')}` : '尚未加入片库'}</div>
    <div class="desc">${esc(item.description || '暂无简介')}</div>`;
  state.showDiagnostics = false;
  logEvent('parse', `详情 ${item.title} · ${episodeStats(item).episodes} 集 / ${episodeStats(item).links} 个链接 · ${episodeStats(item).sources} 条线路`);
  syncDiagnostics(); epStatus('');
  if (!sameItem) state.source = '';
  // 卡片与详情必须落在同一集：以卡片「继续观看」的同一份进度重新选集，
  // 不沿用上次打开别集时残留的 state.episode。
  state.episode = progressEpisode(item);
  renderEpisodes();
  renderPlayerEpisodes();
  modal('#modal-detail', true);
}

function renderEpisodes() {
  const item = state.detail;
  if (!item) return;
  const epsAll = detailEpisodes(item);
  const sources = [...new Set(epsAll.map((e) => e.source || '默认'))];
  if (!sources.includes(state.source)) state.source = sources[0] || '';
  $('#ep-sources').innerHTML = sources.map((s) =>
    `<button class="${s === state.source ? 'on' : ''}" data-source="${esc(s)}">${esc(s)}</button>`).join('');
  $('#ep-sources').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => {
    state.source = b.dataset.source; renderEpisodes();
  }));
  const eps = epsAll.filter((e) => (e.source || '默认') === state.source);
  const prog = effectiveProgress(item);
  const curEp = state.episode?.ep || prog?.ep || 1;
  const st = episodeStats(item);
  $('#ep-count').textContent = `${eps.length} 集`;
  $('#ep-count').title = `本线路 ${eps.length} 集 · 全片 ${st.episodes} 集 / ${st.links} 个链接`;
  const box = $('#ep-list');
  box.replaceChildren();
  for (const ep of eps) {
    const btn = document.createElement('button');
    btn.textContent = ep.label || `第${ep.ep}集`;
    btn.title = ep.href;
    if (ep.ep < (prog?.ep || 1)) btn.classList.add('watched');
    if (ep.ep === curEp) btn.classList.add('current');
    btn.addEventListener('click', () => loadEpisode(ep));
    box.appendChild(btn);
  }
  if (!eps.length) box.innerHTML = '<span class="dim">暂无选集链接，点「重新解析选集」从原站重抓。</span>';
}

// 选集一律以「选中的那一集」对象为准：播放地址反查曾把不同线路/相对地址错配到第 1 集。
function findEpisode(item, ref) {
  if (!item) return null;
  const eps = detailEpisodes(item);
  if (ref && typeof ref === 'object') {
    if (eps.includes(ref)) return ref;
    if (ref.href) { const hit = eps.find((e) => e.href === ref.href); if (hit) return hit; }
    if (ref.ep) return eps.find((e) => e.ep === ref.ep && (!ref.source || (e.source || '默认') === ref.source))
      || eps.find((e) => e.ep === ref.ep) || null;
    return null;
  }
  const href = String(ref || '');
  let hit = eps.find((e) => e.href === href);
  if (hit) return hit;
  try {
    const parsed = parseSiteUrl(href);
    if (parsed?.kind === 'play') hit = eps.find((e) => e.ep === parsed.ep && (e.sid || '') === (parsed.sid || ''))
      || eps.find((e) => e.ep === parsed.ep);
  } catch (_) { /* 不是站内播放地址 */ }
  return hit || null;
}

function episodeSequence(item, ep) {
  const source = ep?.source || state.source || '默认';
  const list = detailEpisodes(item).filter((e) => (e.source || '默认') === source);
  const base = list.length ? list : detailEpisodes(item);
  const byEp = new Map();
  for (const e of base) if (!byEp.has(e.ep)) byEp.set(e.ep, e);
  return [...byEp.values()].sort((a, b) => a.ep - b.ep);
}
function nextEpisode(item, ep) {
  if (!item || !ep) return null;
  return episodeSequence(item, ep).find((e) => e.ep > ep.ep) || null;
}
function renderPlayerEpisodes() {
  const box = $('#player-episodes');
  if (!box) return;
  const item = playCtx?.item || state.detail;
  const ep = playCtx?.ep || state.episode;
  const seq = episodeSequence(item, ep);
  const head = document.createElement('div');
  head.className = 'pe-head';
  const lineName = String(ep?.source || ep?.sid || '默认');
  const lineAds = !!linePrefs[lineKey(item, ep)]?.ads;
  head.textContent = `选集 · 线路 ${lineName}${lineAds ? '（有广告）' : ''} · ${seq.length} 集`;
  // 抽屉只负责选集与缓存两行状态；换源/广告标记在播放器内的独立面板。
  // 重绘时把固定元素原样放回去，避免进度条被重建、抽屉格子被挤压。
  const fixed = [...(box.querySelectorAll?.('.pe-fixed') || [])];
  box.replaceChildren(head, ...fixed);
  renderPlayerSources();
  for (const e of seq) {
    const b = document.createElement('button');
    b.textContent = e.label || `第${e.ep}集`;
    b.title = e.href;
    b.dataset.cacheKey = cacheEpisodeKey(item, e);
    if (e.href === ep?.href || e.ep === ep?.ep) b.classList.add('on');
    b.addEventListener('click', () => {
      box.classList.add('hidden');
      loadEpisode(e);
    });
    box.appendChild(b);
  }
  renderCacheMeter();
  paintCachedBadges();
  refreshCachedBadges(); // 用 Cache Storage 真实条目复核「哪一集已缓冲完」
}

// 逐条探活：走与播放完全相同的 __vtb__/asset 通道，m3u8 再探第一片分片。
// HTTP 206 只能说明清单能取；坏线路常返回 200 的假清单或 200 的错误页，
// 所以分片必须返回真视频字节（TS 同步字节 / fMP4 ftyp / 嵌套清单），否则不算可用。
async function probeStream(stream, href) {
  if (!settings.playProxy) return { cls: 'untested', label: '直连（不探活）' };
  // SW 没接管时 __vtb__/asset 会落到 GitHub Pages 的 404；播放器本来就用直连地址起播，
  // 那就探同一条直连地址，实测画质/速度，而不是把六条线路全写成「画质未验证 · 未测速」。
  const viaSW = await ensureSW();
  const target = viaSW ? assetUrl(stream.url, stream.referer || href) : stream.url;
  const started = Date.now();
  const opts = { headers: { Range: 'bytes=0-8191' }, signal: AbortSignal.timeout(PROBE_TIMEOUT) };
  let res, bytes;
  try {
    res = await fetch(target, opts);
    bytes = await readHead(res);
  } catch (err) {
    // 直连 CDN 不给页面 fetch 的 CORS 时，<video>/hls.js 仍可能播得了：不是坏线。
    if (!viaSW && /failed to fetch|networkerror|typeerror|load failed|意外的探活地址/i.test(`${err.name} ${err.message}`)) {
      return { cls: 'unknown', label: '直连抓取被浏览器拦下（播放不受影响），仍可选用' };
    }
    const timeout = /timeout|abort/i.test(`${err.name} ${err.message}`);
    return { cls: 'bad', label: timeout ? '超时' : '连接失败', detail: err.message };
  }
  const ms = Date.now() - started;
  const ctype = (res.headers.get('content-type') || '').toLowerCase();
  if (!res.ok) return { cls: 'bad', label: res.status === 403 ? '防盗链 403' : `HTTP ${res.status}` };
  if (textLike(ctype, bytes)) return { cls: 'bad', label: '返回网页（不是视频）' };
  if (stream.type !== 'm3u8') return { cls: 'ok', label: '可用', detail: `${res.status} · ${ms}ms` };
  const text = new TextDecoder().decode(bytes);
  if (!/#EXTM3U/i.test(text)) return { cls: 'bad', label: '不是 m3u8 清单' };
  const line = firstMediaLine(text);
  if (!line) return { cls: 'warn', label: '清单无分片' };
  let seg;
  try { seg = new URL(line, target).href; } catch { return { cls: 'bad', label: '分片地址无效' }; }
  // 主清单先落到 variant：最多跟一跳，避免无限递归。
  for (let hop = 0; hop < 2; hop++) {
    let r2, chunk;
    try {
      r2 = await fetch(seg, { headers: { Range: 'bytes=0-1023' }, signal: AbortSignal.timeout(PROBE_TIMEOUT) });
      chunk = await readHead(r2);
    } catch (err) {
      return { cls: 'bad', label: '分片不可达', detail: err.message };
    }
    const segType = (r2.headers.get('content-type') || '').toLowerCase();
    if (!r2.ok) return { cls: 'bad', label: `分片 ${r2.status}`, detail: `${ms}ms` };
    if (textLike(segType, chunk)) return { cls: 'bad', label: '分片返回错误页' };
    if (!mediaBytes(chunk)) return { cls: 'bad', label: '分片不是视频数据', detail: `${chunk.length}B` };
    if (nestedPlaylist(chunk)) {
      const next = firstMediaLine(new TextDecoder().decode(chunk));
      if (!next || hop === 1) return { cls: 'warn', label: '嵌套清单无分片' };
      try { seg = new URL(next, seg).href; } catch { return { cls: 'bad', label: '嵌套分片地址无效' }; }
      continue;
    }
    const q = playlistQuality(text);
    return { cls: 'ok', label: '可用', detail: `${res.status} · ${Date.now() - started}ms`,
      height: q.height, bandwidth: q.bandwidth || segmentBitrateHint(text, r2.headers?.get?.('content-length')) };
  }
  return { cls: 'bad', label: '分片探测未收敛' };
}

async function readHead(res) {
  const reader = res.body && res.body.getReader ? res.body.getReader() : null;
  if (!reader) return new Uint8Array();
  try {
    const parts = [];
    let size = 0;
    // 代理/Service Worker 不转发 Range，第一块可能只有几字节；读满 4KB 或几块再判字节头。
    for (let i = 0; i < 6 && size < 4096; i++) {
      const { value, done } = await reader.read();
      if (done || !value) break;
      parts.push(value);
      size += value.length;
      if (size >= 4096) break;
    }
    if (!parts.length) return new Uint8Array();
    const out = new Uint8Array(Math.min(size, 4096));
    let at = 0;
    for (const p of parts) { const n = Math.min(p.length, out.length - at); out.set(p.subarray(0, n), at); at += n; if (at >= out.length) break; }
    return out;
  } finally {
    try { await reader.cancel(); } catch (_) { /* 已读完 */ }
  }
}

function firstMediaLine(text) {
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line && !line.startsWith('#')) return line;
  }
  return '';
}

function textLike(ctype, bytes) {
  if (/text\/html|application\/json|text\/plain|text\/xml|application\/xml/i.test(ctype || '')) return true;
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 64));
  return /^\s*(?:<!doctype|<html|\{|上游|代理|error|access denied|forbidden)/i.test(head);
}

function nestedPlaylist(bytes) {
  return bytes.length >= 7 && new TextDecoder('latin1').decode(bytes.subarray(0, 7)) === '#EXTM3U';
}

// 只认真视频开头：MPEG-TS 同步字节、ISO-BMFF ftyp、WebM、ID3，或嵌套 m3u8 清单。
function mediaBytes(bytes) {
  const b = bytes;
  if (!b || b.length < 8) return false;
  // TS 同步字节：188 字节标准包，也兼容 192/204 字节的 M2TS 包。
  if (b[0] === 0x47 && (b.length < 189 || [188, 192, 204].some((n) => b.length < n + 1 || b[n] === 0x47))) return true;
  // ISO-BMFF：ftyp（初始化片）、moof / styp / sidx（fMP4 媒体分片）都是能播的视频，别当错误页。
  const box = new TextDecoder('latin1').decode(b.subarray(4, 8));
  if (['ftyp', 'moof', 'styp', 'sidx'].includes(box)) return true;
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return true;
  if (b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) return true;
  return nestedPlaylist(b);
}

// 一条线路的一集只有 1 个播放地址。播放页里的整部剧播放列表、其它线路/集数的
// 地址只是模板数据，绝不能列成「本集的 8 条线路」，更不能取列表第一条当本集。
// 本集播放器/iframe 的 url=、播放列表里按集号或位置标出的那一条、video 标签。
async function resolvePlayPage(url, depth = 0, item = null) {
  if (depth > 1) return { streams: [], current: [], next: '' };
  let html;
  try {
    html = await fetchViaProxy(url, new URL(url).origin + '/');
  } catch (err) {
    if (depth > 0) return { streams: [], current: [], next: '' };
    throw err;
  }
  const out = extractStreams(html, url);
  const next = out.next || '';
  if (!out.current.length && !out.playlist.length && !out.streams.length && !out.iframes.length) {
    throw new Error('拿到的不是播放页（可能被 WAF 或代理拦截），请打开该站标签页后重试');
  }
  const parsed = parseSiteUrl(url);
  // 播放器配置自己写明的集号都不对时，桥/标签页回传了别的集，宁可报错也不播错集。
  if (depth === 0 && parsed?.kind === 'play' && out.pageEp > 0 && out.pageEp <= 1000 && out.pageEp !== parsed.ep) {
    throw new Error(`取到的播放页是第${out.pageEp}集，不是第${parsed.ep}集（桥或缓存串页）`);
  }
  const list = out.playlist || [];
  const explicit = list.filter((x) => x.explicit !== false);
  const ordered = list.filter((x) => !x.explicit);
  // 出现在播放列表里、却明确标成别集的地址，一律不算本集地址。
  const otherEp = (u) => list.find((x) => x.url === u && x.explicit && x.ep !== parsed?.ep);
  const pickEntry = () => {
    if (parsed?.kind !== 'play') return null;
    // 1) 有「第NN集」标签就按集号取，不用猜位置。
    const labelled = explicit.find((x) => x.ep === parsed.ep);
    if (labelled) return { entry: labelled, how: '按集号' };
    // 2) 没集号标签时，MacCMS 的 nid 就是列表里的第几条，按位置取本集。
    //    顺序定位要有旁证：列表从第 1 条连续、播放器写明本集集号、或下集链接指向下一集。
    if (ordered.length >= parsed.ep) {
      const contiguous = ordered.every((x, i) => x.ep === i + 1);
      const jumpEp = next ? parseSiteUrl(next)?.ep : 0;
      if (contiguous || out.pageEp === parsed.ep || jumpEp === parsed.ep + 1) {
        return { entry: ordered[parsed.ep - 1], how: `整剧列表第${parsed.ep}条` };
      }
    }
    return null;
  };
  const picked = pickEntry();
  let chosen = null;
  const cur = (out.current || [])[0];
  if (cur && !otherEp(cur.url)) chosen = { ...cur, current: true, referer: url };
  else if (picked) {
    chosen = {
      url: picked.entry.url, type: picked.entry.type || 'm3u8',
      source: `本集播放列表 · 第${parsed.ep}集（${picked.how}）`, current: true, referer: url,
    };
  }
  if (!chosen) {
    const tag = out.streams.find((s) => s.trusted && !otherEp(s.url));
    if (tag) chosen = { ...tag, current: true, referer: url };
  }
  if (!chosen && out.iframes.length) {
    const frame = out.iframes[0];
    const sub = await resolvePlayPage(frame.url, depth + 1, item);
    if (sub.streams.length) chosen = { ...sub.streams[0], referer: frame.url };
  }
  // 万一提取器没把脚本里的地址数组认成播放列表，候选仍按出现顺序构成整剧列表：
  // 数量与选集列表对得上（或 pageEp / 下集链接旁证）时，按 nid 取第 N 条，绝不取第 1 条。
  if (!chosen && parsed?.kind === 'play') {
    const seq = out.streams.filter((s) => !s.trusted);
    const series = (item?.episodes || []).filter((e) => String(e.sid ?? '') === String(parsed.sid ?? ''));
    const jumpEp = next ? parseSiteUrl(next)?.ep : 0;
    const countOk = series.length > 0 && Math.abs(seq.length - series.length) <= 2;
    if (seq.length >= parsed.ep && (countOk || out.pageEp === parsed.ep || jumpEp === parsed.ep + 1)) {
      chosen = {
        ...seq[parsed.ep - 1], source: `本集播放列表 · 第${parsed.ep}集（脚本地址第${parsed.ep}条）`,
        current: true, referer: url,
      };
    }
  }
  // 页面只写了唯一一条不属于整剧列表的地址时，允许当「未确认」地址用；
  // 多条候选仍不取第一条，因为那正是整剧列表的第 1 集地址。
  if (!chosen) {
    const loose = out.streams.filter((s) => !s.playlist && !s.trusted);
    if (loose.length === 1) chosen = { ...loose[0], source: '未确认 · 页面脚本', current: true, referer: url };
  }
  if (!chosen && depth === 0 && parsed?.kind === 'play') {
    const loose = out.streams.filter((s) => !s.playlist).length;
    throw new Error(`没解析出第${parsed.ep}集的地址（播放列表 ${list.length} 条/带集号 ${explicit.length} 条/按顺序 ${ordered.length} 条，页面候选 ${loose} 条，框架 ${out.iframes.length} 个；可点「重试这一集」并把这行诊断发我）`);
  }
  return { streams: chosen ? [chosen] : [], current: chosen && chosen.current ? [chosen] : [], next };
}

// v4：v3 缓存里可能已经把第 1 集的地址写到 172/144 等集号名下，必须全部作废。
const STREAMS_CACHE_V = 4;
async function resolveEpisode(item, href) {
  const parsedHref = parseSiteUrl(href);
  if (parsedHref?.kind === 'play' && item?.siteId && String(parsedHref.id) !== String(item.siteId)) {
    throw new Error(`播放地址属于别的影片（${parsedHref.id}），已拦下避免串戏`);
  }
  const cached = item.streams?.[href];
  // 空结果只是「这次没解析到」，绝不能缓存成永久的解析失败（否则别的线路一直显示不能用）。
  if (cached?.v === STREAMS_CACHE_V && Array.isArray(cached.streams) && cached.streams.length) {
    return { streams: cached.streams, next: cached.next || '' };
  }
  const out = await resolvePlayPage(href, 0, item);
  if (out.streams.length) {
    item.streams = item.streams || {};
    item.streams[href] = { streams: out.streams, next: out.next || '', resolvedAt: Date.now(), v: STREAMS_CACHE_V };
    if (store.get(item.id)) persist();
  } else {
    delete item.streams?.[href];
    logEvent('episode', `第 ${parseSiteUrl(href)?.ep || '?'} 集暂时没解析出地址，下次自动重测`, 'warn');
  }
  return { streams: out.streams, next: out.next || '' };
}

// 解析 + 探活一次搞定：返回选好的线路，供「点集即播」与「后台预取下一集」共用。

// ── 线路整合：把所有资源线合成一条「最佳路线」 ───────────────────────────────
// 每条线路每集仍只有 1 个地址；这里只是把同一集在各线路的地址各取一条，验证可播、
// 量测耗时与画质，再自动选一条当后续播放/下一集/预取的统一线路。
// 控制条自动隐藏：进场/鼠标移动时由这里唤醒（vm 里是空实现）。
let wakeControls = () => {};
// 控制条上的广告按钮要跟着当前线路与「整条线路有广告」标记走；换源在独立面板里。
function syncLineBadge() {
  const ep = playCtx?.ep || state.episode;
  const item = playCtx?.item || state.detail;
  const name = String(ep?.source || ep?.sid || '默认');
  const key = lineKey(item, ep);
  const ads = !!linePrefs[key]?.ads;
  const btn = $('#btn-line-ads');
  btn.classList.toggle('on', ads);
  btn.title = ads
    ? `取消 ${name} 线的画面广告标记（标记针对整条线路，不是单一一集）`
    : `把 ${name} 线标记为无法快进屏蔽的画面广告（赌博横幅等；整条线路降为低优先度）`;
  btn.setAttribute('aria-label', btn.title);
}
// 换源与标记广告都在播放器内的独立面板：不用退出影片、不用回详情页，也不挤选集抽屉。
// 每条线路给一行简短介绍：有没有被标记广告、验证到的分辨率/带宽、测速与成功率。
function lineIntro(name, item, ep) {
  const p = linePrefs[lineKey(item, { ...ep, source: name })] || {};
  const played = p.played === true; // 这一条线路已经在真实 <video> 里起播过
  const height = Number(p.height) || 0, bw = Number(p.bandwidth) || 0;
  const ms = Number(p.ms) || 0, startMs = Number(p.startMs) || 0;
  // 探活通过 / 真实起播过，却没从清单读到分辨率时，不要写「画质未验证」自相矛盾。
  const tested = played || Number(p.ms) > 0 || p.probed === true;
  const quality = height ? `${height}p${bw ? `（${Math.round(bw / 100000) / 10} Mbps）` : ''}`
    : bw ? `${Math.round(bw / 100000) / 10} Mbps`
      : tested ? '画质未读到（清单没写分辨率）' : '画质未验证';
  const speed = ms ? `${ms} ms` : startMs ? `起播 ${startMs} ms（实测）`
    : played ? '已实测起播' : '未测速';
  const ads = p.ads === true ? '已标记画面广告（快进不了）' : '无广告标记';
  const rate = Number.isFinite(Number(p.okRate))
    ? `${played ? '已实测可播 · ' : ''}成功率 ${Math.round(Number(p.okRate) * 100)}%`
    : played ? '已实测可播' : '未验证可播';
  return {
    short: `${quality.replace(/（.*?）/, '')} · ${p.ads === true ? '有广告' : '无广告'}`,
    full: `${name} 线 · ${quality} · ${speed} · ${ads} · ${rate}`,
    ads: p.ads === true, quality, speed, rate, played,
  };
}
function syncPlayerLineInfo(name = '') {
  const box = $('#player-lines-info');
  if (!box) return;
  const item = playCtx?.item || state.detail;
  const ep = playCtx?.ep || state.episode;
  const cur = name || String(ep?.source || ep?.sid || state.source || '默认');
  const info = lineIntro(cur, item, ep);
  const chosenAds = linePrefs[lineKey(item, { ...ep, source: cur })]?.ads === true;
  const auto = settings.autoLine
    ? ` · 自动最佳线路：开${state.lineChosenFor === item?.id && !chosenAds ? `（已选 ${cur}）`
      : chosenAds ? '（当前是有广告线路，仍是备选）' : '（正在按评分重新选路）'}` : '';
  const tip = `${name ? '预备切换' : '当前线路'}：${info.full}${auto}；标记与验证都针对整条线路，点线路播当前同一集`;
  box.textContent = tip;
  box.title = tip;
}
function playerLineNames() {
  const item = playCtx?.item || state.detail;
  return [...new Set(detailEpisodes(item).map((e) => e.source || '默认'))];
}
function renderPlayerSources() {
  const box = $('#player-lines');
  if (!box) return;
  const names = playerLineNames();
  const ep = playCtx?.ep || state.episode;
  const item = playCtx?.item || state.detail;
  const cur = String(ep?.source || ep?.sid || state.source || '默认');
  const title = $('#plp-title');
  if (title) title.textContent = `换源 · ${names.length} 条线路`;
  const count = $('#plp-count');
  if (count) count.textContent = `已列出 ${names.length}/${names.length} 行`;
  box.replaceChildren();
  for (const name of names) {
    const info = lineIntro(name, item, ep);
    const row = document.createElement('div');
    row.className = `plp-row${name === cur ? ' on' : ''}${info.ads ? ' marked-line' : ''}`;
    const use = document.createElement('button');
    use.className = 'plp-use';
    use.title = `${info.full} · 点此播当前同一集（整条线路，不是单一一集）`;
    const nameEl = document.createElement('span');
    nameEl.className = 'plp-name';
    nameEl.textContent = `${name}${name === cur ? ' · 当前' : ''}`;
    const detailEl = document.createElement('span');
    detailEl.className = 'plp-detail';
    detailEl.textContent = `${info.quality} · ${info.speed} · ${info.ads ? '画面广告 · 仍可选用（快进不了）' : '无广告标记'} · ${info.rate}`;
    use.appendChild(nameEl); use.appendChild(detailEl);
    use.addEventListener('mouseenter', () => syncPlayerLineInfo(name));
    use.addEventListener('focus', () => syncPlayerLineInfo(name));
    use.addEventListener('mouseleave', () => syncPlayerLineInfo());
    use.addEventListener('blur', () => syncPlayerLineInfo());
    use.addEventListener('click', () => switchPlayerSource(name));
    const flag = document.createElement('button');
    flag.className = 'plp-flag';
    flag.textContent = info.ads ? '取消画面广告标记' : '标记画面广告';
    flag.title = `${info.ads ? '取消' : '标记'} ${name} 整条线路有无法快进屏蔽的画面广告（赌博横幅等；片中插播广告请用「屏蔽广告片段」）`;
    flag.addEventListener('click', () => setLineAds(name, info.ads));
    row.appendChild(use); row.appendChild(flag);
    box.appendChild(row);
  }
  syncPlayerLineInfo();
  logEvent('lines', `换源面板 ${names.length} 条线路：${names.map((n) => {
    const i = lineIntro(n, item, ep);
    return `${n}(${i.quality}${i.ads ? '/有广告' : ''})`;
  }).join('、')}`);
}
// 面板里可给任意一条线路标记广告，不必先切过去；针对整条线路而不是单一一集。
async function setLineAds(name, ads) {
  const item = playCtx?.item || state.detail;
  if (!item) return toast('先打开一部片，再标记线路');
  // 点「标记画面广告」后常会跟着一轮 pickBestLine/起播；期间别让换源面板跟着控制条淡出。
  const panelWasOpen = !$('#player-lines-panel').classList.contains('hidden');
  holdPlayerPanels(15000);
  wakeControls();
  const ep = playCtx?.ep || state.episode;
  const current = String(ep?.source || ep?.sid || state.source || '默认');
  const key = lineKey(item, { source: name });
  linePrefs[key] = { ...(linePrefs[key] || {}), ads: !ads, name };
  saveLinePrefs();
  state.lineChosenFor = ''; // 标记/取消都让下次选集重新按广告优先度评估
  state.lineMeasureFor = ''; state.lineMeasureAt = 0; // 允许重测全部线路
  logEvent('ads', `${ads ? '取消' : '标记'} ${name} 整条线路的画面广告（快进不了）`);
  renderPlayerSources(); syncLineBadge(); renderPlayerEpisodes();
  toast(ads ? `已取消 ${name} 线的画面广告标记（整条线路）`
    : `已把 ${name} 线标记为快进不了的画面广告，自动选路会降低它的优先级`);
  // 刚把当前线路标成广告：有更好的无广告线路才立刻换，否则仍留在广告线路（它依然可播）。
  if (!ads && settings.autoLine && current === name && ep) {
    const winner = await pickBestLine(item, ep);
    if (winner && winner.name !== name) {
      await loadEpisode({ ep: ep.ep, source: winner.ep.source || '默认' });
      playerHint(`已避开有画面广告的 ${name} 线，改走 ${winner.name} 线的同一集`, 4200);
    }
  }
  // 标记完仍留在换源面板，不因为重新选路/起播把它藏起来。
  if (panelWasOpen) { togglePlayerLines(true); holdPlayerPanels(4000); wakeControls(); }
}
async function switchPlayerSource(name) {
  const item = playCtx?.item || state.detail;
  const ep = playCtx?.ep || state.episode;
  if (!item || !ep) return toast('先播放一集，再换源');
  if (name === String(ep.source || ep.sid || '默认')) return;
  const target = findEpisode(item, { ep: ep.ep, source: name });
  if (!target) return toast(`没有 ${name} 线的第 ${ep.ep} 集`);
  state.source = name;
  state.lineChosenFor = item.id; // 手动换源优先，别被后台测速立刻改回去
  state.lineChosen = lineKey(item, target);
  logEvent('line', `换源 ${String(ep.source || ep.sid || '默认')} → ${name}（第${ep.ep}集，整条线路）`);
  renderEpisodes(); renderPlayerSources(); syncLineBadge();
  await loadEpisode(target);
  toast(`已换到 ${name} 线 · 同一集 ${ep.label || `第${ep.ep}集`}`);
}
const LINE_PREFS_KEY = 'vtb_line_prefs_v1';
const LINE_LIMIT = 16; // 站方常见 6–12 条线路：全部要测，别再只测前 4 条就下结论
const LINE_RETEST_MS = 30000; // 有线路「本次没测到」时，验证完成后允许重测的冷却
const ADS_PENALTY = 35; // 有广告只降优先度，仍是自动/手动可选项，不再 -1000 硬排除
let linePrefs = (() => {
  try {
    const raw = JSON.parse(localStorage.getItem(LINE_PREFS_KEY) || '{}');
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  } catch { return {}; }
})();
function saveLinePrefs() {
  try { localStorage.setItem(LINE_PREFS_KEY, JSON.stringify(linePrefs)); } catch { /* 配额满不影响选路 */ }
}
function lineKey(item, ep) { return `${item?.siteId || item?.id || ''}:${ep?.source || ep?.sid || '默认'}`; }
function lineScore(result, pref = {}) {
  if (!result || result.cls === 'bad') return -1000;
  let score = result.cls === 'ok' ? 100
    : (result.cls === 'untested' || result.cls === 'unknown') ? 55 : 20;
  const ms = Number(result.ms) || 0;
  if (ms > 0) score += Math.max(0, 30 - Math.min(30, ms / 100));
  const height = Number(result.height) || 0;
  if (height) score += Math.min(20, height / 1080 * 20);
  const bandwidth = Number(result.bandwidth) || 0;
  if (bandwidth) score += Math.min(12, bandwidth / 8000000 * 12);
  const rate = Number(pref.okRate);
  if (Number.isFinite(rate)) score += (rate - 0.5) * 20;
  // 有广告线路只降优先度，保证分数仍为正：没有更好的无广告线路时它依然是可选线路。
  if (pref.ads === true) score = Math.max(1, score - ADS_PENALTY);
  return score;
}
function lineRanking(rows, prefs = linePrefs) {
  return rows.map((r) => ({ ...r, score: lineScore(r, prefs[r.key] || {}) }))
    .sort((a, b) => b.score - a.score);
}
// 桥/验证/WAF/代理抖动造成的失败不算「这条线路解析失败」：那只是本次没测到。
function isTransientLineError(err) {
  const m = String(err?.message || err);
  return /影片站页面抓取失败|用户脚本桥|浏览器验证|无响应|同站标签页接力|超时|WAF|拿到的不是播放页|防盗链 403|HTTP 403|HTTP 404|没解析出第|没解析出本集地址/i.test(m);
}
// 探活失败也可能是 CDN/代理临时抖动或 fMP4 分片没认出来，别把能播的线路写成坏线。
function isHardProbeFailure(label) {
  return /返回网页|不是 m3u8 清单|分片返回错误页|分片地址无效|嵌套分片地址无效/i.test(String(label || ''));
}
// 并发抓本集在**所有**线路上的播放页（每页只解出一个地址），再逐条探活、量画质。
// 旧版只测前 4 条、又把桥超时当解析失败写进偏好，于是有广告的那条反而成了唯一「可用」线路。
async function measureLines(item, ep) {
  const all = (item?.episodes || []).filter((e) => e.ep === ep?.ep);
  // 先测已知好用、没标广告的线路；其余线路照样测，上限只防异常数据打爆桥。
  const known = (e) => {
    const p = linePrefs[lineKey(item, e)] || {};
    return (p.ads === true ? -ADS_PENALTY : 0) + (Number(p.okRate) || 0) * 40 + (Number(p.height) || 0) / 200;
  };
  const lines = all.slice().sort((a, b) => known(b) - known(a)).slice(0, LINE_LIMIT);
  state.lineTestTotal = lines.length; state.lineTestDone = 0; state.lineTestAt = Date.now();
  syncLineTestButton(); renderActivity();
  const rows = await mapLimit(lines, 2, async (e) => {
    const key = lineKey(item, e);
    const row = { key, name: String(e.source || e.sid || '默认'), ep: e,
      cls: 'unknown', label: '本次没测到', stream: null, transient: true };
    try {
      const out = await resolveEpisode(item, e.href);
      const stream = out.streams?.[0];
      if (!stream) { row.label = '本集暂时没解析出地址（下次自动重测）'; return row; }
      row.stream = stream;
      row.transient = false;
      const started = Date.now();
      const probe = await probeStream(stream, e.href);
      Object.assign(row, probe, { ms: Number(probe.ms) || Date.now() - started });
      if (row.cls === 'bad' && !isHardProbeFailure(row.label)) {
        row.label = `本次探活未通过（${row.label || '未知'}），仍可选用`;
        row.cls = 'unknown'; row.transient = true;
      } else if (row.cls === 'warn') {
        row.cls = 'unknown'; row.transient = true;
      }
    } catch (err) {
      const msg = String(err?.message || err).slice(0, 80);
      row.transient = isTransientLineError(err);
      row.label = row.transient ? '本次没测到（桥/验证），稍后自动重测' : `解析未成功：${msg}`;
      row.cls = 'unknown';
    }
    state.lineTestDone++; syncLineTestButton();
    return row;
  });
  for (const r of rows) {
    const pref = linePrefs[r.key] || {};
    if (r.cls === 'unknown') {
      // 一次抖动不给整条线路判死刑：保留已有的画质/测速/成功率，等验证完成后重测。
      linePrefs[r.key] = { ...pref, name: r.name, ads: pref.ads === true, at: Date.now() };
      continue;
    }
    const okRate = Number.isFinite(Number(pref.okRate)) ? Number(pref.okRate) : 0.5;
    linePrefs[r.key] = {
      ...pref, name: r.name, ads: pref.ads === true,
      ms: Number(r.ms) || 0,
      // 本轮探活没读到画质线索时保留上一轮的实测值，别把已有 608p 抹成「画质未验证」。
      height: Number(r.height) || Number(pref.height) || 0,
      bandwidth: Number(r.bandwidth) || Number(pref.bandwidth) || 0,
      probed: true, okRate: Math.round((okRate * 0.7 + (r.cls === 'ok' ? 0.3 : 0)) * 1000) / 1000,
      at: Date.now(),
    };
  }
  saveLinePrefs();
  return lineRanking(rows);
}
function renderLineRanking(item, ranked) {
  state.lineRanked = ranked;
  const box = $('#line-ranking');
  if (!box) return;
  box.replaceChildren();
  const head = document.createElement('div');
  head.className = 'dim';
  head.textContent = '线路评分（诊断）';
  box.appendChild(head);
  for (const r of ranked) {
    const row = document.createElement('div');
    row.className = `line-row${r.stream && r.score > 0 ? '' : ' bad'}`;
    const info = document.createElement('span');
    const q = r.height ? `${r.height}p` : r.bandwidth ? `${Math.round(r.bandwidth / 100000) / 10}Mbps` : '画质未知';
    const ads = linePrefs[r.key]?.ads === true;
    const status = ads ? '画面广告 · 仍可选用（快进不了）' : r.label;
    info.textContent = `${r.name} · ${status} · ${q} · ${Math.round(r.score)} 分`;
    info.title = `${r.name} · ${status}${r.ms ? ` · ${r.ms}ms` : ''} · ${q} · 评分 ${Math.round(r.score)}`;
    const flag = document.createElement('button');
    flag.textContent = ads ? '取消画面广告标记' : '标记画面广告';
    flag.className = ads ? 'on' : '';
    flag.addEventListener('click', () => {
      linePrefs[r.key] = { ...(linePrefs[r.key] || {}), ads: !ads, name: r.name };
      saveLinePrefs();
      renderLineRanking(item, lineRanking(ranked));
      renderPlayerSources();
      if (!ads && state.lineChosenFor === item.id) state.lineChosenFor = ''; // 下次选集重新选路
      toast(ads ? `已取消 ${r.name} 的广告标记` : `已把 ${r.name} 整条线路设为低优先度`);
    });
    const use = document.createElement('button');
    use.textContent = '用这条';
    use.disabled = !r.stream;
    use.addEventListener('click', () => {
      state.source = r.ep.source || '默认';
      state.lineChosenFor = item.id;
      state.lineChosen = r.key;
      renderEpisodes(); renderPlayerEpisodes();
      toast(`已切到 ${r.name}，之后默认走这条线路`);
    });
    row.append(info, flag, use);
    box.appendChild(row);
  }
  syncDiagnostics();
}
// 只在开启自动、或用户手动点「整合线路」时跑一次，结果沿用为「一条路线」。
async function pickBestLine(item, ep) {
  if (!item || !ep || state.lineBusy) return null;
  state.lineBusy = true;
  // 手动整合线路也是一轮完整测试，别让紧随其后的 loadEpisode 又开一轮后台测速。
  state.lineMeasureFor = item.id;
  state.lineMeasureAt = Date.now();
  try {
    const box = $('#line-ranking');
    state.showDiagnostics = true; syncDiagnostics();
    if (box) box.textContent = '正在验证各线路是否可播 / 测速 / 读清晰度…';
    const ranked = await measureLines(item, ep);
    renderLineRanking(item, ranked);
    // 先要真正探活通过、无广告的；再退到探活通过但有广告的；最后才是没测到/未探活的。
    // 广告线路只降优先度、绝不再硬排除，所以不会「唯一能播的那条被排掉，结果全播不了」。
    const viable = ranked.filter((r) => r.stream && r.score > 0);
    const winner = viable.find((r) => r.cls === 'ok' && linePrefs[r.key]?.ads !== true)
      || viable.find((r) => r.cls === 'ok')
      || viable.find((r) => linePrefs[r.key]?.ads !== true)
      || viable[0] || null;
    if (winner) {
      state.source = winner.ep.source || state.source;
      state.lineChosenFor = item.id;
      state.lineChosen = winner.key;
      renderEpisodes(); renderPlayerEpisodes(); syncLineBadge();
      logEvent('line', `整合线路选最佳 ${winner.name}${linePrefs[winner.key]?.ads === true ? '（有广告，作备选）' : ''} · ${winner.label} · ${lineIntro(winner.name, item, ep).quality}`);
      playerHint(`已选最佳线路 ${winner.name} · ${winner.label}`, 3500);
    }
    if (!winner) logEvent('line', '本轮没有可自动选用的线路，保留手动换源', 'warn');
    return winner || null;
  } finally { state.lineBusy = false; syncLineTestButton(); renderActivity(); }
}

async function resolveAndProbe(ep, item = state.detail, { probe = true } = {}) {
  if (!item || !ep) return null;
  const out = await resolveEpisode(item, ep.href);
  // 播放器给的「下集」链接若在所选集之前，说明桥/缓存回传了别的集，宁可报错也不播错集。
  const jump = out.next ? parseSiteUrl(out.next) : null;
  const maxEp = Math.max(ep.ep, ...episodeSequence(item, ep).map((e) => e.ep));
  const lastEpisode = jump?.ep === ep.ep && ep.ep >= maxEp; // 最后一集的下集链接常指向自己
  const own = parseSiteUrl(ep.href);
  const sameSeries = !own || (jump?.site === own.site && jump?.id === own.id && jump?.sid === own.sid);
  if (jump?.kind === 'play' && sameSeries && jump.ep <= ep.ep && !lastEpisode) {
    if (item.streams) delete item.streams[ep.href];
    throw new Error(`取到的播放页不是${ep.label || `第${ep.ep}集`}（下集链接指向第${jump.ep}集）`);
  }
  const streams = (out.streams || []).filter((s) => {
    const owner = streamOwners.get(streamOwnerKey(item, s.url));
    return !owner || owner === ep.href;
  });
  // 起播的关键路径只做身份校验，不做会在公共代理上卡住的严格分片探活；
  // 后台预取仍可 probe:true，诊断区则由后台补跑。
  const results = probe
    ? await mapLimit(streams, PROBE_CONCURRENCY, (s) => probeStream(s, ep.href))
    : streams.map(() => ({ cls: 'untested', label: '未探活（直接起播）' }));
  const usable = streams.map((s, i) => ({ s, r: results[i] || {} }))
    .filter((x) => x.r.cls === 'ok' || x.r.cls === 'untested');
  const best = (usable.find((x) => x.s.current) || usable[0])?.s || null;
  return { item, ep, streams, results, best, at: Date.now(), next: out.next || '' };
}

function renderStreamList(plan) {
  const box = $('#stream-list');
  box.replaceChildren();
  const info = document.createElement('div');
  info.className = 'dim';
  const host = plan.best?.url ? (() => { try { return new URL(plan.best.url).hostname; } catch { return ''; } })() : '';
  const passed = plan.results.filter((r) => r.cls === 'ok').length;
  const origin = plan.streams[0]?.source || '';
  info.textContent = plan.streams.length
    ? `${plan.ep.label || `第${plan.ep.ep}集`} · ${passed ? '可用' : '探活失败'}${host ? ` · ${host}` : ''}`
    : '没解析出本集的播放地址，点「重新解析选集」重试。';
  info.title = origin ? `来源 ${origin}` : '';
  box.appendChild(info);
  plan.streams.forEach((s, i) => {
    const b = document.createElement('button');
    b.className = 'stream-row';
    const r = plan.results[i] || { cls: 'warn', label: '未知' };
    const text = `${s.source || '默认'} · ${r.cls === 'ok' || r.cls === 'untested' ? '✓' : '✗'} ${r.label}`;
    b.append(text, Object.assign(document.createElement('span'), {
      className: `probe ${r.cls}`,
      textContent: `${r.cls === 'ok' || r.cls === 'untested' ? '✓' : '✗'} ${r.label}${r.detail ? ` · ${r.detail}` : ''}`,
    }));
    b.title = `[${s.type.toUpperCase()}] ${s.url}`;
    if (r.cls !== 'ok' && r.cls !== 'untested') b.classList.add('probe-bad');
    b.addEventListener('click', () => play(plan.item, plan.ep, s, plan));
    box.appendChild(b);
  });
  syncDiagnostics();
}

// 起播优先：自动线路不再等 8 条线路全量测速。先用已有评分立刻挑一条开播，
// 测速评分放到后台，结果只影响之后的选择，不打断正在看的一集。
function guessLineEpisode(item, ep) {
  const same = (item?.episodes || []).filter((e) => e.ep === ep.ep);
  if (!same.length) return ep;
  const score = (e) => {
    const p = linePrefs[lineKey(item, e)] || {};
    const rate = Number.isFinite(Number(p.okRate)) ? Number(p.okRate) : 0.5;
    return (p.ads === true ? -ADS_PENALTY : 0) + rate * 60 - (Number(p.ms) || 0) / 100
      + (Number(p.height) || 0) / 200 + ((e.source || '默认') === (state.source || '默认') ? 5 : 0);
  };
  const sorted = same.slice().sort((a, b) => score(b) - score(a));
  // 广告线路只降优先度：有更好的无广告线路优先，但全是广告线路时照样能选来播。
  return sorted.find((e) => linePrefs[lineKey(item, e)]?.ads !== true) || sorted[0] || ep;
}
function measureLinesInBackground(item, ep) {
  if (state.lineBusy) return;
  // 上次有「本次没测到」的线路时，冷却过后允许再测一轮；验证完成(ready)会主动清标记。
  if (state.lineMeasureFor === item.id && Date.now() - (state.lineMeasureAt || 0) < LINE_RETEST_MS) return;
  state.lineMeasureFor = item.id;
  state.lineMeasureAt = Date.now();
  state.lineBusy = true;
  measureLines(item, ep).then((ranked) => {
    const viable = ranked.filter((r) => r.stream && r.score > 0);
    const winner = viable.find((r) => r.cls === 'ok' && linePrefs[r.key]?.ads !== true)
      || viable.find((r) => r.cls === 'ok')
      || viable.find((r) => linePrefs[r.key]?.ads !== true)
      || viable[0] || null;
    if (winner) {
      state.source = winner.ep.source || state.source;
      state.lineChosenFor = item.id;
      state.lineChosen = winner.key;
      renderEpisodes(); renderPlayerEpisodes();
      if (!playCtx) { syncLineBadge(); toast(`后台已选最佳线路 ${winner.name}`); }
    }
    logEvent('line', `后台测速完成，最佳 ${winner?.name || '无'} · ${lineIntro(winner?.name || '', item, ep).quality}`);
  }).catch((err) => { logEvent('line', `后台线路测速失败：${err.message}`, 'warn'); console.warn('后台线路测速失败：', err.message); })
    .finally(() => { state.lineBusy = false; syncLineTestButton(); renderActivity(); });
}

async function loadEpisode(ref, { autoPlay = true } = {}) {
  const item = state.detail;
  let ep = findEpisode(item, ref);
  if (ep && !episodeBelongs(item, ep)) {
    const msg = `选集失败：这一集的链接属于别的影片（${item.title}），已拦下避免串戏`;
    logEvent('parse', msg, 'warn');
    return toast(msg);
  }
  if (!ep) {
    toast('选集失败：这一集没有对应的播放链接，可点「重新解析选集」');
    return null;
  }
  // 「整合线路」开启时：先用已有评分挑一条立刻起播，全量测速放后台；
  // 测完后续选集/下一集/预取都沿用最佳线路，不必每集重打所有播放页。
  if (settings.autoLine && state.lineChosenFor !== item.id) {
    ep = guessLineEpisode(item, ep);
    measureLinesInBackground(item, ep);
  } else if (settings.autoLine && state.lineChosenFor === item.id) {
    // 已整合为一条路线：任何入口（详情选集、续看、下一集）都沿用最佳线路的同一集号。
    ep = findEpisode(item, { ep: ep.ep, source: state.source }) || ep;
  }
  // 换集先把上一集的画面停掉：解析失败也不会继续播旧集，看起来像「怎么选都是同一集」。
  if (playCtx && playCtx.ep.href !== ep.href) {
    stopPlayback();
    playCtx = null;
    $('#player-title').textContent = `${item.title} · ${ep.label || `第${ep.ep}集`}`;
  }
  state.episode = ep;
  state.source = ep.source || state.source;
  renderEpisodes(); renderPlayerEpisodes();
  playerHint(`正在解析 ${ep.label || `第${ep.ep}集`}…`, 3000);
  const run = ++probeRun;
  const box = $('#stream-list');
  box.innerHTML = `<span class="dim">正在解析${esc(ep.label || `第 ${ep.ep} 集`)}的播放地址…</span>`;
  epStatus(`正在解析 ${ep.label || `第${ep.ep}集`}…`);
  try {
    const plan = await resolveAndProbe(ep, undefined, { probe: false });
    if (run !== probeRun) return null;
    renderStreamList(plan);
    epStatus(`${ep.label || `第${ep.ep}集`} · ${plan.best ? '已就绪' : '没有可用线路'} · ${ep.source || ep.sid || '默认'}线`);
    if (!plan.best) {
      playerHint(`${ep.label || `第${ep.ep}集`} 没有可用线路，可在「选集」里换一集或换线路`);
      return plan;
    }
    pendingEpisodeRetry = null; // 这次点击已经成功，别在稍后的 ready 里又播一遍
    if (autoPlay) play(plan.item, plan.ep, plan.best, plan);
    return plan;
  } catch (err) {
    // 桥/验证期间的失败会由 onBridgeStatus('ready') 自动重跑同一次点击，不用用户连点几次。
    if (isTransientLineError(err) && !playCtx && autoPlay) pendingEpisodeRetry = { ep, at: Date.now() };
    logEvent('episode', `${ep.label || `第${ep.ep}集`} 解析失败：${err.message}`, 'warn');
    if (run !== probeRun) return null;
    box.replaceChildren();
    epStatus(`${ep.label || `第${ep.ep}集`} · 解析失败：${err.message}`);
    const msg = document.createElement('div');
    msg.className = 'dim';
    msg.textContent = `${ep.label || `第${ep.ep}集`} 解析失败：${err.message}`;
    const retry = document.createElement('button');
    retry.textContent = '重试这一集';
    retry.addEventListener('click', () => loadEpisode(ep));
    box.append(msg, retry);
    playerHint(`解析失败：${err.message}（可点「选集」换集）`);
    return null;
  }
}

function playerHint(text, ms = 4200) {
  const el = $('#player-hint');
  if (!el) return;
  el.textContent = text;
  el.classList.remove('hidden');
  clearTimeout(hintTimer);
  hintTimer = setTimeout(() => el.classList.add('hidden'), ms);
}

// 唯一的播放器控制：网页内铺满由 enterCinema 负责，浏览器真全屏只在用户点同一个按钮时才申请。
function enterCinema() {
  $('#modal-player').classList.add('cinema');
  syncFullscreenButton();
  wakeControls();
}
function syncFullscreenButton() {
  const on = $('#modal-player').classList.contains('cinema') || !!document.fullscreenElement;
  const btn = $('#btn-fullscreen');
  const label = on ? '退出全屏' : '网页全屏';
  btn.classList.toggle('on', on);
  btn.title = label;
  btn.setAttribute('aria-label', label);
}
// 网页内铺满的进入与退出都在同一个按钮上，且不再自己申请浏览器真全屏：
// 想用真全屏就点视频原生控制条里的全屏按钮，fullscreenchange 会把两种状态绑在一起。
function toggleCinema() {
  if ($('#modal-player').classList.contains('cinema')) exitCinema();
  else enterCinema();
}
function leaveFullscreen() {
  try {
    if (!document.fullscreenElement) return;
    const p = document.exitFullscreen?.();
    if (p && typeof p.catch === 'function') p.catch(() => {});
  } catch (_) {}
}
function exitCinema() {
  $('#modal-player').classList.remove('cinema', 'controls-hidden');
  syncFullscreenButton();
  leaveFullscreen();
}
document.addEventListener('fullscreenchange', () => {
  // 视频原生全屏按钮进入时保持网页内铺满；Esc 退出真全屏时把铺满态一起收掉。
  if (document.fullscreenElement) enterCinema();
  else if ($('#modal-player').classList.contains('cinema')) exitCinema();
  syncFullscreenButton();
});

async function attachMedia(video, src, type, gen) {
  if (type === 'm3u8' && window.Hls?.isSupported()) {
    const swOk = await ensureSW();
    if (!playCtx || playCtx.gen !== gen) return; // 等待 Service Worker 时播放器已被关掉
    if (!swOk && src.includes('__vtb__/asset')) {
      // 没被 SW 接管的代理地址必然 404：直接退回原始 m3u8，先让这一集能播起来。
      try { src = new URL(src).searchParams.get('url') || src; } catch { /* 保留原地址 */ }
      logEvent('play', 'Service Worker 未接管，改用直连地址起播', 'warn');
    }
    const inst = new window.Hls({ enableWorker: true, maxBufferLength: 30 });
    hls = inst;
    inst.on(window.Hls.Events.ERROR, (_e, data) => {
      if (data.fatal && playCtx?.gen === gen) onPlaybackError(`${data.type} / ${data.details}`);
    });
    // 拿到真实 level 后再补一次带宽/分辨率（loadSource 阶段还读不到）。
    if (window.Hls.Events.LEVEL_LOADED) {
      inst.on(window.Hls.Events.LEVEL_LOADED, () => { if (playCtx?.gen === gen) notePlaybackVerified(true); });
    }
    inst.loadSource(src);
    inst.attachMedia(video);
  } else if (type === 'm3u8' && video.canPlayType('application/vnd.apple.mpegurl')) {
    video.src = src;
  } else if (type === 'm3u8') {
    playerHint('当前浏览器不支持 HLS 播放，换 Chrome / Edge 试试');
  } else {
    video.src = src;
  }
}

async function play(item, ep, stream, plan = null, tried = new Set()) {
  if (!item || !ep || !stream) return;
  // 同一地址已被别的集播过就不能再用：换成本集尚未占用的一条，实在没有就停播并明说。
  const owner = streamOwners.get(streamOwnerKey(item, stream.url));
  if (owner && owner !== ep.href) {
    const alt = plan?.streams?.find((s) => !streamOwners.has(streamOwnerKey(item, s.url))
      || streamOwners.get(streamOwnerKey(item, s.url)) === ep.href);
    if (!alt) { playerHint('这一集和别集解析到同一地址，已停播以免串集'); return; }
    stream = alt;
  }
  streamOwners.set(streamOwnerKey(item, stream.url), ep.href);
  stopPlayback();
  const number = Math.max(1, parseInt(ep.ep, 10) || 1);
  tried = new Set(tried); tried.add(stream.url);
  const prog = effectiveProgress(item);
  const saved = prog?.ep === number && prog?.dur > 0 ? prog.pos : 0;
  playCtx = { item, ep, number, href: ep.href, stream, plan, tried, saved, gen: ++playGen,
    startedAt: Date.now(), verified: false };
  state.skipStart = null; // 换集/换线后上一次的「广告起点」不该继续生效
  renderSkipList();
  state.episode = ep;
  state.source = ep.source || state.source;
  $('#player-title').textContent = `${item.title} · ${ep.label || `第${number}集`} · ${ep.source || ep.sid || '默认'}线`;
  syncLineBadge();
  modal('#modal-player', true);
  enterCinema();
  let host = '';
  try { host = new URL(stream.url).hostname; } catch (_) { /* 相对地址 */ }
  playerHint(`${ep.label || `第${number}集`}${host ? ` · ${host}` : ''}`, 3000);
  const video = $('#video');
  video.addEventListener('loadedmetadata', onLoadedMetadata, { once: true });
  video.addEventListener('ended', onEnded);
  video.addEventListener('timeupdate', onTimeUpdate);
  video.addEventListener('error', onVideoError);
  video.addEventListener('pause', saveProgress);
  const src = await mediaSource(stream, ep.href);
  if (!playCtx || playCtx.gen !== playGen) return;
  playCtx.src = src;
  state.nextFailed = 0;
  attachMedia(video, src, stream.type, playCtx.gen).catch((err) => playerHint(`起播失败：${err.message}`));
  clearInterval(progressTimer);
  progressTimer = setInterval(saveProgress, 10000);
  renderEpisodes(); renderPlayerEpisodes();
  startSegmentCache(plan);
  renderActivity();
}

/* 画面真的出来了就是最硬的验证：把真实分辨率、起播耗时和 hls.js 估算带宽写回线路偏好。
   以前 Service Worker 没接管 → 全部探活记 unknown → 明明在播，面板却写「画质未验证 · 未测速」。 */
function notePlaybackVerified(force = false) {
  const ctx = playCtx;
  if (!ctx || (ctx.verified && !force)) return;
  const video = $('#video');
  if (!video || (Number(video.readyState) || 0) < 2) return;
  const key = lineKey(ctx.item, ctx.ep);
  const pref = linePrefs[key] || {};
  const name = String(ctx.ep?.source || ctx.ep?.sid || '默认');
  const level = hls?.levels?.[hls.currentLevel];
  const height = Number(video.videoHeight) || Number(level?.height) || 0;
  const bw = Number(hls?.bandwidthEstimate) || Number(level?.bitrate) || 0; // bits/s
  const startMs = ctx.verified ? (Number(pref.startMs) || 0)
    : Math.max(0, Date.now() - (ctx.startedAt || Date.now()));
  const rate = Number.isFinite(Number(pref.okRate)) ? Number(pref.okRate) : 0.5;
  linePrefs[key] = {
    ...pref, name, ads: pref.ads === true, played: true, playAt: Date.now(),
    height: height || Number(pref.height) || 0,
    bandwidth: bw || Number(pref.bandwidth) || 0,
    startMs,
    okRate: ctx.verified ? rate : Math.min(1, Math.round((rate * 0.7 + 0.3) * 1000) / 1000),
    at: Date.now(),
  };
  saveLinePrefs();
  ctx.verified = true;
  logEvent('line', `实测起播 ${name} 线 · 第${ctx.number}集 · ${height ? `${height}p` : '画质未读到'}`
    + `${bw ? ` · ${Math.round(bw / 100000) / 10} Mbps` : ''} · 起播 ${startMs} ms`);
  if (!$('#player-lines-panel').classList.contains('hidden')) renderPlayerSources();
  syncLineBadge(); renderPlayerDiagnostics(); renderActivity();
}

function onLoadedMetadata() {
  if (!playCtx) return;
  notePlaybackVerified();
  const video = $('#video');
  if (playCtx.saved > 5 && Number.isFinite(video.duration)) video.currentTime = Math.min(playCtx.saved, video.duration - 2);
  const p = video.play();
  if (p && typeof p.catch === 'function') p.catch(() => playerHint('点播放键开始'));
}

function onVideoError() {
  const v = $('#video');
  onPlaybackError(v.error ? `视频错误 ${v.error.code}` : '视频加载失败');
}
let playbackFailoverGen = 0;
async function onPlaybackError(msg) {
  logEvent('play', `播放出错 ${msg}，尝试本集其它线路`, 'warn');
  const ctx = playCtx;
  if (!ctx) return;
  const gen = ctx.gen;
  if (playbackFailoverGen === gen) return; // hls.js 同一次 fatal 会连发好几条，只处理一次
  playbackFailoverGen = gen;
  const pool = ctx.plan?.streams || [];
  const next = pool.find((s) => !ctx.tried.has(s.url));
  if (next) {
    playerHint(`播放出错（${msg}），自动换线路…`);
    play(ctx.item, ctx.ep, next, ctx.plan, ctx.tried);
    return;
  }
  // 一次 loadEpisode 只解析一条线路的播放页，所以 plan.streams 通常只有 1 条。
  // 旧版在这里就说「尝试本集其它线路」却无路可换，于是 networkError/manifestLoadError
  // 之后一直停在黑屏。现在把同一集的其它线路按偏好逐条解析并起播，广告线路只排后面、依旧可试。
  const cur = String(ctx.ep.source || ctx.ep.sid || '默认');
  const lines = detailEpisodes(ctx.item).filter((e) => e.ep === ctx.number && (e.source || '默认') !== cur);
  const rank = (e) => {
    const p = linePrefs[lineKey(ctx.item, e)] || {};
    return (p.ads === true ? -ADS_PENALTY : 0) + (Number(p.okRate) || 0.5) * 40
      + (Number(p.height) || 0) / 200 - (Number(p.ms) || 0) / 100;
  };
  lines.sort((a, b) => rank(b) - rank(a));
  let lastErr = '';
  for (const e of lines) {
    if (!playCtx || playCtx.gen !== gen) return; // 用户已经关播放器或手动换源
    try {
      const out = await resolveEpisode(ctx.item, e.href);
      const stream = out.streams?.find((s) => !ctx.tried.has(s.url)
        && (!streamOwners.has(streamOwnerKey(ctx.item, s.url))
          || streamOwners.get(streamOwnerKey(ctx.item, s.url)) === e.href));
      if (!stream) continue;
      state.source = e.source || state.source;
      state.episode = e;
      logEvent('line', `播放出错自动换 ${e.source || e.sid || '默认'} 线（第${ctx.number}集，${msg}）`);
      playerHint(`播放出错（${msg}），改试 ${e.source || e.sid || '默认'} 线的同一集…`);
      play(ctx.item, e, stream, {
        item: ctx.item, ep: e, streams: out.streams,
        results: out.streams.map(() => ({ cls: 'untested', label: '未探活（直接起播）' })),
        best: stream, at: Date.now(), next: out.next || '',
      }, ctx.tried);
      return;
    } catch (err) { lastErr = String(err?.message || err); }
  }
  if (!playCtx || playCtx.gen !== gen) return;
  playerHint(`播放出错：${msg} · 已试完全部线路${lastErr ? `（${lastErr.slice(0, 60)}）` : ''}，可点「选集」换集或「下一集」`);
  togglePlayerEpisodes(true);
}

function onTimeUpdate() {
  const v = $('#video');
  if (!playCtx) return;
  notePlaybackVerified();
  enforceSkipRanges();
  renderSkipTime();
  if (!Number.isFinite(v.duration) || v.duration <= 0) return;
  const left = v.duration - v.currentTime;
  if (left > 0 && left <= NEXT_LEAD) prefetchNext();
}

// 后台预取：快到片尾时把下一集的播放地址解析 + 探活 + 预缓冲做完，片尾直接接上。
async function prefetchNext() {
  if (!playCtx || state.prefetching || state.nextPlan || Date.now() - state.nextFailed < 20000) return;
  const next = nextEpisode(playCtx.item, playCtx.ep);
  if (!next) return;
  const gen = playCtx.gen;
  state.prefetching = true;
  try {
    const plan = await resolveAndProbe(next, playCtx.item, { probe: false });
    if (!playCtx || playCtx.gen !== gen || !plan?.best) { state.nextFailed = Date.now(); return; }
    await warmNext(plan);
    state.nextPlan = plan;
    $('#btn-next-ep').classList.add('ready');
    playerHint(`下一集 ${plan.ep.label || `第${plan.ep.ep}集`} 已后台就绪`);
  } catch (err) {
    state.nextFailed = Date.now();
    console.warn('下一集预加载失败：', err.message);
  } finally { state.prefetching = false; }
}

async function warmNext(plan) {
  try {
    const src = await mediaSource(plan.best, plan.ep.href);
    const hidden = document.createElement('video');
    hidden.preload = 'auto'; hidden.muted = true; hidden.playsInline = true;
    hidden.style.display = 'none';
    document.body.appendChild(hidden);
    if (plan.best.type === 'm3u8' && window.Hls?.isSupported()) {
      const h = new window.Hls({ enableWorker: true, maxBufferLength: 8, maxMaxBufferLength: 16 });
      h.loadSource(src); h.attachMedia(hidden);
      plan.preload = { hls: h, video: hidden };
    } else {
      hidden.src = src; hidden.load();
      plan.preload = { hls: null, video: hidden };
    }
  } catch (_) { /* 预缓冲失败不影响片尾自动播放 */ }
}

function clearNextPlan() {
  const plan = state.nextPlan;
  if (plan?.preload) {
    try { plan.preload.hls?.destroy(); } catch (_) {}
    try { plan.preload.video?.remove?.(); } catch (_) {}
    plan.preload = null;
  }
  state.nextPlan = null;
  $('#btn-next-ep').classList.remove('ready');
}

function onEnded() {
  if (!playCtx) return;
  saveProgress();
  const plan = state.nextPlan;
  if (plan && plan.ep.ep > playCtx.number) { playPrepared(plan); return; }
  playNext();
}
function playPrepared(plan) {
  const { item, ep, best } = plan;
  clearNextPlan();
  play(item, ep, best, plan);
  playerHint(`已无缝衔接 ${ep.label || `第${ep.ep}集`}`);
}
async function playNext() {
  if (!playCtx) return;
  const next = nextEpisode(playCtx.item, playCtx.ep);
  if (!next) { playerHint('已经是最后一集'); renderPlayerEpisodes(); return; }
  const plan = state.nextPlan && state.nextPlan.ep.ep === next.ep ? state.nextPlan : null;
  if (plan) return playPrepared(plan);
  playerHint(`正在自动解析并播放 ${next.label || `第${next.ep}集`}…`);
  state.episode = next;
  state.source = next.source || state.source;
  renderEpisodes(); renderPlayerEpisodes();
  await loadEpisode(next);
}
function togglePlayerEpisodes(force = null) {
  const box = $('#player-episodes');
  const show = force === null ? box.classList.contains('hidden') : force;
  if (show) { togglePlayerLines(false); togglePlayerSkip(false); renderPlayerEpisodes(); refreshCachedBadges(); }
  box.classList.toggle('hidden', !show);
}
// 换源面板与选集抽屉互斥，各自占播放器右侧整块，不互相挤压。
function togglePlayerLines(force = null) {
  const box = $('#player-lines-panel');
  const show = force === null ? box.classList.contains('hidden') : force;
  if (show) { togglePlayerEpisodes(false); togglePlayerSkip(false); renderPlayerSources(); }
  box.classList.toggle('hidden', !show);
}
function holdPlayerPanels(ms = 10000) {
  state.panelHoldUntil = Math.max(Number(state.panelHoldUntil) || 0, Date.now() + ms);
}

function saveProgress() {
  if (!playCtx) return;
  const video = $('#video');
  if (!Number.isFinite(video.currentTime) || video.currentTime < 1) return;
  const item = playCtx.item;
  const input = { ep: playCtx.number, pos: video.currentTime, dur: video.duration || 0 };
  if (store.get(item.id)) {
    if (store.progress(item.id, input)) persist();
  } else {
    const key = makeKey(item.title);
    if (!key || !/^\d{1,32}$/.test(String(item.siteId || ''))) return;
    const entry = {
      key, title: item.title.slice(0, 200), ep: playCtx.number,
      pos: Math.round(input.pos), dur: Math.round(input.dur),
      site: item.site || 'gqc', siteId: String(item.siteId), updatedAt: Date.now(),
    };
    if (store.setOverlayProgress(entry)) persist();
  }
  // 网页上播出来的进度写回脚本共用的 v1 进度快照，站点标签页同步后也能看到。
  const key = makeKey(item.title);
  const entry = store.data.overlays.progress.find((x) => x.key === key);
  if (entry && bridgeVersion && Date.now() - lastProgressSyncAt >= PROGRESS_SYNC_GAP) {
    lastProgressSyncAt = Date.now();
    syncMessage('progress', { entry: { ...entry } })
      .catch((err) => console.warn('观看进度同步失败：', err.message));
  }
}

function stopPlayback() {
  cacheToken++; // 换集/关播放器立即作废在跑的预缓冲任务
  clearInterval(progressTimer);
  progressTimer = null;
  const video = $('#video');
  video.removeEventListener('loadedmetadata', onLoadedMetadata);
  video.removeEventListener('ended', onEnded);
  video.removeEventListener('timeupdate', onTimeUpdate);
  video.removeEventListener('error', onVideoError);
  video.removeEventListener('pause', saveProgress);
  video.pause();
  video.removeAttribute('src');
  video.load();
  if (hls) { hls.destroy(); hls = null; }
  clearNextPlan();
}

function closePlayer() {
  saveProgress();
  stopPlayback();
  playCtx = null;
  exitCinema();
  modal('#modal-player', false);
  $('#player-episodes').classList.add('hidden');
  $('#player-lines-panel').classList.add('hidden');
  togglePlayerSkip(false);
  state.cache = null; renderCacheMeter();
  renderEpisodes();
  renderActivity();
}

// ── 事件绑定 ────────────────────────────────────────────────────────────────

function syncAutoLineButton() {
  const btn = $('#btn-line-auto');
  btn.textContent = `自动最佳线路：${settings.autoLine ? '开' : '关'}`;
  btn.classList.toggle('on', !!settings.autoLine);
  btn.title = settings.autoLine ? '选集时自动验证线路并沿用最佳的一条（点此关闭）' : '选集时自动验证线路并沿用最佳的一条（点此开启）';
}
syncAutoLineButton();
syncLineBadge();
syncDiagnostics();
renderCacheMeter();
logEvent('init', 'Pages 版已加载');
// 播放器内直接标记广告：作用于「整条线路」，不是单一一集；标记后立刻重新自动选路。
async function toggleLineAds() {
  const ep = playCtx?.ep || state.episode;
  const item = playCtx?.item || state.detail;
  if (!item || !ep) return toast('先播放一集，再标记这条线路');
  const name = String(ep.source || ep.sid || '默认');
  const key = lineKey(item, ep);
  const ads = linePrefs[key]?.ads === true;
  await setLineAds(name, ads);
}
$('#btn-line-ads').addEventListener('click', () => toggleLineAds());
$('#btn-log-export').addEventListener('click', () => downloadLog());
$('#btn-log-copy').addEventListener('click', () => copyLog());
$('#btn-log-clear').addEventListener('click', () => {
  logLines.length = 0;
  logEvent('log', '日志已手动清空');
  renderLogView();
});
$('#btn-line-auto').addEventListener('click', () => {
  settings.autoLine = !settings.autoLine;
  saveSettings();
  syncAutoLineButton();
  if (settings.autoLine) state.lineChosenFor = ''; // 开启后下一次选集立即重测
  toast(settings.autoLine
    ? '已开启：选集时自动验证各线路能否播放，按速度与画质选最佳并沿用'
    : '已关闭自动最佳线路');
});
// 测速进行中把「已测几条/共几条」写在按钮上，确认不是中途关掉了测试。
const LINE_TEST_LABEL = '测试所有源信息';
function syncLineTestButton() {
  const btn = $('#btn-player-line-test');
  if (!btn) return;
  if (!state.lineBusy) {
    // 后台测速结束时也要还原，别把「测试中… 6/6」一直留在按钮上。
    if (!btn.disabled) btn.textContent = LINE_TEST_LABEL;
    return;
  }
  const total = state.lineTestTotal || 0, done = state.lineTestDone || 0;
  if (total) btn.textContent = `测试中… ${done}/${total}`;
  renderActivity();
}

// 换源面板里直接测全部线路：画质/速度/成功率/广告标记写回每行简介，不用退回详情页。
$('#btn-player-line-test').addEventListener('click', async () => {
  const item = playCtx?.item || state.detail;
  const ep = playCtx?.ep || state.episode;
  if (!item || !ep) return toast('先播放一集，再测试线路');
  const btn = $('#btn-player-line-test');
  const label = btn.textContent;
  btn.disabled = true; btn.textContent = '测试中…';
  try {
    const names = playerLineNames();
    logEvent('line', `换源面板测试全部 ${names.length} 条线路 · ${ep.label || `第${ep.ep}集`}`);
    let winner = '';
    if (state.lineBusy) {
      // 后台正好在测就等它收尾再刷新面板，别同时打两轮桥请求。
      for (let i = 0; i < 60 && state.lineBusy; i++) await new Promise((r) => setTimeout(r, 500));
    } else {
      winner = (await pickBestLine(item, ep))?.name || '';
    }
    renderPlayerSources(); syncLineBadge();
    playerHint(winner
      ? `已测完 ${names.length} 条线路，最佳 ${winner}（下一集起沿用）`
      : `已测完 ${names.length} 条线路，本轮没有可自动选用的线路（可在下方手动选）`, 4200);
    toast(winner ? `全部 ${names.length} 条线路已测，最佳 ${winner}` : `全部 ${names.length} 条线路已测，暂无更好的线路`);
  } finally { btn.disabled = false; btn.textContent = label; }
});

$('#tab-catalog').addEventListener('click', () => switchView('catalog'));
$('#tab-library').addEventListener('click', () => switchView('library'));
for (const key of ['channel', 'sort', 'type', 'region', 'year']) {
  $(`#cat-${key}`).addEventListener('change', (e) => changeFilter(key, e.target.value));
}
$('#cat-reload').addEventListener('click', () => loadCatalogBatch(true));
$('#btn-block-preview').addEventListener('click', () => {
  state.blockPreview = !state.blockPreview;
  const btn = $('#btn-block-preview');
  btn.classList.toggle('on', state.blockPreview);
  btn.textContent = state.blockPreview ? '退出屏蔽预览' : '暂时恢复屏蔽';
  render();
  toast(state.blockPreview ? '已暂时显示被屏蔽的影片，点卡片上的「解除屏蔽」可撤销；刷新后恢复隐藏' : '已退出预览，屏蔽影片重新隐藏');
});
$('#page-prev').addEventListener('click', () => {
  if (state.pager?.prev || (state.pager?.current || 1) > 1) changeFilter('page', Math.max(1, (state.pager.current || 1) - 1));
});
$('#page-next').addEventListener('click', () => {
  // 「下一页」也走追加，不把已翻到的卡片清掉，配合无限翻页的手感。
  if (!state.catEnd) loadCatalog(true);
});
$('#page-go').addEventListener('click', () => changeFilter('page', $('#page-jump').value));
$('#page-jump').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#page-go').click(); });

$('#search').addEventListener('input', () => { state.limit = 120; render(); });
for (const id of ['#filter-site', '#sort']) $(id).addEventListener('change', () => { state.limit = 120; render(); });

$('#btn-settings').addEventListener('click', () => {
  $('#set-tpl').value = settings.tpl;
  $('#set-tpls').value = settings.fallbacks.join('\n');
  $('#set-playproxy').checked = settings.playProxy;
  $('#set-cachemb').value = String(settings.cacheMB);
  $('#set-result').classList.add('hidden');
  renderSyncInfo(); refreshCacheUsage(); refreshCachedBadges(); renderLogView();
  modal('#modal-settings', true);
});
$('#set-test').addEventListener('click', async () => {
  const box = $('#set-result');
  box.classList.remove('hidden');
  box.textContent = '测试中…';
  const probe = 'https://raw.githubusercontent.com/GT-not-GD/video-toolbox/main/README.md';
  const tpls = [$('#set-tpl').value.trim(), ...$('#set-tpls').value.split('\n').map((s) => s.trim()).filter(Boolean)];
  const lines = [];
  if (bridgeVersion) {
    try {
      const html = await bridgeFetch(`${GQC_ORIGIN}/vodshow/dongman--hits---------.html`, `${GQC_ORIGIN}/`);
      lines.push(`✓ 用户脚本桥 → 共青春影院列表 ${html.length} 字节${html.includes('/neirong/') ? '，含影片链接' : '，但未含影片链接'}`);
    } catch (err) {
      lines.push(`✗ 用户脚本桥 → ${err.message}`);
    }
  } else {
    lines.push('✗ 用户脚本桥：未检测到（安装/更新视频工具箱到 v3.35.51+ 后刷新本页）');
  }
  for (const tpl of tpls) {
    if (!/^https:\/\/[^/]+\//i.test(tpl) || !tpl.includes('{url}')) { lines.push(`✗ 模板无效 ${tpl}`); continue; }
    try {
      const res = await fetch(proxyHref(probe, tpl, ''), { signal: AbortSignal.timeout(12000) });
      const text = await res.text();
      lines.push(`${res.ok && text.includes('视频工具箱') ? '✓' : '✗'} ${new URL(tpl).hostname} → HTTP ${res.status}, ${text.length} 字节`);
    } catch (err) { lines.push(`✗ ${new URL(tpl).hostname} → ${err.message}`); }
  }
  lines.push(`Service Worker：${await ensureSW() ? '可用' : '不可用'}`);
  box.textContent = lines.join('\n');
});
$('#set-reset').addEventListener('click', () => {
  $('#set-tpl').value = DEFAULT_TPL;
  $('#set-tpls').value = DEFAULT_FALLBACKS.join('\n');
  $('#set-playproxy').checked = true;
  $('#set-cachemb').value = String(DEFAULT_CACHE_MB);
});
$('#set-save').addEventListener('click', () => {
  const tpl = $('#set-tpl').value.trim();
  if (!/^https:\/\/[^/]+\//i.test(tpl) || !tpl.includes('{url}')) return toast('模板必须是含 {url} 的 https 地址');
  settings = {
    tpl,
    fallbacks: $('#set-tpls').value.split('\n').map((s) => s.trim()).filter((s) => /^https:\/\/[^/]+\//i.test(s) && s.includes('{url}')).slice(0, 4),
    playProxy: $('#set-playproxy').checked,
    autoLine: settings.autoLine === true,
    cacheMB: cacheBudgetMB($('#set-cachemb').value),
  };
  saveSettings();
  notifyCachePolicy();
  if (playCtx) startSegmentCache(playCtx.plan); // 改上限立即按新预算继续缓存
  renderCacheMeter();
  render();
  modal('#modal-settings', false);
  toast('设置已保存');
});

$('#btn-sync').addEventListener('click', async () => {
  if (syncNeedsConnect) {
    try {
      await syncMessage('connect');
      toast('已打开 Google 授权标签页，完成后再点一次「云端同步」');
      setSyncStatus('等待 Google 授权');
      syncNeedsConnect = false;
      $('#btn-sync').textContent = '云端同步';
    } catch (err) { toast(`连接失败：${err.message}`); }
    return;
  }
  cloudSync(true);
});

$('#btn-add-library').addEventListener('click', () => {
  const item = state.detail;
  if (!item || item.preview !== true) return;
  const out = store.upsert({
    site: item.site, siteId: item.siteId, title: item.title, cover: item.cover,
    description: item.description, meta: item.meta, origin: item.origin,
    detailUrl: item.detailUrl, hex: item.hex, prefix: item.prefix, episodes: item.episodes,
  });
  persist();
  modal('#modal-detail', false);
  render();
  toast(out.reason === 'blacklisted' ? '这部片在黑名单里' : '已加入片库，去「我的片库」管理');
});
$('#btn-player-diagnostics').addEventListener('click', () => {
  state.showDiagnostics = !state.showDiagnostics;
  syncDiagnostics();
});
$('#btn-player-log-export').addEventListener('click', () => downloadLog());
$('#btn-cache-clear').addEventListener('click', async () => {
  await clearCache();
  cacheToken++;
  state.cache = null;
  state.cacheTracks?.clear();
  renderCacheMeter(); refreshCacheUsage();
  toast('已清空分片缓存');
});
async function refetchEpisodes() {
  if (!state.detail?.detailUrl) return;
  toast('正在从原站重抓…');
  try {
    const { meta } = await fetchDetail(state.detail.detailUrl);
    state.detail.title = meta.title || state.detail.title;
    state.detail.cover = meta.cover || state.detail.cover;
    state.detail.description = meta.description || state.detail.description;
    state.detail.meta = meta.meta;
    const known = new Set(state.detail.episodes.map((e) => e.href));
    for (const ep of meta.episodes) if (!known.has(ep.href)) state.detail.episodes.push(ep);
    if (store.get(state.detail.id)) persist();
    state.source = '';
    state.episode = null;
    renderEpisodes(); renderPlayerEpisodes(); render();
    const st = episodeStats(state.detail);
    toast(`重抓完成：${st.episodes} 集 / ${st.links} 个链接`);
  } catch (err) { toast(err.message); }
}
$('#btn-player-fetch-ep').addEventListener('click', () => refetchEpisodes());
// 屏蔽只有一个写入口：本地先隐藏，再把 add op 追加到共青春影院 v1 池的唯一日志。
async function commitBlock(siteId, title) {
  store.blacklistAdd(title, siteId);
  persist(); render();
  toast('已屏蔽，正在同步到共青春影院…');
  try {
    const res = await syncMessage('block', { siteId: String(siteId), title });
    if (Array.isArray(res.blacklist)) {
      store.setBlocklist(res.blacklist);
      store.write(); render();
    }
    toast('已屏蔽，两端用的是同一份名单');
  } catch (err) {
    toast(`屏蔽已存在本地，云端同步失败：${err.message}`);
  }
}
async function blockCard(card) {
  if (!/^\d{1,32}$/.test(String(card.siteId || ''))) return toast('这部片没有站点编号，无法同步屏蔽');
  return commitBlock(String(card.siteId), card.title);
}
// 暂时恢复屏蔽：预览态里点卡片上的「解除屏蔽」，本地先放行，再写回同一份 v1 池操作日志。
async function commitUnblock(siteId) {
  if (!/^\d{1,32}$/.test(String(siteId || ''))) return toast('这部片没有站点编号，无法解除');
  const local = store.data.overlays.blacklist.filter((x) => x.id !== String(siteId));
  store.setBlocklist(local);
  persist(); render();
  toast('已暂时恢复，正在同步到共青春影院…');
  try {
    const res = await syncMessage('unblock', { siteId: String(siteId) });
    if (Array.isArray(res.blacklist)) { store.setBlocklist(res.blacklist); store.write(); render(); }
    toast('已解除屏蔽，两端用的是同一份名单');
  } catch (err) {
    toast(`本地已恢复，云端解除失败：${err.message}`);
  }
}
$('#btn-blacklist').addEventListener('click', () => {
  const item = state.detail;
  if (!item || item.preview || !/^\d{1,32}$/.test(String(item.siteId || ''))) return;
  store.remove(item.id);
  modal('#modal-detail', false);
  commitBlock(item.siteId, item.title);
});
function deleteDetailItem() {
  const item = playCtx?.item || state.detail;
  if (!item || item.preview) return toast('预览片不能删除');
  if (playCtx) closePlayer();
  store.remove(item.id);
  persist(); render();
  modal('#modal-detail', false);
  $('#player-lines-panel').classList.add('hidden');
  toast('已删除');
}
$('#btn-player-delete').addEventListener('click', () => deleteDetailItem());

// ── 自绘播放器控制条 ─────────────────────────────────────────────────────────
// 原生 <video controls> 是浏览器 shadow DOM，没法往里插按钮；改成一条自己的控制栏，
// 播放/进度/音量与选集、下一集、网页全屏、浏览器全屏全在同一行，彼此不重叠。
function bindPlayerControls() {
  const video = $('#video');
  const play = $('#btn-play'), seek = $('#seek'), vol = $('#volume'), mute = $('#btn-mute');
  const now = $('#time-now'), dur = $('#time-dur'), nativeFs = $('#btn-native-fs');
  let dragging = false;
  const syncPlay = () => {
    play.classList.toggle('on', !video.paused);
    play.title = video.paused ? '播放' : '暂停';
    play.setAttribute('aria-label', play.title);
  };
  const syncTime = () => {
    const d = Number.isFinite(video.duration) ? video.duration : 0;
    now.textContent = fmtTime(video.currentTime || 0);
    dur.textContent = fmtTime(d);
    if (!dragging) seek.value = d ? String(Math.round((video.currentTime || 0) / d * 1000)) : '0';
  };
  const syncVolume = () => {
    const quiet = video.muted || video.volume === 0;
    vol.value = String(quiet ? 0 : video.volume);
    mute.classList.toggle('on', quiet);
    mute.title = quiet ? '取消静音' : '静音';
    mute.setAttribute('aria-label', mute.title);
  };
  const togglePlay = () => {
    if (video.paused) {
      const p = video.play();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } else video.pause();
  };
  for (const [ev, fn] of [['play', syncPlay], ['pause', syncPlay], ['timeupdate', syncTime],
    ['loadedmetadata', syncTime], ['durationchange', syncTime], ['volumechange', syncVolume]]) {
    video.addEventListener(ev, fn);
  }
  video.addEventListener('click', togglePlay);
  play.addEventListener('click', togglePlay);
  seek.addEventListener('pointerdown', () => { dragging = true; });
  seek.addEventListener('change', () => { dragging = false; });
  document.addEventListener('pointerup', () => { dragging = false; });
  seek.addEventListener('input', () => {
    const d = Number.isFinite(video.duration) ? video.duration : 0;
    if (d) video.currentTime = Number(seek.value) / 1000 * d;
  });
  vol.addEventListener('input', () => {
    video.volume = Number(vol.value);
    video.muted = Number(vol.value) === 0;
  });
  mute.addEventListener('click', () => { video.muted = !video.muted; });
  nativeFs.addEventListener('click', () => {
    // 真全屏只由用户点这个按钮申请，进场铺满（enterCinema）绝不自动申请；
    // fullscreenchange 会把浏览器全屏与网页全屏按钮的状态绑在一起。
    if (document.fullscreenElement) leaveFullscreen();
    else {
      const p = $('#modal-player').requestFullscreen?.();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    }
  });
  document.addEventListener('keydown', (e) => {
    if ($('#modal-player').classList.contains('hidden')) return;
    // 焦点在控制条按钮/滑块上时交给控件自己处理，避免空格触发两次播放/暂停。
    if (/^(?:BUTTON|INPUT|TEXTAREA|SELECT)$/.test(e.target?.tagName || '')) return;
    if (e.key === ' ' || e.key === 'k') { e.preventDefault(); togglePlay(); }
    else if (e.key === 'ArrowRight') video.currentTime = Math.min(video.currentTime + 10, video.duration || 0);
    else if (e.key === 'ArrowLeft') video.currentTime = Math.max(video.currentTime - 10, 0);
    else if (e.key === 'm') video.muted = !video.muted;
  });
  // 影院态下控制条与标题栏在停止操作约 2.6 秒后淡出，鼠标移动/暂停/悬停控制条立即回来。
  const playerModal = $('#modal-player'), bar = $('#player-controls');
  let hideTimer = null;
  const hide = () => {
    if (!playerModal.classList.contains('cinema')) return;
    // 标记画面广告 / 测全部线路这类操作期间，换源面板不要跟着进度条一起淡出。
    if (typeof state !== 'undefined' && Date.now() < (Number(state.panelHoldUntil) || 0)) {
      hideTimer = setTimeout(hide, 1000); return;
    }
    clearTimeout(hideTimer);
    if (!video.paused) playerModal.classList.add('controls-hidden');
  };
  const wake = () => {
    if (!playerModal.classList.contains('cinema')) return;
    playerModal.classList.remove('controls-hidden');
    clearTimeout(hideTimer);
    if (!video.paused) hideTimer = setTimeout(hide, 2600);
  };
  wakeControls = wake;
  const hideNow = () => {
    clearTimeout(hideTimer);
    if (playerModal.classList.contains('cinema') && !video.paused) playerModal.classList.add('controls-hidden');
  };
  playerModal.addEventListener('pointermove', wake);
  playerModal.addEventListener('pointerdown', wake);
  playerModal.addEventListener('mouseleave', hideNow);
  bar.addEventListener('pointerenter', () => { clearTimeout(hideTimer); playerModal.classList.remove('controls-hidden'); });
  // 播放器内状态条：平时收起，鼠标靠近顶部才淡入，离开顶部就收起。
  const statusStrip = $('#player-activity');
  let statusTimer = null;
  playerModal.addEventListener('pointermove', (e) => {
    if (!statusStrip || typeof e.clientY !== 'number') return;
    if (e.clientY <= 72) {
      statusStrip.classList.add('show');
      clearTimeout(statusTimer);
      statusTimer = setTimeout(() => statusStrip.classList.remove('show'), 2500);
    } else if (e.clientY > 140) {
      clearTimeout(statusTimer);
      statusStrip.classList.remove('show');
    }
  });
  // 在换源面板里点任何按钮（尤其标记画面广告）都把面板多留一会儿。
  const linesPanel = $('#player-lines-panel');
  linesPanel?.addEventListener?.('pointerdown', () => { holdPlayerPanels(12000); wake(); });
  video.addEventListener('play', wake);
  video.addEventListener('pause', wake);
  syncPlay(); syncTime(); syncVolume();
}

bindPlayerControls();
// 全站滚动条：滚动时才淡入细条，静止后自动隐形。
function bindScrollbarHints() {
  document.addEventListener('scroll', (e) => {
    const el = e.target === document ? document.documentElement : e.target;
    if (!el || typeof el.classList?.add !== 'function') return;
    el.classList.add('scrolling');
    clearTimeout(el.__vtbScrollTimer);
    el.__vtbScrollTimer = setTimeout(() => el.classList.remove('scrolling'), 700);
  }, true);
}
bindScrollbarHints();

/* ── 片中插播广告：标记起止 → 播到起点自动快进到终点 ──
   分片预缓冲把这一集缓在 Cache Storage 里，跳过去通常已经在缓冲区，
   因此 currentTime 一跳就接着播，不用重新走代理拿清单。样本广告视频到位后，
   可以在这份缓存上比对画面再自动生成片段，不必用户每次手动标记。 */
const SKIP_KEY = 'vtb_skip_ranges_v1';
let skipRanges = (() => {
  try {
    const raw = JSON.parse(localStorage.getItem(SKIP_KEY) || '{}');
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out = {};
    for (const [k, v] of Object.entries(raw)) {
      if (!Array.isArray(v)) continue;
      const list = v.filter((r) => Array.isArray(r) && Number.isFinite(Number(r[0]))
        && Number.isFinite(Number(r[1])) && Number(r[1]) > Number(r[0]))
        .map((r) => [Math.max(0, Number(r[0])), Number(r[1])]);
      if (list.length) out[k] = normalizeRanges(list).slice(0, 20);
    }
    return out;
  } catch { return {}; }
})();
function saveSkipRanges() {
  try { localStorage.setItem(SKIP_KEY, JSON.stringify(skipRanges)); } catch { /* 配额满不影响播放 */ }
}
function skipKey(item, ep) {
  return `${item?.id || item?.siteId || ''}:${ep?.ep || ''}:${ep?.source || ep?.sid || '默认'}`;
}
function skipRangesFor(item, ep) {
  const list = skipRanges[skipKey(item, ep)];
  return Array.isArray(list) ? list : [];
}
function normalizeRanges(list) {
  const sorted = list.map((r) => [Math.max(0, Number(r[0]) || 0), Math.max(0, Number(r[1]) || 0)])
    .filter((r) => r[1] - r[0] >= 0.5).sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && r[0] <= last[1] + 0.4) last[1] = Math.max(last[1], r[1]);
    else out.push([r[0], r[1]]);
  }
  return out;
}
function addSkipRange(a, b) {
  const item = playCtx?.item || state.detail, ep = playCtx?.ep || state.episode;
  if (!item || !ep) return toast('先播放一集，再标记广告片段');
  const start = Math.max(0, Number(a) || 0), end = Number(b) || 0;
  if (end - start < 0.5) return toast('广告片段至少 0.5 秒：先标起点，播到广告结束再标终点');
  const key = skipKey(item, ep);
  skipRanges[key] = normalizeRanges([...skipRangesFor(item, ep), [start, end]]).slice(0, 20);
  saveSkipRanges(); renderSkipList();
  logEvent('skip', `新增屏蔽片段 ${fmtTime(start)}–${fmtTime(end)}（第${playCtx?.number || ep.ep}集 · ${ep.source || ep.sid || '默认'}线）`);
  toast(`已屏蔽 ${fmtTime(start)}–${fmtTime(end)}，播到起点就自动快进`);
}
function removeSkipRange(index) {
  const item = playCtx?.item || state.detail, ep = playCtx?.ep || state.episode;
  const list = skipRangesFor(item, ep);
  if (index < 0 || index >= list.length) return;
  list.splice(index, 1);
  skipRanges[skipKey(item, ep)] = list;
  saveSkipRanges(); renderSkipList();
  toast('已删除这一段屏蔽片段');
}
function renderSkipTime() {
  const el = $('#psp-time'), v = $('#video');
  if (el && v) el.textContent = fmtTime(v.currentTime || 0);
}
function renderSkipList() {
  const box = $('#player-skip-list');
  if (!box) return;
  box.replaceChildren();
  const list = skipRangesFor(playCtx?.item || state.detail, playCtx?.ep || state.episode);
  if (!list.length) {
    const empty = document.createElement('div');
    empty.className = 'psp-row';
    empty.textContent = '本集还没有屏蔽片段';
    box.appendChild(empty);
  }
  list.forEach(([a, b], i) => {
    const row = document.createElement('div');
    row.className = 'psp-row';
    const label = document.createElement('span');
    label.textContent = `${fmtTime(a)} – ${fmtTime(b)}（${Math.round(b - a)} 秒，自动快进）`;
    const del = document.createElement('button');
    del.textContent = '删除';
    del.addEventListener('click', () => removeSkipRange(i));
    row.append(label, del);
    box.appendChild(row);
  });
  const startBtn = $('#btn-skip-start');
  if (startBtn) {
    startBtn.classList.toggle('on', state.skipStart !== null);
    startBtn.textContent = state.skipStart === null ? '标记广告起点' : `起点 ${fmtTime(state.skipStart)}`;
  }
  renderSkipTime();
}
function togglePlayerSkip(force = null) {
  const box = $('#player-skip-panel');
  const show = force === null ? box.classList.contains('hidden') : force;
  if (show) {
    togglePlayerLines(false); togglePlayerEpisodes(false);
    renderSkipList(); holdPlayerPanels(6000); wakeControls();
  }
  box.classList.toggle('hidden', !show);
}
function enforceSkipRanges() {
  const ctx = playCtx;
  if (!ctx) return;
  const v = $('#video');
  const t = Number(v?.currentTime);
  if (!Number.isFinite(t)) return;
  const hit = skipRangesFor(ctx.item, ctx.ep).find(([a, b]) => t >= a - 0.3 && t < b - 0.05);
  if (!hit) return;
  const key = `${ctx.gen}:${hit[0]}:${hit[1]}`;
  if (ctx.lastSkipKey === key && Date.now() - (ctx.lastSkipAt || 0) < 3000) return;
  ctx.lastSkipKey = key; ctx.lastSkipAt = Date.now();
  const dur = Number(v.duration);
  const target = Math.min(Number.isFinite(dur) && dur > 0 ? dur : Infinity, hit[1] + 0.08);
  if (Number.isFinite(target)) v.currentTime = target;
  logEvent('skip', `已快进屏蔽广告片段 ${fmtTime(hit[0])}–${fmtTime(hit[1])}（第${ctx.number}集）`);
  playerHint(`已跳过广告片段 ${fmtTime(hit[0])}–${fmtTime(hit[1])}`, 2500);
}

/* 下载影片：把本集已缓存的分片按清单顺序拼成一个可播放/可剪辑的文件。
   缓存不是「一整个 mp4」，而是逐片存在 Cache Storage；这里打包成 .ts（或 fMP4 的 .mp4），
   用户剪出广告样本发来后，就能在这份缓存上比对画面自动找出广告片段。 */
async function playlistInitUrl(manifest) {
  try {
    const r = await fetch(manifest, { signal: AbortSignal.timeout(20000) });
    if (!r?.ok) return '';
    const text = await r.text();
    const m = /#EXT-X-MAP:[^\n]*URI="([^"]+)"/i.exec(text);
    if (!m) return '';
    return new URL(m[1], manifest).href;
  } catch { return ''; }
}
async function downloadCachedVideo() {
  const ctx = playCtx;
  if (!ctx) return toast('先播放一集，再下载影片');
  if (state.download) return toast('正在打包上一部影片，稍等一下');
  // 本集缓冲完后 state.cache 会切成下一集，所以按集清单取，别把下一集打包成本集。
  const epKey = cacheEpisodeKey(ctx.item, ctx.ep);
  const track = state.cacheTracks?.get(epKey);
  const manifest = (state.cache?.key === epKey && state.cache.src)
    || track?.src || playCtx?.src || (state.cache?.key === epKey ? state.cache?.src : '')
    || await mediaSource(ctx.stream, ctx.ep.href);
  let urls = Array.isArray(track?.urls) ? track.urls.slice()
    : (state.cache?.key === epKey && Array.isArray(state.cache.urls) ? state.cache.urls.slice() : []);
  if (!urls.length) {
    try { urls = await segmentUrls(manifest); }
    catch (err) { return toast(`读不到本集分片清单：${err.message}`); }
  }
  if (!urls.length) return toast('本集还没有可下载的分片（清单没读到分片，或影片不是 m3u8）');
  // fMP4 的 #EXT-X-MAP 初始化分片不在普通分片行里，下载时要补上文件头，否则剪出来不能播。
  const initUrl = await playlistInitUrl(manifest);
  if (initUrl && !urls.includes(initUrl)) urls = [initUrl, ...urls];
  const cache = await openCache().catch(() => null);
  state.download = { done: 0, total: urls.length, bytes: 0, at: Date.now() };
  renderActivity();
  const parts = [];
  let bytes = 0, cached = 0;
  try {
    for (let i = 0; i < urls.length; i++) {
      let res = cache ? await cache.match(urls[i]).catch(() => null) : null;
      if (res) cached++;
      if (!res?.ok) {
        try { res = await (typeof segmentResponse === 'function'
          ? segmentResponse(urls[i], ctx.stream.referer || ctx.ep.href)
          : fetch(urls[i], { signal: AbortSignal.timeout(20000) })); } catch { res = null; }
      }
      const buf = res?.ok ? await res.arrayBuffer().catch(() => null) : null;
      if (buf?.byteLength) { parts.push(new Uint8Array(buf)); bytes += buf.byteLength; }
      state.download.done = i + 1; state.download.bytes = bytes;
      renderActivity();
    }
  } finally { state.download = null; renderActivity(); }
  if (!parts.length) return toast('缓存里还没有本集分片，等预缓冲跑一会儿再下载');
  let head = '';
  try { head = new TextDecoder().decode(parts[0].subarray(0, 64)); } catch { /* 二进制头不影响判断 */ }
  const mp4 = /ftyp|moof|styp|sidx/.test(head);
  const ext = mp4 ? 'mp4' : 'ts';
  const blob = new Blob(parts, { type: mp4 ? 'video/mp4' : 'video/mp2t' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${String(ctx.item.title || '影片').replace(/[\\/:*?"<>|]/g, '_')}-第${ctx.number}集-${ctx.ep.source || ctx.ep.sid || '默认'}线.${ext}`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  logEvent('download', `已打包 ${parts.length}/${urls.length} 片 · ${Math.round(bytes / 1024 / 1024)} MB · ${a.download}（本地下载，不上传）`);
  toast(`已下载 ${parts.length}/${urls.length} 片${cached < urls.length ? `（${cached} 片来自缓存，其余现取）` : ''}，剪广告样本给我即可`);
}

$('#btn-skip-segment').addEventListener('click', () => togglePlayerSkip());
$('#psp-close').addEventListener('click', () => togglePlayerSkip(false));
$('#btn-skip-start').addEventListener('click', () => {
  const v = $('#video');
  state.skipStart = Number(v?.currentTime) || 0;
  renderSkipList();
  toast(`已记下广告起点 ${fmtTime(state.skipStart)}，播到广告结束点「标记终点并保存」`);
});
$('#btn-skip-end').addEventListener('click', () => {
  const v = $('#video');
  if (state.skipStart === null) return toast('先点「标记广告起点」，再播到广告结束');
  const start = state.skipStart;
  state.skipStart = null;
  addSkipRange(start, Number(v?.currentTime) || 0);
});
$('#btn-skip-clear').addEventListener('click', () => {
  const item = playCtx?.item || state.detail, ep = playCtx?.ep || state.episode;
  skipRanges[skipKey(item, ep)] = [];
  state.skipStart = null;
  saveSkipRanges(); renderSkipList();
  toast('已清除本集全部屏蔽片段');
});
$('#btn-player-download').addEventListener('click', () => downloadCachedVideo());
renderSkipList();
$('#btn-fullscreen').addEventListener('click', toggleCinema);
$('#btn-next-ep').addEventListener('click', () => playNext());
$('#btn-player-episodes').addEventListener('click', () => togglePlayerEpisodes());
$('#btn-player-lines').addEventListener('click', () => togglePlayerLines());
$('#plp-close').addEventListener('click', () => togglePlayerLines(false));

document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => {
  const m = b.closest('.modal');
  if (m?.id === 'modal-player') closePlayer();
  else m?.classList.add('hidden');
}));
document.querySelectorAll('.modal').forEach((m) => m.addEventListener('click', (e) => {
  if (e.target !== m) return;
  if (m.id === 'modal-player') closePlayer();
  else m.classList.add('hidden');
}));
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (document.fullscreenElement) return;
  if (!$('#player-lines-panel').classList.contains('hidden')) { togglePlayerLines(false); return; }
  if (!$('#player-episodes').classList.contains('hidden')) { togglePlayerEpisodes(false); return; }
  // 影院态下第一次 Esc 先退回普通面板，第二次才关播放器，避免误关。
  if ($('#modal-player').classList.contains('cinema')) { exitCinema(); return; }
  if (!$('#modal-player').classList.contains('hidden')) closePlayer();
  document.querySelectorAll('.modal').forEach((m) => m.classList.add('hidden'));
});

// ── 启动 ────────────────────────────────────────────────────────────────────

const sel = $('#filter-site');
sel.innerHTML = '<option value="">全部站点</option>' + Object.entries(SITES)
  .map(([id, s]) => `<option value="${esc(id)}">${esc(s.name)}</option>`).join('');
$('#site-hints').innerHTML = `<div><b>内置频道</b> · <code>${GQC_ORIGIN}/vodshow/</code> · 共青春影院</div>`;

ensureSW();
initInfiniteScroll();
renderSyncInfo();
window.postMessage({ [BRIDGE_TAG]: 1, kind: 'ping' }, '*');
setTimeout(() => bridgeReadyResolve(), 1200);
await bridgeReady;
switchView('catalog');
// 云端同步不与首屏目录 / 首次验证 / 起播抢同一条桥，稍后再跑。
setTimeout(() => cloudSync(), 4000);
setInterval(() => cloudSync(), SYNC_INTERVAL);
