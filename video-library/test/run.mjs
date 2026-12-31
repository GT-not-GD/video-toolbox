import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { cleanTitle, makeKey, detectSite, parseSiteUrl, buildPlayUrl, buildDetailUrl, SITES } from '../lib/sites.mjs';
import { extractMeta, extractStreams, extractDetailLinks, extractNextPage, decodeEntities, stripTags } from '../lib/extract.mjs';
import { Store } from '../lib/store.mjs';
import { rewritePlaylist, proxyUrl } from '../lib/playlist.mjs';

test('站点识别与链接解析', () => {
  assert.equal(detectSite('https://gqc2.top/neirong/123.html'), 'gqc');
  assert.equal(detectSite('ncat9.app'), 'ncat');
  assert.equal(detectSite('didahd.cc'), 'didahd');
  assert.equal(detectSite('kingtv.vip'), 'dyrs');
  assert.equal(detectSite('example.com'), null);
  assert.deepEqual(
    { site: parseSiteUrl('https://ncat.com/detail/42.html').site, id: parseSiteUrl('https://ncat.com/detail/42.html').id },
    { site: 'ncat', id: '42' });
  const gqc = parseSiteUrl('https://gqc2.top/bofang/7-2-13.html');
  assert.equal(gqc.kind, 'play');
  assert.equal(gqc.ep, 13);
  assert.equal(gqc.sid, '2');
  const dyrs = parseSiteUrl('https://dyrs.me/tv/65b1c2d3e4f5a6b7c8d9e0f1-88.html');
  assert.equal(dyrs.hex, '65b1c2d3e4f5a6b7c8d9e0f1');
  assert.equal(dyrs.prefix, 'tv');
  assert.equal(dyrs.id, '88');
  assert.equal(parseSiteUrl('https://dyrs.me/dianying.html?page=2').kind, 'list');
  assert.equal(parseSiteUrl('javascript:alert(1)'), null);
  assert.equal(parseSiteUrl('https://gqc2.top/'), null);
});

test('播放/详情链接拼装', () => {
  assert.equal(buildPlayUrl('gqc', 'https://gqc2.top', '7', 3, '2'), 'https://gqc2.top/bofang/7-2-3.html');
  assert.equal(buildPlayUrl('ncat', 'https://ncat.com', '42', 5), 'https://ncat.com/play/42-1-5.html');
  assert.equal(buildPlayUrl('dyrs', 'https://dyrs.me', '88', 3, '', { hex: 'a'.repeat(24), prefix: 'movie' }),
    `https://dyrs.me/movie/${'a'.repeat(24)}/3.html?p=2`);
  assert.equal(buildDetailUrl('didahd', 'https://didahd.cc', '9'), 'https://didahd.cc/detail/9.html');
  assert.equal(buildPlayUrl('dyrs', 'https://dyrs.me', '88', 1), null);
});

test('片名归一化与去重键', () => {
  assert.equal(cleanTitle('光阴的故事 - 合集 - 嘀嗒影视'), '光阴的故事');
  assert.equal(cleanTitle('𝐍𝐂𝐀𝐓 可可影视-kekys.com 深海'), '深海');
  assert.equal(cleanTitle('非法英雄-动漫全集-未删减高清在线免费观看-电影人生'), '非法英雄');
  assert.equal(makeKey('ＡＢＣ 第一季！'), 'abc第一季');
  assert.equal(makeKey('深海'), makeKey('深海 第1集'));
  assert.equal(Object.keys(SITES).length, 4);
});

test('HTML 实体与标签清理', () => {
  assert.equal(decodeEntities('A&amp;B&#x4e2d;&#25991;'), 'A&B中文');
  assert.equal(stripTags('<span class="x">片&nbsp;名</span>'), '片 名');
});

const DETAIL_HTML = `<!doctype html><html><head>
<title>深海回响 - 高清免费在线观看 - 网飞猫</title>
<meta name="description" content="2024年，一部关于深海的剧情片。类型:剧情 地区:中国大陆">
<meta property="og:image" content="/cover/deep.jpg">
</head><body>
<h1>深海回响</h1>
<div class="detail-desc">探索深海的秘密，2024年上映。</div>
<div id="playlist">
<a href="/play/42-1-1.html" title="第1集">第1集</a>
<a href="/play/42-1-2.html">第2集</a>
<a href="/play/42-2-1.html">备线第1集</a>
<a href="/detail/42.html">详情</a>
</div>
</body></html>`;

test('详情页元数据与选集提取', () => {
  const m = extractMeta(DETAIL_HTML, 'https://ncat.com/detail/42.html', 'ncat');
  assert.equal(m.title, '深海回响');
  assert.equal(m.cover, 'https://ncat.com/cover/deep.jpg');
  assert.equal(m.episodes.length, 3);
  assert.equal(m.episodes[0].ep, 1);
  assert.equal(m.episodes[0].href, 'https://ncat.com/play/42-1-1.html');
  assert.equal(m.episodes[1].href, 'https://ncat.com/play/42-2-1.html');
  assert.equal(m.episodes[2].href, 'https://ncat.com/play/42-1-2.html');
  assert.equal(m.meta.year, '2024');
});

const PLAY_HTML = `<!doctype html><html><body>
<script>var player_aaaa={"url":"https:\\/\\/cdn.example.com\\/hls\\/1.m3u8","from":"ncat","encrypt":1};</script>
<script>var player_aaaa = { 'url': '/backup/2.mp4' };</script>
<iframe src="//play.example.net/embed/42"></iframe>
<video src="/static/trailer.mp4"></video>
</body></html>`;

