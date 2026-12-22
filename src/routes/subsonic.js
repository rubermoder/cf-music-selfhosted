/**
 * Subsonic / OpenSubsonic 兼容层
 * 让音流(Feishin/Symfonium/Substreamer 等)手机客户端把 CF Music 当成 Subsonic 服务器连接
 *
 * 认证：Subsonic 三种方式都支持
 *   1. u + p 明文
 *   2. u + p=enc:hex
 *   3. u + t=md5(password+salt) + s=salt  (token，客户端主流方式)
 *
 * 曲库映射：合并曲库 store.getLibrary() = 在线共享库 + CD2 只读挂载索引（约 3.2 万首）
 *   - 每条曲目 = 一首 song；本地条目（platform='local'，key=local:xxx）只读
 *   - 用户的 favorite 歌单 = Subsonic 的 "收藏" 列表
 *
 * 规模化要点（3 万首级曲库）：
 *   - 派生索引（按歌手/专辑分组、搜索小写索引）按曲库快照对象缓存，只有 bumpLibraryVersion 才重建；
 *   - 专辑 ID 带上歌手（al-<enc artist>|<enc album>），避免不同歌手同名专辑（精选集/Greatest Hits）串歌；
 *   - 本地曲目 stream/download 代理 CD2 /static 直链并透传 Range（客户端不需要能直连 CD2，也不依赖 302）；
 *   - 本地封面解析带目录缓存 + in-flight 合并 + 6 路探测限流，避免一次拉几百张封面打满 CD2。
 */

import { store } from '../core/store.js';
import { artistKey } from '../core/artist-avatar.js';
import { getAlbumCover } from '../core/album-cover.js';
import {
  API_VERSION, SERVER_VERSION, UNKNOWN_ARTIST, UNKNOWN_ALBUM, respond, fail,
} from './subsonic/response.js';
import {
  authUser, safeDecode, artistIdOf, albumIdOf, parseAlbumId, snapshot, findAlbum,
  toSong, toAlbumEntry, streamAudio, streamLocal, serveCover,
} from './subsonic/library.js';

export { API_VERSION, SERVER_VERSION };

/**
 * Subsonic 路由入口
 * @returns {boolean} 是否由本模块处理
 */
