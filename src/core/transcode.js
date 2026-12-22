/**
 * 本地曲库格式转码。
 *
 * 浏览器 <audio> 只认 mp3/flac/m4a/wav/ogg 等少数编码；NAS 挂载目录里常见的
 * APE / WMA / DSF / AIFF 走 CD2 /static 直链时只会卡在 00:00。
 * 这里用 ffmpeg 把它们转成 FLAC（无损、浏览器原生支持、本服务已在用）。
 *
 * 走「先转完 → 落缓存 → 带 Content-Length 输出」而非 chunked 边转边播：
 * 实测 5 分钟 APE 在 NAS 上约 1.3s 转完，换来正确的时长显示与首帧即可拖动；
 * 之后所有请求直接命中缓存，完整支持 Range。
 */
import { TRANSCODE_MAX_FILES as CACHE_MAX_FILES, TRANSCODE_MAX_BYTES as CACHE_MAX_BYTES } from './cache-config.js';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../../config.js';
import { serveAudioFile } from './http-utils.js';

/** 浏览器 <audio> 原生可播，直出 CD2 /static 即可，不经过 ffmpeg */
const NATIVE_EXTS = new Set(['.mp3', '.flac', '.m4a', '.mp4', '.aac', '.wav', '.ogg', '.opus', '.webm']);
/** 缓存上限：按数量与体积双阈值裁剪，避免 NAS 上无限堆积 */
const FFMPEG_TIMEOUT_MS = 5 * 60 * 1000;
/** 同一曲目并发请求共用一次转码 */
const inflight = new Map();

/** 该扩展名是否需要转码（无扩展名按直出处理，交回原链路由上游报错） */
export function needsTranscode(ext) {
  const raw = String(ext || '').toLowerCase();
  if (!raw) return false;
  return !NATIVE_EXTS.has(raw.startsWith('.') ? raw : `.${raw}`);
}

/** 缓存文件名：源 key + 云盘路径 + 文件大小参与哈希，文件变化自动生成新缓存 */
export function cacheKeyOf(track) {
  return createHash('sha1').update([
    track?.key || track?.songId || '',
    track?.cloudPath || track?.path || '',
    String(track?.size || ''),
    String(track?.ext || ''),
  ].join('|')).digest('hex').slice(0, 24);
}

function cacheDir() {
  const dir = config.paths.transcode;
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function cachePathOf(track) {
  return path.join(cacheDir(), `${cacheKeyOf(track)}.flac`);
}

/** 清理陈旧缓存：先按文件数，再按总体积（mtime 从旧到新） */
export function pruneCache() {
  try {
    const dir = config.paths.transcode;
    if (!fs.existsSync(dir)) return { removed: 0 };
    const files = fs.readdirSync(dir)
      .filter((n) => n.endsWith('.flac'))
      .map((n) => ({ p: path.join(dir, n), st: fs.statSync(path.join(dir, n)) }))
      .sort((a, b) => a.st.mtimeMs - b.st.mtimeMs);
    let removed = 0;
    while (files.length > CACHE_MAX_FILES) { fs.unlinkSync(files.shift().p); removed++; }
    let total = files.reduce((n, x) => n + x.st.size, 0);
    while (total > CACHE_MAX_BYTES && files.length) {
      const x = files.shift();
      total -= x.st.size;
      fs.unlinkSync(x.p);
      removed++;
    }
    return { removed };
  } catch {
    return { removed: 0 };
  }
}

function validCache(dest) {
  try { return fs.existsSync(dest) && fs.statSync(dest).size > 4096; }
  catch { return false; }
}

/** 真正跑 ffmpeg；成功时缓存已原子落盘，失败时清理临时文件 */
function runFfmpeg(dest, sourceUrl, signal) {
  if (inflight.has(dest)) return inflight.get(dest);
  const tmp = `${dest}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  const task = new Promise((resolve) => {
    let stderr = '';
    let timer;
    const child = spawn('ffmpeg', [
      '-nostdin', '-loglevel', 'error',
      '-i', sourceUrl,
      '-vn', '-map_metadata', '0',
      '-c:a', 'flac', '-compression_level', '5',
      '-f', 'flac', '-y', tmp,
    ], { stdio: ['ignore', 'ignore', 'pipe'] });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
      if (stderr.length > 4000) stderr = stderr.slice(-4000);
    });
    const finish = (ok) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      if (ok) {
        try {
          fs.renameSync(tmp, dest);
          pruneCache();
          console.log(`[transcode] 缓存完成 ${path.basename(dest)} (${(fs.statSync(dest).size / 1048576).toFixed(1)}MB)`);
        } catch (err) {
          console.warn('[transcode] 缓存写入失败', err.message);
          try { fs.unlinkSync(tmp); } catch { /* 忽略 */ }
        }
      } else {
        try { fs.unlinkSync(tmp); } catch { /* 忽略 */ }
        if (stderr) console.warn('[transcode] ffmpeg 失败', stderr.slice(-400));
      }
      resolve({ ok: ok && validCache(dest), fresh: ok });
      inflight.delete(dest);
    };
    const abort = () => { try { child.kill('SIGKILL'); } catch { /* 已退出 */ } };
    signal?.addEventListener('abort', abort, { once: true });
    timer = setTimeout(() => {
      console.warn('[transcode] 超时', path.basename(dest));
      abort();
    }, FFMPEG_TIMEOUT_MS);
    child.on('error', (err) => { stderr = err.message; finish(false); });
    child.on('close', (code) => {
      // 对不支持 Range 的源，ffmpeg 可能只读到前几秒就「成功」退出（APE 需要尾部 seek 表），
      // 这种残缺缓存必须丢弃，否则用户永远命中坏缓存。
      const broken = /Error during demuxing|Invalid data found when processing input|Error opening input/i.test(stderr);
      finish(code === 0 && !broken);
    });
  });
  inflight.set(dest, task);
  return task;
}

/**
 * 响应本地曲目播放。首次转码完成后再输出（带 Content-Length / Accept-Ranges），
 * 之后全程命中缓存；客户端中途断开会中止 ffmpeg，避免 NAS 白转。
 */
export async function streamTranscode(req, res, track, sourceUrl) {
  const dest = cachePathOf(track);
  let fresh = false;
  if (!validCache(dest)) {
    const r = await runFfmpeg(dest, sourceUrl, req.signal);
    fresh = r.fresh;
    if (!r.ok) {
      if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'application/json' });
      if (!res.writableEnded && !res.destroyed) res.end(JSON.stringify({ ok: false, error: '本地音频转码失败' }));
      return;
    }
  }
  if (res.destroyed || res.writableEnded) return;
  return serveAudioFile(req, res, dest, 'audio/flac', { 'X-CFM-Transcode': fresh ? 'live' : 'cache' });
}
