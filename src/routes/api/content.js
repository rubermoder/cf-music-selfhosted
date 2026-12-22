/** 由 api.js 拆分生成：路由 handler。ctx 由 api-context.js 提供，行为与原内联路由完全一致。 */
import { store } from '../../core/store.js';
import { search, groupSongs, getLyricSmart, displayTitle } from '../../core/search.js';
import { getCommentsSmart } from '../../core/comments.js';
import { findArtistAvatar } from '../../core/artist-avatar.js';
import { buildAvatarSvg, seedFromName } from '../../core/user-avatar.js';
import { coverAllowed, fetchCover } from '../../core/cover-proxy.js';
import { saveAlbumCovers, albumKey } from '../../core/album-cover.js';
import { upgradeCoverUrl } from '../../core/cover-quality.js';
import { backfillLibraryCovers } from '../../core/cover-backfill.js';
import { getAlbumDetail, markLocal } from '../../core/album-detail.js';
import { searchAlbums } from '../../core/album-search.js';
import { searchPlaylists } from '../../core/playlist-search.js';
import { getArtistDetail, getArtistCatalog } from '../../core/artist-detail.js';
import { getOnlineHome, getOnlinePlaylist, getOnlineArtists } from '../../core/online-discover.js';
import { getLyricTweak, setLyricOffset, setCustomLyric } from '../../core/lyric-tweaks.js';
import { readSidecar } from '../../core/lyric-embed.js';
import { json, parseBody, requireUser } from './api-context.js';
import { localTrackByKey, lyricCloudPath, staticUrlFor } from '../../core/local-library.js';
import { readCachedLyric, writeCachedLyric } from '../../core/lyric-cache.js';

export async function hGetLyric(c) {
  const { req, res, url } = c;
  if (!requireUser(req, res)) return;
  const id = url.searchParams.get('id') || '';
  const platform = url.searchParams.get('platform') || '';
  const title = url.searchParams.get('title') || '';
  const artist = url.searchParams.get('artist') || '';
  let sources = [];
  try {
    const rawSources = url.searchParams.get('sources');
    if (rawSources) {
      const parsed = JSON.parse(rawSources);
      if (Array.isArray(parsed)) sources = parsed;
    }
  } catch { /* 参数损坏则用空来源 */ }
  try {
    const songKey = store.songKey(platform, id);
    const tweak = getLyricTweak(songKey);

    // 本地曲库：歌词是同目录同名 .lrc；NAS 本地缓存优先（music/lyrics），未命中才经 CD2 /static 拉一次并落盘
    if (platform === 'local' && id) {
      let lrc = '';
      const track = localTrackByKey(id);
      const rel = lyricCloudPath(track);
      if (rel) {
        lrc = readCachedLyric(rel);
        if (!lrc) {
          try {
            const r = await fetch(staticUrlFor(rel), { signal: AbortSignal.timeout(10000) });
            if (r.ok) {
              lrc = await r.text();
              if (lrc) writeCachedLyric(rel, lrc);
            }
          } catch { /* 歌词缺失不影响播放 */ }
        }
      }
      const data = { lrc, tlyric: '' };
      if (tweak.lyric) data.lrc = tweak.lyric;
      data.offset = tweak.offset;
      data.custom = !!tweak.lyric;
      data.fromSidecar = !!lrc && !tweak.lyric;
      return json(res, 200, { ok: true, data });
    }

    // 优先读下载时存下的同源 .lrc 旁车文件（离线、天然与音频同版本）
    let sidecar = '';
    const lib = store.getLibrary();
    for (const k of [songKey, ...sources.map((s) => store.songKey(s.platform, s.songId))]) {
      const e = lib[k];
      const f = e?.download?.file || e?.preview?.file || e?.file;
      sidecar = readSidecar(f);
      if (sidecar) break;
    }
    const data = sidecar
      ? { lrc: sidecar, tlyric: '' }
      : await getLyricSmart({ platform, songId: id, sources, title, artist });
    // 优先级：用户自定义歌词 > 本地旁车 > 在线抓取；回传 offset 供前端调整时间轴
    if (tweak.lyric) data.lrc = tweak.lyric;
    data.offset = tweak.offset;
    data.custom = !!tweak.lyric;
    data.fromSidecar = !!sidecar && !tweak.lyric;
    return json(res, 200, { ok: true, data });
  } catch (err) {
    return json(res, 502, { ok: false, error: `歌词获取失败: ${err.message}` });
  }
}

