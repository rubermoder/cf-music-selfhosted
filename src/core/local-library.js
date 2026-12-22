/**
 * 本地曲库索引器（只读）
 *
 * 数据来源：CD2 的 WebDAV（只读账号），根路径指向音乐目录。
 * 只做「读目录 + 读文件大小」，不写任何云盘文件，不挂载、不复制音频。
 *
 * 产物：data/local-index.db（node:sqlite，首选）或 data/local-index.json（无 sqlite 时回退）
 *   逻辑结构一致：{ meta: { version, builtAt, tookMs, root, counts }, tracks: { [key]: track } }
 *   旧 local-index.json 首次启动自动迁移到 SQLite，并改名 .bak 留作备份（见 local-index-store.js）
 *
 * track 字段（刻意保持扁平、可读，方便人工核对）：
 *   key        'local:<songId>'
 *   songId     relPath 的稳定哈希（重扫不变）
 *   path       相对曲库根的路径，如 '中文音乐/G.E.M. 邓紫棋/xxx/yyy.flac'
 *   title/artist/album/genre/disc/year
 *   ext/size
 *   hasLyric / hasCover  同目录旁车是否存在
 *
 * 设计约束（来自实测）：
 *   1. CD2 不支持 Depth: infinity（403），必须逐层 PROPFIND；
 *   2. mtime 是 CD2 同步时间（全部相同），不能用于增量检测，只用 path + size；
 *   3. 音频有 13.5% 位于 CD1/CD2 子目录，解析必须递归；
 *   4. 目录深度固定为 分类/歌手/专辑/[CDn]/文件。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { config } from '../../config.js';
import { readDiskImage, writeDiskImage, mediaCacheKey } from './cover-proxy.js';
import { isWarmed, markWarmed } from './warm-index.js';
import { loadStoredIndex, saveStoredIndex, activeIndexFile } from './local-index-store.js';

const AUDIO_EXT = new Set(['.flac', '.mp3', '.m4a', '.wav', '.ape', '.ogg', '.aac', '.wma', '.dsf', '.dff', '.aiff']);
const COVER_NAMES = new Set(['cover.jpg', 'cover.jpeg', 'cover.png', 'folder.jpg', 'folder.jpeg', 'folder.png', 'front.jpg', 'album.jpg']);
/** 索引结构版本：2 = 每条 track 额外记录实际文件名 coverName/lyricName；低于此版本需重扫 */
export const INDEX_VERSION = 2;

/** 用户主动中止扫描：与网络超时/认证失败区分，保证不写新索引、不误报失败 */
export class ScanCancelledError extends Error {
  constructor(message = '扫描已中止') {
    super(message);
    this.name = 'ScanCancelledError';
  }
}

/**
 * 运行时配置优先级：环境变量 > data/local-library.json > 默认值
 * 凭据只允许放在 data/（已被 .gitignore 忽略）或环境变量里，不进仓库。
 *
 * 多目录模型（2026-12-15 一期）：配置里的 mounts[] 每个条目：
 *   id          稳定标识（默认 'default'）；参与 meta 统计与 webhook 定位
 *   name        展示名
 *   davRoot     云盘完整路径（CD2 虚拟根下），用于 cloudPath 拼 /static 直链 + webhook 前缀匹配
 *   scanRoot    PROPFIND 起点（相对 WebDAV 用户根）。新 root=/ 用户时 = davRoot
 *   stripPrefix 从 PROPFIND 结果里剥离的前缀，得到「相对 mount 路径」→ songIdOf 的输入（必须稳定）
 *   enabled     关闭后其条目不进入合并视图（索引数据不删）
 *
 * 向后兼容：配置若没有 mounts[] 字段（旧单目录部署），自动降级为 legacy 模式——
 *   scanRoot=stripPrefix=rootPath（默认''），davRoot=cloudPrefix，与改造前行为逐字节一致，
 *   现有 3.2 万首 key / 歌单引用不受影响。
 */
const DEFAULT_DAV_ROOT = '115open(336430593)/700 - 套装精品大包/吉辰音乐大包V9版本';
function normalizeRel(x) { return String(x ?? '').replace(/^\/+|\/+$/g, ''); }

export function loadSettings() {
  const file = path.join(config.paths.data, 'local-library.json');
  let fileCfg = {};
  try {
    if (fs.existsSync(file)) fileCfg = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    console.warn('[local] 配置读取失败，使用默认值', err.message);
  }
  const env = process.env;
  const rootPath = normalizeRel(env.CFM_LOCAL_ROOT ?? fileCfg.rootPath ?? '');
  const cloudPrefix = normalizeRel(env.CFM_LOCAL_PREFIX || fileCfg.cloudPrefix || DEFAULT_DAV_ROOT);
  let mounts;
  if (Array.isArray(fileCfg.mounts) && fileCfg.mounts.length) {
    // 新多目录配置：一个 root=/ 只读账号，davRoot = CD2 虚拟根完整路径
    mounts = fileCfg.mounts.map((m, i) => {
      const davRoot = normalizeRel(m.davRoot ?? '');
      return {
        id: String(m.id || `mount-${i + 1}`),
        name: String(m.name || davRoot.split('/').pop() || `目录 ${i + 1}`),
        davRoot,
        scanRoot: normalizeRel(m.scanRoot ?? davRoot),
        stripPrefix: normalizeRel(m.stripPrefix ?? m.scanRoot ?? davRoot),
        enabled: m.enabled !== false,
      };
    }).filter((m) => m.davRoot);
  } else {
    // legacy：单目录，PROPFIND 起点=rootPath（DAV 用户根已锁在音乐目录），songId 输入=f.path
    mounts = [{ id: 'default', name: '本地曲库', davRoot: cloudPrefix, scanRoot: rootPath, stripPrefix: rootPath, enabled: true }];
  }
  return {
    enabled: (env.CFM_LOCAL_ENABLED ?? fileCfg.enabled ?? '1') !== '0',
    baseUrl: String(env.CFM_LOCAL_BASE || fileCfg.baseUrl || 'http://127.0.0.1:19798').replace(/\/+$/, ''),
    rootPath,
    cloudPrefix,
    mounts,
    legacyMode: !Array.isArray(fileCfg.mounts),
    davUser: env.CFM_LOCAL_USER || fileCfg.davUser || '',
    davPass: env.CFM_LOCAL_PASS || fileCfg.davPass || '',
    concurrency: Number(env.CFM_LOCAL_CONCURRENCY || fileCfg.concurrency) || 8,
    timeoutMs: Number(env.CFM_LOCAL_TIMEOUT || fileCfg.timeoutMs) || 60000,
    indexFile: path.join(config.paths.data, 'local-index.json'),
    indexDbFile: path.join(config.paths.data, 'local-index.db'),
    configFile: file,
  };
}

/** 挂载目录的公开信息（不含任何凭据），供状态接口 / 后台 UI 使用 */
export function getMounts() {
  const s = loadSettings();
  return s.mounts.map((m) => ({
    id: m.id, name: m.name, davRoot: m.davRoot, scanRoot: m.scanRoot,
    enabled: m.enabled, legacy: s.legacyMode,
  }));
}

/**
 * 原子写回 mounts[] 配置（保留其余字段与凭据原样）。
 * 输入只允许 name/davRoot/enabled 三字段（scanRoot/stripPrefix 自动 = davRoot，符合 root=/ 账号约定）；
 * 首次从 legacy 迁移时，会把当前 cloudPrefix 作为第一个 mount 落盘，保证 V9 key 不变。
 */
