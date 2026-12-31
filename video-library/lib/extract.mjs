import { cleanTitle, parseSiteUrl, SITES } from './sites.mjs';

const NAMED = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
};

export function decodeEntities(s) {
  return String(s || '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (_, body) => {
      if (body[0] === '#') {
        const code = body[1] === 'x' || body[1] === 'X'
          ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff
          ? String.fromCodePoint(code) : '';
      }
      return NAMED[body.toLowerCase()] ?? `&${body};`;
    });
}

export function stripTags(s) {
  return decodeEntities(String(s || '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function attr(tag, name) {
  const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag);
  return m ? decodeEntities(m[1] ?? m[2] ?? m[3] ?? '') : '';
}

function absolute(href, base) {
  try {
    return new URL(href.replace(/\\\//g, '/'), base).href;
  } catch {
    return null;
  }
}

function scripts(html) {
  return [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]);
}

// 从 `var player_aaaa = {...}` 这类赋值里取出配平的 JSON 对象。
function balancedObjectAfter(text, key) {
  const re = new RegExp(`\\b${key}\\s*=\\s*\\{`, 'g');
  let m;
  while ((m = re.exec(text))) {
    let i = m.index + m[0].length - 1;
    let depth = 0, quote = '', escaped = false;
    for (; i < text.length; i++) {
      const c = text[i];
      if (quote) {
        if (escaped) escaped = false;
        else if (c === '\\') escaped = true;
        else if (c === quote) quote = '';
      } else if (c === '"' || c === "'") quote = c;
      else if (c === '{') depth++;
      else if (c === '}') {
        depth--;
        if (depth === 0) {
          try {
            const obj = JSON.parse(text.slice(m.index + m[0].length - 1, i + 1));
            if (obj && typeof obj === 'object') return obj;
          } catch { /* 非严格 JSON，继续找下一处 */ }
          break;
        }
      }
    }
  }
  return null;
}

function collectJsonStrings(obj, out) {
  if (!obj || typeof obj !== 'object') return;
  if (Array.isArray(obj)) {
    for (const v of obj) collectJsonStrings(v, out);
    return;
  }
  for (const v of Object.values(obj)) {
    if (typeof v === 'string') out.push(v);
    else if (v && typeof v === 'object') collectJsonStrings(v, out);
  }
}

const STREAM_PATH_RE = /(?:\.m3u8|\.mp4)(?:\?[^\s"'`<>\\]*)?/i;
const BAD_MEDIA = /(?:logo|icon|loading|blank|placeholder|qrcode|ewm|avatar|default\.jpg|1x1)/i;

function cleanCandidate(token) {
  let t = token.trim().replace(/^[\s:;,]+/, '').replace(/[,;]+$/, '');
  // 无引号赋值里可能带 "url:" 前缀；从 http(s) 起点切，别让 new URL 把 "url" 当协议。
  const at = t.search(/https?:\/\//i);
  if (at > 0) t = t.slice(at);
  else if (at < 0 && /^[a-z][a-z0-9+.-]*:/i.test(t) && !/^\/\//.test(t)) return '';
  return /\.(?:m3u8|mp4)(?:\?|#|$)/i.test(t) ? t : '';
}

function mediaCandidates(text, base, out, typeHint) {
  // 先还原 JS 里转义过的斜杠，再按引号/括号/空白切词，避免从 URL 中间的冒号起半截匹配。
  const tokens = text.replace(/\\\//g, '/').split(/["'`\s<>,;()\[\]{}]/);
  for (const token of tokens) {
    const raw = cleanCandidate(token);
    if (!raw || !STREAM_PATH_RE.test(raw)) continue;
    const abs = absolute(raw, base);
    if (abs && !BAD_MEDIA.test(abs)) {
      out.push({ url: abs, type: /\.m3u8/i.test(raw) ? 'm3u8' : 'mp4', source: typeHint || '页面脚本' });
    }
  }
}

export function extractStreams(html, baseUrl) {
  const out = [];
  for (const key of ['player_aaaa', 'player_data', 'player_json', 'play_list']) {
    const obj = balancedObjectAfter(html, key);
    if (obj) {
      const strs = [];
      collectJsonStrings(obj, strs);
      for (const s of strs) mediaCandidates(s, baseUrl, out, key);
    }
  }
  for (const s of scripts(html)) mediaCandidates(s, baseUrl, out, '页面脚本');
  for (const tag of html.matchAll(/<(?:video|source)\b[^>]*>/gi)) {
    const src = attr(tag[0], 'src') || attr(tag[0], 'data-src');
    if (src && STREAM_PATH_RE.test(src)) {
      const abs = absolute(src, baseUrl);
      if (abs) out.push({ url: abs, type: /\.m3u8/i.test(src) ? 'm3u8' : 'mp4', source: 'video 标签' });
    }
  }
  const iframes = [];
  for (const tag of html.matchAll(/<iframe\b[^>]*>/gi)) {
    const src = attr(tag[0], 'src') || attr(tag[0], 'data-src');
    if (!src || /^javascript:|about:blank/i.test(src)) continue;
    const abs = absolute(src, baseUrl);
    if (abs && !iframes.some((x) => x.url === abs)) iframes.push({ url: abs, type: 'iframe', source: '播放器框架' });
  }
  const seen = new Set();
  return {
    streams: out.filter((x) => !seen.has(x.url) && seen.add(x.url)),
    iframes,
  };
}

export function extractMeta(html, baseUrl, site) {
  const cfg = SITES[site];
  const getMeta = (name) => {
    const m = new RegExp(`<meta[^>]+(?:name|property)\\s*=\\s*["']${name}["'][^>]*content\\s*=\\s*["']([^"']*)["']`, 'i')
      .exec(html) || new RegExp(`<meta[^>]+content\\s*=\\s*["']([^"']*)["'][^>]+(?:name|property)\\s*=\\s*["']${name}["']`, 'i').exec(html);
    return m ? decodeEntities(m[1]).trim() : '';
  };
  const h1 = /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(html);
  let title = stripTags(h1 ? h1[1] : '') || getMeta('og:title') || stripTags(/<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]);
  // 与工具箱 cleanTitle 同源：剥水印、清晰度尾巴与站名。
  title = cleanTitle(title);

  let cover = getMeta('og:image') ? (absolute(getMeta('og:image'), baseUrl) || '') : '';
  if (!cover) {
    for (const tag of html.matchAll(/<img\b[^>]*>/gi)) {
      const t = tag[0];
      const src = attr(t, 'data-original') || attr(t, 'data-src') || attr(t, 'src');
      if (!src || BAD_MEDIA.test(src) || !/\.(?:jpg|jpeg|png|webp)/i.test(src)) continue;
      cover = absolute(src, baseUrl) || '';
      if (cover) break;
    }
  }
  let description = getMeta('description');
  if (!description || description.length < 12) {
    const block = /(?:class|id)\s*=\s*["'][^"']*(?:desc|intro|summary|jieshao|content|detail)[^"']*["'][^>]*>([\s\S]{0,1200}?)<\/(?:div|p|span)/i.exec(html);
    if (block) description = stripTags(block[1]).slice(0, 600);
  }
  const meta = {
    year: (/\b(19\d{2}|20\d{2})\b/.exec(description) || [])[1] || '',
    category: (/(?:类型|分类)\s*[:：]\s*([^<\s,，、]{2,20})/.exec(stripTags(html.slice(0, 20000))) || [])[1] || '',
    region: (/(?:地区|国家)\s*[:：]\s*([^<\s,，、]{2,20})/.exec(stripTags(html.slice(0, 20000))) || [])[1] || '',
  };

  const episodes = [];
  const seen = new Set();
  for (const tag of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const href = attr(tag[0], 'href');
    if (!href || /^javascript:|#/i.test(href.trim())) continue;
    const abs = absolute(href, baseUrl);
    if (!abs) continue;
    const parsed = parseSiteUrl(abs);
    if (!parsed || parsed.site !== site || parsed.kind !== 'play') continue;
    if (seen.has(abs)) continue;
    seen.add(abs);
    episodes.push({
      label: stripTags(tag[2]) || attr(tag[0], 'title') || `第${parsed.ep}集`,
      href: abs,
      site: parsed.site,
      id: parsed.id,
      sid: parsed.sid,
      ep: parsed.ep,
      hex: parsed.hex,
      prefix: parsed.prefix,
      source: parsed.sid || cfg.name,
    });
  }
  episodes.sort((a, b) => (a.ep - b.ep) || (a.sid || '').localeCompare(b.sid || ''));
  return { title, cover, description, meta, episodes };
}

function anchors(html) {
  const out = [];
  for (const m of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    out.push({ tag: m[0], text: stripTags(m[2]), href: attr(m[0], 'href') });
  }
  return out;
}

export function extractDetailLinks(html, baseUrl, site) {
  const out = [];
  const seen = new Set();
  for (const a of anchors(html)) {
    if (!a.href) continue;
    const abs = absolute(a.href, baseUrl);
    if (!abs) continue;
    const parsed = parseSiteUrl(abs);
    if (parsed && parsed.site === site && parsed.kind === 'detail' && !seen.has(parsed.canonical)) {
      seen.add(parsed.canonical);
      out.push({ url: parsed.canonical, title: a.text || attr(a.tag, 'title') });
    }
  }
  return out;
}

export function extractNextPage(html, baseUrl, site) {
  for (const a of anchors(html)) {
    if (!/下一页|下页|next/i.test(a.text) || !a.href) continue;
    const abs = absolute(a.href, baseUrl);
    const parsed = abs && parseSiteUrl(abs);
    if (parsed && parsed.site === site && parsed.kind === 'list') return abs;
  }
  return null;
}
