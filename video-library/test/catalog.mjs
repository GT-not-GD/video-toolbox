import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { buildListUrl, parseListPath, parseCatalog, parseCards, parsePager, parseFilters, DEFAULT_CATALOG, SEG } from '../pages/catalog.js';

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

// 列表页懒加载封面：地址在 <a> 的 data-original、style 背景图、<img data-src> 上，
// 不是 <img src>。只扫 <img src> 会整页显示「无封面」。
const LAZY = `<!doctype html><html><body><ul>
<li class="stui-vodlist__box">
  <a class="stui-vodlist__thumb lazyload" href="/neirong/9001.html" title="懒加载甲" data-original="//cdn.example.com/a.jpg"></a>
  <h4><a href="/neirong/9001.html" title="懒加载甲">懒加载甲</a></h4>
</li>
<li class="stui-vodlist__box">
  <a class="stui-vodlist__thumb" href="/neirong/9002.html" title="背景图乙" style="background-image:url(/upload/b.jpg)"></a>
  <h4><a href="/neirong/9002.html" title="背景图乙">背景图乙</a></h4>
</li>
<li class="stui-vodlist__box">
  <a class="stui-vodlist__thumb" href="/neirong/9003.html" title="占位跳过丙" data-src="https://cdn.example.com/loading.gif"></a>
  <img data-src="https://cdn.example.com/c.jpg" alt="占位跳过丙">
  <h4><a href="/neirong/9003.html" title="占位跳过丙">占位跳过丙</a></h4>
</li>
</ul></body></html>`;
const lazy = parseCatalog(LAZY, BASE, parser);
assert.equal(lazy.cards.length, 3);
assert.equal(lazy.cards.find((x) => x.siteId === '9001').cover, 'https://cdn.example.com/a.jpg');
assert.equal(lazy.cards.find((x) => x.siteId === '9002').cover, 'https://gqc2.top/upload/b.jpg');
assert.equal(lazy.cards.find((x) => x.siteId === '9003').cover, 'https://cdn.example.com/c.jpg');
assert.ok(lazy.cards.every((x) => x.cover && !x.cover.includes('loading.gif')));

// 封面在独立 CDN 上时，data-original 可能只是 /upload/… 相对路径：
// 从页面里「已加载 src 含同一路径」的 img 现场学资源域。
const CDN = `<!doctype html><html><body>
<img src="https://2.000163.xyz/upload/vod/20200725-1/4f2891b00091245eb0b8c8327d530952.jpg" data-original="/upload/vod/20200725-1/4f2891b00091245eb0b8c8327d530952.jpg" alt="提示">
<ul><li class="stui-vodlist__box">
  <a class="stui-vodlist__thumb lazyload" href="/neirong/9004.html" title="相对路径丁" data-original="/upload/vod/x.jpg"></a>
  <h4><a href="/neirong/9004.html" title="相对路径丁">相对路径丁</a></h4>
</li></ul></body></html>`;
const cdn = parseCatalog(CDN, BASE, parser);
assert.equal(cdn.cards.length, 1);
assert.equal(cdn.cards[0].cover, 'https://2.000163.xyz/upload/vod/x.jpg');

const empty = parseCatalog('<html><body><p>没有内容</p></body></html>', BASE, parser);
assert.equal(empty.cards.length, 0);
assert.equal(empty.pager.current, 1);
console.log('内置目录通过：12 段 URL 拼装、卡片/封面/角标识别、懒加载封面、CDN 资源域识别、分页与筛选链接解析');


// ── 第二十五轮 BUG-05 / 06 / 15 防回归 ────────────────────────────────────
// 片名自带年份 / HD / 第N次… 不应被角标正则误过滤（宽松正则只用于 pickBadge）。
{
  const html = `<!doctype html><html><body><ul>
  ${CARD('777001', '2024 HD 第100次告白', '更新至12集', '主演甲')}
  ${CARD('777002', 'HD重制版', 'HD', '主演乙')}
  </ul></body></html>`;
  const cards = parseCards(parser.parseFromString(html, 'text/html'), BASE);
  assert.equal(cards.length, 2);
  assert.equal(cards[0].title, '2024 HD 第100次告白');
  assert.equal(cards[1].title, 'HD重制版');
  assert.ok(cards[0].title.includes('2024'), '片名里的年份不能导致整卡被丢弃');
}

// 混合筛选链接：一条 /vodshow/ 链接带五个字段，标签只能登记到真正变化的那个字段。
{
  const base = buildListUrl({ ...DEFAULT_CATALOG, page: 3 });
  const html = `<!doctype html><html><body><nav>
  <a href="/vodshow/dongman-%E6%97%A5%E6%9C%AC-hits---------.html">日本</a>
  <a href="/vodshow/dongman--time---------.html">按时间</a>
  <a href="/vodshow/dianying-----------.html">电影</a>
  <a href="/vodshow/dongman---%E7%A7%91%E5%B9%BB--------.html">科幻</a>
  <a href="/vodshow/dongman--hits---------2026.html">2026</a>
  </nav></body></html>`;
  const doc = parser.parseFromString(html, 'text/html');
  const f = parseFilters(doc, base);
  const label = (k, v) => f[k].find((x) => x.value === v)?.label;
  assert.equal(label('region', '日本'), '日本');
  assert.equal(label('type', '科幻'), '科幻');
  assert.equal(label('year', '2026'), '2026');
  assert.equal(label('sort', 'time'), '按时间');
  assert.equal(label('channel', 'dianying'), '电影');
  for (const key of ['channel', 'sort', 'type', 'year']) {
    assert.ok(f[key].every((x) => x.label !== '日本') || key === 'region',
      `地区标签「日本」不该串到 ${key}`);
  }
  assert.ok(!f.sort.some((x) => x.label === '科幻'), '类型标签不该串到 sort');
  assert.ok(!f.year.some((x) => x.label === '电影'), '频道标签不该串到 year');
}

// 正文里的「评分 9/10」「更新 2026/12」不能污染分页容器里的「第 2 页 / 共 15 页」。
{
  const html = `<!doctype html><html><body>
  <p>评分 9/10 · 更新 2026/12 · 第 12 集 / 24 集</p>
  <div class="stui-page"><a href="/vodshow/dongman--hits------3---.html">下页</a><span>第 2 页 / 共 15 页</span></div>
  </body></html>`;
  const page = parsePager(parser.parseFromString(html, 'text/html'), BASE);
  assert.equal(page.current, 2);
  assert.equal(page.totalPages, 15);
  const noPager = parsePager(parser.parseFromString(
    '<!doctype html><html><body><p>评分 9/10 · 更新 2026/12</p></body></html>', 'text/html'), BASE);
  assert.equal(noPager.current, 1, '正文数字不能冒充当前页');
  assert.equal(noPager.totalPages, 0);
}
