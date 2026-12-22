/**
 * 在线发现：采集主流平台的推荐歌单 / 热榜 / 新歌速递，供首页「发现音乐」展示。
 *
 * 选型依据：
 * - 网易：项目已依赖 NeteaseCloudMusicApi@4.34.1，personalized/toplist/top_song/playlist_detail
 *   四个接口覆盖推荐歌单/热榜/新歌/歌单详情，零新增依赖。
 * - 酷狗/QQ/酷我：音源文件只上报 actions:["musicUrl"]（无榜单接口），GitHub 现成轮子
 *   （listen1-api 2019 停更、Meting 为 PHP、单平台 API 需引入多套）成本高且违背 NAS 轻量原则。
 *   项目已有 got，各平台公开榜单 JSON 接口可直接抓取；播放链路平台无关
 *   （getMusicUrl(platform, songId)），酷狗榜单曲目 hash 与搜索播放同格式可直接播，
 *   QQ 榜单曲目按「歌名+歌手」搜索补 mid 后可播，酷我曲目的数字 rid 与用户音源 kw 解析格式一致（实测已拿到直链）。
 *   全部沿用缓存 + 超时 + 断网降级。
 */
import { ONLINE_DISCOVER_TTL_MS as TTL } from './cache-config.js';
import got from 'got';
import NcmApi from 'NeteaseCloudMusicApi';
import { store } from './store.js';
import { toSong, markLocal } from './album-detail.js';
import { saveAlbumCovers } from './album-cover.js';
import { search } from './search.js';
import { upgradeCoverUrl, coverScore } from './cover-quality.js';
import { artistKey, findArtistAvatar } from './artist-avatar.js';
import { interleave } from './list-utils.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
// 统一转 https 并把 120/300 小图升级为同源高清图
const https = (url) => upgradeCoverUrl(String(url || '').replace('{size}', '300'));

const cache = new Map();
const TIMEOUT = 8000;
const inflight = new Map();

/** 超时降级：在线接口挂住时不能拖死首页（结束后清掉定时器，避免悬挂 timer 占住事件循环） */
function withTimeout(promise, ms = TIMEOUT) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('在线接口超时')), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** 通用缓存 + 并发去重 */
async function cached(key, loader) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.data;
  if (inflight.has(key)) return inflight.get(key);
  const task = loader()
    .then((data) => {
      // 失败结果（null/undefined）不缓存：一次偶发超时不应让歌单/首页 30 分钟内都不可用
      if (data == null) return null;
      if (cache.size > 100) cache.clear();
      cache.set(key, { at: Date.now(), data });
      return data;
    })
    .catch(() => cache.get(key)?.data || null)
    .finally(() => inflight.delete(key));
  inflight.set(key, task);
  return task;
}

/** got 统一请求（平台公开接口） */
async function fetchJson(url, headers = {}) {
  const r = await got(url, {
    headers: { 'User-Agent': UA, ...headers },
    timeout: { request: TIMEOUT },
    responseType: 'json',
    followRedirect: true,
    retry: { limit: 0 },
  });
  return r.body;
}

/** 官方榜单优先，其余按 toplist 返回顺序兜底（网易） */
const FEATURED_CHARTS = ['飙升榜', '新歌榜', '原创榜', '热歌榜', '古典榜', '电音榜'];

// ---------------------------------------------------------------------------
// 网易云：现有完整实现
// ---------------------------------------------------------------------------
async function wyHome() {
  const [playlists, charts, newSongs] = await Promise.all([wyPlaylists(), wyCharts(), wyNewSongs()]);
  return { playlists, charts, newSongs };
}

async function wyPlaylists() {
  try {
    const r = await withTimeout(NcmApi.personalized({ limit: 12 }));
    const list = r?.body?.result || [];
    return list.filter((p) => p?.id && p?.name).map((p) => ({
      id: String(p.id), platform: 'wy',
      name: String(p.name), cover: https(p.picUrl || ''),
      playCount: Number(p.playCount) || 0, trackCount: Number(p.trackCount) || 0,
    }));
  } catch { return []; }
}

async function wyCharts() {
  try {
    const r = await withTimeout(NcmApi.toplist());
    const list = r?.body?.list || [];
    const featured = FEATURED_CHARTS
      .map((name) => list.find((x) => String(x.name || '').includes(name)))
      .filter(Boolean);
    const picked = (featured.length ? featured : list).slice(0, 8);
    return picked.filter((x) => x?.id && x?.name).map((x) => ({
      id: String(x.id), platform: 'wy',
      name: String(x.name), cover: https(x.coverImgUrl || ''),
      description: String(x.description || x.updateFrequency || ''),
      updateFrequency: String(x.updateFrequency || ''),
    }));
  } catch { return []; }
}

