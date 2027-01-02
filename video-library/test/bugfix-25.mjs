// 第二十五轮：逐条核对 video_toolbox_bug_fix_plan.md 后，为真 BUG 补的跨文件防回归断言。
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const REPO = path.dirname(ROOT);
const read = async (p) => fs.readFile(path.join(REPO, p), 'utf8');
const sitesMjs = await read('video-library/lib/sites.mjs');
const sitesJs = await read('video-library/pages/lib/sites.js');
const app = await read('video-library/pages/app.js');
const cache = await read('video-library/pages/cache.js');
const sw = await read('video-library/pages/sw.js');
const store = await read('video-library/pages/store.js');
const server = await read('video-library/server.mjs');
const workerSrc = await read('video-library/pages/worker.js');
const fetchMjs = await read('video-library/lib/fetch.mjs');
const bridge = await read('video-toolbox.user.js');

// ── 双端镜像：pages/lib 里存在的每一份都要与 lib 的 .mjs 版本一致 ──────────
const normalizeImports = (s) => s.replace(/\.mjs(?=['"])/g, '.js');
assert.equal(normalizeImports(sitesMjs), sitesJs, 'lib/sites.mjs 与 pages/lib/sites.js 必须同步');
const pageLib = (await fs.readdir(path.join(ROOT, 'pages/lib'))).filter((f) => f.endsWith('.js'));
for (const f of pageLib) {
  const twin = f.replace(/\.js$/, '.mjs');
  assert.equal(normalizeImports(await read(`video-library/lib/${twin}`)), await read(`video-library/pages/lib/${f}`),
    `双端镜像 ${twin} / ${f} 不一致`);
}
assert.ok(pageLib.length >= 3, '内置频道目录至少要用三份共享库');
assert.match(sitesMjs, /if \(site === 'gqc'\) return `\$\{base\}\/neirong\/\$\{id\}\.html`/);

// ── BUG-03 的验收断言放在 test/run.mjs；这里再确认页面侧同一份实现 ─────────
assert.match(await read('video-library/test/run.mjs'), /buildDetailUrl\('gqc', 'https:\/\/gqc2\.top', '9'\)/);

// ── BUG-04：当前基线已无「无 key 校验的 state.cache?.src」兜底 ─────────────
assert.match(app, /const manifest = \(state\.cache\?\.key === epKey && state\.cache\.src\)/);
assert.doesNotMatch(app, /\|\| state\.cache\?\.src/, '不能把下一集的 cache.src 当本集清单');
assert.match(app, /await mediaSource\(ctx\.stream, ctx\.ep\.href\)/, '缺本集记录时按当前集地址现取清单');

// ── BUG-08 / 09 / 10 / 11 / 12 / 13 真源码契约 ────────────────────────────
assert.match(app, /const firstDone = start === 0 && /);
assert.match(app, /togglePlayerSkip\(false\);\n  state\.cache = null/);
assert.match(app, /function notifyCachePolicy\(\)/);
assert.match(app, /notifyCachePolicy\(\);/);
assert.match(cache, /const rawLen = hit\?\.headers\?\.get\?\.\('content-length'\)/);
assert.match(cache, /\/\/ 失败只记 failed，不冒充成功数 done/);
assert.match(sw, /looksLikeMedia/);
assert.match(sw, /cacheEnabled && looksLikeMedia/);
assert.match(sw, /=== 'cachePolicy'/);
assert.match(sw, /headers\.Range = range|Range: range/);
assert.match(server, /请求路径无效/);
assert.match(server, /URL 格式无效/);
assert.match(server, /if \(res\.headersSent\) \{ res\.destroy\(\); return; \}/);
assert.match(store, /normalizeOverlays\(\{ progress: prog\.entries \}\)\.progress/);
assert.match(store, /if \(!\/\^\\d\{1,32\}\$\/\.test\(String\(siteId\)\)\) return false/);
assert.match(bridge, /var QUEUE_LIMIT = 50/);
assert.match(bridge, /if \(!Array\.isArray\(files\)\) return \{ id: created\.id/);

// ── BUG-18：DNS rebinding / TOCTOU 只在注释里说明（本工具为纯本地单人使用） ─
assert.match(fetchMjs, /DNS rebinding|TOCTOU/);
assert.match(fetchMjs, /undici\.Agent/);
assert.match(fetchMjs, /dns\.lookup\(u\.hostname, \{ all: true \}\)/);

// ── BUG-07：worker.js 私网主机、非标准 IP 写法与逐跳重定向校验 ─────────────
const worker = (await import('../pages/worker.js')).default;
const realFetch = globalThis.fetch;
const calls = [], queue = [];
globalThis.fetch = async (url, opts) => {
  calls.push({ url, opts });
  return queue.length ? queue.shift()
    : new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'Content-Type': 'video/mp2t' } });
};
const proxy = (target) => worker.fetch(new Request(
  `https://worker.example/proxy?url=${encodeURIComponent(target)}`));
try {
  for (const target of [
    'http://0.0.0.0/', 'http://0.0.0.1/', 'http://[::ffff:127.0.0.1]/',
    'http://[::ffff:169.254.169.254]/', 'http://2130706433/', 'http://0x7f000001/',
    'http://10.0.0.5/', 'http://192.168.1.1/', 'http://169.254.169.254/latest/meta-data/',
    'http://localhost/', 'http://[fd00::1]/', 'ftp://example.com/x',
  ]) {
    const res = await proxy(target);
    assert.equal(res.status, 400, `私网/非标准地址必须拒绝：${target}`);
  }
  assert.equal(calls.length, 0, '被拒绝的目标绝不能打到上游');

  // 302 跳到内网：每一跳都重新校验，不能靠 redirect: 'follow' 蒙混过去。
  queue.push(new Response(null, { status: 302, headers: { Location: 'http://127.0.0.1/admin' } }));
  const redirected = await proxy('https://cdn.example.com/seg.ts');
  assert.equal(redirected.status, 400);
  assert.equal(calls.length, 1, '发现内网跳转后立刻停止');
  assert.equal(calls[0].opts.redirect, 'manual');

  // 正常公网地址仍然可用，Range 继续透传。
  const ok = await worker.fetch(new Request('https://worker.example/proxy?url='
    + encodeURIComponent('https://cdn.example.com/ok.ts'), { headers: { Range: 'bytes=0-99' } }));
  assert.equal(ok.status, 200);
  assert.equal(calls.at(-1).opts.headers.Range, 'bytes=0-99');

  // 收紧私网判断不能顺手把公网 IP / 普通域名一起封掉。
  assert.equal((await proxy('https://8.8.8.8/seg.ts')).status, 200);
  assert.equal((await proxy('https://cdn.example.com/seg.ts')).status, 200);
  assert.match(workerSrc, /isPrivateHost/);
  assert.match(workerSrc, /hop === 5/);
} finally {
  globalThis.fetch = realFetch;
}

console.log('第二十五轮 BUG 修复通过：双端镜像、gqc 详情链接、下载按集取清单、SSRF 逐跳校验、缓存统计/预算/面板/服务端/同步/队列契约');
