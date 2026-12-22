/** 本地曲库（CD2 只读索引）：状态、查询、播放地址、封面与手动刷新 */
import {
  loadSettings,
  getLocalStats,
  getRefreshState,
  refreshLocalIndex,
  cancelLocalRefresh,
  reloadIndex,
  getMounts,
  saveMounts,
  getLocalConnection,
  saveLocalConnection,
  testLocalConnection,
  browseDirectories,
  queryLocalTracks,
  localTrackByKey,
  staticUrlForTrack,
  qualityOfExt,
  getLocalCoverImage,
  warmLocalCovers,
  getCoverWarmState,
} from '../../core/local-library.js';
import { store } from '../../core/store.js';
import { warmArtistAvatars, getAvatarWarmState } from '../../core/artist-avatar.js';
import { getLocalAlbumCoverImage, getLocalAlbumCoverStats, warmMissingAlbumCovers, getAlbumCoverWarmState } from '../../core/local-album-cover.js';
import { json, parseBody, requireUser, requireAdmin } from './api-context.js';
import { needsTranscode, streamTranscode } from '../../core/transcode.js';

/** 状态摘要：索引 meta + 去重计数 + 刷新进度（不含 WebDAV 凭据） */
export async function hGetLocalSummary(c) {
  const { req, res } = c;
  if (!requireUser(req, res)) return;
  const settings = loadSettings();
  const index = getLocalStats();
  return json(res, 200, {
    ok: true,
    data: {
      enabled: settings.enabled,
      hasCredentials: Boolean(settings.davUser || settings.davPass),
      legacyMode: settings.legacyMode,
      // 顶层 mounts 带各目录曲目数（来自索引 meta），供后台「挂载目录」卡片显示
      mounts: index.mounts.length ? index.mounts : getMounts(),
      index,
      refresh: getRefreshState(),
      coverWarm: getCoverWarmState(),
      avatarWarm: getAvatarWarmState(),
      albumCoverAuto: getLocalAlbumCoverStats(),
      albumCoverWarm: getAlbumCoverWarmState(),
    },
  });
}

/** 手动刷新索引（管理员）。默认后台执行，立即返回 202；?wait=1 时同步等待完成（供测试/CLI 用） */
export async function hPostLocalRefresh(c) {
  const { req, res, url } = c;
  const user = requireAdmin(req, res);
  if (!user) return;
  const settings = loadSettings();
  if (!settings.enabled) return json(res, 400, { ok: false, error: '本地曲库已禁用' });
  const state = getRefreshState();
  if (state.running) return json(res, 202, { ok: true, data: state });
  const body = await parseBody(req);
  const mountIds = Array.isArray(body.mountIds) && body.mountIds.length
    ? body.mountIds.map(String)
    : (body.mountId ? [String(body.mountId)] : null);
  const wait = url.searchParams.get('wait') === '1' || body.wait === true;
  if (wait) {
    const result = await refreshLocalIndex({ mountIds });
    // 中止时索引文件没变，不需要让前端曲库缓存失效
    if (result.cancelled) return json(res, 200, { ok: true, data: result });
    store.bumpLibraryVersion();
    if (result.error) return json(res, 502, { ok: false, error: result.error, data: result });
    return json(res, 200, { ok: true, data: result });
  }
  refreshLocalIndex({ mountIds }).then(() => {
    const s = getRefreshState();
    if (s.cancelled) {
      console.log(`[local] 刷新${mountIds ? `目录 ${mountIds.join(',')} ` : ''}已中止，原索引保持不变`);
      return;
    }
    store.bumpLibraryVersion();
    console.log(`[local] 刷新${mountIds ? `目录 ${mountIds.join(',')} ` : ''}${s.error ? `失败：${s.error}` : `完成：${s.result?.counts?.tracks ?? 0} 首`}`);
  });
  return json(res, 202, { ok: true, data: getRefreshState() });
}

