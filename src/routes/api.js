/**
 * HTTP API 路由分发（薄层）
 * 所有接口返回 JSON，统一 { ok, data, error } 结构。
 * 路由表按 `METHOD /path` 声明，新增接口只需在 ROUTES 里加一行；
 * handler 按域拆分在 ./api/*.js，共享 helper 在 ./api/api-context.js。
 */
import { json, BODY_TOO_LARGE } from './api/api-context.js';
import { hGetHealth, hGetMe, hGetPlatforms, hPostLogin, hPostLogout, hPostRegister, hPostSubsonicReset, hGetAvatar, hPostAvatar, hDeleteAvatar, hPostAccountPassword } from './api/auth.js';
import { hGetSiteConfig, hPostSiteConfig } from './api/site.js';
import { hGetBiliAudio, hGetBiliDetail, hGetLibrary, hGetLibraryStats, hGetLibraryView, hGetPreviewCache, hGetQueue, hGetUrl, hPostLibraryAdd, hPostLibraryDelete } from './api/library.js';
import { hGetAlbumDetail, hGetAlbumSearch, hGetArtistAvatar, hGetArtistAvatarSvg, hGetArtistCatalog, hGetArtistDetail, hGetComment, hGetCover, hGetDiscover, hGetLyric, hGetOnlineArtists, hGetOnlineDiscover, hGetOnlinePlaylist, hGetPlaylistSearch, hGetQualities, hGetSearch, hPostLyricTweak } from './api/content.js';
import { hGetPlaylist, hGetPlaylistCover, hPostPlaylistAdd, hPostPlaylistAddbatch, hPostPlaylistCover, hPostPlaylistCreate, hPostPlaylistRemove, hPostPlaylistCollectOnline, hPostPlaylistUncollectOnline, hPostPlaylistImportPreview, hPostPlaylistImport } from './api/playlist.js';
import { hGetLocalSummary, hPostLocalRefresh, hPostLocalRefreshCancel, hPutLocalMounts, hGetLocalConnection, hPutLocalConnection, hPostLocalConnectionTest, hGetLocalBrowse, hPostLocalWarmCovers, hPostLocalWarmAvatars, hPostLocalWarmMissingCovers, hGetLocalTracks, hGetLocalUrl, hGetLocalStream, hGetLocalCover, hGetLocalAlbumCover } from './api/local.js';
import { hGetAdminAlbums, hGetAdminArtists, hGetAdminOverview, hGetAdminPreviewCache, hGetAdminSources, hGetAdminUsers, hPostAdminCacheFlush, hPostAdminPlatformsRefresh, hPostAdminPreviewCacheClear, hPostAdminPreviewCacheSettings, hPostAdminSourcesAdd, hPostAdminSourcesDelete, hPostAdminSourcesToggle, hPostAdminUsersCreate, hPostAdminUsersDelete, hPostAdminUsersUpdate, hPostAdminUsersAvatar } from './api/admin.js';
/**
 * 路由表：`METHOD /path` → handler。
 * 未命中的路径一律 404；方法不匹配（同一路径换 method）同样 404。
 */
