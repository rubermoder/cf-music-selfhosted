/** 由 api.js 拆分生成：路由 handler。ctx 由 api-context.js 提供，行为与原内联路由完全一致。 */
import crypto from 'node:crypto';
import { config } from '../../../config.js';
import { APP_VERSION } from '../../core/version.js';
import { store, hashPassword, verifyPassword } from '../../core/store.js';
import { availablePlatforms, getHealth } from '../../core/platform-health.js';
import { createSession, currentUser, deleteSession, invalidateUserSessions, json, parseBody, requireUser, sessionIdFrom, touchSession } from './api-context.js';
import { buildAvatarSvg, randomAvatarSeed, avatarUrlFor, saveUploadedAvatar, readUploadedAvatar, removeUploadedAvatar } from '../../core/user-avatar.js';

export async function hGetHealth(c) {
  const { res } = c;
  return json(res, 200, { ok: true, data: { status: 'running', version: APP_VERSION } });
}

export async function hGetPlatforms(c) {
  const { req, res } = c;
  if (!requireUser(req, res)) return;
  const health = getHealth();
  return json(res, 200, { ok: true, data: {
    order: availablePlatforms(),          // 仅可用平台，供入口/下拉优先排序
    health,                                // 全部激活平台的状态 + 来源音源
    allPlatforms: Object.keys(health),     // 激活平台全集，供管理后台展示
  } });
}

export async function hPostRegister(c) {
  const { req, res } = c;
  const { username, password } = await parseBody(req);
  if (!username || !password || password.length < config.security.passwordMinLength) {
    return json(res, 400, { ok: false, error: '用户名或密码不合法（密码至少6位）' });
  }
  const users = store.getUsers();
  if (Object.values(users).some((u) => u.username === username)) {
    return json(res, 409, { ok: false, error: '用户名已存在' });
  }
  const { salt, hash } = hashPassword(password);
  const id = 'u-' + crypto.randomUUID().slice(0, 8);
  const subsonicPass = crypto.randomBytes(9).toString('base64url').slice(0, 12);
  users[id] = { id, username, salt, hash, subsonicPass, avatarSeed: randomAvatarSeed(), isAdmin: false, createdAt: Date.now() };
  store.saveUsers(users);
  const sid = createSession(id);
  return json(res, 200, { ok: true, data: { userId: id, username, subsonicPass, avatar: avatarUrlFor(users[id]), sessionId: sid } }, sid);
}

export async function hPostLogin(c) {
  const { req, res } = c;
  const { username, password } = await parseBody(req);
  const users = store.getUsers();
  const user = Object.values(users).find((u) => u.username === username);
  if (!user || !verifyPassword(password, user.salt, user.hash)) {
    return json(res, 401, { ok: false, error: '用户名或密码错误' });
  }
  const sid = createSession(user.id);
  return json(res, 200, {
    ok: true,
    data: {
      userId: user.id, username: user.username, isAdmin: user.isAdmin, subsonicPass: user.subsonicPass,
      avatar: avatarUrlFor(user), mustChangePassword: Boolean(user.mustChangePassword), sessionId: sid,
    },
  }, sid);
}

export async function hPostLogout(c) {
  const { req, res } = c;
  const sid = sessionIdFrom(req);
  deleteSession(sid);
  return json(res, 200, { ok: true });
}

export async function hGetMe(c) {
  const { req, res } = c;
  const user = currentUser(req);
  if (!user) return json(res, 200, { ok: true, data: null });
  // 前端每次启动都会请求 /api/me：借此滑动续期并刷新 Cookie，用户只要常在用就一直免登录
  const sid = sessionIdFrom(req);
  const refreshed = touchSession(sid);
  return json(res, 200, {
    ok: true,
    data: {
      userId: user.id, username: user.username, isAdmin: user.isAdmin,
      subsonicPass: user.subsonicPass, avatar: avatarUrlFor(user),
      mustChangePassword: Boolean(user.mustChangePassword),
    },
  }, refreshed ? sid : undefined);
}

/**
 * POST /api/account/password：已登录用户自助改密（校验当前密码）。
 * 强制改密（mustChangePassword）状态下唯一放行的业务接口之一（另两个是 /api/me、/api/logout）。
 * 成功后清除强制改密标记、让该用户其它会话全部失效，并给当前设备签发新会话（不掉登录）。
 */