export function saveMounts(list) {
  const s = loadSettings();
  const file = s.configFile;
  let raw = {};
  try { if (fs.existsSync(file)) raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* 用空对象重建 */ }
  const mounts = (Array.isArray(list) ? list : []).map((m, i) => {
    const davRoot = normalizeRel(m.davRoot ?? '');
    return {
      id: String(m.id || `mount-${i + 1}`),
      name: String(m.name || davRoot.split('/').pop() || `目录 ${i + 1}`),
      davRoot,
      enabled: m.enabled !== false,
    };
  }).filter((m) => m.davRoot);
  raw.mounts = mounts;
  const tmp = file + '.tmp';
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify(raw, null, 2), 'utf8');
  fs.renameSync(tmp, file);
  return getMounts();
}

/**
 * WebDAV 连接配置的公开视图（管理员后台用）：绝不返回密码，
 * 只告诉前端“已配置”，并标出被环境变量覆盖的字段——后台改了也不会生效。
 */
export function getLocalConnection() {
  const s = loadSettings();
  const env = process.env;
  const overridden = [];
  if (env.CFM_LOCAL_BASE) overridden.push('baseUrl');
  if (env.CFM_LOCAL_USER) overridden.push('davUser');
  if (env.CFM_LOCAL_PASS) overridden.push('davPass');
  if (env.CFM_LOCAL_CONCURRENCY) overridden.push('concurrency');
  if (env.CFM_LOCAL_TIMEOUT) overridden.push('timeoutMs');
  return {
    baseUrl: s.baseUrl,
    davUser: s.davUser,
    hasPassword: Boolean(s.davPass),
    rootPath: s.rootPath,
    cloudPrefix: s.cloudPrefix,
    concurrency: s.concurrency,
    timeoutMs: s.timeoutMs,
    overridden,
    configFile: path.basename(s.configFile),
  };
}

/**
 * 原子写回 WebDAV 连接参数（保留 mounts[] 与其余字段）。
 * davPass 留空表示保持原密码，避免前端回显密码或误清空。
 */
export function saveLocalConnection(patch = {}) {
  const s = loadSettings();
  const file = s.configFile;
  let raw = {};
  try { if (fs.existsSync(file)) raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* 用空对象重建 */ }
  if (patch.baseUrl !== undefined) {
    const v = String(patch.baseUrl || '').trim().replace(/\/+$/, '');
    if (v) raw.baseUrl = v;
  }
  if (patch.davUser !== undefined) raw.davUser = String(patch.davUser || '').trim();
  if (patch.davPass) raw.davPass = String(patch.davPass);
  if (patch.concurrency !== undefined) raw.concurrency = Math.max(1, Math.min(32, Number(patch.concurrency) || 8));
  if (patch.timeoutMs !== undefined) raw.timeoutMs = Math.max(5000, Math.min(300000, Number(patch.timeoutMs) || 60000));
  const tmp = file + '.tmp';
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify(raw, null, 2), 'utf8');
  fs.renameSync(tmp, file);
  return getLocalConnection();
}

/** 当前启用的 mountId 集合 */
function enabledMountIds(s) {
  return new Set(s.mounts.filter((m) => m.enabled).map((m) => m.id));
}

/**
 * 曲目归属的目录 id。
 * - 新条目带 mountId：直接用；
 * - 继承的旧条目（无 mountId）：按 cloudPath 与各目录 davRoot 前缀匹配，取最长匹配。
 *   旧索引里的 V9 曲目就是这种情况；若只信 meta.mounts，会错误显示为 0 首。
 * 归属不到时返回 null，交由调用方决定兜底（不隐藏、不计数）。
 */
function trackMountId(track, mounts) {
  if (track?.mountId) return track.mountId;
  const cloud = String(track?.cloudPath || '').replace(/^\/+/, '').replace(/\/+$/, '');
  if (!cloud) return null;
  let bestId = null;
  let bestLen = 0;
  for (const m of mounts || []) {
    const root = String(m.davRoot || '').replace(/^\/+/, '').replace(/\/+$/, '');
    if (!root || root.length <= bestLen) continue;
    if (cloud === root || cloud.startsWith(root + '/')) {
      bestId = m.id;
      bestLen = root.length;
    }
  }
  return bestId;
}

const PROPFIND_BODY = '<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getcontentlength/></d:prop></d:propfind>';

/**
 * 路径 → URL：CD2 对未转义的 ( ) 会 404（实测），所以按 segment 逐段编码，
 * 只保留 '/' 作为分隔符。
 */