async function wyNewSongs() {
  try {
    const r = await withTimeout(NcmApi.top_song({ limit: 10 }));
    const list = r?.body?.data || [];
    // top_song 忽略 limit 参数，始终返回 100 首，这里手动截断
    const songs = list.filter((s) => s?.id && s?.name).slice(0, 10).map((s) => toSong({
      id: s.id, title: s.name,
      artist: (s.artists || s.ar || []).map((a) => a.name).join(' / '),
      album: s.album?.name || s.al?.name || '',
      cover: s.album?.picUrl || s.al?.picUrl || '',
      duration: s.duration || s.dt || 0, platform: 'wy',
    }));
    markLocal(songs, Object.values(store.getLibrary()));
    return songs;
  } catch { return []; }
}

/** 网易歌单/榜单详情：playlist_detail → 曲目转 Song */
async function wyPlaylist(id) {
  const r = await withTimeout(NcmApi.playlist_detail({ id: Number(id), limit: 100 }));
  const pl = r?.body?.playlist;
  if (!pl) return null;
  const raw = pl.tracks || [];
  let songs = raw.filter((s) => s?.id && s?.name).map((s) => toSong({
    id: s.id, title: s.name,
    artist: (s.ar || s.artists || []).map((a) => a.name).join(' / '),
    album: s.al?.name || '', cover: s.al?.picUrl || '',
    duration: s.dt || s.duration || 0, platform: 'wy',
  }));
  // playlist_detail 未登录时 tracks 可能不完整，trackIds 齐全时用 song_detail 补齐
  if (songs.length < 20 && Array.isArray(pl.trackIds) && pl.trackIds.length > songs.length) {
    try {
      const ids = pl.trackIds.slice(songs.length, songs.length + 60).map((x) => x.id).join(',');
      const d = await withTimeout(NcmApi.song_detail({ ids }));
      for (const s of d?.body?.songs || []) {
        songs.push(toSong({
          id: s.id, title: s.name,
          artist: (s.ar || s.artists || []).map((a) => a.name).join(' / '),
          album: s.al?.name || '', cover: s.al?.picUrl || '', duration: s.dt || 0, platform: 'wy',
        }));
      }
    } catch { /* 明细失败就用已有 tracks */ }
  }
  return {
    id, name: String(pl.name || '歌单'), cover: https(pl.coverImgUrl || ''),
    description: String(pl.description || ''), playCount: Number(pl.playCount) || 0,
    songCount: Number(pl.trackCount) || songs.length, songs, source: 'wy',
  };
}

// ---------------------------------------------------------------------------
// 酷狗：m.kugou.com 公开榜单 JSON，曲目 hash 与搜索播放同格式（可直接播）
// ---------------------------------------------------------------------------
// 热榜=权威/主流榜；推荐歌单=风格/场景榜（两组不重叠，避免两个模块显示相同内容）
const KG_CHART_NAMES = ['TOP500', '飙升榜', '新歌榜', '内地榜', '热歌榜', '短视频', '网络热歌', '会员热歌'];
const KG_PLAYLIST_NAMES = ['电音榜', '摇滚榜', '国乐榜', '粤语金曲', '欧美榜', '说唱先锋', '影视金曲', 'ACG新歌', '爵士榜', '古典榜', '民谣榜', '纯音乐榜'];

async function kgHome() {
  const [all, newSongs] = await Promise.all([kgRankList(), kgNewSongs()]);
  const toCard = (x) => ({
    id: String(x.rankid), platform: 'kg', name: String(x.rankname || '榜单'),
    cover: https(x.album_img_9 || x.img_9 || x.base_img || ''),
    description: String(x.info || x.new_cycle || ''),
    updateFrequency: x.update_frequency_type === 1 ? '每天更新' : '每周更新',
    playCount: Number(x.play_times) || 0,
  });
  const pick = (names) => names.map((n) => all.find((x) => String(x.rankname || '').includes(n))).filter(Boolean).map(toCard);
  const charts = pick(KG_CHART_NAMES).slice(0, 8);
  let playlists = pick(KG_PLAYLIST_NAMES).slice(0, 12);
  if (!playlists.length) playlists = all.filter((x) => !charts.some((c) => c.id === String(x.rankid))).slice(0, 12).map(toCard);
  return { playlists, charts: charts.length ? charts : all.slice(0, 8).map(toCard), newSongs };
}

async function kgRankList() {
  try {
    const b = await withTimeout(fetchJson('https://m.kugou.com/rank/list?json=true'));
    return b?.rank?.list || [];
  } catch { return []; }
}

async function kgNewSongs() {
  // 新歌榜 rankid=74534
  return kgChartSongs('74534', 10);
}

/**
 * 酷狗榜单曲目 → Song。
 * 榜单接口字段与搜索不同：歌手在 authors[].author_name（非 author/singername）、
 * 专辑名根本不返回（只有 album_id），故歌手就地解析、专辑按歌名+歌手搜索严格校验补全。
 */
