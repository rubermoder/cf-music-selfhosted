/**
 * 歌词微调持久化：每首歌的歌词偏移(offset)与用户自定义歌词。
 *
 * 轻量方案，不依赖任何对齐模型：
 * - offset：秒，正数=歌词显示提前（字更早出现），负数=歌词延后；
 *   播放时用 (currentTime + offset) 去算当前歌词行/KTV 点亮，实现"向前/向后递进"。
 * - lyric：用户搜索并替换后的自定义 LRC（覆盖音源默认歌词）。
 *
 * 存 data/lyric-tweaks.json，按 songKey 索引；文件不存在时返回空。
 */
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../../config.js';

const FILE = path.join(config.paths.data, 'lyric-tweaks.json');

function readAll() {
  try {
    if (!fs.existsSync(FILE)) return {};
    const d = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    return d && typeof d === 'object' && !Array.isArray(d) ? d : {};
  } catch {
    return {};
  }
}

function writeAll(data) {
  const dir = path.dirname(FILE);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, FILE);
}

/** 读取某首歌的微调 { offset, lyric, updatedAt }；无则 { offset: 0, lyric: '' } */
export function getLyricTweak(songKey) {
  const all = readAll();
  const t = all[songKey] || {};
  return {
    offset: Number(t.offset) || 0,
    lyric: typeof t.lyric === 'string' ? t.lyric : '',
    updatedAt: t.updatedAt || 0,
  };
}

/** 更新某首歌的 offset（秒，范围钳制 ±30s） */
export function setLyricOffset(songKey, offset) {
  const all = readAll();
  const prev = all[songKey] || {};
  const n = Math.max(-30, Math.min(30, Number(offset) || 0));
  all[songKey] = { ...prev, offset: n, updatedAt: Date.now() };
  writeAll(all);
  return getLyricTweak(songKey);
}

/** 设置/清除自定义歌词；传空字符串则清除（恢复音源默认） */
export function setCustomLyric(songKey, lrc) {
  const all = readAll();
  const prev = all[songKey] || { offset: 0 };
  const text = typeof lrc === 'string' ? lrc.slice(0, 200_000) : '';
  if (text) all[songKey] = { ...prev, lyric: text, updatedAt: Date.now() };
  else {
    const { lyric, ...rest } = prev;
    all[songKey] = { ...rest, updatedAt: Date.now() };
  }
  writeAll(all);
  return getLyricTweak(songKey);
}