function davUrl(baseUrl, rel) {
  const encoded = rel.split('/').map((seg) => encodeURIComponent(seg)
    .replace(/[()!*']/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())).join('/');
  return `${baseUrl}/dav/${encoded}`;
}

/** 一次 PROPFIND（Depth:1），返回该层目录与文件（文件带 size） */
async function propfind(s, rel, signal) {
  const url = davUrl(s.baseUrl, rel);
  const headers = { Depth: '1', 'Content-Type': 'application/xml' };
  if (s.davUser || s.davPass) {
    headers.Authorization = 'Basic ' + Buffer.from(`${s.davUser}:${s.davPass}`).toString('base64');
  }
  // 外部取消信号 + 单次请求超时合并：取消时立即中断在途 PROPFIND，不必等 60s 超时
  const timeoutSignal = AbortSignal.timeout(s.timeoutMs);
  const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
  const res = await fetch(url, {
    method: 'PROPFIND',
    headers,
    body: PROPFIND_BODY,
    signal: combinedSignal,
  });
  if (res.status === 401) throw new Error('WebDAV 认证失败（检查只读账号密码）');
  if (res.status === 404) return { dirs: [], files: [] };
  if (!res.ok) throw new Error(`PROPFIND ${rel} 失败：HTTP ${res.status}`);
  const xml = await res.text();
  const dirs = [];
  const files = [];
  for (const m of xml.matchAll(/<D:response>([\s\S]*?)<\/D:response>/gi)) {
    const block = m[1];
    const href = decodeURIComponent((block.match(/<D:href>([\s\S]*?)<\/D:href>/i) || [])[1] || '');
    const relPath = href.replace(/^\/dav\//, '').replace(/\/+$/, '');
    if (!relPath || relPath === rel) continue; // 跳过自身
    const name = relPath.split('/').pop();
    if (/<D:collection/i.test(block)) {
      dirs.push(relPath);
    } else {
      const size = Number((block.match(/<D:getcontentlength>([\s\S]*?)<\/D:getcontentlength>/i) || [])[1] || 0);
      files.push({ path: relPath, name, size });
    }
  }
  return { dirs, files };
}

/**
 * 目录浏览（防呆）：给后台「添加/编辑挂载目录」的点选器逐级下钻用。
 * 复用 propfind，只返回子目录（不含文件/凭据/大小），按名称排序；
 * path 是相对 WebDAV 用户根的完整路径（root=/ 账号下即 CD2 虚拟根路径），可直接作为 davRoot 候选。
 * @param {string} rel  要浏览的目录（空串=DAV 根）
 * @returns {Promise<{path:string, dirs:Array<{name:string,path:string}>, error?:string}>}
 */
export async function browseDirectories(rel = '', override = null) {
  const s = override ? { ...loadSettings(), ...override } : loadSettings();
  if (!s.davUser && !s.davPass) return { path: rel, dirs: [], error: '未配置 WebDAV 凭据' };
  const current = normalizeRel(rel);
  try {
    const { dirs } = await propfind(s, current);
    const list = dirs
      .filter((d) => d && d !== current)
      .map((d) => ({ path: d, name: d.split('/').pop() || d }))
      .filter((d) => !d.name.startsWith('.') || d.name.length > 1);
    list.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }));
    return { path: current, dirs: list };
  } catch (err) {
    return { path: current, dirs: [], error: err?.message || String(err) };
  }
}

/** 后台「连接测试」：用表单当前值（含未保存的密码）PROPFIND 根目录，只返回是否可达与前几层目录名 */
export async function testLocalConnection(form = {}) {
  const s = loadSettings();
  const override = {
    baseUrl: String(form.baseUrl || '').trim().replace(/\/+$/, '') || s.baseUrl,
    davUser: form.davUser !== undefined ? String(form.davUser || '').trim() : s.davUser,
    davPass: form.davPass || s.davPass,
    timeoutMs: 15000,
  };
  if (!override.davUser || !override.davPass) return { ok: false, dirs: [], error: '请先填写 WebDAV 账号和密码' };
  const r = await browseDirectories('', override);
  return {
    ok: !r.error,
    dirs: (r.dirs || []).slice(0, 20).map((d) => d.name),
    error: r.error || '',
  };
}

/** 宽松比对用的归一化：忽略空格、标点、全半角括号差异 */
function loose(x) {
  return String(x || '').replace(/[\s\-_·・.,，、:：'’"“”()（）\[\]【】!！?？]/g, '').toLowerCase();
}

/** 目录名 → { genre, artist, album, disc, year }（目录固定 分类/歌手/专辑/[CDn]） */
function parseDirs(parts) {
  const [genre = '', dirArtist = '', albumDir = ''] = parts;
  let disc = 0;
  for (const p of parts.slice(3)) {
    const m = /^cd\s*0*(\d+)$/i.exec(p.trim());
    if (m) disc = Number(m[1]);
  }
  const yearMatch = /[（(](\d{4})[)）]/.exec(albumDir) || /[（(](\d{4})[)）]/.exec(parts[parts.length - 1] || '');

  // 专辑目录形如「歌手 - 专辑名 (年)」：去掉与歌手重复的前缀（目录名与文件名里的歌手写法
  // 常有空格差异，如 "G.E.M. 邓紫棋" vs "G.E.M.邓紫棋"，所以用 loose 比对）
  let album = albumDir;
  const m = /^(.{1,}?)\s+[-–—]\s+(.+)$/.exec(albumDir);
  if (m) {
    const la = loose(dirArtist);
    const lp = loose(m[1]);
    if (la && (lp === la || la.startsWith(lp) || lp.startsWith(la))) album = m[2];
  }
  // 年份单独成字段，专辑名里不再重复
  album = album.replace(/\s*[（(]\d{4}[)）]\s*$/g, '').trim();
  return { genre, artist: dirArtist, album: album || albumDir, disc, year: yearMatch ? Number(yearMatch[1]) : 0 };
}

/**
 * 文件名里的歌手前缀是否就是目录歌手（含合作歌手拼接，如 "9m88Takuya Kuroda" / "Dear JaneYoung Hysan"）
 * 或只是空格/标点写法差异（"G.E.M. 邓紫棋" vs "G.E.M.邓紫棋"）。
 * 命中时统一归到目录歌手，避免同一歌手被拆成多个「假歌手」（影响头像、Subsonic 分组、歌手卡数量）。
 */
function artistMatchesDir(fileArtist, dirArtist) {
  const la = loose(dirArtist);
  const lp = loose(fileArtist);
  if (!la || !lp) return false;
  if (lp === la) return true;
  if (la.length < 2) return false;
  return lp.startsWith(la) || la.startsWith(lp);
}

/** 文件名 → { title, artist }：优先拆「歌手 - 歌名」，否则整段当歌名 */
function parseName(baseName, dirArtist) {
  const stem = baseName.replace(/\.[^.]+$/, '');
  const m = /^(.+?)\s+-\s+(.+)$/.exec(stem);
  if (m) {
    const fileArtist = m[1].trim();
    if (dirArtist && artistMatchesDir(fileArtist, dirArtist)) {
      return { artist: dirArtist, title: m[2].trim() };
    }
    return { artist: fileArtist, title: m[2].trim() };
  }
  return { artist: dirArtist, title: stem.trim() };
}

/** 载入索引时就地归一旧索引里的假歌手名（无需重扫即可修正，重扫后的新索引也一致） */
function normalizeTrackArtists(tracks) {
  let fixed = 0;
  for (const t of Object.values(tracks || {})) {
    if (!t || !t.artist || !t.path) continue;
    const parts = String(t.path).split('/');
    const dirArtist = parts.length >= 3 ? parts[1] : '';
    if (!dirArtist) continue;
    if (artistMatchesDir(t.artist, dirArtist) && t.artist !== dirArtist) {
      t.artist = dirArtist;
      fixed++;
    }
  }
  return fixed;
}

export function songIdOf(relPath) {
  return crypto.createHash('sha1').update(relPath).digest('hex').slice(0, 16);
}

/**
 * 递归建索引。
 * @param {object} [opts] { rootPath, concurrency, onProgress, signal }
 * @returns {Promise<{tracks: object, counts: object, tookMs: number}>}
 */
export async function buildIndex(opts = {}) {
  const s = loadSettings();
  // opts.mountIds 限定只扫指定目录（单目录刷新）；opts.rootPath 是 CLI 子集演练（旧接口：覆盖首个 mount 的起点）
  const mountFilter = Array.isArray(opts.mountIds) && opts.mountIds.length ? new Set(opts.mountIds) : null;
  let sourceMounts = opts.mounts || s.mounts;
  if (opts.rootPath != null) {
    const probe = normalizeRel(opts.rootPath);
    sourceMounts = [{ ...sourceMounts[0], id: 'probe', scanRoot: probe, stripPrefix: probe, davRoot: '' }];
  }
  const mounts = sourceMounts.filter((m) => m.enabled !== false && (!mountFilter || mountFilter.has(m.id)));
  const concurrency = opts.concurrency || s.concurrency;
  const tracks = {};
  const counts = { dirs: 0, files: 0, audio: 0, bytes: 0, audioBytes: 0, lyric: 0, cover: 0, skipped: 0 };
  const perMount = {}; // 每个目录的曲目数（meta 摘要用）
  const started = Date.now();
  const errors = [];
  const signal = opts.signal || null;
  const throwIfCancelled = () => {
    if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new ScanCancelledError();
  };
  throwIfCancelled();

  for (const mount of mounts) {
    throwIfCancelled();
    const root = mount.scanRoot ?? '';
    const strip = mount.stripPrefix ?? '';
    const davRoot = mount.davRoot || '';
    let mountAudio = 0;
    let mountBytes = 0;
    let mountLyric = 0;
    let mountCover = 0;
    // 逐层遍历：队列 + 固定并发；每层结束再进子层
    let frontier = [root];
    while (frontier.length) {
      throwIfCancelled();
      const next = [];
      for (let i = 0; i < frontier.length; i += concurrency) {
        throwIfCancelled();
        const batch = frontier.slice(i, i + concurrency);
        const results = await Promise.all(batch.map(async (dir) => {
          try {
            return { dir, ...(await propfind(s, dir, signal)) };
          } catch (err) {
            // 取消必须立刻冒泡，不能当作普通目录错误继续扫（否则仍会落盘新索引）
            if (signal?.aborted) throw err;
            errors.push(`[${mount.id}] ${dir}: ${err.message}`);
            return { dir, dirs: [], files: [] };
          }
        }));
        throwIfCancelled();
        for (const r of results) {
          counts.dirs += 1;
          next.push(...r.dirs);
          // 同层文件一起处理，才能判断 .lrc / cover 是否成对存在
          const byLower = new Map(r.files.map((f) => [f.name.toLowerCase(), f.name]));
          const coverName = r.files.find((f) => COVER_NAMES.has(f.name.toLowerCase()))?.name || '';
          const hasCover = Boolean(coverName);
          for (const f of r.files) {
            counts.files += 1;
            counts.bytes += f.size;
            const ext = path.extname(f.name).toLowerCase();
            if (!AUDIO_EXT.has(ext)) continue;
            counts.audio += 1;
            counts.audioBytes += f.size;
            // 相对路径 = PROPFIND 返回路径剥离 stripPrefix；这是 songId 的输入，必须稳定
            const rel = strip ? f.path.replace(new RegExp('^' + strip.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '/'), '') : f.path;
            const dirs = rel.split('/').slice(0, -1);
            const meta = parseDirs(dirs);
            const named = parseName(f.name, meta.artist);
            const stem = f.name.slice(0, f.name.length - ext.length);
            const lyricName = byLower.get((stem + '.lrc').toLowerCase()) || '';
            const lyric = Boolean(lyricName);
            if (lyric) { counts.lyric += 1; mountLyric += 1; }
            if (hasCover) { counts.cover += 1; mountCover += 1; }
            mountBytes += f.size;
            const id = songIdOf(rel);
            tracks[`local:${id}`] = {
              key: `local:${id}`,
              songId: id,
              mountId: mount.id,
              platform: 'local',
              path: rel,
              cloudPath: davRoot ? `${davRoot}/${rel}` : rel,
              title: named.title,
              artist: named.artist,
              album: meta.album,
              genre: meta.genre,
              disc: meta.disc || undefined,
              year: meta.year || undefined,
              ext,
              size: f.size,
              hasLyric: lyric,
              hasCover,
              coverName,
              lyricName,
            };
            mountAudio += 1;
          }
        }
        throwIfCancelled();
        if (opts.onProgress) {
          opts.onProgress({ ...counts, mountId: mount.id, mountAudio, queued: next.length + (frontier.length - i - batch.length), elapsedMs: Date.now() - started });
        }
      }
      frontier = next;
    }
    throwIfCancelled();
    perMount[mount.id] = { name: mount.name, davRoot, enabled: mount.enabled !== false, audio: mountAudio, audioBytes: mountBytes, lyric: mountLyric, cover: mountCover, enabledAt: Date.now() };
  }

  throwIfCancelled();
  // 注意：子集演练（opts.rootPath）由调用方决定是否落盘，这里只负责建索引
  return { tracks, counts, perMount, tookMs: Date.now() - started, errors };
}

/** 落盘：原子写 + 附带 meta，便于前端显示「上次构建时间/曲目数」 */
export function saveIndex({ tracks, counts, tookMs, perMount }, extra = {}) {
  const s = loadSettings();
  const payload = {
    meta: {
      version: INDEX_VERSION,
      builtAt: Date.now(),
      tookMs,
      root: s.rootPath,
      counts: { ...counts, tracks: Object.keys(tracks).length },
      // 每个目录的曲目统计（含配置里的禁用状态），供后台「挂载目录」卡片显示
      mounts: perMount || s.mounts.map((m) => ({ id: m.id, name: m.name, davRoot: m.davRoot, enabled: m.enabled, audio: 0 })),
      ...extra,
    },
    tracks,
  };
  saveStoredIndex({ dbFile: s.indexDbFile, jsonFile: s.indexFile }, payload);
  return payload.meta;
}

/** 当前生效的索引存储文件路径（SQLite 优先；日志/后台展示用） */
export function getIndexStorageFile() {
  const s = loadSettings();
  return activeIndexFile({ dbFile: s.indexDbFile, jsonFile: s.indexFile });
}

let cache = null;
let localVersion = 0;
let entriesCache = null;
let statsCache = null;
/** 读索引（内存缓存；外部重建后调用 reloadIndex） */
export function loadIndex() {
  if (cache) return cache;
  const s = loadSettings();
  try {
    const loaded = loadStoredIndex({ dbFile: s.indexDbFile, jsonFile: s.indexFile });
    cache = { meta: loaded.meta ?? null, tracks: loaded.tracks || {} };
    const fixed = normalizeTrackArtists(cache.tracks);
    if (fixed) console.log(`[local] 歌手名归一：${fixed} 首合作曲目归入目录歌手`);
  } catch (err) {
    console.warn('[local] 索引读取失败', err.message);
    cache = { meta: null, tracks: {} };
  }
  return cache;
}

export function reloadIndex() {
  cache = null;
  entriesCache = null;
  statsCache = null;
  localVersion++;
  return loadIndex();
}

/** 索引版本号：本地索引重建/重载后递增，供 store 合并视图与上层缓存失效 */
export function getLocalIndexVersion() {
  return localVersion;
}

/** 音质档位：目录只按扩展名粗分，前端用于展示与排序 */
export function qualityOfExt(ext) {
  const e = String(ext || '').toLowerCase();
  if (e === '.flac') return 'flac';
  if (e === '.mp3') return 'mp3';
  if (e === '.m4a' || e === '.aac') return 'm4a';
  if (e === '.wav') return 'wav';
  if (e === '.ape') return 'ape';
  return e.replace(/^\./, '') || 'flac';
}

/**
 * 同曲跨目录归并（视图层，绝不改索引文件/key）。
 * 背景：酷狗等「平铺目录」的曲目路径里没有 分类/歌手/专辑 层级，parseDirs 拿不到 album、
 * 同层也没有封面图片，于是既没专辑标签也没封面；而同一首歌往往在 V9 里已有带专辑/封面的 FLAC。
 * 这里按「归一化歌手 + 归一化标题」把这样的重复条目合并成一条展示：
 *   - primary = 信息最全的一条（有专辑 > 有封面 > flac > 文件更大），通常是 V9 那条 → key 不变、歌单引用不失效
 *   - 合并条目继承 primary 的专辑/封面/风格/年份，附 formats[] 与 variants[] 供前端显示多格式角标
 *   - 只合并「至少一方缺专辑」且歌手/标题都非空的组；两首都有专辑但同名（不同专辑的现场/翻唱）不合并
 *   - 单成员组原样输出，行为与改造前逐字节一致
 */
const FORMAT_RANK = { flac: 6, flac24bit: 7, hires: 8, ape: 5, wav: 4, m4a: 3, mp3: 2, aac: 3 };
function formatRank(quality) { return FORMAT_RANK[String(quality || '').toLowerCase()] || 0; }

function primaryScore(t) {
  const q = qualityOfExt(t.ext);
  return (t.album ? 1000 : 0) + (t.hasCover ? 100 : 0) + formatRank(q) * 10 + Math.min(9, Math.floor((t.size || 0) / 1e8));
}

function mergeSimilarTracks(tracks) {
  const groups = new Map();
  const order = [];
  for (const t of tracks) {
    const artist = loose(t.artist);
    const title = loose(t.title);
    if (!artist || !title) { order.push({ single: t }); continue; }
    const k = artist + '\u0000' + title;
    if (!groups.has(k)) {
      const entry = { members: [] };
      groups.set(k, entry);
      order.push({ group: entry });
    }
    groups.get(k).members.push(t);
  }
  const out = [];
  for (const item of order) {
    if (item.single) { out.push(item.single); continue; }
    const members = item.group.members;
    if (members.length === 1) { out.push(members[0]); continue; }
    // 带专辑的按专辑名分组：不同专辑的同名曲（现场版/翻唱）各自独立，不合并。
    // 平铺（无 album）条目挂到信息最全的那张专辑组；没有带专辑成员时整组视为同一首。
    const byAlbum = new Map();
    const flat = [];
    for (const m of members) {
      if (m.album) {
        const k = loose(m.album);
        if (!byAlbum.has(k)) byAlbum.set(k, []);
        byAlbum.get(k).push(m);
      } else flat.push(m);
    }
    if (!flat.length) { out.push(...members); continue; } // 全是带专辑条目 → 保持独立
    if (!byAlbum.size) { out.push(mergeOneGroup(members)); continue; } // 全是平铺条目 → 合并成一首
    // 平铺条目归到得分最高的专辑组（通常就是 V9 那张正版专辑）
    const albumKeys = [...byAlbum.keys()].sort((a, b) =>
      primaryScore(byAlbum.get(b)[0]) - primaryScore(byAlbum.get(a)[0]));
    byAlbum.get(albumKeys[0]).push(...flat); // ★ 把平铺条目挂到目标专辑组
    for (const ak of albumKeys) {
      const group = byAlbum.get(ak);
      // 只有该专辑组里存在平铺条目时才合并；纯多版本同专辑保持独立展示
      const hasFlat = group.some((m) => !m.album);
      if (!hasFlat) { out.push(...group); continue; }
      out.push(mergeOneGroup(group));
    }
  }
  return out;
}

/** 把一组同曲条目合并成一条展示记录（primary = 信息最全那条） */
function mergeOneGroup(members) {
  const ranked = [...members].sort((a, b) => primaryScore(b) - primaryScore(a));
  const primary = ranked[0];
  const variants = ranked.map((t) => ({
    key: t.key, ext: t.ext, quality: qualityOfExt(t.ext), size: t.size || 0,
    mountId: t.mountId || '', path: t.path, cloudPath: t.cloudPath || '',
  }));
  const formats = [...new Set(variants.map((v) => v.quality))].sort((a, b) => formatRank(b) - formatRank(a));
  const coverSource = members.find((m) => m.hasCover) || null;
  return {
    ...primary,
    variants,
    formats,
    hasLyric: members.some((m) => m.hasLyric),
    hasCover: Boolean(coverSource),
    coverKey: coverSource?.key || primary.key,
    // 播放择优：取最高音质变体（通常 flac），与 primary 可能是同一条
    playKey: ranked.find((m) => formatRank(qualityOfExt(m.ext)) === formatRank(formats[0]))?.key || primary.key,
  };
}

/** 云盘内相对路径 → CD2 /static 直链（无需鉴权，支持 Range/206） */
export function staticUrlFor(cloudRelPath) {
  const s = loadSettings();
  const rel = String(cloudRelPath || '').replace(/^\/+/, '');
  if (!rel) return '';
  const u = new URL(s.baseUrl);
  const scheme = u.protocol.replace(/:$/, '');
  return `${s.baseUrl}/static/${scheme}/${u.host}/false/${encodeURIComponent(rel)}`;
}

/** 按 key / songId 查一条本地曲目原始记录 */
export function localTrackByKey(keyOrId) {
  const raw = String(keyOrId || '');
  if (!raw) return null;
  const key = raw.startsWith('local:') ? raw : `local:${raw}`;
  return loadIndex().tracks[key] || null;
}

export function staticUrlForTrack(track) {
  if (!track) return '';
  if (track.cloudPath) return staticUrlFor(track.cloudPath);
  const s = loadSettings();
  return staticUrlFor(s.cloudPrefix ? `${s.cloudPrefix}/${track.path}` : track.path);
}

/** 歌词/封面的云盘内路径（与音频同目录） */
export function cloudAssetPath(track, fileName) {
  if (!track) return '';
  const full = track.cloudPath || `${loadSettings().cloudPrefix}/${track.path}`;
  const idx = full.lastIndexOf('/');
  return (idx >= 0 ? full.slice(0, idx + 1) : '') + fileName;
}

export function lyricCloudPath(track) {
  if (!track || !track.hasLyric) return '';
  const base = String(track.path || '').split('/').pop() || '';
  const lyricName = track.lyricName || base.replace(/\.[^./]+$/, '.lrc');
  return cloudAssetPath(track, lyricName);
}

// ---------------- 封面解析与缓存（旧索引没有 coverName 时按真实目录列表定位） ----------------
// 三个入口共用：Web /api/local/cover、Subsonic getCoverArt、合并曲库封面。
// 1) 先看索引里的 coverName（v2 索引直接拼 /static 直链，零网络）；
// 2) 旧 v1 索引：对专辑目录做一次 WebDAV PROPFIND（Depth:1，本地 CD2 毫秒级），
//    从真实文件名里挑封面（cover/folder/front/专辑/封面…，兼容 COVER.jpg 等大小写），
//    结果持久化到 data/local-cover-cache.json，之后重启也免探测；
// 3) DAV 不可用才退回候选文件名 Range 探测（并发限流，避免打满 CD2）。
// 图片字节再落一层 NAS 磁盘缓存 music/covers/，二次访问不再碰云盘。

const COVER_FALLBACKS = [
  'cover.jpg', 'Cover.jpg', 'COVER.jpg', 'cover.jpeg', 'Cover.jpeg',
  'cover.png', 'Cover.png', 'COVER.png', 'folder.jpg', 'Folder.jpg', 'folder.png',
  'front.jpg', 'Front.jpg', 'album.jpg', '封面.jpg', '封面.png',
];
const COVER_NAME_RE = /^(cover|folder|front|album|artwork|thumb|封面|专辑)/i;
const IMAGE_EXT_RE = /\.(jpe?g|png|webp)$/i;
const COVER_PROBE_CONCURRENCY = 8; // DAV 列目录 / 候选探测
const COVER_IMAGE_CONCURRENCY = 12; // CD2 整图拉取（24 路会拖慢音频播放甚至让 CD2 报错，压到 12 路）
const COVER_DAV_TIMEOUT = 5000;
const coverUrlCache = new Map(); // 专辑目录 → 可用的 /static 封面地址（空串=确认没有）
const coverUrlInflight = new Map(); // 专辑目录 → Promise<string>
const coverNameCache = new Map(); // 专辑目录 → 封面文件名（持久化：local-cover-cache.json）
const coverImageInflight = new Map(); // /static 直链 → Promise<{body,type}|null>
const imageQueue = [];
let imageRunning = 0;
let coverNamesLoaded = false;
let coverSaveTimer = null;
const probeQueue = [];
let probeRunning = 0;

function acquireProbeSlot() {
  if (probeRunning < COVER_PROBE_CONCURRENCY) { probeRunning++; return Promise.resolve(); }
  return new Promise((resolve) => probeQueue.push(resolve));
}
function releaseProbeSlot() {
  const next = probeQueue.shift();
  if (next) next(); else probeRunning--;
}
function acquireImageSlot() {
  if (imageRunning < COVER_IMAGE_CONCURRENCY) { imageRunning++; return Promise.resolve(); }
  return new Promise((resolve) => imageQueue.push(resolve));
}
function releaseImageSlot() {
  const next = imageQueue.shift();
  if (next) next(); else imageRunning--;
}

function coverCacheFile() {
  return path.join(config.paths.data, 'local-cover-cache.json');
}
function loadCoverNames() {
  if (coverNamesLoaded) return;
  coverNamesLoaded = true;
  try {
    const file = coverCacheFile();
    if (fs.existsSync(file)) {
      const obj = JSON.parse(fs.readFileSync(file, 'utf8'));
      for (const [k, v] of Object.entries(obj || {})) if (typeof v === 'string' && v) coverNameCache.set(k, v);
    }
  } catch (err) {
    console.warn('[local] 封面文件名缓存读取失败', err.message);
  }
}
function scheduleCoverSave() {
  if (coverSaveTimer) return;
  coverSaveTimer = setTimeout(() => {
    coverSaveTimer = null;
    try {
      fs.mkdirSync(path.dirname(coverCacheFile()), { recursive: true });
      fs.writeFileSync(coverCacheFile(), JSON.stringify(Object.fromEntries(coverNameCache)));
    } catch (err) {
      console.warn('[local] 封面文件名缓存写入失败', err.message);
    }
  }, 800);
  if (coverSaveTimer.unref) coverSaveTimer.unref();
}

/**
 * 曲目在 DAV 用户根下的相对路径（给 propfind 列专辑目录用）。
 * - legacy 索引（无 mountId）：track.path 即相对 DAV 根 → 直接用；
 * - 多 mount 索引：DAV 用户 root=/，cloudPath = davRoot/path 就是相对 DAV 根 → 用 cloudPath；
 *   但 cloudPath 可能是旧的（前缀与当前 cloudPrefix 不一致），故优先按 mount 的 davRoot 重建。
 */
function trackRelPath(track) {
  if (!track) return '';
  const path0 = String(track.path || '').replace(/\\/g, '/');
  const s = loadSettings();
  const mount = track.mountId ? s.mounts.find((m) => m.id === track.mountId) : null;
  if (mount && mount.davRoot) return `${mount.davRoot}/${path0}`.replace(/^\/+/, '');
  if (s.legacyMode || !track.mountId) return path0;
  const full = String(track.cloudPath || '').replace(/^\/+/, '');
  return full || path0;
}

/** 一次 Depth:1 PROPFIND 列出专辑目录，从真实文件名里挑封面；失败返回空串 */
async function findCoverNameByDav(relPath) {
  const clean = String(relPath || '').replace(/\\/g, '/');
  const idx = clean.lastIndexOf('/');
  const dir = idx >= 0 ? clean.slice(0, idx) : '';
  if (!dir) return '';
  let timer;
  try {
    const res = await Promise.race([
      propfind(loadSettings(), dir),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('dav list timeout')), COVER_DAV_TIMEOUT); if (timer.unref) timer.unref(); }),
    ]);
    const names = (res.files || []).map((f) => f.name);
    if (!names.length) return '';
    // ① 常见文件名优先（大小写不敏感，按候选顺序）
    const lower = new Map(names.map((n) => [n.toLowerCase(), n]));
    for (const cand of COVER_FALLBACKS) {
      const hit = lower.get(cand.toLowerCase());
      if (hit) return hit;
    }
    // ② 宽松匹配：cover/folder/front/album/封面… + 图片扩展名
    return names.find((n) => IMAGE_EXT_RE.test(n) && COVER_NAME_RE.test(n.replace(/\.[^.]+$/, ''))) || '';
  } catch {
    return '';
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function probeStatic(url) {
  try {
    const r = await fetch(url, {
      headers: { Range: 'bytes=0-0' },
      signal: AbortSignal.timeout(2500),
    });
    try { await r.body?.cancel(); } catch { /* 忽略 */ }
    return r.ok || r.status === 206;
  } catch {
    return false;
  }
}

/** 解析某条本地曲目的封面直链；没有封面返回空串。结果按专辑目录缓存。 */
export async function resolveCoverUrl(track) {
  if (!track || !track.hasCover) return '';
  if (track.coverName) return staticUrlFor(cloudAssetPath(track, track.coverName));
  const dir = cloudAssetPath(track, '');
  if (coverUrlCache.has(dir)) return coverUrlCache.get(dir);
  if (coverUrlInflight.has(dir)) return coverUrlInflight.get(dir);
  loadCoverNames();
  const task = (async () => {
    let name = '';
    if (coverNameCache.has(dir)) {
      name = coverNameCache.get(dir);
    } else {
      // ① DAV 列目录拿真实文件名（毫秒级，一次搞定 COVER.jpg / 封面.png 等各种写法）
      await acquireProbeSlot();
      try { name = await findCoverNameByDav(trackRelPath(track)); } finally { releaseProbeSlot(); }
      // ② 兜底：DAV 不可用或目录里没匹配到图片时，按候选文件名 Range 探测
      if (!name) {
        for (const cand of COVER_FALLBACKS) {
          const url = staticUrlFor(dir + cand);
          await acquireProbeSlot();
          try {
            if (await probeStatic(url)) { name = cand; break; }
          } finally {
            releaseProbeSlot();
          }
        }
      }
      if (name) {
        coverNameCache.set(dir, name);
        scheduleCoverSave();
      }
    }
    const url = name ? staticUrlFor(dir + name) : '';
    coverUrlCache.set(dir, url);
    return url;
  })().finally(() => coverUrlInflight.delete(dir));
  coverUrlInflight.set(dir, task);
  return task;
}

/**
 * 取本地曲目的封面字节：NAS 磁盘缓存优先（music/covers/），
 * 未命中才从 CD2 拉一次整图并落盘。返回 { body, type } 或 null。
 */
export async function getLocalCoverImage(track) {
  const url = await resolveCoverUrl(track);
  if (!url) return null;
  const key = mediaCacheKey(url);
  const disk = readDiskImage('covers', key);
  if (disk) return { ...disk, key };
  if (coverImageInflight.has(url)) return coverImageInflight.get(url);
  const task = (async () => {
    await acquireImageSlot(); // 独立并发上限（24），避免一次拉几百张封面把 CD2 打死
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(30000) });
      if (!r.ok) { try { await r.body?.cancel(); } catch { /* 忽略 */ } return null; }
      const type = String(r.headers.get('content-type') || '').split(';')[0].trim();
      const body = Buffer.from(await r.arrayBuffer());
      if (!body.length || !type.startsWith('image/')) return null;
      writeDiskImage('covers', key, type, body);
      return { body, type, key };
    } catch {
      return null;
    } finally {
      releaseImageSlot();
    }
  })().finally(() => coverImageInflight.delete(url));
  coverImageInflight.set(url, task);
  return task;
}

