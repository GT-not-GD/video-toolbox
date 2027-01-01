import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { startMockUpstream } from './mock-upstream.mjs';
import { buildListUrl, parseCatalog, GQC_ORIGIN } from '../pages/catalog.js';
import { extractMeta, extractStreams } from '../lib/extract.mjs';
import { rewritePlaylist, proxyUrl } from '../lib/playlist.mjs';

// Pages 版主链路：内置频道 URL → 代理取列表 → 卡片 → 详情预览 → 选集 → 播放地址 → m3u8 改写。
// 用本地假上游代替 CORS 代理，其余模块与线上完全一致。
const upstream = await startMockUpstream();
const port = upstream.address().port;
const parser = new (new JSDOM().window.DOMParser)();
const mock = (url) => url.replace(GQC_ORIGIN, `http://127.0.0.1:${port}`);

async function viaProxy(url) {
  const res = await fetch(mock(url));
  assert.equal(res.status, 200, `假上游没有 ${url}`);
  return res.text();
}

try {
  const listUrl = buildListUrl();
  assert.equal(listUrl, `${GQC_ORIGIN}/vodshow/dongman--hits---------.html`);
  const listHtml = await viaProxy(listUrl);
  const catalog = parseCatalog(listHtml, listUrl, parser);
  assert.equal(catalog.cards.length, 2);
  assert.equal(catalog.cards[0].title, '测试深海');
  assert.equal(catalog.cards[0].cover, `${GQC_ORIGIN}/cover/7.jpg`);
  assert.equal(catalog.pager.next, `${GQC_ORIGIN}/vodshow/dongman--hits------2---.html`);
  assert.ok(catalog.filters.channel.some((x) => x.value === 'dianying'));

  const detailUrl = catalog.cards[0].href;
  const detailHtml = await viaProxy(detailUrl);
  const meta = extractMeta(detailHtml, detailUrl, 'gqc');
  assert.equal(meta.title, '测试深海');
  assert.equal(meta.episodes.length, 2, '相关推荐里别部剧的播放链接不算本片选集');
  assert.equal(meta.episodes[0].href, `${GQC_ORIGIN}/bofang/7-1-1.html`);
  assert.ok(meta.episodes.every((e) => e.id === '7'), '选集只保留本片 id');

  const epUrl = meta.episodes[0].href;
  const playHtml = await viaProxy(epUrl);
  const found = extractStreams(playHtml, epUrl);
  assert.equal(found.streams.length, 1);
  const stream = found.streams[0];
  assert.equal(stream.type, 'm3u8');

  const playlist = await viaProxy(stream.url);
  assert.match(playlist, /#EXTM3U/);
  const rewritten = rewritePlaylist(playlist, stream.url, epUrl);
  assert.match(rewritten, /URI="\/api\/stream\?url=/);
  assert.ok(rewritten.split('\n').some((l) => l.startsWith('/api/stream') && l.includes('seg1')));
  assert.match(proxyUrl(`${GQC_ORIGIN}/cover/7.jpg`, epUrl), /^\/api\/stream\?url=/);

  console.log('Pages 内置目录链路通过：频道列表 → 卡片 → 详情预览 → 选集 → 播放地址 → m3u8 改写');
} finally {
  upstream.close();
}