/** 中止正在进行的索引扫描（管理员）：旧索引原样保留，不触发曲库缓存失效 */
export async function hPostLocalRefreshCancel(c) {
  const { req, res } = c;
  const user = requireAdmin(req, res);
  if (!user) return;
  const state = getRefreshState();
  if (!state.running) return json(res, 200, { ok: true, data: state });
  const data = cancelLocalRefresh();
  console.log(`[local] 收到中止扫描请求${data.mountIds?.length ? `（目录 ${data.mountIds.join(',')}）` : ''}`);
  return json(res, 202, { ok: true, data });
}

/**
 * 挂载目录管理（管理员）：一次提交完整 mounts[] 列表（新增/删除/改名/改 davRoot/启停都走这里）。
 * body = { mounts: [{ id?, name, davRoot, enabled }] }。原子写回 data/local-library.json，
 * 保留凭据与其它字段不动。返回新的公开 mounts 列表（不含凭据）。
 * 关闭目录立即从合并视图移除（reloadIndex 清缓存），索引数据不删；开启即恢复。
 */
export async function hPutLocalMounts(c) {
  const { req, res } = c;
  const user = requireAdmin(req, res);
  if (!user) return;
  const body = await parseBody(req);
  if (!Array.isArray(body.mounts)) return json(res, 400, { ok: false, error: 'mounts 必须是数组' });
  // 校验：davRoot 必填、id 唯一、数量上限
  const list = body.mounts.slice(0, 50).map((m) => ({
    id: String(m.id || ''),
    name: String(m.name || '').trim(),
    davRoot: String(m.davRoot || '').replace(/^\/+|\/+$/g, ''),
    enabled: m.enabled !== false,
  }));
  if (list.some((m) => !m.davRoot)) return json(res, 400, { ok: false, error: '每个目录都要填 davRoot（CD2 虚拟根路径）' });
  const ids = new Set(list.map((m) => m.id || m.davRoot));
  if (ids.size !== list.length) return json(res, 400, { ok: false, error: '目录 id 重复' });
  let saved;
  try {
    saved = saveMounts(list);
  } catch (err) {
    return json(res, 500, { ok: false, error: `保存配置失败：${err.message}` });
  }
  // 开关变化要立刻反映到合并视图与统计（缓存失效），但不动索引文件
  reloadIndex();
  store.bumpLibraryVersion();
  // 防呆（提交后校验兜底）：逐个 PROPFIND 验证 davRoot 可达，返回警告让前端提示，不阻断保存。
  const warnings = [];
  for (const m of list) {
    const probe = await browseDirectories(m.davRoot);
    if (probe.error) warnings.push({ id: m.id, name: m.name, reason: probe.error });
  }
  return json(res, 200, { ok: true, data: { mounts: saved, legacyMode: false, warnings } });
}

/** WebDAV 连接配置（管理员）：只读公开字段，密码永不回传 */
export async function hGetLocalConnection(c) {
  const { req, res } = c;
  if (!requireAdmin(req, res)) return;
  return json(res, 200, { ok: true, data: getLocalConnection() });
}

/** 保存 WebDAV 连接配置（管理员）：davPass 留空 = 保持原密码 */
export async function hPutLocalConnection(c) {
  const { req, res } = c;
  if (!requireAdmin(req, res)) return;
  const body = await parseBody(req);
  try {
    const data = saveLocalConnection({
      baseUrl: body.baseUrl,
      davUser: body.davUser,
      davPass: body.davPass,
      concurrency: body.concurrency,
      timeoutMs: body.timeoutMs,
    });
    reloadIndex();
    return json(res, 200, { ok: true, data });
  } catch (err) {
    return json(res, 500, { ok: false, error: `保存连接配置失败：${err.message}` });
  }
}

/** 连接测试（管理员）：用表单当前值 PROPFIND 根目录，不落盘、不回显密码 */
export async function hPostLocalConnectionTest(c) {
  const { req, res } = c;
  if (!requireAdmin(req, res)) return;
  const body = await parseBody(req);
  const result = await testLocalConnection({
    baseUrl: body.baseUrl, davUser: body.davUser, davPass: body.davPass,
  });
  return json(res, 200, { ok: true, data: result });
}

/**
 * 目录浏览（防呆）：管理员专用，供「添加/编辑挂载目录」弹窗的逐级点选器用。
 * GET /api/local/browse?path=   path 为空表示从 CD2 虚拟根开始。
 * 只返回子目录名与完整路径，不含文件、不含凭据。
 */
