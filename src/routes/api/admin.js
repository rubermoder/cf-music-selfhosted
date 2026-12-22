/** 由 api.js 拆分生成：路由 handler。ctx 由 api-context.js 提供，行为与原内联路由完全一致。 */
import crypto from 'node:crypto';
import { config } from '../../../config.js';
import { APP_VERSION_LABEL } from '../../core/version.js';
import { store, hashPassword, cacheStats, flushAll, dirStats, DEFAULT_CACHE_SETTINGS } from '../../core/store.js';
import { queueStats } from '../../core/downloader.js';
import { availablePlatforms, getHealth, refresh as refreshPlatformHealth } from '../../core/platform-health.js';
import { invalidateUserSessions, json, parseBody, requireAdmin } from './api-context.js';
import { randomAvatarSeed, avatarUrlFor, removeUploadedAvatar } from '../../core/user-avatar.js';

// 音源变更统一入口：写文件/切状态 → 重新探测平台可用性 → 返回最新列表
async function mutateSource(c, action) {
  const { res, sourceManager } = c;
  try {
    const result = action();
    await refreshPlatformHealth(sourceManager);
    return json(res, 200, { ok: true, data: {
      sources: result,
      order: availablePlatforms(),
      health: getHealth(),
      allPlatforms: Object.keys(getHealth()),
    } });
  } catch (err) {
    return json(res, 400, { ok: false, error: err.message });
  }
}

export async function hGetAdminOverview(c) {
  const { req, res } = c;
  const user = requireAdmin(req, res);
  if (!user) return;
  const library = store.getLibrary();
  const entries = Object.values(library);
  const users = Object.values(store.getUsers());
  const playlists = store.getPlaylists();
  const playCount = Object.values(playlists).reduce((n, pl) =>
    n + (pl?.favorite?.length || 0) + Object.values(pl?.lists || {}).reduce((m, list) => m + (list?.length || 0), 0), 0);
  const preview = dirStats(config.paths.preview);
  const download = dirStats(config.paths.download);
  return json(res, 200, { ok: true, data: {
    service: {
      version: APP_VERSION_LABEL,
      node: process.version,
      uptimeSec: Math.floor(process.uptime()),
      port: config.server.port,
      dataDir: config.paths.data,
      musicDir: config.paths.music,
    },
    library: {
      songs: entries.length,
      artists: new Set(entries.map((s) => String(s.artist || '').split(/[、,，/]/)[0].trim()).filter(Boolean)).size,
      albums: new Set(entries.map((s) => String(s.album || '').trim()).filter((a) => a && a !== '—' && a !== '未知专辑')).size,
      withDownload: entries.filter((s) => s.download?.file).length,
      withPreview: entries.filter((s) => s.preview?.file).length,
    },
    users: { total: users.length, admins: users.filter((u) => u.isAdmin).length, playReferences: playCount },
    storage: { preview, download, totalBytes: preview.bytes + download.bytes },
    queue: queueStats(),
    cache: cacheStats(),
  } });
}

export async function hGetAdminUsers(c) {
  const { req, res } = c;
  const user = requireAdmin(req, res);
  if (!user) return;
  const playlists = store.getPlaylists();
  const users = Object.values(store.getUsers()).map((u) => ({
    id: u.id,
    username: u.username,
    avatar: avatarUrlFor(u),
    isAdmin: Boolean(u.isAdmin),
    createdAt: u.createdAt || 0,
    hasSubsonicPass: Boolean(u.subsonicPass),
    playlists: Object.keys(playlists[u.id]?.lists || {}).length + (playlists[u.id]?.favorite?.length ? 1 : 0),
  }));
  return json(res, 200, { ok: true, data: users });
}

export async function hPostAdminUsersCreate(c) {
  const { req, res } = c;
  const user = requireAdmin(req, res);
  if (!user) return;
  const { username, password, isAdmin } = await parseBody(req);
  const name = String(username || '').trim();
  const pass = String(password || '');
  if (!name || pass.length < config.security.passwordMinLength) {
    return json(res, 400, { ok: false, error: `用户名不能为空，密码至少 ${config.security.passwordMinLength} 位` });
  }
  const users = store.getUsers();
  if (Object.values(users).some((u) => u.username === name)) {
    return json(res, 409, { ok: false, error: '用户名已存在' });
  }
  const { salt, hash } = hashPassword(pass);
  const id = 'u-' + crypto.randomUUID().slice(0, 8);
  users[id] = {
    id, username: name, salt, hash, isAdmin: Boolean(isAdmin),
    subsonicPass: crypto.randomBytes(9).toString('base64url').slice(0, 12),
    avatarSeed: randomAvatarSeed(),
    createdAt: Date.now(),
  };
  store.saveUsers(users);
  return json(res, 200, { ok: true, data: { id, username: name, isAdmin: Boolean(isAdmin) } });
}

