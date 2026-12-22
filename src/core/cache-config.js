/**
 * 缓存 / 落盘 / 会话的 TTL 与容量常量（零项目内依赖的叶子模块，单一数据源）。
 * 各模块只 import 不复制：改 TTL 只改这里一处；新增缓存必须同步 docs/缓存分层治理.md 台账。
 */
const MIN = 60 * 1000;
const HOUR = 60 * MIN;

/** 平台可用性探测结果（platform-health.js） */
export const PLATFORM_HEALTH_TTL_MS = 30 * MIN;

/** 查询级内存缓存：专辑搜索 / 歌单搜索共用（query-cache.js） */
export const QUERY_CACHE_TTL_MS = 10 * MIN;
export const QUERY_CACHE_MAX = 200;

/** 歌手详情（artist-detail.js） */
export const ARTIST_DETAIL_TTL_MS = 30 * MIN;
export const ARTIST_DETAIL_MAX = 300;

/** 在线发现（online-discover.js） */
export const ONLINE_DISCOVER_TTL_MS = 30 * MIN;

/** 评论（comments.js） */
export const COMMENTS_TTL_MS = 5 * MIN;

/** 歌单歌曲跨平台自动补源判定（auto-source.js） */
export const AUTO_SOURCE_TTL_MS = 10 * MIN;

/** 封面 / 头像内存缓存（cover-proxy.js；磁盘缓存不主动失效） */
export const COVER_PROXY_TTL_MS = 10 * MIN;

/** 歌手头像元数据（artist-avatar.js） */
export const ARTIST_AVATAR_TTL_MS = 24 * HOUR;

/** 缺封面专辑补图（local-album-cover.js）：命中内存 / 确认查不到（内存 & 落盘负缓存） */
export const LOCAL_ALBUM_COVER_TTL_MS = 24 * HOUR;
export const LOCAL_ALBUM_COVER_NEG_MEM_TTL_MS = 30 * MIN;
export const LOCAL_ALBUM_COVER_NEG_DISK_TTL_MS = 24 * HOUR;

/** 封面补齐负缓存（cover-backfill.js） */
export const COVER_BACKFILL_NEGATIVE_TTL_MS = 10 * MIN;

/** 在线歌词内存缓存（search.js） */
export const LYRIC_MEM_TTL_MS = 30 * MIN;

/** 会话：过期清理定时器间隔（api-context.js） */
export const SESSION_PRUNE_INTERVAL_MS = HOUR;

/** JSON 持久化缓存：写后 debounce / 定时兜底 flush（store.js） */
export const STORE_FLUSH_DEBOUNCE_MS = 200;
export const STORE_FLUSH_INTERVAL_MS = 10 * 1000;

/** 试听缓存默认容量：50 首 / 200 MB，任一超限即淘汰最旧（store.js，后台可调） */
export const PREVIEW_MAX_TRACKS = 50;
export const PREVIEW_MAX_BYTES = 200 * 1024 * 1024;

/** 转码缓存容量：24 文件 / 600 MB，按 mtime 裁剪（transcode.js） */
export const TRANSCODE_MAX_FILES = 24;
export const TRANSCODE_MAX_BYTES = 600 * 1024 * 1024;

/** 汇总对象（供文档/测试/管理端读取，避免各处再抄一份数字） */
export const CACHE_TTL = {
  platformHealth: PLATFORM_HEALTH_TTL_MS,
  query: QUERY_CACHE_TTL_MS,
  queryMax: QUERY_CACHE_MAX,
  artistDetail: ARTIST_DETAIL_TTL_MS,
  artistDetailMax: ARTIST_DETAIL_MAX,
  onlineDiscover: ONLINE_DISCOVER_TTL_MS,
  comments: COMMENTS_TTL_MS,
  autoSource: AUTO_SOURCE_TTL_MS,
  coverProxy: COVER_PROXY_TTL_MS,
  artistAvatar: ARTIST_AVATAR_TTL_MS,
  localAlbumCover: LOCAL_ALBUM_COVER_TTL_MS,
  localAlbumCoverNegativeMem: LOCAL_ALBUM_COVER_NEG_MEM_TTL_MS,
  localAlbumCoverNegativeDisk: LOCAL_ALBUM_COVER_NEG_DISK_TTL_MS,
  coverBackfillNegative: COVER_BACKFILL_NEGATIVE_TTL_MS,
  lyricMem: LYRIC_MEM_TTL_MS,
  sessionPruneInterval: SESSION_PRUNE_INTERVAL_MS,
  storeFlushDebounce: STORE_FLUSH_DEBOUNCE_MS,
  storeFlushInterval: STORE_FLUSH_INTERVAL_MS,
  previewMaxTracks: PREVIEW_MAX_TRACKS,
  previewMaxBytes: PREVIEW_MAX_BYTES,
  transcodeMaxFiles: TRANSCODE_MAX_FILES,
  transcodeMaxBytes: TRANSCODE_MAX_BYTES,
};
