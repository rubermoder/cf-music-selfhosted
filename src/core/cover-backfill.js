/**
 * 曲库封面补齐：老数据入库时没有保存封面，这里按「严格歌名 + 歌手匹配」补齐。
 *
 * 借鉴 trackmend / music-librarian 的元数据匹配契约：
 * 候选必须同时满足「歌名归一化相同」「歌手严格匹配」「版本不串（现场/合集不顶替录音室）」，
 * 否则宁可留空也不冒用同名不同歌手的图。
 * - 成功结果写回 library.json 与 albums.json，后续请求零网络开销。
 * - 失败 10 分钟负缓存，请求并发去重并设总超时，不阻塞首页。
 */
import { COVER_BACKFILL_NEGATIVE_TTL_MS as NEGATIVE_TTL } from './cache-config.js';
import NcmApi from 'NeteaseCloudMusicApi';
import { store } from './store.js';
import { albumKey, COVER_PRIORITY } from './album-cover.js';
import { search } from './search.js';
import { upgradeCoverUrl, coverScore, isLowResCover } from './cover-quality.js';
import { clean, cleanAlbum, firstArtist, splitArtists, httpsUrl } from './text-utils.js';

const negative = new Map(); // key -> expireAt
const inFlight = new Map(); // key -> Promise

/** 歌手严格匹配：合辑里只要有库中歌手即可，但同名不同歌手一律拒绝 */
function artistMatch(source, library) {
  const lib = splitArtists(library);
  const src = splitArtists(source);
  if (!lib.length || !src.length) return false;
  const has = (a) => src.some((b) => b === a || b.includes(a) || a.includes(b));
  return lib.every(has) || has(lib[0]);
}

/** 现场/合集/对唱合辑不算正式专辑，避免「男女情歌对唱冠军全记录」顶替正式封面 */
const BAD_ALBUM = /精选|合集|大赏|盘点|对唱|冠军全记录|音乐风云榜|颁奖|演唱会|live|现场|跨年|KTV|伴奏|串烧/i;
function albumScore(album, song) {
  if (!album) return 1;
  if (BAD_ALBUM.test(album)) return 0;
  const a = cleanAlbum(album);
  const w = cleanAlbum(song?.album);
  return w && a === w ? 5 : 3;
}

function rememberAlbum(name, cover, artist, force = false) {
  if (!name || !cover) return;
  const all = store.getAlbums();
  const key = albumKey(name);
  const prev = all[key];
  if (prev?.cover) {
    // 旧数据可能把封面来源的歌手写进了艺术家字段；曲库里的歌手才是准的
    if (artist && prev.artist && !artist.includes(prev.artist)) {
      all[key] = { ...prev, artist, updatedAt: Date.now() };
      store.saveAlbums(all);
    }
    if (force) {
      all[key] = { ...all[key], cover, artist: artist || all[key].artist, updatedAt: Date.now() };
      store.saveAlbums(all);
    }
    return;
  }
  all[key] = {
    name, cover, artist: artist || prev?.artist || '',
    platform: 'wy', priority: COVER_PRIORITY.wy,
    hits: prev?.hits || 1, createdAt: prev?.createdAt || Date.now(),
    updatedAt: Date.now(), lastHitAt: Date.now(),
  };
  store.saveAlbums(all);
}

/** 网易数字 ID 直查：必须歌名、歌手、专辑类型都吻合 */
async function bySongId(song) {
  if (song.platform !== 'wy' || !/^\d+$/.test(String(song.songId || ''))) return null;
  const r = await NcmApi.song_detail({ ids: String(song.songId) });
  const s = r?.body?.songs?.[0];
  const cover = upgradeCoverUrl(s?.al?.picUrl);
  if (!cover || clean(s.name) !== clean(song.title)) return null;
  const remoteArtist = (s.ar || []).map((a) => a.name).join(' / ');
  if (!artistMatch(remoteArtist, song.artist)) return null;
  if (!albumScore(s.al?.name, song)) return null;
  return { cover, album: s.al?.name || '', artist: remoteArtist || song.artist };
}

/** 跨平台搜索：歌名 + 歌手严格命中，正式专辑优先于现场/合集 */
async function bySearch(song) {
  const keyword = `${song.title || ''} ${firstArtist(song.artist)}`.trim();
  const title = clean(song.title);
  if (!title) return null;
  const priority = { wy: 5, tx: 4, kw: 3, kg: 2, mg: 1 };
  const settled = await Promise.allSettled(
    ['wy', 'tx', 'kw', 'kg', 'mg'].map((p) => search(keyword, p, 10)),
  );
  const candidates = [];
  settled.forEach((r, i) => {
    if (r.status !== 'fulfilled') return;
    const platform = ['wy', 'tx', 'kw', 'kg', 'mg'][i];
    for (const s of r.value) {
      if (!s.cover || clean(s.title) !== title || !artistMatch(s.artist, song.artist)) continue;
      const score = albumScore(s.album, song) * 10 + (priority[platform] || 0);
      candidates.push({ cover: upgradeCoverUrl(s.cover), album: s.album || '', artist: s.artist, platform, score });
    }
  });
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0] || null;
}

