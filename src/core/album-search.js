/**
 * 专辑搜索：调用网易 cloudsearch(type=10) 获取真正的专辑列表。
 *
 * 背景：旧版「专辑」Tab 只是从歌曲搜索结果里聚合专辑，既受歌曲条数限制，
 * 又会把「最美和声」等合辑混进来，导致「范玮琪」只显示 6 张（实际 65 张）。
 * 标准做法（NeteaseCloudMusicApi cloudsearch type=10）支持 offset 分页，
 * 直接返回专辑名/歌手/曲目数/封面，本项目继续复用已有依赖，零新增依赖。
 */
import NcmApi from 'NeteaseCloudMusicApi';
import { store } from './store.js';
import { albumKey, COVER_PRIORITY } from './album-cover.js';
import { httpsUrl } from './text-utils.js';
import { createQueryCache } from './query-cache.js';

const cache = createQueryCache();

/**
 * @param {{q: string, page?: number, limit?: number}} query
 * @returns {Promise<{total:number, page:number, albums:Array<{name, artist, cover, size, id, key, platform}>}>}
 */
export async function searchAlbums({ q, page = 1, limit = 30 } = {}) {
  const keyword = String(q || '').trim();
  if (!keyword) return { total: 0, page, albums: [] };
  const p = Math.max(1, Number(page) || 1);
  const size = Math.min(60, Math.max(1, Number(limit) || 30));
  const cacheKey = `${keyword}|${p}|${size}`;
  const cached = cache.get(cacheKey);
  if (cached !== undefined) return cached;

  const offset = (p - 1) * size;
  const r = await NcmApi.cloudsearch({ keywords: keyword, type: 10, limit: size, offset });
  const result = r?.body?.result || {};
  const list = result.albums || [];
  const total = result.albumCount || list.length;

  // 去重（同名同歌手）并把封面按权重落到 albums.json，供首页/Subsonic 复用
  const seen = new Set();
  const all = store.getAlbums();
  let changed = false;
  const albums = [];
  for (const a of list) {
    if (!a?.id || !a.name) continue;
    const name = String(a.name).trim();
    const artist = String(a?.artist?.name || a?.artists?.[0]?.name || '').trim();
    const key = albumKey(name);
    const dedup = `${key}|${artist}`;
    if (!key || seen.has(dedup)) continue;
    seen.add(dedup);
    const cover = httpsUrl(a.picUrl || a.cover || '');

    albums.push({
      id: String(a.id),
      key: `wy:${a.id}`,
      name,
      artist,
      cover,
      size: Number(a.size) || 0,
      platform: 'wy',
    });

    const prev = all[key];
    if (cover && (!prev?.cover || (prev.priority || 0) < COVER_PRIORITY.wy)) {
      all[key] = {
        name,
        cover,
        artist: artist || prev?.artist || '',
        platform: 'wy',
        priority: COVER_PRIORITY.wy,
        hits: prev?.hits || 1,
        createdAt: prev?.createdAt || Date.now(),
        updatedAt: Date.now(),
        lastHitAt: Date.now(),
      };
      changed = true;
    }
  }
  if (changed) store.saveAlbums(all);

  const data = { total, page: p, albums };
  return cache.set(cacheKey, data);
}
