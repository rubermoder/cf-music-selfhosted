/**
 * 数据持久化层：用 JSON 文件存储，零依赖
 * 数据模型：
 *   users     - 前端用户 { id, username, passwordHash, salt, createdAt, isAdmin }
 *   library   - 共享曲库索引 { [songKey]: { key, platform, songId, title, artist,
 *               file, quality, size, addedAt, refCount,
 *               preview: {file,quality,size}|null, download: {file,quality,size}|null } }
 *               preview = 试听低音质(128k)，download = 用户选定音质；file 始终指向 download 优先的高音质文件
 *   playlists - 用户歌单 { [userId]: { favorite: [songKey], lists: { [name]: [songKey] } } }
 *   artists   - 艺术家头像元数据 { [规范化名]: { name, avatar, platform, artistId,
 *               hits, createdAt, updatedAt, lastHitAt } }；本地优先，避免重复远程查询
 *   albums    - 专辑封面元数据 { [规范化名]: { name, cover, artist, platform, priority,
 *               hits, createdAt, updatedAt, lastHitAt } }；搜索结果按权重落库
 *   previewCache - 试听缓存独立索引 { [songKey]: { key,platform,songId,title,artist,album,cover,
 *               sources, preview:{file,quality,size,duration,bitrate}, file, quality, size, addedAt } }
 *               试听(128k)与共享曲库彻底分离：试听不再写入 library.json，删除不影响用户下载资产
 *   cacheSettings - 试听缓存容量设置 { maxTracks, maxBytes }
 */
import { STORE_FLUSH_DEBOUNCE_MS as FLUSH_DEBOUNCE_MS, STORE_FLUSH_INTERVAL_MS as FLUSH_INTERVAL_MS, PREVIEW_MAX_TRACKS, PREVIEW_MAX_BYTES } from './cache-config.js';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../../config.js';
import { getLocalEntries, getLocalIndexVersion } from './local-library.js';
import { randomAvatarSeed } from './user-avatar.js';

const DATA_DIR = config.paths.data;
const FILES = {
  users: path.join(DATA_DIR, 'users.json'),
  library: path.join(DATA_DIR, 'library.json'),
  playlists: path.join(DATA_DIR, 'playlists.json'),
  artists: path.join(DATA_DIR, 'artists.json'),
  albums: path.join(DATA_DIR, 'albums.json'),
  site: path.join(DATA_DIR, 'site-config.json'),
  previewCache: path.join(DATA_DIR, 'preview-cache.json'),
  cacheSettings: path.join(DATA_DIR, 'cache-settings.json'),
};

/** 试听缓存默认容量：50 首 / 200MB（可在后台调整） */
export const DEFAULT_CACHE_SETTINGS = { maxTracks: PREVIEW_MAX_TRACKS, maxBytes: PREVIEW_MAX_BYTES };

function readJson(file, fallback) {
  try {
    if (!fs.existsSync(file)) return fallback;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    console.error('[store] 读取失败', file, err.message);
    return fallback;
  }
}

function writeJson(file, data) {
  // 原子写：先写临时文件再改名，避免中途断电损坏数据
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

/**
 * 内存缓存文件：启动载入一次，读走内存（零 IO），写标记 dirty 后 debounce 合并落盘。
 * 为大量曲目准备——曲库上千首时不再每次 readFileSync + JSON.parse 全量解析。
 * 三级保障不丢数据：① 写后 200ms debounce 落盘；② 每 10s 定时 flush 所有 dirty；
 * ③ 进程退出（SIGINT/SIGTERM/exit）同步 flush。始终保留原子写。
 */

class CachedFile {
  constructor(file, fallback = {}) {
    this.file = file;
    this.data = readJson(file, fallback);
    this.dirty = false;
    this.timer = null;
    this.lastFlushError = null;
  }

  /** 返回内存对象引用：调用方 get→改→save 的既有模式天然高效且安全 */
  get() {
    return this.data;
  }

  /** 标记脏并 debounce 落盘；多次 save 合并成一次写 */
  save() {
    this.dirty = true;
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush();
    }, FLUSH_DEBOUNCE_MS);
  }

  /** 立即同步落盘（定时/退出时用） */
  flush() {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    if (!this.dirty) return;
    try {
      writeJson(this.file, this.data);
      this.dirty = false;
      this.lastFlushError = null;
    } catch (err) {
      this.lastFlushError = err.message;
      console.error('[store] 落盘失败', this.file, err.message);
    }
  }
}

