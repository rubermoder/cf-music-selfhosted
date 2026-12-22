/** 由 api.js 拆分生成：路由 handler。ctx 由 api-context.js 提供，行为与原内联路由完全一致。 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../../../config.js';
import { store } from '../../core/store.js';
import { resolvePlaylist, normalizePlaylistLink, normalizePlaylistId, cachePlaylistCover, supportedPlatforms } from '../../core/playlist-import.js';
import { albumKey } from '../../core/album-cover.js';
import { upgradeCoverUrl } from '../../core/cover-quality.js';
import { json, parseBody, requireUser } from './api-context.js';

/** 解析预览短缓存：避免「预览→确认」两次打平台接口（10 分钟，仅内存） */
const importPreviewCache = new Map();
function previewKey(userId, link, platform) {
  return `${userId}|${String(link || '').trim()}|${String(platform || '')}`;
}
function matchedOf(playlist) {
  const lib = store.getLibrary();
  let matched = 0;
  for (const t of playlist.tracks || []) if (lib[t.key]) matched++;
  return { matched, unmatched: (playlist.tracks || []).length - matched };
}

/**
 * 读取用户歌单时，对「缺封面但有专辑名」的引用项按专辑名补一张封面。
 * 不写回持久化数据：只在返回体里克隆 meta 条目补 cover，避免污染用户原始数据；
 * 这样历史收藏（QQ 歌单曾把 per-song cover 置空）也能立即得到封面，底部播放条不再掉占位符。
 */
export function withCoverFallback(pl) {
  const albums = store.getAlbums();
  const meta = pl?.meta;
  if (!meta) return pl;
  let patched = null;
  for (const key of Object.keys(meta)) {
    const m = meta[key];
    if (!m || m.cover || !m.album) continue;
    const rec = albums[albumKey(m.album)];
    const cover = rec?.cover ? upgradeCoverUrl(rec.cover) : '';
    if (!cover) continue;
    patched ||= { ...pl, meta: { ...meta } };
    patched.meta[key] = { ...m, cover };
  }
  return patched || pl;
}

export async function hGetPlaylist(c) {
  const { req, res } = c;
  const user = requireUser(req, res);
  if (!user) return;
  return json(res, 200, { ok: true, data: withCoverFallback(store.getUserPlaylist(user.id)) });
}

export async function hGetPlaylistCover(c) {
  const { req, res, url } = c;
  const user = requireUser(req, res);
  if (!user) return;
  const list = String(url.searchParams.get('list') || '').trim();
  if (!list) { res.writeHead(400); return res.end('Bad Request'); }
  const pl = store.getUserPlaylist(user.id);
  const ext = (pl.covers || {})[list] || 'jpg';
  const name = crypto.createHash('sha256').update(`${user.id}\u0000${list}`).digest('hex').slice(0, 32);
  const file = path.join(config.paths.data, 'playlist-covers', `${name}.${ext}`);
  if (!fs.existsSync(file)) { res.writeHead(404); return res.end('Not Found'); }
  const mime = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
  res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'no-cache' });
  return fs.createReadStream(file).pipe(res);
}

export async function hPostPlaylistCover(c) {
  const { req, res, url } = c;
  const user = requireUser(req, res);
  if (!user) return;
  const { list, image } = await parseBody(req);
  const name0 = String(list || '').trim();
  if (!name0) return json(res, 400, { ok: false, error: '缺少歌单名' });
  const pl = store.getUserPlaylist(user.id);
  if (name0 !== 'favorite' && !pl.lists?.[name0]) return json(res, 404, { ok: false, error: '歌单不存在' });
  const m = String(image || '').match(/^data:image\/(jpeg|png|webp);base64,(.+)$/i);
  if (!m) return json(res, 400, { ok: false, error: '仅支持 JPG/PNG/WEBP 图片' });
  const buf = Buffer.from(m[2], 'base64');
  if (!buf.length || buf.length > 5 * 1024 * 1024) return json(res, 400, { ok: false, error: '图片不能超过 5MB' });
  const dir = path.join(config.paths.data, 'playlist-covers');
  fs.mkdirSync(dir, { recursive: true });
  const name = crypto.createHash('sha256').update(`${user.id}\u0000${name0}`).digest('hex').slice(0, 32);
  // 按原始格式扩展名存储，避免 content-type 不匹配；换格式时删除旧文件
  const ext = m[1].toLowerCase() === 'jpeg' ? 'jpg' : m[1].toLowerCase();
  const finalFile = path.join(dir, `${name}.${ext}`);
  const oldExt = (pl.covers || {})[name0];
  if (oldExt && oldExt !== ext) {
    const oldFile = path.join(dir, `${name}.${oldExt}`);
    if (fs.existsSync(oldFile)) fs.unlinkSync(oldFile);
  }
  fs.writeFileSync(finalFile, buf);
  pl.covers ||= {};
  pl.covers[name0] = ext; // 记录扩展名，GET 按此返回正确 MIME
  store.saveUserPlaylist(user.id, pl);
  return json(res, 200, { ok: true, data: { list: name0, url: `/api/playlist/cover?list=${encodeURIComponent(name0)}` } });
}

