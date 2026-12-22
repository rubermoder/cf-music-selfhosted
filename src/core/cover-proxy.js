/**
 * 图片代理 + NAS 本地磁盘缓存（Web /api/cover、Subsonic getCoverArt 共用）
 * 规避防盗链与混合内容，域名白名单防 SSRF。
 *
 * 两级缓存（NAS 空间充足，图片只下一次外网）：
 *   1. 内存：最多 200 张 / 10 分钟（避免大曲库把封面全塞进进程内存）
 *   2. 磁盘：与下载歌曲 / 试听缓存同母目录（NAS: downloads/music/）
 *        music/covers/<sha1(url)>.<ext>   专辑封面（在线 + 本地统一）
 *        music/avatars/<sha1(url)>.<ext>  歌手头像
 *      进程重启/重装容器后依然有效（music 卷持久化）；换新 URL 会落新文件，旧文件可事后清理。
 *      旧版本存在 data/media-cache/{covers,local-covers}，启动时由 migrateLegacyMediaCache() 搬过来。
 */
import { COVER_PROXY_TTL_MS as TTL } from './cache-config.js';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import got from 'got';
import { config } from '../../config.js';

export const COVER_HOSTS = [
  'music.126.net', 'kugou.com', 'kuwo.cn', 'qq.com', 'qpic.cn', 'gtimg.cn', 'migu.cn', 'cmvideo.cn', 'hdslb.com', 'douyinpic.com',
];
/** 各图床的 Referer：QQ 系图床（y.gtimg.cn / qpic.cn）需带 y.qq.com，否则部分资源 403 */
function refererFor(target) {
  try {
    const host = new URL(target).hostname;
    if (/(^|\.)gtimg\.cn$|(^|\.)qq\.com$|(^|\.)qpic\.cn$/.test(host)) return 'https://y.qq.com/';
    if (/(^|\.)kugou\.com$/.test(host)) return 'https://www.kugou.com/';
    if (/(^|\.)hdslb\.com$/.test(host)) return 'https://www.bilibili.com/';
    if (/(^|\.)douyinpic\.com$/.test(host)) return 'https://www.douyin.com/';
  } catch { /* 用默认 */ }
  return 'https://music.163.com/';
}

export function coverAllowed(host) {
  return COVER_HOSTS.some((h) => host === h || host.endsWith('.' + h));
}

// ---------------- 内存一级缓存（有上限，避免大曲库把内存吃满） ----------------
const cache = new Map(); // url -> { body, type, at }
const MAX_MEMORY_ENTRIES = 200;
const inflight = new Map(); // url -> Promise

function trimMemory() {
  while (cache.size > MAX_MEMORY_ENTRIES) cache.delete(cache.keys().next().value);
}
function memoryPut(key, entry) {
  cache.delete(key);
  cache.set(key, entry);
  trimMemory();
}

// ---------------- 磁盘二级缓存（music/<namespace>/<key>.<ext>） ----------------
const EXT_BY_TYPE = {
  'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png', 'image/webp': 'webp',
  'image/gif': 'gif', 'image/avif': 'avif', 'image/bmp': 'bmp',
};
const TYPE_BY_EXT = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
  gif: 'image/gif', avif: 'image/avif', bmp: 'image/bmp',
};
const IMAGE_EXTS = Object.keys(TYPE_BY_EXT);
const diskIndexes = new Map(); // namespace -> Map<key, filename>
const legacyIndexes = new Map(); // 旧 data/media-cache/<dir> -> Map<key, filename>（迁移期只读兜底）

