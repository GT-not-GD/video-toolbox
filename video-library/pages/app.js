'use strict';
import { Store } from './store.js';
import { SITES, parseSiteUrl, makeKey, buildPlayUrl } from './lib/sites.js';
import { extractMeta, extractStreams } from './lib/extract.js';
import { GQC_ORIGIN, DEFAULT_CATALOG, buildListUrl, parseCatalog, parseListPath } from './catalog.js';

const $ = (s) => document.querySelector(s);
const SCOPE = new URL('./', import.meta.url).href;
const SETTINGS_KEY = 'vtb_settings_v1';
const FILTER_KEY = 'vtb_catalog_v1';
const DEFAULT_TPL = 'https://api.allorigins.win/raw?url={url}';
const DEFAULT_FALLBACKS = ['https://corsproxy.io/?url={url}', 'https://api.codetabs.com/v1/proxy?quest={url}'];
const BRIDGE_TAG = '__vtbBridge';
const BRIDGE_TIMEOUT = 30000;
const SYNC_TIMEOUT = 90000;
const SYNC_KEY = 'vtb_sync_v1';
const SYNC_INTERVAL = 60000;
const SYNC_DEBOUNCE = 4000;
const SYNC_MIN_GAP = 30000;
const PROBE_TIMEOUT = 6000, PROBE_CONCURRENCY = 3, PROGRESS_SYNC_GAP = 30000;
const BRIDGE_HOSTS = [
  /^(?:www\.)?gqc2\.top$/i,
  /^(?:www\.)?ncat\d*\.(?:com|app)$/i,
  /^(?:www\.)?didahd\.[a-z]{2,}$/i,
  /^(?:www\.)?(?:godyrs\.cc|kingtv\.vip|dyrs\.me|dyrs\.mov)$/i,
];

const store = new Store();
store.load();
let settings = loadSettings();
const state = {
  view: 'catalog',
  cat: loadFilter(),
  cards: [], pager: null, filters: null, busy: false, error: '',
  detail: null, detailIsLib: false, source: '', limit: 120,
};
let hls = null, playCtx = null, progressTimer = null, toastTimer = null, swReady = null;
let probeRun = 0, lastProgressSyncAt = 0;
let bridgeVersion = 0, syncing = false, syncNeedsConnect = false, syncTimer = null, lastSyncAt = 0;
let syncMeta = loadSyncMeta();
const bridgePending = new Map(), syncPending = new Map();
let bridgeReadyResolve;
const bridgeReady = new Promise((r) => { bridgeReadyResolve = r; });

