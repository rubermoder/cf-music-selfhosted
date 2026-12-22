/**
 * 歌手头像解析：本地艺术家数据库优先，未命中再按平台权重远程查找并落库。
 *
 * 借鉴 LXServer v2.2.0（github.com/west-shih/lxserver-mobile）的成熟策略：
 * - 歌手搜索结果直接带 picUrl（wy/extendSearch.js:handleSingerResult）
 * - 详情头像字段优先级 data.user.avatarUrl > artist.avatar > artist.cover > artist.picUrl
 * - 会话内串行去重、最多缓存 100 项、失败保留原图（本项目回退为首字母占位）
 *
 * 平台权重（用户指定）：网易云 > 汽水 > QQ > 酷我 > 酷狗。
 * 当前音源只做播放链接解析，汽水/酷狗暂无可靠头像通道，按权重自动降级。
 *
 * 持久化：data/artists.json（按规范化歌手名分组），命中即本地直出，不再请求远程。
 */
import { ARTIST_AVATAR_TTL_MS as CACHE_TTL } from './cache-config.js';
import got from 'got';
import NcmApi from 'NeteaseCloudMusicApi';
import { store } from './store.js';
import { coverAllowed, fetchCover, mediaCacheKey, readDiskImage } from './cover-proxy.js';
import { zzcSign, randomSearchId } from './qq-sign.js';
import { httpsUrl } from './text-utils.js';
import { isWarmed, markWarmed } from './warm-index.js';

export const AVATAR_ORDER = ['wy', 'qs', 'tx', 'kw', 'kg'];

const UA = 'Mozilla/5.0 (Windows NT 10.0; WOW64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/69.0.3497.100 Safari/537.36';
const MAX_CACHE = 100;
/** 单平台头像查询超时：远端接口抖动时不要拖住浏览器连接（原来 8s，5 个平台最坏 40s） */
const PROVIDER_TIMEOUT = 2500;
/** 单次头像解析的总预算：超时直接返回空，前端回退封面/首字母 */
const RESOLVE_BUDGET = 4000;

/** 给任意 Promise 加超时（避免 Provider 内部没有超时或超时过长） */
function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('avatar timeout')), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** name -> { value, at }，进程内一级缓存 */
const cache = new Map();
/** name -> Promise，串行去重：同一时刻并发请求只发一次 */
const inflight = new Map();

/** 艺术家归一化键：本地库与 Subsonic getCoverArt 共用，保证两边查同一个 key */
export const artistKey = (s) => String(s || '').toLowerCase().replace(/[\s·•\-_（）()]/g, '').trim();
const norm = artistKey;

/**
 * 歌手名匹配：精确相等，或「双方都 ≥3 字且长度接近」的包含关系。
 * 宽松的 includes 会让乱码词命中单字歌手，导致张冠李戴。
 */