async function kgListToSongs(list, limit = 60) {
  const rows = (list || []).filter((s) => s?.hash && (s.songname || s.name)).slice(0, limit);
  const songs = rows.map((s) => {
    const title = s.songname || s.name || '';
    const artist = (s.authors || []).map((a) => a.author_name).filter(Boolean).join(' / ')
      || s.h5_author_name || s.author_name || s.singername || s.author || '';
    return toSong({
      id: s.hash, title, artist,
      album: '', // 榜单接口无专辑名，下面并发补全
      cover: (s.album_sizable_cover || s.albumpic_short || s.album_img || '').replace('{size}', '300'),
      duration: Number(s.duration || 0) * 1000, platform: 'kg',
    });
  });
  // 专辑名补全：按歌名+歌手搜酷狗，严格校验歌名后取 album；并发限时，失败留空不影响播放
  await Promise.all(songs.map(async (song, i) => {
    const row = rows[i];
    // 从 filename「歌手 - 歌名」也能兜底解析歌手（ scholarly 老数据）
    if (!song.artist && row?.filename) {
      const parts = String(row.filename).split(/\s+-\s+/);
      if (parts.length >= 2) song.artist = parts[0].trim();
    }
    if (!song.artist || !song.title) return;
    try {
      const hits = await withTimeout(search(`${song.title} ${song.artist}`, 'kg', 5), 6000);
      const hit = hits.find((h) => normalize(h.title) === normalize(song.title))
        || hits.find((h) => normalize(h.title).includes(normalize(song.title)));
      if (hit?.album) song.album = hit.album;
    } catch { /* 单曲补专辑失败不影响该曲播放 */ }
  }));
  markLocal(songs, Object.values(store.getLibrary()));
  return songs;
}

async function kgChartSongs(rankid, limit = 60) {
  try {
    const b = await withTimeout(fetchJson(`https://m.kugou.com/rank/info/?rankid=${rankid}&page=1&json=true`));
    return await kgListToSongs(b?.songs?.list || [], limit);
  } catch { return []; }
}

async function kgPlaylist(id) {
  try {
    // 详情接口不返回榜单封面，需从榜单列表按 rankid 补齐（与首页卡片同源，避免详情空白）
    const [b, ranks] = await Promise.all([
      withTimeout(fetchJson(`https://m.kugou.com/rank/info/?rankid=${id}&page=1&json=true`)),
      kgRankList(),
    ]);
    const rank = ranks.find((x) => String(x?.rankid) === String(id)) || {};
    const songs = await kgListToSongs(b?.songs?.list || [], 60);
    return {
      id,
      name: String(b?.info?.rankname || rank.rankname || '酷狗榜单'),
      cover: https(rank.album_img_9 || rank.img_9 || rank.base_img || ''),
      description: String(b?.info?.info || rank.info || ''),
      playCount: Number(b?.info?.play_times || rank.play_times) || 0,
      songCount: Number(b?.songs?.total) || songs.length, songs, source: 'kg',
    };
  } catch { return null; }
}

// ---------------------------------------------------------------------------
// QQ 音乐：c.y.qq.com 巅峰榜 JSON；曲目按「歌名+歌手」搜索补 mid 后可播
// ---------------------------------------------------------------------------
const QQ_HEADERS = { Referer: 'https://y.qq.com/' };
// 热榜=巅峰榜权威榜；推荐歌单=风格/场景榜（两组不重叠）
const QQ_CHART_NAMES = ['巅峰榜·流行指数', '巅峰榜·热歌', '巅峰榜·新歌', '飙升榜', '巅峰榜·内地', '巅峰榜·网络歌曲'];
const QQ_PLAYLIST_NAMES = ['电音榜', '说唱榜', '抖音热歌', '国风热歌', '动漫音乐', '游戏音乐', '巅峰榜·欧美', '巅峰榜·韩国', '巅峰榜·影视金曲', '综艺新歌', 'DJ舞曲', '国乐榜'];

async function qqRankList() {
  try {
    const b = await withTimeout(fetchJson('https://c.y.qq.com/v8/fcg-bin/fcg_myqq_toplist.fcg?format=json', QQ_HEADERS));
    return b?.data?.topList || [];
  } catch { return []; }
}

async function qqHome() {
  const [all, preview] = await Promise.all([qqRankList(), qqTopPreview()]);
  const toCard = (x) => ({
    id: String(x.id), platform: 'tx', name: String(x.topTitle || '榜单'),
    cover: https(x.picUrl || ''), description: '', updateFrequency: '每日更新',
    playCount: Number(x.listenCount) || 0,
  });
  const pick = (names) => names.map((n) => all.find((x) => String(x.topTitle || '').includes(n))).filter(Boolean).map(toCard);
  const charts = pick(QQ_CHART_NAMES).slice(0, 8);
  let playlists = pick(QQ_PLAYLIST_NAMES).slice(0, 12);
  if (!playlists.length) playlists = all.filter((x) => !charts.some((c) => c.id === String(x.id))).slice(0, 12).map(toCard);
  return { playlists, charts: charts.length ? charts : all.slice(0, 8).map(toCard), newSongs: preview };
}

