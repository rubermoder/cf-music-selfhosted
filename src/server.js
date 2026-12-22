/**
 * CF Music 服务入口
 * 静态资源用 sirv（成熟开源中间件），API/音频流/Subsonic 用原生 http
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import sirv from 'sirv';
import { config } from '../config.js';
import { APP_VERSION_LABEL } from './core/version.js';
import { migrateNames } from './core/naming.js';
import { store, flushAll } from './core/store.js';
import { SourceManager } from './core/source-manager.js';
import { warmUp as warmPlatformHealth } from './core/platform-health.js';
import { handleRequest } from './routes/api.js';
import { handleSubsonic } from './routes/subsonic.js';
import { migrateLegacyMediaCache, mediaCacheKey } from './core/cover-proxy.js';
import { serveAudioFile, audioMime } from './core/http-utils.js';

const PUBLIC_DIR = path.join(config.root, 'public');

// sirv：成熟静态文件服务。开发环境禁用缓存；生产环境（NODE_ENV=production）走强缓存，
// 前端资源带内容哈希（index-xxxx.js），改了名字就变，所以可以放心长缓存。
const isProd = process.env.NODE_ENV === 'production';
const serveStatic = sirv(PUBLIC_DIR, { dev: !isProd, single: false, etag: true, maxAge: isProd ? 604800 : 0 });

// 初始化
store.init();
// 旧文件名迁移：平台_ID_音质 → 歌名 - 歌手_音质（幂等，冲突跳过）
{
  const lib = store.getOnlineLibrary();
  const renamed = migrateNames(lib);
  if (renamed) {
    store.saveLibrary(lib);
    console.log(`[naming] 已迁移 ${renamed} 个音频文件名`);
  }
}
// 图片缓存搬家：旧 data/media-cache → music/{covers,avatars}（后台跑，不阻塞启动；幂等）
{
  const avatarKeys = new Set();
  try {
    for (const a of Object.values(store.getArtists() || {})) {
      if (a?.avatar) avatarKeys.add(mediaCacheKey(a.avatar));
    }
  } catch { /* 读不到 artists.json 时全部按封面迁移 */ }
  migrateLegacyMediaCache({ avatarKeys }).catch((err) => console.warn('[media-cache] 迁移异常', err?.message || err));
}
const sourceManager = new SourceManager();
// 平台可用性探测：启动后异步预热（不阻塞监听），供搜索排序优先展示可播平台
warmPlatformHealth(sourceManager);

/** 音频文件流式服务（共享曲库，支持 Range 断点续传；兼容 preview/download 子目录） */
function serveAudio(req, res, pathname) {
  // URL.pathname 保留百分号编码，中文文件名必须解码后才能定位文件
  let sub;
  try {
    sub = decodeURIComponent(pathname.replace(/^\/music\/?/, '')); // xxx.mp3 或 preview/xxx.mp3
  } catch {
    res.writeHead(400);
    return res.end('Bad Request');
  }
  const target = path.resolve(config.paths.music, sub);
  // 目录穿越防护：必须在 music 根目录内
  if (!target.startsWith(path.resolve(config.paths.music) + path.sep) || !fs.existsSync(target) || !fs.statSync(target).isFile()) {
    res.writeHead(404);
    return res.end('Not Found');
  }
  return serveAudioFile(req, res, target, audioMime(path.extname(target)));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const { pathname } = url;

  // Subsonic / OpenSubsonic 协议（手机客户端）
  // 兼容 /rest/xxx.view、/rest/xxx 与 /xxx.view 三种路径习惯
  if (/^\/rest\/[\w]+(?:\.view)?$/.test(pathname) || /^\/[\w]+\.view$/.test(pathname)) {
    handleSubsonic(req, res, url);
    return;
  }

  // API 路由
  if (pathname.startsWith('/api/')) {
    return handleRequest(req, res, sourceManager);
  }

  // 音频文件流式服务
  if (pathname.startsWith('/music/')) {
    return serveAudio(req, res, pathname);
  }

  // 静态资源（sirv）
  return serveStatic(req, res);
});

server.listen(config.server.port, config.server.host, () => {
  console.log('');
  console.log('  ╔════════════════════════════════════════╗');
  console.log(`  ║        CF Music  v${APP_VERSION_LABEL.padEnd(21)}║`);
  console.log('  ╚════════════════════════════════════════╝');
  console.log(`  Web 播放器: http://localhost:${config.server.port}`);
  console.log(`  Subsonic  : http://localhost:${config.server.port}/rest`);
  console.log(`  共享曲库  : ${config.paths.music}`);
  console.log(`  数据目录  : ${config.paths.data}`);
  console.log('');
});

// 优雅退出：
// 1) 先把 debounce 期内还没落盘的脏缓存立即写盘（store 自身也有退出钩子，这里显式兜底）；
// 2) server.close() 停止接收新连接并关闭空闲 keep-alive 连接；
// 3) 若仍有在途请求/流式响应拖着不放（音频流、Subsonic 客户端等），宽限时间到后强制断开再退出，
//    避免 docker stop 默认 10s 超时后发 SIGKILL（Exited 137）导致来不及收尾。
const SHUTDOWN_GRACE_MS = Number(process.env.CFM_SHUTDOWN_TIMEOUT_MS) > 0 ? Number(process.env.CFM_SHUTDOWN_TIMEOUT_MS) : 3000;
let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n[server] 收到 ${signal}，正在关闭...`);
  try {
    flushAll();
  } catch (err) {
    console.error('[server] 关闭前落盘失败', err?.message || err);
  }
  const force = setTimeout(() => {
    console.warn(`[server] 宽限 ${SHUTDOWN_GRACE_MS}ms 已到，强制断开剩余连接`);
    server.closeAllConnections?.();
    process.exit(0);
  }, SHUTDOWN_GRACE_MS);
  server.close(() => {
    clearTimeout(force);
    process.exit(0);
  });
  server.closeIdleConnections?.();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