// ---------------- 封面缓存预热（管理员手动触发；后台把全部专辑封面落盘到 NAS 本地） ----------------
const coverWarmState = {
  running: false, total: 0, done: 0, ok: 0, skipped: 0, failed: 0,
  startedAt: 0, finishedAt: 0, error: '', failedSamples: [],
};

/** 预热进度（拷贝，避免调用方改到内部状态） */
export function getCoverWarmState() {
  return { ...coverWarmState, failedSamples: [...(coverWarmState.failedSamples || [])] };
}

/**
 * 逐个专辑目录把封面字节写到 music/covers/。
 * 每个目录只处理一首代表曲目；已有磁盘缓存的直接跳过（skipped），可反复执行。
 * 默认 6 路并发：实测 16 路会把 CD2 打满，导致同时在线的音频播放变慢/偶发 502；
 * 6 路下播放不受影响，2,700+ 张专辑约 25~35 分钟（可反复执行，已缓存的直接跳过）。
 */
export async function warmLocalCovers({ concurrency = 6, limit = 0 } = {}) {
  if (coverWarmState.running) return getCoverWarmState();
  const idx = loadIndex();
  const seen = new Set();
  const jobs = [];
  for (const t of Object.values(idx.tracks || {})) {
    if (!t.hasCover) continue;
    const dir = cloudAssetPath(t, '');
    if (!dir || seen.has(dir)) continue;
    seen.add(dir);
    jobs.push(t);
  }
  const selected = limit > 0 ? jobs.slice(0, limit) : jobs;
  Object.assign(coverWarmState, {
    running: true, total: selected.length, done: 0, ok: 0, skipped: 0, failed: 0,
    startedAt: Date.now(), finishedAt: 0, error: '', failedSamples: [],
  });
  let next = 0;
  const worker = async () => {
    while (next < selected.length) {
      const track = selected[next++];
      // 稳定身份=专辑目录：永久索引命中且磁盘文件在 → 直接跳过，不再 DAV 探测/下载
      const identity = cloudAssetPath(track, '');
      if (identity && isWarmed('covers', identity)) {
        coverWarmState.skipped++; coverWarmState.done++; continue;
      }
      // 冷缓存拉 CD2 偶尔会超时/报错：最多试 3 次，每次间隔递增
      let done = false;
      for (let attempt = 0; attempt < 3 && !done; attempt++) {
        try {
          const url = await resolveCoverUrl(track);
          if (!url) { done = true; break; }
          if (readDiskImage('covers', mediaCacheKey(url))) {
            // 磁盘已有但索引缺失（旧版本预热过）→ 回填索引，下次直接命中
            if (identity) markWarmed('covers', identity, mediaCacheKey(url));
            coverWarmState.skipped++; done = true; break;
          }
          const img = await getLocalCoverImage(track);
          if (img) {
            if (identity && img.key) markWarmed('covers', identity, img.key);
            coverWarmState.ok++; done = true;
          }
        } catch { /* 走重试 */ }
        if (!done && attempt < 2) await new Promise((r) => setTimeout(r, 1200 * (attempt + 1)));
      }
      if (!done) {
        coverWarmState.failed++;
        if ((coverWarmState.failedSamples || []).length < 10) coverWarmState.failedSamples.push(track.path || '');
      }
      coverWarmState.done++;
    }
  };
  try {
    const n = Math.max(1, Math.min(Number(concurrency) || 6, 12));
    await Promise.all(Array.from({ length: n }, worker));
  } catch (err) {
    coverWarmState.error = err?.message || '预热失败';
  } finally {
    coverWarmState.running = false;
    coverWarmState.finishedAt = Date.now();
  }
  return getCoverWarmState();
}