/** 命名空间 → 目录名（历史 local-covers 合并进 covers：都算专辑封面） */
function normalizeNs(ns) {
  return ns === 'local-covers' ? 'covers' : ns;
}
function mediaDir(ns) {
  return path.join(config.paths.music, normalizeNs(ns));
}
function legacyBase() {
  return path.join(config.paths.data, 'media-cache');
}
function legacyDirsFor(ns) {
  const n = normalizeNs(ns);
  if (n === 'avatars') return ['covers']; // 旧版头像与在线封面同在 covers 目录
  if (n === 'covers') return ['covers', 'local-covers'];
  return [n];
}
function ensureIndex(ns) {
  const n = normalizeNs(ns);
  let map = diskIndexes.get(n);
  if (map) return map;
  map = new Map();
  try {
    for (const f of fs.readdirSync(mediaDir(n))) {
      if (f.endsWith('.tmp')) continue;
      const dot = f.lastIndexOf('.');
      if (dot > 0) map.set(f.slice(0, dot), f);
    }
  } catch { /* 目录还不存在 */ }
  diskIndexes.set(n, map);
  return map;
}
function ensureLegacyIndex(dirName) {
  let map = legacyIndexes.get(dirName);
  if (map) return map;
  map = new Map();
  try {
    for (const f of fs.readdirSync(path.join(legacyBase(), dirName))) {
      if (f.endsWith('.tmp')) continue;
      const dot = f.lastIndexOf('.');
      if (dot > 0) map.set(f.slice(0, dot), f);
    }
  } catch { /* 旧目录不存在（已迁移或全新安装） */ }
  legacyIndexes.set(dirName, map);
  return map;
}
function readImageFrom(dir, name) {
  try {
    const body = fs.readFileSync(path.join(dir, name));
    if (!body.length) return null;
    const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
    return { body, type: TYPE_BY_EXT[ext] || 'image/jpeg', file: path.join(dir, name) };
  } catch {
    return null;
  }
}

/** 稳定的缓存键：URL / 云盘路径的 sha1（十六进制） */
export function mediaCacheKey(raw) {
  return crypto.createHash('sha1').update(String(raw || '')).digest('hex');
}

/** 读磁盘缓存；命中返回 { body: Buffer, type, file }，未命中返回 null */
export function readDiskImage(ns, key) {
  const n = normalizeNs(ns);
  const map = ensureIndex(n);
  const name = map.get(key);
  if (name) {
    const hit = readImageFrom(mediaDir(n), name);
    if (hit) return hit;
    map.delete(key);
  }
  // 头像优先找 avatars，没命中再看 covers（未迁移/旧客户端缓存进去的头像也能命中）
  if (n === 'avatars') {
    const cmap = ensureIndex('covers');
    const cname = cmap.get(key);
    if (cname) {
      const hit = readImageFrom(mediaDir('covers'), cname);
      if (hit) return hit;
      cmap.delete(key);
    }
  }
  // 启动后迁移完成前（或迁移失败）兜底读旧 data/media-cache，避免重复下载
  for (const dirName of legacyDirsFor(n)) {
    const lmap = ensureLegacyIndex(dirName);
    const lname = lmap.get(key);
    if (!lname) continue;
    const hit = readImageFrom(path.join(legacyBase(), dirName), lname);
    if (hit) return hit;
    lmap.delete(key);
  }
  return null;
}

/** 写磁盘缓存（原子写：先写 .tmp 再 rename，避免半截文件被当成有效缓存） */
export function writeDiskImage(ns, key, type, body) {
  const n = normalizeNs(ns);
  try {
    const ext = EXT_BY_TYPE[String(type || '').toLowerCase().split(';')[0].trim()] || 'jpg';
    const dir = mediaDir(n);
    fs.mkdirSync(dir, { recursive: true });
    const name = `${key}.${ext}`;
    const file = path.join(dir, name);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, body);
    fs.renameSync(tmp, file);
    ensureIndex(n).set(key, name);
    return true;
  } catch (err) {
    console.warn('[media-cache] 写入失败', n, err.message);
    return false;
  }
}

/**
 * 取图片二进制；非图片或网络失败返回 null。调用方需先校验 URL 与白名单。
 * @param {{ ns?: 'covers' | 'avatars' }} [opts] 落盘目录：默认 covers（专辑封面），头像传 avatars
 */