export function artistNamesMatch(a, b) {
  const x = norm(a);
  const y = norm(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const short = Math.min(x.length, y.length);
  const long = Math.max(x.length, y.length);
  return short >= 3 && long <= short * 1.6 && (x.includes(y) || y.includes(x));
}

function trimCache() {
  while (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value);
}

/** 更新本地元数据：命中数 + 最后命中时间（写盘由 store 原子写保证） */
function touch(key, stored) {
  const all = store.getArtists();
  const rec = all[key];
  if (!rec) return;
  rec.hits = (rec.hits || 0) + 1;
  rec.lastHitAt = Date.now();
  store.saveArtists(all);
}

/** 远程查到的头像写入本地艺术家数据库 */
function saveFound(name, key, url, platform, artistId) {
  const now = Date.now();
  const all = store.getArtists();
  all[key] = {
    name,
    avatar: url,
    platform,
    artistId: artistId || '',
    hits: 1,
    createdAt: all[key]?.createdAt || now,
    updatedAt: now,
    lastHitAt: now,
  };
  store.saveArtists(all);
}

/** 网易云：cloudsearch type=100 直接返回歌手头像 picUrl（实测可用） */
async function fromNetease(name) {
  const r = await NcmApi.cloudsearch({ keywords: name, limit: 10, type: 100, offset: 0 });
  const list = r?.body?.result?.artists || [];
  if (!list.length) return null;
  // 必须名字对得上才用，避免搜不到时张冠李戴（借鉴 LXServer「失败保留原图」）
  const hit = list.find((a) => artistNamesMatch(a.name, name));
  if (!hit) return null;
  const raw = hit.picUrl || hit.img1v1Url || '';
  if (!raw) return null;
  return { url: httpsUrl(raw), artistId: String(hit.id || '') };
}

/** 汽水：当前音源仅提供播放链接解析，无歌手头像通道 → 降级 */
async function fromQishui() {
  return null;
}

/** QQ：歌曲搜索结果里的 singer.mid 可拼歌手头像（best-effort，接口偶发返回空） */
async function fromTencent(name) {
  const data = {
    comm: {
      _channelid: '0', _os_version: '6.2.9200-2', ct: '19', cv: '2151',
      guid: '1F70E520B2EAA7D25E11760783C53CA9', patch: '118', psrf_access_token_expiresAt: 0,
      psrf_qqaccess_token: '', psrf_qqopenid: '', psrf_qqunionid: '', tmeAppID: 'qqmusic',
      tmeLoginType: 0, uin: '0', wid: '7223299733393904640',
    },
    'music.search.SearchCgiService': {
      module: 'music.search.SearchCgiService', method: 'DoSearchForQQMusicDesktop',
      param: { grp: 1, num_per_page: 5, page_num: 1, query: name, remoteplace: 'txt.newclient.top', search_type: 0, searchid: randomSearchId() },
    },
  };
  const json = JSON.stringify(data);
  const { body } = await got(`https://u.y.qq.com/cgi-bin/musics.fcg?sign=${zzcSign(json)}`, {
    method: 'POST', headers: { 'User-Agent': 'QQMusic 14090508(android 12)', 'Content-Type': 'application/json' },
    body: json, responseType: 'json', timeout: { request: 8000 },
  });
  const list = body?.['music.search.SearchCgiService']?.data?.body?.song?.list || [];
  for (const song of list) {
    for (const s of song.singer || []) {
      if (!s.mid || !artistNamesMatch(s.name, name)) continue;
      return {
        url: `https://y.qq.com/music/photo_new/T001R300x300M000${s.mid}.jpg`,
        artistId: String(s.mid),
      };
    }
  }
  return null;
}

/** 酷我：ft=artist 搜索返回 PICPATH + BASEPICPATH，可拼头像（实测可用） */
async function fromKuwo(name) {
  const url = 'http://search.kuwo.cn/r.s?client=kt'
    + `&all=${encodeURIComponent(name)}&pn=0&rn=8&ft=artist`
    + '&encoding=utf8&rformat=json';
  const { body } = await got(url, { headers: { 'User-Agent': UA }, responseType: 'text', timeout: { request: 8000 } });
  // 酷我返回的是单引号包裹的伪 JSON，用正则按出现顺序配对 ARTIST / PICPATH / ARTISTID
  const artists = [...body.matchAll(/'ARTIST':'([^']*)'/g)].map((m) => m[1]);
  const pics = [...body.matchAll(/'PICPATH':'([^']*)'/g)].map((m) => m[1]);
  const ids = [...body.matchAll(/'ARTISTID':'([^']*)'/g)].map((m) => m[1]);
  if (!pics.length) return null;
  const idx = artists.findIndex((a) => artistNamesMatch(a, name));
  if (idx < 0 || !pics[idx]) return null; // 搜不到就降级，不用第一个歌手的头像冒充
  const base = (body.match(/'BASEPICPATH':'([^']*)'/) || [])[1] || 'http://img1.kuwo.cn/star/starheads/';
  return {
    url: httpsUrl(base + pics[idx]),
    artistId: ids[idx] || '',
  };
}

/** 酷狗：歌曲搜索只给 SingerId，未找到可靠的头像 URL 规律 → 降级 */
async function fromKugou() {
  return null;
}

const PROVIDERS = {
  wy: fromNetease,
  qs: fromQishui,
  tx: fromTencent,
  kw: fromKuwo,
  kg: fromKugou,
};

/**
 * 查找歌手头像。返回 { url, platform, artistId, from }。
 * 查找顺序：进程内缓存(24h) → 本地艺术家数据库(永久) → 远程权重链(成功后落库)。
 * refresh=true 跳过前两级，强制远程刷新并覆盖本地记录。
 * 全部失败时 url 为空（不落库，下次启动仍会重试），前端回退首字母。
 */
export async function findArtistAvatar(name, { refresh = false } = {}) {
  const key = norm(name);
  if (!key) return { url: '', platform: '', artistId: '', from: 'none' };

  const hit = cache.get(key);
  if (!refresh && hit && Date.now() - hit.at < CACHE_TTL) return hit.value;

  // 本地艺术家数据库：命中即直出，不再请求远程
  if (!refresh) {
    const stored = store.getArtists()[key];
    if (stored?.avatar) {
      const value = {
        url: stored.avatar, platform: stored.platform || '',
        artistId: stored.artistId || '', from: 'local',
      };
      cache.set(key, { value, at: Date.now() });
      try { touch(key, stored); } catch { /* 统计失败不影响取图 */ }
      return value;
    }
  }

  if (inflight.has(key)) return inflight.get(key);

  const task = (async () => {
    const deadline = Date.now() + RESOLVE_BUDGET;
    for (const platform of AVATAR_ORDER) {
      if (Date.now() >= deadline) break;
      try {
        const budget = Math.min(PROVIDER_TIMEOUT, Math.max(0, deadline - Date.now()));
        const found = await withTimeout(PROVIDERS[platform](name), budget);
        if (found?.url) {
          const value = { url: found.url, platform, artistId: found.artistId || '', from: 'remote' };
          cache.set(key, { value, at: Date.now() });
          trimCache();
          try { saveFound(name, key, found.url, platform, found.artistId); } catch { /* 落库失败不影响本次返回 */ }
          return value;
        }
      } catch {
        // 该平台不可用/超时 → 静默降级到下一平台
      }
    }
    const value = { url: '', platform: '', artistId: '', from: 'none' };
    cache.set(key, { value, at: Date.now() });
    trimCache();
    return value;
  })();

  inflight.set(key, task);
  try { return await task; } finally { inflight.delete(key); }
}

// ---------------- 歌手头像预热（管理员手动触发；把曲库里每位歌手的头像落盘到 NAS 本地） ----------------
// 一个歌手无论多少歌只有一个头像：解析一次 URL 落 artists.json，再把图片字节写到
// music/avatars/<sha1(url)>.<ext>（与 Web /api/cover?kind=avatar 共用缓存键），之后 Web / Subsonic
// 取头像全部命中本地磁盘，不再走外网。可反复执行，已缓存的直接 skipped。
const avatarWarmState = {
  running: false, total: 0, done: 0, ok: 0, skipped: 0, failed: 0,
  startedAt: 0, finishedAt: 0, error: '', failedSamples: [],
};

/** 预热进度（拷贝，避免调用方改到内部状态） */
export function getAvatarWarmState() {
  return { ...avatarWarmState, failedSamples: [...(avatarWarmState.failedSamples || [])] };
}

function avatarUrlAllowed(raw) {
  try {
    const u = new URL(raw);
    return (u.protocol === 'http:' || u.protocol === 'https:') && coverAllowed(u.hostname);
  } catch { return false; }
}

/** 从当前合并曲库收集去重歌手名（默认只取本地曲库；没有本地条目时退回全部） */
export function collectArtistNames({ localOnly = true } = {}) {
  const lib = store.getLibrary();
  const list = Array.isArray(lib) ? lib : Object.values(lib || {});
  const names = new Set();
  for (const e of list) {
    if (!e?.artist) continue;
    if (localOnly && !(e.platform === 'local' || e.local || e.readonly)) continue;
    names.add(String(e.artist).trim());
  }
  return [...names].filter(Boolean);
}

/**
 * 批量预热歌手头像：解析（本地库优先，未命中走远程权重链并落库）→ 下载图片写磁盘缓存。
 * 默认 6 路并发：远程查询受平台限流，过高只会互相拖慢；已有缓存/本地库的歌手很快跳过。
 */
export async function warmArtistAvatars({ concurrency = 6, limit = 0, names = null } = {}) {
  if (avatarWarmState.running) return getAvatarWarmState();
  let allNames = Array.isArray(names) && names.length ? names.filter(Boolean) : collectArtistNames();
  if (!allNames.length) allNames = collectArtistNames({ localOnly: false });
  const selected = limit > 0 ? allNames.slice(0, limit) : allNames;
  Object.assign(avatarWarmState, {
    running: true, total: selected.length, done: 0, ok: 0, skipped: 0, failed: 0,
    startedAt: Date.now(), finishedAt: 0, error: '', failedSamples: [],
  });
  let next = 0;
  const worker = async () => {
    while (next < selected.length) {
      const name = selected[next++];
      const identity = norm(name);
      // 永久索引命中（稳定身份=歌手名，且磁盘文件在）→ 直接跳过，不再解析 URL / 请求远程
      if (identity && isWarmed('avatars', identity)) {
        avatarWarmState.skipped++; avatarWarmState.done++; continue;
      }
      let done = false;
      for (let attempt = 0; attempt < 2 && !done; attempt++) {
        try {
          // 本地库已有头像 → 直接用（不再请求远程）；否则走远程权重链。
          // 注意：不能用 refresh=true —— 它会绕过本地库强制重查，远程每次可能返回不同 URL，
          // 导致 sha1(url) 磁盘 key 漂移、重复下载（实测 976/1373 被重复缓存）。
          // 已缓存的靠上面的永久索引跳过；未缓存的走 findArtistAvatar 正常路径（会落 artists.json）。
          const stored = store.getArtists()[identity]?.avatar || '';
          const av = stored ? { url: stored } : await findArtistAvatar(name);
          if (!av?.url) break; // 权重链全部未命中，重试也是同样结果
          if (!avatarUrlAllowed(av.url)) break;
          const diskKey = mediaCacheKey(av.url);
          if (readDiskImage('avatars', diskKey)) {
            // 磁盘已有但索引缺失（旧版本预热过）→ 回填索引，下次直接命中
            if (identity) markWarmed('avatars', identity, diskKey);
            avatarWarmState.skipped++; done = true; break;
          }
          const img = await fetchCover(av.url, { ns: 'avatars' });
          if (img?.body?.length) {
            if (identity) markWarmed('avatars', identity, diskKey);
            avatarWarmState.ok++; done = true; break;
          }
        } catch { /* 走重试 */ }
        if (!done && attempt < 1) await new Promise((r) => setTimeout(r, 800));
      }
      if (!done) {
        avatarWarmState.failed++;
        if ((avatarWarmState.failedSamples || []).length < 15) avatarWarmState.failedSamples.push(name);
      }
      avatarWarmState.done++;
    }
  };
  try {
    const n = Math.max(1, Math.min(Number(concurrency) || 6, 12));
    await Promise.all(Array.from({ length: n }, worker));
  } catch (err) {
    avatarWarmState.error = err?.message || '头像预热失败';
  } finally {
    avatarWarmState.running = false;
    avatarWarmState.finishedAt = Date.now();
  }
  return getAvatarWarmState();
}
