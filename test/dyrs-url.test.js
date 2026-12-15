#!/usr/bin/env node
// 电影人生（dyrs）适配的纯逻辑差分测试：从 video-toolbox.user.js 源码里
// 抽出正则/函数本体来跑，保证测的是真实代码而不是抄写副本。
// 运行：node test/dyrs-url.test.js
'use strict';
const fs = require('fs');
const path = require('path');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'video-toolbox.user.js'), 'utf8');

let failures = 0;
function check(label, actual, expected) {
  // 非数组对象（假 DOM 节点等有环结构）按引用比较；其余走 JSON。
  if (actual && typeof actual === 'object' && !Array.isArray(actual)) {
    if (actual !== expected) {
      failures++;
      console.error(`FAIL ${label}\n  期望对象引用 ${expected && expected.constructor && expected.constructor.name}\n  实际 ${actual && actual.constructor && actual.constructor.name}`);
    }
    return;
  }
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) {
    failures++;
    console.error(`FAIL ${label}\n  期望 ${e}\n  实际 ${a}`);
  }
}

// ── 抽取工具 ─────────────────────────────────────────────
// 抽 `var NAME = ...;` 语句：这些语句内部没有裸分号（正则/字符串里均无），取首个 ';' 即可。
function extractVars(name) {
  const out = [];
  const marker = `var ${name} =`;
  let from = 0;
  for (;;) {
    const start = SRC.indexOf(marker, from);
    if (start === -1) break;
    const end = SRC.indexOf(';', start);
    if (end === -1) throw new Error(`cannot find end of ${name}`);
    out.push(SRC.slice(start, end + 1));
    from = end + 1;
  }
  if (!out.length) throw new Error(`var ${name} not found`);
  return out;
}
// 抽 `function NAME(...) { ... }`：花括号计数（这些函数体里的花括号均成对，
// 正则字面量中的 {24} 也是成对的，字符串里没有裸花括号）。
function extractFunctions(name) {
  const out = [];
  const marker = `function ${name}(`;
  let from = 0;
  for (;;) {
    const start = SRC.indexOf(marker, from);
    if (start === -1) break;
    let i = SRC.indexOf('{', start), depth = 0;
    for (; i < SRC.length; i++) {
      if (SRC[i] === '{') depth++;
      else if (SRC[i] === '}') { depth--; if (!depth) break; }
    }
    if (depth !== 0) throw new Error(`unbalanced braces in ${name}`);
    out.push(SRC.slice(start, i + 1));
    from = i + 1;
  }
  if (!out.length) throw new Error(`function ${name} not found`);
  return out;
}
function extractFunction(name) {
  return extractFunctions(name)[0];
}

function evalVars(name, site) {
  return extractVars(name).map((stmt, idx) => {
    const fn = new Function('VTB_SITE', `${stmt}; return ${name};`);
    return { stmt, idx, value: fn(site) };
  });
}

const DYRS = 'dyrs';

// ── 站点识别 ─────────────────────────────────────────────
{
  const stmt = extractVars('VTB_DYRS_HOST')[0] + '\n' + extractVars('VTB_SITE')[0];
  const run = (host) => new Function('host', `${stmt}; return VTB_SITE;`)(host);
  check('site godyrs.cc', run('godyrs.cc'), 'dyrs');
  check('site www.kingtv.vip', run('www.kingtv.vip'), 'dyrs');
  check('site dyrs.me', run('dyrs.me'), 'dyrs');
  check('site dyrs.mov', run('dyrs.mov'), 'dyrs');
  check('site gqc2.top', run('gqc2.top'), 'gqc');
  check('site ncat2.com', run('ncat2.com'), 'ncat');
  check('site didahd.com', run('didahd.com'), 'didahd');
  check('site example.com', run('example.com'), null);
  check('site evil suffix', run('godyrs.cc.evil.com'), null);
}

// ── 家族域名正则 ─────────────────────────────────────────
{
  const hosts = evalVars('VTB_DYRS_HOST', DYRS);
  check('VTB_DYRS_HOST occurrences', hosts.length, 1);
  const re = hosts[0].value;
  for (const h of ['godyrs.cc', 'kingtv.vip', 'dyrs.me', 'dyrs.mov', 'www.dyrs.mov'])
    check(`family ${h}`, re.test(h), true);
  for (const h of ['evil.com', 'godyrs.cc.evil.com', 'notgodyrs.cc', 'godyrs.ccX'])
    check(`family reject ${h}`, re.test(h), false);
}

