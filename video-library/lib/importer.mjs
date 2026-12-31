import { parseSiteUrl, buildDetailUrl, SITES } from './sites.mjs';
import { fetchBuffer, fetchText, assertPublicUrl } from './fetch.mjs';
import { extractMeta, extractStreams, extractDetailLinks, extractNextPage } from './extract.mjs';

const MAX_PAGES = 20;
const MAX_DETAILS = 200;
const CONCURRENCY = 3;

function originOf(url) {
  return new URL(url).origin;
}

export class ImportError extends Error {
  constructor(message, stage) {
    super(message);
    this.stage = stage;
  }
}

// 站点播放页常把真实地址藏在跨域 iframe 或解析接口里；这里做一层有界的跟随。
async function resolvePlayPage(url, site, depth = 0) {
  if (depth > 2) return { html: '', url, iframes: [], streams: [] };
  let res;
  try {
    res = await fetchText(url, { referer: `${originOf(url)}/`, maxBytes: 3 * 1024 * 1024 });
  } catch (err) {
    if (depth > 0) return { html: '', url, iframes: [], streams: [] };
    throw new ImportError(err.message, 'fetch');
  }
  const out = extractStreams(res.text, res.url);
  const referer = res.url;
  const frames = [];
  for (const frame of out.iframes.slice(0, 3)) {
    let sub;
    try {
      sub = await resolvePlayPage(frame.url, site, depth + 1);
    } catch {
      continue;
    }
    frames.push({ ...frame, referer });
    out.streams.push(...sub.streams.map((s) => ({ ...s, referer: frame.url })));
    if (out.streams.length >= 8) break;
  }
  if (depth === 0) {
    return { html: res.text, url: res.url, frames, streams: out.streams.slice(0, 8) };
  }
  return { html: '', url: res.url, iframes: [], streams: out.streams.slice(0, 8) };
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const i = cursor++;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

export async function importDetail(store, url) {
  const parsed = parseSiteUrl(url);
  if (!parsed || parsed.kind !== 'detail') throw new ImportError('链接不是四站之一的影片详情页', 'parse');
  const cfg = SITES[parsed.site];
  let res;
  try {
    res = await fetchText(parsed.canonical, { referer: `${parsed.origin}/`, maxBytes: 3 * 1024 * 1024 });
  } catch (err) {
    throw new ImportError(err.message, 'fetch');
  }
  const meta = extractMeta(res.text, res.url, parsed.site);
  if (!meta.title) throw new ImportError('页面上没找到片名', 'parse');
  const detailUrl = buildDetailUrl(parsed.site, parsed.origin, parsed.id, { hex: parsed.hex, prefix: parsed.prefix })
    || parsed.canonical;
  const result = store.upsert({
    site: parsed.site,
    siteId: parsed.id,
    title: meta.title,
    cover: meta.cover,
    description: meta.description,
    meta: meta.meta,
    origin: parsed.origin,
    detailUrl,
    hex: parsed.hex,
    prefix: parsed.prefix,
    episodes: meta.episodes.map((e) => ({ ...e, site: parsed.site })),
  });
  await store.write();
  return { ...result, siteName: cfg.name, episodes: meta.episodes.length };
}

export async function importList(store, url, maxPages = MAX_PAGES, onProgress = () => {}) {
  const parsed = parseSiteUrl(url);
  if (!parsed || parsed.kind !== 'list') throw new ImportError('链接不是四站之一的影片列表页', 'parse');
  const cfg = SITES[parsed.site];
  const pages = Math.max(1, Math.min(MAX_PAGES, Number(maxPages) || 1));
  const links = new Map();
  let current = parsed.canonical;
  let scanned = 0;
  for (let page = 0; page < pages; page++) {
    scanned++;
    let res;
    try {
      res = await fetchText(current, { referer: `${parsed.origin}/`, maxBytes: 3 * 1024 * 1024 });
    } catch (err) {
      throw new ImportError(`第 ${page + 1} 页抓取失败：${err.message}`, 'fetch');
    }
    for (const l of extractDetailLinks(res.text, res.url, parsed.site)) {
      if (!links.has(l.url)) links.set(l.url, l.title);
    }
    onProgress({ stage: 'list', page: page + 1, pages, found: links.size });
    const next = extractNextPage(res.text, res.url, parsed.site);
    if (!next || next === current) break;
    current = next;
  }
  const tasks = [...links.keys()].slice(0, MAX_DETAILS);
  const results = await mapLimit(tasks, CONCURRENCY, async (href, i) => {
    try {
      const out = await importDetail(store, href);
      onProgress({ stage: 'detail', done: i + 1, total: tasks.length, href });
      return out;
    } catch (err) {
      onProgress({ stage: 'detail', done: i + 1, total: tasks.length, href, error: err.message });
      return { reason: 'failed', message: err.message, href };
    }
  });
  return {
    siteName: cfg.name,
    pagesScanned: scanned,
    found: links.size,
    created: results.filter((x) => x.reason === 'created').length,
    merged: results.filter((x) => x.reason === 'merged').length,
    blacklisted: results.filter((x) => x.reason === 'blacklisted').length,
    failed: results.filter((x) => x.reason === 'failed'),
  };
}

export async function resolveEpisode(store, itemId, href) {
  const item = store.get(itemId);
  if (!item) throw new ImportError('影片不存在', 'id');
  const ep = item.episodes.find((x) => x.href === href);
  if (!ep) throw new ImportError('集数不在片库里', 'id');
  await assertPublicUrl(href);
  const out = await resolvePlayPage(href, item.site);
  const streams = out.streams.map((s) => ({ ...s, referer: s.referer || ep.href }));
  item.streams[href] = {
    streams,
    frames: out.frames,
    resolvedAt: Date.now(),
    pageUrl: out.url,
  };
  await store.write();
  return { streams, frames: out.frames };
}

export async function fetchCover(url) {
  const u = await assertPublicUrl(url);
  const out = await fetchBuffer(url, {
    maxBytes: 1024 * 1024,
    timeout: 12000,
    referer: `${u.origin}/`,
  });
  const type = out.headers.get('content-type') || 'image/jpeg';
  if (!/^image\/(?:jpeg|png|webp|gif|avif)/i.test(type)) throw new ImportError('目标不是图片', 'proxy');
  return { buffer: out.buffer, type };
}
