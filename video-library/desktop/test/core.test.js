'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const { parseAllowedUrl, isChallengePage, isReadyHtml, classifyCacheKind, clipHtml } = require('../src/security');
const config = require('../src/config');
const { HtmlCache } = require('../src/cache');
const { startStaticServer } = require('../src/server');

async function run() {
  // 1. security.js
  assert.ok(parseAllowedUrl('https://gqc2.top/neirong/123.html'));
  assert.ok(parseAllowedUrl('https://www.ncat2.com/detail/456.html'));
  assert.equal(parseAllowedUrl('https://evil.example/foo'), null);
  assert.equal(parseAllowedUrl('http://127.0.0.1:8080/admin'), null);
  assert.equal(parseAllowedUrl('file:///etc/passwd'), null);

  assert.equal(isChallengePage('<html><title>Just a moment...</title></html>'), true);
  assert.equal(isChallengePage('<html><body>正常影片详情页内容</body></html>'), false);

  const realHtml = `<!doctype html><html><head><title>测试</title></head><body>${'片单内容'.repeat(40)}</body></html>`;
  assert.equal(isReadyHtml(realHtml), true);
  assert.equal(isReadyHtml('<html>Just a moment...</html>'), false);
  assert.equal(isReadyHtml('short'), false);

  assert.equal(classifyCacheKind(new URL('https://gqc2.top/vodshow/dongman.html')), 'catalog');
  assert.equal(classifyCacheKind(new URL('https://gqc2.top/neirong/123.html')), 'detail');
  assert.equal(classifyCacheKind(new URL('https://gqc2.top/bofang/123-1-1.html')), 'play');

  // 2. cache.js
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vtb-cache-test-'));
  try {
    const cache = new HtmlCache(tmpDir, { maxEntries: 2, maxBytes: 1024 * 1024 });
    cache.set('https://gqc2.top/a', realHtml, 'detail');
    cache.set('https://gqc2.top/b', realHtml, 'catalog');
    assert.equal(cache.get('https://gqc2.top/a'), realHtml);
    assert.equal(cache.stats().entries, 2);

    // 写入第 3 条应淘汰最久未访问的 b
    await new Promise((r) => setTimeout(r, 15));
    cache.get('https://gqc2.top/a');
    cache.set('https://gqc2.top/c', realHtml, 'play');
    assert.equal(cache.stats().entries, 2);
    assert.ok(cache.get('https://gqc2.top/a'));
    assert.ok(cache.get('https://gqc2.top/c'));
    assert.equal(cache.get('https://gqc2.top/b'), null);

    // LRU 顺序要写回索引，重启后不能退化成 FIFO
    const index = JSON.parse(fs.readFileSync(path.join(tmpDir, 'index.json'), 'utf8'));
    assert.ok(Object.values(index).some((m) => m.lastAccessAt > m.createdAt));
    const reopened = new HtmlCache(tmpDir, { maxEntries: 2, maxBytes: 1024 * 1024 });
    assert.equal(reopened.stats().entries, 2, 'restart 后缓存条目仍在');

    // 断电留下的无索引 .html 孤儿要清掉，避免目录无声膨胀
    fs.writeFileSync(path.join(tmpDir, 'f'.repeat(32) + '.html'), 'orphan', 'utf8');
    const cleaned = new HtmlCache(tmpDir);
    cleaned.load();
    assert.equal(fs.existsSync(path.join(tmpDir, 'f'.repeat(32) + '.html')), false);

    cache.clear();
    assert.equal(cache.stats().entries, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 3. server.js (含路径穿越防护)
  const webDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vtb-web-test-'));
  let srv;
  try {
    fs.writeFileSync(path.join(webDir, 'index.html'), '<h1>ok</h1>', 'utf8');
    fs.writeFileSync(path.join(webDir, 'sw.js'), '// sw', 'utf8');
    srv = await startStaticServer({ pagesDir: webDir, host: '127.0.0.1', port: 0 });

    const fetchStatus = (reqPath) =>
      new Promise((resolve, reject) => {
        http.get(`${srv.url.slice(0, -1)}${reqPath}`, (res) => {
          let body = '';
          res.on('data', (c) => { body += c; });
          res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
        }).on('error', reject);
      });

    const ok = await fetchStatus('/');
    assert.equal(ok.status, 200);
    assert.equal(ok.body, '<h1>ok</h1>');

    const sw = await fetchStatus('/sw.js');
    assert.equal(sw.status, 200);
    assert.equal(sw.headers['service-worker-allowed'], '/');

    const traversal = await fetchStatus('/../package.json');
    assert.ok(traversal.status === 403 || traversal.status === 404);

    // 畸形 percent-encoding 不能让主进程抛 URIError 崩掉
    const badPath = await fetchStatus('/%E0%A4%A');
    assert.equal(badPath.status, 400);
    assert.equal(ok.headers['cache-control'], 'no-cache', '前端代码不能被磁盘缓存钉在旧版本');

    // 端口被占用时明确报错，而不是偷偷换端口导致片库数据全丢
    await assert.rejects(() => startStaticServer({ pagesDir: webDir, host: '127.0.0.1', port: srv.port }),
      /端口 .* 被占用/);
  } finally {
    if (srv) await srv.close();
    fs.rmSync(webDir, { recursive: true, force: true });
  }

// 4. 桌面端配置：稳定 origin、统一 Session、超时口径与缓存新鲜度
  assert.equal(config.LOCAL_PORT, 8791, '端口必须固定，否则 localStorage/SW/Cache API 每次重启都换 origin');
  assert.equal(config.SESSION_PARTITION, '', '空分区=默认 Session，直连 fetch 与隐藏窗口共享 Cookie');
  assert.ok(config.MANUAL_VERIFY_WAIT_MS <= 90000, '人工验证等待不得超过 app.js 的桥超时');
  assert.ok(config.VERIFY_HEARTBEAT_MS > 0);
  assert.ok(config.CACHE_TTL.detail <= 30 * 60 * 1000, '详情 TTL 不能长到新剧集半天看不到');
  assert.ok(config.CACHE_TTL.play <= 5 * 60 * 1000, '播放页 TTL 不能让防盗链地址复用太久');
  const huge = '中'.repeat(2 * 1024 * 1024);
  assert.ok(Buffer.byteLength(clipHtml(huge), 'utf8') <= config.MAX_HTML_BYTES, '按字节截断，中文不能撑爆 3MB 上限');
  assert.equal(parseAllowedUrl('ftp://gqc2.top/x'), null);

  console.log('ALL CORE TESTS PASSED');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