/** 本地索引记录 → 与 library.json 条目同形的只读条目（合并进 getLibrary 视图） */
export function toLibraryEntry(track) {
  const key = track.key || `local:${track.songId}`;
  const playKey = track.playKey || key; // 同曲归并后指向最佳音质变体，普通条目等于自身
  const stream = `/api/local/stream?key=${encodeURIComponent(playKey)}`;
  const quality = track.formats?.length ? track.formats[0] : qualityOfExt(track.ext);
  const entry = {
    key,
    platform: 'local',
    songId: track.songId,
    title: track.title,
    artist: track.artist,
    album: track.album,
    genre: track.genre,
    cover: track.hasCover ? `/api/local/cover?key=${encodeURIComponent(track.coverKey || key)}` : '',
    file: stream,
    download: { file: stream, quality, size: track.size || 0 },
    preview: null,
    quality,
    size: track.size || 0,
    ext: track.ext,
    hasLyric: Boolean(track.hasLyric),
    hasCover: Boolean(track.hasCover),
    readonly: true,
    local: true,
    origin: 'local',
    addedAt: 0,
  };
  // 同曲多格式：formats 供行内角标展示，variants 供未来扩展；单曲条目不带这两个字段
  if (track.formats?.length > 1) entry.formats = track.formats;
  if (track.variants?.length > 1) entry.variants = track.variants;
  // 挂载归属 id：供 localInfo 统计「挂」角标的目录数（单条目靠 cloudPath 前缀推断）
  if (track.mountId) entry.mountId = track.mountId;
  if (track.disc) entry.disc = track.disc;
  if (track.year) entry.year = track.year;
  return entry;
}

