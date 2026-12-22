/**
 * HTTP 响应小工具：Range 解析、音频 MIME 与文件流式输出。
 * Web（/music/*）、Subsonic（stream/download）与本地转码缓存共用，
 * 避免多处各写一套 Range 逻辑、校验强度还不一致。
 */
import fs from 'node:fs';

/**
 * 解析单段 Range 头（RFC 7233）：支持 bytes=start-end / start- / -suffix。
 * 畸形、越界、空文件一律返回 null，由调用方回 416。
 * @param {string|undefined} header 原始 Range 头
 * @param {number} size 文件总字节
 * @returns {{ start: number, end: number } | null}
 */
export function parseByteRange(header, size) {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header).trim());
  if (!m || (!m[1] && !m[2])) return null;
  let start;
  let end;
  if (!m[1]) {
    // -suffix：最后 N 字节
    const suffix = parseInt(m[2], 10);
    if (!suffix) return null;
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = parseInt(m[1], 10);
    end = m[2] ? parseInt(m[2], 10) : size - 1;
    if (end >= size) end = size - 1; // 越界 clamp 到文件末尾
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size || size === 0) return null;
  return { start, end };
}

const MIME_BY_EXT = {
  '.mp3': 'audio/mpeg',
  '.flac': 'audio/flac',
  '.m4a': 'audio/mp4',
  '.mp4': 'audio/mp4',
  '.aac': 'audio/mp4',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.ape': 'audio/ape',
  '.wma': 'audio/x-ms-wma',
  '.aiff': 'audio/aiff',
  '.dsf': 'audio/dsf',
  '.dff': 'audio/dsf',
};

/** 扩展名（可带点也可不带）→ Content-Type；未知扩展名按 mp3 兜底 */
export function audioMime(ext) {
  const e = String(ext || '').toLowerCase();
  return MIME_BY_EXT[e.startsWith('.') ? e : `.${e}`] || 'audio/mpeg';
}

/**
 * 以 RFC 7233 单段 Range 响应一个本地音频文件。
 * 调用方负责确认文件存在；畸形/越界 Range 回 416。
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {string} file 本地绝对路径
 * @param {string} mime Content-Type
 * @param {Record<string,string>} [extraHeaders] 额外响应头（如 X-CFM-Transcode）
 */
export function serveAudioFile(req, res, file, mime, extraHeaders = {}) {
  const stat = fs.statSync(file);
  const headers = {
    'Accept-Ranges': 'bytes',
    'Content-Type': mime,
    'Access-Control-Allow-Origin': '*',
    ...extraHeaders,
  };
  // 客户端中途断开（拖动进度连续 seek）时销毁流释放 FD；读错误不冒泡成未捕获异常
  const stream = (opts) => {
    const s = fs.createReadStream(file, opts);
    s.on('error', (err) => {
      console.error('[audio] 流读取失败', file, err.message);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
    res.on('close', () => s.destroy());
    s.pipe(res);
  };
  const range = parseByteRange(req.headers.range, stat.size);
  if (req.headers.range && !range) {
    res.writeHead(416, { ...headers, 'Content-Range': `bytes */${stat.size}` });
    return res.end();
  }
  if (range) {
    res.writeHead(206, {
      ...headers,
      'Content-Range': `bytes ${range.start}-${range.end}/${stat.size}`,
      'Content-Length': range.end - range.start + 1,
    });
    stream({ start: range.start, end: range.end });
  } else {
    res.writeHead(200, { ...headers, 'Content-Length': stat.size });
    stream();
  }
}
