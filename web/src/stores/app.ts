/**
 * CF Music 全局状态入口：state + getters + 聚合各职责 action 模块。
 * 业务实现按职责拆分在 ./app/*.ts（auth / discover / navigation / search / playback / lyric / playlist），
 * 共享叶子工具在 ./app/helpers.ts；本文件对外 API 与拆分前完全一致。
 */
import { defineStore } from 'pinia';
import type {
  Me, Song, LibraryEntry, Playlist, Source, ViewName, SearchTab, LyricData, CommentData,
  DiscoverData, AlbumDetail, ArtistDetail, ArtistCatalog, ArtistCatalogBucket,
  OnlineHomeData, OnlineArtistsData, OnlinePlaylistDetail, BiliDetail, QueueItem, PlayMode,
  AlbumSearchData, PlaylistSearchData, RecentPlayed,
} from '../types';
import { THEMES, PLAYER_STYLES } from './app-constants';
import type { ThemeId, PlayerStyleId } from './app-constants';
import { authActions } from './app/auth';
import { discoverActions } from './app/discover';
import { navigationActions } from './app/navigation';
import { searchActions } from './app/search';
import { playbackActions } from './app/playback';
import { lyricActions } from './app/lyric';
import { playlistActions } from './app/playlist';

// 对外保持原导入路径（组件从 stores/app 取这些符号）
export { PLATFORM_NAMES, THEMES, PLAYER_STYLES } from './app-constants';
export type { ThemeId, ThemeMeta, PlayerStyleId, PlayerStyleMeta } from './app-constants';