export async function hPostLyricTweak(c) {
  const { req, res } = c;
  if (!requireUser(req, res)) return;
  const body = await parseBody(req);
  const platform = String(body.platform || '');
  const songId = String(body.songId || '');
  if (!platform || !songId) return json(res, 400, { ok: false, error: '缺少平台或歌曲ID' });
  const songKey = store.songKey(platform, songId);
  if (!Object.prototype.hasOwnProperty.call(body, 'offset') && !Object.prototype.hasOwnProperty.call(body, 'lyric')) {
    return json(res, 400, { ok: false, error: '缺少 offset 或 lyric' });
  }
  // 两个字段可同时更新：先写 offset 再写 lyric（lyric 为空串时清除自定义歌词）
  if (Object.prototype.hasOwnProperty.call(body, 'offset')) setLyricOffset(songKey, body.offset);
  if (Object.prototype.hasOwnProperty.call(body, 'lyric')) setCustomLyric(songKey, body.lyric);
  return json(res, 200, { ok: true, data: getLyricTweak(songKey) });
}

export async function hGetComment(c) {
  const { req, res, url } = c;
  if (!requireUser(req, res)) return;
  const platform = url.searchParams.get('platform') || 'wy';
  const id = url.searchParams.get('id') || '';
  const title = url.searchParams.get('title') || '';
  const artist = url.searchParams.get('artist') || '';
  const page = Math.max(1, parseInt(url.searchParams.get('page') || '1', 10) || 1);
  const limit = Math.min(50, Math.max(1, parseInt(url.searchParams.get('limit') || '20', 10) || 20));
  if (!id) return json(res, 400, { ok: false, error: '缺少歌曲ID' });

  let sources = [];
  try {
    const parsed = JSON.parse(url.searchParams.get('sources') || '[]');
    if (Array.isArray(parsed)) sources = parsed;
  } catch { /* 参数损坏则用当前平台兜底 */ }

  const data = await getCommentsSmart({ platform, songId: id, sources, title, artist, page, limit });
  return json(res, 200, { ok: true, data });
}

export async function hGetCover(c) {
  const { res, url } = c;
  const target = url.searchParams.get('url') || '';
  if (!target) { res.writeHead(400); return res.end(); }
  let parsed;
  try { parsed = new URL(target); } catch { res.writeHead(400); return res.end(); }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') { res.writeHead(400); return res.end(); }
  if (!coverAllowed(parsed.hostname)) { res.writeHead(403); return res.end(); }
  // kind=avatar：歌手头像落 music/avatars（与专辑封面 music/covers 分开，方便 NAS 上查看/维护）
  const ns = url.searchParams.get('kind') === 'avatar' ? 'avatars' : 'covers';
  try {
    const img = await fetchCover(target, { ns });
    if (!img) { res.writeHead(502); return res.end(); }
    res.writeHead(200, { 'Content-Type': img.type, 'Cache-Control': 'public, max-age=3600' });
    return res.end(img.body);
  } catch {
    res.writeHead(502);
    return res.end();
  }
}

export async function hGetArtistAvatar(c) {
  const { res, url } = c;
  const name = url.searchParams.get('name') || '';
  const refresh = url.searchParams.get('refresh') === '1';
  return json(res, 200, { ok: true, data: await findArtistAvatar(name, { refresh }) });
}

/** 歌手头像兜底：按名字确定性生成 SVG 图案（远程头像/歌曲封面都失败时用），无需落库 */
export async function hGetArtistAvatarSvg(c) {
  const { res, url } = c;
  const name = (url.searchParams.get('name') || '').slice(0, 120);
  const svg = buildAvatarSvg(seedFromName(name));
  res.writeHead(200, {
    'Content-Type': 'image/svg+xml; charset=utf-8',
    'Content-Length': Buffer.byteLength(svg),
    'Cache-Control': 'public, max-age=604800',
  });
  return res.end(svg);
}