const ROUTES = new Map([

  // ---- 认证 / 会话 / 站点配置 ----
  ['GET /api/health', hGetHealth],
  ['GET /api/site-config', hGetSiteConfig],
  ['POST /api/site-config', hPostSiteConfig],
  ['GET /api/platforms', hGetPlatforms],
  ['POST /api/register', hPostRegister],
  ['POST /api/login', hPostLogin],
  ['POST /api/logout', hPostLogout],
  ['GET /api/me', hGetMe],
  ['POST /api/subsonic/reset', hPostSubsonicReset],
  ['POST /api/account/password', hPostAccountPassword],
  ['GET /api/avatar', hGetAvatar],
  ['POST /api/avatar', hPostAvatar],
  ['DELETE /api/avatar', hDeleteAvatar],

  // ---- 曲库 / 播放地址 / 歌单 ----
  ['GET /api/queue', hGetQueue],
  ['GET /api/preview-cache', hGetPreviewCache],

  // ---- 内容与发现（搜索 / 封面 / 歌词 / 评论 / 在线推荐） ----
  ['GET /api/lyric', hGetLyric],
  ['POST /api/lyric/tweak', hPostLyricTweak],
  ['GET /api/comment', hGetComment],
  ['GET /api/cover', hGetCover],
  ['GET /api/artist/avatar', hGetArtistAvatar],
  ['GET /api/artist/avatar-svg', hGetArtistAvatarSvg],
  ['GET /api/search', hGetSearch],
  ['GET /api/qualities', hGetQualities],
  ['GET /api/album/search', hGetAlbumSearch],
  ['GET /api/album/detail', hGetAlbumDetail],
  ['GET /api/artist/detail', hGetArtistDetail],
  ['GET /api/artist/catalog', hGetArtistCatalog],
  ['GET /api/discover', hGetDiscover],
  ['GET /api/playlist/search', hGetPlaylistSearch],
  ['GET /api/online/discover', hGetOnlineDiscover],
  ['GET /api/online/artists', hGetOnlineArtists],
  ['GET /api/online/playlist', hGetOnlinePlaylist],

  // ---- 本地曲库（CD2 只读索引） ----
  ['GET /api/local/summary', hGetLocalSummary],
  ['POST /api/local/refresh', hPostLocalRefresh],
  ['POST /api/local/refresh/cancel', hPostLocalRefreshCancel],
  ['PUT /api/local/mounts', hPutLocalMounts],
  ['GET /api/local/connection', hGetLocalConnection],
  ['PUT /api/local/connection', hPutLocalConnection],
  ['POST /api/local/connection/test', hPostLocalConnectionTest],
  ['GET /api/local/browse', hGetLocalBrowse],
  ['POST /api/local/warm-avatars', hPostLocalWarmAvatars],
  ['POST /api/local/warm-covers', hPostLocalWarmCovers],
  ['POST /api/local/warm-missing-covers', hPostLocalWarmMissingCovers],
  ['GET /api/local/tracks', hGetLocalTracks],
  ['GET /api/local/url', hGetLocalUrl],
  ['GET /api/local/stream', hGetLocalStream],
  ['GET /api/local/cover', hGetLocalCover],
  ['GET /api/local/album-cover', hGetLocalAlbumCover],
  ['GET /api/library', hGetLibrary],
  ['GET /api/library/stats', hGetLibraryStats],
  ['GET /api/library/view', hGetLibraryView],
  ['GET /api/url', hGetUrl],
  ['GET /api/bili/detail', hGetBiliDetail],
  ['GET /api/bili/audio', hGetBiliAudio],
  ['POST /api/library/add', hPostLibraryAdd],
  ['POST /api/library/delete', hPostLibraryDelete],
  ['GET /api/playlist', hGetPlaylist],
  ['GET /api/playlist/cover', hGetPlaylistCover],
  ['POST /api/playlist/cover', hPostPlaylistCover],
  ['POST /api/playlist/create', hPostPlaylistCreate],
  ['POST /api/playlist/add', hPostPlaylistAdd],
  ['POST /api/playlist/add-batch', hPostPlaylistAddbatch],
  ['POST /api/playlist/remove', hPostPlaylistRemove],
  ['POST /api/playlist/collect-online', hPostPlaylistCollectOnline],
  ['POST /api/playlist/uncollect-online', hPostPlaylistUncollectOnline],
  ['POST /api/playlist/import/preview', hPostPlaylistImportPreview],
  ['POST /api/playlist/import', hPostPlaylistImport],

  // ---- 管理端（全部需要 isAdmin） ----
  ['GET /api/admin/overview', hGetAdminOverview],
  ['GET /api/admin/users', hGetAdminUsers],
  ['POST /api/admin/users/create', hPostAdminUsersCreate],
  ['POST /api/admin/users/update', hPostAdminUsersUpdate],
  ['POST /api/admin/users/avatar', hPostAdminUsersAvatar],
  ['POST /api/admin/users/delete', hPostAdminUsersDelete],
  ['POST /api/admin/platforms/refresh', hPostAdminPlatformsRefresh],
  ['POST /api/admin/cache/flush', hPostAdminCacheFlush],
  ['GET /api/admin/preview-cache', hGetAdminPreviewCache],
  ['POST /api/admin/preview-cache/settings', hPostAdminPreviewCacheSettings],
  ['POST /api/admin/preview-cache/clear', hPostAdminPreviewCacheClear],
  ['GET /api/admin/artists', hGetAdminArtists],
  ['GET /api/admin/albums', hGetAdminAlbums],
  ['GET /api/admin/sources', hGetAdminSources],
  ['POST /api/admin/sources/add', hPostAdminSourcesAdd],
  ['POST /api/admin/sources/delete', hPostAdminSourcesDelete],
  ['POST /api/admin/sources/toggle', hPostAdminSourcesToggle],
]);

/**
 * 路由分发
 * @param sourceManager 音源管理器，提供 getMusicUrl(platform, songId, quality)
 */
export async function handleRequest(req, res, sourceManager) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const { pathname } = url;
  const method = req.method;
  const handler = ROUTES.get(`${method} ${pathname}`);
  if (!handler) return json(res, 404, { ok: false, error: '接口不存在' });

  // ctx 只放「请求相关」字段；json / parseBody / requireUser 等 helper 由各 handler 文件自行 import，单一来源
  const c = { req, res, url, pathname, method, sourceManager };
  try {
    return await handler(c);
  } catch (err) {
    if (err?.[BODY_TOO_LARGE]) return json(res, 413, { ok: false, error: '请求体过大（上限 4MB）' });
    console.error('[api] 未捕获错误', err);
    return json(res, 500, { ok: false, error: err.message });
  }
}
