#!/usr/bin/env node
// Google Drive 静默续期测试：抽取「可信 OAuth 回调 + PRIVATE_SYNC」IIFE，
// 用桩 GM_* 存储与窗口在 Node 里真实执行 ensureSession，验证：
//  - 令牌过期后静默续期带 prompt=none + login_hint（多账号免交互选中上次连接的邮箱）
//  - 静默失败不清「已连接」标记，且 5 分钟内不重复开后台页（节流）
//  - 手动授权失败才清标记
//  - 令牌临过期时先预续期，续失败回退旧令牌
//  - 没存邮箱时不带 login_hint（旧数据兼容）
'use strict';

const fs = require('fs');
const path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', 'video-toolbox.user.js'), 'utf8');

let failures = 0;
function check(cond, label) {
  if (cond) {
    console.log('  ✓ ' + label);
  } else {
    failures += 1;
    console.error('  ✗ ' + label);
  }
}

const anchorAt = src.indexOf('/* Trusted OAuth callback');
const start = src.indexOf('(function(){', anchorAt);
const end = src.indexOf('\n})();', start);
check(start >= 0 && end > start, 'PRIVATE_SYNC IIFE 可抽取');
const SLICE = src.slice(start, end + '\n})();'.length);
check(SLICE.indexOf('seedFromTokenCache') >= 0 && SLICE.indexOf('PRIVATE_SYNC.ensureSession') >= 0,
  '抽取范围覆盖到文件尾部');

function makeCtx(storeInit) {
  const store = new Map(Object.entries(storeInit));
  const listeners = {};
  const openTabs = [];
  let seq = 0;
  const random = function () { return (seq++).toString(16).padStart(32, '0'); };
  const GM_getValue = (k, d) => (store.has(k) ? store.get(k) : d);
  const GM_setValue = (k, v) => { store.set(k, v); };
  const GM_deleteValue = (k) => { store.delete(k); };
  const GM_addValueChangeListener = (k, cb) => { listeners[k] = cb; return k; };
  const GM_removeValueChangeListener = () => {};
  const GM_openInTab = (url) => { openTabs.push(String(url)); };
  const GM_xmlhttpRequest = () => {};
  const gm = {
    get: GM_getValue, set: GM_setValue, del: GM_deleteValue,
    listen: (k, cb) => { listeners[k] = cb; return k; },
    removeListener: () => {}
  };
  const win = { addEventListener: () => {}, dispatchEvent: () => {} };
  win.top = win;
  const locationStub = {
    origin: 'https://www.ncat22.com', pathname: '/show/1------.html',
    href: 'https://www.ncat22.com/show/1------.html', hash: ''
  };
  const documentStub = {
    createElement: () => ({ setAttribute: () => {}, remove: () => {}, style: {} }),
    body: null, documentElement: { appendChild: () => {} },
    addEventListener: () => {}, title: ''
  };
  const PRIVATE_SYNC = { waiters: [], authWaiters: [], send: null, session: null, workerId: null, usedTab: false, onReady: null };
  const fn = new Function(
    'GM_getValue', 'GM_setValue', 'GM_deleteValue', 'GM_addValueChangeListener',
    'GM_removeValueChangeListener', 'GM_openInTab', 'GM_xmlhttpRequest',
    'location', 'window', 'document', 'FRAME', 'WORKER', 'MAIL', 'gm', 'random', 'PRIVATE_SYNC',
    SLICE
  );
  fn(GM_getValue, GM_setValue, GM_deleteValue, GM_addValueChangeListener,
    GM_removeValueChangeListener, GM_openInTab, GM_xmlhttpRequest,
    locationStub, win, documentStub,
    { startTrustedFrame: () => {} }, { buildWorker: () => async () => ({}) },
    { makeCaller: () => async () => ({}) }, gm, random, PRIVATE_SYNC);
  return {
    store: store,
    openTabs: openTabs,
    PRIVATE_SYNC: PRIVATE_SYNC,
    fireResult: function (v) {
      const cb = listeners['oauth_result'];
      if (!cb) throw new Error('没捕到 oauth_result 监听');
      cb('oauth_result', null, v, true);
    }
  };
}

function baseStore(overrides) {
  const now = Date.now();
  return Object.assign({
    'vtb_drive_linked_v1': true,
    'vtb_token_cache_v1': { token: 'old-token', expires: now - 1000 },
    'vtb_drive_scope_v1': { account: 'acc1', folder: 'fold1', email: 'me@gmail.com' },
    'vtb_drive_state_v1': { expires: now - 1000, at: now - 3700000 }
  }, overrides || {});
}

