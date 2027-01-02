'use strict';

/* 分片预缓冲：把 m3u8 的分片按集顺序写进 Cache Storage。Service Worker 在 hls.js
   真正请求分片时先命中缓存，于是「本集缓冲完接着缓存下一集」能直接变成无缝连播。
   预算以 MB 计，进度按已缓存分片数 / 总片数与已用字节展示。 */
export const CACHE_NAME = 'vtb-segments-v1';
export const DEFAULT_CACHE_MB = 300;
export const MAX_CACHE_MB = 2000;
export const SEGMENT_LIMIT = 1600;

export function cacheBudgetMB(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 0; // 0 = 关闭预缓冲
  return Math.min(MAX_CACHE_MB, Math.max(10, Math.round(n)));
}
export function cacheBudgetBytes(mb) { return cacheBudgetMB(mb) * 1024 * 1024; }

export function isMasterPlaylist(text) { return /#EXT-X-STREAM-INF/i.test(String(text || '')); }

// 只收非注释行（分片 / 子清单），改写成以 base 为基准的绝对地址。
export function playlistSegments(text, base) {
  const out = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    try { out.push(new URL(t, base).href); } catch { /* 忽略坏行 */ }
  }
  return out;
}

export async function openCache(cachesImpl = globalThis.caches) {
  if (!cachesImpl?.open) throw Error('浏览器不支持 Cache Storage');
  return cachesImpl.open(CACHE_NAME);
}

// 真实占用：SW 播放时也会顺手缓存分片，所以预算按缓存里的实际字节算。
export async function cacheUsage(cache) {
  if (!cache?.keys) return { entries: 0, bytes: 0 };
  const keys = await cache.keys();
  let bytes = 0;
  for (const k of keys) {
    try {
      const hit = await cache.match(k);
      const rawLen = hit?.headers?.get?.('content-length');
      const n = rawLen !== null && rawLen !== undefined && rawLen !== '' ? Number(rawLen) : NaN;
      bytes += Number.isFinite(n) && n > 0 ? n : ((await hit?.arrayBuffer?.())?.byteLength || 0);
    } catch { /* 单个条目读不动就跳过 */ }
  }
  return { entries: keys.length, bytes };
}

export async function clearCache(cachesImpl = globalThis.caches) {
  if (!cachesImpl?.delete) return;
  await cachesImpl.delete(CACHE_NAME);
}

/* 顺序、低并发地缓存一集的所有分片；已缓存的直接跳过，预算用尽即停。
   onProgress({done,total,bytes,failed,stopped}) 每次变化都回调，界面才能看到进度。 */
export async function cacheSegments(urls, opts = {}) {
  const {
    cache, budget = cacheBudgetBytes(DEFAULT_CACHE_MB), concurrency = 2,
    fetchImpl = globalThis.fetch, startIndex = 0, usedBytes = 0,
    onProgress = () => {}, shouldStop = () => false,
  } = opts;
  const list = urls.slice(Math.max(0, startIndex));
  const total = urls.length;
  let bytes = usedBytes, done = Math.min(startIndex, total), failed = 0, stopped = false, cursor = 0;
  const report = () => onProgress({ done, total, bytes, failed, stopped });
  report();
  const workers = Array.from({ length: Math.min(Math.max(1, concurrency), list.length) }, async () => {
    while (!stopped && cursor < list.length) {
      const url = list[cursor++];
      if (shouldStop()) { stopped = true; break; }
      let reserved = 0;
      try {
        if (await cache.match(url)) { done++; report(); continue; }
        const res = await fetchImpl(url, { signal: AbortSignal.timeout(20000) });
        if (!res.ok) throw Error(`HTTP ${res.status}`);
        const buf = await res.arrayBuffer();
        if (!buf.byteLength) throw Error('空分片');
        // 同步预留字节：并发的两个 worker 不会同时把预算算超。
        if (bytes + buf.byteLength > budget) { stopped = true; break; }
        reserved = buf.byteLength; bytes += reserved;
        await cache.put(url, new Response(buf, {
          status: 200,
          headers: {
            'Content-Type': res.headers?.get?.('content-type') || 'application/octet-stream',
            'Content-Length': String(reserved),
          },
        }));
        done++;
      } catch { bytes -= reserved; failed++; } // 失败只记 failed，不冒充成功数 done
      report();
    }
  });
  await Promise.all(workers);
  return { done, total, bytes, failed, stopped };
}

/* 从播放地址读出分片清单：主清单最多再跟一跳 variant，绝不无限递归。 */
export async function segmentUrls(url, { fetchImpl = globalThis.fetch, hops = 2 } = {}) {
  let target = url, seen = new Set();
  for (let i = 0; i <= hops && target && !seen.has(target); i++) {
    seen.add(target);
    const res = await fetchImpl(target, { signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw Error(`分片清单 HTTP ${res.status}`);
    const text = await res.text();
    if (!/#EXTM3U/i.test(text)) return [];
    const lines = playlistSegments(text, target);
    if (isMasterPlaylist(text)) {
      const variant = lines.find((l) => /\.m3u8/i.test(l)) || lines[0];
      if (!variant || i === hops) return [];
      target = variant;
      continue;
    }
    return lines;
  }
  return [];
}