/** QQ 榜单预览曲目（topList[].songList 仅歌名+歌手）→ 搜索补 mid 转可播 Song */
async function qqPreviewToSongs(previews, limit = 10) {
  const out = [];
  for (const p of previews.slice(0, limit)) {
    const title = String(p.songname || '').trim();
    const artist = String(p.singername || '').trim();
    if (!title) continue;
    try {
      const results = await withTimeout(search(`${title} ${artist}`.trim(), 'tx', 5));
      const hit = results.find((s) => normalize(s.title) === normalize(title))
        || results.find((s) => normalize(s.title).includes(normalize(title)))
        || results[0];
      if (hit) out.push(hit);
    } catch { /* 单曲失败不影响整批 */ }
  }
  markLocal(out, Object.values(store.getLibrary()));
  return out;
}

/** 宽松归一化：去空白与括号内容后小写，用于榜单曲目与搜索结果的歌名比对 */
function normalize(s) {
  return String(s || '').replace(/\s|[（(].*?[)）]/g, '').toLowerCase();
}

async function qqTopPreview() {
  try {
    const b = await withTimeout(fetchJson('https://c.y.qq.com/v8/fcg-bin/fcg_myqq_toplist.fcg?format=json', QQ_HEADERS));
    const list = b?.data?.topList || [];
    const hot = list.find((x) => String(x.topTitle || '').includes('热歌')) || list[0];
    return qqPreviewToSongs(hot?.songList || [], 10);
  } catch { return []; }
}

/** QQ 官方榜单完整曲目：fcg_v8_toplist_cp.fcg 的 songlist[].data 自带 songmid，可直接播放 */
async function qqChartSongs(id, limit = 100) {
  try {
    const b = await withTimeout(fetchJson(
      `https://c.y.qq.com/v8/fcg-bin/fcg_v8_toplist_cp.fcg?topid=${encodeURIComponent(String(id))}&format=json`, QQ_HEADERS,
    ));
    const rows = b?.songlist || [];
    if (!rows.length) return [];
    const songs = [];
    for (const row of rows.slice(0, limit)) {
      const s = row?.data || {};
      const songmid = String(s.songmid || '').trim();
      const title = String(s.songname || '').trim();
      if (!songmid || !title) continue;
      const albummid = String(s.albummid || '');
      songs.push(toSong({
        id: songmid, title,
        artist: (s.singer || []).map((x) => x.name).join(' / '),
        album: String(s.albumname || ''),
        duration: (Number(s.interval) || 0) * 1000,
        cover: albummid ? `https://y.qq.com/music/photo_new/T002R300x300M000${albummid}.jpg` : '',
        platform: 'tx',
      }));
    }
    markLocal(songs, Object.values(store.getLibrary()));
    return songs;
  } catch { return []; }
}

async function qqPlaylist(id) {
  try {
    // 1) 先按官方榜单 ID 匹配
    const b = await withTimeout(fetchJson('https://c.y.qq.com/v8/fcg-bin/fcg_myqq_toplist.fcg?format=json', QQ_HEADERS));
    const list = b?.data?.topList || [];
    const target = list.find((x) => String(x.id) === String(id));
    if (target) {
      // toplist.fcg 的 songList 只有 3 首预览（仅歌名+歌手），必须走完整榜单接口
      // fcg_v8_toplist_cp.fcg 取全量曲目（自带 songmid），再 toSong 生成带 sources 的标准结构
      let songs = await qqChartSongs(id);
      if (!songs.length) songs = await qqPreviewToSongs(target.songList || [], 60); // 兜底：预览搜索补 mid
      return {
        id, name: String(target.topTitle || 'QQ音乐榜单'), cover: https(target.picUrl || ''),
        description: '', playCount: Number(target.listenCount) || 0,
        songCount: songs.length, songs, source: 'tx',
      };
    }
    // 2) 搜索页点进来的普通歌单：dissid → fcg_v8_playlist_cp 取曲目（带 songmid，可直接播）
    const detail = await withTimeout(fetchJson(
      `https://c.y.qq.com/v8/fcg-bin/fcg_v8_playlist_cp.fcg?id=${encodeURIComponent(String(id))}&format=json`, QQ_HEADERS,
    ));
    const cd = detail?.data?.cdlist?.[0];
    if (!cd) return null;
    const songs = [];
    for (const s of (cd.songlist || []).slice(0, 100)) {
      const songmid = String(s.songmid || '');
      const title = String(s.songname || '').trim();
      if (!songmid || !title) continue;
      const albummid = String(s.albummid || '');
      const album = String(s.albumname || '');
      songs.push(toSong({
        id: songmid, title,
        artist: (s.singer || []).map((x) => x.name).join(' / '),
        album, duration: (Number(s.interval) || 0) * 1000,
        // 与 qqChartSongs 一致：歌单接口同样返回 albummid，用它拼专辑图。
        // 之前写死 '' 导致在线试听与收藏后的曲目都掉进无封面占位（仙剑歌单即此因）。
        cover: albummid ? `https://y.qq.com/music/photo_new/T002R300x300M000${albummid}.jpg` : '',
        platform: 'tx',
      }));
    }
    // 把带封面的专辑落进元数据，供收藏后/搜索按专辑名兜底复用
    try { saveAlbumCovers(songs); } catch { /* 元数据落库失败不影响详情展示 */ }
    markLocal(songs, Object.values(store.getLibrary()));
    return {
      id, name: String(cd.dissname || 'QQ音乐歌单'), cover: https(cd.logo || ''),
      description: String(cd.desc || ''), playCount: Number(cd.visitnum) || 0,
      songCount: songs.length, songs, source: 'tx',
    };
  } catch { return null; }
}