export async function hPostAccountPassword(c) {
  const { req, res } = c;
  const user = currentUser(req);
  if (!user) return json(res, 401, { ok: false, error: '未登录' });
  const body = await parseBody(req);
  const currentPassword = String(body.currentPassword ?? '');
  const newPassword = String(body.newPassword ?? '');
  if (!verifyPassword(currentPassword, user.salt, user.hash)) {
    return json(res, 400, { ok: false, error: '当前密码不正确' });
  }
  if (newPassword.length < config.security.passwordMinLength) {
    return json(res, 400, { ok: false, error: `新密码至少 ${config.security.passwordMinLength} 位` });
  }
  if (newPassword === currentPassword) {
    return json(res, 400, { ok: false, error: '新密码不能与当前密码相同' });
  }
  const users = store.getUsers();
  const target = users[user.id];
  const { salt, hash } = hashPassword(newPassword);
  target.salt = salt;
  target.hash = hash;
  delete target.mustChangePassword;
  store.saveUsers(users);
  invalidateUserSessions(user.id);
  const sid = createSession(user.id);
  return json(res, 200, { ok: true, data: { changed: true } }, sid);
}

export async function hPostSubsonicReset(c) {
  const { req, res } = c;
  const user = requireUser(req, res);
  if (!user) return;
  const users = store.getUsers();
  users[user.id].subsonicPass = crypto.randomBytes(9).toString('base64url').slice(0, 12);
  store.saveUsers(users);
  return json(res, 200, { ok: true, data: { subsonicPass: users[user.id].subsonicPass } });
}

/** GET /api/avatar?id=<userId>：上传过头像返回图片，否则返回按种子生成的随机 SVG */
export async function hGetAvatar(c) {
  const { res, url } = c;
  const id = String(url.searchParams.get('id') || '');
  const users = store.getUsers();
  const user = users[id];
  if (!user) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('avatar not found');
  }
  const uploaded = readUploadedAvatar(user);
  if (uploaded) {
    res.writeHead(200, {
      'Content-Type': uploaded.type,
      'Content-Length': uploaded.data.length,
      'Cache-Control': 'public, max-age=604800',
    });
    return res.end(uploaded.data);
  }
  // 兜底：老账号若还没 seed（比如刚写完 users.json 的服务尚未重启），现场补一个
  if (!Number.isInteger(user.avatarSeed)) {
    user.avatarSeed = randomAvatarSeed();
    store.saveUsers(users);
  }
  const svg = buildAvatarSvg(user.avatarSeed);
  res.writeHead(200, {
    'Content-Type': 'image/svg+xml; charset=utf-8',
    'Content-Length': Buffer.byteLength(svg),
    'Cache-Control': 'public, max-age=604800',
  });
  return res.end(svg);
}

/** POST /api/avatar：上传当前用户头像（JSON { dataUrl }，前端已裁成 256×256 方形 PNG） */
export async function hPostAvatar(c) {
  const { req, res } = c;
  const user = requireUser(req, res);
  if (!user) return;
  const body = await parseBody(req);
  const dataUrl = String(body?.dataUrl || '');
  const m = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl);
  if (!m) return json(res, 400, { ok: false, error: '仅支持 PNG / JPEG / WebP 图片' });
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length < 32) return json(res, 400, { ok: false, error: '图片内容无效' });
  if (buf.length > 2 * 1024 * 1024) return json(res, 400, { ok: false, error: '头像文件过大（最大 2MB）' });
  if (!saveUploadedAvatar(user.id, m[1], buf)) return json(res, 500, { ok: false, error: '头像保存失败' });
  const users = store.getUsers();
  users[user.id].avatar = m[1];
  users[user.id].avatarVersion = Date.now();
  store.saveUsers(users);
  return json(res, 200, { ok: true, data: { url: avatarUrlFor(users[user.id]) } });
}

/** DELETE /api/avatar：删除上传头像，恢复默认随机 SVG */
export async function hDeleteAvatar(c) {
  const { req, res } = c;
  const user = requireUser(req, res);
  if (!user) return;
  removeUploadedAvatar(user.id);
  const users = store.getUsers();
  delete users[user.id].avatar;
  users[user.id].avatarVersion = Date.now();
  store.saveUsers(users);
  return json(res, 200, { ok: true, data: { url: avatarUrlFor(users[user.id]) } });
}