export async function fetchCover(target, opts = {}) {
  const ns = normalizeNs(opts.ns || 'covers');
  let cached = cache.get(target);
  if (cached && Date.now() - cached.at <= TTL) return cached;

  // 磁盘缓存（NAS 本地）：进程重启后仍命中，不再走外网
  const key = mediaCacheKey(target);
  const disk = readDiskImage(ns, key);
  if (disk) {
    const entry = { body: disk.body, type: disk.type, at: Date.now() };
    memoryPut(target, entry);
    return entry;
  }

  if (inflight.has(target)) return inflight.get(target);
  const task = (async () => {
    const resp = await got(target, {
      responseType: 'buffer', timeout: { request: 8000 },
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; WOW64) AppleWebKit/537.36 Chrome/69.0 Safari/537.36',
        Referer: refererFor(target),
      },
    });
    const type = String(resp.headers['content-type'] || 'image/jpeg');
    if (!type.startsWith('image/')) return null;
    const body = resp.body;
    if (!body?.length) return null;
    writeDiskImage(ns, key, type, body);
    const entry = { body, type, at: Date.now() };
    memoryPut(target, entry);
    return entry;
  })().finally(() => inflight.delete(target));
  inflight.set(target, task);
  return task;
}

/**
 * 一次性迁移：把旧 data/media-cache/{covers,local-covers} 的图片搬到 music/{covers,avatars}。
 * - 已知歌手头像 URL 的 sha1（avatarKeys）→ avatars；其余 → covers；local-covers → covers
 * - 跨卷挂载（data 与 music 位于不同磁盘）不能 rename，自动退回复制 + 删除
 * - 幂等：目标已存在则删掉旧文件；迁移失败的旧文件保留，靠 readDiskImage 旧目录兜底继续可读
 * @param {{ avatarKeys?: Set<string>, concurrency?: number }} [opts]
 */
export async function migrateLegacyMediaCache({ avatarKeys = new Set(), concurrency = 4 } = {}) {
  const base = legacyBase();
  if (!fs.existsSync(base)) return { moved: 0, deduped: 0, failed: 0, skipped: true };
  const jobs = [];
  // 去重遍历旧目录：covers（在线封面 + 头像混合）、local-covers（本地专辑封面）、avatars（以防万一）
  for (const oldName of new Set(['covers', 'local-covers', 'avatars'])) {
    const dir = path.join(base, oldName);
    if (!fs.existsSync(dir)) continue;
    let files = [];
    try { files = fs.readdirSync(dir); } catch { continue; }
    for (const f of files) {
      if (f.endsWith('.tmp') || f.endsWith('.part')) continue;
      const src = path.join(dir, f);
      try { if (!fs.statSync(src).isFile()) continue; } catch { continue; }
      const dot = f.lastIndexOf('.');
      if (dot <= 0) continue;
      const key = f.slice(0, dot);
      const targetNs = oldName === 'avatars' || (oldName === 'covers' && avatarKeys.has(key)) ? 'avatars' : 'covers';
      jobs.push({ src, oldName, key, name: f, targetNs });
    }
  }
  if (!jobs.length) {
    for (const oldName of ['covers', 'local-covers', 'avatars']) {
      try { fs.rmdirSync(path.join(base, oldName)); } catch { /* 非空或不存在 */ }
    }
    try { fs.rmdirSync(base); } catch { /* 非空或不存在 */ }
    return { moved: 0, deduped: 0, failed: 0, skipped: true };
  }
  let moved = 0; let deduped = 0; let failed = 0;
  let next = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const j = jobs[next++];
      const dir = mediaDir(j.targetNs);
      const dest = path.join(dir, j.name);
      try {
        fs.mkdirSync(dir, { recursive: true });
        if (fs.existsSync(dest)) {
          fs.unlinkSync(j.src);
          deduped++;
        } else {
          try {
            fs.renameSync(j.src, dest);
          } catch (err) {
            if (err?.code !== 'EXDEV') throw err;
            fs.copyFileSync(j.src, dest);
            fs.unlinkSync(j.src);
          }
          moved++;
        }
        const idx = diskIndexes.get(j.targetNs);
        if (idx) idx.set(j.key, j.name);
      } catch (err) {
        failed++;
        console.warn('[media-cache] 迁移失败', j.src, err.message);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, 8)) }, worker));
  // 清理空目录（非空则保留）
  for (const oldName of ['covers', 'local-covers', 'avatars']) {
    try { fs.rmdirSync(path.join(base, oldName)); } catch { /* 非空或不存在 */ }
  }
  try { fs.rmdirSync(base); } catch { /* 非空 */ }
  console.log(`[media-cache] 旧缓存迁移到 ${config.paths.music}/{covers,avatars}：移动 ${moved}，去重 ${deduped}，失败 ${failed}`);
  return { moved, deduped, failed, skipped: false };
}
