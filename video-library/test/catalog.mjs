import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { buildListUrl, parseListPath, parseCatalog, DEFAULT_CATALOG, SEG } from '../pages/catalog.js';

const DOMParser = new JSDOM().window.DOMParser;
const parser = new DOMParser();
const BASE = buildListUrl();

const CARD = (id, title, badge, actors) => `<li class="stui-vodlist__box">
  <a class="stui-vodlist__thumb lazyload" href="/neirong/${id}.html" title="${title}">
    <img class="lazyload" data-original="https://cdn.example.com/${id}.jpg" alt="${title}">
  </a>
  <div class="stui-vodlist__detail">
    <h4 class="title text-overflow"><a href="/neirong/${id}.html" title="${title}">${title}</a></h4>
    <span class="pic-tag"><a href="/neirong/${id}.html">${badge}</a></span>
    <p class="text text-overflow text-muted hidden-xs">${actors}</p>
  </div>
</li>`;

const HTML = `<!doctype html><html><head><meta charset="utf-8"><title>动漫_第1页 - 共青春影院</title></head><body>
<nav><a href="/vodshow/dianying-----------.html">电影</a>
<a href="/vodshow/dongman--time---------.html">按时间</a>
<a href="/vodshow/dongman--score---------.html">按评分</a>
<a href="/vodshow/dongman-%E5%86%85%E5%9C%B0-hits---------.html">内地</a>
<a href="/vodshow/dongman---%E7%A7%91%E5%B9%BB--------.html">科幻</a>
<a href="/vodshow/dongman--hits---------2026.html">2026</a></nav>
<div class="filters">当前第 1 页，共 36569 个影片</div>
<ul class="stui-vodlist clearfix">
  ${CARD('102611', '凡人修仙传', '2026更新至173集', '钱文青,杨天翔,杨默')}
  ${CARD('237278', '仙逆', '2023更新至196集', '内详')}
  ${CARD('200477', '斗破苍穹年番', '2022第219集', '内地动漫')}
</ul>
<div class="stui-page"><a href="/vodshow/dongman--hits------1---.html">首页</a>
<a href="/vodshow/dongman--hits------2---.html">下页</a>
<a href="/vodshow/dongman--hits------762---.html">尾页</a><span>1/762</span></div>
</body></html>`;

const out = parseCatalog(HTML, BASE, parser);

assert.equal(BASE, 'https://gqc2.top/vodshow/dongman--hits---------.html');
assert.equal(buildListUrl({ ...DEFAULT_CATALOG, page: 2 }), 'https://gqc2.top/vodshow/dongman--hits------2---.html');
assert.equal(buildListUrl({ ...DEFAULT_CATALOG, year: '2026' }), 'https://gqc2.top/vodshow/dongman--hits---------2026.html');
assert.equal(SEG.page, 8);
assert.equal(SEG.year, 11);
assert.deepEqual(parseListPath(buildListUrl({ ...DEFAULT_CATALOG, region: '内地', sort: 'time', page: 3, year: '2025' })),
  { channel: 'dongman', region: '内地', sort: 'time', type: '', year: '2025', page: 3 });
assert.equal(parseListPath('https://gqc2.top/neirong/1.html'), null);
assert.equal(parseListPath('not a url'), null);

assert.equal(out.cards.length, 3);
assert.equal(out.cards[0].title, '凡人修仙传');
assert.equal(out.cards[0].siteId, '102611');
assert.equal(out.cards[0].href, 'https://gqc2.top/neirong/102611.html');
assert.equal(out.cards[0].cover, 'https://cdn.example.com/102611.jpg');
assert.equal(out.cards[0].badge, '2026更新至173集');
assert.match(out.cards[0].note, /钱文青/);
assert.equal(out.cards[1].title, '仙逆');
assert.equal(out.cards[2].site, 'gqc');
assert.equal(new Set(out.cards.map((c) => c.siteId)).size, 3);

assert.equal(out.pager.current, 1);
assert.equal(out.pager.totalPages, 762);
assert.equal(out.pager.totalItems, 36569);
assert.equal(out.pager.next, 'https://gqc2.top/vodshow/dongman--hits------2---.html');
assert.equal(out.pager.prev, null);

const values = (k) => out.filters[k].map((x) => x.value);
assert.ok(values('channel').includes('dianying'));
assert.ok(values('channel').includes('dongman'));
assert.ok(values('sort').includes('time') && values('sort').includes('hits'));
assert.ok(values('region').includes('内地'));
assert.ok(values('type').includes('科幻'));
assert.ok(values('year').includes('2026'));
assert.equal(out.filters.sort.find((x) => x.value === 'time').label, '按时间');

const empty = parseCatalog('<html><body><p>没有内容</p></body></html>', BASE, parser);
assert.equal(empty.cards.length, 0);
assert.equal(empty.pager.current, 1);
console.log('内置目录通过：12 段 URL 拼装、卡片/封面/角标识别、分页与筛选链接解析');
