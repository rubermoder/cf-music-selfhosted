/**
 * 共享曲库「归档视图」服务端分组与分页。
 *
 * 背景：3 万+ 首曲目一次性下发浏览器会让 DOM 与传输都吃紧。这个模块把
 * 歌手/专辑分组从前端搬到服务端，接口只返回当前页需要的轻量摘要：
 *  - 歌手卡：名称 / 歌曲数 / 专辑数 / 一张封面，不携带整组歌曲
 *  - 专辑卡：名称 / 主歌手 / 封面 / 歌曲数，不携带整组歌曲
 *  - 歌曲行：仍返回完整 LibraryEntry（播放/收藏/删除需要完整字段）
 *
 * 排序与分组语义与旧版 LibraryView.vue 保持一致，避免切换视图后顺序跳变。
 */

const ARTIST_SPLIT = /\s*(?:\/|、|,|，|&|＆|;|；|\||\+|＋|\bfeat\.?|\bft\.?|\bwith\b|\bvs\.?)\s*/i;
const ARTIST_PLACEHOLDER = new Set(['网络歌手', '群星', '各种艺人', '未知歌手', '未知', '佚名', 'unknown', 'various artists', '—', '-']);
const ALBUM_PLACEHOLDER = new Set(['未知专辑', '无专辑', '单曲', '—', '-']);

export function norm(s) {
  return String(s || '').trim().toLowerCase();
}

export function realArtists(raw) {
  return String(raw || '').split(ARTIST_SPLIT)
    .map((s) => s.trim())
    .filter((s) => s && !ARTIST_PLACEHOLDER.has(norm(s)));
}

export function firstArtist(song) {
  return realArtists(song?.artist)[0] || '';
}

export function canOpenAlbum(song) {
  const album = String(song?.album || '').trim();
  return !!album && !ALBUM_PLACEHOLDER.has(norm(album)) && norm(album) !== norm(song?.title);
}

export function songSize(song) {
  return song?.download?.size || song?.preview?.size || song?.size || 0;
}

function matchKeyword(song, kw) {
  if (!kw) return true;
  return [song?.title, song?.artist, song?.album].some((v) => String(v || '').toLowerCase().includes(kw));
}

function sortSongs(list, sort, asc) {
  return [...list].sort((a, b) => {
    let base = 0;
    if (sort === 'title') base = String(a.title || '').localeCompare(String(b.title || ''), 'zh-CN');
    else if (sort === 'artist') base = String(a.artist || '').localeCompare(String(b.artist || ''), 'zh-CN');
    else if (sort === 'size') base = songSize(a) - songSize(b);
    else base = (a.addedAt || 0) - (b.addedAt || 0);
    return asc ? base : -base;
  });
}

/**
 * 分组排序：与旧版 sortGroups 完全同构。
 * recent 取组内最新 addedAt；size 取组内大小之和；title/artist 取组名本地序。
 * 主键相等时「歌曲数降序 → 名称升序」保持稳定，不受升降序开关影响。
 */
function sortGroups(groups, sort, asc, artistOf) {
  const keyOf = (g) => {
    if (sort === 'size') return g.songs.reduce((sum, s) => sum + songSize(s), 0);
    if (sort === 'recent') return g.songs.reduce((m, s) => Math.max(m, s.addedAt || 0), 0);
    if (sort === 'artist') return norm(artistOf(g) || g.name);
    return norm(g.name);
  };
  const numeric = sort === 'size' || sort === 'recent';
  return [...groups].sort((a, b) => {
    const ka = keyOf(a); const kb = keyOf(b);
    let primary = 0;
    if (numeric) primary = ka - kb;
    else primary = String(ka).localeCompare(String(kb), 'zh-CN');
    if (primary) return asc ? primary : -primary;
    return b.songs.length - a.songs.length || a.name.localeCompare(b.name, 'zh-CN');
  });
}

/** 统计概览始终基于全量曲库，不受搜索/排序影响 */
export function statsOfLibrary(entries) {
  let bytes = 0;
  let latestAt = 0;
  const artists = new Set();
  const albums = new Set();
  for (const song of entries) {
    bytes += songSize(song);
    if ((song.addedAt || 0) > latestAt) latestAt = song.addedAt || 0;
    for (const name of realArtists(song.artist)) artists.add(name);
    if (canOpenAlbum(song)) albums.add(norm(song.album) + '|' + norm(firstArtist(song)));
  }
  return { songs: entries.length, artists: artists.size, albums: albums.size, bytes, latestAt };
}

/**
 * 构建三类归档视图。返回 songs 已按条件过滤排序，artists/albums 为全量分组（调用方再切片）。
 */
export function buildLibraryView(entries, { keyword = '', sort = 'recent', asc = false } = {}) {
  const lib = Array.isArray(entries) ? entries : Object.values(entries || {});
  const kw = norm(keyword);
  const songs = sortSongs(lib.filter((s) => matchKeyword(s, kw)), sort, asc);

  const artistMap = new Map();
  for (const song of songs) {
    for (const name of realArtists(song.artist)) {
      if (!artistMap.has(name)) artistMap.set(name, []);
      artistMap.get(name).push(song);
    }
  }
  const artists = sortGroups(
    [...artistMap.entries()].map(([name, list]) => ({
      name,
      songs: list,
      albumCount: new Set(list.filter(canOpenAlbum).map((s) => norm(s.album) + '|' + norm(firstArtist(s)))).size,
    })),
    sort, asc, () => '',
  ).map((g) => ({
    key: g.name,
    name: g.name,
    songCount: g.songs.length,
    albumCount: g.albumCount,
    cover: g.songs.find((s) => s.cover)?.cover || '',
  }));

  const albumMap = new Map();
  for (const song of songs) {
    if (!canOpenAlbum(song)) continue;
    const artist = firstArtist(song);
    const key = norm(song.album) + '|' + norm(artist);
    let group = albumMap.get(key);
    if (!group) {
      group = { key, name: song.album, artist, cover: song.cover || '', platform: song.platform, songs: [] };
      albumMap.set(key, group);
    }
    if (!group.cover && song.cover) group.cover = song.cover;
    group.songs.push(song);
  }
  const albums = sortGroups([...albumMap.values()], sort, asc, (g) => g.artist)
    .map((g) => ({
      key: g.key,
      name: g.name,
      artist: g.artist,
      cover: g.cover,
      platform: g.platform,
      songCount: g.songs.length,
    }));

  return { songs, artists, albums, stats: statsOfLibrary(lib) };
}

/** 按视图取一页；view 非法时回落 songs。offset/limit 做边界收敛，避免异常参数拖垮服务。 */
export function pageLibraryView(built, view, offset = 0, limit = 48) {
  const all = view === 'artist' ? built.artists : view === 'album' ? built.albums : built.songs;
  const start = Math.max(0, Math.min(Number(offset) || 0, all.length));
  const size = Math.max(1, Math.min(Number(limit) || 48, 200));
  return { total: all.length, offset: start, limit: size, items: all.slice(start, start + size) };
}
