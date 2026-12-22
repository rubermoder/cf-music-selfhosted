/**
 * 平台可用性 / 优先级层
 *
 * 背景：音源上报 supportedPlatforms 只代表"脚本声明支持"，不等于"当前能解析出播放链接"。
 * 用户诉求（2026-12-10）：平台可用性必须与「当前启用的音源」一一对应——
 *   - 只展示启用音源声明支持的平台（停用/删除音源后该平台从列表消失）
 *   - 每个平台标注由哪些音源提供，以及实测是否可解析
 *   - 搜歌/搜歌单/搜专辑统一用这一层排序，不可用平台排末尾
 *
 * 设计（零新增依赖，复用 SourceManager + store）：
 * 1. 静态偏好兜底顺序 PREFERENCE：wy/kg/kw 优先，tx 次之，mg/qs 垫底。
 * 2. 动态探测：用曲库里各平台的真实歌曲 ID 调 getMusicUrl，拿到链接 = 可用。
 *    测试 ID 从曲库动态取（不硬编码），结果内存缓存 30min，启动后异步预热。
 * 3. 激活平台集合来自 sourceManager.activePlatformMap()，任一音源变更后重探。
 */
import { PLATFORM_HEALTH_TTL_MS as HEALTH_TTL } from './cache-config.js';
import { store } from './store.js';

/** 静态偏好权重（越大越靠前）：用户实测 wy/kg/kw 好用优先；bili 内置适配器稳定可用 */
const PREFERENCE = { wy: 100, kg: 96, kw: 92, bili: 88, tx: 70, mg: 20, qs: 10 };
export const ALL_PLATFORMS = ['wy', 'kg', 'kw', 'bili', 'tx', 'mg', 'qs'];

let health = {};          // platform -> { available:boolean, at:number }
let warming = null;       // 预热去重 Promise
let smRef = null;         // 当前 SourceManager 引用，供 getHealth 标注音源
let activeInfo = null;    // platform -> { sources:string[] }，来自启用音源声明

/** 从曲库取该平台一条真实歌曲 ID 作探针（key 形如 wy:5257138） */
function probeId(platform) {
  const entries = Object.values(store.getLibrary());
  const hit = entries.find((s) => (s.platform || String(s.key || '').split(':')[0]) === platform && s.songId);
  return hit?.songId || null;
}

/** 动态探测单个平台：能解析出播放链接则可用 */
async function probe(sourceManager, platform) {
  // bili 是内置适配器（不依赖用户音源脚本），用一个公开 BV 探测解析链路
  if (platform === 'bili') {
    try {
      const { resolveBilibiliAudio } = await import('./bilibili.js');
      const r = await resolveBilibiliAudio('BV1GJ411x7h7');
      return Boolean(r?.url);
    } catch { return false; }
  }
  const id = probeId(platform);
  if (!id) {
    // 空曲库冷启动（如新部署）：曲库无探针 ID 不代表音源不可用。
    // 改用内置搜索做轻量 active probe——直接探测「该平台搜索能力」本身，
    // 遵循 active probe 原则（探服务而非探前置数据），避免新部署全红假阴性。
    // qs 无内置搜索器，回退静态偏好判定，避免误报。
    try {
      const { search, hasSearcher } = await import('./search.js');
      if (!hasSearcher(platform)) return (PREFERENCE[platform] || 0) >= 70;
      const results = await search('测试', platform, 1);
      return Array.isArray(results) && results.length > 0;
    } catch {
      return (PREFERENCE[platform] || 0) >= 70;
    }
  }
  try {
    const url = await sourceManager.getMusicUrl(platform, id, '128k');
    return Boolean(url);
  } catch {
    return false;
  }
}

/** 当前启用音源声明支持的平台信息（含 bili 内置适配器） */
function computeActiveInfo(sourceManager) {
  if (!sourceManager || typeof sourceManager.activePlatformMap !== 'function') return null;
  const map = sourceManager.activePlatformMap();
  const info = {};
  for (const [p, names] of map) info[p] = { sources: names };
  return info;
}

/** 激活平台列表：来自启用音源声明；SourceManager 不可用时回退全部（兼容早期调用） */
function activePlatforms() {
  if (!activeInfo) return ALL_PLATFORMS;
  return Object.keys(activeInfo).sort((a, b) => (PREFERENCE[b] || 0) - (PREFERENCE[a] || 0));
}

/** 启动后异步预热：只探测激活平台，结果缓存；重复调用复用同一 Promise */
export function warmUp(sourceManager) {
  if (warming) return warming;
  if (sourceManager) {
    smRef = sourceManager;
    activeInfo = computeActiveInfo(sourceManager);
  }
  warming = (async () => {
    const targets = activePlatforms();
    const tasks = await Promise.all(targets.map(async (p) => ({ p, ok: await probe(sourceManager, p) })));
    const now = Date.now();
    health = {};
    for (const { p, ok } of tasks) health[p] = { available: ok, at: now };
    console.log('[platform-health] 激活平台可用性:', targets.map((p) => `${p}=${health[p].available ? '可用' : '不可用'}`).join(' '));
  })().catch((e) => {
    console.warn('[platform-health] 探测失败，回退静态偏好:', e.message);
    warming = null;
  });
  return warming;
}

/** 是否可用：非激活平台恒不可用；缓存过期时按静态偏好兜底 */
export function isAvailable(platform) {
  if (activeInfo && !activeInfo[platform]) return false;
  const h = health[platform];
  if (h && Date.now() - h.at < HEALTH_TTL) return h.available;
  return (PREFERENCE[platform] || 0) >= 70;
}

/** 排序权重：激活且可用平台 +1000，再叠加静态偏好；不可用平台排末尾 */
export function rank(platform) {
  return (isAvailable(platform) ? 1000 : 0) + (PREFERENCE[platform] || 0);
}

/** 可用平台列表（按权重降序），供前端展示平台入口/下拉时优先排序 */
export function availablePlatforms() {
  return activePlatforms().filter(isAvailable).sort((a, b) => rank(b) - rank(a));
}

/**
 * 供管理端排障：只返回启用音源声明支持的平台，每个带来源音源与实测可用性。
 * 这样"平台可用性"与"当前激活音源"一一对应。
 */
export function getHealth() {
  const now = Date.now();
  const order = activePlatforms();
  const result = {};
  for (const p of order) {
    const h = health[p];
    result[p] = {
      available: h ? (now - h.at < HEALTH_TTL ? h.available : (PREFERENCE[p] || 0) >= 70) : (PREFERENCE[p] || 0) >= 70,
      probed: Boolean(h && now - h.at < HEALTH_TTL),
      sources: activeInfo?.[p]?.sources || (p === 'bili' ? ['内置适配器'] : []),
    };
  }
  return result;
}

/**
 * 管理端强制重新探测：刷新激活音源集合并清空缓存后立即重跑。
 * 音源增删/启停后调用，确保平台列表与音源状态同步。
 */
export function refresh(sourceManager) {
  if (sourceManager) {
    smRef = sourceManager;
    activeInfo = computeActiveInfo(sourceManager);
  }
  health = {};
  warming = null;
  return warmUp(sourceManager || smRef);
}