// ── DETAIL_RE / ANY_RE（模块G与模块H各一份，行为必须一致）──
{
  const details = evalVars('DETAIL_RE', DYRS);
  check('DETAIL_RE occurrences', details.length, 2);
  for (const { stmt, idx, value: re } of details) {
    const tag = `DETAIL_RE#${idx}`;
    check(`${tag} tv`, '/tv/6b1c9f48930466899b002a62-72439.html'.match(re)?.[1], '72439');
    check(`${tag} movie`, '/movie/4f15b5c09c3d8a000100abcd-10113.html'.match(re)?.[1], '10113');
    check(`${tag} uppercase hex`, '/TV/ABCDEF0123456789ABCDEF01-42.html'.match(re)?.[1], '42');
    check(`${tag} play slash form rejected`, re.test('/tv/6b1c9f48930466899b002a62/72439.html'), false);
    check(`${tag} gqc form rejected`, re.test('/neirong/123.html'), false);
    check(`${tag} short id rejected`, re.test('/tv/abc-1.html'), false);
    void stmt;
  }
  const anys = evalVars('ANY_RE', DYRS);
  check('ANY_RE occurrences', anys.length, 1); // 只有模块G用 ANY_RE（模块H只需详情链接）
  for (const { idx, value: re } of anys) {
    const tag = `ANY_RE#${idx}`;
    check(`${tag} dash`, '/tv/6b1c9f48930466899b002a62-72439.html'.match(re)?.slice(1, 3), ['72439', undefined]);
    check(`${tag} slash`, '/tv/6b1c9f48930466899b002a62/72439.html'.match(re)?.slice(1, 3), [undefined, '72439']);
    check(`${tag} movie slash`, '/movie/4f15b5c09c3d8a000100abcd/10113.html'.match(re)?.slice(1, 3), [undefined, '10113']);
    check(`${tag} unrelated`, re.test('/download.html?id=6b1c9f48930466899b002a62'), false);
  }
}

// ── LIST_PAGE / TOKEN / SCAN_SEL / LINK_SEL / NOT_LIST ──
{
  for (const { idx, value: re } of evalVars('LIST_PAGE', DYRS)) {
    const tag = `LIST_PAGE#${idx}`;
    for (const p of ['/dianying.html', '/dianshiju.html', '/zongyi.html', '/dongman.html', '/duanju.html'])
      check(`${tag} ${p}`, re.test(p), true);
    for (const p of ['/index.html', '/tv/6b1c-1.html', '/search.html', '/dongman.htmlx', '/x dongman.html'])
      check(`${tag} reject ${p}`, re.test(p), false);
  }
  for (const { idx, value: v } of evalVars('TOKEN', DYRS)) check(`TOKEN#${idx}`, v, '/tv/');
  for (const { idx, value: v } of evalVars('SCAN_SEL', DYRS))
    check(`SCAN_SEL#${idx}`, v, 'a[href*="/tv/"], a[href*="/movie/"]');
  for (const { idx, value: v } of evalVars('LINK_SEL', DYRS))
    check(`LINK_SEL#${idx}`, v, 'a[href*="/tv/"], a[href*="/movie/"]');
  for (const { idx, value: v } of evalVars('NOT_LIST', DYRS))
    check(`NOT_LIST#${idx} mentions dyrs`, /电影人生/.test(v), true);
}

// ── idFromURL（模块G）：家族互链放行、异站拒绝 ───────────
{
  const fnSrc = extractFunction('idFromURL');
  const make = (site) => new Function(
    'location', 'VTB_SITE', 'VTB_DYRS_HOST', 'DETAIL_RE', 'ANY_RE',
    `${fnSrc}; return idFromURL;`
  )(
    { href: 'https://kingtv.vip/dongman.html?host=godyrs.cc', origin: 'https://kingtv.vip', hostname: 'kingtv.vip' },
    site,
    evalVars('VTB_DYRS_HOST', site)[0].value,
    evalVars('DETAIL_RE', site)[0].value,
    evalVars('ANY_RE', site)[0].value
  );
  const id = make(DYRS);
  check('idFromURL same origin', id('https://kingtv.vip/tv/6b1c9f48930466899b002a62-72439.html', true), '72439');
  check('idFromURL family origin', id('https://godyrs.cc/tv/6b1c9f48930466899b002a62-72439.html', true), '72439');
  check('idFromURL family movie', id('https://dyrs.me/movie/4f15b5c09c3d8a000100abcd-10113.html', true), '10113');
  check('idFromURL foreign origin', id('https://evil.com/tv/6b1c9f48930466899b002a62-72439.html', true), null);
  check('idFromURL relative', id('/tv/6b1c9f48930466899b002a62-72439.html', true), '72439');
  check('idFromURL play form detailOnly', id('/tv/6b1c9f48930466899b002a62/72439.html?p=3', true), null);
  check('idFromURL play form any', id('/tv/6b1c9f48930466899b002a62/72439.html?p=3', false), '72439');
}

