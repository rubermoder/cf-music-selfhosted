/**
 * 歌单搜索：多平台聚合（网易 cloudsearch(type=1000) + QQ 音乐 DoSearchForQQMusicDesktop）。
 *
 * 选型依据：用户反馈"搜歌单全是网易不对，要多平台一起显示"。先查现成轮子：
 * listen1-api（2019 停更、webpack4）、Meting（PHP）引入成本高且违背 NAS 轻量原则。
 * 项目已有 NeteaseCloudMusicApi + got：网易走 cloudsearch(type=1000)，QQ 走 u.y.qq.com
 * musicu.fcg（search_type=3，实测可用，返回 dissid/歌单名/封面/创建者/歌曲数），零新增依赖。
 * 酷狗/酷我歌单搜索接口不稳定（实测 404/Access Deny），暂不接入，避免空结果。
 * 各平台结果交错合并并按平台可用性排序（platform-health），前端显示平台角标。
 *
 * 注意：网易 type=2 是错误猜值（返回空），正确值为 1000（见 node_modules/NeteaseCloudMusicApi/module/cloudsearch.js）。
 */
import NcmApi from 'NeteaseCloudMusicApi';
import got from 'got';
import { isAvailable } from './platform-health.js';
import { httpsUrl } from './text-utils.js';
import { interleave } from './list-utils.js';
import { createQueryCache } from './query-cache.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; WOW64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/69.0.3497.100 Safari/537.36';

const cache = createQueryCache();

/** 网易云歌单搜索 */
async function searchNeteasePlaylists(keyword, size, offset) {
  const r = await NcmApi.cloudsearch({ keywords: keyword, type: 1000, limit: size, offset });
  const result = r?.body?.result || {};
  const list = result.playlists || [];
  const items = list.filter((pl) => pl?.id && pl?.name).map((pl) => ({
    id: String(pl.id),
    name: String(pl.name).trim(),
    cover: httpsUrl(pl.coverImgUrl || ''),
    creator: String(pl.creator?.nickname || '网易云用户'),
    trackCount: Number(pl.trackCount) || 0,
    playCount: Number(pl.playCount) || 0,
    bookCount: Number(pl.bookCount) || 0,
    platform: 'wy',
    platformName: '网易云',
  }));
  return { items, total: Number(result.playlistCount) || items.length };
}

/** QQ 音乐歌单搜索（musicu.fcg DoSearchForQQMusicDesktop, search_type=3） */
async function searchQQPlaylists(keyword, size, page) {
  const body = {
    comm: { ct: '19', cv: '1859', uin: '0' },
    req: {
      method: 'DoSearchForQQMusicDesktop',
      module: 'music.search.SearchCgiService',
      param: { grp: 1, num_per_page: size, page_num: page, query: keyword, search_type: 3 },
    },
  };
  const r = await got.post('https://u.y.qq.com/cgi-bin/musicu.fcg', {
    headers: { 'User-Agent': UA, 'Referer': 'https://y.qq.com/', 'Content-Type': 'application/json' },
    json: body,
    timeout: { request: 8000 },
    retry: { limit: 0 },
    responseType: 'json',
  });
  const data = r.body?.req?.data || {};
  const list = data.body?.songlist?.list || [];
  const decode = (s) => String(s || '').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
  const items = list.filter((x) => x?.dissid && x?.dissname).map((x) => ({
    id: String(x.dissid),
    name: decode(x.dissname).trim(),
    cover: httpsUrl(x.imgurl || ''),
    creator: decode(x.creator?.name) || 'QQ音乐用户',
    trackCount: Number(x.song_count) || Number(x.songnum) || 0,
    playCount: Number(x.play_count) || Number(x.listennum) || 0,
    bookCount: Number(x.collect_count) || 0,
    platform: 'tx',
    platformName: 'QQ音乐',
  }));
  return { items, total: Number(data.meta?.sum) || items.length };
}

/**
 * @param {{q: string, page?: number, limit?: number}} query
 * @returns {Promise<{total:number, page:number, playlists:Array}>}
 */
export async function searchPlaylists({ q, page = 1, limit = 30 } = {}) {
  const keyword = String(q || '').trim();
  if (!keyword) return { total: 0, page, playlists: [] };
  const p = Math.max(1, Number(page) || 1);
  const size = Math.min(60, Math.max(1, Number(limit) || 30));
  const cacheKey = `${keyword}|${p}|${size}`;
  const cached = cache.get(cacheKey);
  if (cached !== undefined) return cached;

  const offset = (p - 1) * size;
  const perPlatform = Math.ceil(size / 2);
  // 只请求当前可用的平台（动态探测），断网/平台失效降级为空
  const tasks = [];
  tasks.push(searchNeteasePlaylists(keyword, perPlatform, offset).catch(() => ({ items: [], total: 0 })));
  if (isAvailable('tx')) tasks.push(searchQQPlaylists(keyword, perPlatform, p).catch(() => ({ items: [], total: 0 })));
  const results = await Promise.all(tasks);

  // 交错合并（多平台穿插展示）+ 去重（平台+ID）。可用性体现在"只请求可用平台"，
  // 组内不再按 rank 重排，否则同一平台会扎堆（可用性排序用于平台入口/下拉与单平台结果）
  const seen = new Set();
  const playlists = interleave(...results.map((r) => r.items)).filter((pl) => {
    const k = `${pl.platform}:${pl.id}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  }).slice(0, size);
  const total = results.reduce((s, r) => s + (r.total || 0), 0);

  const data = { total, page: p, playlists };
  return cache.set(cacheKey, data);
}