export async function hGetSearch(c) {
  const { req, res, url } = c;
  if (!requireUser(req, res)) return;
  const keyword = url.searchParams.get('q') || '';
  const platform = url.searchParams.get('platform') || 'wy';
  const group = url.searchParams.get('group') !== '0'; // 默认合并
  if (!keyword) return json(res, 400, { ok: false, error: '缺少搜索关键词' });
  try {
    const results = await search(keyword, platform);
    const data = group ? groupSongs(results, keyword) : results;
    // 搜索结果里的专辑封面按权重写入本地元数据，供 Subsonic/下次搜索复用
    // 必须先存在线封面，再打本地标记（本地封面是 /api/local/cover 直链，不能进在线封面元数据）
    try { saveAlbumCovers(data); } catch { /* 落库失败不影响搜索结果 */ }
    // 与点播链路共用同一套「歌名 + 主歌手」本地命中判定：在线曲目若已有本地文件，
    // 列表直接显示「挂 / 格式」角标，避免「显示纯在线、双击却播本地 APE」的自相矛盾。
    // groupSongs 会重建条目对象，所以标记必须放在分组之后。
    markLocal(data, Object.values(store.getLibrary()));
    return json(res, 200, { ok: true, data });
  } catch (err) {
    return json(res, 502, { ok: false, error: `搜索失败: ${err.message}` });
  }
}

export async function hGetQualities(c) {
  const { res, sourceManager } = c;
  return json(res, 200, { ok: true, data: sourceManager.getQualities() });
}

export async function hGetAlbumSearch(c) {
  const { req, res, url } = c;
  if (!requireUser(req, res)) return;
  const q = url.searchParams.get('q') || '';
  if (!q) return json(res, 400, { ok: false, error: '缺少搜索关键词' });
  try {
    const data = await searchAlbums({
      q,
      page: parseInt(url.searchParams.get('page') || '1', 10) || 1,
      limit: parseInt(url.searchParams.get('limit') || '30', 10) || 30,
    });
    return json(res, 200, { ok: true, data });
  } catch (err) {
    return json(res, 502, { ok: false, error: `专辑搜索失败: ${err.message}` });
  }
}

export async function hGetAlbumDetail(c) {
  const { req, res, url } = c;
  if (!requireUser(req, res)) return;
  const detail = await getAlbumDetail({
    key: url.searchParams.get('key') || '',
    id: url.searchParams.get('id') || '',
    name: url.searchParams.get('name') || '',
    artist: url.searchParams.get('artist') || '',
    platform: url.searchParams.get('platform') || '',
  }, { localOnly: url.searchParams.get('local') === '1' });
  return json(res, 200, { ok: true, data: detail });
}

export async function hGetArtistDetail(c) {
  const { req, res, url } = c;
  if (!requireUser(req, res)) return;
  const name = url.searchParams.get('name') || '';
  if (!name) return json(res, 400, { ok: false, error: '缺少歌手名' });
  const detail = await getArtistDetail(name, { localOnly: url.searchParams.get('local') === '1' });
  if (!detail) return json(res, 404, { ok: false, error: '未找到该歌手' });
  return json(res, 200, { ok: true, data: detail });
}

export async function hGetArtistCatalog(c) {
  const { req, res, url } = c;
  if (!requireUser(req, res)) return;
  const name = url.searchParams.get('name') || '';
  const type = url.searchParams.get('type') === 'albums' ? 'albums' : 'songs';
  if (!name) return json(res, 400, { ok: false, error: '缺少歌手名' });
  const offset = Number(url.searchParams.get('offset') || 0);
  const limit = Number(url.searchParams.get('limit') || 100);
  const data = await getArtistCatalog(name, {
    type, offset, limit, local: url.searchParams.get('local') === '1',
  });
  return json(res, 200, { ok: true, data });
}

