/**
 * 本地专辑封面「按需在线补图」：共享曲库里很多专辑目录没有 cover.jpg，
 * 前台页面检测到缺封面时调用这里，按「专辑名 + 歌手」严格匹配在线封面，
 * 图片字节落到 NAS（music/covers/<sha1(url)>.<ext>），之后同一专辑永远本地直出。
 *
 * 设计要点（避免把「自动」做成「乱配」）：
 * - 严格匹配：专辑名归一化后必须相等（忽略大小写/空白/分隔符/数字写法差异），
 *   且歌手必须对得上；候选歌手为空一律拒绝（网易搜索里大量用户上传同名单曲）。
 * - 不串台：候选若是「精选/合集/现场/演唱会」而本地专辑名不是这类，一律不采信。
 * - 不打爆外网：全局 4 路并发、in-flight 去重、单源超时 + 总预算；
 *   失败写负缓存（内存 30 分钟 / 落盘 24 小时），同一专辑不会每次打开页面都重查。
 * - 结果持久化到 data/local-album-covers.json，容器重启后仍命中，不再请求外网。
 *
 * 与 cover-backfill.js 的区别：那是给「已下载入库的在线歌曲」补封面并写回 library.json；
 * 这里是给「只读挂载曲库」的专辑补图，不改曲库索引，只维护自己的映射。
 */
import { LOCAL_ALBUM_COVER_TTL_MS as MEM_TTL, LOCAL_ALBUM_COVER_NEG_MEM_TTL_MS as NEGATIVE_MEM_TTL, LOCAL_ALBUM_COVER_NEG_DISK_TTL_MS as NEGATIVE_DISK_TTL } from './cache-config.js';
import fs from 'node:fs';
import path from 'node:path';
import NcmApi from 'NeteaseCloudMusicApi';
import { config } from '../../config.js';
import { albumKey } from './album-cover.js';
import { artistKey } from './artist-avatar.js';
import { coverAllowed, fetchCover } from './cover-proxy.js';
import { upgradeCoverUrl } from './cover-quality.js';
import { loadIndex, getLocalIndexVersion } from './local-library.js';
import { search } from './search.js';
import { cleanAlbum, firstArtist, splitArtists } from './text-utils.js';

/** 进程内结果缓存（命中/未命中都缓存，避免同一页面反复查） */
const MAX_MEM = 500;
/** 内存负缓存：远端抖动时不必每次都重查 */
/** 落盘负缓存：确认查不到的专辑 24 小时内不再请求外网 */
/** 单个来源超时 / 整次解析总预算：远端抖动时不要拖住浏览器连接（网易接口偶尔 3~10s） */
const PROVIDER_TIMEOUT = 8000;
const RESOLVE_BUDGET = 14000;
/** 全局并发：一次打开页面可能同时缺几十张封面；每张会打 2 次网易 + 5 个平台，并发太高会被限流 */
const CONCURRENCY = 3;

const cache = new Map(); // key -> { value, at }
const inflight = new Map(); // key -> Promise
const records = new Map(); // key -> { name, artist, cover, platform, at, miss }
let loaded = false;
let saveTimer = null;

const queue = [];
let running = 0;
function acquire() {
  if (running < CONCURRENCY) { running++; return Promise.resolve(); }
  return new Promise((resolve) => queue.push(resolve));
}
function release() {
  const next = queue.shift();
  if (next) next(); else running--;
}

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('album cover timeout')), Math.max(200, ms));
    if (timer.unref) timer.unref();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// ---------------- 落盘映射 ----------------
