import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const code = await fs.readFile(path.join(ROOT, 'pages', 'sw.js'), 'utf8');
const ORIGIN = 'https://gt-not-gd.github.io';
const SCOPE = `${ORIGIN}/video-toolbox/video-library/pages/`;
const ASSET = `${SCOPE}__vtb__/asset`;

const handlers = {};
const self = {
  location: { origin: ORIGIN },
  registration: { scope: SCOPE },
  skipWaiting() {},
  clients: { claim: () => Promise.resolve() },
  addEventListener: (name, fn) => { handlers[name] = fn; },
};
const calls = [];
const fakeFetch = async (url) => {
  calls.push(url);
  if (url.includes('index.m3u8')) {
    return new Response('#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="key.key"\n#EXTINF:10,\nseg1.ts\n#EXT-X-STREAM-INF:BANDWIDTH=800000\nsub/index.m3u8\n#EXT-X-ENDLIST\n',
      { status: 200, headers: { 'Content-Type': 'application/vnd.apple.mpegurl' } });
  }
  return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200, headers: { 'Content-Type': 'video/mp2t' } });
};
const ctx = vm.createContext({ self, console, URL, URLSearchParams, TextDecoder, Response, AbortSignal, fetch: fakeFetch });
vm.runInContext(code, ctx, { filename: 'sw.js' });

async function dispatch(url) {
  let pending;
  handlers.fetch({ request: { url, headers: { get: () => null } }, respondWith: (p) => { pending = p; } });
  return pending ? await pending : null;
}

const target = 'https://cdn.example.com/hls/index.m3u8';
const res = await dispatch(`${ASSET}?url=${encodeURIComponent(target)}`);
assert.equal(res.status, 200);
assert.equal(res.headers.get('content-type'), 'application/vnd.apple.mpegurl; charset=utf-8');
const text = await res.text();
assert.match(text, /URI="https:\/\/gt-not-gd\.github\.io\/video-toolbox\/video-library\/pages\/__vtb__\/asset\?url=/);
assert.match(text, /cdn\.example\.com%2Fhls%2Fkey\.key/);
const segLine = text.split('\n').filter((l) => l.startsWith(ASSET));
assert.equal(segLine.length, 2);
assert.match(segLine[0], /cdn\.example\.com%2Fhls%2Fseg1\.ts/);
assert.match(segLine[1], /cdn\.example\.com%2Fhls%2Fsub%2Findex\.m3u8/);
assert.equal(calls[0], 'https://api.allorigins.win/raw?url=' + encodeURIComponent(target));

const custom = 'https://me.workers.dev/proxy?url={url}&referer={referer}';
const seg = await dispatch(`${ASSET}?url=${encodeURIComponent('https://cdn.example.com/hls/seg1.ts')}&tpl=${encodeURIComponent(custom)}&referer=${encodeURIComponent('https://ncat.com/')}`);
assert.equal(seg.status, 200);
assert.equal(seg.headers.get('content-type'), 'video/mp2t');
assert.deepEqual([...new Uint8Array(await seg.arrayBuffer())], [1, 2, 3, 4]);
assert.match(calls.at(-1), /^https:\/\/me\.workers\.dev\/proxy\?url=/);
assert.match(calls.at(-1), /referer=https%3A%2F%2Fncat\.com%2F/);

assert.equal((await dispatch(`${ASSET}?url=ftp%3A%2F%2Fx.com%2Fa.ts`)).status, 400);
assert.equal((await dispatch(`${ASSET}?url=&tpl=x`)).status, 400);
assert.equal((await dispatch(`${ASSET}?url=${encodeURIComponent('https://x.com/a.ts')}&tpl=http%3A%2F%2Fevil.com%2F%3Furl%3D%7Burl%7D`)).status, 400);
assert.equal(await dispatch('https://other.origin/x'), null);

// 分片缓存：第一次走上游并写入 Cache Storage，第二次直接命中，不再打上游。
const store = new Map();
ctx.caches = { open: async () => ({
  match: async (r) => store.get(r.url) || null,
  put: async (r, res) => store.set(r.url, res),
  keys: async () => [...store.keys()].map((url) => ({ url })),
  delete: async (r) => store.delete(r.url),
}) };
const segUrl = `${ASSET}?url=${encodeURIComponent('https://cdn.example.com/hls/cached.ts')}`;
const before = calls.length;
const first = await dispatch(segUrl);
assert.equal(calls.length, before + 1);
assert.deepEqual([...new Uint8Array(await first.arrayBuffer())], [1, 2, 3, 4]);
assert.equal(first.headers.get('content-length'), '4');
assert.ok(store.has(segUrl), '分片应写进缓存');
const cached = await dispatch(segUrl);
assert.equal(calls.length, before + 1, '命中缓存不能再打上游');
assert.deepEqual([...new Uint8Array(await cached.arrayBuffer())], [1, 2, 3, 4]);

console.log('Service Worker 通过：m3u8 改写、URI 属性、自定义模板与 referer、二进制透传、参数校验、跨域忽略、分片缓存命中');
