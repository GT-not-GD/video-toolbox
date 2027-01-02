/* Pages 版的本地流代理：把 /__vtb__/asset 请求转成「CORS 代理取上游」，
   并把 m3u8 里的分片、子列表、密钥地址改写成同域的 /__vtb__/asset，
   这样 hls.js 只与本站通信，Referer 由代理侧补。 */
'use strict';

const DEFAULT_TPL = 'https://api.allorigins.win/raw?url={url}';
const ASSET = '__vtb__/asset';
const SEG_CACHE = 'vtb-segments-v1';
const SEG_LIMIT = 1600;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
// 首装时页面已在屏幕上，activate 的 claim 可能赶不上第一个清单请求；允许页面催一次。
self.addEventListener('message', (e) => {
  if (e.data?.type === 'claim') e.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (u.origin !== self.location.origin) return;
  const prefix = new URL(ASSET, self.registration.scope).pathname;
  if (u.pathname !== prefix) return;
  e.respondWith(handle(u, e));
});

function proxied(abs, tpl, referer, scope) {
  const q = new URLSearchParams({ url: abs });
  if (tpl !== DEFAULT_TPL) q.set('tpl', tpl);
  if (referer) q.set('referer', referer);
  return new URL(ASSET, scope).href + '?' + q;
}

function rewrite(text, base, tpl, referer, scope) {
  return text.split(/\r?\n/).map((line) => {
    const t = line.trim();
    if (!t) return '';
    if (t.startsWith('#')) {
      return t.replace(/URI="([^"]+)"/gi, (_, uri) => {
        let abs;
        try { abs = new URL(uri, base).href; } catch { return `URI="${uri}"`; }
        return `URI="${proxied(abs, tpl, referer, scope)}"`;
      });
    }
    let abs;
    try { abs = new URL(t, base).href; } catch { return line; }
    return proxied(abs, tpl, referer, scope);
  }).join('\n') + '\n';
}

async function handle(u, e) {
  const req = e.request;
  let target;
  try {
    target = new URL(u.searchParams.get('url') || '');
  } catch {
    return new Response('缺少或无效的 url', { status: 400 });
  }
  if (!/^https?:$/.test(target.protocol)) return new Response('仅支持 http/https', { status: 400 });
  const tpl = u.searchParams.get('tpl') || DEFAULT_TPL;
  if (!/^https:\/\/[^/]+\//i.test(tpl) || !tpl.includes('{url}')) {
    return new Response('代理模板无效', { status: 400 });
  }
  const referer = u.searchParams.get('referer') || '';
  // 分片命中本地缓存就直接回，播放与本集/下一集预缓冲共用同一份缓存。
  const cache = typeof caches !== 'undefined' ? await caches.open(SEG_CACHE).catch(() => null) : null;
  if (cache) {
    const hit = await cache.match(e.request).catch(() => null);
    if (hit) return hit;
  }
  const upstream = tpl
    .replace('{url}', encodeURIComponent(target.href))
    .replace('{referer}', encodeURIComponent(referer || target.origin + '/'));
  let res;
  try {
    res = await fetch(upstream, { redirect: 'follow', signal: AbortSignal.timeout(12000) });
  } catch (err) {
    return new Response(`代理请求失败：${err.message}`, { status: 502, headers: { 'Access-Control-Allow-Origin': '*' } });
  }
  if (!res.ok) return new Response(`上游返回 HTTP ${res.status}`, { status: 502, headers: { 'Access-Control-Allow-Origin': '*' } });
  const body = await res.arrayBuffer();
  const head = new TextDecoder().decode(new Uint8Array(body, 0, Math.min(64, body.byteLength)));
  const isPlaylist = /\.m3u8(?:\?|$)/i.test(target.pathname + target.search) || /^\s*#EXTM3U/.test(head);
  const scope = self.registration.scope;
  if (isPlaylist) {
    return new Response(rewrite(new TextDecoder().decode(body), target.href, tpl, referer, scope), {
      status: 200,
      headers: {
        'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*',
      },
    });
  }
  const out = new Response(body, {
    status: 200,
    headers: {
      'Content-Type': res.headers.get('content-type') || 'application/octet-stream',
      'Content-Length': String(body.byteLength),
      'Cache-Control': 'public, max-age=3600',
      'Access-Control-Allow-Origin': '*',
    },
  });
  if (cache) {
    try {
      await cache.put(req, out.clone());
      const keys = await cache.keys();
      for (let i = 0; i < keys.length - SEG_LIMIT; i++) await cache.delete(keys[i]);
    } catch { /* 配额不足时不影响本次播放 */ }
  }
  return out;
}
