'use strict';

const http = require('node:http');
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

/**
 * 在 127.0.0.1 托管现有的 video-library/pages/ 静态前端。
 * 使用回环 HTTP 而非 file://，以保证 Service Worker、ES Module、Cache API 与 IndexedDB 正常可用。
 * @param {{ pagesDir: string, host?: string, port?: number }} opts
 * @returns {Promise<{ url: string, port: number, close: () => Promise<void> }>}
 */
function startStaticServer(opts) {
  const rootDir = path.resolve(opts.pagesDir);
  const host = opts.host || '127.0.0.1';
  const port = typeof opts.port === 'number' ? opts.port : 0;

  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Method Not Allowed');
        return;
      }

      let reqUrl;
      try {
        reqUrl = new URL(req.url || '/', `http://${host}`);
      } catch {
        res.writeHead(400);
        res.end('Bad Request');
        return;
      }

      let pathname;
      try { pathname = decodeURIComponent(reqUrl.pathname || '/'); }
      catch {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Bad Request');
        return;
      }
      if (pathname === '/') pathname = '/index.html';

      const target = path.resolve(rootDir, `.${pathname}`);
      // 防止路径穿越读取 pagesDir 之外的文件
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
        // 前端代码改版后不能因为 Chromium 磁盘缓存留在旧版本；只有 vendor 大文件可缓存。
        'Cache-Control': filePath.includes(`${path.sep}vendor${path.sep}`) ? 'max-age=300' : 'no-cache',
        'X-Content-Type-Options': 'nosniff',
      };
      if (filePath.endsWith('sw.js')) {
        headers['Service-Worker-Allowed'] = '/';
      }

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
      resolve({
        url: `http://${host}:${boundPort}/`,
        port: boundPort,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

module.exports = { startStaticServer };