export const useAppStore = defineStore('app', {
  state: () => ({
    me: null as Me | null,
    authMode: 'login' as 'login' | 'register',
    authForm: { username: '', password: '' },
    authError: '',
    authLoading: false,
    // 登录过场：charging=光环蓄能放大 / warping=全屏宇宙漩涡展开 / idle=无
    pendingMe: null as Me | null,
    warpStage: 'idle' as 'idle' | 'charging' | 'warping',
    // 过场交接瞬间：登录页光谱球在视口中的真实中心坐标，供 warp 从同一位置起飞（消除位置跳变）
    warpOrigin: null as { x: number; y: number } | null,
    // 登录欢迎卡片：过场结束后显示带 LOGO 的浮动卡，折叠落位到左下角用户模块
    welcomeVisible: false,

    // ---- 主题：8 套配色（朝霞为默认），布局尺寸由全站统一设计语言层驱动，只切颜色 ----
    theme: (localStorage.getItem('cfm-theme') || 'dawn') as ThemeId,
    themes: THEMES,

    // ---- 全屏播放器样式：仅展开态生效，侧栏/底部播放器不受影响；localStorage 持久化 ----
    // 星环（prism）为默认样式；旧值校验：已下线的样式（如旧版「黑胶」vinyl）或任意无效值回落星环
    playerStyle: (PLAYER_STYLES.some((s) => s.id === localStorage.getItem('cfm-player-style'))
      ? localStorage.getItem('cfm-player-style')
      : 'prism') as PlayerStyleId,
    playerStyles: PLAYER_STYLES,
    /** 样式选择面板显隐（仅全屏播放器内使用，组件本地状态提升到 store 便于切换样式后统一收起） */
    playerStylePanelOpen: false,

    // ---- 登录页样式：管理员后台选择，全局生效；localStorage 作首屏即时兜底 ----
    loginStyle: (localStorage.getItem('cfm-login-style') || 'midnight') as 'midnight' | 'aurora' | 'neon' | 'paper',
    /** 登录页演示账号提示：仅当管理员口令仍是默认值时由后端下发，否则为 null（不显示） */
    demoHint: null as { username: string; password: string } | null,

    view: 'discover' as ViewName,
    // 导航栈（iOS UINavigationController / Pinia 历史栈范式）：记录进入详情页之前的来源视图。
    // 顶部返回按钮文字与目标都由栈顶决定（返回来源页），平级菜单切换不入栈。见调研文档。
    navStack: [] as ViewName[],
    discover: null as DiscoverData | null,
    discoverLoading: false,
    albumDetail: null as AlbumDetail | null,
    albumLoading: false,
    artistDetail: null as ArtistDetail | null,
    artistLoading: false,
    // 歌手全量曲库（所有歌曲/所有专辑）：按歌手名缓存，分页累积；与热门区解耦，按需加载
    artistCatalog: {} as Record<string, Record<'songs' | 'albums', ArtistCatalogBucket>>,
    artistCatalogTab: 'songs' as 'songs' | 'albums',
    // 专辑排序方向：用户偏好，持久化到 localStorage。进入专辑详情再返回时视图会重建，
    // 若放在组件本地 ref 会退回默认「最新在前」，故提升到 store 与 catalogTab 同级。
    artistCatalogSort: (localStorage.getItem('cfm-artist-catalog-sort') === 'asc' ? 'asc' : 'desc') as 'desc' | 'asc',
    // 已确认「查不到官方信息」的本地假专辑（歌手名|专辑名）：补图接口判 miss 后即时隐藏卡片，
    // 放 store 让热门专辑与所有专辑两个视图共享，切换歌手/返回时仍生效。
    hiddenFakeAlbums: [] as string[],
    // 在线模块：多平台复合后的单一数据源，无需用户切换
    onlineHome: null as OnlineHomeData | null,
    onlineArtists: null as OnlineArtistsData | null,
    onlineLoading: false,
    onlinePlaylist: null as OnlinePlaylistDetail | null,
    onlinePlaylistLoading: false,
    // B站多P选集（行内浮层，复用 source/quality 浮层模式）
    biliDetail: null as BiliDetail | null,
    biliPartsMenuId: null as string | null,
    biliPartsLoading: false,
    searchTab: 'comprehensive' as SearchTab,
    keyword: '',
    searchPlatform: 'all',
    searchResults: [] as Song[],
    searchLoading: false,
    albumSearch: null as AlbumSearchData | null,
    albumSearchLoading: false,
    playlistSearch: null as PlaylistSearchData | null,
    playlistSearchLoading: false,
    availableQualities: {} as Record<string, string[]>,
    // 平台可用性：音源实测可播的平台优先（搜歌/歌单/专辑/入口统一据此排序）
    platformOrder: [] as string[],

    library: [] as LibraryEntry[],
    // 试听缓存独立索引（128k）：与共享曲库分离，仅用于本地命中避免重复下载
    previewCache: [] as LibraryEntry[],
    playlist: { favorite: [], lists: {}, meta: {} } as Playlist,
    // 本地播放历史（最近播放）：localStorage 持久化，最多 20 条；损坏时静默回退空数组
    recentPlayed: (() => {
      try {
        const raw = JSON.parse(localStorage.getItem('cfm-recent-played') || '[]');
        return Array.isArray(raw) ? (raw.slice(0, 20) as RecentPlayed[]) : [];
      } catch { return [] as RecentPlayed[]; }
    })(),
    sources: [] as any[],

    playing: null as LibraryEntry | Song | null,
    audioSrc: '',
    // 自动换源：当前播放的候选来源（platform+songId）与正在尝试的索引
    playSources: [] as { platform: string; songId: string }[],
    playSourceIndex: 0,
    switchingSource: false,
    // 播放队列：统一承载「播放全部」「随便听听」「下一首播放」与自动连播
    // 队列项统一封装在线 Song / 本地 LibraryEntry，避免播放时再猜来源类型
    queue: [] as QueueItem[],
    queueIndex: -1,
    queueOpen: false,
    playMode: 'loop-all' as PlayMode,
    // 播放器状态（底部条与展开页共用）
    currentTime: 0,
    duration: 0,
    isPlaying: false,
    volume: 0.8,
    playerExpanded: false,
    // 播放器停靠位置：false=底部条，true=侧栏小播放器（用户可切换）
    playerDocked: false,
    // 侧栏抽屉：默认展开（248px）；收起后变窄图标 rail（72px，仅 >900px 生效）。
    // localStorage 持久化；值同步成 html.sidebar-collapsed 类由 App.vue 的 watch 驱动。
    // 借鉴 shadcn/ui Sidebar 的 collapsible="icon" + Provider 状态模式。
    sidebarCollapsed: localStorage.getItem('cfm-sidebar-collapsed') === '1',
    // 歌词
    lyric: { lrc: '', tlyric: '', offset: 0 } as LyricData,
    lyricLoading: false,
    lyricSearchOpen: false,      // 歌词搜索/替换面板开关（全屏播放器内）
    lyricSearching: false,
    // 移动端侧栏抽屉：窄屏下侧栏从常驻改为 modal 抽屉，点遮罩/导航后收起
    mobileNavOpen: false,
    // 评论抽屉
    commentDrawer: false,
    comments: null as CommentData | null,
    commentLoading: false,
    commentPage: 1,
    // 收藏到歌单浮层
    favoriteMenuFor: null as string | null,
    newPlaylistName: '',
    // 「我的音乐」歌单详情（局部展开，null 时显示歌单概览）
    openPlaylistName: null as string | null,
    toast: '',
    /** toast 动效变体：normal=全局通用；theme=主题切换专属（居中弹出→缩回主题按钮） */
    toastVariant: 'normal' as 'normal' | 'theme',
    /** 主题 toast 退场目标：主题按钮中心视口坐标 */
    toastTarget: null as { x: number; y: number } | null,
    busy: {} as Record<string, 'preview' | 'download'>,
    /** 专辑批量下载进度：null 表示未在下载；否则 { done, total, current, failed }。
     *  供专辑/歌单页就地禁用按钮与行内文案；浮层统一进度另见 downloadTask。 */
    albumDownloading: null as { done: number; total: number; current: string; failed: number } | null,
    /** 统一下载浮层任务：null 表示无任务。song 单曲 total<=1 走不确定环形；
     *  album/playlist 走 done/total 确定性进度。phase=done/failed 短暂停留后自动清空触发淡出。 */
    downloadTask: null as null | {
      kind: 'song' | 'album' | 'playlist';
      title: string;
      sub: string;
      done: number;
      total: number;
      failed: number;
      phase: 'running' | 'done' | 'failed';
    },
    qualityMenuId: null as string | null,
    sourceMenuId: null as string | null,
    queueMenuId: null as string | null,
    /** 歌手列超量折叠（+N）：展开的完整歌手浮层所属歌曲 id，与音源/音质/选集浮层互斥 */
    artistMenuId: null as string | null,

    _toastTimer: null as ReturnType<typeof setTimeout> | null,
    _warpTimer: null as ReturnType<typeof setTimeout> | null,
    _downloadTaskTimer: null as ReturnType<typeof setTimeout> | null,
  }),

  getters: {
    subsonicUrl: () => location.origin,
    /** 当前队列项；队列为空或索引越界时返回 null */
    currentQueueItem: (state): QueueItem | null => state.queue[state.queueIndex] || null,
    /** 待播队列（当前项之后），供抽屉分区展示 */
    upNextQueue: (state): QueueItem[] => state.queue.slice(state.queueIndex + 1),
    isBusy: (state) => (song: Song, mode: 'preview' | 'download') => state.busy[song.id] === mode,
    activeSource: (state) => (song: Song): Source => song.sources?.[song._active || 0]
      || (song.platform && song.songId ? {
        platform: song.platform,
        platformName: song.platformName || song.platform,
        songId: song.songId,
        key: song.key || `${song.platform}:${song.songId}`,
        qualities: song.qualities || [],
      } as Source : ({} as Source)),
    /** 返回按钮文字的「上一级」名称：由栈顶来源视图决定（iOS 返回按钮归属来源页的做法） */
    backLabel: (state): string => {
      const VIEW_LABEL: Partial<Record<ViewName, string>> = {
        discover: '发现音乐', search: '搜索结果', library: '共享曲库',
        playlist: '我的音乐', artist: '歌手主页', 'artist-catalog': '歌手全部作品',
        album: '专辑详情', 'online-playlist': '在线歌单', admin: '管理后台',
      };
      const prev = state.navStack[state.navStack.length - 1];
      return (prev && VIEW_LABEL[prev]) || '发现音乐';
    },
  },

  actions: {
    ...authActions,
    ...discoverActions,
    ...navigationActions,
    ...searchActions,
    ...playbackActions,
    ...lyricActions,
    ...playlistActions,
  },
});