export async function hGetLocalBrowse(c) {
  const { req, res, url } = c;
  if (!requireAdmin(req, res)) return;
  const rel = String(url.searchParams.get('path') || '');
  const result = await browseDirectories(rel);
  return json(res, 200, { ok: !result.error, data: result, ...(result.error ? { error: result.error } : {}) });
}

/** 查询本地曲库（关键词 / 歌手 / 专辑 / 流派 + 分页） */
export async function hGetLocalTracks(c) {
  const { req, res, url } = c;
  if (!requireUser(req, res)) return;
  const p = url.searchParams;
  const data = queryLocalTracks({
    q: p.get('q') || '',
    artist: p.get('artist') || '',
    album: p.get('album') || '',
    genre: p.get('genre') || '',
    offset: p.get('offset') || 0,
    limit: p.get('limit') || 50,
  });
  return json(res, 200, { ok: true, data });
}

/** 本地曲目播放地址：原生格式返回 CD2 /static 直链；不支持的格式改走服务端转码流 */
export async function hGetLocalUrl(c) {
  const { req, res, url } = c;
  if (!requireUser(req, res)) return;
  const key = url.searchParams.get('key') || '';
  const songId = url.searchParams.get('songId') || '';
  const track = localTrackByKey(key || songId);
  if (!track) return json(res, 404, { ok: false, error: '本地曲库中没有这首歌' });
  const transcoded = needsTranscode(track.ext);
  return json(res, 200, {
    ok: true,
    data: {
      url: transcoded
        ? `/api/local/stream?key=${encodeURIComponent(track.key || `local:${track.songId}`)}`
        : staticUrlForTrack(track),
      quality: transcoded ? 'flac' : qualityOfExt(track.ext),
      platform: 'local',
      songId: String(track.songId),
    },
  });
}

/**
 * 播放跳转：
 * - 浏览器原生支持的格式 → 302 到 CD2 /static 直链（支持 Range）
 * - APE/WMA/DSF 等 → ffmpeg 转 FLAC 边转边播 + 落缓存（见 core/transcode.js）
 */
export async function hGetLocalStream(c) {
  const { req, res, url } = c;
  if (!requireUser(req, res)) return;
  const track = localTrackByKey(url.searchParams.get('key') || '');
  if (!track) return json(res, 404, { ok: false, error: '本地曲库中没有这首歌' });
  if (needsTranscode(track.ext)) {
    const source = staticUrlForTrack(track);
    if (!source) return json(res, 502, { ok: false, error: '本地文件路径不可用' });
    return await streamTranscode(req, res, track, source);
  }
  res.writeHead(302, {
    Location: staticUrlForTrack(track),
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
  });
  res.end();
}

/**
 * 专辑封面：优先读 NAS 本地磁盘缓存（data/media-cache/local-covers/），
 * 未命中才从 CD2 拉一次整图并落盘；返回图片字节而不是 302，
 * 这样浏览器/客户端二次访问不再碰云盘，也不暴露 CD2 内网地址。
 */
export async function hGetLocalCover(c) {
  const { req, res, url } = c;
  if (!requireUser(req, res)) return;
  const track = localTrackByKey(url.searchParams.get('key') || '');
  const img = await getLocalCoverImage(track);
  if (!img) { res.writeHead(404); return res.end(); }
  res.writeHead(200, {
    'Content-Type': img.type,
    'Content-Length': img.body.length,
    'Cache-Control': 'public, max-age=604800',
    'Access-Control-Allow-Origin': '*',
  });
  res.end(img.body);
}

/**
 * 缺封面专辑的在线补图：前台页面检测到专辑没有封面时按需请求。
 * 严格按「歌手 + 专辑名」匹配在线封面，图片字节落到 NAS music/covers/，
 * 之后同一专辑永远本地直出（不再请求外网）；查不到返回 404 且不缓存。
 * ?refresh=1 强制重新匹配（仅管理员，排障用）。
 */