// 各 JSON 的内存缓存实例（users / library / playlists / artists / albums / site / previewCache / cacheSettings）；init() 里填充
const cache = {};
let flushTimer = null;
let exitHooksInstalled = false;
let mergedLibraryCache = null;
let mergedLibraryKey = '';

/** 启动：初始化缓存 + 定时 flush + 退出兜底 flush（定时器与退出钩子都只注册一次） */
function initCache() {
  for (const [name, file] of Object.entries(FILES)) {
    cache[name] = new CachedFile(file, {});
  }
  if (!flushTimer) {
    flushTimer = setInterval(() => {
      for (const cf of Object.values(cache)) cf.flush();
    }, FLUSH_INTERVAL_MS);
    flushTimer.unref?.(); // 不阻止进程退出
  }
  if (!exitHooksInstalled) {
    exitHooksInstalled = true;
    // 进程退出兜底：确保所有 dirty 数据落盘
    for (const sig of ['SIGINT', 'SIGTERM']) {
      process.on(sig, () => {
        for (const cf of Object.values(cache)) cf.flush();
      });
    }
    process.on('exit', () => {
      for (const cf of Object.values(cache)) cf.flush();
    });
  }
}

/** 排障：暴露缓存状态给管理端 */
export function cacheStats() {
  return Object.fromEntries(Object.entries(cache).map(([name, cf]) => [name, {
    dirty: cf.dirty,
    error: cf.lastFlushError,
    keys: Array.isArray(cf.data) ? cf.data.length : Object.keys(cf.data || {}).length,
  }]));
}

/** 管理端：立即把所有脏缓存落盘，返回落盘后状态 */
export function flushAll() {
  for (const cf of Object.values(cache)) cf.flush();
  return cacheStats();
}

/** 管理端：统计目录下的文件数与总字节数（只读，失败返回 0） */
export function dirStats(dir) {
  const result = { files: 0, bytes: 0 };
  try {
    if (!fs.existsSync(dir)) return result;
    for (const name of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, name.name);
      if (name.isDirectory()) {
        const sub = dirStats(full);
        result.files += sub.files;
        result.bytes += sub.bytes;
      } else if (name.isFile()) {
        result.files += 1;
        try { result.bytes += fs.statSync(full).size; } catch { /* 忽略竞态删除 */ }
      }
    }
  } catch { /* 目录不可读时返回 0，不影响管理页渲染 */ }
  return result;
}

export function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return { salt, hash };
}

export function verifyPassword(password, salt, hash) {
  const candidate = crypto.scryptSync(password, salt, 64).toString('hex');
  const expected = Buffer.from(String(hash || ''));
  // timingSafeEqual 要求两侧等长：脏数据（历史导入/被截断的 hash）不能抛错，
  // 否则登录接口会 500 而不是正常的「密码错误」。
  if (expected.length !== Buffer.byteLength(candidate)) return false;
  return crypto.timingSafeEqual(Buffer.from(candidate), expected);
}

