/**
 * 专辑封面元数据：搜索时按平台权重选图并落库，本地永久缓存。
 * 与歌手头像共用「权重链 + 本地元数据 + Subsonic getCoverArt 映射」逻辑。
 */
import { store } from './store.js';
import { upgradeCoverUrl } from './cover-quality.js';

/** 与歌手头像一致的用户指定权重（咪咕无稳定封面，排末尾） */
export const COVER_PRIORITY = { wy: 5, qs: 4, tx: 3, kw: 2, kg: 1, mg: 0 };

/** 规范化专辑名：大小写/空白/常见分隔符归一，保留括号内容（不同括号可能是不同专辑） */
export const albumKey = (s) => String(s || '').toLowerCase().replace(/[\s·•\-_]/g, '').trim();

/**
 * 从搜索结果批量落库。同一专辑只保留权重更高的封面，避免低质量图覆盖。
 * 返回是否发生写入。
 */
export function saveAlbumCovers(results) {
  const all = store.getAlbums();
  const now = Date.now();
  let changed = false;
  for (const s of results || []) {
    const name = s.album;
    const cover = upgradeCoverUrl(s.cover);
    if (!name || !cover) continue;
    const key = albumKey(name);
    if (!key) continue;
    const priority = COVER_PRIORITY[s.platform] || 0;
    const prev = all[key];
    if (prev && prev.cover && (prev.priority || 0) >= priority) continue;
    all[key] = {
      name,
      cover,
      artist: s.artist || '',
      platform: s.platform || '',
      priority,
      hits: prev?.hits || 1,
      createdAt: prev?.createdAt || now,
      updatedAt: now,
      lastHitAt: now,
    };
    changed = true;
  }
  if (changed) store.saveAlbums(all);
  return changed;
}

/** 本地读取专辑封面；命中更新 hits（统计失败不影响取图） */
export function getAlbumCover(name) {
  const key = albumKey(name);
  if (!key) return '';
  const rec = store.getAlbums()[key];
  if (!rec?.cover) return '';
  try {
    const all = store.getAlbums();
    all[key].hits = (rec.hits || 0) + 1;
    all[key].lastHitAt = Date.now();
    store.saveAlbums(all);
  } catch { /* 统计失败不影响取图 */ }
  return upgradeCoverUrl(rec.cover);
}
