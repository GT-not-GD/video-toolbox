#!/usr/bin/env node
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from './lib/store.mjs';
import { SITES, parseSiteUrl } from './lib/sites.mjs';
import { fetchBuffer, fetchStream, pipeResponse, assertPublicUrl } from './lib/fetch.mjs';
import { importDetail, importList, resolveEpisode, fetchCover, ImportError } from './lib/importer.mjs';
import { rewritePlaylist } from './lib/playlist.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, 'public');
const DATA_DIR = process.env.VTB_DATA_DIR || path.join(ROOT, 'data');
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '127.0.0.1';
const MAX_BODY = 1024 * 1024;
const store = new Store(path.join(DATA_DIR, 'library.json'));

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function json(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(text);
}

async function readBody(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new ImportError('请求体过大', 'body');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new ImportError('请求体不是合法 JSON', 'body');
  }
}

async function streamHandler(req, res, u) {
  const target = u.searchParams.get('url');
  const kind = u.searchParams.get('kind') || 'asset';
  let targetUrl;
  try {
    targetUrl = await assertPublicUrl(target);
  } catch (err) {
    return json(res, 400, { error: err.message });
  }
  const referer = u.searchParams.get('referer') || `${targetUrl.origin}/`;
  const range = req.headers.range || '';
  const headers = {};
  if (range && /^bytes=\d*-\d*$/.test(range)) headers.Range = range;
  if (req.headers['accept-language']) headers['Accept-Language'] = req.headers['accept-language'];
  const isPlaylistUrl = kind === 'playlist' || /\.m3u8(?:\?|$)/i.test(targetUrl.pathname + targetUrl.search);
  // 无扩展名的地址可能是嵌套播放列表：先小量缓冲嗅探 #EXTM3U，命中才改写。
  const sniff = !isPlaylistUrl && !/\.(?:ts|m4s|mp4|aac|key|bin|vtt|srt)(?:\?|$)/i.test(targetUrl.pathname + targetUrl.search);
  if (isPlaylistUrl || sniff) {
    let out;
    try {
      out = await fetchBuffer(targetUrl.href, { referer, headers, maxBytes: 1024 * 1024, timeout: 20000 });
    } catch (err) {
      return json(res, 502, { error: err.message });
    }
    const raw = out.buffer.toString('utf8');
    if (/^#EXTM3U/.test(raw) || isPlaylistUrl) {
      res.writeHead(200, {
        'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*',
      });
      return res.end(rewritePlaylist(raw, out.url, referer));
    }
    res.writeHead(200, {
      'Content-Type': out.headers.get('content-type') || 'application/octet-stream',
      'Content-Length': out.buffer.length,
      'Cache-Control': 'public, max-age=3600',
      'Access-Control-Allow-Origin': '*',
    });
    return res.end(out.buffer);
  }
  try {
    const { response } = await fetchStream(targetUrl.href, { referer, headers });
    if (!response.ok && response.status !== 206) {
      await response.body?.cancel().catch(() => {});
      return json(res, 502, { error: `上游返回 HTTP ${response.status}` });
    }
    pipeResponse(response, res);
  } catch (err) {
    if (!res.headersSent) json(res, 502, { error: err.message });
    else res.destroy();
  }
}

