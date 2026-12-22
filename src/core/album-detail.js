/**
 * 专辑详情：点击首页「专辑精选」后取精准专辑曲目列表。
 *
 * 数据源优先级：网易云专辑搜索(type=10) + 专辑详情(album) → 本地曲库同专辑歌曲。
 * 复用项目已有的 NeteaseCloudMusicApi，不新增依赖；网络失败时降级为本地曲库，
 * 保证 NAS 断网也能看到已收录歌曲。
 */
import NcmApi from 'NeteaseCloudMusicApi';
import { store } from './store.js';
import { albumKey, COVER_PRIORITY } from './album-cover.js';
import { PLATFORM_NAMES } from './search.js';
import { localInfoOf, mergeLocalInfo, mergeLocalSongs } from './local-info.js';
import { splitVersion, clean, cleanAlbum, firstArtist, httpsUrl, formatDuration } from './text-utils.js';

/** 统一为前端 Song 结构，直接复用 SongTable / playSong */
export function toSong({ id, title, artist, album, cover, duration, platform = 'wy', formats, variants, localInfo }) {
  const songId = String(id);
  const key = `${platform}:${songId}`;
  const v = splitVersion(title);
  const platformName = PLATFORM_NAMES[platform] || platform;
  return {
    id: key,
    title: v.title || title,
    version: v.versions.join(' · '),
    artist: artist || '未知',
    album: album || '',
    cover: httpsUrl(cover),
    duration: duration || 0,
    durationText: formatDuration(duration),
    platform,
    platformName,
    songId,
    key,
    qualities: [],
    sourceCount: 1,
    // 单一来源：sources 里的 platformName 必须与外层同源，
    // 否则非网易曲目在「换源」列表里会显示成 tx/kg 这类平台代号
    sources: [{ platform, platformName, songId, key, qualities: [] }],
    ...(formats?.length > 1 ? { formats } : {}),
    ...(variants?.length > 1 ? { variants } : {}),
    ...(localInfo ? { localInfo } : {}),
  };
}

export function fromLibrary(entry) {
  return toSong({
    id: entry.songId,
    title: entry.title,
    artist: entry.artist,
    album: entry.album,
    cover: entry.cover,
    duration: entry.duration || 0,
    platform: entry.platform,
    formats: entry.formats,
    variants: entry.variants,
    localInfo: localInfoOf(entry),
  });
}

/** 把搜索到的曲目与本地曲库交叉标记，便于 UI 显示「已在曲库」 */
export function markLocal(songs, lib) {
  const byKey = new Map(lib.map((e) => [e.key, e]));
  const byName = new Map();
  // 同名的本地条目可能同时有下载版与挂载版：按名字收集全部，供 localInfo 归并
  for (const e of lib) {
    const k = `${clean(e.title)}|${clean(firstArtist(e.artist))}`;
    if (!byName.has(k)) byName.set(k, []);
    byName.get(k).push(e);
  }
  for (const s of songs) {
    const nameKey = `${clean(s.title)}|${clean(firstArtist(s.artist))}`;
    const exact = byKey.get(s.key);
    const named = byName.get(nameKey) || [];
    const hit = exact || named[0];
    if (hit) {
      s.inLibrary = true;
      s.libraryKey = hit.key;
      if (!s.cover && hit.cover) s.cover = hit.cover;
      // 汇总这条在线曲目对应的全部本地来源（下载 + 挂载同曲合并），打上完整 localInfo
      const sources = exact ? [exact, ...named.filter((e) => e.key !== exact.key)] : named;
      let li;
      for (const e of sources) li = mergeLocalInfo(li, localInfoOf(e));
      if (li) s.localInfo = li;
    }
  }
}

/** 把远程专辑封面按权重落库，供下次首页/Subsonic 复用（歌手详情页复用同一份） */
export function rememberCover(name, cover, artist) {
  if (!name || !cover) return;
  const all = store.getAlbums();
  const key = albumKey(name);
  const prev = all[key];
  if (prev?.cover) return;
  all[key] = {
    name, cover, artist: artist || prev?.artist || '', platform: 'wy',
    priority: COVER_PRIORITY.wy, hits: prev?.hits || 1,
    createdAt: prev?.createdAt || Date.now(), updatedAt: Date.now(), lastHitAt: Date.now(),
  };
  store.saveAlbums(all);
}

/**
 * @param {{key?: string, id?: string, name?: string, artist?: string, platform?: string}} query
 * @returns {Promise<{name: string, artist: string, cover: string, songs: any[], source: string}>}
 */