export async function hGetLocalAlbumCover(c) {
  const { req, res, url } = c;
  if (!requireUser(req, res)) return;
  const artist = url.searchParams.get('artist') || '';
  const album = url.searchParams.get('album') || '';
  if (!album) { res.writeHead(400); return res.end(); }
  let refresh = false;
  if (url.searchParams.get('refresh') === '1') {
    if (!requireAdmin(req, res)) return;
    refresh = true;
  }
  const img = await getLocalAlbumCoverImage({ artist, album, refresh });
  if (!img?.body) {
    // 确认查不到（miss）带信号头，前端据此即时移除假专辑卡片；网络抖动（error）不带，卡片保留下次重试。
    res.writeHead(404, {
      'Cache-Control': 'no-store',
      ...(img?.from === 'miss' ? { 'X-CFM-Cover-Miss': '1' } : {}),
    });
    return res.end();
  }
  res.writeHead(200, {
    'Content-Type': img.type,
    'Content-Length': img.body.length,
    'Cache-Control': 'public, max-age=604800',
    'Access-Control-Allow-Origin': '*',
  });
  res.end(img.body);
}

/** 预热本地专辑封面缓存（管理员）：后台把每张专辑封面落盘到 NAS；?limit=N 可只处理前 N 张 */
export async function hPostLocalWarmCovers(c) {
  const { req, res, url } = c;
  const user = requireAdmin(req, res);
  if (!user) return;
  const state = getCoverWarmState();
  if (state.running) return json(res, 202, { ok: true, data: state });
  const limit = parseInt(url.searchParams.get('limit') || '0', 10) || 0;
  const wait = url.searchParams.get('wait') === '1';
  if (wait) {
    const result = await warmLocalCovers({ limit });
    return json(res, 200, { ok: true, data: result });
  }
  warmLocalCovers({ limit }).then((s) => {
    console.log(`[local] 封面预热完成：新缓存 ${s.ok}，已命中 ${s.skipped}，失败 ${s.failed}`);
  });
  return json(res, 202, { ok: true, data: getCoverWarmState() });
}

/** 预热歌手头像缓存（管理员）：解析并下载曲库歌手头像到 NAS 本地磁盘；?limit=N 可只处理前 N 位 */
export async function hPostLocalWarmAvatars(c) {
  const { req, res, url } = c;
  const user = requireAdmin(req, res);
  if (!user) return;
  const state = getAvatarWarmState();
  if (state.running) return json(res, 202, { ok: true, data: state });
  const limit = parseInt(url.searchParams.get('limit') || '0', 10) || 0;
  const wait = url.searchParams.get('wait') === '1';
  if (wait) {
    const result = await warmArtistAvatars({ limit });
    return json(res, 200, { ok: true, data: result });
  }
  warmArtistAvatars({ limit }).then((s) => {
    console.log(`[local] 歌手头像预热完成：新缓存 ${s.ok}，已命中 ${s.skipped}，未找到/失败 ${s.failed}`);
  });
  return json(res, 202, { ok: true, data: getAvatarWarmState() });
}

/**
 * 补齐「目录里没有 cover.jpg」的专辑封面（管理员）：后台逐张按「歌手 + 专辑名」严格匹配在线封面并落 NAS。
 * ?limit=N 只处理前 N 张；?refresh=1 忽略 24h 负缓存重新匹配（平台补录专辑后用）；?wait=1 同步等待完成。
 */
export async function hPostLocalWarmMissingCovers(c) {
  const { req, res, url } = c;
  const user = requireAdmin(req, res);
  if (!user) return;
  const state = getAlbumCoverWarmState();
  if (state.running) return json(res, 202, { ok: true, data: state });
  const limit = parseInt(url.searchParams.get('limit') || '0', 10) || 0;
  const refresh = url.searchParams.get('refresh') === '1';
  const wait = url.searchParams.get('wait') === '1';
  if (wait) {
    const result = await warmMissingAlbumCovers({ limit, refresh });
    return json(res, 200, { ok: true, data: result });
  }
  warmMissingAlbumCovers({ limit, refresh }).then((s) => {
    console.log(`[local] 缺封面专辑补图完成：新补 ${s.ok}，已命中 ${s.skipped}，查不到 ${s.missed}，失败 ${s.failed}`);
  });
  return json(res, 202, { ok: true, data: getAlbumCoverWarmState() });
}