async function staticHandler(req, res, u) {
  let pathname;
  try { pathname = decodeURIComponent(u.pathname); }
  catch { return json(res, 400, { error: '请求路径无效' }); }
  if (pathname === '/') pathname = '/index.html';
  if (pathname === '/vendor/hls.min.js') {
    const p = path.join(ROOT, 'node_modules', 'hls.js', 'dist', 'hls.min.js');
    try {
      const buf = await fs.readFile(p);
      res.writeHead(200, { 'Content-Type': MIME['.js'], 'Cache-Control': 'public, max-age=86400' });
      return res.end(buf);
    } catch {
      return json(res, 503, { error: 'hls.js 未安装，先运行 npm install' });
    }
  }
  const target = path.join(PUBLIC, pathname);
  if (!target.startsWith(PUBLIC + path.sep)) return json(res, 403, { error: '禁止访问' });
  try {
    const buf = await fs.readFile(target);
    res.writeHead(200, { 'Content-Type': MIME[path.extname(target)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(buf);
  } catch {
    json(res, 404, { error: '页面不存在' });
  }
}

const ROUTES = [
  ['GET', /^\/api\/items$/, async (_req, res) => {
    json(res, 200, { items: store.list(), blacklist: store.data.blacklist, sites: SITES });
  }],
  ['POST', /^\/api\/import$/, async (req, res) => {
    const body = await readBody(req);
    const parsed = String(body.url || '').trim();
    if (!parsed) return json(res, 400, { error: '缺少 url' });
    let url;
    try { url = new URL(parsed.includes('://') ? parsed : `https://${parsed}`); }
    catch { return json(res, 400, { error: 'URL 格式无效' }); }
    const p = parseSiteUrl(url.href);
    if (!p) return json(res, 400, { error: '链接不属于已适配的两个站点，或不是列表/详情页' });
    const out = p.kind === 'list'
      ? await importList(store, p.canonical, Math.max(1, Math.min(20, Number(body.maxPages) || 1)))
      : await importDetail(store, p.canonical);
    json(res, 200, out);
  }],
  ['PATCH', /^\/api\/items\/([^/]+)$/, async (req, res, m) => {
    const body = await readBody(req);
    const item = store.patch(decodeURIComponent(m[1]), body);
    if (!item) return json(res, 404, { error: '影片不存在' });
    await store.write();
    json(res, 200, { item });
  }],
  ['DELETE', /^\/api\/items\/([^/]+)$/, async (_req, res, m) => {
    const ok = store.remove(decodeURIComponent(m[1]));
    if (!ok) return json(res, 404, { error: '影片不存在' });
    await store.write();
    json(res, 200, { ok: true });
  }],
  ['POST', /^\/api\/items\/([^/]+)\/progress$/, async (req, res, m) => {
    const body = await readBody(req);
    const item = store.progress(decodeURIComponent(m[1]), body);
    if (!item) return json(res, 404, { error: '影片不存在' });
    await store.write();
    json(res, 200, { progress: item.progress, status: item.status });
  }],
  ['POST', /^\/api\/resolve$/, async (req, res) => {
    const body = await readBody(req);
    const out = await resolveEpisode(store, String(body.id || ''), String(body.href || ''));
    json(res, 200, out);
  }],
  ['GET', /^\/api\/blacklist$/, async (_req, res) => json(res, 200, { blacklist: store.data.blacklist })],
  ['POST', /^\/api\/blacklist$/, async (req, res) => {
    const body = await readBody(req);
    if (body.remove) store.blacklistRemove(body.title);
    else if (!store.blacklistAdd(body.title)) return json(res, 400, { error: '片名无效或已在黑名单' });
    await store.write();
    json(res, 200, { blacklist: store.data.blacklist });
  }],
  ['GET', /^\/api\/export$/, async (_req, res) => {
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="video-library-${new Date().toISOString().slice(0, 10)}.json"`,
    });
    res.end(JSON.stringify(store.data, null, 2));
  }],
  ['POST', /^\/api\/restore$/, async (req, res) => {
    const body = await readBody(req);
    store.restore(body.doc ?? body);
    await store.write();
    json(res, 200, { items: store.data.items.length });
  }],
  ['GET', /^\/api\/cover$/, async (_req, res, _m, u) => {
    try {
      const out = await fetchCover(u.searchParams.get('url'));
      res.writeHead(200, { 'Content-Type': out.type, 'Cache-Control': 'public, max-age=86400' });
      res.end(out.buffer);
    } catch (err) {
      json(res, 502, { error: err.message });
    }
  }],
  ['GET', /^\/api\/sites$/, async (_req, res) => json(res, 200, { sites: SITES })],
];

const server = http.createServer(async (req, res) => {
  let u;
  try {
    u = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  } catch {
    return json(res, 400, { error: '请求地址无效' });
  }
  if (u.pathname === '/api/stream') {
    try { return await streamHandler(req, res, u); }
    catch (err) {
      if (res.headersSent) { res.destroy(); return; }
      return json(res, 502, { error: err.message });
    }
  }
  for (const [method, re, handler] of ROUTES) {
    const m = re.exec(u.pathname);
    if (m && req.method === method) {
      try {
        return await handler(req, res, m, u);
      } catch (err) {
        const status = err instanceof ImportError && err.stage === 'body' ? 400 : 502;
        return json(res, status, { error: err.message });
      }
    }
  }
  if (req.method !== 'GET') return json(res, 404, { error: '接口不存在' });
  return staticHandler(req, res, u);
});

await store.load();
server.listen(PORT, HOST, () => {
  console.log(`影片整理库已启动：http://${HOST}:${PORT}`);
  console.log(`数据文件：${store.file}`);
});