/** 曲目是否属于「已启用」目录：旧索引无 mountId 视为始终启用（向后兼容），新条目按 mount 开关过滤 */
function trackEnabled(track, enabledIds, mounts) {
  const id = trackMountId(track, mounts);
  if (!id) return true; // 归属不到的旧条目保持可见，宁可多显示也不误隐藏
  return enabledIds.has(id);
}

/** 全部本地条目（缓存；索引重载后重建）；关闭的挂载目录不进入合并视图 */
export function getLocalEntries() {
  if (entriesCache) return entriesCache;
  const idx = loadIndex();
  const s = loadSettings();
  const enabledIds = enabledMountIds(s);
  const enabled = Object.values(idx.tracks || {})
    .filter((t) => trackEnabled(t, enabledIds, s.mounts))
    // 继承的 legacy 条目没有 mountId，用 cloudPath 前缀推断补上，供「挂」角标统计目录数
    .map((t) => (t.mountId ? t : { ...t, mountId: trackMountId(t, s.mounts) || undefined }));
  // 视图层同曲归并：只影响展示的条目列表，不写回索引 → songId/key/歌单引用零改动
  entriesCache = mergeSimilarTracks(enabled).map(toLibraryEntry);
  return entriesCache;
}

/** 汇总统计：按索引 meta + 歌手/专辑去重计数（只统计已启用目录） */
export function getLocalStats() {
  if (statsCache) return statsCache;
  const idx = loadIndex();
  const s = loadSettings();
  const enabledIds = enabledMountIds(s);
  const allTracks = Object.values(idx.tracks || {});
  const list = allTracks.filter((t) => trackEnabled(t, enabledIds, s.mounts));
  // 每个目录的曲目数按实际条目统计：重扫过的目录用 tracks，继承的旧条目按 cloudPath 归属。
  // 不再只读 meta.mounts（那里只有重扫过的目录有值，V9 这类继承目录会被误显示成 0 首）。
  const mountCounts = Object.create(null);
  for (const m of s.mounts) mountCounts[m.id] = 0;
  for (const t of allTracks) {
    const id = trackMountId(t, s.mounts);
    if (id && id in mountCounts) mountCounts[id]++;
  }
  const artists = new Set();
  const albums = new Set();
  const albumsCover = new Set();
  for (const t of list) {
    if (t.artist) artists.add(t.artist);
    const ak = `${t.artist || ''}\u0000${t.album || ''}`;
    albums.add(ak);
    if (t.hasCover) albumsCover.add(ak);
  }
  const version = idx.meta?.version || 1;
  const metaCounts = idx.meta?.counts || {};
  // 关闭目录后，曲目数/字节数按启用目录的实际条目重算（meta.counts 是全量）
  const fullAudio = metaCounts.audio ?? metaCounts.tracks ?? list.length;
  const counts = list.length === fullAudio
    ? metaCounts
    : {
        ...metaCounts,
        audio: list.length,
        tracks: list.length,
        audioBytes: list.reduce((n, t) => n + (t.size || 0), 0),
        lyric: list.filter((t) => t.hasLyric).length,
      };
  statsCache = {
    exists: Boolean(idx.meta),
    version,
    indexVersion: INDEX_VERSION,
    stale: Boolean(idx.meta) && version < INDEX_VERSION,
    builtAt: idx.meta?.builtAt || 0,
    tookMs: idx.meta?.tookMs || 0,
    counts,
    errors: idx.meta?.errors || 0,
    errorSamples: idx.meta?.errorSamples || [],
    artists: artists.size,
    albums: albums.size,
    albumsWithCover: albumsCover.size,
    // 目录统计：配置（含 enabled 开关）为准，附各目录上次扫描的曲目数
    mounts: getMounts().map((m) => {
      const per = idx.meta?.mounts?.[m.id] || {};
      return { ...m, audio: mountCounts[m.id] || 0, builtAt: per.enabledAt || idx.meta?.builtAt || 0 };
    }),
  };
  return statsCache;
}