export function handleSubsonic(req, res, url) {
  const pathname = url.pathname;
  // 兼容两种客户端习惯：
  //   /rest/xxx.view  /rest/xxx   （客户端填了完整 /rest 地址）
  //   /xxx.view                    （客户端只填根地址，自己拼 /rest）
  const m = pathname.match(/^\/rest\/([\w]+)(?:\.view)?$/) || pathname.match(/^\/([\w]+)\.view$/);
  if (!m) return false;
  const method = m[1];

  const user = authUser(req, url);
  if (!user) {
    return fail(res, url, 10, '用户名或密码错误');
  }

  const snap = snapshot();
  const lib = snap.lib;
  const songs = snap.songs;
  const q = url.searchParams;

  // 统一兜底：畸形参数（如 decodeURIComponent 抛错）不能变成进程级未捕获异常或让客户端挂起
  try {
  switch (method) {
    case 'ping':
      return respond(res, url, {});

    case 'getLicense':
      return respond(res, url, { license: { valid: true, email: 'cfmusic@local', licenseExpires: 'never' } });

    case 'getUser':
      return respond(res, url, { user: { username: user.username, admin: user.isAdmin, email: `${user.username}@cfmusic` } });

    case 'getScanStatus':
      return respond(res, url, { scanStatus: { scanning: false, count: songs.length } });

    case 'getMusicFolders':
      return respond(res, url, { musicFolders: { musicFolder: [{ id: 1, name: 'CF Music 曲库' }] } });

    case 'getArtists':
    case 'getIndexes': {
      const artists = snap.artists;
      return respond(res, url, {
        artists: { ignoredArticles: 'The El La Los Las Le Les', index: [{ name: '*', artist: artists }] },
        indexes: { ignoredArticles: 'The El La Los Las Le Les', index: [{ name: '*', artist: artists }] },
      });
    }

    case 'getMusicDirectory':
    case 'getArtist': {
      const id = q.get('id') || '';
      // 曲库根目录（getMusicFolders 的 id=1）：列出全部歌手
      if (id === '1' || id === '') {
        const child = snap.artists.map((a) => ({
          id: a.id, parent: '1', title: a.name, name: a.name, isDir: true,
          ...(a.coverArt ? { coverArt: a.coverArt } : {}),
        }));
        return respond(res, url, { directory: { id: id || '1', name: 'CF Music 曲库', child } });
      }
      // 专辑目录（部分客户端用 getMusicDirectory 展开专辑）：返回歌曲列表
      const album = findAlbum(id);
      if (album) {
        return respond(res, url, {
          directory: { id, name: album.name, parent: artistIdOf(album.artist), child: album.songs.map(toSong) },
        });
      }
      // 歌手：返回专辑目录列表
      const artistName = id.startsWith('ar-') ? safeDecode(id.slice(3)) : id;
      const artistSongs = snap.byArtist.get(artistName)?.songs || [];
      const albums = new Map();
      for (const s of artistSongs) {
        const albumName = s.album || UNKNOWN_ALBUM;
        const artist = s.artist || UNKNOWN_ARTIST;
        const aid = albumIdOf(artist, albumName);
        let a = albums.get(aid);
        if (!a) { a = { id: aid, name: albumName, artist, songs: [] }; albums.set(aid, a); }
        a.songs.push(s);
      }
      const child = [...albums.values()].map((a) => toAlbumEntry(a, id));
      return respond(res, url, {
        directory: { id, name: artistName, child },
        artist: {
          id, name: artistName,
          coverArt: artistIdOf(artistName),
          albumCount: albums.size, album: child,
        },
      });
    }

    case 'getAlbum': {
      const id = q.get('id') || '';
      const album = findAlbum(id);
      if (!album) return fail(res, url, 70, '专辑不存在');
      const list = album.songs;
      const hasCover = Boolean(getAlbumCover(album.name)) || list.some((s) => s.cover);
      return respond(res, url, {
        album: {
          id: album.id, parent: artistIdOf(album.artist),
          name: album.name, artist: album.artist, songCount: list.length,
          created: new Date(list[0]?.addedAt || Date.now()).toISOString(),
          ...(hasCover ? { coverArt: album.id } : {}),
          song: list.map(toSong),
        },
      });
    }

    case 'getMusicDirectoryChild':
    case 'getSong': {
      const id = q.get('id') || '';
      const song = lib[id];
      if (!song) return fail(res, url, 70, '歌曲不存在');
      return respond(res, url, { song: toSong(song) });
    }

    case 'search3':
    case 'search2': {
      const query = (q.get('query') || '').trim().toLowerCase();
      const num = (name, def, max) => {
        const v = parseInt(q.get(name) || '', 10);
        return Number.isFinite(v) && v >= 0 ? Math.min(v, max) : def;
      };
      const songLimit = num('songCount', 50, 500);
      const albumLimit = num('albumCount', 20, 200);
      const artistLimit = num('artistCount', 20, 200);
      const matchedSongs = [];
      const matchedAlbums = [];
      const matchedArtists = [];
      if (query) {
        for (const it of snap.search) {
          if (matchedSongs.length >= songLimit) break;
          if (it.t.includes(query) || it.a.includes(query) || it.b.includes(query)) matchedSongs.push(it.s);
        }
        for (const al of snap.byAlbum.values()) {
          if (matchedAlbums.length >= albumLimit) break;
          if (al.name.toLowerCase().includes(query) || al.artist.toLowerCase().includes(query)) matchedAlbums.push(al);
        }
        for (const ar of snap.artists) {
          if (matchedArtists.length >= artistLimit) break;
          if (ar.name.toLowerCase().includes(query)) matchedArtists.push(ar);
        }
      }
      const result = {
        artist: matchedArtists,
        album: matchedAlbums.map((al) => toAlbumEntry(al)),
        song: matchedSongs.map(toSong),
      };
      return respond(res, url, { searchResult3: result, searchResult2: result });
    }

    case 'getStarred':
    case 'getStarred2': {
      const pl = store.getUserPlaylist(user.id);
      const favKeys = pl.favorite || [];
      const fav = favKeys.map((k) => lib[k]).filter(Boolean).map(toSong);
      return respond(res, url, {
        starred: { song: fav, album: [] },
        starred2: { song: fav, album: [] },
      });
    }

    case 'getPlaylists': {
      const pl = store.getUserPlaylist(user.id);
      const lists = [{ id: 'favorite', name: '我喜欢的音乐', songCount: (pl.favorite || []).length, owner: user.username, public: false }];
      for (const [name, arr] of Object.entries(pl.lists || {})) {
        lists.push({ id: `list-${encodeURIComponent(name)}`, name, songCount: arr.length, owner: user.username, public: false });
      }
      return respond(res, url, { playlists: { playlist: lists } });
    }

    case 'getPlaylist': {
      const id = q.get('id') || 'favorite';
      const pl = store.getUserPlaylist(user.id);
      const keys = id === 'favorite' ? (pl.favorite || []) : (pl.lists?.[safeDecode(id.replace(/^list-/, ''))] || []);
      const name = id === 'favorite' ? '我喜欢的音乐' : safeDecode(id.replace(/^list-/, ''));
      return respond(res, url, {
        playlist: { id, name, owner: user.username, songCount: keys.length, entry: keys.map((k) => lib[k]).filter(Boolean).map(toSong) },
      });
    }

    case 'stream':
    case 'download': {
      const id = q.get('id') || '';
      const song = lib[id];
      if (!song) return fail(res, url, 70, '歌曲不存在');
      if (song.platform === 'local' || song.local) {
        return streamLocal(req, res, url, song);
      }
      if (!streamAudio(req, res, song.file)) {
        return fail(res, url, 70, '歌曲文件不存在');
      }
      return true;
    }

    case 'getCoverArt': {
      // 图片 ID 约定：ar-<歌手名> / al-<歌手>|<专辑> / 歌曲 key，与上面 coverArt 字段一致
      const id = q.get('id') || '';
      let target = '';
      let isAvatar = false;
      if (id.startsWith('ar-')) {
        const name = safeDecode(id.slice(3));
        target = store.getArtists()[artistKey(name)]?.avatar || '';
        isAvatar = !!target;
        if (!target) {
          // 本地歌手没有在线头像：回退到该歌手任意一首有封面的歌
          const ar = snap.byArtist.get(name);
          const withCover = ar?.songs.find((s) => s.cover);
          target = withCover ? withCover.cover : '';
        }
      } else if (id.startsWith('al-')) {
        const album = findAlbum(id);
        const parsed = parseAlbumId(id);
        // 本地专辑元数据优先，回退曲库条目自带封面
        target = getAlbumCover(parsed?.album || '')
          || album?.songs.find((s) => s.cover)?.cover || '';
      } else {
        target = lib[id]?.cover || '';
      }
      serveCover(res, target, { avatar: isAvatar }).catch(() => {
        if (!res.headersSent) res.writeHead(404, { 'Access-Control-Allow-Origin': '*' });
        try { res.end(); } catch { /* 已结束 */ }
      });
      return true;
    }

    case 'getLyrics': {
      const artist = q.get('artist') || '';
      const title = q.get('song') || '未知';
      return respond(res, url, { lyrics: { artist, song: title, text: '暂无歌词' } });
    }

    case 'star':
    case 'unstar': {
      const ids = q.getAll('id');
      const pl = store.getUserPlaylist(user.id);
      pl.favorite ||= [];
      for (const id of ids) {
        if (method === 'star' && !pl.favorite.includes(id)) {
          pl.favorite.push(id);
          if (lib[id]) { pl.meta ||= {}; pl.meta[id] = { title: lib[id].title, artist: lib[id].artist }; }
        } else if (method === 'unstar') {
          pl.favorite = pl.favorite.filter((k) => k !== id);
        }
      }
      store.saveUserPlaylist(user.id, pl);
      return respond(res, url, {});
    }

    case 'setRating':
    case 'scrobble':
    case 'getNowPlaying':
    case 'getPodcasts':
    case 'getGenres':
      return respond(res, url, method === 'scrobble' ? {} : { nowPlaying: { entry: [] }, genres: { genre: [] } });

    default:
      return respond(res, url, {});
  }
  } catch (err) {
    console.error('[subsonic] 未捕获错误', method, err.message);
    if (res.headersSent) { try { res.end(); } catch { /* 连接已断 */ } return; }
    try { fail(res, url, 0, '服务器内部错误'); } catch { /* 响应已发出 */ }
  }
}