export async function hPostAdminUsersUpdate(c) {
  const { req, res } = c;
  const actor = requireAdmin(req, res);
  if (!actor) return;
  const body = await parseBody(req);
  const id = String(body.id || '');
  const users = store.getUsers();
  const target = users[id];
  if (!target) return json(res, 404, { ok: false, error: '用户不存在' });

  // 改名：校验非空且不与其他用户重名
  if (body.username !== undefined) {
    const name = String(body.username).trim();
    if (!name) return json(res, 400, { ok: false, error: '用户名不能为空' });
    if (Object.values(users).some((u) => u.id !== id && u.username === name)) {
      return json(res, 409, { ok: false, error: '用户名已存在' });
    }
    target.username = name;
  }
  // 改密码：留空表示不改
  if (body.password !== undefined && String(body.password) !== '') {
    const pass = String(body.password);
    if (pass.length < config.security.passwordMinLength) {
      return json(res, 400, { ok: false, error: `密码至少 ${config.security.passwordMinLength} 位` });
    }
    const { salt, hash } = hashPassword(pass);
    target.salt = salt;
    target.hash = hash;
    delete target.mustChangePassword;
    // 改密码后该用户所有会话失效，需重新登录
    invalidateUserSessions(id);
  }
  // 切换角色：不允许把「最后一个管理员」降级
  if (body.isAdmin !== undefined) {
    const wantAdmin = Boolean(body.isAdmin);
    if (target.isAdmin && !wantAdmin && Object.values(users).filter((u) => u.isAdmin).length <= 1) {
      return json(res, 400, { ok: false, error: '至少保留一名管理员' });
    }
    target.isAdmin = wantAdmin;
  }
  store.saveUsers(users);
  return json(res, 200, { ok: true, data: { id, username: target.username, isAdmin: Boolean(target.isAdmin) } });
}

/** POST /api/admin/users/avatar：管理员为指定用户重新随机 SVG 头像（清除已上传头像，换一个 seed） */
export async function hPostAdminUsersAvatar(c) {
  const { req, res } = c;
  const actor = requireAdmin(req, res);
  if (!actor) return;
  const id = String((await parseBody(req)).id || '');
  const users = store.getUsers();
  const target = users[id];
  if (!target) return json(res, 404, { ok: false, error: '用户不存在' });
  // 换随机头像 = 恢复内置 SVG：删掉可能上传过的图片文件，清掉 avatar 标记，换新 seed 并打版本戳防缓存
  removeUploadedAvatar(id);
  delete target.avatar;
  target.avatarSeed = randomAvatarSeed();
  target.avatarVersion = Date.now();
  store.saveUsers(users);
  return json(res, 200, { ok: true, data: { id, avatar: avatarUrlFor(target) } });
}

export async function hPostAdminUsersDelete(c) {
  const { req, res } = c;
  const actor = requireAdmin(req, res);
  if (!actor) return;
  const id = String((await parseBody(req)).id || '');
  const users = store.getUsers();
  const target = users[id];
  if (!target) return json(res, 404, { ok: false, error: '用户不存在' });
  if (id === actor.id) return json(res, 400, { ok: false, error: '不能删除当前登录的账号' });
  if (target.isAdmin && Object.values(users).filter((u) => u.isAdmin).length <= 1) {
    return json(res, 400, { ok: false, error: '至少保留一名管理员' });
  }
  delete users[id];
  store.saveUsers(users);
  // 清理该用户的歌单与会话
  const playlists = store.getPlaylists();
  if (playlists[id]) { delete playlists[id]; store.savePlaylists(playlists); }
  invalidateUserSessions(id);
  return json(res, 200, { ok: true, data: { id } });
}

export async function hPostAdminPlatformsRefresh(c) {
  const { req, res, sourceManager } = c;
  const user = requireAdmin(req, res);
  if (!user) return;
  await refreshPlatformHealth(sourceManager);
  return json(res, 200, { ok: true, data: { order: availablePlatforms(), health: getHealth() } });
}

export async function hPostAdminCacheFlush(c) {
  const { req, res } = c;
  const user = requireAdmin(req, res);
  if (!user) return;
  return json(res, 200, { ok: true, data: flushAll() });
}

