// 共青春影院内置频道目录：URL 参数拼装 + 列表页解析。
// 卡片识别沿用 video-toolbox.user.js 模块 H 的思路：不认死类名，从详情锚点向上爬到「只含一个影片编号」的容器。

export const GQC_ORIGIN = 'https://gqc2.top';
const FIELDS = 12;
export const SEG = { channel: 0, region: 1, sort: 2, type: 3, page: 8, year: 11 };

export const DEFAULT_CATALOG = Object.freeze({
  channel: 'dongman', sort: 'hits', region: '', type: '', year: '', page: 1,
});

const CANONICAL = {
  channel: [{ value: 'dongman', label: '动漫' }, { value: 'dianying', label: '电影' },
    { value: 'lianxuju', label: '连续剧' }, { value: 'zongyi', label: '综艺' }, { value: 'duanju', label: '短剧' }],
  sort: [{ value: 'hits', label: '按人气' }, { value: 'time', label: '按时间' }, { value: 'score', label: '按评分' }],
  region: [{ value: '', label: '全部' }],
  type: [{ value: '', label: '全部' }],
  year: [{ value: '', label: '全部' }],
};

// /vodshow/{channel}-{region}-{sort}-{type}---{page}---{year}.html → 12 段，页码在第 8 段、年代在第 11 段。
export function buildListUrl(filter = {}) {
  const f = { ...DEFAULT_CATALOG, ...filter };
  const parts = new Array(FIELDS).fill('');
  parts[SEG.channel] = f.channel;
  parts[SEG.region] = f.region;
  parts[SEG.sort] = f.sort;
  parts[SEG.type] = f.type;
  parts[SEG.year] = f.year;
  const page = Math.max(1, parseInt(f.page, 10) || 1);
  if (page > 1) parts[SEG.page] = String(page);
  return `${GQC_ORIGIN}/vodshow/${parts.map((p) => p ? encodeURIComponent(p) : '').join('-')}.html`;
}

export function parseListPath(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  const m = /^\/vodshow\/(.+)\.html$/i.exec(u.pathname);
  if (!m) return null;
  const parts = m[1].split('-');
  if (parts.length !== FIELDS) return null;
  const dec = (i) => { try { return decodeURIComponent(parts[i] || ''); } catch { return parts[i] || ''; } };
  return {
    channel: dec(SEG.channel), region: dec(SEG.region), sort: dec(SEG.sort),
    type: dec(SEG.type), year: dec(SEG.year), page: Math.max(1, parseInt(dec(SEG.page), 10) || 1),
  };
}

function detailId(href, base) {
  try {
    const u = new URL(href, base);
    if (u.origin !== new URL(base).origin) return null;
    const m = /^\/neirong\/(\d+)\.html$/i.exec(u.pathname);
    return m ? m[1] : null;
  } catch { return null; }
}

