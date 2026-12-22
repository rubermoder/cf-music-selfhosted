/**
 * CF Music 配置文件
 * 所有路径基于项目根目录，使用绝对路径更稳妥
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)));
// 曲库根目录：download / preview 与图片缓存的母目录，可用 CFM_MUSIC_DIR 覆盖
const MUSIC_DIR = process.env.CFM_MUSIC_DIR || path.join(ROOT, 'music');
const DATA_DIR = process.env.CFM_DATA_DIR || path.join(ROOT, 'data');

export const config = {
  root: ROOT,
  server: {
    // 本地测试绑定 0.0.0.0，手机同局域网也能访问
    host: process.env.CFM_HOST || '0.0.0.0',
    port: Number(process.env.CFM_PORT) || 27149,
  },
  // 单管理员：首次启动自动创建，用户与密码哈希保存在 data/users.json
  admin: {
    username: process.env.CFM_ADMIN_USER || 'admin',
    // 生产环境务必通过环境变量覆盖
    password: process.env.CFM_ADMIN_PASS || 'cfmusic123456',
  },
  paths: {
    // 允许自定义数据目录（NAS 挂载 / 测试隔离）；默认仍是项目内 data/
    data: DATA_DIR,                                     // 数据根目录（NAS 上 bind mount，持久化）
    music: MUSIC_DIR,                                   // 曲库根目录（NAS: downloads/music）
    preview: path.join(MUSIC_DIR, 'preview'),           // 试听目录：统一 128k 低音质
    download: path.join(MUSIC_DIR, 'download'),         // 下载目录：保存用户选定音质
    sources: path.join(DATA_DIR, 'sources'),            // 音源脚本目录：随 data 持久化，容器重建不丢
    transcode: path.join(DATA_DIR, 'transcode-cache'),  // 浏览器不支持的本地格式（APE 等）转码缓存，随 data 持久化
    legacySources: path.join(ROOT, 'sources'),          // 旧版目录：仅启动时合并迁移，不再写入
    logs: path.join(ROOT, 'logs'),
  },
  library: {
    // 去重键：平台+歌曲ID，例如 wy:123456
    // 同 key 只保留一份音频文件，用户歌单只存 key 引用
    maxConcurrentDownloads: 3,
    allowedQualities: ['128k', '320k', 'flac', 'hires', 'atmos', 'master', 'flac24bit'],
  },
  sandbox: {
    timeoutMs: 20000,       // 音源脚本执行超时
    updateCheck: false,     // 禁止音源脚本自检更新（避免外网噪音）
  },
  security: {
    sessionTtlMs: 7 * 24 * 60 * 60 * 1000, // 登录态 7 天
    passwordMinLength: 6,
  },
};

export default config;
