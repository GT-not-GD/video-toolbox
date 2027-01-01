import http from 'node:http';

// 本地假上游：形状照两站的模板搭，用来端到端验证导入→解析→代理→进度整条链路。
export function startMockUpstream() {
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    const base = `http://127.0.0.1:${server.address().port}`;
    const html = (body) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html><head><meta charset="utf-8"></head><body>${body}</body></html>`);
    };
    if (u.pathname === '/vodshow/dongman--hits---------.html') {
      return html(`<div class="filters">当前第 1 页，共 2 个影片</div>
        <nav><a href="/vodshow/dianying-----------.html">电影</a><a href="/vodshow/dongman--time---------.html">按时间</a></nav>
        <ul class="stui-vodlist clearfix">
          <li class="stui-vodlist__box">
            <a href="/neirong/7.html" title="测试深海"><img data-original="/cover/7.jpg" alt="测试深海"></a>
            <h4 class="title"><a href="/neirong/7.html" title="测试深海">测试深海</a></h4>
            <span class="pic-tag"><a href="/neirong/7.html">2025更新至2集</a></span>
          </li>
          <li class="stui-vodlist__box">
            <a href="/neirong/8.html" title="第二部片"><img data-original="/cover/8.jpg" alt="第二部片"></a>
            <h4 class="title"><a href="/neirong/8.html" title="第二部片">第二部片</a></h4>
          </li>
        </ul>
        <div class="stui-page"><a href="/vodshow/dongman--hits------2---.html">下页</a><span>1/1</span></div>`);
    }
    if (u.pathname === '/neirong/7.html') {
      return html(`<h1>测试深海 - 共青春影院</h1>
        <meta property="og:image" content="/cover/7.jpg">
        <div class="detail-desc">2025年的测试片。类型:剧情 地区:中国大陆</div>
        <div id="playlist"><a href="/bofang/7-1-1.html">第1集</a><a href="/bofang/7-1-2.html">第2集</a></div>
        <div id="related"><a href="/bofang/8-9-1.html">云深不知梦 [第1集]</a><a href="/bofang/301862-6-12.html">万界独尊第12集</a></div>`);
    }
    if (u.pathname === '/neirong/8.html') {
      return html('<h1>第二部片</h1><div id="playlist"><a href="/bofang/8-1-1.html">第1集</a></div>');
    }
    if (/^\/bofang\/\d+-1-\d+\.html$/.test(u.pathname)) {
      return html(`<h1>测试深海</h1><script>var player_aaaa={"url":"${base}/hls/1.m3u8","from":"gqc"};</script>`);
    }
    if (u.pathname === '/vodshow/1.html') {
      return html('<a href="/neirong/7.html">测试深海</a><a href="/neirong/8.html">第二部片</a><a href="/vodshow/2.html">下一页</a>');
    }
    if (u.pathname === '/vodshow/2.html') {
      return html('<a href="/neirong/8.html">第二部片</a><a href="/vodshow/1.html">上一页</a>');
    }
    if (u.pathname === '/hls/1.m3u8') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
      return res.end('#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="key.key"\n#EXTINF:10,\nseg1.ts\n#EXT-X-ENDLIST\n');
    }
    if (u.pathname === '/hls/seg1.ts' || u.pathname === '/hls/key.key') {
      res.writeHead(200, { 'Content-Type': 'video/mp2t', 'Content-Length': 4 });
      return res.end(Buffer.from([1, 2, 3, 4]));
    }
    if (u.pathname === '/cover/7.jpg') {
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': 3 });
      return res.end(Buffer.from([0xff, 0xd8, 0xff]));
    }
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('not found');
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}
