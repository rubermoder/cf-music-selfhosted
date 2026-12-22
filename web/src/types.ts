/** CF Music 前端类型定义（与后端 API 契约对齐） */

export interface Me {
  userId: string;
  username: string;
  isAdmin: boolean;
  subsonicPass?: string;
  /** 用户头像地址（随机 SVG 或已上传图片），由 /api/avatar 提供 */
  avatar?: string;
  /** 首次启动用默认口令创建的管理员：改密前只能访问 /api/me、/api/logout、/api/account/password */
  mustChangePassword?: boolean;
}

export interface Source {
  platform: string;
  platformName: string;
  songId: string;
  key: string;
  qualities: string[];
  duration?: number;
  durationText?: string;
}

export type VersionType = 'original' | 'compilation' | 'radio' | 'dialect' | 'instrumental' | 'live' | 'remix' | 'pitch' | 'cover';

/** 搜索结果（后端 group=1 合并后的分组） */
export interface Song {
  id: string;
  title: string;
  version?: string;
  versionLabel?: string;
  versionType?: VersionType;
  artist: string;
  album: string;
  cover?: string;
  duration: number;
  durationText: string;
  platform: string;
  platformName: string;
  songId: string;
  key: string;
  qualities: string[];
  sourceCount: number;
  sources: Source[];
  score?: number;
  // B站视频源标记（供「选分P」入口）
  video?: boolean;
  biliVideos?: number;
  /** 已入库歌曲在共享曲库里的 key（搜索/在线结果命中本地曲库时带上） */
  libraryKey?: string;
  // 前端 UI 状态
  _active?: number;
  _quality?: string;
  /** 同曲归并后可用格式（如 ['flac','ape']），仅本地曲库多格式条目有值 */
  formats?: string[];
  /** 同曲归并后的各音质变体 */
  variants?: Array<{ key: string; ext: string; quality: string; size: number; mountId: string; path: string; cloudPath: string }>;
  /** 本地音源标签（下载/挂载/两者），纯在线曲目无此字段 */
  localInfo?: {
    local: boolean;
    kind: 'download' | 'mount' | 'both';
    downloadPlatform?: string;
    mountCount: number;
    formats: string[];
  };
}

/** B站视频详情 + 分P列表 */
export interface BiliDetail {
  bvid: string;
  title: string;
  artist: string;
  cover: string;
  duration: number;
  viewCount: number;
  pages: Array<{ cid: string; page: number; part: string; duration: number }>;
}

/** 曲库条目 */
export interface LibraryEntry {
  key: string;
  platform: string;
  songId: string;
  title: string;
  artist: string;
  album: string;
  cover?: string;
  file?: string;
  preview?: { file: string; quality: string; size?: number; duration?: number; bitrate?: number };
  download?: { file: string; quality: string; size?: number; duration?: number; bitrate?: number };
  refCount?: number;
  addedAt?: number;
  addedBy?: string;
  quality?: string;
  /** 时长（毫秒）：曲库列表「时长」列 */
  duration?: number;
  /** 文件大小兜底字段（老数据里 size 在顶层，不在 download/preview 内） */
  size?: number;
  /** 本地曲库（CD2 只读索引）条目：不可删除，播放走云盘直链 */
  readonly?: boolean;
  /** 本地曲库条目的风格标签 */
  genre?: string;
  /** 同曲归并后可用的格式列表（如 ['flac','ape']），仅本地曲库多格式条目有值 */
  formats?: string[];
  /** 同曲归并后的各音质变体 */
  variants?: Array<{ key: string; ext: string; quality: string; size: number; mountId: string; path: string; cloudPath: string }>;
  /** 本地音源标签（下载/挂载/两者），纯在线曲目无此字段 */
  localInfo?: {
    local: boolean;
    kind: 'download' | 'mount' | 'both';
    downloadPlatform?: string;
    mountCount: number;
    formats: string[];
  };
}

/** 播放队列项：统一封装在线歌曲与曲库条目，播放时无需再猜来源类型 */
export interface QueueItem {
  /** 去重标识：libraryKey / key / id / platform:songId */
  id: string;
  title: string;
  artist: string;
  album?: string;
  cover?: string;
  durationText?: string;
  raw: Song | LibraryEntry;
  local: boolean;
}

/** 播放模式：列表循环 / 顺序播完停 / 单曲循环 / 随机 */
export type PlayMode = 'loop-all' | 'sequence' | 'loop-one' | 'shuffle';

export interface Playlist {
  favorite: string[];
  lists: Record<string, string[]>;
  /** 歌单里未入库歌曲的元数据快照（入库后以曲库条目为准） */
  meta: Record<string, { title: string; artist: string; platform?: string; songId?: string; cover?: string; album?: string }>;
  /** 自建歌单自定义封面扩展名（图片存后端 data/playlist-covers，通过 /api/playlist/cover 读取） */
  covers?: Record<string, string>;
  /** 一键收藏的在线歌单：同名自建歌单的来源标记，用于点亮红心与幂等判断 */
  collects?: Record<string, { sourceId: string; platform: string; cover: string; songCount: number; at: number }>;
}

/** 本地播放历史条目：仅存轻量元信息（localStorage cfm-recent-played），供首页「最近播放」回放 */
export interface RecentPlayed {
  key: string;
  title: string;
  artist: string;
  album?: string;
  cover?: string;
  platform?: string;
  songId?: string;
  /** 当时播放的是本地文件（下载/挂载/试听缓存） */
  local?: boolean;
}

