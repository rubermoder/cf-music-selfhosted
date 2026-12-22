/**
 * Subsonic 响应层：版本常量、XML/JSON 输出与错误响应
 * （从 src/routes/subsonic.js 拆出，函数体与行为保持不变）
 */
import { APP_VERSION } from '../../core/version.js';

export const API_VERSION = '1.16.1';
export const SERVER_VERSION = APP_VERSION;
export const UNKNOWN_ARTIST = '未知';
export const UNKNOWN_ALBUM = '未知专辑';

export function xmlEscape(s) {
  return String(s)
    // XML 1.0 不允许的控制字符：歌名/路径里偶尔会有，留着会让客户端解析失败
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
    .replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]);
}

/** 响应：Subsonic 客户端普遍接受 XML，这里输出 XML（f=json 时输出 JSON） */
export function respond(res, url, body, status = 200) {
  // Subsonic 默认返回 XML，仅当客户端显式 f=json 时返回 JSON
  const wantJson = url.searchParams.get('f')?.toLowerCase() === 'json';
  const contentType = wantJson ? 'application/json; charset=utf-8' : 'application/xml; charset=utf-8';
  let payload;
  if (wantJson) {
    payload = JSON.stringify({ 'subsonic-response': { status: 'ok', version: API_VERSION, type: 'cfmusic', serverVersion: SERVER_VERSION, ...body } });
  } else {
    const attrs = Object.entries(body)
      .map(([k, v]) => ` ${k}="${xmlEscape(typeof v === 'object' ? '' : v)}"`)
      .join('');
    const inner = Object.entries(body)
      .filter(([, v]) => typeof v === 'object' && v !== null)
      .map(([k, v]) => renderXml(k, v))
      .join('');
    payload = `<?xml version="1.0" encoding="UTF-8"?><subsonic-response status="ok" version="${API_VERSION}" type="cfmusic" serverVersion="${SERVER_VERSION}"${attrs}>${inner}</subsonic-response>`;
  }
  res.writeHead(status, { 'Content-Type': contentType, 'Access-Control-Allow-Origin': '*' });
  res.end(payload);
}

export function renderXml(tag, value) {
  if (Array.isArray(value)) return value.map((v) => renderXml(tag, v)).join('');
  if (value && typeof value === 'object') {
    const attrs = Object.entries(value)
      .filter(([, v]) => v === null || typeof v !== 'object')
      .map(([k, v]) => ` ${k}="${xmlEscape(v ?? '')}"`)
      .join('');
    const inner = Object.entries(value)
      .filter(([, v]) => v && typeof v === 'object')
      .map(([k, v]) => renderXml(k, v))
      .join('');
    return `<${tag}${attrs}>${inner}</${tag}>`;
  }
  return `<${tag}>${xmlEscape(value)}</${tag}>`;
}

export function fail(res, url, code, message) {
  if (res.headersSent) { try { res.end(); } catch { /* 已结束 */ } return; }
  const wantJson = url.searchParams.get('f')?.toLowerCase() === 'json';
  if (wantJson) {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ 'subsonic-response': { status: 'failed', version: API_VERSION, type: 'cfmusic', error: { code, message } } }));
  } else {
    res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8' });
    res.end(`<?xml version="1.0" encoding="UTF-8"?><subsonic-response status="failed" version="${API_VERSION}" type="cfmusic"><error code="${code}" message="${xmlEscape(message)}"/></subsonic-response>`);
  }
}
