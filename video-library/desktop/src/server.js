'use strict';

const http = require('node:http');
const https = require('node:https');
const dns = require('node:dns').promises;
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

const ASSET_PATH = '/__vtb__/asset';
const PROXY_TIMEOUT_MS = 15000;
const MAX_REDIRECTS = 5;
const MAX_PLAYLIST_BYTES = 2 * 1024 * 1024;
const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

// 桌面端接管 /__vtb__/asset 后，用一个空直通 sw.js 替换掉旧的代理 sw.js，
// 避免浏览器继续把 m3u8 /分片请求劫持到第三方 CORS 代理（allorigins.win 等 502）。
const DESKTOP_SW_JS = `'use strict';
// 桌面端空控制 SW：保持 controller 存在以配合 pages/app.js 的 ensureSW() 检查，
// 但不注册 fetch 监听器，让 /__vtb__/asset 直接穿透到本机 server.js 直连代理。
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('message', (e) => {
  if (e.data && e.data.type === 'claim') e.waitUntil(self.clients.claim());
});
`;

function isPrivateIp(ip) {
  if (!ip) return true;
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts[0] === 0 || parts[0] === 10 || parts[0] === 127) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (lower === '::1' || lower === '::') return true;
    if (lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80:')) return true;
    if (lower.startsWith('::ffff:')) {
      return isPrivateIp(lower.slice(7));
    }
    return false;
  }
  return true;
}

async function assertPublicTarget(rawUrl, allowPrivate) {
  let u;
  try {
    u = new URL(rawUrl);
  } catch {
    throw new Error('目标地址无效');
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') {
    throw new Error('仅支持 http/https 目标');
  }
  if (allowPrivate) return u;
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.local')) {
    throw new Error('拒绝访问本机地址');
  }
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw new Error('拒绝访问内网地址');
    return u;
  }
  try {
    const records = await dns.lookup(host, { all: true });
    if (!records.length || records.some((r) => isPrivateIp(r.address))) {
      throw new Error('目标域名解析到内网地址');
    }
  } catch (err) {
    if (err.message.includes('内网')) throw err;
    throw new Error('目标域名解析失败');
  }
  return u;
}

function buildAssetProxyUrl(absUrl, referer, originBase) {
  const q = new URLSearchParams({ url: absUrl });
  if (referer) q.set('referer', referer);
  return `${originBase}${ASSET_PATH}?${q.toString()}`;
}

function rewritePlaylist(text, baseUrl, referer, originBase) {
  return String(text || '').split(/\r?\n/).map((line) => {
    const t = line.trim();
    if (!t) return '';
    if (t.startsWith('#')) {
      return t.replace(/URI="([^"]+)"/gi, (_, uri) => {
        let abs;
        try { abs = new URL(uri, baseUrl).href; } catch { return `URI="${uri}"`; }
        return `URI="${buildAssetProxyUrl(abs, referer, originBase)}"`;
      });
    }
    let abs;
    try { abs = new URL(t, baseUrl).href; } catch { return line; }
    return buildAssetProxyUrl(abs, referer, originBase);
  }).join('\n');
}

function openUpstream(targetUrl, headers, timeoutMs) {
  return new Promise((resolve, reject) => {
    const mod = targetUrl.protocol === 'https:' ? https : http;
    const req = mod.request(targetUrl, {
      method: 'GET',
      headers,
      timeout: timeoutMs,
    }, (upRes) => resolve(upRes));
    req.on('timeout', () => {
      req.destroy(new Error('上游请求超时'));
    });
    req.on('error', reject);
    req.end();
  });
}

async function fetchWithRedirects(rawUrl, referer, rangeHeader, allowPrivate) {
  let current = await assertPublicTarget(rawUrl, allowPrivate);
  for (let i = 0; i <= MAX_REDIRECTS; i++) {
    const headers = {
      'User-Agent': DEFAULT_UA,
      Accept: '*/*',
    };
    if (referer) headers.Referer = referer;
    if (rangeHeader) headers.Range = rangeHeader;

    const upRes = await openUpstream(current, headers, PROXY_TIMEOUT_MS);
    const status = upRes.statusCode || 0;
    const loc = upRes.headers.location;
    if ([301, 302, 303, 307, 308].includes(status) && loc && i < MAX_REDIRECTS) {
      upRes.resume();
      current = await assertPublicTarget(new URL(loc, current).href, allowPrivate);
      continue;
    }
    return { url: current, res: upRes };
  }
  throw new Error('上游重定向次数过多');
}

function looksLikePlaylistUrl(u, contentType) {
  const ct = String(contentType || '').toLowerCase();
  if (ct.includes('mpegurl') || ct.includes('m3u8')) return true;
  if (/\.m3u8(?:$|\?)/i.test(u.pathname + u.search)) return true;
  return false;
}

