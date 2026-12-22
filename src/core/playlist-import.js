/**
 * 外部歌单链接解析（导入到「我的音乐」）。
 *
 * 设计参考开源项目 Playlist Out 的 Canonical Playlist 模型（MIT：歌单元数据 /
 * 曲目状态与播放地址分离），但实现优先复用 CF Music 已有的 online-discover
 * 平台适配器（NeteaseCloudMusicApi + QQ/酷狗/酷我公开接口），不依赖第三方
 * 公共服务，也不落任何用户 Cookie。当前覆盖 wy / tx / kg / kw 四个主流平台。
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../../config.js';
import { getOnlinePlaylist } from './online-discover.js';
import { fetchCover } from './cover-proxy.js';

const SUPPORTED = ['wy', 'tx', 'kg', 'kw'];
export const supportedPlatforms = SUPPORTED;

const PATTERNS = [
  { platform: 'wy', re: /music\.163\.com[^\s]*?[?&#/]id=(\d+)/i },
  { platform: 'tx', re: /y\.qq\.com[^\s]*?\/playlist\/(\d+)/i },
  { platform: 'tx', re: /y\.qq\.com[^\s]*?[?&#]id=(\d+)/i },
  { platform: 'kg', re: /kugou\.com[^\s]*?playlist[^\d]*(\d+)/i },
  { platform: 'kw', re: /kuwo\.cn[^\s]*?playlist_detail\/(\d+)/i },
];

/** 从长链 / 分享文本 / 纯 ID 中提取平台与歌单 ID；不支持的平台返回 null */
export function normalizePlaylistLink(raw) {
  const text = String(raw || '').trim();
  if (!text) return null;
  for (const { platform, re } of PATTERNS) {
    const m = text.match(re);
    if (m) return { platform, id: String(m[1]), url: text };
  }
  // 纯数字 / QQ 歌单短 ID 由用户明确选择平台时可用（前端会带 platform 参数）
  return null;
}

/** 不带链接的裸 ID：由前端平台下拉提供 platform，避免误判 */
export function normalizePlaylistId(raw, platform) {
  const id = String(raw || '').trim();
  if (!id || !SUPPORTED.includes(platform)) return null;
  return { platform, id, url: '' };
}

/** 把在线歌单统一成 Canonical 结构：只保留元数据与曲目引用，不保存音频直链 */
function canonicalize(detail, ref) {
  const tracks = (detail.songs || []).map((s, i) => ({
    index: i + 1,
    key: String(s.key || `${s.platform || ref.platform}:${s.songId}`),
    title: String(s.title || '').trim(),
    artist: String(s.artist || '').trim(),
    album: String(s.album || '').trim(),
    cover: String(s.cover || '').trim(),
    durationMs: Number(s.duration || 0),
    platform: String(s.platform || ref.platform),
    songId: String(s.songId || ''),
  })).filter((t) => t.key && t.title);
  return {
    platform: ref.platform,
    id: String(ref.id),
    sourceUrl: ref.url || '',
    name: String(detail.name || '导入的歌单').trim().slice(0, 40),
    coverUrl: String(detail.cover || '').trim(),
    description: String(detail.description || '').trim(),
    playCount: Number(detail.playCount || 0),
    trackCount: Number(detail.songCount || tracks.length),
    loadedTrackCount: tracks.length,
    isPartial: tracks.length < Number(detail.songCount || tracks.length),
    tracks,
  };
}

/** 解析链接：优先本地已有适配器，失败给出可读错误（不把平台原始异常回显给用户） */
export async function resolvePlaylist(raw, platformHint = '') {
  let ref = normalizePlaylistLink(raw);
  if (!ref && platformHint) ref = normalizePlaylistId(raw, platformHint);
  if (!ref) throw new Error('无法识别歌单链接，请粘贴网易云 / QQ音乐 / 酷狗 / 酷我的公开歌单链接');
  if (!SUPPORTED.includes(ref.platform)) throw new Error('该平台暂未支持，目前支持网易云、QQ音乐、酷狗、酷我');
  const detail = await getOnlinePlaylist(ref.id, ref.platform);
  if (!detail || !detail.songs?.length) throw new Error('没有取到歌单曲目：歌单可能是私密的、已下架，或平台接口临时不可用');
  return canonicalize(detail, ref);
}

function coverExt(type) {
  const t = String(type || '').toLowerCase();
  if (t.includes('png')) return 'png';
  if (t.includes('webp')) return 'webp';
  return 'jpg';
}

/**
 * 把歌单封面写到既有 playlist-covers 目录（与手动上传共用 /api/playlist/cover），
 * 同时 fetchCover 已按 URL 写入 NAS 图片缓存，后续同步不再打外网。
 */
export async function cachePlaylistCover(userId, listName, coverUrl) {
  if (!coverUrl) return { cached: false, reason: 'no-cover' };
  try {
    const img = await fetchCover(coverUrl, { ns: 'covers' });
    if (!img?.body?.length) return { cached: false, reason: 'fetch-failed' };
    const ext = coverExt(img.type);
    const dir = path.join(config.paths.data, 'playlist-covers');
    fs.mkdirSync(dir, { recursive: true });
    const fileKey = crypto.createHash('sha256').update(`${userId}\u0000${listName}`).digest('hex').slice(0, 32);
    fs.writeFileSync(path.join(dir, `${fileKey}.${ext}`), img.body);
    return { cached: true, ext };
  } catch {
    return { cached: false, reason: 'fetch-failed' };
  }
}