// ---------------------------------------------------------------------------
// 酷我：wapi.kuwo.cn 公开榜单索引 / 榜单曲目 / 推荐歌单
// 注意：www.kuwo.cn/api/* 恒返回「The request is illegal!」，必须用 wapi 主机；
// 榜单页上的 id（489927 之类）不是 bangId，曲目接口要 sourceid（16/93/17...）。
// ---------------------------------------------------------------------------
const KW_HEADERS = { Referer: 'https://www.kuwo.cn/' };
// 热榜取官方/权威榜；推荐歌单走 rcm/index/playlist 真歌单，两组不重叠
const KW_CHART_IDS = ['16', '93', '17', '158', '26', '284', '329', '64'];

async function kwRankMenu() {
  try {
    const b = await withTimeout(fetchJson(
      'https://wapi.kuwo.cn/api/www/bang/bang/bangMenu?httpsStatus=1&plat=web_www&from=', KW_HEADERS,
    ));
    return (b?.data || []).flatMap((g) => g?.list || []);
  } catch { return []; }
}

function kwToSong(s) {
  return toSong({
    id: String(s.rid), title: String(s.name || ''),
    artist: String(s.artist || ''), album: String(s.album || ''),
    cover: https(s.pic || s.albumpic || ''),
    duration: Number(s.duration || 0) * 1000, platform: 'kw',
  });
}

async function kwRecommendedPlaylists() {
  try {
    const b = await withTimeout(fetchJson(
      'https://wapi.kuwo.cn/api/www/rcm/index/playlist?httpsStatus=1&plat=web_www&from=', KW_HEADERS,
    ));
    return (b?.data?.list || []).filter((x) => x?.id && x?.name).map((x) => ({
      id: String(x.id), platform: 'kw', name: String(x.name),
      cover: https(x.img500 || x.img || x.img300 || ''),
      playCount: Number(x.listencnt) || 0, trackCount: Number(x.total) || 0,
    })).slice(0, 12);
  } catch { return []; }
}

async function kwHome() {
  const [menu, playlists, newSongs] = await Promise.all([kwRankMenu(), kwRecommendedPlaylists(), kwNewSongs()]);
  const toChart = (x) => ({
    // 榜单 ID 加前缀，与真歌单的数字 pid 区分，详情走各自的接口
    id: `bang:${x.sourceid}`, platform: 'kw', name: String(x.name || '酷我榜单'),
    cover: https(x.pic || ''), description: String(x.intro || ''),
    updateFrequency: String(x.pub || '每日更新'),
  });
  const byId = new Map(menu.map((x) => [String(x.sourceid), x]));
  const picked = KW_CHART_IDS.map((id) => byId.get(id)).filter(Boolean).slice(0, 8);
  return {
    playlists,
    charts: (picked.length ? picked : menu.slice(0, 8)).map(toChart),
    newSongs,
  };
}

async function kwNewSongs() {
  // 新歌榜 bangId=17，每页最多 30 条
  return kwChartSongs('17', 12);
}

async function kwChartSongs(bangId, limit = 30) {
  try {
    const b = await withTimeout(fetchJson(
      `https://wapi.kuwo.cn/api/www/bang/bang/musicList?bangId=${encodeURIComponent(bangId)}&pn=1&rn=${Math.min(30, limit)}&httpsStatus=1&plat=web_www&from=`,
      KW_HEADERS,
    ));
    const songs = (b?.data?.musicList || []).filter((s) => s?.rid && s?.name).slice(0, limit).map(kwToSong);
    markLocal(songs, Object.values(store.getLibrary()));
    return songs;
  } catch { return []; }
}

