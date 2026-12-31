'use strict';
import { Store } from './store.js';
import { SITES, parseSiteUrl, buildDetailUrl } from './lib/sites.js';
import { extractMeta, extractStreams, extractDetailLinks, extractNextPage } from './lib/extract.js';

const $ = (s) => document.querySelector(s);
const SCOPE = new URL('./', import.meta.url).href;
const SETTINGS_KEY = 'vtb_settings_v1';
const DEFAULT_TPL = 'https://api.allorigins.win/raw?url={url}';
const DEFAULT_FALLBACKS = ['https://corsproxy.io/?url={url}', 'https://api.codetabs.com/v1/proxy?quest={url}'];
const MAX_PAGES = 20, MAX_DETAILS = 200, CONCURRENCY = 3;

const store = new Store();
store.load();
let settings = loadSettings();
const state = { detail: null, source: '', limit: 120 };
let hls = null, playCtx = null, progressTimer = null, toastTimer = null, swReady = null;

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

function templates() {
  return [settings.tpl, ...settings.fallbacks];
}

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
  throw new Error(`抓取代理全部失败 → ${errors.join(' | ')}`);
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
  if (!('serviceWorker' in navigator)) {
    el.innerHTML = '<span class="bad">当前浏览器不支持 Service Worker，播放只能走直连</span>';
  } else if (ok || swReady) {
    el.innerHTML = '<span class="ok">Service Worker 就绪 · m3u8 本地改写</span>';
  } else {
    el.innerHTML = '<span class="bad">Service Worker 未就绪</span>';
  }
  $('#proxy-status').textContent = `抓取代理 ${templates().map((t) => new URL(t).hostname).join(' → ')}`;
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const i = cursor++;
      out[i] = await fn(items[i], i);
    }
  }));
  return out;
}

async function importDetail(url) {
  const parsed = parseSiteUrl(url);
  if (!parsed || parsed.kind !== 'detail') throw new Error('链接不是四站之一的影片详情页');
  const html = await fetchViaProxy(parsed.canonical, `${parsed.origin}/`);
  const meta = extractMeta(html, parsed.canonical, parsed.site);
  if (!meta.title) throw new Error('页面上没找到片名');
  const detailUrl = buildDetailUrl(parsed.site, parsed.origin, parsed.id, { hex: parsed.hex, prefix: parsed.prefix }) || parsed.canonical;
  const out = store.upsert({
    site: parsed.site, siteId: parsed.id, title: meta.title, cover: meta.cover,
    description: meta.description, meta: meta.meta, origin: parsed.origin, detailUrl,
    hex: parsed.hex, prefix: parsed.prefix, episodes: meta.episodes,
  });
  store.write();
  return { ...out, siteName: SITES[parsed.site].name, episodes: meta.episodes.length };
}

async function importList(url, maxPages, onProgress = () => {}) {
  const parsed = parseSiteUrl(url);
  if (!parsed || parsed.kind !== 'list') throw new Error('链接不是四站之一的影片列表页');
  const pages = Math.max(1, Math.min(MAX_PAGES, Number(maxPages) || 1));
  const links = new Map();
  let current = parsed.canonical, scanned = 0;
  for (let page = 0; page < pages; page++) {
    scanned++;
    const html = await fetchViaProxy(current, `${parsed.origin}/`);
    for (const l of extractDetailLinks(html, current, parsed.site)) {
      if (!links.has(l.url)) links.set(l.url, l.title);
    }
    onProgress(`第 ${page + 1} 页，找到 ${links.size} 部…`);
    const next = extractNextPage(html, current, parsed.site);
    if (!next || next === current) break;
    current = next;
  }
  const tasks = [...links.keys()].slice(0, MAX_DETAILS);
  onProgress(`开始抓取 ${tasks.length} 部详情…`);
  const results = await mapLimit(tasks, CONCURRENCY, async (href, i) => {
    try {
      const out = await importDetail(href);
      onProgress(`详情 ${i + 1}/${tasks.length}`);
      return out;
    } catch (err) {
      return { reason: 'failed', message: err.message, href };
    }
  });
  return {
    siteName: SITES[parsed.site].name,
    pagesScanned: scanned,
    found: links.size,
    created: results.filter((x) => x.reason === 'created').length,
    merged: results.filter((x) => x.reason === 'merged').length,
    blacklisted: results.filter((x) => x.reason === 'blacklisted').length,
    failed: results.filter((x) => x.reason === 'failed'),
  };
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
  store.write();
  return out.streams;
}

function coverSrc(item) {
  if (!item.cover) return '';
  return settings.playProxy ? assetUrl(item.cover, item.detailUrl || '') : item.cover;
}

function siteName(id) { return SITES[id]?.name || id || '未知'; }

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

