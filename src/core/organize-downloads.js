/**
 * 下载曲库整理器（只读源目录）
 *
 * 把 CF Music 在线下载到 music/download/ 的平铺文件，按规则硬链接到整理区：
 *   <dest>/CF Music/<第一歌手>/<纯专辑名>/<原文件名>
 *
 * 规则（2026-12-14 确认）：
 *   1. 多歌手只取第一歌手（如「林俊杰 / 张韶涵」→ 林俊杰）
 *   2. 顶层固定目录 CF Music，下面直接歌手 / 专辑
 *   3. 专辑目录只用纯专辑名；缺失时归入「未知专辑」
 *   4. 每个专辑抓一张 cover.jpg（优先 library.json 的 cover，失败再取内嵌封面）
 *
 * 安全约束：
 *   - 源目录里的文件绝不移动、不改名、不删除；
 *   - 默认 dry-run，只打印计划，传 --apply 才真正建硬链接；
 *   - 已存在的目标文件绝不覆盖（同 inode 视为已完成）。
 */

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { upgradeCoverUrl } from './cover-quality.js';

const TOP_DIR = 'CF Music';
const UNKNOWN_ALBUM = '未知专辑';
const UNKNOWN_ARTIST = '未知歌手';
const AUDIO_EXT = new Set(['.flac', '.mp3', '.m4a', '.wav', '.ape', '.ogg', '.aac', '.wma', '.dsf', '.dff', '.aiff', '.alac']);

/** 截断到不超过指定 UTF-8 字节数（Linux 文件名上限 255 字节） */
function truncateBytes(str, maxBytes) {
  if (Buffer.byteLength(str, 'utf8') <= maxBytes) return str;
  let out = '';
  let bytes = 0;
  for (const ch of str) {
    const b = Buffer.byteLength(ch, 'utf8');
    if (bytes + b > maxBytes) break;
    out += ch;
    bytes += b;
  }
  return out.trim();
}

/** 目录/文件名安全化：去掉文件系统非法字符，保留可读性 */
export function safeName(raw, maxBytes = 180) {
  let s = String(raw ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '');
  if (!s || s === '.' || s === '..') s = '_';
  return truncateBytes(s, maxBytes);
}

/**
 * 多歌手取第一歌手。
 * CF Music 的 artist 字段常见分隔：` / `、`、`、`&`；英文常见 `feat.` / `ft.`。
 */
export function primaryArtist(artist) {
  const raw = String(artist ?? '').trim();
  if (!raw) return UNKNOWN_ARTIST;
  const first = raw
    // 半角 & 只在两侧没有空格时才当分隔符，避免把 "Simon & Garfunkel" 拆坏
    .split(/\s+feat\.?\s+|\s+ft\.?\s+|\s*\/\s*|\s*、\s*|(?<=\S)&(?=\S)|\s*,\s*|\s*;\s*/i)[0]
    .trim();
  return first || raw;
}

/** 专辑名：纯专辑名，缺失兜底 */
export function albumName(album) {
  const s = String(album ?? '').trim();
  return s || UNKNOWN_ALBUM;
}

/** 从 library.json 的 download.file 取原文件名（不信任其绝对路径前缀） */
function downloadBasename(entry) {
  const f = entry?.download?.file;
  if (!f) return '';
  return path.basename(String(f));
}