async function kwPlaylist(id) {
  const pid = String(id || '');
  if (pid.startsWith('bang:')) {
    const bangId = pid.slice(5);
    const [songs, menu] = await Promise.all([kwChartSongs(bangId, 30), kwRankMenu()]);
    const meta = menu.find((x) => String(x.sourceid) === bangId);
    return {
      id: pid, name: String(meta?.name || '酷我榜单'), cover: https(meta?.pic || ''),
      description: String(meta?.intro || ''), playCount: 0,
      songCount: songs.length, songs, source: 'kw',
    };
  }
  try {
    const b = await withTimeout(fetchJson(
      `https://wapi.kuwo.cn/api/www/playlist/playListInfo?pid=${encodeURIComponent(pid)}&pn=1&rn=100&httpsStatus=1&plat=web_www&from=`,
      KW_HEADERS,
    ));
    const pl = b?.data;
    if (!pl) return null;
    const songs = (pl.musicList || []).filter((s) => s?.rid && s?.name).map(kwToSong);
    markLocal(songs, Object.values(store.getLibrary()));
    return {
      id: pid, name: String(pl.name || '酷我歌单'), cover: https(pl.img500 || pl.img || ''),
      description: String(pl.info || ''), playCount: Number(pl.listencnt) || 0,
      songCount: Number(pl.total) || songs.length, songs, source: 'kw',
    };
  } catch (e) {
    console.error('[kwPlaylist] 详情加载失败:', pid, e?.message || e);
    return null;
  }
}

// ---------------------------------------------------------------------------
// 歌手发现：各平台热门歌手 + 编辑精选经典组
// 网易/QQ 用官方热门歌手榜；酷狗/酷我无公开歌手榜，从其真实热歌榜曲目反推，
// 不编造补齐；头像优先用榜单返回图，其次本地已缓存头像。
// ---------------------------------------------------------------------------
const localArtistAvatar = (name) => store.getArtists()[artistKey(name)]?.avatar || '';

/** 榜单曲目反推歌手：limit 控制返回歌手数，扫描行数随 limit 放大（每行可能多个歌手） */
function rankArtistsFromNames(rows, platform, source, limit = 8) {
  const scanned = rows.slice(0, Math.max(40, limit * 4));
  const scored = new Map();
  scanned.forEach((raw, i) => {
    const names = String(raw || '').split(/[、,，/&｜|]/)
      .map((x) => x.trim()).filter((x) => x && x.length <= 20 && !/群星|various artists/i.test(x));
    names.forEach((name, j) => {
      const cur = scored.get(name) || { name, best: 999, weight: 0 };
      cur.best = Math.min(cur.best, i + j * 0.3);
      cur.weight += Math.max(1, scanned.length - i) * (j === 0 ? 1 : 0.7);
      scored.set(name, cur);
    });
  });
  return [...scored.values()]
    .sort((a, b) => a.best - b.best || b.weight - a.weight)
    .slice(0, limit)
    .map((x, i) => ({
      name: x.name, id: '', cover: localArtistAvatar(x.name),
      platform, source, rank: i + 1,
    }));
}

/** 热门歌手抓取量：每平台取回条数（合并去重后仍会更多，供首屏限量 + 倍量展开） */
const ARTIST_FETCH = 24;

async function wyArtists(limit = ARTIST_FETCH) {
  try {
    const r = await withTimeout(NcmApi.artist_list({ type: -1, area: -1, initial: -1, offset: 0, limit: Math.min(100, limit * 2) }));
    const list = r?.body?.artists || [];
    return list.filter((a) => a?.name).slice(0, limit).map((a, i) => ({
      name: String(a.name), id: String(a.id || ''), cover: https(a.picUrl || ''),
      platform: 'wy', source: '网易云热门歌手榜', rank: i + 1,
    }));
  } catch { return []; }
}

async function txArtists(limit = ARTIST_FETCH) {
  try {
    const data = {
      comm: { ct: 24, cv: 0 },
      singerList: {
        module: 'Music.SingerListServer', method: 'get_singer_list',
        param: { area: -100, sex: -100, genre: -100, index: -100, sin: 0, cur_page: 1 },
      },
    };
    const b = await withTimeout(fetchJson(
      'https://u.y.qq.com/cgi-bin/musicu.fcg?data=' + encodeURIComponent(JSON.stringify(data)), QQ_HEADERS,
    ));
    const list = b?.singerList?.data?.singerlist || [];
    return list.filter((a) => a?.singer_name).slice(0, limit).map((a, i) => ({
      name: String(a.singer_name), id: String(a.singer_id || a.singer_mid || ''),
      cover: https(a.singer_pic || ''), platform: 'tx', source: 'QQ音乐热门歌手榜', rank: i + 1,
    }));
  } catch { return []; }
}

