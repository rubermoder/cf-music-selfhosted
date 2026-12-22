/** API 路由共享上下文：会话表 + 响应/解析/鉴权 helper。由 api.js 拆分抽取，行为与原内联实现完全一致。 */
import { SESSION_PRUNE_INTERVAL_MS } from '../../core/cache-config.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../../../config.js';
import { store } from '../../core/store.js';

// 登录态：sha256(sessionId) -> { userId, expireAt }
// 持久化到 data/sessions.json（NAS 挂载卷内），服务/容器重启后自动恢复，
// 否则浏览器 Cookie 还在但服务端会话已清空，就会被误判为未登录而反复要求重新登录。
// 落盘只存 token 的 SHA-256 摘要（不存明文）：数据文件外泄也无法直接冒用会话；
// Cookie 里仍是原始随机 token（randomBytes(24)），鉴权时现算摘要查表。
const SESSIONS_FILE = path.join(config.paths.data, 'sessions.json');
const SESSION_HASH_RE = /^[0-9a-f]{64}$/;

function hashSessionId(sid) {
  return crypto.createHash('sha256').update(String(sid)).digest('hex');
}

function loadSessions() {
  const map = new Map();
  let migrated = false;
  try {
    if (!fs.existsSync(SESSIONS_FILE)) return { map, migrated };
    const raw = JSON.parse(fs.readFileSync(SESSIONS_FILE, 'utf8'));
    const now = Date.now();
    for (const [key, s] of Object.entries(raw || {})) {
      // 过期 / 脏数据顺手清掉并回写
      if (!s || !s.userId || !(s.expireAt > now)) { migrated = true; continue; }
      // 旧版 sessions.json 的 key 是明文 token（不是 64 位 hex）：加载时就地迁移成摘要 key
      const hashed = SESSION_HASH_RE.test(key);
      if (!hashed) migrated = true;
      map.set(hashed ? key : hashSessionId(key), { userId: s.userId, expireAt: s.expireAt });
    }
  } catch (err) {
    console.error('[sessions] 读取失败，将使用空会话表', err.message);
  }
  return { map, migrated };
}

const loadedSessions = loadSessions();
export const sessions = loadedSessions.map;

/** 原子写盘：临时文件 + 改名，避免中途断电损坏会话文件（只写摘要 key，不含明文 token） */
function saveSessions() {
  try {
    fs.mkdirSync(config.paths.data, { recursive: true });
    const obj = {};
    for (const [sidHash, s] of sessions) obj[sidHash] = s;
    const tmp = SESSIONS_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(obj), 'utf8');
    fs.renameSync(tmp, SESSIONS_FILE);
  } catch (err) {
    console.error('[sessions] 保存失败', err.message);
  }
}

// 旧版明文 token 迁移 / 过期清理：首次加载即回写，磁盘上不再留明文 token
if (loadedSessions.migrated) saveSessions();

/** 清理过期会话并落盘，返回清理数量。登录时摊销调用 + 低频定时器兜底（unref 不阻止进程退出） */
export function pruneExpiredSessions(now = Date.now()) {
  let removed = 0;
  for (const [sidHash, s] of sessions) {
    if (!s || s.expireAt < now) { sessions.delete(sidHash); removed++; }
  }
  if (removed) saveSessions();
  return removed;
}

setInterval(() => pruneExpiredSessions(), SESSION_PRUNE_INTERVAL_MS).unref?.();

/** 音质档位（低→高），与前端 store/app.ts 的 QUALITY_RANK 对齐；用于判断已有下载是否够格复用 */
const QUALITY_RANK = {
  '32k': 1, '64k': 2, '128k': 3, '256k': 4, '320k': 5,
  flac: 6, flac24bit: 7, hires: 8, atmos: 9, atmos_plus: 10, master: 11,
};
export const qualityRank = (q) => QUALITY_RANK[String(q || '').toLowerCase()] || 0;

export function json(res, status, payload, setCookie) {
  const headers = { 'Content-Type': 'application/json; charset=utf-8' };
  if (setCookie) {
    headers['Set-Cookie'] = `cfm_session=${setCookie}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(config.security.sessionTtlMs / 1000)}`;
  }
  res.writeHead(status, headers);
  res.end(JSON.stringify(payload));
}

