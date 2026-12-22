/**
 * 预热永久索引：把「已成功预热的封面/头像」按稳定身份落盘记录，避免每次预热从 0 开始。
 *
 * 背景（2026-12-15）：
 *   封面/头像的磁盘缓存 key 是 sha1(url)（见 cover-proxy.mediaCacheKey）。头像走远程权重链时，
 *   同一歌手每次解析到的 URL 可能不同（签名/跳转/平台切换），key 随之漂移 → 磁盘明明有图，
 *   预热却判定未缓存并重复下载（实测 1373 位里 976 位被重复缓存、仅 124 位命中）。
 *   封面则是每次都要重新 DAV 探测 2765 个目录，慢且易超时。
 *
 * 方案：用「稳定身份 → 已落盘的磁盘 key」做永久索引，存 data/warm-index.json。
 *   - 封面身份 = 云盘专辑目录路径（cloudAssetPath(track, '')），不随 URL 变。
 *   - 头像身份 = 规范化的歌手名（artist-avatar.norm），不随 URL 变。
 *   预热时先问索引拿磁盘 key，验证文件真实存在即跳过；未命中才走解析/下载，成功后回填索引。
 *   索引只记录「已成功落盘」的项；失败的留空，下次重试（不误伤网络抖动）。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../../config.js';
import { readDiskImage } from './cover-proxy.js';

const INDEX_FILE = path.join(config.paths.data, 'warm-index.json');
const VALID_NS = new Set(['covers', 'avatars']);

let data = null;

function emptyData() {
  return { version: 1, covers: {}, avatars: {} };
}

function load() {
  if (data) return data;
  data = emptyData();
  try {
    if (fs.existsSync(INDEX_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(INDEX_FILE, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        for (const ns of VALID_NS) {
          if (parsed[ns] && typeof parsed[ns] === 'object') data[ns] = parsed[ns];
        }
      }
    }
  } catch (err) {
    console.error('[warm-index] 读取失败，按空索引继续', err.message);
  }
  return data;
}

let saveTimer = null;
function saveSoon() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => { saveTimer = null; flush(); }, 300);
}

/** 立即原子落盘（进程退出/测试时调用） */
export function flushWarmIndex() {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  flush();
}

function flush() {
  try {
    fs.mkdirSync(config.paths.data, { recursive: true });
    const tmp = INDEX_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(load(), null, 2), 'utf8');
    fs.renameSync(tmp, INDEX_FILE);
  } catch (err) {
    console.error('[warm-index] 落盘失败', err.message);
  }
}

/** 稳定身份 key：像 mediaCacheKey 一样用 sha1，但输入是不变的身份串而非易变的 URL */
export function warmIdKey(raw) {
  return crypto.createHash('sha1').update(String(raw || '')).digest('hex');
}

/**
 * 是否已预热成功且磁盘文件仍在。
 * @param ns 'covers' | 'avatars'
 * @param identity 稳定身份（封面目录 / 规范化歌手名）
 * @returns {boolean} true=直接跳过本次预热
 */
export function isWarmed(ns, identity) {
  if (!VALID_NS.has(ns)) return false;
  const id = warmIdKey(identity);
  const rec = load()[ns][id];
  if (!rec?.key) return false;
  // 索引命中还不够：必须确认磁盘文件真实存在（用户清过缓存/换过盘要能重新预热）
  return !!readDiskImage(ns, rec.key);
}

/**
 * 记一条「已成功预热」：稳定身份 → 本次落盘的磁盘 key。
 * @param ns 'covers' | 'avatars'
 * @param identity 稳定身份
 * @param diskKey 写入磁盘时用的 key（即 mediaCacheKey(url)），供后续直接命中
 */
export function markWarmed(ns, identity, diskKey) {
  if (!VALID_NS.has(ns) || !diskKey) return;
  load()[ns][warmIdKey(identity)] = { key: diskKey, at: Date.now() };
  saveSoon();
}

/** 索引统计（管理端展示用）：{ covers: N, avatars: N } */
export function warmIndexCounts() {
  const d = load();
  return { covers: Object.keys(d.covers).length, avatars: Object.keys(d.avatars).length };
}

/** 仅供测试：换数据目录后重置内存缓存 */
export function resetWarmIndexForTest() {
  data = null;
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
}