async function expectReject(promise, re, label) {
  try {
    await promise;
    check(false, label + '（实际未拒绝）');
  } catch (e) {
    check(re.test(String(e && e.message || e)), label + '（信息：' + (e && e.message) + '）');
  }
}

async function main() {
  console.log('Google Drive 静默续期测试');

  // A. 过期后静默续期：带 prompt=none 与 login_hint，回调写入新令牌后拿到直连会话
  {
    const ctx = makeCtx(baseStore());
    const p = ctx.PRIVATE_SYNC.ensureSession(20000);
    check(ctx.openTabs.length === 1, 'A 过期时开了一个静默授权页');
    const url = ctx.openTabs[0] || '';
    check(url.indexOf('prompt=none') >= 0, 'A 带 prompt=none');
    check(url.indexOf('login_hint=me%40gmail.com') >= 0, 'A 带 login_hint=上次连接邮箱');
    ctx.store.set('vtb_token_cache_v1', { token: 'new-token', expires: Date.now() + 3600000 });
    const send = await p;
    check(typeof send === 'function' && ctx.PRIVATE_SYNC.session === 'local', 'A 续期成功拿到本地直连会话');
  }

  // B. 静默失败：不清除已连接标记；5 分钟内不再重复开页
  {
    const ctx = makeCtx(baseStore());
    const p = ctx.PRIVATE_SYNC.ensureSession(20000);
    check(ctx.openTabs.length === 1, 'B 开了静默授权页');
    ctx.fireResult({ status: 'error', reason: 'Google 需要重新授权', silent: true, nonce: 'x' });
    await expectReject(p, /静默续期未完成/, 'B 静默失败立刻结束等待');
    check(ctx.store.get('vtb_drive_linked_v1') === true, 'B 静默失败后「已连接」标记还在');
    await expectReject(ctx.PRIVATE_SYNC.ensureSession(20000), /刚失败过/, 'B 节流窗口内直接拒绝');
    check(ctx.openTabs.length === 1, 'B 节流窗口内没有再开新页');
  }

  // C. 手动授权失败：仍清除已连接标记
  {
    const ctx = makeCtx(baseStore());
    ctx.PRIVATE_SYNC.connect(false);
    check(ctx.openTabs.length === 1 && ctx.openTabs[0].indexOf('prompt=none') < 0, 'C 手动连接开可见授权页（无 prompt=none）');
    ctx.fireResult({ status: 'error', reason: 'Google 需要重新授权', nonce: 'y' });
    check(ctx.store.get('vtb_drive_linked_v1') === false, 'C 手动失败后清除已连接标记');
  }

  // D. 令牌临过期（剩 2 分钟）：先预续期，静默失败回退旧令牌直连
  {
    const now = Date.now();
    const ctx = makeCtx(baseStore({
      'vtb_token_cache_v1': { token: 'soon-old', expires: now + 120000 },
      'vtb_drive_state_v1': { expires: now + 120000, at: now }
    }));
    const p = ctx.PRIVATE_SYNC.ensureSession(20000);
    check(ctx.openTabs.length === 1, 'D 临过期先尝试预续期');
    ctx.fireResult({ status: 'error', reason: 'Google 需要重新授权', silent: true, nonce: 'z' });
    const send = await p;
    check(typeof send === 'function' && ctx.PRIVATE_SYNC.session === 'local', 'D 预续期失败回退旧令牌直连');
  }

  // E. 没存邮箱（旧数据）：静默页不带 login_hint
  {
    const ctx = makeCtx(baseStore({
      'vtb_drive_scope_v1': { account: 'acc1', folder: 'fold1' }
    }));
    const p = ctx.PRIVATE_SYNC.ensureSession(20000);
    check(ctx.openTabs.length === 1 && ctx.openTabs[0].indexOf('prompt=none') >= 0 &&
      ctx.openTabs[0].indexOf('login_hint') < 0, 'E 无邮箱时只带 prompt=none');
    ctx.fireResult({ status: 'error', reason: 'x', silent: true, nonce: 'w' });
    await expectReject(p, /静默续期未完成/, 'E 静默失败结束等待');
  }

  if (failures) {
    console.error('\nGoogle Drive 静默续期测试失败：' + failures + ' 项');
    process.exit(1);
  }
  console.log('\nGoogle Drive 静默续期测试通过：login_hint 免交互选号 / 静默失败不掉标记 / 节流不刷页 / 临期预续期');
  process.exit(0);
}

main().catch(function (e) {
  console.error('测试异常：', e);
  process.exit(1);
});
