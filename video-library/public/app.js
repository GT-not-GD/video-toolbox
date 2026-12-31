'use strict';

const $ = (s) => document.querySelector(s);
const state = { items: [], sites: {}, blacklist: [], limit: 120, detail: null, source: '', page: 1 };
let hls = null, playCtx = null, progressTimer = null, toastTimer = null;

async function api(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: options.body ? { 'Content-Type': 'application/json' } : {},
  });
  let body;
  try { body = await res.json(); } catch { body = {}; }
  if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
  return body;
}

function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 3000);
}

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

function coverUrl(u) {
  return u ? `/api/cover?url=${encodeURIComponent(u)}` : '';
}

function fmtTime(sec) {
  const n = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(n / 3600), m = Math.floor(n % 3600 / 60), s = n % 60;
  const pad = (x) => String(x).padStart(2, '0');
  return (h ? `${h}:` : '') + `${pad(m)}:${pad(s)}`;
}

function siteName(id) {
  return state.sites[id]?.name || id || '未知';
}

function filtered() {
  const q = $('#search').value.trim().toLowerCase();
  const site = $('#filter-site').value;
  const status = $('#filter-status').value;
  const fav = $('#only-fav').checked;
  const hay = (x) => `${x.title} ${x.description || ''} ${(x.tags || []).join(' ')}`.toLowerCase();
  const list = state.items.filter((x) =>
    (!q || hay(x).includes(q)) && (!site || x.site === site) && (!status || x.status === status) && (!fav || x.favorite));
  const sort = $('#sort').value;
  list.sort((a, b) => sort === 'title' ? a.title.localeCompare(b.title, 'zh')
    : sort === 'rating' ? (b.rating - a.rating) || (b.updatedAt - a.updatedAt)
    : sort === 'added' ? b.addedAt - a.addedAt : b.updatedAt - a.updatedAt);
  return list;
}