export async function hPostPlaylistCreate(c) {
  const { req, res } = c;
  const user = requireUser(req, res);
  if (!user) return;
  const { name } = await parseBody(req);
  const title = String(name || '').trim().slice(0, 40);
  if (!title) return json(res, 400, { ok: false, error: '歌单名不能为空' });
  const pl = store.getUserPlaylist(user.id);
  pl.lists ||= {};
  if (title === 'favorite' || pl.lists[title]) return json(res, 409, { ok: false, error: '歌单已存在' });
  pl.lists[title] = [];
  store.saveUserPlaylist(user.id, pl);
  return json(res, 200, { ok: true, data: pl });
}

export async function hPostPlaylistAdd(c) {
  const { req, res } = c;
  const user = requireUser(req, res);
  if (!user) return;
  const { key, list = 'favorite', title, artist, cover, platform, songId } = await parseBody(req);
  const k = String(key || '');
  if (!k) return json(res, 400, { ok: false, error: '缺少歌曲 key' });
  const lib = store.getLibrary();
  const pl = store.getUserPlaylist(user.id);
  const target = list === 'favorite' ? pl.favorite : (pl.lists[list] ||= []);
  if (!target.includes(k)) {
    target.push(k);
    // 引用式：优先用曲库已有信息，否则用调用方传入的在线元信息
    const entry = lib[k];
    pl.meta ||= {};
    pl.meta[k] = {
      title: title || entry?.title || k,
      artist: artist || entry?.artist || '',
      ...(cover || entry?.cover ? { cover: cover || entry.cover } : {}),
      ...(platform || entry?.platform ? { platform: platform || entry.platform } : {}),
      ...(songId || entry?.songId ? { songId: songId || entry.songId } : {}),
    };
  }
  store.saveUserPlaylist(user.id, pl);
  return json(res, 200, { ok: true, data: pl });
}

export async function hPostPlaylistAddbatch(c) {
  const { req, res } = c;
  const user = requireUser(req, res);
  if (!user) return;
  const { list, songs } = await parseBody(req);
  const name = String(list || '').trim();
  if (!name || !Array.isArray(songs) || !songs.length) {
    return json(res, 400, { ok: false, error: '缺少歌单名或歌曲列表' });
  }
  const lib = store.getLibrary();
  const pl = store.getUserPlaylist(user.id);
  const target = name === 'favorite' ? pl.favorite : (pl.lists[name] ||= []);
  pl.meta ||= {};
  let added = 0;
  for (const s of songs) {
    const k = String(s?.key || '');
    if (!k || target.includes(k)) continue;
    target.push(k);
    const entry = lib[k];
    pl.meta[k] = {
      title: s.title || entry?.title || k,
      artist: s.artist || entry?.artist || '',
      ...(s.cover || entry?.cover ? { cover: s.cover || entry.cover } : {}),
      ...(s.platform || entry?.platform ? { platform: s.platform || entry.platform } : {}),
      ...(s.songId || entry?.songId ? { songId: s.songId || entry.songId } : {}),
    };
    added++;
  }
  store.saveUserPlaylist(user.id, pl);
  return json(res, 200, { ok: true, data: { ...pl, added } });
}