/** 计算整理计划（纯函数，不写盘）：返回 { items, skipped, albums } */
export function planEntries(library, srcDir) {
  const items = [];
  const skipped = [];
  const albumKeys = new Map();

  // 源目录只扫一次：旧实现对每条曲目都 readdirSync + statSync 一遍，
  // 下载曲库上千首时是 O(n²) 的目录遍历，NAS 上会明显卡顿。
  let dirFiles = [];
  try {
    dirFiles = fs.readdirSync(srcDir).filter((name) => {
      try { return fs.statSync(path.join(srcDir, name)).isFile(); } catch { return false; }
    });
  } catch { /* 源目录不可读时按空处理，下面会逐条记为「源文件不存在」 */ }

  for (const [key, entry] of Object.entries(library || {})) {
    const base = downloadBasename(entry);
    if (!base) continue;
    const ext = path.extname(base).toLowerCase();
    if (!AUDIO_EXT.has(ext)) {
      skipped.push({ key, base, reason: '非音频扩展名' });
      continue;
    }
    const srcPath = path.join(srcDir, base);
    if (!fs.existsSync(srcPath)) {
      skipped.push({ key, base, reason: '源文件不存在' });
      continue;
    }
    const artistDir = safeName(primaryArtist(entry.artist));
    const albumDir = safeName(albumName(entry.album));
    const albumRel = path.join(TOP_DIR, artistDir, albumDir);
    const audioTarget = path.join(albumRel, base);

    // 同名旁车文件：同名 .lrc / .trans.lrc（大小写敏感环境也按实际文件匹配）
    const stem = base.slice(0, base.length - path.extname(base).length);
    const sidecars = [];
    for (const name of dirFiles) {
      if (!name.startsWith(stem + '.')) continue;
      if (AUDIO_EXT.has(path.extname(name).toLowerCase())) continue;
      if (!/\.(lrc|srt|ass)$/i.test(name)) continue;
      sidecars.push({ srcPath: path.join(srcDir, name), target: path.join(albumRel, name) });
    }

    const item = {
      key,
      base,
      srcPath,
      target: audioTarget,
      albumRel,
      title: entry.title || stem,
      artist: entry.artist || '',
      album: albumName(entry.album),
      cover: upgradeCoverUrl(entry.cover || ''),
      sidecars,
      size: entry.download?.size || fs.statSync(srcPath).size,
    };
    items.push(item);

    const k = albumRel;
    if (!albumKeys.has(k)) albumKeys.set(k, { albumRel: k, artist: artistDir, album: albumDir, covers: [], items: [] });
    const alb = albumKeys.get(k);
    alb.items.push(item);
    if (item.cover && !alb.covers.includes(item.cover)) alb.covers.push(item.cover);
  }

  return { items, skipped, albums: [...albumKeys.values()] };
}

/** 硬链接一个文件：返回 created / exists-same / conflict */
async function hardlinkSafe(srcPath, target) {
  await fsp.mkdir(path.dirname(target), { recursive: true });
  try {
    const dst = await fsp.stat(target);
    const src = await fsp.stat(srcPath);
    if (dst.dev === src.dev && dst.ino === src.ino) return 'exists-same';
    return 'conflict';
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  try {
    await fsp.link(srcPath, target);
    return 'created';
  } catch (err) {
    if (err.code === 'EEXIST') return 'conflict';
    throw err;
  }
}

async function fetchImage(url) {
  const u = new URL(url);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: ctrl.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36',
        Referer: `${u.protocol}//${u.host}/`,
        // 只要 jpeg/png：带 image/webp 时 QQ 图床会返回 WebP，落到 cover.jpg 里会让老播放器误判
        Accept: 'image/jpeg,image/png,*/*;q=0.5',
      },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const type = res.headers.get('content-type') || '';
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 2048) throw new Error(`图片过小 ${buf.length}B`);
    const isJpeg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    const isPng = buf.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    if (!isJpeg && !isPng) throw new Error(`非 jpeg/png 响应 ${type || 'unknown'}`);
    return { buf, ext: isPng ? '.png' : '.jpg' };
  } finally {
    clearTimeout(timer);
  }
}

/** 兜底：从音频内嵌图片取封面 */
async function embeddedCover(audioPath) {
  try {
    const { parseFile } = await import('music-metadata');
    const md = await parseFile(audioPath, { duration: false });
    const pic = md?.common?.picture?.[0];
    if (!pic?.data || pic.data.length < 2048) return null;
    return { buf: Buffer.from(pic.data), ext: /png/i.test(pic.format || '') ? '.png' : '.jpg' };
  } catch {
    return null;
  }
}

/** 为专辑抓一张封面，成功返回文件名，失败返回 null */
async function saveAlbumCover(album, destRoot, apply) {
  for (const url of album.covers) {
    try {
      const img = await fetchImage(url);
      if (!apply) return `cover${img.ext}（待下载 ${url}）`;
      await writeCoverAtomic(path.join(destRoot, album.albumRel), img);
      return `cover${img.ext}`;
    } catch {
      /* 换下一首的封面地址 */
    }
  }
  const fallback = album.items.find((it) => it.srcPath);
  if (fallback) {
    const img = await embeddedCover(fallback.srcPath);
    if (img) {
      if (!apply) return `cover${img.ext}（内嵌兜底）`;
      await writeCoverAtomic(path.join(destRoot, album.albumRel), img);
      return `cover${img.ext}`;
    }
  }
  return null;
}

