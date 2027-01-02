'use strict';

const config = require('./config');

const CHALLENGE_RE = /cdn-cgi\/challenge|cf-challenge|checking your browser|just a moment|turnstile|__cf_chl/i;
const HTML_TAG_RE = /<html|<!doctype/i;

/**
 * 校验目标 URL 是否在允许的站点白名单内，防止渲染进程借 IPC 抓取任意地址或内网资源。
 * @param {string} raw
 * @returns {URL | null}
 */
function parseAllowedUrl(raw) {
  if (typeof raw !== 'string' || !raw || raw.length > config.MAX_URL_LENGTH) {
    return null;
  }
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return null;
  }
  if (!config.ALLOWED_HOSTS.some((re) => re.test(url.hostname))) {
    return null;
  }
  return url;
}

/**
 * 判断返回文本是否属于浏览器验证/挑战页。
 * @param {string} html
 * @returns {boolean}
 */
function isChallengePage(html) {
  const s = String(html || '');
  if (!s) return false;
  return CHALLENGE_RE.test(s);
}

/**
 * 判断 HTML 是否为可用的真实站点页面（排除空响应与挑战页）。
 * @param {string} html
 * @returns {boolean}
 */
function isReadyHtml(html) {
  const s = String(html || '');
  return s.length >= 100 && HTML_TAG_RE.test(s) && !isChallengePage(s);
}

/**
 * 根据 URL 路径粗分类缓存 TTL 类型。
 * @param {URL} url
 * @returns {'catalog' | 'detail' | 'play' | 'default'}
 */
function classifyCacheKind(url) {
  const p = url.pathname || '';
  if (/\/(?:vodshow|show)\//i.test(p)) return 'catalog';
  if (/\/(?:neirong|detail)\//i.test(p)) return 'detail';
  if (/\/(?:bofang|play)\//i.test(p)) return 'play';
  return 'default';
}

/**
 * 截断超大响应体，避免内存/磁盘膨胀。
 * @param {string} text
 * @returns {string}
 */
function clipHtml(text) {
  const s = String(text || '');
  const buf = Buffer.from(s, 'utf8');
  if (buf.length <= config.MAX_HTML_BYTES) return s;
  return buf.subarray(0, config.MAX_HTML_BYTES).toString('utf8');
}

module.exports = {
  parseAllowedUrl,
  isChallengePage,
  isReadyHtml,
  classifyCacheKind,
  clipHtml,
};
