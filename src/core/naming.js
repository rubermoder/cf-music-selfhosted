/**
 * 曲库文件命名：把「平台_ID[_音质].ext」改为「歌名 - 歌手.ext」
 *
 * 设计（借鉴 beets 的路径模板 + %aunique 消歧、tidy-files 的冲突后缀思路）：
 * - 去重与本模块无关：去重键始终是 library.json 里的「平台:歌曲ID」，文件名只是展示层。
 * - 音质不进文件名：preview/download 已用目录区分，同目录同一首歌只保留一份。
 * - 同名不同 ID 的歌曲：追加短平台标识消歧，避免覆盖（beets aunique 思路）。
 * - 旧文件迁移：按 library.json 记录的文件路径改名，幂等，冲突自动消歧。
 */
import fs from 'node:fs';
import path from 'node:path';

const QUALITY_SUFFIX = /(?:_)(?:128k|320k|flac|hires|atmos|atmos_plus|master|flac24bit|flac24)$/i;

/** 清洗文件名中的非法字符与路径分隔符（跨平台安全） */
export function sanitizeName(input, max = 60) {
  let s = String(input || '').trim()
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/[. ]+$/, '')
    .slice(0, max)
    .trim();
  if (!s || /^[.]+$/.test(s)) s = '未命名';
  return s;
}

/** 判断扩展名：无损类用 flac，其余 mp3 */
export function audioExt(quality) {
  return /flac|hires|master|atmos/i.test(quality) ? 'flac' : 'mp3';
}

/** 同名冲突时的短标识：平台 + ID 尾 8 位 */
function disambigTag(platform, songId) {
  return `${String(platform).toLowerCase()}${String(songId).slice(-8)}`;
}

/** 文件名只用原名：剥离括号版本标注，但保留 Live/现场/演唱会 */
export function friendlyBase(title, artist) {
  const clean = String(title || '')
    .replace(/[（(]([^）)]*)[）)]/g, (full, inner) => (
      /(?:live|现场|演唱会|巡演)/i.test(inner) ? full : ''
    ))
    .replace(/\s+/g, ' ')
    .trim();
  return `${sanitizeName(clean)} - ${sanitizeName(artist)}`;
}

/**
 * 生成友好文件名：歌名 - 歌手.ext
 * 若该文件名已被曲库中其他条目占用，追加「平台+ID尾号」消歧。
 * quality 参数仅保留兼容，不再写入文件名。
 */
export function songFileName({ title, artist, platform, songId, lib = {} }, ext = 'mp3') {
  const base = friendlyBase(title, artist);
  const plain = `${base}.${ext}`;
  const ownKey = `${String(platform).toLowerCase()}:${songId}`;

  const occupied = new Set();
  for (const [key, entry] of Object.entries(lib)) {
    if (key === ownKey) continue;
    for (const slot of [entry?.preview, entry?.download]) {
      if (slot?.file) occupied.add(path.basename(slot.file));
    }
  }
  if (!occupied.has(plain)) return plain;
  return `${base}_${disambigTag(platform, songId)}.${ext}`;
}

/** 判断文件名是否为需要迁移的旧格式 */
function isLegacy(base, platform, songId) {
  const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const legacyId = new RegExp(`^${escapeRe(platform)}_${escapeRe(songId)}(?:_[^.]+)?\\.[^.]+$`, 'i');
  return legacyId.test(base) || QUALITY_SUFFIX.test(base.replace(/\.[^.]+$/, ''));
}

/**
 * 把旧文件迁移为新格式，直接修改传入的 lib 对象。
 * 两阶段：先收集待迁移槽与已占用路径，再逐个改名，避免「目标被另一个待迁移槽占用」误判。
 * @returns {number} 改名的槽位数
 */
export function migrateNames(lib) {
  const pending = [];
  const sourcePaths = new Set();

  for (const entry of Object.values(lib)) {
    const { platform, songId } = entry;
    if (!platform || !songId) continue;
    for (const mode of ['preview', 'download']) {
      const slot = entry[mode];
      if (!slot?.file) continue;
      if (!isLegacy(path.basename(slot.file), platform, songId)) continue;
      pending.push({ entry, slot, oldPath: slot.file });
      sourcePaths.add(slot.file);
    }
  }
  if (!pending.length) return 0;

  // 不需要迁移的现存文件视为占用（按完整路径，preview/download 分目录互不干扰）
  const used = new Set();
  for (const entry of Object.values(lib)) {
    for (const mode of ['preview', 'download']) {
      const f = entry[mode]?.file;
      if (f && !sourcePaths.has(f) && fs.existsSync(f)) used.add(f);
    }
  }

  let changed = 0;
  for (const { entry, slot, oldPath } of pending) {
    const ext = path.extname(oldPath).slice(1).toLowerCase();
    const dir = path.dirname(oldPath);
    const base = friendlyBase(entry.title, entry.artist);
    let name = `${base}.${ext}`;
    let dest = path.join(dir, name);

    // 目标被占用（且不是即将被移走的文件）→ 消歧，必要时再加序号
    if ((used.has(dest) || fs.existsSync(dest)) && !sourcePaths.has(dest)) {
      const stem = `${base}_${disambigTag(entry.platform, entry.songId)}`;
      name = `${stem}.${ext}`;
      dest = path.join(dir, name);
      for (let i = 2; (used.has(dest) || fs.existsSync(dest)) && !sourcePaths.has(dest); i++) {
        name = `${stem}-${i}.${ext}`;
        dest = path.join(dir, name);
      }
    }
    if (dest === oldPath || !fs.existsSync(oldPath)) continue;
    try {
      fs.renameSync(oldPath, dest);
      slot.file = dest;
      if (entry.file === oldPath) entry.file = entry.download?.file || entry.preview?.file || dest;
      used.add(dest);
      changed++;
    } catch (err) {
      console.error(`[naming] 改名失败 ${oldPath}: ${err.message}`);
    }
  }
  return changed;
}