// ── detailId（模块H）：同上 ──────────────────────────────
{
  const fnSrc = extractFunction('detailId');
  const make = (site) => new Function(
    'location', 'VTB_SITE', 'VTB_DYRS_HOST', 'DETAIL_RE',
    `${fnSrc}; return detailId;`
  )(
    { origin: 'https://kingtv.vip', hostname: 'kingtv.vip' },
    site,
    evalVars('VTB_DYRS_HOST', site)[0].value,
    evalVars('DETAIL_RE', site).slice(-1)[0].value // 模块H那份
  );
  const did = make(DYRS);
  check('detailId same origin', did('https://kingtv.vip/tv/6b1c9f48930466899b002a62-72439.html', 'https://kingtv.vip/dongman.html'), '72439');
  check('detailId family origin', did('https://godyrs.cc/tv/6b1c9f48930466899b002a62-72439.html', 'https://kingtv.vip/dongman.html'), '72439');
  check('detailId relative', did('/movie/4f15b5c09c3d8a000100abcd-10113.html', 'https://kingtv.vip/dianying.html'), '10113');
  check('detailId foreign', did('https://evil.com/tv/6b1c9f48930466899b002a62-72439.html', 'https://kingtv.vip/dongman.html'), null);
}

// ── nextUrl（模块H）：0 起算参数、1 起算文案、家族域名归一 ─
{
  const fnSrc = extractFunction('nextUrl');
  const location = {
    href: 'https://kingtv.vip/dongman.html?host=godyrs.cc',
    origin: 'https://kingtv.vip', hostname: 'kingtv.vip',
    protocol: 'https:', host: 'kingtv.vip'
  };
  const nextUrl = new Function(
    'location', 'VTB_SITE', 'VTB_DYRS_HOST', 'LIST_PAGE',
    `${fnSrc}; return nextUrl;`
  )(
    location,
    DYRS,
    evalVars('VTB_DYRS_HOST', DYRS)[0].value,
    evalVars('LIST_PAGE', DYRS)[0].value
  );
  const anchor = (href) => ({ getAttribute: (n) => (n === 'href' ? href : null) });
  const doc = (hrefes) => ({ querySelectorAll: (sel) => (sel === 'a[href]' ? hrefes.map(anchor) : []) });

  // 首页（无 page 参数，等价 page=0）→ 找 page=1；文案 [2] 对应 page=1
  check('next from landing',
    nextUrl(doc([
      'https://godyrs.cc/dongman.html?attack_key=1&exclude_his=true&page=0',
      'https://godyrs.cc/dongman.html?attack_key=1&exclude_his=true&page=1',
      'https://godyrs.cc/dongman.html?attack_key=1&exclude_his=true&page=2'
    ]), 'https://kingtv.vip/dongman.html?attack_key=1&exclude_his=true'),
    'https://kingtv.vip/dongman.html?attack_key=1&exclude_his=true&page=1');

  // 已在 page=1 → 找 page=2
  check('next from page1',
    nextUrl(doc([
      'https://kingtv.vip/dongman.html?page=0',
      'https://kingtv.vip/dongman.html?page=1',
      'https://kingtv.vip/dongman.html?page=2'
    ]), 'https://kingtv.vip/dongman.html?page=1'),
    'https://kingtv.vip/dongman.html?page=2');

  // 最后一页：没有 page+1 → null
  check('next at last page',
    nextUrl(doc(['https://kingtv.vip/dongman.html?page=0']), 'https://kingtv.vip/dongman.html?page=0'),
    null);

  // 异站 page 链接跳过（家族外）
  check('next rejects foreign host',
    nextUrl(doc(['https://evil.com/dongman.html?page=1']), 'https://kingtv.vip/dongman.html'),
    null);

  // 带 page 参数但不是列表页 → 跳过
  check('next rejects non-list pathname',
    nextUrl(doc(['https://kingtv.vip/tv/6b1c-1.html?page=1']), 'https://kingtv.vip/dongman.html'),
    null);

  // 详情页链接带 page 参数（如 ?p= 不是 page，且路径非列表）不误判；同 host http 差异归一
  check('next normalizes http same host',
    nextUrl(doc(['http://kingtv.vip/dongman.html?page=1']), 'https://kingtv.vip/dongman.html'),
    'https://kingtv.vip/dongman.html?page=1');

  // 当前源的锚点原样保留；入口域名锚点在上一个用例里已验证归一到当前源
  check('next keeps current host',
    nextUrl(doc(['https://kingtv.vip/duanju.html?page=1']), 'https://kingtv.vip/duanju.html'),
    'https://kingtv.vip/duanju.html?page=1');
}