/** 本地曲库查询（分页 + 关键词/歌手/专辑/流派过滤，供 /api/local/tracks） */
export function queryLocalTracks({ q = '', artist = '', album = '', genre = '', offset = 0, limit = 50 } = {}) {
  const idx = loadIndex();
  const all = Object.values(idx.tracks || {});
  const tokens = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
  const fArtist = String(artist || '').toLowerCase();
  const fAlbum = String(album || '').toLowerCase();
  const fGenre = String(genre || '').toLowerCase();
  const matched = [];
  for (const t of all) {
    if (fArtist && !String(t.artist || '').toLowerCase().includes(fArtist)) continue;
    if (fAlbum && !String(t.album || '').toLowerCase().includes(fAlbum)) continue;
    if (fGenre && !String(t.genre || '').toLowerCase().includes(fGenre)) continue;
    if (tokens.length) {
      const hay = `${t.title || ''} ${t.artist || ''} ${t.album || ''} ${t.genre || ''} ${t.path || ''}`.toLowerCase();
      if (!tokens.every((w) => hay.includes(w))) continue;
    }
    matched.push(t);
  }
  const start = Math.max(0, Number(offset) || 0);
  const lim = Math.min(200, Math.max(1, Number(limit) || 50));
  const items = matched.slice(start, start + lim).map((t) => ({
    key: t.key,
    songId: t.songId,
    title: t.title,
    artist: t.artist,
    album: t.album,
    genre: t.genre,
    disc: t.disc || 0,
    year: t.year || 0,
    ext: t.ext,
    size: t.size || 0,
    hasLyric: Boolean(t.hasLyric),
    hasCover: Boolean(t.hasCover),
    path: t.path,
    stream: `/api/local/stream?key=${encodeURIComponent(t.key)}`,
    cover: t.hasCover ? `/api/local/cover?key=${encodeURIComponent(t.key)}` : '',
  }));
  return { total: matched.length, offset: start, limit: lim, items, meta: idx.meta };
}

