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
  if (!obj || typeof obj !== 'object') {
    if (typeof obj === 'string') out.push(obj); // 数组里的字符串也要收，播放列表常是数组
    return;
  }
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
  const tokens = text.replace(/\\\//g, '/').split(/["'`\s<>,;()\[\]{}#$]/);
  for (const token of tokens) {
    const raw = cleanCandidate(token);
    if (!raw || !STREAM_PATH_RE.test(raw)) continue;
    const abs = absolute(raw, base);
    if (abs && !BAD_MEDIA.test(abs)) {
      out.push({ url: abs, type: /\.m3u8/i.test(raw) ? 'm3u8' : 'mp4', source: typeHint || '页面脚本' });
    }
  }
}

// 播放器配置里 url/link 才是「本页这一集」的地址；播放列表里的地址属于整部剧，不能当本集线路。
const PLAYER_KEYS = ['player_aaaa', 'player_data', 'player_json'];
const PLAYLIST_KEYS = ['play_list', 'player_list', 'vod_play_list'];
const CURRENT_FIELDS = ['url', 'link', 'playurl', 'video_url', 'videoUrl', 'src'];
const NEXT_FIELDS = ['jump', 'link_next', 'url_next', 'next'];
const MEDIA_PARAMS = /^(?:url|playurl|vurl|link|src|m3u8|video)$/i;

