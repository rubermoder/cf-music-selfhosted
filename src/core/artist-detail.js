/**
 * 歌手详情：点击首页「歌手墙」后进入该歌手的主页（热门单曲 + 热门专辑）。
 *
 * 布局借鉴 YesPlayMusic 的 artist.vue（github.com/rat-tu/YesPlayMusic）：
 * 歌手信息 → 热门单曲 → 热门专辑 → 播放全部。数据不用在线运营接口，
 * 复用项目已有的 NeteaseCloudMusicApi（artist_detail / artist_top_song /
 * artist_album / artist_desc），并以本地曲库与元数据为断网兜底。
 *
 * 歌手严格校验：网易搜索必须名字对得上才取 ID，避免同名/相似名串台。
 */
import { ARTIST_DETAIL_TTL_MS as CACHE_TTL, ARTIST_DETAIL_MAX as CACHE_MAX } from './cache-config.js';
import NcmApi from 'NeteaseCloudMusicApi';
import { store } from './store.js';
import { artistKey, artistNamesMatch, findArtistAvatar } from './artist-avatar.js';
import { albumKey } from './album-cover.js';
import { toSong, fromLibrary, markLocal, rememberCover } from './album-detail.js';
import { mergeLocalSongs } from './local-info.js';
import { isLocalAlbumCoverMiss } from './local-album-cover.js';
import { stripRedundantVersion } from './search.js';
import { clean, firstArtist, httpsUrl } from './text-utils.js';

const norm = artistKey;
/** 拼接歌手名：过滤空 name / 纯分隔符，避免 Netease 某些曲目 ar=[{name:''}] 拼出「 / / 」；全空则回退到当前歌手名 */
function joinArtists(list, fallback) {
  const names = (Array.isArray(list) ? list : [])
    .map((a) => String(a?.name || '').trim())
    .filter((n) => n && n !== '/' && !/^[\s/]+$/.test(n));
  return names.length ? names.join(' / ') : (fallback || '');
}
/** 专辑名清洗：纯分隔符/空白视为无专辑，避免「 / / 」这类脏值直接显示 */
function cleanAlbumName(raw) {
  const v = String(raw || '').trim();
  return v && !/^[\s/、,，|]+$/.test(v) ? v : '';
}
const cache = new Map();
const inflight = new Map();

/** 写缓存并限制容量：key 带 libraryVersion，曲库频繁变动时旧条目会不断堆积 */
function remember(key, value) {
  if (cache.size >= CACHE_MAX) cache.clear();
  cache.set(key, { value, at: Date.now() });
}

/** 歌手名是否出现在「歌手 / 合唱歌手」字段里（严格按分隔符切分，避免子串误伤） */
function hasArtist(name, artist) {
  const want = norm(name);
  if (!want) return false;
  return String(artist || '').split(/[\/、,，&]/).some((a) => norm(a) === want);
}

/** 本地艺术家库已有网易 artistId 就直接复用，省一次搜索 */
async function findArtistId(name) {
  const stored = store.getArtists()[norm(name)];
  if (stored?.artistId && /^\d+$/.test(String(stored.artistId))) return String(stored.artistId);
  try {
    const r = await NcmApi.cloudsearch({ keywords: name, type: 100, limit: 8, offset: 0 });
    const list = r?.body?.result?.artists || [];
    const hit = list.find((a) => norm(a.name) === norm(name))
      || list.find((a) => artistNamesMatch(a.name, name));
    return hit ? String(hit.id) : '';
  } catch {
    return '';
  }
}

/**
 * @param {string} name 歌手名
 * @returns {Promise<object|null>} ArtistDetail，找不到返回 null
 */
