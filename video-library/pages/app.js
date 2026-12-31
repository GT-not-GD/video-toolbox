'use strict';
import { Store } from './store.js';
import { SITES, parseSiteUrl } from './lib/sites.js';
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
let bridgeVersion = 0;
const bridgePending = new Map();
let bridgeReadyResolve;
const bridgeReady = new Promise((r) => { bridgeReadyResolve = r; });

// 用户脚本桥：工具箱 v3.35.42+ 在本页注入的 GM_xmlhttpRequest / 同站标签页接力。
window.addEventListener('message', (ev) => {
  const d = ev && ev.data;
  if (!d || d[BRIDGE_TAG] !== 1 || ev.source !== window) return;
  if (d.kind === 'pong') {
    const wasOff = !bridgeVersion;
    bridgeVersion = Number(d.version) || 1;
    bridgeReadyResolve();
    renderStatus();
    // 桥比页面脚本晚挂载时，补一次目录加载，别让第一轮失败结果留在屏幕上。
    if (wasOff && state.view === 'catalog' && !state.cards.length && !state.busy) loadCatalog();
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
  renderStatus();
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

function renderStatus() {
  const el = $('#sw-status');
  const ok = navigator.controller || (navigator.serviceWorker && navigator.serviceWorker.controller);
  if (!('serviceWorker' in navigator)) el.innerHTML = '<span class="bad">当前浏览器不支持 Service Worker，播放只能走直连</span>';
  else if (ok || swReady) el.innerHTML = '<span class="ok">Service Worker 就绪 · m3u8 本地改写</span>';
  else el.innerHTML = '<span class="bad">Service Worker 未就绪</span>';
  const chain = [bridgeVersion ? '用户脚本桥' : '', ...templates().map((t) => new URL(t).hostname)].filter(Boolean);
  $('#proxy-status').textContent = `抓取通道 ${chain.join(' → ')}`;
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
  $('#cat-meta').textContent = pager
    ? `第 ${pager.current} / ${pager.totalPages || '?'} 页 · 共 ${pager.totalItems || '?'} 个影片 · 本页 ${state.cards.length} 部`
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
  if (!state.cards.length) { setEmpty('这一页没有卡片', '换个频道或筛选条件试试。'); return; }
  hideEmpty();
  for (const card of state.cards) {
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
      ${inLibrary(card) ? '<span class="in-lib">✓ 已在片库</span>' : ''}`;
    el.append(cover, body);
    el.addEventListener('click', () => openCatalogCard(card));
    grid.appendChild(el);
  }
}

// ── 我的片库 ────────────────────────────────────────────────────────────────

function filtered() {
  const q = $('#search').value.trim().toLowerCase();
  const site = $('#filter-site').value, status = $('#filter-status').value, fav = $('#only-fav').checked;
  const hay = (x) => `${x.title} ${x.description || ''} ${(x.tags || []).join(' ')}`.toLowerCase();
  const list = store.list().filter((x) =>
    (!q || hay(x).includes(q)) && (!site || x.site === site) && (!status || x.status === status) && (!fav || x.favorite));
  const sort = $('#sort').value;
  list.sort((a, b) => sort === 'title' ? a.title.localeCompare(b.title, 'zh')
    : sort === 'rating' ? (b.rating - a.rating) || (b.updatedAt - a.updatedAt)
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
    setEmpty('片库还是空的', '到「发现」里点开一部片，按「加入片库」；进度、评分、标签都只存这个浏览器。');
  } else hideEmpty();
  for (const item of list.slice(0, state.limit)) {
    const el = document.createElement('div');
    el.className = 'card';
    const pct = item.progress?.dur > 0 ? Math.min(100, item.progress.pos / item.progress.dur * 100) : 0;
    const flags = `${item.favorite ? '★ ' : ''}${item.rating ? `${item.rating}分` : ''}`;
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
      <span>${item.episodes.length} 集 <span class="card-flags">${esc(flags)}</span></span></div>`;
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
  const list = store.list().filter((x) => x.progress?.dur > 0 && x.progress.pos > 5
    && x.progress.pos < x.progress.dur * 0.95 && x.status !== 'done').slice(0, 12);
  $('#continue').classList.toggle('hidden', state.view !== 'library' || !list.length);
  const box = $('#continue-list');
  box.replaceChildren();
  for (const x of list) {
    const el = document.createElement('div');
    el.className = 'continue-item';
    el.innerHTML = `<b>${esc(x.title)}</b><span>第 ${x.progress.ep} 集 · ${fmtTime(x.progress.pos)} / ${fmtTime(x.progress.dur)}</span>`;
    el.addEventListener('click', () => {
      openDetail(x.id);
      const ep = x.episodes.find((e) => e.ep === x.progress.ep) || x.episodes[0];
      if (ep) setTimeout(() => loadEpisode(ep.href), 60);
    });
    box.appendChild(el);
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
    status: 'planned', favorite: false, tags: [], notes: '', rating: 0,
    progress: { ep: 1, pos: 0, dur: 0, updatedAt: 0 },
    addedAt: now, updatedAt: now, preview: true,
  };
}

async function openCatalogCard(card) {
  toast(`正在取「${card.title}」的详情…`);
  try {
    const { meta, parsed } = await fetchDetail(card.href);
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
    <div class="kv">${esc(siteName(item.site))} · ${esc(item.meta?.year || '')} ${esc(item.meta?.category || '')} ${esc(item.meta?.region || '')} · ${item.episodes.length} 集</div>
    <div class="kv"><a href="${esc(item.detailUrl)}" target="_blank" rel="noopener noreferrer">原站详情页 ↗</a> · ${isLib ? `加入 ${new Date(item.addedAt).toLocaleString('zh-CN')}` : '尚未加入片库'}</div>
    <div class="desc">${esc(item.description || '暂无简介')}</div>`;
  $('#detail-status').value = item.status;
  $('#detail-rating').value = String(item.rating || 0);
  $('#detail-fav').checked = !!item.favorite;
  $('#detail-tags').value = (item.tags || []).join(', ');
  $('#detail-notes').value = item.notes || '';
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
  $('#ep-count').textContent = `${eps.length} 集 · 共 ${item.episodes.length} 个链接`;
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
  if (store.get(item.id)) store.write();
  return out.streams;
}

async function loadEpisode(href) {
  const item = state.detail;
  if (!item) return;
  const box = $('#stream-list');
  box.classList.remove('hidden');
  box.innerHTML = '<span class="dim">正在解析播放地址…</span>';
  try {
    const streams = await resolveEpisode(item, href);
    box.replaceChildren();
    const info = document.createElement('div');
    info.className = 'dim';
    info.textContent = streams.length ? `找到 ${streams.length} 条播放地址` : '没解析出播放地址。这类站的播放器可能由 JS 动态生成，点「重新解析选集」后重试。';
    box.appendChild(info);
    for (const s of streams) {
      const b = document.createElement('button');
      b.textContent = `[${s.type.toUpperCase()}] ${s.source} · ${s.url}`;
      b.addEventListener('click', () => play(item, href, s));
      box.appendChild(b);
    }
    if (streams.length === 1) play(item, href, streams[0]);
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
  if (!playCtx || !store.get(playCtx.item.id)) return;
  const video = $('#video');
  if (!Number.isFinite(video.currentTime) || video.currentTime < 1) return;
  const out = store.progress(playCtx.item.id, { ep: playCtx.ep, pos: video.currentTime, dur: video.duration || 0 });
  if (out) store.write();
}

function closePlayer() {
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
$('#only-fav').addEventListener('change', render);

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
    lines.push('✗ 用户脚本桥：未检测到（安装/更新视频工具箱到 v3.35.42+ 后刷新本页）');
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

$('#btn-export').addEventListener('click', () => {
  const url = URL.createObjectURL(new Blob([JSON.stringify(store.data, null, 2)], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `video-library-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});
$('#btn-restore').addEventListener('click', () => {
  const input = document.createElement('input');
  input.type = 'file'; input.accept = '.json,application/json';
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    if (!file) return;
    try {
      store.restore(JSON.parse(await file.text()));
      store.write(); render();
      toast(`恢复完成，共 ${store.data.items.length} 部`);
    } catch (err) { toast(`恢复失败：${err.message}`); }
  });
  input.click();
});

$('#btn-add-library').addEventListener('click', () => {
  const item = state.detail;
  if (!item || item.preview !== true) return;
  const out = store.upsert({
    site: item.site, siteId: item.siteId, title: item.title, cover: item.cover,
    description: item.description, meta: item.meta, origin: item.origin,
    detailUrl: item.detailUrl, hex: item.hex, prefix: item.prefix, episodes: item.episodes,
  });
  store.write();
  modal('#modal-detail', false);
  render();
  toast(out.reason === 'blacklisted' ? '这部片在黑名单里' : '已加入片库，去「我的片库」管理');
});
$('#btn-save-detail').addEventListener('click', () => {
  if (!state.detail) return;
  const item = store.patch(state.detail.id, {
    status: $('#detail-status').value,
    rating: Number($('#detail-rating').value),
    favorite: $('#detail-fav').checked,
    tags: $('#detail-tags').value.split(/[,，]/).map((s) => s.trim()).filter(Boolean),
    notes: $('#detail-notes').value,
  });
  if (!item) return;
  store.write(); render(); toast('已保存');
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
    if (store.get(state.detail.id)) store.write();
    state.source = '';
    renderEpisodes(); render();
    toast(`重抓完成，共 ${state.detail.episodes.length} 个选集链接`);
  } catch (err) { toast(err.message); }
});
$('#btn-blacklist').addEventListener('click', () => {
  if (!state.detail || state.detail.preview) return;
  store.blacklistAdd(state.detail.title);
  store.remove(state.detail.id);
  store.write(); render();
  modal('#modal-detail', false);
  toast('已加入黑名单并移出片库');
});
$('#btn-delete').addEventListener('click', () => {
  if (!state.detail || state.detail.preview) return;
  store.remove(state.detail.id);
  store.write(); render();
  modal('#modal-detail', false);
  toast('已删除');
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
  if (!$('#modal-player').classList.contains('hidden')) closePlayer();
  document.querySelectorAll('.modal').forEach((m) => m.classList.add('hidden'));
});

// ── 启动 ────────────────────────────────────────────────────────────────────

const sel = $('#filter-site');
sel.innerHTML = '<option value="">全部站点</option>' + Object.entries(SITES)
  .map(([id, s]) => `<option value="${esc(id)}">${esc(s.name)}</option>`).join('');
$('#site-hints').innerHTML = `<div><b>内置频道</b> · <code>${GQC_ORIGIN}/vodshow/</code> · 共青春影院</div>`;

ensureSW().then(() => renderStatus());
window.postMessage({ [BRIDGE_TAG]: 1, kind: 'ping' }, '*');
setTimeout(() => bridgeReadyResolve(), 1200);
await bridgeReady;
switchView('catalog');