// 用户脚本桥：工具箱 v3.35.44+ 在本页注入的 GM_xmlhttpRequest / 同站标签页接力与 Drive 同步。
window.addEventListener('message', (ev) => {
  const d = ev && ev.data;
  if (!d || d[BRIDGE_TAG] !== 1 || ev.source !== window) return;
  if (d.kind === 'pong') {
    const wasOff = !bridgeVersion;
    bridgeVersion = Number(d.version) || 1;
    bridgeReadyResolve();
    // 桥比页面脚本晚挂载时，补一次目录加载，别让第一轮失败结果留在屏幕上。
    if (wasOff && state.view === 'catalog' && !state.cards.length && !state.busy) loadCatalog();
    return;
  }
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

function bridgeFetch(target, referer = '') {
  return new Promise((resolve, reject) => {
    const id = `b${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    const timer = setTimeout(() => {
      bridgePending.delete(id);
      reject(new Error('用户脚本桥无响应'));
    }, BRIDGE_TIMEOUT);
    bridgePending.set(id, { resolve, reject, timer });
    window.postMessage({ [BRIDGE_TAG]: 1, kind: 'req', id, url: target, referer }, '*');
  });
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
    return raw && typeof raw.digest === 'string' ? { digest: raw.digest, at: Number(raw.at) || 0 } : { digest: '', at: 0 };
  } catch { return { digest: '', at: 0 }; }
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
    if (manual) toast('未检测到视频工具箱 v3.35.44+，更新脚本后刷新本页');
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
    if (digest !== (pulled.library?.digest || '')) await syncMessage('push', { snapshot: text, digest });
    syncMeta = { digest, at: Date.now() };
    try { localStorage.setItem(SYNC_KEY, JSON.stringify(syncMeta)); } catch { /* 配额满不影响同步 */ }
    if (manual) toast(`云端同步完成：${merged.items} 部 · 屏蔽 ${merged.blacklist} 项 · 记录 ${merged.progress} 条`);
  } catch (err) {
    const msg = String(err?.message || err);
    syncNeedsConnect = /尚未连接 Google|授权|authorization/i.test(msg);
    if (manual) toast(`云端同步失败：${msg}`);
    else console.warn('云端同步失败：', msg);
  } finally {
    syncing = false;
    btn.disabled = false;
    btn.textContent = syncNeedsConnect ? '连接 Google' : '云端同步';
  }
}

function loadSettings() {
  const base = { tpl: DEFAULT_TPL, fallbacks: DEFAULT_FALLBACKS.slice(), playProxy: true };
  try {
    const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) || 'null');
    if (!raw) return base;
    return {
      tpl: typeof raw.tpl === 'string' && raw.tpl.includes('{url}') ? raw.tpl : base.tpl,
      fallbacks: Array.isArray(raw.fallbacks) ? raw.fallbacks.filter((x) => typeof x === 'string' && x.includes('{url}')).slice(0, 4) : base.fallbacks,
      playProxy: raw.playProxy !== false,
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

function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 3500);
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

// 集数 = 不同集号；链接数 = 线路 × 集数，两者不是一回事。
function episodeStats(item) {
  const eps = item?.episodes || [];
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

async function fetchViaProxy(target, referer = '') {
  const errors = [];
  let bridgeHost = false;
  try { bridgeHost = BRIDGE_HOSTS.some((re) => re.test(new URL(target).hostname)); } catch { /* 非白名单域名直接走代理模板 */ }
  if (bridgeVersion && bridgeHost) {
    try {
      return await bridgeFetch(target, referer);
    } catch (err) {
      errors.push(`用户脚本桥: ${err.message}`);
    }
  }
  for (const tpl of templates()) {
    try {
      const res = await fetch(proxyHref(target, tpl, referer), { signal: AbortSignal.timeout(20000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = decodeBody(await res.arrayBuffer(), res.headers.get('content-type'));
      if (text.length < 100) throw new Error('响应过短，可能被代理拦截');
      return text;
    } catch (err) {
      errors.push(`${new URL(tpl).hostname}: ${err.message}`);
    }
  }
  throw new Error(`抓取通道全部失败 → ${errors.join(' | ')}`);
}

function assetUrl(target, referer = '') {
  const q = new URLSearchParams({ url: target });
  if (settings.tpl !== DEFAULT_TPL) q.set('tpl', settings.tpl);
  if (referer) q.set('referer', referer);
  return new URL('__vtb__/asset', SCOPE).href + '?' + q;
}

async function ensureSW() {
  if (!('serviceWorker' in navigator)) return false;
  if (swReady) return swReady;
  swReady = navigator.serviceWorker.register(new URL('sw.js', import.meta.url))
    .then(() => navigator.serviceWorker.ready)
    .then(() => true)
    .catch((err) => { console.warn('SW 注册失败：', err); return false; });
  return swReady;
}

function coverSrc(item) {
  if (!item.cover) return '';
  return settings.playProxy ? assetUrl(item.cover, item.detailUrl || `${GQC_ORIGIN}/`) : item.cover;
}

function siteName(id) { return SITES[id]?.name || id || '未知'; }

function inLibrary(card) {
  return store.data.items.some((x) => x.site === card.site && x.siteId === card.siteId);
}

function setEmpty(title, hint) {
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

async function loadCatalog() {
  if (state.busy) return;
  state.busy = true;
  const url = buildListUrl(state.cat);
  $('#cat-meta').textContent = '正在取共青春影院列表…';
  try {
    const html = await fetchViaProxy(url, `${GQC_ORIGIN}/`);
    const out = parseCatalog(html, url);
    state.filters = out.filters;
    state.pager = out.pager;
    state.cards = out.cards;
    state.error = '';
    const fromUrl = parseListPath(url);
    state.cat.page = out.pager.current || fromUrl?.page || 1;
    populateFilters(out.filters);
    saveFilter();
    if (!out.cards.length) state.error = '页面取到了，但没认出影片卡片（网站模板可能改了或代理返回了验证页）';
  } catch (err) {
    state.cards = [];
    state.error = err.message;
  } finally {
    state.busy = false;
    render();
  }
}

function changeFilter(key, value) {
  if (key === 'page') state.cat.page = Math.max(1, parseInt(value, 10) || 1);
  else { state.cat[key] = value; state.cat.page = 1; }
  saveFilter();
  loadCatalog();
}

function renderCatalog() {
  const grid = $('#grid');
  grid.replaceChildren();
  const pager = state.pager;
  const hidden = store.hiddenIds();
  const cards = state.cards.filter((c) => !hidden.has(String(c.siteId)));
  $('#cat-meta').textContent = pager
    ? `第 ${pager.current} / ${pager.totalPages || '?'} 页 · 共 ${pager.totalItems || '?'} 个影片 · 本页 ${cards.length} 部`
    : '';
  $('#pager').classList.remove('hidden');
  $('#page-info').textContent = `第 ${pager?.current || state.cat.page} 页`;
  $('#page-jump').value = String(pager?.current || state.cat.page);
  $('#page-jump').max = String(pager?.totalPages || 99999);
  $('#page-prev').disabled = !(pager?.prev || (pager?.current || 1) > 1);
  $('#page-next').disabled = !pager?.next;
  if (state.error) {
    setEmpty('频道没加载出来', `${state.error}。检查「代理设置」里测通的模板，或点「刷新」重试。`);
    return;
  }
  if (!cards.length) { setEmpty('这一页没有卡片', '换个频道或筛选条件，或检查同步过来的屏蔽名单。'); return; }
  hideEmpty();
  for (const card of cards) {
    const el = document.createElement('div');
    el.className = 'card catalog-card';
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
      <button class="card-block" title="屏蔽这部片，并同步到共青春影院">屏蔽</button>`;
    el.append(cover, body);
    body.querySelector('.card-block').addEventListener('click', (e) => { e.stopPropagation(); blockCard(card); });
    el.addEventListener('click', () => openCatalogCard(card));
    grid.appendChild(el);
  }
}

// ── 我的片库 ────────────────────────────────────────────────────────────────

function filtered() {
  const q = $('#search').value.trim().toLowerCase();
  const site = $('#filter-site').value, status = $('#filter-status').value;
  const hay = (x) => `${x.title} ${x.description || ''} ${(x.tags || []).join(' ')}`.toLowerCase();
  const list = store.list().filter((x) =>
    (!q || hay(x).includes(q)) && (!site || x.site === site) && (!status || x.status === status));
  const sort = $('#sort').value;
  list.sort((a, b) => sort === 'title' ? a.title.localeCompare(b.title, 'zh')
    : sort === 'added' ? b.addedAt - a.addedAt : b.updatedAt - a.updatedAt);
  return list;
}

function renderLibrary() {
  const list = filtered();
  $('#count').textContent = `共 ${store.data.items.length} 部 · 显示 ${Math.min(list.length, state.limit)} 部`;
  const grid = $('#grid');
  grid.replaceChildren();
  $('#pager').classList.add('hidden');
  if (!store.data.items.length) {
    setEmpty('片库还是空的', '到「发现」里点开一部片，按「加入片库」；状态和标签会同步到 Drive。');
  } else hideEmpty();
  for (const item of list.slice(0, state.limit)) {
    const el = document.createElement('div');
    el.className = 'card';
    const pct = item.progress?.dur > 0 ? Math.min(100, item.progress.pos / item.progress.dur * 100) : 0;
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
      <span>${episodeStats(item).episodes} 集 · ${episodeStats(item).sources} 线路</span></div>`;
    el.append(cover, bar, body);
    el.addEventListener('click', () => openDetail(item.id));
    grid.appendChild(el);
  }
  if (list.length > state.limit) {
    const more = document.createElement('button');
    more.textContent = `显示更多（还有 ${list.length - state.limit} 部）`;
    more.style.gridColumn = '1/-1';
    more.addEventListener('click', () => { state.limit += 120; render(); });
    grid.appendChild(more);
  }
  renderContinue();
}

function renderContinue() {
  const list = store.continueEntries();
  $('#continue').classList.toggle('hidden', state.view !== 'library' || !list.length);
  const box = $('#continue-list');
  box.replaceChildren();
  for (const x of list) {
    const el = document.createElement('div');
    el.className = 'continue-item';
    el.innerHTML = `<b>${esc(x.title)}</b><span>第 ${x.ep} 集 · ${fmtTime(x.pos)} / ${fmtTime(x.dur)}</span>`;
    el.addEventListener('click', () => {
      if (x.item) {
        openDetail(x.item.id);
        const ep = x.item.episodes.find((e) => e.ep === x.ep) || x.item.episodes[0];
        if (ep) setTimeout(() => loadEpisode(ep.href), 60);
      } else if (/^\d{1,32}$/.test(String(x.siteId || ''))) {
        openContinue(x);
      }
    });
    box.appendChild(el);
  }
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
    await loadEpisode(href);
  } catch (err) {
    toast(`继续观看失败：${err.message}`);
  }
}

function render() {
  if (state.view === 'catalog') renderCatalog();
  else renderLibrary();
  if (state.view === 'catalog') $('#continue').classList.add('hidden');
}

function switchView(view) {
  state.view = view;
  $('#tab-catalog').classList.toggle('on', view === 'catalog');
  $('#tab-library').classList.toggle('on', view === 'library');
  $('#catalog-bar').classList.toggle('hidden', view !== 'catalog');
  $('#library-bar').classList.toggle('hidden', view !== 'library');
  render();
  if (view === 'catalog' && !state.cards.length && !state.busy) loadCatalog();
}

// ── 详情 / 选集 / 播放 ──────────────────────────────────────────────────────

function modal(id, show) { $(id).classList.toggle('hidden', !show); }

async function fetchDetail(metaUrl) {
  const parsed = parseSiteUrl(metaUrl);
  if (!parsed || parsed.kind !== 'detail') throw new Error('详情页地址不符合共青春影院规则');
  const html = await fetchViaProxy(parsed.canonical, `${parsed.origin}/`);
  const meta = extractMeta(html, parsed.canonical, parsed.site);
  if (!meta.title) throw new Error('详情页上没找到片名');
  return { meta, parsed };
}

function previewItem(card, meta, parsed) {
  const now = Date.now();
  return {
    id: `preview:gqc:${parsed.id}`, site: 'gqc', siteId: parsed.id,
    title: meta.title || card.title, cover: meta.cover || card.cover,
    description: meta.description || card.note, meta: meta.meta || {},
    origin: parsed.origin, detailUrl: parsed.canonical,
    hex: '', prefix: '', episodes: meta.episodes || [], streams: {},
    status: 'planned', tags: [],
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
  probeRun++;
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
  $('#detail-status').value = item.status;
  $('#detail-tags').value = (item.tags || []).join(', ');
  $('#stream-list').classList.add('hidden');
  state.source = '';
  renderEpisodes();
  modal('#modal-detail', true);
}

function renderEpisodes() {
  const item = state.detail;
  if (!item) return;
  const sources = [...new Set(item.episodes.map((e) => e.source || '默认'))];
  if (!sources.includes(state.source)) state.source = sources[0] || '';
  $('#ep-sources').innerHTML = sources.map((s) =>
    `<button class="${s === state.source ? 'on' : ''}" data-source="${esc(s)}">${esc(s)}</button>`).join('');
  $('#ep-sources').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => {
    state.source = b.dataset.source; renderEpisodes();
  }));
  const eps = item.episodes.filter((e) => (e.source || '默认') === state.source);
  $('#ep-count').textContent = `本线路 ${eps.length} 集 · 全片 ${episodeStats(item).episodes} 集 / ${item.episodes.length} 个链接`;
  const box = $('#ep-list');
  box.replaceChildren();
  for (const ep of eps) {
    const btn = document.createElement('button');
    btn.textContent = ep.label;
    btn.title = ep.href;
    if (ep.ep < (item.progress?.ep || 1)) btn.classList.add('watched');
    if (ep.ep === (item.progress?.ep || 1)) btn.classList.add('current');
    btn.addEventListener('click', () => loadEpisode(ep.href));
    box.appendChild(btn);
  }
  if (!eps.length) box.innerHTML = '<span class="dim">暂无选集链接，点「重新解析选集」从原站重抓。</span>';
}

// 逐条探活：先带 Range 取一小段（Worker 会透传 Range），m3u8 再探第一片分片。
// 清单能取、分片 403 是这类站「地址解析出来了却播不了」最常见的原因。
async function probeStream(stream, href) {
  if (!settings.playProxy) return { cls: 'untested', label: '直连（不探活）' };
  const tpl = settings.tpl;
  const target = settings.playProxy ? proxyHref(stream.url, tpl, stream.referer || href) : stream.url;
  const started = Date.now();
  const opts = { headers: { Range: 'bytes=0-8191' }, signal: AbortSignal.timeout(PROBE_TIMEOUT) };
  async function head(res) {
    let text = '';
    try {
      const reader = res.body && res.body.getReader ? res.body.getReader() : null;
      if (reader) {
        const chunk = await reader.read();
        text = new TextDecoder().decode(chunk.value || new Uint8Array()).slice(0, 2048);
        await reader.cancel().catch(() => {});
      } else text = await res.text();
    } catch (err) {
      if (!text) throw err;
    }
    return text;
  }
  let res, text;
  try {
    res = await fetch(target, opts);
    text = await head(res);
  } catch (err) {
    const timeout = /timeout|abort/i.test(`${err.name} ${err.message}`);
    return { cls: 'bad', label: timeout ? '超时' : '连接失败', detail: err.message };
  }
  const ms = Date.now() - started;
  const ctype = (res.headers.get('content-type') || '').toLowerCase();
  if (!res.ok) return { cls: 'bad', label: res.status === 403 ? '防盗链 403' : `HTTP ${res.status}` };
  if (/text\/html/i.test(ctype) || /^\s*(?:<!doctype|<html)/i.test(text)) {
    return { cls: 'bad', label: '返回网页（不是视频）' };
  }
  if (stream.type === 'm3u8') {
    if (!/#EXTM3U/i.test(text)) return { cls: 'bad', label: '不是 m3u8 清单' };
    const line = text.split(/\r?\n/).map((l) => l.trim()).find((l) => l && !l.startsWith('#'));
    if (!line) return { cls: 'warn', label: '清单无分片' };
    let seg;
    try { seg = new URL(line, stream.url).href; } catch { return { cls: 'bad', label: '分片地址无效' }; }
    const segTarget = settings.playProxy ? proxyHref(seg, tpl, stream.referer || href) : seg;
    try {
      const r2 = await fetch(segTarget, { headers: { Range: 'bytes=0-1023' }, signal: AbortSignal.timeout(PROBE_TIMEOUT) });
      if (r2.body && r2.body.cancel) await r2.body.cancel().catch(() => {});
      if (!r2.ok) return { cls: 'warn', label: `清单可用 · 分片 ${r2.status}`, detail: `${ms}ms` };
      return { cls: 'ok', label: '可用', detail: `${res.status} · ${Date.now() - started}ms` };
    } catch (err) {
      return { cls: 'warn', label: '清单可用 · 分片不可达', detail: err.message };
    }
  }
  return { cls: 'ok', label: '可用', detail: `${res.status} · ${ms}ms` };
}

async function resolvePlayPage(url, depth = 0) {
  if (depth > 2) return { streams: [] };
  let html;
  try {
    html = await fetchViaProxy(url, new URL(url).origin + '/');
  } catch (err) {
    if (depth > 0) return { streams: [] };
    throw err;
  }
  const out = extractStreams(html, url);
  const streams = out.streams.slice(0, 8).map((s) => ({ ...s, referer: url }));
  for (const frame of out.iframes.slice(0, 3)) {
    const sub = await resolvePlayPage(frame.url, depth + 1);
    streams.push(...sub.streams.map((s) => ({ ...s, referer: frame.url })));
    if (streams.length >= 8) break;
  }
  return { streams: streams.slice(0, 8) };
}

async function resolveEpisode(item, href) {
  const out = await resolvePlayPage(href);
  item.streams = item.streams || {};
  item.streams[href] = { streams: out.streams, resolvedAt: Date.now() };
  if (store.get(item.id)) persist();
  return out.streams;
}

async function loadEpisode(href) {
  const item = state.detail;
  if (!item) return;
  const box = $('#stream-list'), run = ++probeRun;
  box.classList.remove('hidden');
  box.innerHTML = '<span class="dim">正在解析播放地址…</span>';
  try {
    const streams = await resolveEpisode(item, href);
    if (run !== probeRun) return;
    box.replaceChildren();
    const info = document.createElement('div');
    info.className = 'dim';
    info.textContent = streams.length ? `找到 ${streams.length} 条播放地址，正在逐条测试…` : '没解析出播放地址。这类站的播放器可能由 JS 动态生成，点「重新解析选集」后重试。';
    box.appendChild(info);
    const rows = streams.map((s) => {
      const b = document.createElement('button');
      b.className = 'stream-row';
      b.append(`[${s.type.toUpperCase()}] ${s.source} · ${s.url}`,
        Object.assign(document.createElement('span'), { className: 'probe testing', textContent: '测试中…' }));
      b.addEventListener('click', () => play(item, href, s));
      box.appendChild(b);
      return { s, b };
    });
    if (!rows.length) return;
    const results = await mapLimit(rows, PROBE_CONCURRENCY, async ({ s, b }) => {
      const r = await probeStream(s, href);
      if (run !== probeRun) return r;
      const tag = b.querySelector('.probe');
      tag.className = `probe ${r.cls}`;
      tag.textContent = `${r.cls === 'ok' ? '✓' : '✗'} ${r.label}${r.detail ? ` · ${r.detail}` : ''}`;
      if (r.cls !== 'ok' && r.cls !== 'untested') b.classList.add('probe-bad');
      return r;
    });
    if (run !== probeRun) return;
    info.textContent = `找到 ${streams.length} 条播放地址，可用 ${results.filter((r) => r.cls === 'ok').length} 条`;
    const first = results.findIndex((r) => r.cls === 'ok' || r.cls === 'untested');
    if (first >= 0) play(item, href, rows[first].s);
  } catch (err) {
    box.innerHTML = `<span class="dim">解析失败：${esc(err.message)}</span>`;
  }
}

async function play(item, href, stream) {
  closePlayer();
  const ep = item.episodes.find((e) => e.href === href);
  playCtx = { item, href, ep: ep?.ep || 1, stream };
  $('#player-title').textContent = `${item.title} · ${ep?.label || ''}`;
  $('#player-status').textContent = `线路：${ep?.source || '默认'} · ${stream.type.toUpperCase()} · ${settings.playProxy ? '经 Pages 代理' : '直连'}`;
  modal('#modal-player', true);
  const video = $('#video');
  const src = settings.playProxy ? assetUrl(stream.url, stream.referer || href) : stream.url;
  const saved = item.progress?.ep === playCtx.ep && item.progress?.dur > 0 ? item.progress.pos : 0;
  video.addEventListener('loadedmetadata', () => {
    if (saved > 5 && Number.isFinite(video.duration)) video.currentTime = Math.min(saved, video.duration - 2);
    video.play().catch(() => { $('#player-status').textContent += ' · 点播放键开始'; });
  }, { once: true });
  if (stream.type === 'm3u8' && window.Hls?.isSupported()) {
    await ensureSW();
    hls = new window.Hls({ enableWorker: true, maxBufferLength: 30 });
    hls.on(window.Hls.Events.ERROR, (_e, data) => {
      if (data.fatal) $('#player-status').textContent = `播放出错：${data.type} / ${data.details}`;
    });
    hls.loadSource(src);
    hls.attachMedia(video);
  } else if (stream.type === 'm3u8' && video.canPlayType('application/vnd.apple.mpegurl')) {
    video.src = src;
  } else if (stream.type === 'm3u8') {
    $('#player-status').textContent = '当前浏览器不支持 HLS 播放，换 Chrome / Edge 试试';
  } else {
    video.src = src;
  }
  clearInterval(progressTimer);
  progressTimer = setInterval(saveProgress, 10000);
  video.addEventListener('pause', saveProgress);
}

function saveProgress() {
  if (!playCtx) return;
  const video = $('#video');
  if (!Number.isFinite(video.currentTime) || video.currentTime < 1) return;
  const item = playCtx.item;
  const input = { ep: playCtx.ep, pos: video.currentTime, dur: video.duration || 0 };
  if (store.get(item.id)) {
    if (store.progress(item.id, input)) persist();
  } else {
    const key = makeKey(item.title);
    if (!key || !/^\d{1,32}$/.test(String(item.siteId || ''))) return;
    const entry = {
      key, title: item.title.slice(0, 200), ep: playCtx.ep,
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

function closePlayer() {
  exitCinema();
  clearInterval(progressTimer);
  progressTimer = null;
  saveProgress();
  playCtx = null;
  const video = $('#video');
  video.pause();
  video.removeAttribute('src');
  video.load();
  if (hls) { hls.destroy(); hls = null; }
  modal('#modal-player', false);
}

// ── 事件绑定 ────────────────────────────────────────────────────────────────

$('#tab-catalog').addEventListener('click', () => switchView('catalog'));
$('#tab-library').addEventListener('click', () => switchView('library'));
for (const key of ['channel', 'sort', 'type', 'region', 'year']) {
  $(`#cat-${key}`).addEventListener('change', (e) => changeFilter(key, e.target.value));
}
$('#cat-reload').addEventListener('click', () => loadCatalog());
$('#page-prev').addEventListener('click', () => {
  if (state.pager?.prev || (state.pager?.current || 1) > 1) changeFilter('page', Math.max(1, (state.pager.current || 1) - 1));
});
$('#page-next').addEventListener('click', () => {
  if (state.pager?.next) changeFilter('page', (state.pager.current || 1) + 1);
});
$('#page-go').addEventListener('click', () => changeFilter('page', $('#page-jump').value));
$('#page-jump').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#page-go').click(); });

$('#search').addEventListener('input', () => { state.limit = 120; render(); });
for (const id of ['#filter-site', '#filter-status', '#sort']) $(id).addEventListener('change', () => { state.limit = 120; render(); });

$('#btn-settings').addEventListener('click', () => {
  $('#set-tpl').value = settings.tpl;
  $('#set-tpls').value = settings.fallbacks.join('\n');
  $('#set-playproxy').checked = settings.playProxy;
  $('#set-result').classList.add('hidden');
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
    lines.push('✗ 用户脚本桥：未检测到（安装/更新视频工具箱到 v3.35.44+ 后刷新本页）');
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
});
$('#set-save').addEventListener('click', () => {
  const tpl = $('#set-tpl').value.trim();
  if (!/^https:\/\/[^/]+\//i.test(tpl) || !tpl.includes('{url}')) return toast('模板必须是含 {url} 的 https 地址');
  settings = {
    tpl,
    fallbacks: $('#set-tpls').value.split('\n').map((s) => s.trim()).filter((s) => /^https:\/\/[^/]+\//i.test(s) && s.includes('{url}')).slice(0, 4),
    playProxy: $('#set-playproxy').checked,
  };
  saveSettings();
  render();
  modal('#modal-settings', false);
  toast('设置已保存');
});

$('#btn-sync').addEventListener('click', async () => {
  if (syncNeedsConnect) {
    try {
      await syncMessage('connect');
      toast('已打开 Google 授权标签页，完成后再点一次「云端同步」');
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
$('#btn-save-detail').addEventListener('click', () => {
  if (!state.detail) return;
  const item = store.patch(state.detail.id, {
    status: $('#detail-status').value,
    tags: $('#detail-tags').value.split(/[,，]/).map((s) => s.trim()).filter(Boolean),
  });
  if (!item) return;
  persist(); render(); toast('已保存');
});
$('#btn-fetch-ep').addEventListener('click', async () => {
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
    renderEpisodes(); render();
    const st = episodeStats(state.detail);
    toast(`重抓完成：${st.episodes} 集 / ${st.links} 个链接`);
  } catch (err) { toast(err.message); }
});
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
$('#btn-blacklist').addEventListener('click', () => {
  const item = state.detail;
  if (!item || item.preview || !/^\d{1,32}$/.test(String(item.siteId || ''))) return;
  store.remove(item.id);
  modal('#modal-detail', false);
  commitBlock(item.siteId, item.title);
});
$('#btn-delete').addEventListener('click', () => {
  if (!state.detail || state.detail.preview) return;
  store.remove(state.detail.id);
  persist(); render();
  modal('#modal-detail', false);
  toast('已删除');
});

// 网页全屏：页面内铺满 + 真全屏；Esc 先交给浏览器退出全屏，别把播放器一起关掉。
function leaveFullscreen() {
  try {
    if (!document.fullscreenElement) return;
    const p = document.exitFullscreen?.();
    if (p && typeof p.catch === 'function') p.catch(() => {});
  } catch (_) {}
}
function exitCinema() {
  $('#modal-player').classList.remove('cinema');
  $('#btn-fullscreen').textContent = '网页全屏';
  leaveFullscreen();
}
function toggleCinema() {
  const m = $('#modal-player');
  const on = m.classList.toggle('cinema');
  $('#btn-fullscreen').textContent = on ? '退出全屏' : '网页全屏';
  if (!on) return leaveFullscreen();
  try {
    const p = m.requestFullscreen?.();
    if (p && typeof p.catch === 'function') p.catch(() => {});
  } catch (_) {}
}
$('#btn-fullscreen').addEventListener('click', toggleCinema);
document.addEventListener('fullscreenchange', () => {
  if (!document.fullscreenElement) exitCinema();
});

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
  if (!$('#modal-player').classList.contains('hidden')) closePlayer();
  document.querySelectorAll('.modal').forEach((m) => m.classList.add('hidden'));
});

// ── 启动 ────────────────────────────────────────────────────────────────────

const sel = $('#filter-site');
sel.innerHTML = '<option value="">全部站点</option>' + Object.entries(SITES)
  .map(([id, s]) => `<option value="${esc(id)}">${esc(s.name)}</option>`).join('');
$('#site-hints').innerHTML = `<div><b>内置频道</b> · <code>${GQC_ORIGIN}/vodshow/</code> · 共青春影院</div>`;

ensureSW();
window.postMessage({ [BRIDGE_TAG]: 1, kind: 'ping' }, '*');
setTimeout(() => bridgeReadyResolve(), 1200);
await bridgeReady;
switchView('catalog');
cloudSync();
setInterval(() => cloudSync(), SYNC_INTERVAL);