function render() {
  const list = filtered();
  $('#count').textContent = `共 ${store.data.items.length} 部 · 显示 ${Math.min(list.length, state.limit)} 部`;
  const grid = $('#grid');
  grid.replaceChildren();
  $('#empty').classList.toggle('hidden', store.data.items.length > 0);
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
  $('#continue').classList.toggle('hidden', !list.length);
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

function refresh() {
  const sel = $('#filter-site'), prev = sel.value;
  sel.innerHTML = '<option value="">全部站点</option>' + Object.entries(SITES)
    .map(([id, s]) => `<option value="${esc(id)}">${esc(s.name)}</option>`).join('');
  sel.value = prev;
  $('#site-hints').innerHTML = Object.values(SITES).map((s) =>
    `<div><b>${esc(s.name)}</b> · <code>${esc(s.defaultOrigin)}</code></div>`).join('');
  render();
}

function modal(id, show) { $(id).classList.toggle('hidden', !show); }

function openDetail(id) {
  const item = store.get(id);
  if (!item) return;
  state.detail = item;
  $('#detail-title').textContent = item.title;
  const img = $('#detail-cover');
  if (item.cover) {
    img.style.display = '';
    img.onerror = () => { if (settings.playProxy && img.src !== item.cover) img.src = item.cover; };
    img.src = coverSrc(item);
  } else { img.removeAttribute('src'); img.style.display = 'none'; }
  $('#detail-info').innerHTML = `
    <div class="kv">${esc(siteName(item.site))} · ${esc(item.meta?.year || '')} ${esc(item.meta?.category || '')} ${esc(item.meta?.region || '')} · ${item.episodes.length} 集</div>
    <div class="kv"><a href="${esc(item.detailUrl)}" target="_blank" rel="noopener noreferrer">原站详情页 ↗</a> · 加入 ${new Date(item.addedAt).toLocaleString('zh-CN')}</div>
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
  if (!eps.length) box.innerHTML = '<span class="dim">暂无选集链接，可点「重新解析选集」从原站重抓。</span>';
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
    info.textContent = streams.length ? `找到 ${streams.length} 条播放地址` : '没解析出播放地址。这类站的播放器可能由 JS 动态生成，可在原站详情页点「重新解析选集」后重试。';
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
  if (!playCtx) return;
  const video = $('#video');
  if (!Number.isFinite(video.currentTime) || video.currentTime < 1) return;
  const { item, ep } = playCtx;
  const out = store.progress(item.id, { ep, pos: video.currentTime, dur: video.duration || 0 });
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

$('#btn-import').addEventListener('click', () => { $('#import-result').classList.add('hidden'); modal('#modal-import', true); $('#import-url').focus(); });
$('#import-run').addEventListener('click', async () => {
  const btn = $('#import-run'), url = $('#import-url').value.trim();
  if (!url) return toast('先粘贴一个链接');
  btn.disabled = true; btn.textContent = '导入中…';
  const box = $('#import-result');
  box.classList.remove('hidden');
  try {
    const parsed = parseSiteUrl(url.includes('://') ? url : `https://${url}`);
    if (!parsed || !['detail', 'list'].includes(parsed.kind)) throw new Error('链接不属于已适配的四个站点，或不是列表/详情页');
    const out = parsed.kind === 'list'
      ? await importList(parsed.canonical, Number($('#import-pages').value) || 1, (msg) => { box.textContent = msg; })
      : await importDetail(parsed.canonical);
    box.textContent = out.found !== undefined
      ? `完成：翻 ${out.pagesScanned} 页找到 ${out.found} 部，新增 ${out.created}，合并 ${out.merged}，黑名单跳过 ${out.blacklisted}，失败 ${out.failed.length}。`
      : `完成：${out.reason === 'created' ? '新增' : out.reason === 'merged' ? '合并' : '跳过'}「${out.siteName}」${out.episodes} 集`;
    if (out.failed?.length) box.textContent += `\n失败样例：${out.failed.slice(0, 3).map((x) => x.href + ' → ' + x.message).join('\n')}`;
    refresh();
  } catch (err) {
    box.textContent = `失败：${err.message}`;
  } finally {
    btn.disabled = false; btn.textContent = '开始导入';
  }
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
      store.write(); refresh();
      toast(`恢复完成，共 ${store.data.items.length} 部`);
    } catch (err) { toast(`恢复失败：${err.message}`); }
  });
  input.click();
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
    const out = await importDetail(state.detail.detailUrl);
    state.detail = store.get(state.detail.id);
    state.source = '';
    renderEpisodes(); render();
    toast(`重抓完成，${out.episodes} 集`);
  } catch (err) { toast(err.message); }
});
$('#btn-blacklist').addEventListener('click', () => {
  if (!state.detail) return;
  store.blacklistAdd(state.detail.title);
  store.remove(state.detail.id);
  store.write(); refresh();
  modal('#modal-detail', false);
  toast('已加入黑名单并移出片库');
});
$('#btn-delete').addEventListener('click', () => {
  if (!state.detail) return;
  store.remove(state.detail.id);
  store.write(); refresh();
  modal('#modal-detail', false);
  toast('已删除');
});

ensureSW().then(() => renderStatus());
refresh();
