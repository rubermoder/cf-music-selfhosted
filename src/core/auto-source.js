/**
 * 跨平台自动补源
 *
 * 背景：歌单/榜单/歌手页的歌曲常只带单一来源（如网易云某首歌的 ID）。
 * 当该平台无版权（getMusicUrl 解析失败）时，原有"自动换源"只在同一首歌自带的
 * sources 列表里轮询——列表里没有别的平台 ID，于是直接 502，用户点了没反应。
 *
 * 本模块补上缺失的一环：用「歌名 + 歌手」跨平台搜索，挑出真正同一首歌
 * （归一化歌名 + 主歌手严格相等，排除翻唱/伴奏/Remix 等版本），生成新的候选来源，
 * 交给调用方逐个解析。只在已知来源全部失败后才触发，命中后写回曲库 sources，
 * 下次播放直接命中，不再重复搜索。
 *
 * 设计约束：
 * - 零新增依赖，复用 search.js 的 search/detectVersion 与 text-utils 的归一化
 * - 搜索失败/超时一律降级为空数组，绝不影响主链路
 * - 结果带 TTL 缓存（同一首歌短期不重复跨平台搜索）
 * - 严格匹配，宁可返回空也不把歌换成别人的翻唱（错误换源比不换源更糟）
 */
import { AUTO_SOURCE_TTL_MS as CACHE_TTL } from './cache-config.js';
import { search, detectVersion, PLATFORM_NAMES } from './search.js';
import { clean, firstArtist } from './text-utils.js';
import { rank } from './platform-health.js';

const cache = new Map();

/** 归一化主歌手：取第一个歌手名再走 clean，兼容「周杰伦 / 费玉清」这类合唱 */
const normArtist = (s) => clean(firstArtist(s));

/**
 * 归一化歌名：clean 内部已剥离版本后缀（Live/Remix/降调版…），与 normArtist 同一套规则。
 */
const normTitle = (s) => clean(s);

/**
 * 判断搜索结果是否与原曲同一首：歌名与主歌手都严格相等，且必须是原版/录音室版本。
 * 排除翻唱、伴奏、Remix、Live、变调、恶搞——这类版本即使歌名歌手一致也不是用户要的歌。
 */
export function isSameSong(result, wantTitle, wantArtist) {
  const vt = detectVersion(result);
  if (vt !== 'original' && vt !== 'compilation') return false;
  if (normTitle(result.title) !== wantTitle) return false;
  if (normArtist(result.artist) !== wantArtist) return false;
  return true;
}

/** 归一化入口（供测试与复用） */
export const normalizeQuery = (title, artist) => ({ title: normTitle(title), artist: normArtist(artist) });

/**
 * 按「歌名 + 歌手」跨平台搜索同一首歌的其它来源。
 * @param {{title:string, artist:string, exclude?:Array<{platform:string,songId:string}>}} query
 * @returns {Promise<Array<{platform:string,songId:string,platformName:string,qualities:string[]}>>}
 */
export async function findCrossPlatformSources({ title, artist, exclude = [] } = {}) {
  const t = normTitle(title);
  const a = normArtist(artist);
  if (!t || !a) return [];

  const cacheKey = `${t}|${a}`;
  const cached = cache.get(cacheKey);
  if (cached && Date.now() - cached.at < CACHE_TTL) {
    return filterExcluded(cached.items, exclude);
  }

  let items = [];
  try {
    // all = 并发搜所有内置搜索器（wy/kw/kg/tx/mg），不依赖用户音源脚本的搜索能力
    const results = await search(`${title} ${artist}`, 'all', 20);
    const matched = (Array.isArray(results) ? results : []).filter((r) => isSameSong(r, t, a));

    // 每个平台保留一条：优先音质档位多的；按可用性 + 静态偏好排序（可用平台在前）
    const byPlatform = new Map();
    for (const r of matched) {
      const p = r.platform;
      if (!p || p === 'bili') continue; // bili 是视频源，歌单换源不取
      const prev = byPlatform.get(p);
      if (!prev || (r.qualities?.length || 0) > (prev.qualities?.length || 0)) {
        byPlatform.set(p, {
          platform: p,
          songId: String(r.songId),
          platformName: r.platformName || PLATFORM_NAMES[p] || p,
          qualities: r.qualities || [],
        });
      }
    }
    items = [...byPlatform.values()].sort((x, y) => rank(y.platform) - rank(x.platform));
  } catch (err) {
    console.warn(`[auto-source] 跨平台搜索失败(${cacheKey}): ${err.message}`);
    items = [];
  }

  if (cache.size > 300) cache.clear();
  cache.set(cacheKey, { at: Date.now(), items });
  return filterExcluded(items, exclude);
}

function filterExcluded(items, exclude) {
  const dead = new Set((exclude || []).map((s) => `${s.platform}:${s.songId}`));
  return items.filter((s) => !dead.has(`${s.platform}:${s.songId}`));
}

/** 仅供测试：清空补源缓存 */
export function clearCache() { cache.clear(); }
