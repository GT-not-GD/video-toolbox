// HLS 播放列表改写：把分片/子播放列表/密钥地址全部改指本地代理，浏览器只与本站通信。

export function proxyUrl(target, referer = '') {
  const isPlaylist = /\.m3u8(?:\?|#|$)/i.test(target);
  const q = new URLSearchParams({ url: target, kind: isPlaylist ? 'playlist' : 'asset' });
  if (referer) q.set('referer', referer);
  return `/api/stream?${q}`;
}

export function rewritePlaylist(text, base, referer) {
  return text.split(/\r?\n/).map((line) => {
    const t = line.trim();
    if (!t) return '';
    if (t.startsWith('#')) {
      return t.replace(/URI="([^"]+)"/gi, (_, uri) => {
        let abs;
        try { abs = new URL(uri, base).href; } catch { return `URI="${uri}"`; }
        return `URI="${proxyUrl(abs, referer)}"`;
      });
    }
    let abs;
    try { abs = new URL(t, base).href; } catch { return line; }
    return proxyUrl(abs, referer);
  }).join('\n') + '\n';
}
