/**
 * Subsonic 曲库映射与流媒体辅助：认证、快照索引、song/album 映射、流代理、封面响应
 * （从 src/routes/subsonic.js 拆出，函数体与行为保持不变）
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { config } from '../../../config.js';
import { store } from '../../core/store.js';
import { coverAllowed, fetchCover } from '../../core/cover-proxy.js';
import { getAlbumCover } from '../../core/album-cover.js';
import { localTrackByKey, staticUrlForTrack, getLocalCoverImage } from '../../core/local-library.js';
import { audioMime, serveAudioFile } from '../../core/http-utils.js';
import { UNKNOWN_ARTIST, UNKNOWN_ALBUM, fail } from './response.js';

/** 校验 Subsonic 认证，返回 user 或 null */
/** 定长比较，避免按字节提前返回造成的时序差异（Subsonic 密码/token 校验用） */
export function safeEqual(a, b) {
  const ba = Buffer.from(String(a ?? ''));
  const bb = Buffer.from(String(b ?? ''));
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

export function authUser(req, url) {
  const q = url.searchParams;
  const username = q.get('u');
  if (!username) return null;
  const users = store.getUsers();
  const user = Object.values(users).find((u) => u.username === username);
  if (!user) return null;
  const secret = user.subsonicPass || '';
  // fail closed：没有 Subsonic 口令的账号一律拒绝（否则空口令 + 空密码会直接通过）
  if (!secret) return null;
  const token = q.get('t');
  const salt = q.get('s');
  if (token && salt) {
    const expect = crypto.createHash('md5').update(secret + salt).digest('hex');
    return safeEqual(expect, String(token).toLowerCase()) ? user : null;
  }
  let pass = q.get('p') || '';
  if (pass.startsWith('enc:')) {
    pass = Buffer.from(pass.slice(4), 'hex').toString('utf8');
  }
  return safeEqual(pass, secret) ? user : null;
}

export function safeDecode(s) {
  const raw = String(s ?? '');
  try { return decodeURIComponent(raw); } catch { return raw; }
}

/** 歌手 / 专辑的稳定 ID（专辑带上歌手，避免跨歌手同名专辑撞车） */
export function artistIdOf(name) { return `ar-${encodeURIComponent(name || UNKNOWN_ARTIST)}`; }
export function albumIdOf(artist, album) { return `al-${encodeURIComponent(artist || UNKNOWN_ARTIST)}|${encodeURIComponent(album || UNKNOWN_ALBUM)}`; }
export function parseAlbumId(id) {
  if (typeof id !== 'string' || !id.startsWith('al-')) return null;
  const rest = id.slice(3);
  const sep = rest.indexOf('|');
  if (sep < 0) return { artist: null, album: safeDecode(rest) }; // 兼容旧 ID：al-<enc 专辑名>
  return { artist: safeDecode(rest.slice(0, sep)), album: safeDecode(rest.slice(sep + 1)) };
}

/**
 * 曲库快照 + 派生索引（按歌手/专辑分组、搜索用的小写索引）。
 * 以 store.getLibrary() 返回的对象身份做缓存键：索引重建 / 曲库写入后会换新对象，自动失效。
 */
let snapRef = null;
let snapVal = null;
export function snapshot() {
  const lib = store.getLibrary();
  if (snapRef === lib && snapVal) return snapVal;
  const songs = Object.values(lib);
  const byArtist = new Map(); // 歌手名 → { name, songs, albumIds:Set }
  const byAlbum = new Map(); // 专辑 ID → { id, name, artist, songs }
  const albumByName = new Map(); // 专辑名 → 首个专辑（兼容旧 al-<专辑名> ID）
  const search = [];
  for (const s of songs) {
    const artist = s.artist || UNKNOWN_ARTIST;
    const album = s.album || UNKNOWN_ALBUM;
    let ar = byArtist.get(artist);
    if (!ar) byArtist.set(artist, ar = { name: artist, songs: [], albumIds: new Set() });
    ar.songs.push(s);
    const aid = albumIdOf(artist, album);
    let al = byAlbum.get(aid);
    if (!al) {
      al = { id: aid, name: album, artist, songs: [] };
      byAlbum.set(aid, al);
      if (!albumByName.has(album)) albumByName.set(album, al);
    }
    al.songs.push(s);
    ar.albumIds.add(aid);
    search.push({ s, t: String(s.title || '').toLowerCase(), a: artist.toLowerCase(), b: album.toLowerCase() });
  }
  const artists = [...byArtist.values()].map((a) => ({
    id: artistIdOf(a.name),
    name: a.name,
    coverArt: artistIdOf(a.name),
    albumCount: a.albumIds.size,
  }));
  snapVal = { lib, songs, byArtist, byAlbum, albumByName, artists, search };
  snapRef = lib;
  return snapVal;
}

export function findAlbum(id) {
  const s = snapshot();
  if (s.byAlbum.has(id)) return s.byAlbum.get(id);
  const parsed = parseAlbumId(id);
  if (parsed) {
    if (parsed.artist !== null) return s.byAlbum.get(id) || null;
    return s.albumByName.get(parsed.album) || null;
  }
  return s.albumByName.get(id) || null;
}

/** 把曲库条目映射为 Subsonic song（在线条目与 CD2 本地条目同形） */
export function toSong(song) {
  const isLocal = song.platform === 'local' || song.local === true;
  const fileName = isLocal
    ? `${song.title || '未命名'}${song.ext || ''}`
    : path.basename(song.file || '');
  const extRaw = isLocal ? String(song.ext || '') : path.extname(fileName);
  const ext = (extRaw || path.extname(fileName) || '').toLowerCase();
  const artist = song.artist || UNKNOWN_ARTIST;
  const album = song.album || UNKNOWN_ALBUM;
  return {
    id: song.key,
    parent: artistIdOf(artist),
    title: song.title || fileName,
    album,
    artist,
    isDir: false,
    contentType: audioMime(ext),
    suffix: ext.replace('.', ''),
    size: song.size || 0,
    // 本地索引目前没有时长字段 → 0（客户端按流实际时长自适应；后续索引 v3 可补）
    duration: Math.round((song.duration || 0) / 1000),
    path: `${artist}/${album}/${fileName}`,
    created: new Date(song.addedAt || Date.now()).toISOString(),
    playCount: 0,
    ...(song.year ? { year: song.year } : {}),
    ...(song.disc ? { discNumber: song.disc } : {}),
    // 有封面才声明 coverArt，客户端拿到后走 getCoverArt?id=<songKey>
    ...(song.cover ? { coverArt: song.key } : {}),
  };
}

/** 专辑条目（getArtist 子项 / search3 结果通用） */
export function toAlbumEntry(al, parent) {
  return {
    id: al.id,
    parent: parent || artistIdOf(al.artist),
    title: al.name,
    name: al.name,
    album: al.name,
    artist: al.artist,
    isDir: true,
    songCount: al.songs.length,
    ...(al.songs.some((s) => s.cover) || getAlbumCover(al.name) ? { coverArt: al.id } : {}),
  };
}

/** 流式输出本地音频（在线曲库文件，支持 Range）；与 Web /music 共用同一地基实现 */
export function streamAudio(req, res, file) {
  if (!file || !fs.existsSync(file)) return false;
  const full = path.resolve(file);
  if (!full.startsWith(path.resolve(config.paths.music))) return false;
  serveAudioFile(req, res, full, audioMime(path.extname(full)));
  return true;
}

/**
 * 本地（CD2 挂载）曲目播放：代理 /static 直链并透传 Range。
 * 走代理而不是 302：①部分客户端对音频 302 处理不佳；②客户端不必能直连 CD2 端口；
 * ③客户端断开时通过 AbortController 立刻取消上游请求，避免长连接堆积。
 */
export function streamLocal(req, res, url, song) {
  const track = localTrackByKey(song.key);
  const target = staticUrlForTrack(track);
  if (!target) return fail(res, url, 70, '歌曲文件不存在');
  const ac = new AbortController();
  res.on('close', () => { try { ac.abort(); } catch { /* 已结束 */ } });
  const headers = {};
  if (req.headers.range) headers.Range = req.headers.range;
  // CD2 在并发高时偶发上游重置：未发出响应头前自动重试一次，避免客户端直接播放失败
  const fetchUpstream = async (attempt = 0) => {
    try {
      const up = await fetch(target, { headers, signal: ac.signal });
      if (up.status >= 500 && attempt < 1) {
        try { await up.body?.cancel(); } catch { /* 忽略 */ }
        await new Promise((r) => setTimeout(r, 500));
        return fetchUpstream(attempt + 1);
      }
      return up;
    } catch (err) {
      if (err?.name === 'AbortError' || attempt >= 1) throw err;
      await new Promise((r) => setTimeout(r, 500));
      return fetchUpstream(attempt + 1);
    }
  };
  fetchUpstream().then(async (up) => {
    if (up.status !== 200 && up.status !== 206) {
      try { await up.body?.cancel(); } catch { /* 忽略 */ }
      res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
      res.end('upstream error');
      return;
    }
    const out = {
      'Content-Type': up.headers.get('content-type') || audioMime(track?.ext || song.ext),
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
    };
    const cl = up.headers.get('content-length');
    if (cl) out['Content-Length'] = cl;
    const cr = up.headers.get('content-range');
    if (cr) out['Content-Range'] = cr;
    res.writeHead(up.status === 206 ? 206 : 200, out);
    if (req.method === 'HEAD' || !up.body) {
      try { await up.body?.cancel(); } catch { /* 忽略 */ }
      res.end();
      return;
    }
    const node = Readable.fromWeb(up.body);
    node.on('error', () => { try { res.destroy(); } catch { /* 已断开 */ } });
    res.on('close', () => { try { node.destroy(); } catch { /* 已结束 */ } });
    node.pipe(res);
  }).catch((err) => {
    if (res.headersSent) { try { res.end(); } catch { /* 已结束 */ } return; }
    if (err?.name === 'AbortError') { try { res.end(); } catch { /* 已结束 */ } return; }
    res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
    res.end('upstream error');
  });
  return true;
}

/** 统一封面响应：本地相对路径 → 磁盘缓存字节；在线 http(s) → 白名单代理（头像落 music/avatars，封面落 music/covers） */
export async function serveCover(res, target, { avatar = false } = {}) {
  const notFound = () => {
    if (!res.headersSent) res.writeHead(404, { 'Access-Control-Allow-Origin': '*' });
    try { res.end(); } catch { /* 已结束 */ }
  };
  if (!target) return notFound();
  if (target.startsWith('/api/local/cover')) {
    let key = '';
    try { key = new URL(target, 'http://internal').searchParams.get('key') || ''; } catch { /* 忽略 */ }
    // 本地云盘封面：走 NAS 磁盘缓存（首次从 CD2 拉一次落盘），直接回图片字节
    const img = await getLocalCoverImage(localTrackByKey(key));
    if (!img) return notFound();
    res.writeHead(200, {
      'Content-Type': img.type, 'Content-Length': img.body.length,
      'Cache-Control': 'public, max-age=604800', 'Access-Control-Allow-Origin': '*',
    });
    return res.end(img.body);
  }
  let parsed;
  try { parsed = new URL(target); } catch { return notFound(); }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !coverAllowed(parsed.hostname)) return notFound();
  const img = await fetchCover(target, { ns: avatar ? 'avatars' : 'covers' }).catch(() => null);
  if (!img) return notFound();
  res.writeHead(200, {
    'Content-Type': img.type, 'Cache-Control': 'public, max-age=3600',
    'Access-Control-Allow-Origin': '*',
  });
  return res.end(img.body);
}
