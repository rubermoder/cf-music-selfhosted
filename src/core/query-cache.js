import { QUERY_CACHE_TTL_MS, QUERY_CACHE_MAX } from './cache-config.js';
/**
 * 查询级内存缓存（单一来源）
 *
 * 专辑搜索与歌单搜索原本各写一份 `Map + 10 分钟 TTL + 超过 200 条清空`，
 * 参数与失效策略完全一致，复制后容易一处改了另一处没改。
 * 这里只固化这套通用策略；平台请求、数据清洗仍由各搜索模块自己负责。
 */
export function createQueryCache({ ttlMs = QUERY_CACHE_TTL_MS, max = QUERY_CACHE_MAX } = {}) {
  const cache = new Map();
  return {
    /** 命中且未过期返回数据；未命中/过期返回 undefined（数据本身是对象，不存在歧义） */
    get(key) {
      const hit = cache.get(key);
      if (!hit || Date.now() - hit.at >= ttlMs) return undefined;
      return hit.data;
    },
    set(key, data) {
      if (cache.size > max) cache.clear();
      cache.set(key, { at: Date.now(), data });
      return data;
    },
  };
}
