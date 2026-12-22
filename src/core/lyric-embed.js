/**
 * 歌词随文件走：下载音频时把同源歌词存成旁车 .lrc 文件。
 *
 * 为什么要 sidecar（同名 .lrc）而不是写进音频标签：
 * - 通用：FLAC / M4A / MP3 全都支持，不依赖各格式的标签写入库；
 * - 安全：不改动音频二进制，避免写坏大文件；
 * - 兼容：主流播放器（含手机端）都认同名 .lrc，导出/拷贝歌曲时歌词自动跟随；
 * - 同源：歌词用与音频相同的平台/ID 抓取，天然是同一版本，避免跨版本错位。
 *
 * 读取优先顺序见 /api/lyric：本地 sidecar > 用户自定义 > 在线抓取。
 */
import fs from 'node:fs';
import { getLyricSmart } from './search.js';

/** 由音频绝对路径推导旁车歌词路径：<name>.<ext> → <name>.lrc */
export function sidecarPath(audioFile) {
  return audioFile.replace(/\.[a-zA-Z0-9]+$/, '.lrc');
}

/** 读取已存在的旁车歌词（无则返回空串） */
export function readSidecar(audioFile) {
  try {
    const p = sidecarPath(audioFile);
    if (!fs.existsSync(p)) return '';
    return fs.readFileSync(p, 'utf8');
  } catch {
    return '';
  }
}

/**
 * 下载完成后抓取同源歌词并写入旁车文件。
 * - 已存在则不重复抓（尊重用户可能手动改过的 .lrc）；
 * - 任何失败静默（不影响下载主流程）；
 * - 只写有正文的歌词（跳过纯空）。
 * @returns {Promise<{written:boolean, reason?:string}>}
 */
export async function embedSidecarLyrics({ audioFile, platform, songId, title, artist, sources = [] }) {
  try {
    if (!audioFile || !fs.existsSync(audioFile)) return { written: false, reason: 'no_audio' };
    const lrcPath = sidecarPath(audioFile);
    if (fs.existsSync(lrcPath) && fs.statSync(lrcPath).size > 0) return { written: false, reason: 'exists' };

    const data = await getLyricSmart({
      platform: platform || '',
      songId: songId || '',
      sources,
      title: title || '',
      artist: artist || '',
    });
    const lrc = (data?.lrc || '').trim();
    if (!lrc) return { written: false, reason: 'no_lyric' };

    // 旁车只存主歌词 LRC（翻译另存 .trans.lrc，避免两种语言混在同一时间轴）
    const tmp = lrcPath + '.tmp';
    fs.writeFileSync(tmp, lrc, 'utf8');
    fs.renameSync(tmp, lrcPath);
    if (data.tlyric && data.tlyric.trim()) {
      const tPath = lrcPath.replace(/\.lrc$/, '.trans.lrc');
      if (!fs.existsSync(tPath)) {
        const tTmp = tPath + '.tmp';
        fs.writeFileSync(tTmp, data.tlyric.trim(), 'utf8');
        fs.renameSync(tTmp, tPath);
      }
    }
    return { written: true };
  } catch {
    return { written: false, reason: 'error' };
  }
}