export async function getAlbumDetail(query = {}, { localOnly = false } = {}) {
  const albums = store.getAlbums();
  const lib = Object.values(store.getLibrary());
  const rec = (query.key && albums[query.key]) || albums[albumKey(query.name)];
  const name = rec?.name || query.name || '';
  // 本地曲库同专辑歌曲（断网兜底，也用于给远程曲目打「已在曲库」标记）
  const localEntries = lib.filter((e) => albumKey(e.album) === albumKey(name) && name);
  // 优先信任调用方（专辑墙卡片）带的歌手；其次曲库元数据。
  // 仅当元数据明显与本地曲库歌手不符（旧数据被搜索来源污染）时才用曲库歌手兜底。
  const localArtist = localEntries[0]?.artist || '';
  const recArtist = rec?.artist || '';
  const artist = query.artist
    || (localArtist && recArtist && !localArtist.includes(recArtist) ? localArtist : (recArtist || localArtist));
  let cover = rec?.cover || '';
  let songs = [];
  let source = 'local';

  if (!cover) cover = localEntries.find((e) => e.cover)?.cover || '';

  if (!localOnly) {
    try {
      const want = cleanAlbum(name);
      const wantArtist = clean(firstArtist(artist));
      const keyword = `${name} ${firstArtist(artist)}`.trim();
      // 专辑名 + 歌手 / 仅专辑名 两路搜，合并候选后按「名称精确 + 歌手匹配 + 曲目数」打分
      // 避免选中同名但歌手无关的 1 首单曲（网易搜索里这类候选很多）
      const [withArtist, byName] = await Promise.all([
        NcmApi.cloudsearch({ keywords: keyword, type: 10, limit: 12, offset: 0 }).catch(() => null),
        NcmApi.cloudsearch({ keywords: name, type: 10, limit: 20, offset: 0 }).catch(() => null),
      ]);
      const byId = new Map();
      for (const a of [...(withArtist?.body?.result?.albums || []), ...(byName?.body?.result?.albums || [])]) {
        if (a?.id) byId.set(a.id, a);
      }
      const score = (a) => {
        const nm = cleanAlbum(a.name);
        const ar = clean(a.artist?.name || '');
        let s = nm === want ? 100 : (nm && (nm.includes(want) || want.includes(nm)) ? 40 : 0);
        if (wantArtist) {
          if (ar) s += (ar === wantArtist || ar.includes(wantArtist) || wantArtist.includes(ar)) ? 50 : -60;
          // 搜索结果里大量用户上传的同名单曲 artist 为空：旧逻辑「不加不扣」让它们靠
          // 名称精确拿到 100 分胜出（周杰伦《七里香》→ 1 首「用户18214376597」）。空歌手必须降权。
          else s -= 45;
        }
        // 曲目数：真实专辑通常多首，1 首几乎都是用户上传的单曲/翻唱，不能靠体量小的优势胜出
        s += Math.min(a.size || 0, 20) - (a.size <= 1 ? 15 : 0);
        return s;
      };
      const match = [...byId.values()].sort((a, b) => score(b) - score(a))[0];
      const remoteArtist = clean(match?.artist?.name || '');
      const nameOk = match && cleanAlbum(match.name) === want;
      // 有目标歌手但候选歌手为空 → 不可采信（宁可走本地兜底，也不展示冒牌单曲）
      const artistOk = !wantArtist || (!!remoteArtist && (remoteArtist.includes(wantArtist) || wantArtist.includes(remoteArtist)));
      // 专辑搜索卡片带 id 时直接精准取曲目，避免同名专辑搜索匹配错
      const directId = /^\d+$/.test(String(query.id || '')) ? String(query.id) : '';
      const useId = directId || (match?.id && nameOk && artistOk && !(wantArtist && !remoteArtist && localEntries.length) ? match.id : '');
      if (useId) {
        const detail = await NcmApi.album({ id: useId });
        const body = detail?.body || {};
        // directId 命中时没有搜索候选，album 兜底用调用方给的名字/歌手，避免解构 undefined
        const album = body.album || match || { name, artist: { name: artist } };
        const list = body.songs || [];
        if (list.length) {
          const albumName = album.name || name;
          cover = httpsUrl(album.picUrl || cover);
          songs = list.map((s) => toSong({
            id: s.id,
            title: s.name,
            artist: (s.ar || s.artists || []).map((a) => a.name).join(' / ') || artist,
            album: albumName,
            cover: (s.al?.picUrl || album.picUrl || '').toString(),
            duration: s.dt || s.duration || 0,
          }));
          source = 'netease';
          rememberCover(albumName, cover, album.artist?.name || artist);
          if (albumName && cleanAlbum(albumName) !== cleanAlbum(name)) rememberCover(name, cover, artist);
        }
      }
    } catch { /* 网络失败走本地兜底 */ }
  }

  if (!songs.length) songs = mergeLocalSongs(localEntries.map(fromLibrary));

  // 去重（同名同歌手）并标记本地是否已收录
  const seen = new Set();
  songs = songs.filter((s) => {
    const k = `${clean(s.title)}|${clean(firstArtist(s.artist))}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  markLocal(songs, lib);

  return {
    name: name || '未知专辑',
    artist: artist || (songs[0]?.artist || ''),
    cover,
    songs,
    source,
  };
}