async function writeCoverAtomic(dir, img) {
  await fsp.mkdir(dir, { recursive: true });
  // 同目录已有任一 cover 文件就不重复写
  for (const ext of ['.jpg', '.png']) {
    try {
      const st = await fsp.stat(path.join(dir, 'cover' + ext));
      if (st.size > 2048) return;
    } catch {
      /* 不存在 */
    }
  }
  const tmp = path.join(dir, `.cover-${crypto.randomBytes(4).toString('hex')}${img.ext}`);
  await fsp.writeFile(tmp, img.buf);
  await fsp.rename(tmp, path.join(dir, 'cover' + img.ext));
}

/** 执行整理，返回统计 */
export async function organize(opts = {}) {
  const {
    libraryPath,
    srcDir,
    destDir,
    apply = false,
    log = () => {},
  } = opts;

  const library = JSON.parse(await fsp.readFile(libraryPath, 'utf8'));
  const plan = planEntries(library, srcDir);
  const stats = {
    apply,
    entries: plan.items.length,
    skipped: plan.skipped.length,
    albums: plan.albums.length,
    audio: { created: 0, same: 0, conflict: 0 },
    lyric: { created: 0, same: 0, conflict: 0 },
    covers: { ok: 0, failed: 0 },
    coverFailures: [],
    conflicts: [],
  };

  for (const item of plan.items) {
    if (!apply) {
      log(`PLAN  ${item.albumRel}/${item.base}${item.sidecars.length ? ` (+${item.sidecars.length} lrc)` : ''}`);
      continue;
    }
    const r = await hardlinkSafe(item.srcPath, path.join(destDir, item.target));
    stats.audio[r === 'created' ? 'created' : r === 'exists-same' ? 'same' : 'conflict']++;
    if (r === 'conflict') stats.conflicts.push(item.target);
    for (const sc of item.sidecars) {
      const s = await hardlinkSafe(sc.srcPath, path.join(destDir, sc.target));
      stats.lyric[s === 'created' ? 'created' : s === 'exists-same' ? 'same' : 'conflict']++;
      if (s === 'conflict') stats.conflicts.push(sc.target);
    }
  }

  for (const album of plan.albums) {
    if (!apply) {
      const hasCover = album.covers.length > 0;
      const hasEmbedded = !hasCover && album.items.length > 0 ? Boolean(await embeddedCover(album.items[0].srcPath)) : false;
      if (hasCover || hasEmbedded) stats.covers.ok++; // 候选存在的乐观估计；实际失败会在 apply 时暴露
      else {
        stats.covers.failed++;
        stats.coverFailures.push({ album: album.albumRel, reason: '无可用封面来源' });
      }
      log(`ALBUM ${album.albumRel} (${album.items.length} 首, 封面候选 ${album.covers.length} 个${hasEmbedded ? ' + 内嵌' : ''})`);
      continue;
    }
    const cover = await saveAlbumCover(album, destDir, apply);
    if (cover) stats.covers.ok++;
    else {
      stats.covers.failed++;
      stats.coverFailures.push({ album: album.albumRel, reason: '全部封面源失败' });
      log(`COVER ✗ ${album.albumRel}`);
    }
  }

  return { stats, plan };
}

function parseArgs(argv) {
  const args = { apply: false };
  for (const a of argv) {
    if (a === '--apply') args.apply = true;
    else if (a.startsWith('--library=')) args.libraryPath = a.slice('--library='.length);
    else if (a.startsWith('--src=')) args.srcDir = a.slice('--src='.length);
    else if (a.startsWith('--dest=')) args.destDir = a.slice('--dest='.length);
  }
  return args;
}

async function main() {
  const a = parseArgs(process.argv.slice(2));
  const libraryPath = path.resolve(a.libraryPath || 'data/library.json');
  const srcDir = path.resolve(a.srcDir || 'music/download');
  const destDir = path.resolve(a.destDir || 'music/organized');
  if (destDir === srcDir || destDir.startsWith(srcDir + path.sep)) {
    console.error('[organize] dest 不能位于 src 内部，拒绝执行');
    process.exit(2);
  }
  const verb = a.apply ? 'APPLY' : 'DRY-RUN';
  console.log(`[organize] ${verb} library=${libraryPath}`);
  console.log(`[organize] ${verb} src=${srcDir}`);
  console.log(`[organize] ${verb} dest=${destDir}`);
  const { stats } = await organize({
    libraryPath,
    srcDir,
    destDir,
    apply: a.apply,
    log: (s) => console.log(s),
  });
  console.log('[organize] 汇总', JSON.stringify(stats, null, 2));
  if (stats.conflicts.length) console.log('[organize] 冲突文件', stats.conflicts.slice(0, 20));
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().catch((err) => {
    console.error('[organize] 失败', err);
    process.exit(1);
  });
}