async function kgArtists(limit = ARTIST_FETCH) {
  try {
    const all = await kgRankList();
    const rank = all.find((x) => String(x.rankname || '').includes('TOP500'))
      || all.find((x) => String(x.rankname || '').includes('热歌')) || all[0];
    if (!rank?.rankid) return [];
    const b = await withTimeout(fetchJson(`https://m.kugou.com/rank/info/?rankid=${rank.rankid}&page=1&json=true`));
    const rows = (b?.songs?.list || []).map((s) => (s.authors || []).map((a) => a.author_name).join(' / ')
      || s.author_name || s.singername || s.author || '');
    return rankArtistsFromNames(rows, 'kg', `酷狗${String(rank.rankname || '热歌榜')}`, limit);
  } catch { return []; }
}

async function kwArtists(limit = ARTIST_FETCH) {
  try {
    const menu = await kwRankMenu();
    const rank = menu.find((x) => String(x.name || '').includes('热歌'))
      || menu.find((x) => String(x.name || '').includes('飙升')) || menu[0];
    if (!rank?.sourceid) return [];
    const rn = Math.min(100, limit * 3);
    const b = await withTimeout(fetchJson(
      `https://wapi.kuwo.cn/api/www/bang/bang/musicList?bangId=${rank.sourceid}&pn=1&rn=${rn}&httpsStatus=1&plat=web_www&from=`,
      KW_HEADERS,
    ));
    return rankArtistsFromNames((b?.data?.musicList || []).map((s) => s.artist || ''), 'kw', `酷我${String(rank.name || '热歌榜')}`, limit);
  } catch { return []; }
}

// 编辑精选：策划性分组，明确标注非平台算法排名；头像只用榜单/本地真实图片，取不到走占位
const CLASSIC_GROUPS = [
  { id: 'mandarin', title: '华语经典', subtitle: '传唱不衰的名字', names: ['周杰伦', '林俊杰', '陈奕迅', '张学友', '刘德华', '王力宏', '张信哲', '任贤齐', '李宗盛', '罗大佑', '齐秦', '张宇'] },
  { id: 'bands', title: '乐团传奇', subtitle: '一起听过的青春', names: ['五月天', 'Beyond', '苏打绿', '信乐团', '小虎队', '草蜢', '动力火车', '羽泉', '水木年华', '老狼', '零点乐队', '黑豹乐队'] },
  { id: 'divas', title: '殿堂女声', subtitle: '开口就是时代记忆', names: ['王菲', '孙燕姿', '蔡依林', '张惠妹', '林忆莲', '邓紫棋', '那英', '莫文蔚', '梁静茹', '李玟', '容祖儿', '杨钰莹'] },
];

/**
 * 四平台热门歌手合并 + 经典歌手组（30 分钟缓存，单平台失败只缺该平台数据）。
 * 合并策略（调研依据见 docs/设计调研-歌手tab多平台热门与经典组.md，参照 MusicRank / Crown Country）：
 *   1) 用 artistKey 归一化去重（大小写/空格/间隔号/括号统一），同一歌手只保留一条；
 *   2) 计分用 100/√名次 跨平台累加——跨平台都上榜的歌手分更高（共识热度），只在单一平台出现的按覆盖折损；
 *   3) 封面优先保留真实远程图（网易/QQ picUrl），本地占位次之；
 *   4) 取前 8，不再区分平台。数据来源写入 source，缺口如实标注、不编造补齐。
 */
function mergeHotArtists(results, limit = 32) {
  const byKey = new Map();
  for (const g of results) {
    for (const it of g.items) {
      const key = artistKey(it.name);
      if (!key) continue;
      const score = 100 / Math.sqrt(Math.max(1, it.rank || 1));
      const cur = byKey.get(key) || { name: it.name, cover: '', score: 0, platforms: [], sources: [], bestRank: 999 };
      cur.score += score;
      cur.bestRank = Math.min(cur.bestRank, it.rank || 999);
      if (!cur.platforms.includes(it.platform)) cur.platforms.push(it.platform);
      if (it.source && !cur.sources.includes(it.source)) cur.sources.push(it.source);
      // 远程图优先于本地占位；同为远程图时取分辨率更高的（避免 150px 覆盖 500px）
      if (it.cover && (!cur.cover || coverScore(it.cover) > coverScore(cur.cover))) cur.cover = it.cover;
      byKey.set(key, cur);
    }
  }
  return [...byKey.values()]
    .sort((a, b) => b.score - a.score || a.bestRank - b.bestRank)
    .slice(0, limit)
    .map((x, i) => ({
      name: x.name,
      id: '',
      cover: x.cover || localArtistAvatar(x.name),
      platform: x.platforms[0] || '',
      platforms: x.platforms,
      source: x.sources.join(' · '),
      rank: i + 1,
    }));
}

