/**
 * 下载服务：复用成熟开源库，替代手写实现
 *   got             - HTTP 客户端（自动跟随重定向、超时、重试、流式下载）
 *   p-queue         - 并发下载限流（NAS 上避免同时解析过多把内存打满）
 *   music-metadata  - 读取音频元数据（时长、码率、封面）
 *   node-id3        - 写入 ID3 标签（洗版：把歌名/歌手/专辑写进文件）
 */
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import got from 'got';
import PQueue from 'p-queue';
import { parseFile } from 'music-metadata';
import NodeID3 from 'node-id3';
import { config } from '../../config.js';

// 并发队列：限制同时下载数，避免 NAS 内存被打满
const queue = new PQueue({ concurrency: config.library.maxConcurrentDownloads || 3 });

export function queueStats() {
  return { pending: queue.pending, size: queue.size, concurrency: queue.concurrency };
}

/**
 * 流式下载文件到 dest（含 .part 临时文件 + 原子改名）
 * got 内置：重定向跟随、超时、重试（2 次）、User-Agent
 */
export async function downloadFile(url, dest, headers) {
  const tmp = dest + '.part';
  try {
    const stream = got.stream(url, {
      timeout: { request: 60000 },
      retry: { limit: 2 },
      headers: headers || { 'User-Agent': 'Mozilla/5.0 (CF Music)' },
    });
    await pipeline(stream, fs.createWriteStream(tmp));
    fs.renameSync(tmp, dest);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch {}
    throw err;
  }
}

/** 带并发限制的下载（headers 可选：B站 CDN 需带 Referer） */
export function downloadQueued(url, dest, headers) {
  return queue.add(() => downloadFile(url, dest, headers));
}

/**
 * 洗版：把歌曲元信息写入音频文件标签
 * 仅对 mp3 用 node-id3 写 ID3；flac/m4a 等保留原标签（music-metadata 只读）
 */
export async function tagFile(file, meta) {
  const ext = path.extname(file).toLowerCase();
  if (ext !== '.mp3') return { tagged: false, reason: '仅 mp3 支持写标签' };
  try {
    const tags = {
      title: meta.title || '',
      artist: meta.artist || '',
      album: meta.album || '',
    };
    const ok = NodeID3.write(tags, file);
    return { tagged: Boolean(ok) };
  } catch (err) {
    return { tagged: false, reason: err.message };
  }
}

/**
 * 读取音频元数据（时长毫秒、码率、采样率）
 * 用于补全新曲的 duration 字段，让 Subsonic 客户端显示正确时长
 */
export async function readMetadata(file) {
  try {
    const m = await parseFile(file);
    return {
      duration: Math.round((m.format.duration || 0) * 1000),
      bitrate: m.format.bitrate ? Math.round(m.format.bitrate / 1000) : 0,
      sampleRate: m.format.sampleRate || 0,
      title: m.common.title || '',
      artist: m.common.artist || '',
      album: m.common.album || '',
    };
  } catch {
    return { duration: 0, bitrate: 0, sampleRate: 0, title: '', artist: '', album: '' };
  }
}