// ── cleanTitle（模块G）：模板尾巴与站名后缀 ──────────────
{
  const fnSrc = extractFunction('cleanTitle');
  const clean = new Function('VTB_SITE', 'MAX_TITLE', `${fnSrc}; return cleanTitle;`)(DYRS, 200);
  check('clean document title',
    clean('正义使者 -我的英雄学院之非法英雄- 动漫全集-未删减高清在线免费观看-电影人生'),
    '正义使者 -我的英雄学院之非法英雄');
  check('clean h1 (already clean)', clean('正义使者 -我的英雄学院之非法英雄'), '正义使者 -我的英雄学院之非法英雄');
  check('clean title attr trailing dash', clean('正义使者 -我的英雄学院之非法英雄-'), '正义使者 -我的英雄学院之非法英雄');
  check('clean movie doc title',
    clean('小林家的龙女仆-电影全集-未删减高清在线免费观看-电影人生'),
    '小林家的龙女仆');
  // 尾部集数按全站通用规则剥掉（名单存剧名不存集数）
  check('clean strips trailing episode', clean('名侦探柯南 第12集'), '名侦探柯南');
}

// ── climbCard（模块G与模块H）：网格边界爬升 ─────────────
{
  // 极简假 DOM：节点只有 parentElement 与子节点；querySelectorAll 返回子树里全部锚点。
  function makeEl(parent) {
    return {
      parentElement: parent, children: [], isAnchor: false,
      querySelectorAll() {
        const out = [];
        const walk = (n) => { for (const c of n.children) { if (c.isAnchor) out.push(c); walk(c); } };
        walk(this);
        return out;
      }
    };
  }
  function anchor(parent, href) {
    const a = makeEl(parent);
    a.isAnchor = true;
    a.href = href;
    a.getAttribute = (n) => (n === 'href' ? href : null);
    parent.children.push(a);
    return a;
  }
  const HEX = '6b1c9f48930466899b002a62';

  // 模块G版本：依赖 idFromURL + SCAN_SEL
  const climbG = new Function('SCAN_SEL', 'idFromURL',
    extractFunctions('climbCard')[0] + '; return climbCard;')(
    'a[href*="/tv/"], a[href*="/movie/"]',
    (href) => { const m = /-(\d+)\.html/.exec(href); return m ? m[1] : null; }
  );
  {
    // 网格 > 卡片 > 锚点：应返回卡片节点
    const body = makeEl(null), grid = makeEl(body);
    const card1 = makeEl(grid), card2 = makeEl(grid);
    grid.children.push(card1, card2);
    const a1 = anchor(card1, `https://kingtv.vip/tv/${HEX}-111.html`);
    anchor(card2, `https://kingtv.vip/tv/${HEX}-222.html`);
    check('climbG finds card boundary', climbG(a1), card1);
  }
  {
    // 单链无网格（如面包屑）：爬到底返回 null，不误伤大容器
    const body = makeEl(null), mid = makeEl(body), wrap = makeEl(mid);
    body.children.push(mid); mid.children.push(wrap);
    const a = anchor(wrap, `https://kingtv.vip/tv/${HEX}-111.html`);
    check('climbG no split returns null', climbG(a), null);
  }
  {
    // 超过 8 层仍无网格边界：返回 null（深度上限）
    const body = makeEl(null);
    let cur = body;
    let a = null;
    for (let i = 0; i < 12; i++) { const n = makeEl(cur); cur.children.push(n); cur = n; if (i === 11) a = anchor(cur, `https://kingtv.vip/tv/${HEX}-111.html`); }
    check('climbG depth cap returns null', climbG(a), null);
  }

  // 模块H版本：依赖 detailId + LINK_SEL（第二个 climbCard）
  const climbH = new Function('LINK_SEL', 'detailId',
    extractFunctions('climbCard')[1] + '; return climbCard;')(
    'a[href*="/tv/"], a[href*="/movie/"]',
    (href) => { const m = /-(\d+)\.html/.exec(String(href)); return m ? m[1] : null; }
  );
  {
    const body = makeEl(null), grid = makeEl(body);
    const card1 = makeEl(grid), card2 = makeEl(grid);
    grid.children.push(card1, card2);
    const a1 = anchor(card1, `/tv/${HEX}-111.html`);
    anchor(card2, `/tv/${HEX}-222.html`);
    check('climbH finds card boundary', climbH(a1, 'https://kingtv.vip/dongman.html'), card1);
  }
}

if (failures) {
  console.error(`\n${failures} 项失败`);
  process.exit(1);
}
console.log('dyrs 适配测试通过：站点识别 / 链接正则 / 家族互链 / 数字分页 / 标题清理');