// 播放器常把本集地址藏在 iframe 的 url= 参数里（如 ec.php?…&url=https://…/index.m3u8）。
// URLSearchParams 会解掉一层编码；再兼容一次整体编码的地址。
function queryMedia(raw, base, out, hint = '本集播放器') {
  let text = String(raw || '').replace(/\\\//g, '/');
  if (/%3a%2f%2f/i.test(text) && !/https?:\/\//i.test(text)) {
    try { text = decodeURIComponent(text); } catch (_) { /* 原样继续 */ }
  }
  let u;
  try { u = new URL(text, base); } catch (_) { return; }
  if (!/^https?:$/i.test(u.protocol)) return;
  for (const [key, value] of u.searchParams) {
    if (!MEDIA_PARAMS.test(key)) continue;
    let val = value;
    if (!/https?:\/\//i.test(val) && /%3a%2f%2f/i.test(val)) {
      try { val = decodeURIComponent(val); } catch (_) { /* 原样继续 */ }
    }
    mediaCandidates(val, base, out, hint);
  }
  // 只有地址本身就是媒体文件才收；ec.php?url=… 这类播放器壳不能当播放地址。
  if (/\.(?:m3u8|mp4)(?:[?#]|$)/i.test(u.pathname)) mediaCandidates(u.href, base, out, hint);
  return u;
}

// MacCMS 的播放列表是「第01集$地址#第02集$地址」，多条线路用 $$$ 分隔；模板也常把它
// 直接写成普通 <script> 里的字符串或 [{name,url}] 数组。没有集号标签时，顺序号就是
// nid（当前来源内第几集），照样能按集号定位。
function playlistEntries(strs, base, requireList = false) {
  const out = [];
  const seen = new Set();
  let pos = 0;
  const isMedia = (url) => {
    try { return /\.(?:m3u8|mp4)$/i.test(new URL(url).pathname); } catch { return false; }
  };
  const mediaOf = (part) => {
    const at = part.indexOf('$');
    const rest = (at >= 0 ? part.slice(at + 1) : part).trim();
    const list = [];
    mediaCandidates(rest, base, list, '播放列表');
    if (!list.length) queryMedia(rest, base, list, '播放列表');
    return list.filter((x) => isMedia(x.url));
  };
  for (const raw of strs) {
    for (const block of String(raw).replace(/\\\//g, '/').split(/\${3}/)) {
      const parts = block.split(/[#\r\n]+/);
      // 普通脚本必须长得像一份播放列表（# / $$$ 分隔的多集，或写明集号），
      // 否则播放器配置里那一两条地址会被误认成「列表第 1 条」。
      if (requireList && !/\${3}/.test(String(raw)) && parts.length < 2
        && !parts.some((q) => /\d+\s*(?:集|话|期|ep)/i.test(q.split('$')[0] || ''))) continue;
      for (const part of parts) {
        // 一个片段里可能就是整份地址数组（没有「第NN集$」标签，也没有 # 分隔）：
        // 每条地址都按顺序落成一条播放列表项，顺序号即 MacCMS 的 nid。
        const hits = mediaOf(part);
        const label = part.split('$')[0] || '';
        const em = /(\d+)\s*(?:集|话|期|ep)/i.exec(label) || /^\s*(\d{1,4})\s*$/.exec(label);
        for (const hit of hits) {
          if (seen.has(hit.url)) continue;
          seen.add(hit.url);
          pos++;
          // 片段里有多条地址时，标签里的集号不足以给每条归属，一律按位置算。
          out.push({
            pos, label, ep: em && hits.length === 1 ? Number(em[1]) : pos,
            url: hit.url, type: hit.type, explicit: !!em && hits.length === 1,
          });
        }
      }
    }
  }
  return out;
}

// [{name:"第17集",url:"https://…/index.m3u8"}] 这类结构化播放列表：按 name 里的集号归属。
function namedEntries(texts, base) {
  const out = [];
  for (const text of texts) {
    for (const m of String(text).matchAll(/\{[^{}]{0,500}\}/g)) {
      let obj;
      try { obj = JSON.parse(m[0]); } catch { continue; }
      if (!obj || typeof obj !== 'object') continue;
      const name = String(obj.name ?? obj.title ?? obj.ep ?? obj.label ?? '');
      const em = /(\d+)\s*(?:集|话|期|ep)/i.exec(name) || /^\s*(\d{1,4})\s*$/.exec(name);
      const raw = obj.url ?? obj.playurl ?? obj.src ?? obj.video_url ?? obj.videoUrl;
      if (!em || typeof raw !== 'string') continue;
      const list = [];
      mediaCandidates(raw, base, list, '播放列表');
      const hit = list.find((x) => { try { return /\.(?:m3u8|mp4)$/i.test(new URL(x.url).pathname); } catch { return false; } });
      if (hit) out.push({ ep: Number(em[1]), url: hit.url, type: hit.type, explicit: true, label: name });
    }
  }
  return out;
}

export function extractStreams(html, baseUrl) {
  const out = [];
  const current = [];
  const playlist = [];
  let next = '';
  let pageEp = 0; // 播放器配置里的本集集号，用来识别桥/缓存串页
  const addPlaylist = (entries) => {
    for (const e of entries) {
      if (!playlist.some((x) => x.ep === e.ep && x.url === e.url)) playlist.push(e);
    }
  };
  const addCurrent = (list) => {
    for (const c of list) {
      if (!current.some((x) => x.url === c.url)) current.push({ ...c, source: '本集播放器', current: true });
    }
  };
  for (const key of PLAYER_KEYS) {
    const obj = balancedObjectAfter(html, key);
    if (!obj) continue;
    const strs = [];
    collectJsonStrings(obj, strs);
    for (const s of strs) mediaCandidates(s, baseUrl, out, key);
    for (const field of CURRENT_FIELDS) {
      if (typeof obj[field] !== 'string') continue;
      const list = [];
      queryMedia(obj[field], baseUrl, list);
      addCurrent(list);
      if (!next) {
        try {
          for (const [k, v] of new URL(obj[field], baseUrl).searchParams) {
            if (/^(?:jump|next|link_next)$/i.test(k) && /\/(?:bofang|play)\//i.test(v)) { next = absolute(v, baseUrl) || ''; break; }
          }
        } catch (_) { /* 不是播放器 URL */ }
      }
    }
    for (const field of NEXT_FIELDS) {
      if (!next && typeof obj[field] === 'string' && /\/(?:bofang|play)\//i.test(obj[field])) {
        next = absolute(obj[field], baseUrl) || '';
      }
    }
    if (!pageEp) {
      // MacCMS 的 link 是本集播放页，集号最可靠；nid 是「当前集数序号」（从 1 开始）。
      // nid_num 等字段可能是影片 id 或总集数，只作兜底，避免把正常页误判成串页。
      const m = typeof obj.link === 'string'
        ? /\/(?:bofang|play)\/\d+-\d+-(\d+)\.html/i.exec(obj.link) : null;
      const plausible = (v) => v != null && /^\d+$/.test(String(v)) && Number(v) > 0 && Number(v) <= 1000;
      if (m) pageEp = Number(m[1]);
      else if (plausible(obj.nid ?? obj.ep)) pageEp = Number(obj.nid ?? obj.ep);
      else if (plausible(obj.nid_num)) pageEp = Number(obj.nid_num);
    }
  }
  // 整部剧的播放列表：留作诊断，但打上 playlist 标记，客户端不拿它当本集线路。
  for (const key of PLAYLIST_KEYS) {
    const obj = balancedObjectAfter(html, key);
    if (!obj) continue;
    const strs = [], list = [];
    collectJsonStrings(obj, strs);
    for (const s of strs) mediaCandidates(s, baseUrl, list, key);
    for (const c of list) out.push({ ...c, playlist: true });
    addPlaylist(playlistEntries(strs, baseUrl));
  }
  // 播放列表往往就写在普通 <script> 里（MacCMS 模板），同样按「第NN集$地址」解析。
  const scriptTexts = scripts(html);
  addPlaylist(playlistEntries(scriptTexts, baseUrl, true));
  addPlaylist(namedEntries(scriptTexts, baseUrl));
  for (const s of scriptTexts) mediaCandidates(s, baseUrl, out, '页面脚本');
  // 已被认成播放列表条目的地址标成 playlist，绝不能再当「本集页面候选」。
  const playlistUrls = new Set(playlist.map((x) => x.url));
  for (const s of out) if (playlistUrls.has(s.url)) s.playlist = true;
  for (const tag of html.matchAll(/<(?:video|source)\b[^>]*>/gi)) {
    const src = attr(tag[0], 'src') || attr(tag[0], 'data-src');
    if (src && STREAM_PATH_RE.test(src)) {
      const abs = absolute(src, baseUrl);
      if (abs) out.push({ url: abs, type: /\.m3u8/i.test(src) ? 'm3u8' : 'mp4', source: 'video 标签', trusted: true });
    }
  }
  const iframes = [];
  for (const tag of html.matchAll(/<iframe\b[^>]*>/gi)) {
    const src = attr(tag[0], 'src') || attr(tag[0], 'data-src');
    if (!src || /^javascript:|about:blank/i.test(src)) continue;
    const abs = absolute(src, baseUrl);
    if (!abs) continue;
    const list = [];
    const u = queryMedia(abs, baseUrl, list);
    addCurrent(list);
    if (!next && u) {
      const jump = u.searchParams.get('jump') || u.searchParams.get('next') || '';
      if (/\/(?:bofang|play)\//i.test(jump)) next = absolute(jump, baseUrl) || '';
    }
    if (!iframes.some((x) => x.url === abs)) iframes.push({ url: abs, type: 'iframe', source: '播放器框架' });
  }
  // 非严格 JSON 的播放器配置：从脚本里的 url=/jump= 赋值兜底，避免退回整剧播放列表。
  if (!current.length || !next) {
    for (const s of scripts(html)) {
      if (!current.length) {
        for (const m of s.matchAll(/(?:\burl\b|\bplayurl\b|\blink\b)\s*[:=]\s*(["'])([^"']+)\1/gi)) {
          const list = [];
          queryMedia(m[2], baseUrl, list);
          addCurrent(list);
        }
      }
      if (!next) {
        for (const m of s.matchAll(/\b(?:jump|link_next|url_next|next)\b\s*[:=]\s*(["'])([^"']+)\1/gi)) {
          if (/\/(?:bofang|play)\//i.test(m[2])) { next = absolute(m[2], baseUrl) || ''; break; }
        }
      }
    }
  }
  // 合并多次解析后重排「顺序号」：无集号标签的条目统一按整份列表里的第几条归属。
  let ordinal = 0;
  for (const x of playlist) if (!x.explicit) { ordinal++; x.pos = ordinal; x.ep = ordinal; }
  const seen = new Set();
  return {
    streams: out.filter((x) => !seen.has(x.url) && seen.add(x.url)),
    iframes,
    current,
    playlist,
    pageEp,
    next,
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
  // 详情页里的「相关推荐 / 猜你喜欢」常带别部剧的播放页链接，旧版把它们也当成选集，
  // 于是别部剧的集数、线路编号会混进这部片的选集/换源列表。只认本片 id 的播放页。
  const own = parseSiteUrl(baseUrl);
  for (const tag of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const href = attr(tag[0], 'href');
    if (!href || /^javascript:|#/i.test(href.trim())) continue;
    const abs = absolute(href, baseUrl);
    if (!abs) continue;
    const parsed = parseSiteUrl(abs);
    if (!parsed || parsed.site !== site || parsed.kind !== 'play') continue;
    if (own?.kind === 'detail' && parsed.id !== own.id) continue;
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