export interface LyricData {
  lrc: string;
  tlyric: string;
  /** 歌词时间偏移（秒）：正值=歌词提前，负值=歌词延后 */
  offset?: number;
  /** 是否使用了用户自定义歌词 */
  custom?: boolean;
}

export interface CommentItem {
  id: string;
  nickname: string;
  avatar: string;
  content: string;
  time: number;
  liked: number;
  reply: { nickname: string; content: string } | null;
}

export interface CommentData {
  platform: string;
  usingPlatform?: string;
  total: number;
  hot: CommentItem[];
  comments: CommentItem[];
  note?: string;
  cached?: boolean;
}

export interface ApiResponse<T = any> {
  ok: boolean;
  data?: T;
  error?: string;
}

export type ViewName = 'discover' | 'search' | 'album' | 'artist' | 'artist-catalog' | 'online-playlist' | 'library' | 'playlist' | 'admin';

/** 首页在线运营模块：推荐歌单 / 热榜 / 新歌速递（多平台复合，每条带 platform） */
export interface OnlinePlaylistCard {
  id: string; name: string; cover: string; playCount: number; trackCount: number; platform: string;
}
export interface OnlineChartCard {
  id: string; name: string; cover: string; description: string; updateFrequency: string; platform: string;
}
export interface OnlineHomeData {
  playlists: OnlinePlaylistCard[];
  charts: OnlineChartCard[];
  newSongs: Song[];
  platform: string;
  available: boolean;
}
/** 歌手发现：平台热门榜 + 编辑精选经典组 */
export interface OnlineArtistItem {
  name: string; id: string; cover: string; platform: string; source: string; rank?: number; platforms?: string[];
}
export interface OnlineClassicGroup { id: string; title: string; subtitle: string; items: OnlineArtistItem[] }
export interface OnlineArtistsData {
  hot: OnlineArtistItem[]; classics: OnlineClassicGroup[]; platform: string; available: boolean;
}
export interface OnlinePlaylistDetail {
  id: string; name: string; cover: string; description: string;
  playCount: number; songCount: number; source: string;
  songs: Array<Song & { inLibrary?: boolean; libraryKey?: string }>;
}
export type SearchTab = 'comprehensive' | 'songs' | 'artists' | 'albums' | 'playlists';

/** 歌单搜索结果（网易 cloudsearch type=1000） */
export interface PlaylistSearchItem {
  id: string;
  name: string;
  cover: string;
  creator: string;
  trackCount: number;
  playCount: number;
  bookCount: number;
  platform: string;
  platformName: string;
}
export interface PlaylistSearchData {
  total: number;
  page: number;
  playlists: PlaylistSearchItem[];
}

/** 发现音乐首页聚合数据 */
export interface DiscoverData {
  stats: { songs: number; artists: number; albums: number };
  recent: Array<{
    key: string; title: string; artist: string; album: string;
    cover: string; platform: string; hasFile: boolean;
  }>;
  albumWall: Array<{ key: string; name: string; cover: string; artist: string; platform: string }>;
  artistWall: Array<{ name: string; avatar: string; artistId?: string; count: number }>;
}

/** 专辑搜索结果（专辑 Tab，网易 cloudsearch type=10） */
export interface AlbumSearchItem {
  id: string;
  key: string;
  name: string;
  artist: string;
  cover: string;
  size: number;
  platform: string;
}
export interface AlbumSearchData {
  total: number;
  page: number;
  albums: AlbumSearchItem[];
}

/** 专辑详情（点击首页专辑墙） */
export interface AlbumDetail {
  name: string;
  artist: string;
  cover: string;
  source: 'netease' | 'local';
  songs: Array<Song & { inLibrary?: boolean; libraryKey?: string }>;
}

/** 歌手详情（点击首页歌手墙）：热门单曲 + 热门专辑 */
export interface ArtistDetail {
  name: string;
  avatar: string;
  cover?: string;
  artistId: string;
  description: string;
  musicSize: number;
  albumSize: number;
  source: 'netease' | 'local';
  songs: Array<Song & { inLibrary?: boolean; libraryKey?: string }>;
  albums: Array<ArtistCatalogAlbum>;
}

/** 歌手专辑条目（热门专辑 / 所有专辑共用，后端 getArtistCatalog / getArtistDetail 同构） */
export interface ArtistCatalogAlbum {
  key: string;
  /** 网易专辑 id：专辑详情据此精准取曲目，避免退化为名称搜索时混入用户上传的同名单曲 */
  id?: string;
  name: string;
  cover: string;
  artist: string;
  platform: string;
  size: number;
  publishTime?: number;
}

/** 歌手全量曲库分页结果：type=songs 时 items 为 Song[]，type=albums 时为 ArtistCatalogAlbum[] */
export interface ArtistCatalog {
  type: 'songs' | 'albums';
  name: string;
  total: number;
  offset: number;
  items: Array<Song & { inLibrary?: boolean; libraryKey?: string }> | ArtistCatalogAlbum[];
  source: 'netease' | 'local' | 'none';
}

/** store 中歌手全量曲库的单个分区累积状态 */
export interface ArtistCatalogBucket {
  items: Song[] | ArtistCatalogAlbum[];
  total: number;
  loaded: boolean;
  loading: boolean;
}
