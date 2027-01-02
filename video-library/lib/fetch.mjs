import dns from 'node:dns/promises';
import net from 'node:net';
import { Readable } from 'node:stream';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a === 169 && b === 254 || a === 172 && b >= 16 && b <= 31
      || a === 192 && b === 168 || a === 100 && b >= 64 && b <= 127 || a >= 224;
  }
  const low = ip.toLowerCase();
  return low === '::1' || low === '::' || low.startsWith('fc') || low.startsWith('fd')
    || low.startsWith('fe80') || low.startsWith('ff') || low.startsWith('::ffff:');
}

export async function assertPublicUrl(input) {
  let u;
  try {
    u = new URL(String(input || '').trim());
  } catch {
    throw new Error('URL 无效');
  }
  if (!/^https?:$/.test(u.protocol)) throw new Error('仅支持 http/https');
  // 本地 mock 上游做端到端测试时需要放行；默认拒绝内网目标，避免代理被当成 SSRF 跳板。
  if (process.env.VTB_ALLOW_PRIVATE === '1') return u;
  // 说明（DNS rebinding / TOCTOU）：这里先解析并校验 IP，之后 Node 内置 fetch 会再次
  // 独立解析 DNS，理论上存在时间差。纯本地个人工具风险可接受；若将来把服务对外开放，
  // 应改用固定已校验 IP 的 undici.Agent / http.Agent 连接，而不是二次解析域名。
  const addresses = await dns.lookup(u.hostname, { all: true });
  if (!addresses.length || addresses.some((a) => isPrivateIp(a.address))) {
    throw new Error('目标地址不可访问');
  }
  return u;
}

function detectCharset(contentType, bodyHead) {
  const ct = /charset\s*=\s*["']?([a-z0-9_-]+)/i.exec(contentType || '');
  if (ct) return ct[1];
  const meta = /<meta[^>]+charset\s*=\s*["']?([a-z0-9_-]+)/i.exec(bodyHead.toString('latin1'));
  return meta ? meta[1] : 'utf-8';
}

export async function fetchBuffer(url, options = {}) {
  const {
    timeout = 15000,
    maxBytes = 2 * 1024 * 1024,
    referer = '',
    headers = {},
    redirects = 5,
    method = 'GET',
    body = undefined,
  } = options;
  let current = String(url);
  for (let hop = 0; hop <= redirects; hop++) {
    const u = await assertPublicUrl(current);
    const reqHeaders = {
      'User-Agent': UA,
      'Accept': '*/*',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      ...(referer ? { Referer: referer } : {}),
      ...headers,
    };
    let res;
    try {
      res = await fetch(u, {
        method,
        headers: reqHeaders,
        body,
        redirect: 'manual',
        signal: AbortSignal.timeout(timeout),
      });
    } catch (err) {
      throw new Error(`请求失败 (${u.hostname}): ${err.message}`);
    }
    if ([301, 302, 303, 307, 308].includes(res.status) && res.headers.get('location')) {
      if (hop === redirects) throw new Error('重定向次数过多');
      current = new URL(res.headers.get('location'), u).href;
      continue;
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new Error(`上游返回 HTTP ${res.status} (${u.hostname})`);
    }
    const reader = res.body?.getReader();
    if (!reader) return { buffer: Buffer.alloc(0), headers: res.headers, url: u.href };
    const chunks = [];
    let size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) {
          await reader.cancel();
          throw new Error(`上游响应超过 ${maxBytes} 字节上限`);
        }
        chunks.push(Buffer.from(value));
      }
    } finally {
      reader.releaseLock();
    }
    return { buffer: Buffer.concat(chunks), headers: res.headers, url: u.href };
  }
  throw new Error('重定向次数过多');
}

export async function fetchText(url, options = {}) {
  const out = await fetchBuffer(url, options);
  const charset = detectCharset(out.headers.get('content-type'), out.buffer.subarray(0, 2048));
  let decoder;
  try {
    decoder = new TextDecoder(charset);
  } catch {
    decoder = new TextDecoder('utf-8');
  }
  return { text: decoder.decode(out.buffer), headers: out.headers, url: out.url };
}

// 视频分片/MP4 走流式转发：不把几十 MB 的媒体读进内存，Range 与 206 原样透传。
export async function fetchStream(url, options = {}) {
  const { timeout = 20000, referer = '', headers = {}, redirects = 5 } = options;
  let current = String(url);
  for (let hop = 0; hop <= redirects; hop++) {
    const u = await assertPublicUrl(current);
    const res = await fetch(u, {
      method: 'GET',
      headers: {
        'User-Agent': UA,
        'Accept': '*/*',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        ...(referer ? { Referer: referer } : {}),
        ...headers,
      },
      redirect: 'manual',
      signal: AbortSignal.timeout(timeout),
    }).catch((err) => { throw new Error(`请求失败 (${u.hostname}): ${err.message}`); });
    if ([301, 302, 303, 307, 308].includes(res.status) && res.headers.get('location')) {
      if (hop === redirects) throw new Error('重定向次数过多');
      await res.body?.cancel().catch(() => {});
      current = new URL(res.headers.get('location'), u).href;
      continue;
    }
    return { response: res, url: u.href };
  }
  throw new Error('重定向次数过多');
}

export function pipeResponse(response, res, extra = {}) {
  const out = {
    'Content-Type': response.headers.get('content-type') || 'application/octet-stream',
    'Cache-Control': 'public, max-age=3600',
    'Access-Control-Allow-Origin': '*',
    ...extra,
  };
  for (const h of ['content-length', 'content-range', 'accept-ranges']) {
    const v = response.headers.get(h);
    if (v) out[h.replace(/(^|-)([a-z])/g, (_, a, c) => a + c.toUpperCase())] = v;
  }
  res.writeHead(response.status, out);
  if (!response.body) return res.end();
  Readable.fromWeb(response.body).on('error', () => res.destroy()).pipe(res);
}
