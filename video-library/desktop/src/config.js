'use strict';

const path = require('node:path');

const APP_DIR = path.resolve(__dirname, '..');

module.exports = {
  // 允许抓取的目标站点白名单（与 video-toolbox.user.js 模块 Q 保持一致）
  ALLOWED_HOSTS: [
    /^(?:www\.)?gqc2\.top$/i,
    /^(?:www\.)?ncat\d*\.(?:com|app)$/i,
  ],

  /* 空分区 = 默认 Session：主窗口、隐藏窗口、ses.fetch 三者共用同一份 Cookie。
     Electron 33 起有 ses.fetch 在非默认分区时仍读默认分区 Cookie 的问题（electron/electron#44456），
     用默认分区可让隐藏窗口拿到的 Cloudflare clearance 立刻被直连层复用。 */
  SESSION_PARTITION: '',

  // 静态托管的现有 Pages 前端目录（相对于 desktop/ 目录）
  PAGES_DIR: path.resolve(APP_DIR, '..', 'pages'),

  // 本地静态服务绑定（仅回环地址，不暴露到局域网）
  LOCAL_HOST: '127.0.0.1',
  /* 必须固定端口：localStorage / Cache API / Service Worker 都按「含端口的 origin」隔离，
     随机端口会让每次启动都变成新站点，片库、进度、设置与分片缓存全部丢失。
     若端口被占用，直接报错而不是偷偷换端口（换端口等于换一套数据）。 */
  LOCAL_PORT: (() => {
    const raw = Number(process.env.VTB_DESKTOP_PORT || 0);
    return Number.isInteger(raw) && raw > 0 && raw < 65536 ? raw : 8791;
  })(),

  // 大小与超时边界
  MAX_HTML_BYTES: 3 * 1024 * 1024,
  MAX_URL_LENGTH: 2048,
  DIRECT_FETCH_TIMEOUT_MS: 10000,
  HIDDEN_LOAD_TIMEOUT_MS: 20000,
  SILENT_VERIFY_WAIT_MS: 25000,
  MANUAL_VERIFY_WAIT_MS: 90000, // 与 app.js BRIDGE_VERIFY_TIMEOUT 对齐
  VERIFY_HEARTBEAT_MS: 20000,  // 验证期间定期续期页面侧的桥超时

  // 失败退避冷却（毫秒），避免对同一域名高频重开/重试
  COOLDOWN_STEPS_MS: [30000, 60000, 120000],

  // 分层缓存 TTL（毫秒）
  CACHE_TTL: {
    catalog: 5 * 60 * 1000,      // 目录/列表页：5 分钟（新片要看得见）
    detail: 30 * 60 * 1000,      // 影片详情/选集：30 分钟（新增剧集别等 6 小时）
    play: 5 * 60 * 1000,         // 播放页：5 分钟（防盗链地址会过期）
    default: 10 * 60 * 1000,     // 其他页面：10 分钟
  },
  CACHE_MAX_ENTRIES: 250,
  CACHE_MAX_BYTES: 40 * 1024 * 1024,
};