test('播放地址与 iframe 提取', () => {
  const out = extractStreams(PLAY_HTML, 'https://ncat.com/play/42-1-1.html');
  assert.ok(out.streams.some((s) => s.url === 'https://cdn.example.com/hls/1.m3u8' && s.type === 'm3u8'));
  assert.ok(out.streams.some((s) => s.url === 'https://ncat.com/backup/2.mp4' && s.type === 'mp4'));
  assert.ok(out.streams.some((s) => s.url === 'https://ncat.com/static/trailer.mp4'));
  assert.equal(out.iframes[0].url, 'https://play.example.net/embed/42');
  assert.equal(out.streams.length, new Set(out.streams.map((s) => s.url)).size);
});

const LIST_HTML = `<div>
<a href="/detail/1.html"><img data-original="/img/1.jpg">片一</a>
<a href="https://ncat.com/detail/2.html">片二</a>
<a href="/detail/1.html">重复</a>
<a href="/show/2.html">下一页</a>
</div>`;

test('列表页详情链接与翻页', () => {
  const links = extractDetailLinks(LIST_HTML, 'https://ncat.com/show/1.html', 'ncat');
  assert.equal(links.length, 2);
  assert.equal(links[0].url, 'https://ncat.com/detail/1.html');
  assert.equal(extractNextPage(LIST_HTML, 'https://ncat.com/show/1.html', 'ncat'), 'https://ncat.com/show/2.html');
});

test('Store 去重、合并、黑名单、进度与持久化', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vtb-store-'));
  const file = path.join(dir, 'library.json');
  const store = new Store(file);
  await store.load();
  const ep = (n) => ({ label: `第${n}集`, href: `https://ncat.com/play/42-1-${n}.html`, ep: n, sid: '1', source: '1' });
  const a = store.upsert({ site: 'ncat', siteId: '42', title: '深海回响', origin: 'https://ncat.com',
    detailUrl: 'https://ncat.com/detail/42.html', episodes: [ep(1)] });
  assert.equal(a.reason, 'created');
  const b = store.upsert({ site: 'ncat', siteId: '42', title: '深海回响', origin: 'https://ncat.com',
    detailUrl: 'https://ncat.com/detail/42.html', episodes: [ep(1), ep(2)] });
  assert.equal(b.reason, 'merged');
  assert.equal(b.item.episodes.length, 2);
  assert.equal(store.data.items.length, 1);
  const c = store.upsert({ site: 'gqc', siteId: '7', title: '深海回响 第1集', origin: 'https://gqc2.top', detailUrl: 'x', episodes: [] });
  assert.equal(c.reason, 'merged'); // 归一化片名命中同一部
  assert.equal(store.data.items.length, 1);
  store.patch(a.item.id, { status: 'watching', rating: 4, favorite: true, tags: ['剧情'], notes: '不错' });
  store.progress(a.item.id, { ep: 2, pos: 123, dur: 2400 });
  assert.equal(store.get(a.item.id).progress.pos, 123);
  assert.equal(store.get(a.item.id).rating, 4);
  assert.ok(store.blacklistAdd('不想看的片'));
  assert.equal(store.upsert({ site: 'ncat', siteId: '9', title: '不想看的片', origin: 'x', detailUrl: 'x', episodes: [] }).reason, 'blacklisted');
  const snapshot = JSON.stringify(store.data);
  await store.write();
  const again = new Store(file);
  await again.load();
  assert.equal(JSON.stringify(again.data), snapshot);
  assert.equal(again.list().length, 1);
  again.restore(JSON.parse(snapshot));
  assert.equal(again.data.items.length, 1);
  assert.equal(again.remove(a.item.id), true);
  assert.equal(again.data.items.length, 0);
  await fs.rm(dir, { recursive: true, force: true });
});

test('HLS 播放列表改写为本地代理地址', () => {
  const text = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-KEY:METHOD=AES-128,URI="key.key"
#EXTINF:10.0,
seg1.ts
#EXTINF:10.0,
https://cdn.other.net/seg2.ts
#EXT-X-ENDLIST`;
  const out = rewritePlaylist(text, 'https://cdn.example.com/hls/index.m3u8', 'https://ncat.com/');
  assert.match(out, /URI="\/api\/stream\?url=/);
  assert.match(out, /cdn\.example\.com%2Fhls%2Fkey\.key/);
  assert.match(out, /cdn\.example\.com%2Fhls%2Fseg1\.ts/);
  assert.match(out, /cdn\.other\.net%2Fseg2\.ts/);
  assert.ok(!out.split('\n').some((l) => l === 'seg1.ts' || l === 'https://cdn.other.net/seg2.ts'));
  assert.match(proxyUrl('https://x.com/a.ts'), /^\/api\/stream\?url=/);
});

test('默认拒绝内网目标（SSRF 边界）', async () => {
  const { assertPublicUrl } = await import('../lib/fetch.mjs');
  delete process.env.VTB_ALLOW_PRIVATE;
  await assert.rejects(() => assertPublicUrl('http://127.0.0.1:8787/api/items'), /目标地址不可访问/);
  await assert.rejects(() => assertPublicUrl('ftp://example.com/x'), /仅支持 http\/https/);
  await assert.rejects(() => assertPublicUrl('not a url'), /URL 无效/);
});
