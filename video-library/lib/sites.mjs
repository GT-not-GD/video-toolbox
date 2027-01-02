// 两站 URL 规则与片名归一化，与 video-toolbox.user.js 模块 G/P 保持一致。

const MAX_TITLE = 200;
const MAX_KEY = 100;

export function cleanTitle(raw) {
  let t = String(raw == null ? '' : raw).replace(/[\u{1D400}-\u{1D7FF}]+/gu, ' ');
  t = t.replace(/可可影视\S*|[\w.-]*kekys[\w.-]*/gi, ' ');
  t = t.replace(/\s*第\d+[集话季部]$/, '').trim();
  t = t.replace(/(?:\s*[-–—|｜_]\s*(?:网飞猫|共青春影院|合集|超清\S*|高清\S*|流畅\S*|独家\S*|蓝光\S*|极速\S*|线路\d*|网盘\S*))+\s*(?:(?:超清|高清|流畅|独家|蓝光|极速)\S*)?\s*$/u, '');
  t = t.replace(/[-_|｜\s]*(?:高清)?免费在线观看.*$/, '');
  t = t.replace(/(?:^|\s)[.．·、,，:：;；~～\-—_]+(?=\s|$)/g, ' ');
  t = t.replace(/\s+/g, ' ').replace(/[-_|｜\s]+$/, '').trim();
  return t.slice(0, MAX_TITLE);
}

export function makeKey(title) {
  let t = cleanTitle(title);
  t = t.replace(/[\uFF01-\uFF5E]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0));
  t = t.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  return t.slice(0, MAX_KEY);
}

export const SITES = {
  gqc: {
    name: '共青春影院',
    host: /^(?:www\.)?gqc2\.top$/i,
    defaultOrigin: 'https://gqc2.top',
    detail: /^\/neirong\/(\d+)\.html$/i,
    play: /^\/bofang\/(\d+)-(\d+)-(\d+)\.html$/i,
    list: /^\/vodshow\//i,
    token: '/neirong/',
    linkSelector: 'a[href*="/neirong/"], a[href*="/bofang/"]',
  },
  ncat: {
    name: '网飞猫',
    host: /^(?:www\.)?ncat\d*\.(?:com|app)$/i,
    defaultOrigin: 'https://ncat.com',
    detail: /^\/detail\/(\d+)\.html$/i,
    play: /^\/play\/(\d+)(?:-(\d+)-(\d+))?\.html$/i,
    list: /^\/show\//i,
    token: '/detail/',
    linkSelector: 'a[href*="/detail/"], a[href*="/play/"]',
  },
};

// 域名轮换时可覆盖：服务端读环境变量，Pages 静态版读 window.__VTB_HOST_OVERRIDES__。
const env = (typeof process !== 'undefined' && process.env) ? process.env : {};
const browserOverrides = (typeof globalThis !== 'undefined' && globalThis.__VTB_HOST_OVERRIDES__) || {};
const OVERRIDES = {};
for (const key of Object.keys(SITES)) {
  const name = `VTB_HOST_${key.toUpperCase()}`;
  const raw = env[name] || browserOverrides[name];
  if (raw) OVERRIDES[key] = String(raw).trim().toLowerCase();
}

export function detectSite(urlOrHost) {
  let host;
  try {
    host = new URL(urlOrHost).hostname.toLowerCase();
  } catch {
    host = String(urlOrHost || '').trim().toLowerCase().replace(/^www\./, '');
  }
  for (const [id, cfg] of Object.entries(SITES)) {
    const override = OVERRIDES[id];
    if (override && (host === override || host === `www.${override}`)) return id;
    if (cfg.host.test(host)) return id;
  }
  return null;
}

export function parseSiteUrl(input) {
  let u;
  try {
    u = new URL(String(input || '').trim());
  } catch {
    return null;
  }
  if (!/^https?:$/.test(u.protocol)) return null;
  const site = detectSite(u);
  if (!site) return null;
  const cfg = SITES[site];
  const origin = `${u.protocol}//${u.host}`;
  let m = u.pathname.match(cfg.detail);
  if (m) return {
    site, kind: 'detail', id: m[1], ep: 1, sid: '', prefix: '', hex: '',
    origin, canonical: `${origin}${u.pathname}`,
  };
  m = u.pathname.match(cfg.play);
  if (m) return {
    site, kind: 'play', id: m[1], sid: m[2] || '', ep: Math.max(1, parseInt(m[3] || '1', 10) || 1),
    prefix: '', hex: '', origin, canonical: `${origin}${u.pathname}`,
  };
  if (cfg.list.test(u.pathname)) return { site, kind: 'list', origin, canonical: u.href };
  return null;
}

export function buildPlayUrl(site, origin, id, ep, sid = '') {
  const base = origin || SITES[site].defaultOrigin;
  if (site === 'gqc') return `${base}/bofang/${id}-${sid || '1'}-${ep}.html`;
  return `${base}/play/${id}-${sid || '1'}-${ep}.html`;
}

export function buildDetailUrl(site, origin, id) {
  const base = origin || SITES[site].defaultOrigin;
  if (site === 'gqc') return `${base}/neirong/${id}.html`;
  return `${base}/detail/${id}.html`;
}