/**
 * 试听缓存管理：查询当前占用/设置/条目列表。
 * 试听缓存是独立于共享曲库的索引，删除它不影响用户下载资产。
 */
export async function hGetAdminPreviewCache(c) {
  const { req, res } = c;
  const user = requireAdmin(req, res);
  if (!user) return;
  const stats = dirStats(config.paths.preview);
  const index = store.getPreviewCache();
  const entries = Object.values(index)
    .sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0))
    .map((e) => ({
      key: e.key, title: e.title, artist: e.artist, album: e.album,
      quality: e.quality || e.preview?.quality || '128k',
      size: e.size || e.preview?.size || 0,
      addedAt: e.addedAt || 0,
    }));
  return json(res, 200, { ok: true, data: {
    settings: { ...DEFAULT_CACHE_SETTINGS, ...(store.getCacheSettings() || {}) },
    stats: { tracks: entries.length, bytes: entries.reduce((n, e) => n + e.size, 0), dirFiles: stats.files, dirBytes: stats.bytes },
    entries,
  } });
}

/** 更新试听缓存容量设置（maxTracks / maxBytes），保存后立即按新上限淘汰 */
export async function hPostAdminPreviewCacheSettings(c) {
  const { req, res } = c;
  const user = requireAdmin(req, res);
  if (!user) return;
  const body = await parseBody(req);
  const cur = { ...DEFAULT_CACHE_SETTINGS, ...(store.getCacheSettings() || {}) };
  if (body.maxTracks !== undefined) {
    const n = Number(body.maxTracks);
    if (!Number.isFinite(n) || n < 1 || n > 1000) return json(res, 400, { ok: false, error: '曲目上限需在 1–1000 之间' });
    cur.maxTracks = Math.floor(n);
  }
  if (body.maxBytes !== undefined) {
    const n = Number(body.maxBytes);
    const min = 10 * 1024 * 1024, max = 10240 * 1024 * 1024; // 10MB – 10GB
    if (!Number.isFinite(n) || n < min || n > max) return json(res, 400, { ok: false, error: '空间上限需在 10MB–10GB 之间' });
    cur.maxBytes = Math.floor(n);
  }
  store.saveCacheSettings(cur);
  const pruned = store.prunePreviewCache();
  return json(res, 200, { ok: true, data: {
    settings: cur,
    pruned: pruned.evicted.length,
    freedBytes: pruned.freedBytes,
    stats: (() => {
      const idx = store.getPreviewCache();
      const list = Object.values(idx);
      return { tracks: list.length, bytes: list.reduce((n, e) => n + Number(e.size || e.preview?.size || 0), 0) };
    })(),
  } });
}

/** 一键清空试听缓存：只删 preview 目录与索引，不动共享曲库 / 下载曲 */
export async function hPostAdminPreviewCacheClear(c) {
  const { req, res } = c;
  const user = requireAdmin(req, res);
  if (!user) return;
  const result = store.clearPreviewCache();
  return json(res, 200, { ok: true, data: result });
}

export async function hGetAdminArtists(c) {
  const { req, res } = c;
  const user = requireAdmin(req, res);
  if (!user) return;
  return json(res, 200, { ok: true, data: Object.values(store.getArtists()) });
}

export async function hGetAdminAlbums(c) {
  const { req, res } = c;
  const user = requireAdmin(req, res);
  if (!user) return;
  return json(res, 200, { ok: true, data: Object.values(store.getAlbums()) });
}

export async function hGetAdminSources(c) {
  const { req, res, sourceManager } = c;
  const user = requireAdmin(req, res);
  if (!user) return;
  return json(res, 200, { ok: true, data: sourceManager.listSources() });
}

export async function hPostAdminSourcesAdd(c) {
  const { req, res, sourceManager } = c;
  const user = requireAdmin(req, res);
  if (!user) return;
  const { name, code } = await parseBody(req);
  return mutateSource(c, () => sourceManager.addSource(name, code));
}

export async function hPostAdminSourcesDelete(c) {
  const { req, res, sourceManager } = c;
  const user = requireAdmin(req, res);
  if (!user) return;
  const { name } = await parseBody(req);
  return mutateSource(c, () => sourceManager.deleteSource(name));
}

export async function hPostAdminSourcesToggle(c) {
  const { req, res, sourceManager } = c;
  const user = requireAdmin(req, res);
  if (!user) return;
  const { name, enabled } = await parseBody(req);
  return mutateSource(c, () => sourceManager.setEnabled(name, enabled));
}