function render() {
  const list = filtered();
  $('#count').textContent = `共 ${state.items.length} 部 · 显示 ${Math.min(list.length, state.limit)} 部`;
  const grid = $('#grid');
  grid.innerHTML = '';
  $('#empty').classList.toggle('hidden', state.items.length > 0);
  for (const item of list.slice(0, state.limit)) {
    const el = document.createElement('div');
    el.className = 'card';
    const pct = item.progress?.dur > 0 ? Math.min(100, item.progress.pos / item.progress.dur * 100) : 0;
    const flags = `${item.favorite ? '★ ' : ''}${item.rating ? `${item.rating}分` : ''}`;
    const cover = item.cover
      ? `<img class="cover" src="${esc(coverUrl(item.cover))}" loading="lazy" alt="" onerror="this.replaceWith(Object.assign(document.createElement('div'),{className:'cover cover-fallback',textContent:'无封面'}))">`
      : `<div class="cover cover-fallback">无封面</div>`;
    el.innerHTML = `${cover}
      <div class="progress-bar"><i style="width:${pct}%"></i></div>
      <div class="card-body">
        <div class="card-title" title="${esc(item.title)}">${esc(item.title)}</div>
        <div class="card-meta"><span class="badge">${esc(siteName(item.site))}</span>
          <span>${item.episodes.length} 集 <span class="card-flags">${esc(flags)}</span></span></div>
      </div>`;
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
  const list = state.items.filter((x) => x.progress?.dur > 0 && x.progress.pos > 5
    && x.progress.pos < x.progress.dur * 0.95 && x.status !== 'done')
    .sort((a, b) => b.progress.updatedAt - a.progress.updatedAt).slice(0, 12);
  $('#continue').classList.toggle('hidden', !list.length);
  const box = $('#continue-list');
  box.innerHTML = '';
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

async function refresh() {
  const data = await api('/api/items');
  state.items = data.items;
  state.sites = data.sites;
  state.blacklist = data.blacklist;
  const sel = $('#filter-site');
  const prev = sel.value;
  sel.innerHTML = '<option value="">全部站点</option>' + Object.entries(state.sites)
    .map(([id, s]) => `<option value="${esc(id)}">${esc(s.name)}</option>`).join('');
  sel.value = prev;
  $('#site-hints').innerHTML = Object.entries(state.sites).map(([, s]) =>
    `<div><b>${esc(s.name)}</b> · <code>${esc(s.defaultOrigin)}</code> · 详情/列表/播放页</div>`).join('');
  render();
}

function modal(id, show) {
  $(id).classList.toggle('hidden', !show);
}

async function openDetail(id) {
  const item = state.items.find((x) => x.id === id);
  if (!item) return;
  state.detail = item;
  $('#detail-title').textContent = item.title;
  const img = $('#detail-cover');
  if (item.cover) { img.src = coverUrl(item.cover); img.style.display = ''; } else { img.removeAttribute('src'); img.style.display = 'none'; }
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
  box.innerHTML = '';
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
  $('#stream-list').classList.remove('hidden');
  $('#stream-list').innerHTML = '<span class="dim">正在解析播放地址…</span>';
  try {
    const out = await api('/api/resolve', { method: 'POST', body: JSON.stringify({ id: item.id, href }) });
    item.streams = item.streams || {};
    item.streams[href] = { streams: out.streams, resolvedAt: Date.now() };
    const box = $('#stream-list');
    box.innerHTML = out.streams.length
      ? `<div class="dim">找到 ${out.streams.length} 条播放地址（来自 ${esc(out.frames?.length ? '跨域播放器框架' : '播放页')}）</div>`
      : '<div class="dim">没解析出播放地址。这类站的播放器可能由 JS 动态生成，可在原站详情页点「重新解析选集」后重试。</div>';
    for (const s of out.streams) {
      const b = document.createElement('button');
      b.textContent = `[${s.type.toUpperCase()}] ${s.source} · ${s.url}`;
      b.addEventListener('click', () => play(item, href, s));
      box.appendChild(b);
    }
    if (out.streams.length === 1) play(item, href, out.streams[0]);
  } catch (err) {
    $('#stream-list').innerHTML = `<span class="dim">解析失败：${esc(err.message)}</span>`;
  }
}

function play(item, href, stream) {
  const ep = item.episodes.find((e) => e.href === href);
  closePlayer();
  playCtx = { item, href, ep: ep?.ep || 1, stream };
  $('#player-title').textContent = `${item.title} · ${ep?.label || ''}`;
  $('#player-status').textContent = `线路：${ep?.source || '默认'} · ${stream.type.toUpperCase()} · 通过本地代理播放`;
  modal('#modal-player', true);
  const q = new URLSearchParams({ url: stream.url, kind: stream.type === 'm3u8' ? 'playlist' : 'asset' });
  if (stream.referer) q.set('referer', stream.referer);
  const src = `/api/stream?${q}`;
  const video = $('#video');
  const saved = item.progress?.ep === playCtx.ep && item.progress?.dur > 0 ? item.progress.pos : 0;
  const attach = () => {
    if (saved > 5 && Number.isFinite(video.duration)) video.currentTime = Math.min(saved, video.duration - 2);
    video.play().catch(() => $('#player-status').textContent += ' · 点播放键开始');
  };
  video.addEventListener('loadedmetadata', attach, { once: true });
  if (stream.type === 'm3u8' && window.Hls && window.Hls.isSupported()) {
    hls = new window.Hls({ enableWorker: true, lowLatencyMode: false, maxBufferLength: 30 });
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

async function saveProgress() {
  if (!playCtx) return;
  const video = $('#video');
  if (!Number.isFinite(video.currentTime) || video.currentTime < 1) return;
  try {
    const out = await api(`/api/items/${encodeURIComponent(playCtx.item.id)}/progress`, {
      method: 'POST',
      body: JSON.stringify({ ep: playCtx.ep, pos: video.currentTime, dur: video.duration || 0 }),
    });
    playCtx.item.progress = out.progress;
    playCtx.item.status = out.status;
  } catch { /* 关页时的最后一次上报允许失败 */ }
}

function closePlayer() {
  clearInterval(progressTimer);
  progressTimer = null;
  if (playCtx) void saveProgress();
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

$('#btn-import').addEventListener('click', () => { $('#import-result').classList.add('hidden'); modal('#modal-import', true); $('#import-url').focus(); });
$('#import-run').addEventListener('click', async () => {
  const btn = $('#import-run');
  const url = $('#import-url').value.trim();
  if (!url) return toast('先粘贴一个链接');
  btn.disabled = true; btn.textContent = '导入中…';
  const box = $('#import-result');
  box.classList.remove('hidden');
  box.textContent = '正在抓取，列表页可能要几十秒…';
  try {
    const out = await api('/api/import', { method: 'POST', body: JSON.stringify({ url, maxPages: Number($('#import-pages').value) || 1 }) });
    box.textContent = out.found !== undefined
      ? `完成：翻页后找到 ${out.found} 部，新增 ${out.created}，合并 ${out.merged}，黑名单跳过 ${out.blacklisted}，失败 ${out.failed.length}。`
      : `完成：${out.reason === 'created' ? '新增' : out.reason === 'merged' ? '合并' : '跳过'}「${out.siteName}」${out.episodes} 集`;
    if (out.failed?.length) box.textContent += `\n失败样例：${out.failed.slice(0, 3).map((x) => x.href + ' → ' + x.message).join('\n')}`;
    await refresh();
  } catch (err) {
    box.textContent = `失败：${err.message}`;
  } finally {
    btn.disabled = false; btn.textContent = '开始导入';
  }
});
$('#btn-export').addEventListener('click', () => { location.href = '/api/export'; });
$('#btn-restore').addEventListener('click', () => {
  const input = document.createElement('input');
  input.type = 'file'; input.accept = '.json,application/json';
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    if (!file) return;
    try {
      const doc = JSON.parse(await file.text());
      await api('/api/restore', { method: 'POST', body: JSON.stringify({ doc }) });
      await refresh();
      toast(`恢复完成，共 ${doc.items?.length || 0} 部`);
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

$('#btn-save-detail').addEventListener('click', async () => {
  if (!state.detail) return;
  const body = {
    status: $('#detail-status').value,
    rating: Number($('#detail-rating').value),
    favorite: $('#detail-fav').checked,
    tags: $('#detail-tags').value.split(/[,，]/).map((s) => s.trim()).filter(Boolean),
    notes: $('#detail-notes').value,
  };
  try {
    const out = await api(`/api/items/${encodeURIComponent(state.detail.id)}`, { method: 'PATCH', body: JSON.stringify(body) });
    Object.assign(state.detail, out.item);
    render(); toast('已保存');
  } catch (err) { toast(err.message); }
});
$('#btn-fetch-ep').addEventListener('click', async () => {
  if (!state.detail?.detailUrl) return;
  toast('正在从原站重抓…');
  try {
    const out = await api('/api/import', { method: 'POST', body: JSON.stringify({ url: state.detail.detailUrl, maxPages: 1 }) });
    await refresh();
    state.detail = state.items.find((x) => x.id === state.detail.id);
    state.source = '';
    renderEpisodes();
    toast(`重抓完成，新增 ${out.episodes ?? out.created ?? 0} 条`);
  } catch (err) { toast(err.message); }
});
$('#btn-blacklist').addEventListener('click', async () => {
  if (!state.detail) return;
  await api('/api/blacklist', { method: 'POST', body: JSON.stringify({ title: state.detail.title }) });
  await api(`/api/items/${encodeURIComponent(state.detail.id)}`, { method: 'DELETE' });
  await refresh();
  modal('#modal-detail', false);
  toast('已加入黑名单并移出片库');
});
$('#btn-delete').addEventListener('click', async () => {
  if (!state.detail) return;
  await api(`/api/items/${encodeURIComponent(state.detail.id)}`, { method: 'DELETE' });
  await refresh();
  modal('#modal-detail', false);
  toast('已删除');
});

refresh().catch((err) => toast(`加载失败：${err.message}`));