/** 专辑搜索：同名专辑且歌手吻合，排除合辑/现场 */
async function byAlbum(song) {
  if (!song.album) return null;
  const artist = firstArtist(song.artist);
  const [withArtist, byName] = await Promise.allSettled([
    NcmApi.cloudsearch({ keywords: `${song.album} ${artist}`.trim(), type: 10, limit: 12, offset: 0 }),
    NcmApi.cloudsearch({ keywords: song.album, type: 10, limit: 20, offset: 0 }),
  ]);
  const albums = [
    ...(withArtist.status === 'fulfilled' ? (withArtist.value?.body?.result?.albums || []) : []),
    ...(byName.status === 'fulfilled' ? (byName.value?.body?.result?.albums || []) : []),
  ];
  const want = cleanAlbum(song.album);
  const matches = albums.filter((a) => cleanAlbum(a.name) === want
    && artistMatch(a.artist?.name || '', song.artist)
    && albumScore(a.name, song));
  if (!matches.length) return null;
  matches.sort((a, b) => albumScore(b.name, song) - albumScore(a.name, song) || (b.size || 0) - (a.size || 0));
  return {
    cover: upgradeCoverUrl(matches[0].picUrl || matches[0].blurPicUrl),
    album: matches[0].name || song.album,
    artist: matches[0].artist?.name || song.artist,
  };
}

/** 查一条曲目的封面，带并发去重与失败负缓存；force 用于一次性修复错误数据 */
export async function resolveSongCover(song, { force = false } = {}) {
  const key = song.key || `${song.platform}:${song.songId}`;
  const now = Date.now();
  if (!force && (negative.get(key) || 0) > now) return null;
  if (!force && inFlight.has(key)) return inFlight.get(key);

  const task = (async () => {
    for (const fn of [bySongId, bySearch, byAlbum]) {
      try {
        const hit = await fn(song);
        if (hit?.cover) return hit;
      } catch { /* 单个来源失败继续下一个 */ }
    }
    if (!force) negative.set(key, now + NEGATIVE_TTL);
    return null;
  })();
  if (force) return task;
  inFlight.set(key, task);
  task.finally(() => inFlight.delete(key));
  return task;
}

/** 写入封面并修正元数据；force 时允许覆盖已存在的错误封面 */
export function applyCover(song, hit, { force = false } = {}) {
  const cover = upgradeCoverUrl(hit?.cover);
  if (!cover) return false;
  // 低清封面允许被更清晰的严格匹配结果替换；好封面不会被普通补图覆盖
  const upgrade = isLowResCover(song.cover) && coverScore(cover) > coverScore(song.cover);
  if (song.cover && !force && !upgrade) return false;
  song.cover = cover;
  const currentBad = BAD_ALBUM.test(song.album || '') || !song.album;
  if (hit.album && (currentBad || force)) song.album = hit.album;
  rememberAlbum(hit.album, cover, song.artist, force);
  if (song.album && clean(song.album) !== clean(hit.album)) {
    rememberAlbum(song.album, cover, song.artist, force);
  }
  return true;
}

/**
 * 为曲库中没有封面的歌曲补齐封面。
 * @param {object} lib store.getLibrary() 的可变引用（会被原地更新）
 */
export async function backfillLibraryCovers(lib, { max = 12, timeoutMs = 7000 } = {}) {
  const targets = Object.values(lib)
    // 低清封面（酷我 120 图等）也纳入补齐，下次打开首页即可自动升级
    .filter((s) => !s.cover || isLowResCover(s.cover))
    .sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0))
    .slice(0, max);
  if (!targets.length) return { updated: 0, scanned: 0 };

  // 逐条结算：timeout 只是「不再等」，不是「丢弃」。
  // 旧实现用 Promise.race 拿 allSettled 的结果，超时后 results 为空 → updated=0 → 不落库，
  // 已经补上的封面只改了内存对象，下轮又得重新打外网。
  let updated = 0;
  const tasks = targets.map(async (song) => {
    try {
      const hit = await resolveSongCover(song, { force: isLowResCover(song.cover) });
      if (applyCover(song, hit)) updated++;
    } catch { /* 单条失败不影响其余 */ }
  });

  const all = Promise.allSettled(tasks);
  let timer;
  const timeout = new Promise((resolve) => { timer = setTimeout(resolve, timeoutMs); });
  try {
    await Promise.race([all, timeout]);
  } finally {
    clearTimeout(timer);
  }
  if (updated) store.saveLibrary(lib);
  // 超时后仍在跑的条目完成后再补存一次，避免它们改写的封面丢在内存里
  all.then(() => { if (updated) store.saveLibrary(lib); }).catch(() => {});
  return { updated, scanned: targets.length };
}

/** 一次性修复：忽略负缓存，重新严格匹配并覆盖指定曲目的封面 */
export async function repairCover(song) {
  const hit = await resolveSongCover(song, { force: true });
  if (!applyCover(song, hit, { force: true })) return null;
  return hit;
}