export async function hPostPlaylistRemove(c) {
  const { req, res } = c;
  const user = requireUser(req, res);
  if (!user) return;
  const { key, list = 'favorite' } = await parseBody(req);
  const pl = store.getUserPlaylist(user.id);
  const target = list === 'favorite' ? pl.favorite : pl.lists[list];
  if (target) {
    const idx = target.indexOf(key);
    if (idx >= 0) target.splice(idx, 1);
  }
  store.saveUserPlaylist(user.id, pl);
  return json(res, 200, { ok: true, data: pl });
}

/**
 * 一键收藏整张在线歌单：直接以歌单名建一张自建歌单，批量写入曲目引用并缓存歌单封面。
 * 与「导入歌单」的区别：这是浏览在线歌单页时点红心的轻量动作，不需要粘贴链接/选平台，
 * 也不覆盖已有同名歌单（幂等：同一来源二次点击直接返回，红心据此点亮）。
 * 纯引用不下载音频；未入库曲目点播时按需解析入库。
 */
export async function hPostPlaylistCollectOnline(c) {
  const { req, res } = c;
  const user = requireUser(req, res);
  if (!user) return;
  const body = await parseBody(req);
  const name = String(body.name || '').trim().slice(0, 40);
  const sourceId = String(body.sourceId || '').trim();
  const platform = String(body.platform || '').trim();
  const songs = Array.isArray(body.songs) ? body.songs : [];
  if (!name || name === 'favorite') return json(res, 400, { ok: false, error: '歌单名不合法' });
  if (!sourceId) return json(res, 400, { ok: false, error: '缺少歌单来源 ID' });
  const pl = store.getUserPlaylist(user.id);
  pl.lists ||= {}; pl.meta ||= {}; pl.covers ||= {}; pl.collects ||= {};
  // 幂等：同一来源已收藏过 → 直接回当前列表，红心点亮；不同来源占同名 → 拒绝覆盖，防呆
  const prev = pl.collects[name];
  if (prev && prev.sourceId === sourceId && prev.platform === platform) {
    return json(res, 200, { ok: true, data: pl, collected: true, already: true });
  }
  if ((pl.lists[name] && !prev) || (prev && (prev.sourceId !== sourceId || prev.platform !== platform))) {
    return json(res, 409, { ok: false, error: '已有同名歌单，请先改名或移除后再收藏' });
  }
  const lib = store.getLibrary();
  const albums = store.getAlbums();
  const target = [];
  for (const s of songs.slice(0, 300)) {
    const k = String(s?.key || '');
    if (!k || target.includes(k)) continue;
    target.push(k);
    const entry = lib[k];
    const album = String(s.album || entry?.album || '');
    // 封面链：在线 per-song 图 → 曲库图 → 按专辑名取本地专辑元数据（历史 QQ 歌单 per-song 图为空）
    const cover = s.cover || entry?.cover || (album && albums[albumKey(album)]?.cover
      ? upgradeCoverUrl(albums[albumKey(album)].cover) : '');
    pl.meta[k] = {
      title: s.title || entry?.title || k,
      artist: s.artist || entry?.artist || '',
      ...(cover ? { cover } : {}),
      ...(s.platform || entry?.platform ? { platform: s.platform || entry.platform } : {}),
      ...(s.songId || entry?.songId ? { songId: s.songId || entry.songId } : {}),
      ...(album ? { album } : {}),
    };
  }
  pl.lists[name] = target;
  pl.collects[name] = { sourceId, platform, cover: String(body.cover || ''), songCount: Number(body.songCount) || target.length, at: Date.now() };
  store.saveUserPlaylist(user.id, pl);
  let coverCached = false;
  if (body.cover) {
    const cover = await cachePlaylistCover(user.id, name, body.cover);
    if (cover.cached) {
      pl.covers[name] = cover.ext;
      store.saveUserPlaylist(user.id, pl);
      coverCached = true;
    }
  }
  return json(res, 200, { ok: true, data: pl, collected: true, count: target.length, coverCached });
}