export async function getArtistDetail(name, { localOnly = false } = {}) {
  name = String(name || '').trim();
  const normName = norm(name);
  if (!normName) return null;
  // 缓存 key 带上曲库版本：下载/删除歌曲后 store.libraryVersion 递增，
  // 旧缓存（含本地归档的 songs/albums/musicSize）自动失效，避免「卡片 2 首、详情 1 首」。
  const key = `${normName}|v${store.libraryVersion}` + (localOnly ? '|local' : '');

  // 本地归档模式跳过 TTL 缓存：库内数据实时性优先，计算只是内存 filter/map（无网络请求），
  // 缓存反而会让「刚下载的歌」在详情页缺失（卡片读 store.library 实时、详情读旧缓存 → 数量对不上）。
  // 在线模式仍走缓存（避免重复请求网易 API），其 key 带 libraryVersion，下载/删除后自动失效。
  const cached = localOnly ? null : cache.get(key);
  if (cached && Date.now() - cached.at < CACHE_TTL) return cached.value;
  if (!localOnly && inflight.has(key)) return inflight.get(key);

  const task = (async () => {
    const lib = Object.values(store.getLibrary());
    const localEntries = lib.filter((e) => hasArtist(name, e.artist));
    const albumDb = store.getAlbums();

    // 本地模式只读已落库的头像/封面，不发起任何在线查询
    const avatar = localOnly
      ? { url: store.getArtists()[normName]?.avatar || localEntries.find((e) => e.cover)?.cover || '' }
      : await findArtistAvatar(name);
    const id = localOnly ? '' : await findArtistId(name);

    let description = '';
    let musicSize = localEntries.length;
    let albumSize = 0;
    let source = 'local';
    let songs = mergeLocalSongs(localEntries.map(fromLibrary));
    const albumMap = new Map();

    // 在线模式：本地专辑库里搜索时落过封面的专辑也可展示；
    // 本地模式则完全不看这份历史元数据，只按曲库实际收录归档。
    if (!localOnly) {
      for (const [k, a] of Object.entries(albumDb)) {
        if (!a.name || !hasArtist(name, a.artist)) continue;
        albumMap.set(clean(a.name), {
          key: k, name: a.name, cover: a.cover || '', artist: a.artist || name,
          platform: a.platform || 'wy', size: 0,
        });
      }
    }
    // 本地模式只按曲库实际收录的专辑归档，不把在线热门专辑混进来
    if (localOnly) {
      for (const e of localEntries) {
        if (!e.album) continue;
        const k = clean(e.album);
        if (albumMap.has(k)) continue;
        albumMap.set(k, {
          key: albumKey(e.album), name: e.album, cover: e.cover || '',
          artist: name, platform: e.platform || 'wy',
          size: localEntries.filter((x) => clean(x.album) === k).length,
        });
      }
    }
    albumSize = albumMap.size;

    if (id && !localOnly) {
      try {
        const [detailRes, topRes, albumRes, descRes] = await Promise.allSettled([
          NcmApi.artist_detail({ id }),
          NcmApi.artist_top_song({ id }),
          NcmApi.artist_album({ id, limit: 15, offset: 0 }),
          NcmApi.artist_desc({ id }),
        ]);
        const info = detailRes.status === 'fulfilled' ? (detailRes.value?.body?.data?.artist || {}) : {};
        // 搜索已严格匹配，这里再做一道校验，防止接口返回异常数据时串台
        if (!info.name || artistNamesMatch(info.name, name)) {
          const top = topRes.status === 'fulfilled' ? (topRes.value?.body?.songs || []) : [];
          const remoteAlbums = albumRes.status === 'fulfilled' ? (albumRes.value?.body?.hotAlbums || []) : [];
          const intro = descRes.status === 'fulfilled' ? (descRes.value?.body?.introduction || []) : [];

          if (top.length) {
            songs = top.map((s) => toSong({
              id: s.id,
              title: s.name,
              artist: joinArtists(s.ar || s.artists, name),
              album: cleanAlbumName(s.al?.name),
              cover: s.al?.picUrl || '',
              duration: s.dt || s.duration || 0,
              platform: 'wy',
            }));
            source = 'netease';
          }
          if (remoteAlbums.length) {
            for (const a of remoteAlbums) {
              if (!a?.name) continue;
              const k = clean(a.name);
              const prev = albumMap.get(k);
              const cover = httpsUrl(a.picUrl || a.cover || '') || prev?.cover || '';
              albumMap.set(k, {
                key: prev?.key || albumKey(a.name),
                // 保留网易专辑 id：专辑详情据此精准取曲目，避免退化为名称搜索时
                // 混入用户上传的同名单曲（如周杰伦《七里香》被搜成「用户18214376597」1 首版）
                id: String(a.id || ''),
                name: a.name, cover, artist: name, platform: 'wy',
                size: a.size || 0, publishTime: a.publishTime || 0,
              });
              rememberCover(a.name, cover, name);
            }
          }
          description = String(info.briefDesc || intro[0]?.txt || '').replace(/\s+/g, ' ').trim();
          musicSize = info.musicSize || top.length || musicSize;
          albumSize = info.albumSize || albumMap.size;
        }
      } catch { /* 任一远程失败都用本地数据兜底 */ }
    }

    // 远程热门歌单里补上用户已下载/试听过的本地歌曲
    if (source === 'netease') {
      const seen = new Set(songs.map((s) => `${clean(s.title)}|${clean(firstArtist(s.artist))}`));
      for (const entry of localEntries) {
        const s = fromLibrary(entry);
        const k = `${clean(s.title)}|${clean(firstArtist(s.artist))}`;
        if (seen.has(k)) continue;
        seen.add(k);
        songs.push(s);
      }
    }
    markLocal(songs, lib);
    // 与歌手名重复的版本标注（如苏打绿的「苏打绿版」）不展示，Live 等有区分意义的保留
    for (const song of songs) song.version = stripRedundantVersion(song.version || '', song.artist);

    // 剔除「本地假专辑」：无封面且已被补图模块确认查不到官方信息（网友自制藏集/合辑）。
    // 只读已落盘的 24h 负缓存、不发在线请求、不误伤网络抖动；未判过的仍显示，由前台 CoverArt 首次异步判定。
    const visibleAlbumValues = [...albumMap.values()].filter(
      (a) => !(!a.cover && isLocalAlbumCoverMiss(a.artist || name, a.name)),
    );
    // 本地模式的专辑总数按剔除后的口径显示，避免「N 张专辑」与实际卡片对不上
    if (source === 'local') albumSize = visibleAlbumValues.length;

    return {
      name,
      avatar: avatar.url || '',
      artistId: id,
      description,
      musicSize,
      albumSize,
      songs,
      // 热门专辑按网易曲目数/发行时间排前，本地补充的专辑沉底
      albums: visibleAlbumValues
        .sort((a, b) => (b.size || 0) - (a.size || 0) || (b.publishTime || 0) - (a.publishTime || 0))
        .slice(0, 20),
      source,
    };
  })();

  if (!localOnly) inflight.set(key, task);
  try {
    const value = await task;
    if (!localOnly) remember(key, value);
    return value;
  } finally {
    if (!localOnly) inflight.delete(key);
  }
}