// ---------------------------------------------------------------------------
// 手动刷新（后台构建 + 进度查询）
// ---------------------------------------------------------------------------
let refreshAbort = null;
let refreshState = {
  running: false,
  startedAt: 0,
  finishedAt: 0,
  progress: null,
  error: null,
  result: null,
  mountIds: [],
  cancelled: false,
  cancelRequested: false,
};

export function getRefreshState() {
  return { ...refreshState };
}

/**
 * 中止当前扫描：立即中断在途 PROPFIND，buildIndex 在任何落盘前抛错。
 * 旧索引文件不会被触碰，前端轮询到 cancelled 后提示「继续使用之前的索引」。
 */
export function cancelLocalRefresh() {
  const st = getRefreshState();
  if (!st.running || !refreshAbort) return st;
  refreshState.cancelRequested = true;
  try {
    refreshAbort.abort(new ScanCancelledError('已中止扫描，继续使用原索引'));
  } catch {
    refreshAbort.abort();
  }
  return getRefreshState();
}

function isCancelError(err, signal) {
  return err instanceof ScanCancelledError
    || err?.name === 'ScanCancelledError'
    || err?.name === 'AbortError'
    || Boolean(signal?.aborted);
}

/**
 * 刷新索引。
 * - 不传 mountIds：全量重建所有启用目录（原行为）。
 * - 传 mountIds：只重扫这些目录，把结果「替换式合并」进现有索引（先删旧 mountId 条目再写入新条目），
 *   其它目录的曲目与 key 保持不变——这是「新增一个目录不用全量重扫 3.2 万首」的关键。
 * - 扫描结果只在全部完成后原子写盘；中途取消（signal）不会写盘，原索引与歌单引用保持不变。
 */
export async function refreshLocalIndex(opts = {}) {
  if (refreshState.running) return getRefreshState();
  const mountIds = Array.isArray(opts.mountIds) && opts.mountIds.length ? opts.mountIds : null;
  const controller = new AbortController();
  refreshAbort = controller;
  refreshState = {
    running: true,
    startedAt: Date.now(),
    finishedAt: 0,
    progress: null,
    error: null,
    result: null,
    mountIds: mountIds || [],
    cancelled: false,
    cancelRequested: false,
  };
  try {
    const r = await buildIndex({
      mountIds: mountIds || undefined,
      signal: controller.signal,
      onProgress: (p) => { if (!controller.signal.aborted) refreshState.progress = p; },
    });
    if (controller.signal.aborted) throw new ScanCancelledError();
    let final = r;
    if (mountIds) {
      // 增量合并：保留其它目录条目 + 本次重扫目录的新条目
      const old = loadIndex();
      const oldTracks = old.tracks || {};
      const kept = {};
      for (const [k, t] of Object.entries(oldTracks)) {
        if (!mountIds.includes(t.mountId)) kept[k] = t;
      }
      const merged = { ...kept, ...r.tracks };
      // meta.mounts 在 saveIndex 里存的是 perMount 对象 map（{ id: stat }），直接展开合并
      const oldPerMount = old.meta?.mounts || {};
      const oldMap = Array.isArray(oldPerMount)
        ? oldPerMount.reduce((a, m) => (a[m.id] = m, a), {})
        : oldPerMount;
      const mergedPerMount = { ...oldMap, ...r.perMount };
      // 为禁用/未扫的目录保留上次统计，重算合并后的曲目/字节/歌词数
      const counts = Object.values(mergedPerMount).reduce((a, m) => ({
        dirs: a.dirs, files: a.files,
        audio: a.audio + (m.audio || 0),
        bytes: a.bytes, audioBytes: a.audioBytes + (m.audioBytes || 0),
        lyric: a.lyric + (m.lyric || 0), cover: a.cover + (m.cover || 0),
      }), { dirs: 0, files: 0, audio: 0, bytes: 0, audioBytes: 0, lyric: 0, cover: 0 });
      counts.tracks = Object.keys(merged).length;
      // 继承的旧条目没有 mountId，不在任何 perMount 统计里；audio 必须与合并后的实际条目数一致，
      // 否则 meta.counts.audio 会被写成「只含本次重扫目录」的数字（例如 1755 而实际 34308）。
      counts.audio = counts.tracks;
      final = { tracks: merged, counts, perMount: mergedPerMount, tookMs: r.tookMs };
    }
    // 最后一道闸门：取消与写盘之间不能有其他 await，避免半途落盘
    if (controller.signal.aborted) throw new ScanCancelledError();
    const meta = saveIndex(final, { errors: r.errors.length, errorSamples: r.errors.slice(0, 5) });
    reloadIndex();
    refreshState.result = meta;
    refreshState.progress = { ...r.counts, elapsedMs: r.tookMs };
  } catch (err) {
    if (isCancelError(err, controller.signal)) {
      refreshState.cancelled = true;
      refreshState.error = '已中止扫描，原索引保持不变';
      refreshState.result = null;
    } else {
      refreshState.error = err?.message || String(err);
    }
  } finally {
    refreshAbort = null;
    refreshState.finishedAt = Date.now();
    refreshState.running = false;
  }
  return getRefreshState();
}

// ---------------------------------------------------------------------------
// CLI：node src/core/local-library.js [--root=子目录] [--limit=N] [--dry]
// 子集演练只打印统计与样例，不写正式索引文件
// ---------------------------------------------------------------------------
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = Object.fromEntries(process.argv.slice(2).map((a) => {
    const [k, v = '1'] = a.replace(/^--/, '').split('=');
    return [k, v];
  }));
  const settings = loadSettings();
  if (!settings.davUser || !settings.davPass) {
    console.error('缺少 WebDAV 只读账号：请在 data/local-library.json 填入 davUser/davPass，或用 CFM_LOCAL_USER/CFM_LOCAL_PASS');
    process.exit(1);
  }
  console.log(`[local] 根路径 ${args.root || settings.rootPath}`);
  const r = await buildIndex({
    rootPath: args.root,
    onProgress: (p) => {
      if (p.dirs % 500 < 8) console.log(`[local] 目录 ${p.dirs} 曲目 ${p.audio} 已用 ${(p.elapsedMs / 1000).toFixed(0)}s`);
    },
  });
  const list = Object.values(r.tracks);
  console.log(`\n[local] 目录 ${r.counts.dirs} 文件 ${r.counts.files} 音频 ${r.counts.audio} 总字节 ${r.counts.bytes}`);
  console.log(`[local] 有歌词 ${r.counts.lyric} 有封面 ${r.counts.cover} 错误 ${r.errors.length} 耗时 ${(r.tookMs / 1000).toFixed(1)}s`);
  if (r.errors.length) console.log('[local] 错误样例', r.errors.slice(0, 3));
  console.log('[local] 样例', JSON.stringify(list.slice(0, 2), null, 2));
  // 专辑聚合，用于与 CD2 媒体库对答案
  const albums = new Map();
  for (const t of list) {
    const k = `${t.artist} / ${t.album}`;
    albums.set(k, (albums.get(k) || 0) + 1);
  }
  console.log(`[local] 专辑数 ${albums.size}`);
  if (!args.dry && !args.root) {
    const meta = saveIndex(r);
    console.log(`[local] 已写入 ${getIndexStorageFile()}`, JSON.stringify(meta.counts));
  } else if (!args.dry) {
    console.log('[local] 子集演练，未写入索引');
  }
}