/** 取消收藏在线歌单：删除同名自建歌单引用 + 来源标记；音频文件与其它歌单不受影响 */
export async function hPostPlaylistUncollectOnline(c) {
  const { req, res } = c;
  const user = requireUser(req, res);
  if (!user) return;
  const { name } = await parseBody(req);
  const title = String(name || '').trim().slice(0, 40);
  const pl = store.getUserPlaylist(user.id);
  if (!pl.collects?.[title]) return json(res, 404, { ok: false, error: '这张歌单不是在线收藏，无法取消' });
  delete pl.lists[title];
  delete pl.covers?.[title];
  delete pl.collects[title];
  store.saveUserPlaylist(user.id, pl);
  return json(res, 200, { ok: true, data: pl, collected: false });
}

/** 导入预览：解析歌单链接/裸 ID，不写用户数据；结果内存缓存 10 分钟供确认步骤复用 */
export async function hPostPlaylistImportPreview(c) {
  const { req, res } = c;
  const user = requireUser(req, res);
  if (!user) return;
  const { link, platform } = await parseBody(req);
  if (!String(link || '').trim()) return json(res, 400, { ok: false, error: '请粘贴歌单链接' });
  try {
    const playlist = await resolvePlaylist(link, platform);
    const key = previewKey(user.id, link, platform);
    importPreviewCache.set(key, { playlist, at: Date.now() });
    return json(res, 200, { ok: true, data: { ...playlist, ...matchedOf(playlist), supported: supportedPlatforms } });
  } catch (err) {
    return json(res, 400, { ok: false, error: err?.message || '解析失败' });
  }
}

/** 确认导入：新建歌单或合并到现有歌单，封面缓存到本地 playlist-covers */
export async function hPostPlaylistImport(c) {
  const { req, res } = c;
  const user = requireUser(req, res);
  if (!user) return;
  const body = await parseBody(req);
  const link = String(body.link || '').trim();
  const platform = body.platform || '';
  if (!link) return json(res, 400, { ok: false, error: '缺少歌单链接' });
  const key = previewKey(user.id, link, platform);
  let cached = importPreviewCache.get(key);
  if (!cached || Date.now() - cached.at > 10 * 60 * 1000) {
    try {
      cached = { playlist: await resolvePlaylist(link, platform), at: Date.now() };
      importPreviewCache.set(key, cached);
    } catch (err) {
      return json(res, 400, { ok: false, error: err?.message || '解析失败' });
    }
  }
  const source = cached.playlist;
  const mode = body.mode === 'merge' ? 'merge' : 'new';
  const pl = store.getUserPlaylist(user.id);
  pl.lists ||= {};
  pl.meta ||= {};
  const name = String(body.name || source.name || '导入的歌单').trim().slice(0, 40);
  if (!name || name === 'favorite') return json(res, 400, { ok: false, error: '歌单名不合法' });
  if (mode === 'merge' && !pl.lists[name]) return json(res, 404, { ok: false, error: '要合并的歌单不存在' });
  if (mode === 'new' && pl.lists[name]) return json(res, 409, { ok: false, error: '已有同名歌单，请改名或选择合并' });
  const target = mode === 'new' ? [] : pl.lists[name];
  let added = 0;
  for (const t of source.tracks || []) {
    if (!target.includes(t.key)) { target.push(t.key); added++; }
    pl.meta[t.key] = {
      title: t.title,
      ...(t.artist ? { artist: t.artist } : {}),
      ...(t.cover ? { cover: t.cover } : {}),
      ...(t.platform ? { platform: t.platform } : {}),
      ...(t.songId ? { songId: t.songId } : {}),
    };
  }
  if (mode === 'new') pl.lists[name] = target;
  pl.imports ||= {};
  pl.imports[name] = {
    provider: source.platform,
    sourcePlaylistId: source.id,
    sourceUrl: source.sourceUrl,
    name: source.name,
    coverUrl: source.coverUrl,
    description: source.description,
    trackCount: source.trackCount,
    loadedTrackCount: source.loadedTrackCount,
    isPartial: source.isPartial,
    snapshotAt: Date.now(),
  };
  store.saveUserPlaylist(user.id, pl);
  const cover = await cachePlaylistCover(user.id, name, source.coverUrl);
  if (cover.cached) {
    pl.covers ||= {};
    pl.covers[name] = cover.ext;
    store.saveUserPlaylist(user.id, pl);
  }
  importPreviewCache.delete(key);
  return json(res, 200, {
    ok: true,
    data: { name, mode, added, total: target.length, ...matchedOf(source), coverCached: cover.cached },
  });
}