/**
 * 歌手全量曲库：分页拉取《所有歌曲》/《所有专辑》（artist_songs / artist_album）。
 * 与 getArtistDetail 共用 findArtistId 的严格校验，避免同名串台；结果按 name+type+页缓存。
 * @param {string} name 歌手名
 * @param {'songs'|'albums'} type 类型
 * @param {{offset?:number, limit?:number, local?:boolean}} options 分页与本地模式
 */
export async function getArtistCatalog(name, { type = 'songs', offset = 0, limit = 100, local = false } = {}) {
  name = String(name || '').trim();
  if (!name) return null;
  const cOffset = Math.max(0, Number(offset) || 0);
  const cLimit = Math.min(200, Math.max(1, Number(limit) || 100));
  // 带曲库版本：本地归档分页缓存随下载/删除失效，与歌手详情口径一致
  const key = `catalog|${norm(name)}|${type}|${cOffset}|${cLimit}|v${store.libraryVersion}|${local ? 'local' : 'online'}`;
  const cached = cache.get(key);
  if (cached && Date.now() - cached.at < CACHE_TTL) return cached.value;
  // 分页并发去重：同一页被同时请求（列表快速滚动/多组件同时拉）时只打一次网易接口
  if (inflight.has(key)) return inflight.get(key);

  const task = (async () => {
    const lib = Object.values(store.getLibrary());
    if (type === 'songs' && local) {
      // 本地模式：只从曲库按歌手归档，不触发任何在线请求
      const list = mergeLocalSongs(lib.filter((e) => hasArtist(name, e.artist)).map(fromLibrary)).map((s) => ({ ...s, _active: 0, _quality: '320k' }));
      markLocal(list, lib);
      return { type, name, total: list.length, offset: 0, items: list.slice(cOffset, cOffset + cLimit), source: 'local' };
    }
    const id = await findArtistId(name);
    if (!id) return { type, name, total: 0, offset: cOffset, items: [], source: 'none' };

    if (type === 'albums') {
      // 注意：网易 artist_album 不返回 total（body.total 恒为 undefined），
      // 若用 items.length 兜底会随 limit 漂移（60/60 永远翻不完），与歌手主页 albumSize 对不上。
      // 真实专辑总数取 artist_detail.albumSize（与 Hero 同口径，走 getArtistDetail 缓存），
      // 翻页据此继续直到取满；artist_detail 失败才退回本次条数。
      let total = 0;
      try {
        const detail = await getArtistDetail(name);
        total = Number(detail?.albumSize) || 0;
      } catch { /* 详情失败用本次条数兜底 */ }
      const r = await NcmApi.artist_album({ id, limit: cLimit, offset: cOffset });
      const body = r?.body || {};
      const items = (body.hotAlbums || [])
        .filter((a) => a?.name)
        // 防御：网易官方专辑都带封面，正常不会命中；若个别条目无封面且已被确认查不到，同样剔除假专辑
        .filter((a) => !(!httpsUrl(a.picUrl || a.cover || '') && isLocalAlbumCoverMiss(name, a.name)))
        .map((a) => ({
          key: albumKey(a.name),
          // 保留网易专辑 id，专辑详情走精准 id 取完整曲目，不被同名用户上传单曲串台
          id: String(a.id || ''),
          name: a.name,
          cover: httpsUrl(a.picUrl || a.cover || ''),
          artist: name,
          platform: 'wy',
          size: a.size || 0,
          publishTime: a.publishTime || 0,
        }));
      return { type, name, total: Math.max(total, cOffset + items.length), offset: cOffset, items, source: 'netease' };
    }

    const r = await NcmApi.artist_songs({ id, offset: cOffset, limit: cLimit, order: 'hot' });
    const body = r?.body || {};
    const raw = body.songs || [];
    const songs = raw.map((s) => toSong({
      id: s.id,
      title: s.name,
      artist: joinArtists(s.ar || s.artists, name),
      album: cleanAlbumName(s.al?.name),
      cover: s.al?.picUrl || '',
      duration: s.dt || s.duration || 0,
      platform: 'wy',
    }));
    markLocal(songs, lib);
    for (const song of songs) song.version = stripRedundantVersion(song.version || '', song.artist);
    return { type, name, total: body.total || songs.length, offset: cOffset, items: songs, source: 'netease' };
  })();

  inflight.set(key, task);
  try {
    const value = await task;
    remember(key, value);
    return value;
  } finally {
    inflight.delete(key);
  }
}