function recordsFile() {
  return path.join(config.paths.data, 'local-album-covers.json');
}
function loadRecords() {
  if (loaded) return;
  loaded = true;
  try {
    const file = recordsFile();
    if (!fs.existsSync(file)) return;
    const obj = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const [k, v] of Object.entries(obj || {})) {
      if (v && typeof v === 'object') records.set(k, v);
    }
  } catch (err) {
    console.warn('[album-cover-auto] 映射读取失败', err.message);
  }
}
function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      fs.mkdirSync(path.dirname(recordsFile()), { recursive: true });
      const tmp = `${recordsFile()}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(records)));
      fs.renameSync(tmp, recordsFile());
    } catch (err) {
      console.warn('[album-cover-auto] 映射写入失败', err.message);
    }
  }, 800);
  if (saveTimer.unref) saveTimer.unref();
}

// ---------------- 文本归一与匹配 ----------------
// 归一化规则统一走 text-utils（与换源/评论/专辑详情同一套，避免各处漂移）

/** 歌手匹配：按分隔符切分后比较；包含关系要求短的一方 ≥2 字，避免单字误伤 */
function artistMatch(remote, local) {
  const lib = splitArtists(local);
  const src = splitArtists(remote);
  if (!lib.length || !src.length) return false;
  const has = (a) => src.some((b) => b === a
    || (a.length >= 2 && b.includes(a))
    || (b.length >= 2 && a.includes(b)));
  return lib.every(has) || has(lib[0]);
}

/** 现场/合集/颁奖类专辑不顶替正式专辑（本地本身就是这类时不排除） */
const BAD_ALBUM = /精选|合集|大赏|盘点|对唱|冠军全记录|音乐风云榜|颁奖|演唱会|live|现场|跨年|KTV|伴奏|串烧/i;
function albumAcceptable(remoteName, localName) {
  if (!BAD_ALBUM.test(String(remoteName || ''))) return true;
  return BAD_ALBUM.test(String(localName || ''));
}

/**
 * 专辑名匹配打分：精确相等 100；一方是另一方的前缀 60（本地标签常被截断，
 * 如「珍藏许巍」→「珍藏许巍1995-2000作品全集」）；其余 0。
 * 前缀分要求短名 ≥2 字且长度差不超过 3 倍，避免「爱」这种短名匹配到一切。
 */
function albumNameScore(remoteName, localName) {
  const r = cleanAlbum(remoteName);
  const w = cleanAlbum(localName);
  if (!r || !w) return 0;
  if (r === w) return 100;
  const short = Math.min(r.length, w.length);
  const long = Math.max(r.length, w.length);
  if (short < 2 || long > short * 3) return 0;
  return r.startsWith(w) || w.startsWith(r) ? 60 : 0;
}

function urlAllowed(raw) {
  try {
    const u = new URL(raw);
    return (u.protocol === 'http:' || u.protocol === 'https:') && coverAllowed(u.hostname);
  } catch { return false; }
}

/** 映射键：与前台请求、落盘记录共用同一套归一，保证三处对齐 */
function recordKey(artist, album) {
  return `${artistKey(String(artist || '').trim())}|${albumKey(String(album || '').trim())}`;
}

// ---------------- 在线来源 ----------------
/** 网易云专辑搜索（type=10）：专辑名 + 歌手两路合并，严格匹配后取曲目数最多的正式专辑 */
async function fromNetease(album, artist) {
  const keyword = `${album} ${firstArtist(artist)}`.trim();
  const query = async () => {
    const [withArtist, byName] = await Promise.allSettled([
      NcmApi.cloudsearch({ keywords: keyword, type: 10, limit: 12, offset: 0 }),
      NcmApi.cloudsearch({ keywords: album, type: 10, limit: 20, offset: 0 }),
    ]);
    const byId = new Map();
    for (const r of [withArtist, byName]) {
      if (r.status !== 'fulfilled') continue;
      for (const a of r.value?.body?.result?.albums || []) {
        if (a?.id) byId.set(a.id, a);
      }
    }
    return { list: [...byId.values()], ok: withArtist.status === 'fulfilled' || byName.status === 'fulfilled' };
  };
  // 网易接口偶发 ETIMEDOUT：两路都失败时重试一次，避免一次抖动就判成「查不到」
  let res = await query();
  if (!res.ok) {
    await new Promise((r) => { const t = setTimeout(r, 600); if (t.unref) t.unref(); });
    res = await query();
  }
  if (!res.ok) throw new Error('netease album search failed'); // 全失败 ≠ 查不到，交给上层当网络错误处理
  const hits = res.list.map((a) => ({
    a,
    score: albumNameScore(a?.name, album),
  })).filter(({ a, score }) => {
    if (!a?.name || score <= 0) return false;
    const who = a.artist?.name || a.artists?.[0]?.name || '';
    if (!artistMatch(who, artist)) return false; // 空歌手在此被拒
    if (!albumAcceptable(a.name, album)) return false;
    return Boolean(a.picUrl || a.blurPicUrl);
  });
  if (!hits.length) return null;
  hits.sort((x, y) => y.score - x.score || (y.a.size || 0) - (x.a.size || 0));
  const best = hits[0].a;
  return {
    url: upgradeCoverUrl(best.picUrl || best.blurPicUrl),
    platform: 'wy',
    name: best.name,
    artist: best.artist?.name || artist,
  };
}

/** 跨平台歌曲搜索兜底：同专辑同歌手的歌曲封面（权重 网易 > QQ > 酷我 > 酷狗 > 咪咕） */
async function fromSearch(album, artist) {
  const order = ['wy', 'tx', 'kw', 'kg', 'mg'];
  const keyword = `${album} ${firstArtist(artist)}`.trim();
  const settled = await Promise.allSettled(order.map((p) => search(keyword, p, 10)));
  if (!settled.some((r) => r.status === 'fulfilled')) throw new Error('all platform search failed');
  const cands = [];
  settled.forEach((r, i) => {
    if (r.status !== 'fulfilled') return;
    for (const s of r.value || []) {
      if (!s?.cover) continue;
      const nameScore = albumNameScore(s.album, album);
      if (nameScore <= 0) continue;
      if (!artistMatch(s.artist, artist)) continue;
      if (!albumAcceptable(s.album, album)) continue;
      cands.push({
        url: upgradeCoverUrl(s.cover),
        platform: order[i],
        name: s.album,
        artist: s.artist,
        score: nameScore + (order.length - i),
      });
    }
  });
  cands.sort((a, b) => b.score - a.score);
  return cands[0] || null;
}

const PROVIDERS = [fromNetease, fromSearch];

/**
 * 解析本地专辑的在线封面。返回 { url, platform, from }。
 * 查找顺序：内存缓存 → 落盘映射（命中/未命中）→ 在线严格匹配（成功后落盘）。
 * refresh=true 跳过前两级，强制重新匹配（管理员排障用）。
 * retry=true 只额外跳过「上次网络失败」的内存缓存，命中/确认查不到的结果照常复用（批量补图重试用）。
 */
export async function resolveLocalAlbumCover({ artist = '', album = '', refresh = false, retry = false } = {}) {
  const name = String(album || '').trim();
  const who = String(artist || '').trim();
  if (!name || /^[\s/、,，|]+$/.test(name)) return { url: '', platform: '', from: 'none' };
  const key = recordKey(who, name);
  if (!albumKey(name)) return { url: '', platform: '', from: 'none' };
  loadRecords();

  if (!refresh) {
    const mem = cache.get(key);
    if (mem && Date.now() - mem.at < MEM_TTL && !(retry && mem.value?.from === 'error')) return mem.value;
    const rec = records.get(key);
    if (rec?.cover) {
      const value = { url: rec.cover, platform: rec.platform || '', from: 'local' };
      cache.set(key, { value, at: Date.now() });
      return value;
    }
    if (rec?.miss && Date.now() - (rec.at || 0) < NEGATIVE_DISK_TTL) {
      const value = { url: '', platform: '', from: 'miss' };
      cache.set(key, { value, at: Date.now() });
      return value;
    }
  }

  if (inflight.has(key)) return inflight.get(key);

  const task = (async () => {
    await acquire();
    try {
      // 来源按优先级串行：网易命中就不再打其他平台，避免一次缺图把五个平台全打一遍
      const deadline = Date.now() + RESOLVE_BUDGET;
      const outcomes = [];
      let found = null;
      let timedOut = false;
      for (const fn of PROVIDERS) {
        if (Date.now() >= deadline) { timedOut = true; break; }
        try {
          const hit = await withTimeout(fn(name, who), PROVIDER_TIMEOUT);
          outcomes.push('ok');
          if (hit?.url && urlAllowed(hit.url)) { found = hit; break; }
        } catch { outcomes.push('err'); }
      }
      // 只有「来源正常返回、确实没有匹配」才写落盘负缓存；
      // 超时/全报错只是网络抖动，只写内存短负缓存，下次打开页面还会重试。
      const confirmedMiss = !timedOut && outcomes.includes('ok') && !found;
      const now = Date.now();
      // from：remote=本次匹配到 / miss=确认查不到 / error=网络抖动（下次还会重试）
      const value = found?.url
        ? { url: found.url, platform: found.platform || '', from: 'remote' }
        : { url: '', platform: '', from: confirmedMiss ? 'miss' : 'error' };
      if (found?.url) {
        records.set(key, { name, artist: who, cover: found.url, platform: found.platform || '', at: now });
        scheduleSave();
      } else if (confirmedMiss) {
        records.set(key, { name, artist: who, miss: true, at: now });
        scheduleSave();
      }
      // 命中写长缓存；未命中按「确认查不到」与否决定缓存时长
      const ttl = found?.url ? MEM_TTL : (confirmedMiss ? MEM_TTL : NEGATIVE_MEM_TTL);
      cache.set(key, { value, at: now - (MEM_TTL - ttl) });
      while (cache.size > MAX_MEM) cache.delete(cache.keys().next().value);
      // fresh=true 只在「本次真的打了外网并匹配到」时给出；缓存/映射命中不带，供批量补图区分「新补 / 已命中」
      return found?.url ? { ...value, fresh: true } : value;
    } finally {
      release();
    }
  })();

  inflight.set(key, task);
  try { return await task; } finally { inflight.delete(key); }
}

/**
 * 同步判定：这张本地专辑是否已被「确认查不到官方信息」（即网友自制的假专辑）。
 * 只读内存/落盘的确认 miss（24h 内有效），绝不发起在线请求；
 * 网络抖动（from=error）不算 miss，不会误伤官方专辑；没判过的返回 false，
 * 照常显示，由前台 CoverArt 首次进入视口时异步判定。
 * 供歌手页热门专辑/所有专辑剔除假专辑使用。
 */
export function isLocalAlbumCoverMiss(artist = '', album = '') {
  const name = String(album || '').trim();
  if (!name || !albumKey(name)) return false;
  const key = recordKey(String(artist || '').trim(), name);
  const mem = cache.get(key);
  if (mem && Date.now() - mem.at < MEM_TTL) return mem.value?.from === 'miss';
  loadRecords();
  const rec = records.get(key);
  return !!(rec?.miss && Date.now() - (rec.at || 0) < NEGATIVE_DISK_TTL);
}

/**
 * 取本地专辑的封面字节：解析（本地映射优先）→ 白名单校验 → fetchCover（内存 + NAS 磁盘缓存）。
 * 返回 { body, type, from }；无图时 body 为空并从 from 带出判定原因（miss=确认查不到 / error=网络抖动）。
 */
export async function getLocalAlbumCoverImage(query = {}) {
  const hit = await resolveLocalAlbumCover(query);
  if (!hit?.url || !urlAllowed(hit.url)) return { body: null, type: '', from: hit?.from || 'none' };
  const img = await fetchCover(hit.url, { ns: 'covers' });
  if (!img?.body?.length) return { body: null, type: '', from: 'error' };
  return { body: img.body, type: img.type, from: hit.from };
}

/** 映射统计（管理端/巡检用）：命中数、未命中数、落盘文件 + 缺封面专辑的补图进度 */
export function getLocalAlbumCoverStats() {
  loadRecords();
  let hits = 0;
  let misses = 0;
  for (const v of records.values()) {
    if (v?.cover) hits++; else if (v?.miss) misses++;
  }
  const missing = listMissingCoverAlbums();
  let filled = 0;
  let unresolvable = 0;
  for (const a of missing) {
    const rec = records.get(recordKey(a.artist, a.album));
    if (rec?.cover) filled++; else if (rec?.miss) unresolvable++;
  }
  return {
    total: records.size, hits, misses, file: recordsFile(),
    missingAlbums: missing.length, missingFilled: filled, missingUnresolvable: unresolvable,
  };
}

// ---------------- 管理端：一次性补齐缺封面专辑 ----------------
/** 缺封面专辑清单（索引版本不变时缓存；按歌手/专辑排序，保证多次执行顺序一致、可复现） */
let missingCache = null;
let missingVersion = -1;
export function listMissingCoverAlbums() {
  const version = getLocalIndexVersion();
  if (missingCache && missingVersion === version) return missingCache;
  const idx = loadIndex();
  const map = new Map();
  for (const t of Object.values(idx.tracks || {})) {
    const name = String(t.album || '').trim();
    if (!name) continue;
    const who = String(t.artist || '').trim();
    const k = `${who}\u0000${name}`;
    const cur = map.get(k);
    if (!cur) {
      map.set(k, { artist: who, album: name, hasCover: Boolean(t.hasCover), tracks: 1 });
    } else {
      cur.tracks++;
      if (t.hasCover) cur.hasCover = true; // 只要目录里有一首带 cover.jpg 就不算缺
    }
  }
  missingCache = [...map.values()]
    .filter((a) => !a.hasCover)
    .sort((a, b) => a.artist.localeCompare(b.artist, 'zh-Hans-CN')
      || a.album.localeCompare(b.album, 'zh-Hans-CN'));
  missingVersion = version;
  return missingCache;
}

const warmState = {
  running: false, total: 0, done: 0,
  ok: 0,      // 本轮新匹配并落盘
  skipped: 0,  // 已有映射（直接命中本地缓存）
  missed: 0,   // 平台确认查不到
  failed: 0,   // 网络抖动/取图失败（下次可重跑）
  startedAt: 0, finishedAt: 0, error: '',
  missSamples: [], failSamples: [],
};

/** 补图进度（拷贝，避免调用方改到内部状态） */
export function getAlbumCoverWarmState() {
  return {
    ...warmState,
    missSamples: [...warmState.missSamples],
    failSamples: [...warmState.failSamples],
  };
}

/**
 * 一次性补齐「目录里没有 cover.jpg」的专辑封面。
 * - 只处理缺封面的专辑；已有映射的走本地缓存（skipped），查不到的记 miss 并写 24h 负缓存，
 *   所以可以反复执行：第二次只跑真正没查过的和上次网络失败的。
 * - refresh=true 时忽略负缓存重新匹配（平台补录了专辑后用）。
 * - 并发默认 2（模块内还有一层全局限流），避免把外网打限流；网络抖动会退避重试最多 3 次。
 */
export async function warmMissingAlbumCovers({ limit = 0, refresh = false, concurrency = 2 } = {}) {
  if (warmState.running) return getAlbumCoverWarmState();
  const all = listMissingCoverAlbums();
  const selected = limit > 0 ? all.slice(0, limit) : all;
  Object.assign(warmState, {
    running: true, total: selected.length, done: 0, ok: 0, skipped: 0, missed: 0, failed: 0,
    startedAt: Date.now(), finishedAt: 0, error: '', missSamples: [], failSamples: [],
  });
  const note = (list, text, cap) => { if (list.length < cap) list.push(text); };
  const pause = (ms) => new Promise((r) => { const t = setTimeout(r, ms); if (t.unref) t.unref(); });
  let next = 0;
  const worker = async () => {
    while (next < selected.length) {
      const job = selected[next++];
      const label = `${job.artist || '未知歌手'} - ${job.album}`;
      try {
        // 网络抖动（error）退避重试：批量跑时网易偶发 ETIMEDOUT，不能一次失败就永久算「待试」
        let hit = null;
        for (let attempt = 0; attempt < 3; attempt++) {
          hit = await resolveLocalAlbumCover({ artist: job.artist, album: job.album, refresh, retry: attempt > 0 });
          if (hit?.from !== 'error') break;
          if (attempt < 2) await pause(1500 * (attempt + 1));
        }
        if (hit?.url && urlAllowed(hit.url)) {
          const img = await fetchCover(hit.url, { ns: 'covers' });
          if (img?.body?.length) {
            if (hit.from === 'remote' && hit.fresh) warmState.ok++; else warmState.skipped++;
          } else {
            warmState.failed++;
            note(warmState.failSamples, label, 20);
          }
        } else if (hit?.from === 'miss') {
          warmState.missed++;
          note(warmState.missSamples, label, 200);
        } else {
          // error / none：网络抖动或脏专辑名，不写负缓存，下次重跑还会再试
          warmState.failed++;
          note(warmState.failSamples, label, 20);
        }
      } catch (err) {
        warmState.failed++;
        note(warmState.failSamples, label, 20);
      }
      warmState.done++;
    }
  };
  try {
    const n = Math.max(1, Math.min(Number(concurrency) || 2, 4));
    await Promise.all(Array.from({ length: n }, worker));
  } catch (err) {
    warmState.error = err?.message || '补图失败';
  } finally {
    warmState.running = false;
    warmState.finishedAt = Date.now();
  }
  return getAlbumCoverWarmState();
}
