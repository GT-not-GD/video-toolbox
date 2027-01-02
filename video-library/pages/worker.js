// 自建抓取/流代理（Cloudflare Worker）。部署后把 Pages 设置里的代理模板填成
// https://你的worker.子域名.workers.dev/proxy?url={url}&referer={referer}
// 与公共代理不同：它会按目标站补 Referer、透传 Range、放行 CORS，且不限流。
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const PRIVATE_HOST = /^(?:localhost|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|169\.254\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+|\[?::1\]?|\[?fc[0-9a-f:]+\]|\[?fd[0-9a-f:]+\])$/i;
// 「0.0.0.0」「0.*」「::ffff:127.0.0.1」以及十进制/十六进制 IPv4 写法都要挡住，
// 否则 PRIVATE_HOST 只认点分四段时会被当作普通域名放过去。
const V4 = '(?:0|10|127|169\\.254|172\\.(?:1[6-9]|2\\d|3[01])|192\\.168|100\\.(?:6[4-9]|[7-9]\\d|1[01]\\d|12[0-7])|2(?:2[4-9]|[3-5]\\d\\d))';
function isPrivateHost(hostname) {
  const raw = String(hostname || '').toLowerCase();
  const h = raw.replace(/^\[|\]$/g, '');
  if (PRIVATE_HOST.test(raw) || PRIVATE_HOST.test(h)) return true;
  if (h.includes('::ffff:')) return true;                 // IPv4 映射 IPv6
  if (/^(?:0\.|0$|::|fe80|ff)/i.test(h)) return true;   // 0.*、未指定、链路本地/组播
  if (new RegExp(`^${V4}(?:\\.|$)`).test(h)) return true; // v4 映射到 v6 时的首段
  const dotted = /^\d{1,3}(?:\.\d{1,3}){3}$/.test(h);
  const integer = /^0x[0-9a-f]+$|^\d{7,12}$/i.test(h);
  if (!dotted && !integer) return false;                  // 普通域名直接放行
  let parts;
  if (dotted) parts = h.split('.').map(Number);
  else {
    // 十进制/十六进制的整数 IP：转成四段再判私网段。
    const n = h.startsWith('0x') ? Number.parseInt(h, 16) : Number(h);
    if (!Number.isFinite(n) || n < 0 || n > 0xffffffff) return true;
    parts = [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  }
  if (parts.some((x) => x > 255)) return true;
  return PRIVATE_HOST.test(parts.join('.')) || parts[0] === 0 || parts[0] >= 224
    || (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127);
}

function cors(extra = {}) {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Access-Control-Allow-Headers': 'Range, Content-Type',
    'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Content-Type',
    ...extra,
  };
}

export default {
  async fetch(request) {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors() });
    if (!['GET', 'HEAD'].includes(request.method)) {
      return new Response('method not allowed', { status: 405, headers: cors() });
    }
    const u = new URL(request.url);
    if (u.pathname !== '/proxy') {
      return new Response('video-toolbox proxy: GET /proxy?url=…&referer=…', { status: 200, headers: cors({ 'Content-Type': 'text/plain; charset=utf-8' }) });
    }
    let target;
    try {
      target = new URL(u.searchParams.get('url') || '');
    } catch {
      return new Response('缺少或无效的 url', { status: 400, headers: cors() });
    }
    if (!/^https?:$/.test(target.protocol) || isPrivateHost(target.hostname)) {
      return new Response('目标地址不可访问', { status: 400, headers: cors() });
    }
    const referer = u.searchParams.get('referer') || `${target.origin}/`;
    const headers = {
      'User-Agent': UA,
      'Accept': '*/*',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      'Referer': referer,
    };
    const range = request.headers.get('Range');
    if (range && /^bytes=\d*-\d*$/.test(range)) headers.Range = range;
    let res, current = target;
    try {
      // 手动跟随跳转：每一跳都重新校验协议与私网主机，避免 302 把代理带进内网。
      for (let hop = 0; hop <= 5; hop++) {
        res = await fetch(current.href, { headers, redirect: 'manual', signal: AbortSignal.timeout(25000) });
        if (!(res.status >= 300 && res.status < 400)) break;
        const location = res.headers.get('location');
        if (!location || hop === 5) return new Response('跳转次数过多或缺少 location', { status: 400, headers: cors() });
        let next;
        try { next = new URL(location, current); } catch {
          return new Response('跳转地址无效', { status: 400, headers: cors() });
        }
        if (!/^https?:$/.test(next.protocol) || isPrivateHost(next.hostname)) {
          return new Response('目标地址不可访问', { status: 400, headers: cors() });
        }
        await res.body?.cancel?.().catch(() => {});
        current = next;
      }
    } catch (err) {
      return new Response(`上游请求失败：${err.message}`, { status: 502, headers: cors() });
    }
    const out = new Response(request.method === 'HEAD' ? null : res.body, {
      status: res.status,
      headers: cors({
        'Content-Type': res.headers.get('content-type') || 'application/octet-stream',
        'Cache-Control': 'public, max-age=3600',
      }),
    });
    for (const h of ['content-length', 'content-range', 'accept-ranges']) {
      const v = res.headers.get(h);
      if (v) out.headers.set(h, v);
    }
    return out;
  },
};