export const store = {
  /** @param {{ bootstrapAdmin?: boolean }} [opts] bootstrapAdmin=false 供自检进程跳过默认管理员创建与日志 */
  init(opts = {}) {
    const bootstrapAdmin = opts.bootstrapAdmin !== false;
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.mkdirSync(config.paths.music, { recursive: true });
    fs.mkdirSync(config.paths.preview, { recursive: true });
    fs.mkdirSync(config.paths.download, { recursive: true });
    fs.mkdirSync(config.paths.sources, { recursive: true });
    fs.mkdirSync(config.paths.logs, { recursive: true });

    // 初始化内存缓存（载入一次）；不存在的文件先落空壳再建缓存
    for (const file of Object.values(FILES)) {
      if (!fs.existsSync(file)) writeJson(file, {});
    }
    initCache();

    // 迁移旧版：根目录散落的音频文件归入 download/，避免重复占用
    this._migrateLegacyFiles();
    // 迁移试听缓存：library 里「只有 preview、没有 download」的条目迁到独立缓存索引，
    // 让共享曲库只保留用户主动下载的内容（一次性，迁完不再重复）
    this._migratePreviewFromLibrary();

    // 兼容旧数据：为没有 subsonicPass / avatarSeed 的用户补齐
    const users = this.getUsers();
    let migrated = false;
    for (const u of Object.values(users)) {
      if (!u.subsonicPass) {
        u.subsonicPass = crypto.randomBytes(9).toString('base64url').slice(0, 12);
        migrated = true;
      }
      // 随机 SVG 头像种子：每个用户固定一个正整数，决定配色与图案
      if (!Number.isInteger(u.avatarSeed)) {
        u.avatarSeed = randomAvatarSeed();
        migrated = true;
      }
      // 强制改密兜底：未配置 CFM_ADMIN_PASS 且管理员口令仍是内置默认值 → 标记首次登录必须改密
      // （新库在创建时直接打标；旧库升级时在这里补标；管理员改过密码或用了环境变量口令则不标）
      if (u.isAdmin && !process.env.CFM_ADMIN_PASS && !u.mustChangePassword && verifyPassword(config.admin.password, u.salt, u.hash)) {
        u.mustChangePassword = true;
        migrated = true;
      }
    }
    if (migrated) this.saveUsers(users);

    // 首次启动创建单管理员（自检进程跳过，避免无意义写入与启动日志噪音）
    const adminExists = Object.values(users).some((u) => u.isAdmin);
    if (bootstrapAdmin && !adminExists) {
      const { salt, hash } = hashPassword(config.admin.password);
      const id = 'admin-' + crypto.randomUUID().slice(0, 8);
      users[id] = {
        id,
        username: config.admin.username,
        salt,
        hash,
        // Subsonic 客户端专用密码（token 认证需要可逆的密钥）
        subsonicPass: crypto.randomBytes(9).toString('base64url').slice(0, 12),
        avatarSeed: randomAvatarSeed(),
        isAdmin: true,
        createdAt: Date.now(),
      };
      // 未用 CFM_ADMIN_PASS 指定口令（用的内置默认值）→ 首次登录强制修改密码
      const fromEnv = Boolean(process.env.CFM_ADMIN_PASS);
      if (!fromEnv) users[id].mustChangePassword = true;
      this.saveUsers(users);
      // 口令绝不进日志（长期铁律）：只说明账号已创建与口令来源，不回显口令本身
      console.log(
        `[store] 已创建管理员 ${config.admin.username}（口令来源：${fromEnv ? 'CFM_ADMIN_PASS 环境变量' : '开发默认值，首次登录将强制修改密码'}）`
      );
    }
  },

  /** 迁移旧版数据：根目录音频→download/；旧条目补 preview/download 结构 */
  _migrateLegacyFiles() {
    const lib = this.getOnlineLibrary();
    let changed = false;
    for (const [key, song] of Object.entries(lib)) {
      // 旧条目：只有 file 字段，没有 download 槽。
      // 但若已有 preview 槽且 file 指向 preview/ 目录，说明 file 只是试听文件，
      // 不能误登记成 download（否则试听后点高音质下载会被「已存在 128k」挡住）。
      const fileInPreviewDir = String(song.file || '').replace(/\\/g, '/').includes('/preview/');
      if (song.file && !song.download && !(song.preview?.file && fileInPreviewDir)) {
        const oldPath = song.file;
        // 若文件在 music 根目录（不在 preview/download 子目录），移动它
        let finalPath = oldPath;
        if (path.dirname(oldPath) === path.resolve(config.paths.music) && fs.existsSync(oldPath)) {
          const dest = path.join(config.paths.download, path.basename(oldPath));
          try {
            if (!fs.existsSync(dest)) fs.renameSync(oldPath, dest);
            finalPath = dest;
          } catch { /* 移动失败则保留原位 */ }
        }
        song.download = {
          file: finalPath,
          quality: song.quality || '320k',
          size: song.size,
          duration: song.duration,
          bitrate: song.bitrate,
        };
        song.preview = null;
        song.file = finalPath; // Subsonic 兼容：指向主（下载）文件
        changed = true;
      } else if (song.download) {
        // 自愈：历史脏数据里 download 槽误指向 preview/ 的低音质(128k)文件。
        // 它本质是试听缓存，不能当作已下载高音质复用（会导致点 FLAC 提示「已存在 128k」）。
        // 归位到 preview 槽并清空 download，下次下载更高音质时正常落盘。
        const dlFile = String(song.download.file || '').replace(/\\/g, '/');
        const inPreviewDir = dlFile.includes('/preview/');
        const lowQuality = String(song.download.quality || '').toLowerCase() === '128k';
        if (inPreviewDir && lowQuality && fs.existsSync(song.download.file)) {
          const previewInfo = { ...song.download, quality: '128k' };
          song.preview = previewInfo;
          song.download = null;
          song.file = previewInfo.file;
          song.quality = '128k';
          changed = true;
        }
        // 已有下载文件时不再保留 preview 缓存：试听直接复用 download，避免重复占用
        if (song.preview?.file && song.download?.file) {
          const previewFile = song.preview.file;
          // 老数据里 preview/download 可能指向同一文件，此时只能清空槽位、不能删文件
          if (previewFile !== song.download.file) {
            try { if (fs.existsSync(previewFile)) fs.unlinkSync(previewFile); } catch { /* 删除失败则保留数据一致 */ }
          }
          if (song.file === previewFile) song.file = song.download.file;
          song.preview = null;
          changed = true;
        } else if (song.preview !== null) {
          // 归一化：旧条目可能没有 preview 字段，统一成 null。
          // 只有真的发生变化才标记 dirty，否则每次启动都会全量重写 library.json。
          song.preview = null;
          changed = true;
        }
      }
    }
    // 根目录残留的孤儿音频（无库记录）也一并归入 download/
    try {
      for (const f of fs.readdirSync(config.paths.music)) {
        const full = path.join(config.paths.music, f);
        if (fs.statSync(full).isFile() && /\.(mp3|flac|m4a)$/i.test(f)) {
          const dest = path.join(config.paths.download, f);
          if (!fs.existsSync(dest)) fs.renameSync(full, dest);
        }
      }
    } catch { /* 忽略 */ }
    if (changed) this.saveLibrary(lib);
  },

  /* ==================== 试听缓存（与共享曲库彻底分离） ==================== */

  /** 迁移：library 里「只有 preview 槽、无 download 槽」的纯试听条目 → 独立缓存索引。
   *  共享曲库只保留用户主动下载的音乐；用户歌单里的 key 引用保留（播放时可在线重解析）。
   *  一次性：迁完后 library 无此类条目，后续启动直接跳过。 */
  _migratePreviewFromLibrary() {
    const lib = this.getOnlineLibrary();
    const cacheIndex = this.getPreviewCache();
    let migrated = 0;
    for (const [key, entry] of Object.entries(lib)) {
      const preview = entry?.preview;
      if (!preview?.file || (entry.download && entry.download.file)) continue;
      if (Object.prototype.hasOwnProperty.call(cacheIndex, key)) continue;
      cacheIndex[key] = {
        key,
        platform: entry.platform,
        songId: entry.songId,
        title: entry.title,
        artist: entry.artist,
        album: entry.album,
        cover: entry.cover,
        sources: Array.isArray(entry.sources) ? entry.sources : undefined,
        preview,
        file: preview.file,
        quality: preview.quality || '128k',
        size: preview.size || 0,
        addedAt: entry.addedAt || Date.now(),
      };
      delete lib[key];
      migrated++;
    }
    if (migrated) {
      this.savePreviewCache(cacheIndex);
      this.saveLibrary(lib);
      console.log(`[store] 已把 ${migrated} 首试听缓存从共享曲库迁出`);
    }
  },

  getPreviewCache() { return cache.previewCache.get(); },
  savePreviewCache(index) { cache.previewCache.data = index; cache.previewCache.save(); },
  getCacheSettings() {
    const s = cache.cacheSettings.get() || {};
    return {
      maxTracks: Number.isFinite(s.maxTracks) && s.maxTracks > 0 ? s.maxTracks : DEFAULT_CACHE_SETTINGS.maxTracks,
      maxBytes: Number.isFinite(s.maxBytes) && s.maxBytes > 0 ? s.maxBytes : DEFAULT_CACHE_SETTINGS.maxBytes,
    };
  },
  saveCacheSettings(s) { cache.cacheSettings.data = s; cache.cacheSettings.save(); },

  /**
   * 容量淘汰：数量或字节数任一超限，即按 addedAt 升序删除最旧的，直到两者都达标。
   * 只删 preview 目录内的文件 + 索引条目，绝不触碰共享曲库 / 下载曲库。
   * @returns {{evicted: string[], freedBytes: number}}
   */
  prunePreviewCache() {
    const settings = this.getCacheSettings();
    const index = this.getPreviewCache();
    let list = Object.values(index).sort((a, b) => (a.addedAt || 0) - (b.addedAt || 0));
    let tracks = list.length;
    let bytes = list.reduce((n, e) => n + Number(e.size || e.preview?.size || 0), 0);
    const evicted = [];
    let freedBytes = 0;
    const previewRoot = path.resolve(config.paths.preview) + path.sep;
    for (const e of list) {
      // 触发条件为 OR：曲目数超限「或」字节数超限，任意一个先到即淘汰最旧的，
      // 直到两个指标都回到上限内才停止（不是两个都超才清理）。
      const overTracks = tracks > settings.maxTracks;
      const overBytes = bytes > settings.maxBytes;
      if (!overTracks && !overBytes) break;
      const file = e?.preview?.file || e?.file;
      try {
        if (file && path.resolve(file).startsWith(previewRoot) && fs.existsSync(file)) {
          fs.unlinkSync(file); // 删除失败时仍清索引，避免僵尸条目反复占位
        }
      } catch { /* 忽略删除失败 */ }
      const size = Number(e.size || e.preview?.size || 0);
      bytes -= size;
      freedBytes += size;
      tracks--;
      delete index[e.key];
      evicted.push(e.key);
    }
    if (evicted.length) this.savePreviewCache(index);
    return { evicted, freedBytes };
  },

  /** 一键清空试听缓存：删 preview 目录内所有文件 + 清空索引（不动 download/ 与共享曲库） */
  clearPreviewCache() {
    const index = this.getPreviewCache();
    const keys = Object.keys(index);
    let files = 0;
    let freedBytes = 0;
    const previewRoot = path.resolve(config.paths.preview);
    // 先按索引精准删除
    for (const e of Object.values(index)) {
      const file = e?.preview?.file || e?.file;
      try {
        if (file && path.resolve(file).startsWith(previewRoot + path.sep) && fs.existsSync(file)) {
          freedBytes += fs.statSync(file).size;
          fs.unlinkSync(file);
          files++;
        }
      } catch { /* 忽略 */ }
    }
    // 再扫目录清理孤儿文件（索引丢失的历史残留），只处理根目录音频文件
    try {
      for (const name of fs.readdirSync(previewRoot)) {
        const full = path.join(previewRoot, name);
        if (!fs.statSync(full).isFile() || !/\.(mp3|m4a|flac|aac|ogg)$/i.test(name)) continue;
        try {
          freedBytes += fs.statSync(full).size;
          fs.unlinkSync(full);
          files++;
        } catch { /* 忽略 */ }
      }
    } catch { /* 目录不可读忽略 */ }
    cache.previewCache.data = {};
    cache.previewCache.save();
    return { cleared: keys.length, files, freedBytes };
  },

  getUsers() { return cache.users.get(); },
  saveUsers(users) { cache.users.data = users; cache.users.save(); },

  /** 仅在线下载曲库（library.json 原始内容），内部写路径使用 */
  getOnlineLibrary() { return cache.library.get(); },

  /**
   * 曲库合并视图：library.json（在线下载） + local-index.json（CD2 只读云盘索引）
   * - 返回值是内存缓存快照；本地条目只读（platform='local' / readonly）
   * - 重建时机：saveLibrary / reloadIndex / bumpLibraryVersion 后版本号变化
   * - 写回请走 saveLibrary(lib)，会自动剔除所有 local 条目，只落在线曲库
   */
  getLibrary() {
    const online = cache.library.get();
    const local = getLocalEntries();
    if (!local.length) return online;
    const ver = `${this.libraryVersion}:${getLocalIndexVersion()}`;
    if (mergedLibraryCache && mergedLibraryKey === ver) return mergedLibraryCache;
    const merged = { ...online };
    for (const e of local) {
      if (!merged[e.key]) merged[e.key] = e;
    }
    mergedLibraryCache = merged;
    mergedLibraryKey = ver;
    return merged;
  },
  /** 曲库版本号：每次写入递增，供上层缓存（如歌手详情/全量曲库）判断失效。
   *  进程内单调递增即可，重启后从 0 开始也没问题——上层缓存同样随进程销毁。 */
  libraryVersion: 0,
  /** 本地索引重建后手动失效上层缓存（不落盘、不改 library.json） */
  bumpLibraryVersion() { this.libraryVersion++; mergedLibraryCache = null; mergedLibraryKey = ''; },
  saveLibrary(lib) {
    // 合并视图里含只读 local 条目：写回磁盘前一律剔除，只保留在线曲库
    const online = {};
    for (const [k, v] of Object.entries(lib || {})) {
      if (v?.readonly || v?.local || v?.platform === 'local' || String(k).startsWith('local:')) continue;
      online[k] = v;
    }
    cache.library.data = online;
    cache.library.save();
    this.libraryVersion++;
    mergedLibraryCache = null;
    mergedLibraryKey = '';
  },

  getPlaylists() { return cache.playlists.get(); },
  savePlaylists(p) { cache.playlists.data = p; cache.playlists.save(); },

  /** 站点全局配置（登录页样式等）：未登录可读，管理员可改 */
  getSiteConfig() { return cache.site.get(); },
  saveSiteConfig(s) { cache.site.data = s; cache.site.save(); },

  /** 艺术家头像元数据（本地数据库）：按规范化名分组，永久缓存 */
  getArtists() { return cache.artists.get(); },
  saveArtists(artists) { cache.artists.data = artists; cache.artists.save(); },

  /** 专辑封面元数据（本地数据库）：按规范化专辑名分组 */
  getAlbums() { return cache.albums.get(); },
  saveAlbums(albums) { cache.albums.data = albums; cache.albums.save(); },

  /** 生成共享曲库去重键：平台:歌曲ID */
  songKey(platform, songId) {
    return `${String(platform).toLowerCase()}:${String(songId)}`;
  },

  /** 用户歌单：只存 key 引用，不存音频 */
  getUserPlaylist(userId) {
    const all = this.getPlaylists();
    return all[userId] || { favorite: [], lists: {} };
  },
  saveUserPlaylist(userId, pl) {
    const all = this.getPlaylists();
    all[userId] = pl;
    this.savePlaylists(all);
  },
};