async function handleAssetProxy(req, res, reqUrl, originBase, allowPrivate) {
  const targetRaw = reqUrl.searchParams.get('url') || '';
  const referer = (reqUrl.searchParams.get('referer') || '').slice(0, 2048);
  if (!targetRaw) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Missing url parameter');
    return;
  }

  let upstream;
  try {
    upstream = await fetchWithRedirects(targetRaw, referer, req.headers.range, allowPrivate);
  } catch (err) {
    res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(`Proxy fetch failed: ${String(err?.message || err)}`);
    return;
  }

  const { url: finalUrl, res: upRes } = upstream;
  const status = upRes.statusCode || 502;
  const ct = String(upRes.headers['content-type'] || '');
  const isPlaylistHint = looksLikePlaylistUrl(finalUrl, ct);
  const canSniff = !req.headers.range && status >= 200 && status < 300
    && (isPlaylistHint || ct.includes('text/plain') || ct === '' || ct.includes('octet-stream'));

  // 播放列表（或无明确类型的疑似播放列表）先嗅探前导字节，命中 #EXTM3U 就改写所有分片 URL
  if (canSniff && isPlaylistHint) {
    const chunks = [];
    let size = 0;
    let overflow = false;
    upRes.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_PLAYLIST_BYTES) {
        overflow = true;
        upRes.destroy();
        return;
      }
      chunks.push(chunk);
    });
    upRes.on('end', () => {
      if (overflow) {
        if (!res.headersSent) {
          res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Playlist too large');
        }
        return;
      }
      const buf = Buffer.concat(chunks);
      const text = buf.toString('utf8');
      if (text.trimStart().startsWith('#EXTM3U')) {
        const rewritten = rewritePlaylist(text, finalUrl.href, referer, originBase);
        res.writeHead(200, {
          'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
          'Content-Length': Buffer.byteLength(rewritten, 'utf8'),
          'Cache-Control': 'no-store',
          'Access-Control-Allow-Origin': originBase,
        });
        res.end(rewritten);
        return;
      }
      res.writeHead(status, {
        'Content-Type': ct || 'application/octet-stream',
        'Content-Length': buf.length,
        'Cache-Control': 'no-store',
      });
      res.end(buf);
    });
    upRes.on('error', () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    return;
  }

  // 分片 / 视频 / 图片 / 密钥等直接流式透传（支持 Range / 206）
  const outHeaders = {
    'Content-Type': ct || 'application/octet-stream',
    'Cache-Control': 'no-store',
  };
  for (const h of ['content-length', 'content-range', 'accept-ranges', 'etag']) {
    if (upRes.headers[h]) outHeaders[h] = upRes.headers[h];
  }

  res.writeHead(status, outHeaders);
  if (req.method === 'HEAD') {
    upRes.resume();
    res.end();
    return;
  }
  upRes.on('error', () => {
    if (!res.headersSent) res.writeHead(502);
    res.end();
  });
  req.on('close', () => {
    if (!upRes.destroyed) upRes.destroy();
  });
  upRes.pipe(res);
}

/**
 * 在 127.0.0.1 托管现有的 video-library/pages/ 静态前端，并直接提供 /__vtb__/asset 本机代理。
 * @param {{ pagesDir: string, host?: string, port?: number, allowPrivate?: boolean }} opts
 * @returns {Promise<{ url: string, port: number, close: () => Promise<void> }>}
 */
function startStaticServer(opts) {
  const rootDir = path.resolve(opts.pagesDir);
  const host = opts.host || '127.0.0.1';
  const port = typeof opts.port === 'number' ? opts.port : 0;
  const allowPrivate = Boolean(opts.allowPrivate);

  return new Promise((resolve, reject) => {
    let originBase = `http://${host}:${port}`;

    const server = http.createServer((req, res) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Method Not Allowed');
        return;
      }

      let reqUrl;
      try {
        reqUrl = new URL(req.url || '/', originBase);
      } catch {
        res.writeHead(400);
        res.end('Bad Request');
        return;
      }

      // 桌面端接管媒体/分片代理，不再依赖第三方 CORS 代理
      if (reqUrl.pathname === ASSET_PATH) {
        handleAssetProxy(req, res, reqUrl, originBase, allowPrivate).catch(() => {
          if (!res.headersSent) res.writeHead(502);
          res.end();
        });
        return;
      }

      let pathname;
      try {
        pathname = decodeURIComponent(reqUrl.pathname || '/');
      } catch {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Bad Request');
        return;
      }
      if (pathname === '/') pathname = '/index.html';

      // 返回空直通 sw.js，自动顶替并注销旧的第三方代理 Service Worker
      if (pathname === '/sw.js') {
        const body = Buffer.from(DESKTOP_SW_JS, 'utf8');
        res.writeHead(200, {
          'Content-Type': 'text/javascript; charset=utf-8',
          'Content-Length': body.length,
          'Cache-Control': 'no-store',
          'Service-Worker-Allowed': '/',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(req.method === 'HEAD' ? undefined : body);
        return;
      }

      const target = path.resolve(rootDir, `.${pathname}`);
      if (target !== rootDir && !target.startsWith(rootDir + path.sep)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }

      let filePath = target;
      let stat;
      try {
        stat = fs.statSync(filePath);
        if (stat.isDirectory()) {
          filePath = path.join(filePath, 'index.html');
          stat = fs.statSync(filePath);
        }
      } catch {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
      }

      const ext = path.extname(filePath).toLowerCase();
      const headers = {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Content-Length': stat.size,
        'Cache-Control': filePath.includes(`${path.sep}vendor${path.sep}`) ? 'max-age=300' : 'no-cache',
        'X-Content-Type-Options': 'nosniff',
      };

      res.writeHead(200, headers);
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      const stream = fs.createReadStream(filePath);
      stream.on('error', () => {
        if (!res.headersSent) res.writeHead(500);
        res.end();
      });
      stream.pipe(res);
    });

    server.on('error', (err) => {
      if (err && err.code === 'EADDRINUSE') {
        reject(new Error(`本地端口 ${port} 被占用：桌面版必须固定端口才能保留片库数据。`
          + '请先关掉占用该端口的程序，或用 VTB_DESKTOP_PORT 指定一个固定的空闲端口'
          + '（改端口等于换 origin，旧数据不会自动迁移）。'));
        return;
      }
      reject(err);
    });

    server.listen(port, host, () => {
      const addr = server.address();
      const boundPort = typeof addr === 'object' && addr ? addr.port : port;
      originBase = `http://${host}:${boundPort}`;
      resolve({
        url: `${originBase}/`,
        port: boundPort,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

module.exports = { startStaticServer, rewritePlaylist };