function absolute(href, base) {
  try { return new URL(String(href || '').replace(/\\\//g, '/'), base).href; } catch { return ''; }
}

function distinctIds(el, base) {
  const ids = new Set();
  for (const a of el.querySelectorAll('a[href]')) {
    const id = detailId(a.getAttribute('href'), base);
    if (id) ids.add(id);
  }
  return [...ids];
}

function climbCard(a, base) {
  let n = a;
  for (let depth = 0; depth < 8 && n.parentElement; depth++) {
    const p = n.parentElement;
    if (distinctIds(p, base).length > 1) return n;
    n = p;
  }
  return null;
}

const CARD_SEL = 'li, .stui-vodlist__box, .myui-vodlist__box, .module-item, .public-list-box, .vodlist__box';
const BAD_IMG = /(?:logo|icon|loading|blank|placeholder|qrcode|avatar|1x1)/i;
const BADGE_RE = /更新至|完结|共\d+集|全\d+集|HD|第\d+集|20\d{2}|连载|集全|已完结/i;
// 片名里可能自带年份/HD/第N次…，排除角标要精确匹配整串，不能用宽松的 BADGE_RE。
const BADGE_EXACT = /^(?:更新至.*|.*?已?完结|共\d+集|全\d+集|集全|HD|连载中?|第\d+集|20\d{2})$/i;
const BADGE_CLASS = /(?:remark|tag|note|score|hint|badge|status|pic-text|pic-tag|text-muted|jidi)/i;

// 共青春把列表封面做成懒加载：地址常挂在 <a>/<div> 的 data-original 或
// background-image 上，而不是 <img src>。只扫 <img> 会得到整页「无封面」。
const LAZY_ATTRS = ['data-original', 'data-src', 'data-lazy-src', 'data-echo', 'data-url', 'src', 'srcset'];
const STYLE_URL = /url\(\s*(['"]?)([^'")]+)\1\s*\)/i;

function coverFrom(raw, base, imageOrigin = '') {
  const t = String(raw || '').trim();
  if (!t || /^data:/i.test(t) || BAD_IMG.test(t)) return '';
  // 站内相对路径常常属于封面 CDN（详情页 og:image 在 2.000163.xyz 之类），
  // 现场从「已加载 src + data-original 路径」学到资源域，拼到同一个域上。
  const abs = t.startsWith('//') ? `https:${t}`
    : (/^\/[^/]/.test(t) && imageOrigin ? imageOrigin + t : absolute(t, base));
  return abs && /^https?:/.test(abs) ? abs : '';
}

// 现场学封面资源域：同一张 img 的 src 带着 data-original 的相对路径时，src 的域就是 CDN。
function learnImageOrigin(doc) {
  for (const img of doc.querySelectorAll('img[src][data-original], img[src][data-src]')) {
    const path = (img.getAttribute('data-original') || img.getAttribute('data-src') || '').trim();
    const src = (img.getAttribute('src') || '').trim();
    if (!/^\/[^/]/.test(path) || !src.includes(path)) continue;
    try {
      const u = new URL(src, GQC_ORIGIN);
      if (/^https?:$/.test(u.protocol)) return u.origin;
    } catch { /* 忽略坏地址 */ }
  }
  return '';
}

function pickCover(el, base, imageOrigin = '') {
  for (const n of [el, ...el.querySelectorAll('*')]) {
    if (!n.getAttribute) continue;
    for (const attr of LAZY_ATTRS) {
      const raw = n.getAttribute(attr);
      if (!raw) continue;
      const candidate = attr === 'srcset' ? raw.split(',')[0].trim().split(/\s+/)[0] : raw;
      const abs = coverFrom(candidate, base, imageOrigin);
      if (abs) return abs;
    }
    const m = STYLE_URL.exec(n.getAttribute('style') || '');
    if (m) {
      const abs = coverFrom(m[2], base, imageOrigin);
      if (abs) return abs;
    }
  }
  return '';
}

function pickTitle(el, base) {
  const anchors = [...el.querySelectorAll('a[href]')].filter((a) => detailId(a.getAttribute('href'), base));
  const named = anchors.find((a) => {
    const t = (a.getAttribute('title') || '').trim();
    return t && !BADGE_EXACT.test(t);
  });
  if (named) return named.getAttribute('title').trim();
  const img = el.querySelector('img[alt]');
  if (img && img.getAttribute('alt').trim() && !BAD_IMG.test(img.getAttribute('alt'))) return img.getAttribute('alt').trim();
  const titled = el.querySelector('[class*="title"], h3, h4, [class*="name"]');
  if (titled && titled.textContent.trim()) return titled.textContent.trim().slice(0, 80);
  const plain = anchors.find((a) => {
    const t = (a.textContent || '').replace(/\s+/g, ' ').trim();
    return t && !BADGE_EXACT.test(t) && t.length <= 80;
  });
  return plain ? plain.textContent.replace(/\s+/g, ' ').trim() : '';
}

function pickBadge(el) {
  const nodes = [...el.querySelectorAll('*')].filter((n) => n.children.length === 0 || n.tagName === 'A');
  for (const n of nodes) {
    const t = (n.textContent || '').replace(/\s+/g, ' ').trim();
    if (!t || t.length > 40) continue;
    if ((BADGE_CLASS.test(n.className || '') || n.tagName === 'A') && BADGE_RE.test(t)) return t;
  }
  return '';
}

function cardFrom(el, id, href, base, imageOrigin = '') {
  const title = pickTitle(el, base);
  if (!title) return null;
  const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
  const badge = pickBadge(el);
  let note = text.replace(title, '').replace(badge, '').replace(/\s+/g, ' ').trim();
  note = note.slice(0, 90);
  return {
    site: 'gqc', siteId: id, href, title, cover: pickCover(el, base, imageOrigin),
    badge, note, origin: GQC_ORIGIN,
  };
}

export function parseCards(doc, base) {
  const best = new Map();
  const imageOrigin = learnImageOrigin(doc);
  for (const a of doc.querySelectorAll('a[href]')) {
    const href = absolute(a.getAttribute('href'), base);
    const id = detailId(a.getAttribute('href'), base);
    if (!id || !href) continue;
    const candidates = [a.closest(CARD_SEL), climbCard(a, base), a];
    for (const el of candidates) {
      if (!el || el.closest('header,nav,footer')) continue;
      const ids = distinctIds(el, base);
      if (ids.length !== 1 || ids[0] !== id) continue;
      const card = cardFrom(el, id, href, base, imageOrigin);
      if (!card) continue;
      const score = (card.cover ? 4 : 0) + (card.badge ? 2 : 0) + Math.min(card.note.length / 30, 2);
      const prev = best.get(id);
      if (!prev || score > prev.score) best.set(id, { score, card });
    }
  }
  return [...best.values()].map((x) => x.card).filter((x) => x.title);
}

export function parsePager(doc, base) {
  const anchors = [...doc.querySelectorAll('a[href]')];
  const textOf = (a) => (a.textContent || '').replace(/\s+/g, '').trim();
  const find = (label) => {
    const a = anchors.find((x) => textOf(x) === label);
    if (!a) return null;
    const href = absolute(a.getAttribute('href'), base);
    return href && /\/vodshow\//.test(href) ? href : null;
  };
  const body = (doc.body?.textContent || '').replace(/\s+/g, ' ');
  const counted = /当前第\s*(\d+)\s*页[，,]\s*共\s*(\d+)\s*个影片/.exec(body);
  // 页码优先从分页容器里读；整页文本里的「评分 9/10」「更新 2026/12」不能污染 current/totalPages。
  const BAD_RATIO_CTX = /(?:评分|得分|更新|日期|[集话]\s*\d+\s*\/)/i;
  const ratioFrom = (text) => {
    for (const m of String(text || '').matchAll(/(\d+)\s*\/\s*(\d+)/g)) {
      const cur = Number(m[1]), total = Number(m[2]);
      if (!(cur >= 1 && cur <= total && total <= 100000)) continue;
      if (BAD_RATIO_CTX.test(String(text).slice(Math.max(0, m.index - 12), m.index))) continue;
      return { current: cur, totalPages: total };
    }
    return null;
  };
  const pagerText = [...doc.querySelectorAll('[class*="page"], [id*="page"], .pagination')]
    .map((n) => (n.textContent || '').replace(/\s+/g, ' ')).join(' ');
  const cnPage = /第\s*(\d+)\s*页\s*[\/,，]*\s*共\s*(\d+)\s*页/.exec(pagerText) || /第\s*(\d+)\s*页\s*[\/,，]*\s*共\s*(\d+)\s*页/.exec(body);
  const ratio = (cnPage ? { current: Number(cnPage[1]), totalPages: Number(cnPage[2]) } : null)
    || (pagerText ? ratioFrom(pagerText) : null) || ratioFrom(body);
  const fromUrl = parseListPath(base);
  return {
    next: find('下页') || find('下一页'),
    prev: find('上页') || find('上一页'),
    current: (counted && Number(counted[1])) || (ratio && ratio.current) || fromUrl?.page || 1,
    totalPages: (ratio && ratio.totalPages) || 0,
    totalItems: (counted && Number(counted[2])) || 0,
  };
}

export function parseFilters(doc, base) {
  const out = { channel: [], region: [], sort: [], type: [], year: [] };
  const seen = Object.fromEntries(Object.keys(out).map((k) => [k, new Set()]));
  const keys = Object.keys(out);
  const baseParsed = parseListPath(base);
  for (const a of doc.querySelectorAll('a[href]')) {
    const href = absolute(a.getAttribute('href'), base);
    if (!href || !/\/vodshow\//.test(href)) continue;
    const parsed = parseListPath(href);
    if (!parsed) continue;
    const label = (a.textContent || '').replace(/\s+/g, ' ').trim();
    if (!label || label.length > 20) continue;
    // 一条 /vodshow/ 链接同时带五个字段；只给「相对当前页真的变了的字段」登记标签，
    // 否则「日本」这类地区文字会被写进 channel/sort/type/year 的标签，下拉选项全串台。
    if (!baseParsed) continue;
    const changed = keys.filter((k) => String(parsed[k] || '') !== String(baseParsed[k] || ''));
    if (!changed.length) continue;
    for (const key of changed) {
      const value = parsed[key];
      if (!value || seen[key].has(value)) continue;
      const canon = (CANONICAL[key] || []).find((x) => x.value === value);
      const sortLabel = key === 'sort' && { hits: '按人气', time: '按时间', score: '按评分' }[value];
      seen[key].add(value);
      // 多字段一起变的链接文字只属于其中一个字段，用规范名或值本身兜底，绝不借来当别的字段标签。
      out[key].push({ value, label: canon?.label || sortLabel || (changed.length === 1 ? label : value) });
    }
  }
  for (const key of Object.keys(out)) {
    const known = new Set(out[key].map((x) => x.value));
    for (const opt of CANONICAL[key]) if (opt.value && !known.has(opt.value)) out[key].push(opt);
    if (key === 'year') out[key].sort((a, b) => (b.value || '9999').localeCompare(a.value || '9999'));
    if (['region', 'type', 'year'].includes(key)) out[key].unshift({ value: '', label: '全部' });
  }
  return out;
}

export function parseCatalog(html, base = buildListUrl(), parser = new DOMParser()) {
  const doc = parser.parseFromString(html, 'text/html');
  return {
    cards: parseCards(doc, base),
    pager: parsePager(doc, base),
    filters: parseFilters(doc, base),
  };
}
