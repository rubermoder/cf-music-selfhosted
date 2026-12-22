/**
 * 播放源解析策略（单一来源）
 *
 * `/api/url`（在线试听地址）与 `/api/library/add`（试听/下载入库）过去各写了一套
 * 「去重 → 歌手预指令重排 → 提前跨平台补源 → 候选×音质逐个解析」链路。
 * 两处规则一旦漂移，就会出现「试听能播但下载失败」这类难排查问题。
 *
 * 本模块只负责**候选准备与解析顺序**，不处理 HTTP 响应、落盘、缓存：
 * - prepareSources()：去重 + 预指令重排 + 提前补源
 * - tryResolveSources()：按候选×音质顺序调用注入的 resolveOne，首个成功即返回
 *
 * B站适配器、sourceManager 等场景差异由调用方通过 resolveOne 注入，策略本身零平台耦合。
 */
import { hintFor, reorderCandidates, shouldEarlyExpand } from './artist-source-hints.js';
import { findCrossPlatformSources } from './auto-source.js';

/** 候选去重：保留首次出现顺序与原始字段（qualities 等），键为 platform + songId */
export function uniqueSources(list = []) {
  const out = [];
  const seen = new Set();
  for (const s of list || []) {
    if (!s?.platform || !s?.songId) continue;
    const key = `${s.platform}\u0000${s.songId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ...s });
  }
  return out;
}

/**
 * 候选准备：先去重，再按歌手预指令把已知无版权平台后置；
 * 若候选全落在降权平台，立即跨平台补源，避免干等超时。
 * 与原两处实现一致：这是加速提示，不删除任何候选。
 */
export async function prepareSources({ candidates = [], title = '', artist = '', scope = 'source' } = {}) {
  const unique = uniqueSources(candidates);
  const hint = artist ? hintFor(artist) : null;
  if (!hint) return unique;
  const ordered = reorderCandidates(unique, hint);
  if (!title || !shouldEarlyExpand(ordered, hint)) return ordered;
  try {
    const extra = await findCrossPlatformSources({ title, artist, exclude: ordered });
    if (!extra?.length) return ordered;
    console.log(`[${scope}] ${artist}: 预指令命中(${hint.note})，提前补源 ${extra.map((s) => s.platform).join('/')}`);
    return uniqueSources([...extra, ...ordered]);
  } catch (err) {
    console.warn(`[${scope}] 提前补源异常(${artist}): ${err.message}`);
    return ordered;
  }
}

/**
 * 按「候选 × 音质」顺序解析，首个成功即返回 `{...候选, quality, ...resolveOne结果}`。
 * 异常统一收集到 errors，供接口回 502 时给出可读原因；命中不抛错。
 * @param {Array} candidates 已按策略排序的候选
 * @param {string[]} qualities 音质顺序（接口负责去重）
 * @param {(candidate, quality) => Promise<object|null>} resolveOne 平台差异注入点
 * @param {{limit?: number, errors?: string[]}} options
 */
export async function tryResolveSources(candidates, qualities, resolveOne, { limit = 6, errors = [] } = {}) {
  const qs = [...new Set(qualities || [])];
  for (const c of (candidates || []).slice(0, limit)) {
    for (const q of qs) {
      try {
        const r = await resolveOne(c, q);
        if (r) return { ...c, quality: q, ...r };
      } catch (err) {
        errors.push(`${c.platform}/${q}: ${err.message}`);
      }
    }
  }
  return null;
}
