/**
 * 本地曲库歌词磁盘缓存（NAS 本地）
 *
 * 歌词与下载歌曲 / 试听缓存同母目录：music/lyrics/<sha1(云盘相对路径)>.lrc
 * - LRC 体积极小（实测 31,789 首平均约 1.5 KB，全库约 45 MB），直接存原文即可，
 *   不做自定义二进制/压缩格式（NAS 磁盘充足，按块分配后压缩省不出空间，反而增加维护成本）
 * - 按需缓存：首次播放某首歌时从 CD2 /static 拉一次并落盘，之后切歌/刷新都读本地，
 *   不再请求 CD2（CD2 上歌词缺失时不会写空文件，下次再试）
 * - 原子写（先写 .tmp 再 rename），避免半截文件被当成有效缓存
 */
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../../config.js';
import { mediaCacheKey } from './cover-proxy.js';

const MAX_LYRIC_BYTES = 1024 * 1024; // 异常大文件不落盘（正常 LRC 几 KB）

export function lyricCacheDir() {
  return path.join(config.paths.music, 'lyrics');
}

function lyricFileFor(rel) {
  return path.join(lyricCacheDir(), `${mediaCacheKey(rel)}.lrc`);
}

/** 读本地歌词缓存；未命中或空文件返回 '' */
export function readCachedLyric(rel) {
  if (!rel) return '';
  try {
    const file = lyricFileFor(rel);
    const text = fs.readFileSync(file, 'utf8');
    return text.trim() ? text : '';
  } catch {
    return '';
  }
}

/** 写本地歌词缓存（空内容跳过）；成功返回 true */
export function writeCachedLyric(rel, text) {
  if (!rel || !text || typeof text !== 'string') return false;
  if (Buffer.byteLength(text, 'utf8') > MAX_LYRIC_BYTES) return false;
  try {
    const dir = lyricCacheDir();
    fs.mkdirSync(dir, { recursive: true });
    const file = lyricFileFor(rel);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, text, 'utf8');
    fs.renameSync(tmp, file);
    return true;
  } catch (err) {
    console.warn('[lyric-cache] 写入失败', err.message);
    return false;
  }
}