/** 四平台热门歌手（合并去重取回更大的池，前端首屏限量 + 倍量展开）+ 经典歌手组（30 分钟缓存，单平台失败只缺该平台数据） */
export async function getOnlineArtists() {
  return cached('artists:all', async () => {
    const loaders = [
      { key: 'wy', name: '网易云', load: wyArtists },
      { key: 'tx', name: 'QQ音乐', load: txArtists },
      { key: 'kg', name: '酷狗', load: kgArtists },
      { key: 'kw', name: '酷我', load: kwArtists },
    ];
    const results = await Promise.all(loaders.map(async ({ key, name, load }) => ({
      key, name, items: await load(),
    })));
    const hot = mergeHotArtists(results);
    const coverByName = new Map();
    for (const g of results) for (const it of g.items) if (it.cover && /^https?:/.test(it.cover)) coverByName.set(artistKey(it.name), it.cover);
    const classics = CLASSIC_GROUPS.map((g) => ({
      ...g,
      items: g.names.map((name) => ({
        name, id: '', cover: coverByName.get(artistKey(name)) || localArtistAvatar(name),
        platform: 'editorial', source: '编辑精选',
      })),
    }));
    // 热门区 / 经典组缺头像时用项目既有歌手头像链路补齐真实图片；分批并发 + 超时，失败保留占位。
    // 数量扩大后提高并发到 10、单项超时降到 5s，控制首屏补齐耗时；命中本地库/缓存者直出不产生远程请求。
    // 补齐结果统一走 https() 高清化，避免拿到 150px 小图；合并两段处理避免重复请求同一歌手。
    const missing = [...hot, ...classics.flatMap((g) => g.items)].filter((it) => !it.cover);
    for (let i = 0; i < missing.length; i += 10) {
      await Promise.all(missing.slice(i, i + 10).map(async (it) => {
        try {
          const found = await withTimeout(findArtistAvatar(it.name), 5000);
          if (found?.url) it.cover = https(found.url);
        } catch { /* 单个失败保留占位 */ }
      }));
    }
    return { hot, classics, platform: 'all', available: hot.length > 0 };
  }) || { hot: [], classics: [], platform: 'all', available: false };
}

// ---------------------------------------------------------------------------
// 平台分发
// ---------------------------------------------------------------------------
/** 复合首页：把网易/酷狗/QQ/酷我四家数据聚合为一份，无需用户切换 */
async function allHome() {
  // 并行拉四家后 round-robin 交错：各家在推荐歌单/热榜/新歌里各占约 6-10 条
  const results = await Promise.all([wyHome(), kgHome(), qqHome(), kwHome()]);
  return {
    playlists: interleave(...results.map((r) => r.playlists || [])).slice(0, 40),
    charts: interleave(...results.map((r) => r.charts || [])).slice(0, 24),
    newSongs: interleave(...results.map((r) => r.newSongs || [])).slice(0, 24),
  };
}

const HOME_LOADERS = { all: allHome, wy: wyHome, kg: kgHome, tx: qqHome, kw: kwHome };
const PLAYLIST_LOADERS = { wy: wyPlaylist, kg: kgPlaylist, tx: qqPlaylist, kw: kwPlaylist };

/**
 * 首页在线模块：推荐歌单 + 热榜 + 新歌速递。
 * 默认 all = 四家平台交错复合为一份（用户无需切换）；也保留 wy/tx/kg/kw 单平台供按需调用。
 * 汽水音乐歌单大多无法播放，已按用户要求从在线发现中移除（音源层的 qs 支持不受影响）。
 * @param {string} platform all|wy|tx|kg|kw；不支持的平台返回 available:false 的降级结构
 * @returns {Promise<{playlists:Array, charts:Array, newSongs:Array, platform:string, available:boolean}>}
 */
export async function getOnlineHome(platform = 'all') {
  const key = HOME_LOADERS[platform] ? platform : 'all';
  const result = await cached(`home:${key}`, async () => {
    const data = await HOME_LOADERS[key]();
    return { ...data, platform: key, available: true };
  }) || { playlists: [], charts: [], newSongs: [], platform: key, available: false };
  return result;
}

/**
 * 歌单 / 榜单详情：曲目转成现有 Song 结构，可直接播放。
 * @param {string|number} id 歌单/榜单 ID
 * @param {string} platform wy|tx|kg|kw
 */
export async function getOnlinePlaylist(id, platform = 'wy') {
  const pid = String(id || '').trim();
  if (!pid) return null;
  const loader = PLAYLIST_LOADERS[platform] || PLAYLIST_LOADERS.wy;
  const detailTimeout = TIMEOUT + 4000;
  return cached(`playlist:${platform}:${pid}`, async () => {
    try {
      const detail = await withTimeout(loader(pid), detailTimeout);
      return detail ? { ...detail, source: platform } : null;
    } catch { return null; }
  });
}