export async function hGetDiscover(c) {
  const { req, res } = c;
  if (!requireUser(req, res)) return;
  // 老曲库条目入库时没保存封面：首次打开首页时按权重链补齐并落库
  // 限流 + 失败负缓存，补图失败不影响首页其它内容
  try { await backfillLibraryCovers(store.getOnlineLibrary()); } catch { /* 忽略补图异常 */ }
  const lib = Object.values(store.getLibrary());
  const albumDb = store.getAlbums();
  const albums = Object.values(albumDb);
  const artists = Object.values(store.getArtists());

  const songCount = lib.length;
  const artistSet = new Set();
  const albumSet = new Set();
  for (const s of lib) {
    if (s.artist) String(s.artist).split(/[、,，/]/).forEach((a) => { if (a.trim()) artistSet.add(a.trim()); });
    if (s.album) albumSet.add(s.album);
  }

  // 专辑名 → 封面映射（用于给没有封面的最近添加补图）
  const coverByName = new Map();
  for (const a of albums) {
    if (a.cover && a.name) coverByName.set(String(a.name).toLowerCase(), a.cover);
  }

  // 最近添加：按 addedAt 倒序；无封面时按专辑名/歌名从专辑库补图
  const recent = [...lib]
    .sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0))
    .slice(0, 12)
    .map((s) => ({
      key: s.key, title: displayTitle(s.title, s.artist), artist: s.artist, album: s.album,
      cover: s.cover || coverByName.get(String(s.album || '').toLowerCase())
        || coverByName.get(String(s.title || '').toLowerCase()) || '',
      platform: s.platform,
      hasFile: Boolean(s.download?.file || s.preview?.file || s.file),
    }));

  // 专辑封面墙：按权重/热度取有封面的前 18 个，带 key 供点击后查精准专辑详情
  const albumWall = Object.entries(albumDb)
    .filter(([, a]) => a.cover)
    .sort(([, a], [, b]) => (b.hits || 0) - (a.hits || 0))
    .slice(0, 18)
    .map(([key, a]) => ({ key, name: a.name, cover: a.cover, artist: a.artist || '', platform: a.platform || '' }));

  // 歌手：本地有头像的优先，再补充曲库聚合的歌手
  const artistWall = [
    ...artists.filter((a) => a.avatar).map((a) => ({ name: a.name, avatar: a.avatar, count: a.hits || 0 })),
    ...[...artistSet].filter((n) => !artists.some((a) => a.name === n)).slice(0, 12).map((n) => ({ name: n, avatar: '', count: 0 })),
  ].slice(0, 12);

  return json(res, 200, {
    ok: true,
    data: {
      stats: { songs: songCount, artists: artistSet.size, albums: albumSet.size },
      recent,
      albumWall,
      artistWall,
    },
  });
}

export async function hGetPlaylistSearch(c) {
  const { req, res, url } = c;
  if (!requireUser(req, res)) return;
  const q = url.searchParams.get('q') || '';
  const page = Number(url.searchParams.get('page')) || 1;
  const limit = Number(url.searchParams.get('limit')) || 30;
  const data = await searchPlaylists({ q, page, limit });
  return json(res, 200, { ok: true, data });
}

export async function hGetOnlineDiscover(c) {
  const { req, res, url } = c;
  if (!requireUser(req, res)) return;
  // 默认 all = 网易/QQ/酷狗/酷我复合为一份；也支持 wy/tx/kg/kw 单平台
  const platform = url.searchParams.get('platform') || 'all';
  const data = await getOnlineHome(platform);
  return json(res, 200, { ok: true, data });
}

export async function hGetOnlineArtists(c) {
  const { req, res } = c;
  if (!requireUser(req, res)) return;
  const data = await getOnlineArtists();
  return json(res, 200, { ok: true, data });
}

export async function hGetOnlinePlaylist(c) {
  const { req, res, url } = c;
  if (!requireUser(req, res)) return;
  const id = url.searchParams.get('id') || '';
  const platform = url.searchParams.get('platform') || 'wy';
  // 酷我榜单 ID 形如 bang:16（与真歌单数字 pid 区分），需要放行
  if (!/^\d+$/.test(id) && !/^bang:\d+$/.test(id)) return json(res, 400, { ok: false, error: '缺少有效的歌单 ID' });
  const detail = await getOnlinePlaylist(id, platform);
  if (!detail) return json(res, 502, { ok: false, error: '歌单暂时不可用' });
  // 部分平台（如 QQ 普通歌单历史缓存）per-song 图为空：按专辑名从本地专辑元数据补一张，
  // 保证在线试听时底部播放条有封面；不写回缓存数据，只补返回体。
  const albums = store.getAlbums();
  return json(res, 200, { ok: true, data: {
    ...detail,
    songs: detail.songs.map((s) => {
      const cover = s.cover || (s.album && albums[albumKey(s.album)]?.cover
        ? upgradeCoverUrl(albums[albumKey(s.album)].cover) : '');
      return { ...s, cover, _active: 0, _quality: '320k' };
    }),
  } });
}