/** 请求体上限：音源脚本接口上限 2MB，此处留余量设 4MB，防止无界内存增长（对标 express.json limit） */
const MAX_BODY_BYTES = 4 * 1024 * 1024;
/** 超限错误标记：由 handleRequest 统一 catch 转成 413，避免每个 handler 各自判断 */
export const BODY_TOO_LARGE = Symbol('bodyTooLarge');

/** 解析 JSON 请求体；超限抛带标记错误（统一入口回 413），始终消费完流以保持连接可复用 */
export function parseBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let bytes = 0;
    let tooLarge = false;
    req.on('data', (c) => {
      bytes += c.length;
      if (bytes > MAX_BODY_BYTES) {
        tooLarge = true;
        chunks.length = 0; // 释放已缓存片段，不再累积
        return;
      }
      if (!tooLarge) chunks.push(c);
    });
    req.on('end', () => {
      if (tooLarge) {
        const err = new Error('请求体过大');
        err[BODY_TOO_LARGE] = true;
        return reject(err);
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        resolve({});
      }
    });
  });
}

/** 从 Cookie 或 Authorization 取 sessionId */
export function sessionIdFrom(req) {
  const cookie = req.headers.cookie || '';
  const match = cookie.match(/cfm_session=([^;]+)/);
  return match?.[1] || (req.headers.authorization || '').replace(/^Bearer /, '') || null;
}

/** 从 Cookie 或 Authorization 取当前用户 */
export function currentUser(req) {
  const sid = sessionIdFrom(req);
  if (!sid) return null;
  const sidHash = hashSessionId(sid);
  const session = sessions.get(sidHash);
  if (!session || session.expireAt < Date.now()) {
    if (session) { sessions.delete(sidHash); saveSessions(); }
    return null;
  }
  const users = store.getUsers();
  return users[session.userId] || null;
}

export function requireUser(req, res) {
  const user = currentUser(req);
  if (!user) {
    json(res, 401, { ok: false, error: '未登录' });
    return null;
  }
  // 首次启动用默认口令创建的管理员：改密前除 /api/me、/api/logout、/api/account/password 外一律拦截
  if (user.mustChangePassword) {
    json(res, 403, { ok: false, error: '首次登录必须修改默认密码', code: 'PASSWORD_CHANGE_REQUIRED' });
    return null;
  }
  return user;
}

/** 管理员校验：未登录 401、非管理员 403；通过返回 user，否则返回 null（调用方直接 return） */
export function requireAdmin(req, res) {
  const user = requireUser(req, res);
  if (!user) return null;
  if (!user.isAdmin) {
    json(res, 403, { ok: false, error: '需要管理员权限' });
    return null;
  }
  return user;
}

export function createSession(userId) {
  // 摊销清理：借登录动作顺带回收过期会话，避免长期运行下 Map 无限增长
  pruneExpiredSessions();
  const sid = crypto.randomBytes(24).toString('hex');
  // 表里只存摘要；原始 sid 只回给客户端 Cookie / 响应体
  sessions.set(hashSessionId(sid), { userId, expireAt: Date.now() + config.security.sessionTtlMs });
  saveSessions();
  return sid;
}

/** 滑动续期：鉴权成功时把过期时间顺延一个 TTL 并落盘，实现"只要常在用就一直免登录" */
export function touchSession(sid) {
  const session = sessions.get(hashSessionId(sid));
  if (!session) return false;
  session.expireAt = Date.now() + config.security.sessionTtlMs;
  saveSessions();
  return true;
}

/** 登出：删除会话并落盘，避免重启后旧会话复活 */
export function deleteSession(sid) {
  if (!sid) return;
  if (sessions.delete(hashSessionId(sid))) saveSessions();
}

/** 批量失效某用户的所有会话（改密码/删用户时），只写一次盘 */
export function invalidateUserSessions(userId) {
  let removed = false;
  for (const [sid, s] of sessions) {
    if (s.userId === userId) { sessions.delete(sid); removed = true; }
  }
  if (removed) saveSessions();
}
