// 自建抓取/流代理（Cloudflare Worker）。部署后把 Pages 设置里的代理模板填成
// https://你的worker.子域名.workers.dev/proxy?url={url}&referer={referer}
// 与公共代理不同：它会按目标站补 Referer、透传 Range、放行 CORS，且不限流。
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const PRIVATE_HOST = /^(?:localhost|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|169\.254\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+|\[?::1\]?|\[?fc[0-9a-f:]+\]|\[?fd[0-9a-f:]+\])$/i;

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
    if (!/^https?:$/.test(target.protocol) || PRIVATE_HOST.test(target.hostname)) {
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
    let res;
    try {
      res = await fetch(target.href, { headers, redirect: 'follow', signal: AbortSignal.timeout(25000) });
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
