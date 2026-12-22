<script setup lang="ts">
/**
 * 管理后台：六个子 tab（概览 / 音源 / 用户 / 缓存 / 本地 / 系统）。
 * 概览 = 服务指标 + 存储与缓存（只读看板）；音源 = 平台可用性 + 音源脚本；
 * 用户 = 账号增删改与角色；缓存 = 试听缓存上限与清理；本地 = CD2 只读索引与封面/头像预热；
 * 系统 = 登录页样式（全局配置）+ 运行时信息 + Subsonic 连接（两张并列小卡）。
 * 视觉沿用发现音乐页设计语言：eyebrow-kicker 眉标 / section-head 标题基线 /
 * pill tab / 卡片立体边缘，全部走主题语义变量，四主题自适应。
 * 只有管理员能看到此页（侧栏入口按 me.isAdmin 显示）。
 */
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue';
import { api, formatSize } from '../api';
import { useAppStore, PLATFORM_NAMES } from '../stores/app';

const store = useAppStore();

interface Overview {
  service: { version: string; node: string; uptimeSec: number; port: number; dataDir: string; musicDir: string };
  library: { songs: number; artists: number; albums: number; withDownload: number; withPreview: number };
  users: { total: number; admins: number; playReferences: number };
  storage: { preview: { files: number; bytes: number }; download: { files: number; bytes: number }; totalBytes: number };
  queue: { pending: number; size: number; concurrency: number };
  cache: Record<string, { dirty: boolean; error: string | null; keys: number }>;
}
interface AdminUser {
  id: string; username: string; isAdmin: boolean; createdAt: number;
  hasSubsonicPass: boolean; playlists: number; avatar?: string;
}
interface HealthItem { available: boolean; probed: boolean; sources: string[] }
interface PlatformData { order: string[]; health: Record<string, HealthItem>; allPlatforms?: string[] }
interface SourceItem { name: string; file: string; enabled: boolean; ok: boolean; error?: string; platforms: string[]; version?: string; logCount: number }
/** 音源/用户变更接口的统一返回：变更后同步刷新平台映射 */
interface MutateResult { sources: SourceItem[]; order: string[]; health: Record<string, HealthItem>; allPlatforms: string[] }
type ModalKind = '' | 'source' | 'user-add' | 'user-edit' | 'mount';
type AdminTab = 'overview' | 'sources' | 'users' | 'cache' | 'local' | 'system';

/** 两字名词，与发现页 tab 节奏统一（精选/新歌/歌手） */
const adminTabs: { key: AdminTab; label: string }[] = [
  { key: 'overview', label: '概览' },
  { key: 'sources', label: '音源' },
  { key: 'users', label: '用户' },
  { key: 'cache', label: '缓存' },
  { key: 'local', label: '本地' },
  { key: 'system', label: '系统' },
];

/** 试听缓存：独立于共享曲库的 128k 试听文件，可设上限与一键清空 */
interface PreviewCacheInfo {
  settings: { maxTracks: number; maxBytes: number };
  stats: { tracks: number; bytes: number; dirFiles: number; dirBytes: number };
  entries: { key: string; title: string; artist: string; album: string; quality: string; size: number; addedAt: number }[];
}
const cacheInfo = ref<PreviewCacheInfo | null>(null);
const cacheForm = reactive({ maxTracks: 50, maxMB: 200 });
const CACHE_MB = 1024 * 1024;
async function loadPreviewCache() {
  const r = await api<PreviewCacheInfo>('/api/admin/preview-cache');
  if (r.ok && r.data) {
    cacheInfo.value = r.data;
    cacheForm.maxTracks = r.data.settings.maxTracks;
    cacheForm.maxMB = Math.round(r.data.settings.maxBytes / CACHE_MB);
  }
}
async function saveCacheSettings() {
  if (busy.value) return;
  const tracks = Math.floor(Number(cacheForm.maxTracks));
  const mb = Number(cacheForm.maxMB);
  if (!Number.isFinite(tracks) || tracks < 1 || tracks > 1000) { store.showToast('曲目上限需在 1–1000 之间'); return; }
  if (!Number.isFinite(mb) || mb < 10 || mb > 10240) { store.showToast('空间上限需在 10–10240 MB 之间'); return; }
  busy.value = 'cache-settings';
  const r = await api('/api/admin/preview-cache/settings', {
    method: 'POST', body: JSON.stringify({ maxTracks: tracks, maxBytes: Math.floor(mb * CACHE_MB) }),
  });
  if (r.ok) {
    await loadPreviewCache();
    const pruned = (r.data?.pruned as number) || 0;
    store.showToast(pruned ? `设置已保存，已清理 ${pruned} 首超限缓存` : '缓存设置已保存');
  } else store.showToast(r.error || '保存失败');
  busy.value = '';
}
async function clearPreviewCache() {
  if (busy.value) return;
  if (!window.confirm(`确定清空全部试听缓存吗？将删除 ${cacheInfo.value?.stats.tracks ?? 0} 首缓存音频。此操作不影响共享曲库和已下载的音乐。`)) return;
  busy.value = 'cache-clear';
  const r = await api('/api/admin/preview-cache/clear', { method: 'POST' });
  if (r.ok) {
    await loadPreviewCache();
    store.showToast(`已清空试听缓存（${r.data?.cleared ?? 0} 首）`);
  } else store.showToast(r.error || '清空失败');
  busy.value = '';
}
const cacheTrackPct = computed(() => {
  const c = cacheInfo.value;
  if (!c || !c.settings.maxTracks) return 0;
  return Math.min(100, Math.round(c.stats.tracks / c.settings.maxTracks * 100));
});
const cacheBytePct = computed(() => {
  const c = cacheInfo.value;
  if (!c || !c.settings.maxBytes) return 0;
  return Math.min(100, Math.round(c.stats.bytes / c.settings.maxBytes * 100));
});

/** 本地曲库（CD2 只读索引）：状态摘要 + 手动刷新 + 轮询进度 */
interface MountItem {
  id: string; name: string; davRoot: string; scanRoot?: string;
  enabled: boolean; legacy?: boolean; audio?: number; builtAt?: number;
}
interface LocalIndexInfo {
  enabled: boolean;
  hasCredentials: boolean;
  legacyMode?: boolean;
  mounts?: MountItem[];
  index: {
    exists: boolean; stale?: boolean; version?: number; indexVersion?: number;
    builtAt: number; tookMs: number; errors: number; errorSamples: string[];
    counts: { dirs?: number; files?: number; audio?: number; tracks?: number; bytes?: number; lyric?: number; cover?: number; audioBytes?: number };
    artists: number; albums: number; albumsWithCover: number;
  };
  refresh: {
    running: boolean; startedAt: number; finishedAt: number; error: string | null;
    progress: { dirs?: number; files?: number; audio?: number; elapsedMs?: number } | null;
    result?: any;
    mountIds?: string[];
    cancelled?: boolean;
    cancelRequested?: boolean;
  };
  coverWarm?: {
    running: boolean; total: number; done: number; ok: number; skipped: number; failed: number;
    startedAt: number; finishedAt: number; error: string;
  };
  avatarWarm?: {
    running: boolean; total: number; done: number; ok: number; skipped: number; failed: number;
    startedAt: number; finishedAt: number; error: string;
  };
  /** 缺封面专辑自动补图：映射统计（已补/查不到）与一次性补齐的进度 */
  albumCoverAuto?: {
    total: number; hits: number; misses: number; file: string;
    missingAlbums: number; missingFilled: number; missingUnresolvable: number;
  };
  albumCoverWarm?: {
    running: boolean; total: number; done: number; ok: number; skipped: number; missed: number; failed: number;
    startedAt: number; finishedAt: number; error: string;
    missSamples: string[]; failSamples: string[];
  };
}
const localInfo = ref<LocalIndexInfo | null>(null);
let localPollTimer: number | undefined;
async function loadLocalSummary() {
  const r = await api<LocalIndexInfo>('/api/local/summary');
  if (r.ok && r.data) localInfo.value = r.data;
  return localInfo.value;
}
function startLocalPoll() {
  if (localPollTimer) window.clearInterval(localPollTimer);
  localPollTimer = window.setInterval(async () => {
    const info = await loadLocalSummary();
    if (!info?.refresh?.running) {
      window.clearInterval(localPollTimer);
      localPollTimer = undefined;
      if (info?.refresh?.cancelled) {
        store.showToast('已中止扫描，继续使用之前的索引（曲目与歌单不变）', 6000);
      } else if (info?.refresh?.error) {
        store.showToast(`本地曲库刷新失败：${info.refresh.error}`, 6000);
      } else {
        store.showToast(`本地曲库索引已更新（${info?.index.counts.audio ?? info?.index.counts.tracks ?? 0} 首）`, 5000);
        await store.loadLibrary();
      }
    }
  }, 1500);
}
async function refreshLocal(mountId?: string) {
  if (busy.value || localInfo.value?.refresh?.running) return;
  busy.value = mountId ? `local-refresh-${mountId}` : 'local-refresh';
  const r = await api<LocalIndexInfo['refresh']>('/api/local/refresh', {
    method: 'POST', body: JSON.stringify(mountId ? { mountId } : {}),
  });
  busy.value = '';
  if (!r.ok) { store.showToast(r.error || '刷新启动失败', 5000); return; }
  store.showToast(mountId ? '已开始后台重扫该目录' : '已开始后台刷新本地曲库索引');
  await loadLocalSummary();
  startLocalPoll();
}
/** 当前卡片对应的目录是否正在重扫（用于把「重扫」按钮换成「中止扫描」） */
function isMountScanning(mountId: string) {
  const s = localInfo.value?.refresh;
  if (!s?.running) return false;
  return (s.mountIds || []).includes(mountId);
}
/** 中止扫描：服务端丢弃本次半成品，不写索引，歌单 key 全部沿用旧值 */
async function cancelLocalScan() {
  if (busy.value === 'local-cancel') return;
  busy.value = 'local-cancel';
  const r = await api<LocalIndexInfo['refresh']>('/api/local/refresh/cancel', { method: 'POST' });
  busy.value = '';
  if (!r.ok) { store.showToast(r.error || '中止请求失败', 5000); return; }
  store.showToast('已发送中止请求，正在安全停止…', 3000);
  await loadLocalSummary();
  // 原轮询仍在则交给它提示最终状态；只有跨标签页启动且本地无轮询时才补一个
  if (localInfo.value?.refresh?.running && localPollTimer === undefined) startLocalPoll();
}

// ---- WebDAV 连接配置（后台填写 + 连接测试；密码只写不回显）----
interface LocalConnection {
  baseUrl: string; davUser: string; hasPassword: boolean;
  rootPath: string; cloudPrefix: string; concurrency: number; timeoutMs: number;
  overridden: string[]; configFile: string;
}
const conn = reactive({ baseUrl: '', davUser: '', davPass: '', concurrency: 8, timeoutMs: 60000 });
const connInfo = ref<LocalConnection | null>(null);
const connTesting = ref(false);
const connSaving = ref(false);
const connResult = ref<{ ok: boolean; text: string; dirs: string[] } | null>(null);

async function loadLocalConnection() {
  const r = await api<LocalConnection>('/api/local/connection');
  if (!r.ok || !r.data) return;
  connInfo.value = r.data;
  conn.baseUrl = r.data.baseUrl;
  conn.davUser = r.data.davUser;
  conn.concurrency = r.data.concurrency;
  conn.timeoutMs = r.data.timeoutMs;
  // 密码永不回传，留空即“保持原密码”
  conn.davPass = '';
}
async function testLocalConnection() {
  if (connTesting.value) return;
  connTesting.value = true;
  connResult.value = null;
  const r = await api<{ ok: boolean; dirs: string[]; error: string }>('/api/local/connection/test', {
    method: 'POST',
    body: JSON.stringify({ baseUrl: conn.baseUrl, davUser: conn.davUser, davPass: conn.davPass }),
  });
  connTesting.value = false;
  connResult.value = r.ok && r.data
    ? { ok: r.data.ok, text: r.data.ok ? '连接成功，账号可读取 WebDAV 根目录' : (r.data.error || '连接失败'), dirs: r.data.dirs || [] }
    : { ok: false, text: r.error || '连接测试失败', dirs: [] };
  store.showToast(connResult.value.text, connResult.value.ok ? 3500 : 5000);
}
async function saveLocalConnection() {
  if (connSaving.value || connTesting.value) return;
  connSaving.value = true;
  const r = await api<LocalConnection>('/api/local/connection', {
    method: 'PUT',
    body: JSON.stringify({
      baseUrl: conn.baseUrl, davUser: conn.davUser, davPass: conn.davPass,
      concurrency: conn.concurrency, timeoutMs: conn.timeoutMs,
    }),
  });
  connSaving.value = false;
  if (!r.ok) { store.showToast(r.error || '保存失败', 5000); return; }
  connInfo.value = r.data || null;
  conn.davPass = '';
  connResult.value = null;
  store.showToast('WebDAV 连接配置已保存', 3000);
  await loadLocalSummary();
}

// ---- 挂载目录管理（root=/ 一个账号多目录）----
const mountForm = reactive({ id: '', name: '', davRoot: '', enabled: true });

// 防呆：目录点选器（逐级浏览 CD2 虚拟根，选完自动回填 davRoot，不再让用户手敲长路径）
interface BrowseDir { name: string; path: string }
const browseOpen = ref(false);
const browsePath = ref('');
const browseDirs = ref<BrowseDir[]>([]);
const browseError = ref('');
const browseLoading = ref(false);
const browseTrail = computed(() => browsePath.value ? browsePath.value.split('/') : []);
/** 加载某层的子目录（path 为空 = DAV 根） */
async function loadBrowse(path: string) {
  browseLoading.value = true;
  browseError.value = '';
  const r = await api<{ path: string; dirs: BrowseDir[] }>('/api/local/browse?path=' + encodeURIComponent(path));
  browseLoading.value = false;
  if (!r.ok) { browseError.value = r.error || '浏览失败'; browseDirs.value = []; return; }
  browsePath.value = r.data?.path || '';
  browseDirs.value = r.data?.dirs || [];
  if (r.data && (r as any).error) browseError.value = (r as any).error;
}
function openBrowse() {
  browseOpen.value = true;
  // 从当前 davRoot 的父级开始定位，方便编辑时快速回到附近；为空则从根开始
  const cur = mountForm.davRoot.trim().replace(/^\/+|\/+$/g, '');
  const parent = cur ? cur.split('/').slice(0, -1).join('/') : '';
  loadBrowse(parent);
}
function browseInto(dir: BrowseDir) { loadBrowse(dir.path); }
function browseUp() { loadBrowse(browsePath.value.split('/').slice(0, -1).join('/')); }
function browseRoot() { loadBrowse(''); }
function browseCrumb(i: number) { loadBrowse(browseTrail.value.slice(0, i + 1).join('/')); }
/** 点选器当前路径 → 回填 davRoot（防呆核心：路径来源是 CD2 实际目录，不会拼错） */
function pickBrowsePath() {
  if (!browsePath.value) { store.showToast('请先进入一个目录再选择', 3000); return; }
  mountForm.davRoot = browsePath.value;
  if (!mountForm.name.trim()) mountForm.name = browsePath.value.split('/').pop() || '音乐目录';
  browseOpen.value = false;
}
function openMountAdd() {
  mountForm.id = ''; mountForm.name = ''; mountForm.davRoot = ''; mountForm.enabled = true;
  browseOpen.value = false; browsePath.value = ''; browseDirs.value = []; browseError.value = '';
  modal.value = 'mount';
}
function openMountEdit(m: MountItem) {
  mountForm.id = m.id; mountForm.name = m.name; mountForm.davRoot = m.davRoot; mountForm.enabled = m.enabled;
  browseOpen.value = false; browsePath.value = ''; browseDirs.value = []; browseError.value = '';
  modal.value = 'mount';
}
/** 提交完整 mounts[]（后端原子写），成功后刷新摘要与曲库 */
async function saveMounts() {
  if (busy.value) return;
  const list = (localInfo.value?.mounts || []).slice();
  const davRoot = mountForm.davRoot.trim().replace(/^\/+|\/+$/g, '');
  if (!davRoot) { store.showToast('请填写 CD2 虚拟根路径（davRoot）', 4000); return; }
  const item: MountItem = {
    id: mountForm.id || `mount-${Date.now().toString(36)}`,
    name: mountForm.name.trim() || davRoot.split('/').pop() || '音乐目录',
    davRoot, enabled: mountForm.enabled,
  };
  const idx = list.findIndex((m) => m.id === item.id);
  if (idx >= 0) list[idx] = item; else list.push(item);
  busy.value = 'mount-save';
  const r = await api('/api/local/mounts', { method: 'PUT', body: JSON.stringify({ mounts: list }) });
  busy.value = '';
  if (!r.ok) { store.showToast(r.error || '保存目录失败', 5000); return; }
  closeModal();
  await loadLocalSummary();
  await store.loadLibrary();
  // 防呆：后端已校验 davRoot 可达，把不可达的目录明确告诉用户（不静默失败）
  const warnings = (r.data as any)?.warnings as Array<{ name: string; reason: string }> | undefined;
  if (warnings && warnings.length) {
    store.showToast(`已保存，但有 ${warnings.length} 个目录访问失败：${warnings.map((w) => w.name).join('、')}（请检查路径/账号），暂不影响其它目录`, 8000);
  } else {
    store.showToast('挂载目录已保存，路径校验通过；新增目录请点该卡片的「重扫」纳入曲目');
  }
}
/** 开关切换：只改 enabled 后整表提交（后端立即失效缓存，曲库同步变化） */
async function toggleMount(m: MountItem) {
  if (busy.value) return;
  const list = (localInfo.value?.mounts || []).map((x) => x.id === m.id ? { ...x, enabled: !x.enabled } : x);
  busy.value = 'mount-toggle';
  const r = await api('/api/local/mounts', { method: 'PUT', body: JSON.stringify({ mounts: list }) });
  busy.value = '';
  if (!r.ok) { store.showToast(r.error || '切换失败', 5000); return; }
  await loadLocalSummary();
  await store.loadLibrary();
  store.showToast(`目录「${m.name}」已${m.enabled ? '关闭' : '开启'}`);
}
/** 删除目录：整表去掉该条（索引数据不删，重新添加同 id 即刻恢复） */
async function deleteMount(m: MountItem) {
  if (busy.value) return;
  if (!window.confirm(`确认移除目录「${m.name}」？曲目会从曲库视图消失（索引数据保留，可重新添加恢复）。`)) return;
  const list = (localInfo.value?.mounts || []).filter((x) => x.id !== m.id);
  busy.value = 'mount-delete';
  const r = await api('/api/local/mounts', { method: 'PUT', body: JSON.stringify({ mounts: list }) });
  busy.value = '';
  if (!r.ok) { store.showToast(r.error || '删除失败', 5000); return; }
  await loadLocalSummary();
  await store.loadLibrary();
  store.showToast(`目录「${m.name}」已移除`);
}
let localWarmTimer: number | undefined;
async function pollLocalWarm() {
  const info = await loadLocalSummary();
  const cw = info?.coverWarm;
  const aw = info?.avatarWarm;
  const mw = info?.albumCoverWarm;
  if (cw?.running || aw?.running || mw?.running) {
    localWarmTimer = window.setTimeout(pollLocalWarm, 1500);
    return;
  }
  localWarmTimer = undefined;
  const fresh = (t?: number) => !!t && Date.now() - t < 120000;
  if (cw && fresh(cw.finishedAt) && (cw.total || cw.error)) {
    if (cw.error) store.showToast(`封面预热出错：${cw.error}`, 6000);
    else store.showToast(`封面预热完成：本轮新缓存 ${cw.ok} 张 · 已命中 ${cw.skipped} 张 · 失败 ${cw.failed} 张`, 5000);
  }
  if (aw && fresh(aw.finishedAt) && (aw.total || aw.error)) {
    if (aw.error) store.showToast(`头像预热出错：${aw.error}`, 6000);
    else store.showToast(`头像预热完成：本轮新缓存 ${aw.ok} 位 · 已命中 ${aw.skipped} 位 · 未找到/失败 ${aw.failed} 位`, 5000);
  }
  if (mw && fresh(mw.finishedAt) && (mw.total || mw.error)) {
    if (mw.error) store.showToast(`缺封面补图出错：${mw.error}`, 6000);
    else if (!mw.total) store.showToast('没有缺封面的专辑，无需补图', 4000);
    else store.showToast(`缺封面补图完成：本轮新补 ${mw.ok} 张 · 已命中 ${mw.skipped} 张 · 查不到 ${mw.missed} 张${mw.failed ? ` · 失败 ${mw.failed} 张` : ''}`, 6000);
  }
}
type LocalWarmKind = 'covers' | 'avatars' | 'missing';
const WARM_API: Record<LocalWarmKind, string> = {
  covers: '/api/local/warm-covers',
  avatars: '/api/local/warm-avatars',
  missing: '/api/local/warm-missing-covers',
};
const WARM_BUSY: Record<LocalWarmKind, string> = {
  covers: 'local-warm',
  avatars: 'local-warm-avatars',
  missing: 'local-warm-missing',
};
async function startLocalWarm(kind: LocalWarmKind) {
  if (busy.value || localInfo.value?.coverWarm?.running || localInfo.value?.avatarWarm?.running || localInfo.value?.albumCoverWarm?.running) return;
  busy.value = WARM_BUSY[kind];
  const r = await api(WARM_API[kind], { method: 'POST' });
  busy.value = '';
  if (!r.ok) { store.showToast(r.error || '预热启动失败', 5000); return; }
  store.showToast(kind === 'covers' ? '已开始后台预热专辑封面到 NAS 本地'
    : kind === 'avatars' ? '已开始后台预热歌手头像到 NAS 本地'
      : '已开始后台补齐缺封面的专辑（严格匹配在线封面并落到 NAS）', 4000);
  await loadLocalSummary();
  if (localWarmTimer) window.clearTimeout(localWarmTimer);
  localWarmTimer = window.setTimeout(pollLocalWarm, 1500);
}
function warmCovers() { return startLocalWarm('covers'); }
function warmAvatars() { return startLocalWarm('avatars'); }
function warmMissingCovers() { return startLocalWarm('missing'); }
const coverWarmText = computed(() => {
  const w = localInfo.value?.coverWarm;
  if (!w || !w.total) return '尚未预热（浏览时自动缓存）';
  if (w.running) return `预热中 ${w.done} / ${w.total} 张（本轮新缓存 ${w.ok} · 已命中 ${w.skipped}）`;
  return `已处理 ${w.done} 张（本轮新缓存 ${w.ok} · 已命中 ${w.skipped}${w.failed ? ` · 失败 ${w.failed}` : ''}）`;
});
const avatarWarmText = computed(() => {
  const w = localInfo.value?.avatarWarm;
  if (!w || !w.total) return '尚未预热（浏览时自动缓存）';
  if (w.running) return `预热中 ${w.done} / ${w.total} 位（本轮新缓存 ${w.ok} · 已命中 ${w.skipped}）`;
  return `已处理 ${w.done} 位（本轮新缓存 ${w.ok} · 已命中 ${w.skipped}${w.failed ? ` · 未找到/失败 ${w.failed}` : ''}）`;
});
const localTrackCount = computed(() => localInfo.value?.index.counts.audio ?? localInfo.value?.index.counts.tracks ?? 0);
const localBytes = computed(() => localInfo.value?.index.counts.audioBytes ?? localInfo.value?.index.counts.bytes ?? 0);
/** 容量这类长串拆「数值 / 单位」，小格里数值大号、单位小号，不撑破格子 */
const localSizeFig = computed(() => splitFigure(formatSize(localBytes.value) || '0 KB'));
/** 预热进度百分比（供小格进度条；未跑过为 0） */
function warmPct(w?: { total: number; done: number }) {
  return w?.total ? Math.min(100, Math.round((w.done / w.total) * 100)) : 0;
}
const coverWarmPct = computed(() => warmPct(localInfo.value?.coverWarm));
const avatarWarmPct = computed(() => warmPct(localInfo.value?.avatarWarm));
/** 预热副标题：本轮新缓存 / 已命中 / 失败（完整文案在 title 里） */
function warmSub(w: { total: number; ok: number; skipped: number; failed: number } | undefined, unit: string) {
  if (!w || !w.total) return '尚未预热 · 浏览时自动缓存';
  const parts = [`本轮新缓存 ${w.ok} ${unit}`, `已命中 ${w.skipped}`];
  if (w.failed) parts.push(`未找到/失败 ${w.failed}`);
  return parts.join(' · ');
}
const coverWarmSub = computed(() => warmSub(localInfo.value?.coverWarm, '张'));
const avatarWarmSub = computed(() => warmSub(localInfo.value?.avatarWarm, '位'));
/** 缺封面专辑补图：跑起来显示进度，没跑时显示「已补 / 缺」 */
const missingCoverText = computed(() => {
  const w = localInfo.value?.albumCoverWarm;
  const st = localInfo.value?.albumCoverAuto;
  if (w?.running && w.total) return `补图中 ${w.done} / ${w.total} 张（本轮新补 ${w.ok} · 已命中 ${w.skipped} · 查不到 ${w.missed}）`;
  if (w?.total) return `已处理 ${w.done} 张（本轮新补 ${w.ok} · 已命中 ${w.skipped} · 查不到 ${w.missed}${w.failed ? ` · 失败 ${w.failed}` : ''}）`;
  if (!st) return '正在统计缺封面专辑';
  if (!st.missingAlbums) return '所有专辑目录都有封面';
  return `缺封面 ${st.missingAlbums} 张 · 已补 ${st.missingFilled} 张 · 平台查不到 ${st.missingUnresolvable} 张`;
});
const missingCoverFig = computed(() => {
  const w = localInfo.value?.albumCoverWarm;
  if (w?.running && w.total) return `${w.done} / ${w.total}`;
  const st = localInfo.value?.albumCoverAuto;
  if (!st) return '—';
  return st.missingAlbums ? `${st.missingFilled} / ${st.missingAlbums}` : '0';
});
const missingCoverSub = computed(() => {
  const w = localInfo.value?.albumCoverWarm;
  const st = localInfo.value?.albumCoverAuto;
  if (w?.total) {
    const parts = [`本轮新补 ${w.ok} 张`, `已命中 ${w.skipped}`];
    if (w.missed) parts.push(`查不到 ${w.missed}`);
    if (w.failed) parts.push(`失败 ${w.failed}`);
    return parts.join(' · ');
  }
  if (!st) return '统计中…';
  if (!st.missingAlbums) return '全部齐全 · 无需补图';
  return `已补 ${st.missingFilled} · 查不到 ${st.missingUnresolvable} · 待试 ${Math.max(0, st.missingAlbums - st.missingFilled - st.missingUnresolvable)}`;
});
const missingCoverPct = computed(() => {
  const w = localInfo.value?.albumCoverWarm;
  if (w?.total) return warmPct(w);
  const st = localInfo.value?.albumCoverAuto;
  return st?.missingAlbums ? Math.min(100, Math.round((st.missingFilled / st.missingAlbums) * 100)) : 0;
});
const activeTab = ref<AdminTab>('overview');
function pickTab(key: AdminTab) { activeTab.value = key; }

/** 登录页样式选择：管理员切换后全局生效，所有用户与登录/登出跟随 */
const loginStyles: { key: 'midnight' | 'aurora' | 'neon' | 'paper'; label: string; desc: string; swatch: string[] }[] = [
  { key: 'midnight', label: '午夜声浪', desc: '深空极光 · 频谱黑胶', swatch: ['#0b0916', '#ff2e63', '#7b5cff'] },
  { key: 'aurora', label: '极光玻璃', desc: '流体渐变 · 通透玻璃', swatch: ['#0d2b3d', '#22d3ee', '#a855f7'] },
  { key: 'neon', label: '暗夜霓虹', desc: '透视网格 · 赛博辉光', swatch: ['#04070c', '#22d3ee', '#ec4899'] },
  { key: 'paper', label: '晨曦纸境', desc: '暖白纸张 · 珊瑚柔光', swatch: ['#fdf9f2', '#e07a5f', '#a8c6b2'] },
];
const switchingStyle = ref('');
async function chooseLoginStyle(key: typeof loginStyles[number]['key']) {
  if (store.loginStyle === key || switchingStyle.value) return;
  switchingStyle.value = key;
  const ok = await store.setLoginStyle(key);
  switchingStyle.value = '';
  if (ok) store.showToast(`登录页已切换为「${loginStyles.find((s) => s.key === key)?.label}」`, 3000);
}

/** WAI-ARIA tabs：左右方向键 / Home / End 在 tab 间移动焦点（面板已预加载，自动激活） */
function onTabKey(e: KeyboardEvent, idx: number) {
  const keys = ['ArrowRight', 'ArrowLeft', 'Home', 'End'];
  if (!keys.includes(e.key)) return;
  e.preventDefault();
  let next = idx;
  if (e.key === 'ArrowRight') next = (idx + 1) % adminTabs.length;
  else if (e.key === 'ArrowLeft') next = (idx - 1 + adminTabs.length) % adminTabs.length;
  else if (e.key === 'Home') next = 0;
  else next = adminTabs.length - 1;
  activeTab.value = adminTabs[next].key;
  const tabs = (e.currentTarget as HTMLElement).parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
  tabs?.[next]?.focus();
}

const overview = ref<Overview | null>(null);
const users = ref<AdminUser[]>([]);
const platforms = ref<PlatformData>({ order: [], health: {} });
const sources = ref<SourceItem[]>([]);
const loading = ref(true);
const busy = ref('');

// 弹窗状态：kind 决定渲染哪种表单；editing 保存被编辑的用户
const modal = ref<ModalKind>('');
const editing = ref<AdminUser | null>(null);
const form = reactive({ name: '', code: '', password: '', isAdmin: false });
const editAvatarUrl = ref('');
function openSourceModal() { form.name = ''; form.code = ''; modal.value = 'source'; }
function openUserAdd() { form.name = ''; form.password = ''; form.isAdmin = false; editing.value = null; editAvatarUrl.value = ''; modal.value = 'user-add'; }
function openUserEdit(u: AdminUser) { form.name = u.username; form.password = ''; form.isAdmin = u.isAdmin; editing.value = u; editAvatarUrl.value = u.avatar || ''; modal.value = 'user-edit'; }
function closeModal() { modal.value = ''; editing.value = null; }

const CACHE_LABELS: Record<string, string> = {
  users: '用户账号', library: '共享曲库', playlists: '用户歌单',
  artists: '歌手头像', albums: '专辑封面',
};
const PLATFORM_COLORS: Record<string, string> = {
  wy: '#e8413b', tx: '#31c27c', kg: '#2b8cff', kw: '#ff7a45',
  bili: '#fb7299', mg: '#9b6dff', qs: '#fe2c55',
};
const platformName = (p: string) => PLATFORM_NAMES[p] || p.toUpperCase();
const platformShort = (p: string) => ({ wy: '网', tx: 'Q', kg: '狗', kw: '酷', bili: 'B', mg: '咪', qs: '汽' } as Record<string, string>)[p] || p.slice(0, 1).toUpperCase();

function uptime(sec: number): string {
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d) return `${d} 天 ${h} 小时`;
  if (h) return `${h} 小时 ${m} 分`;
  return `${m} 分钟`;
}
/** 统计卡把「数值 / 单位」拆开：数值用大号、单位用小号，避免 747.1 MB 这类长串撑破卡片 */
function splitFigure(text: string): { num: string; unit: string } {
  const m = text.trim().match(/^([\d.]+)\s*(.*)$/);
  return m ? { num: m[1], unit: m[2] } : { num: text || '—', unit: '' };
}
const statSize = computed(() => splitFigure(formatSize(overview.value?.storage.totalBytes)));
const statUptime = computed(() => splitFigure(overview.value ? uptime(overview.value.service.uptimeSec) : ''));
function dateOf(ts: number): string {
  if (!ts) return '—';
  return new Date(ts).toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' });
}
/** 平台只取后端返回的激活列表（Object 插入顺序已按权重排好），无则兼容 order */
const platformRows = computed(() => {
  const keys = platforms.value.allPlatforms?.length
    ? platforms.value.allPlatforms
    : Object.keys(platforms.value.health);
  return keys.map((p) => ({ p, h: platforms.value.health[p] }));
});
const availableCount = computed(() => platformRows.value.filter((r) => r.h?.available).length);
const activeSourceCount = computed(() => sources.value.filter((s) => s.enabled && s.ok).length);
const cacheRows = computed(() => Object.entries(overview.value?.cache || {}).map(([k, v]) => ({
  key: k, label: CACHE_LABELS[k] || k, ...v,
})));

async function loadAll() {
  loading.value = true;
  const [ov, us, pf, sc, pc] = await Promise.all([
    api<Overview>('/api/admin/overview'),
    api<AdminUser[]>('/api/admin/users'),
    api<PlatformData>('/api/platforms'),
    api<SourceItem[]>('/api/admin/sources'),
    api<PreviewCacheInfo>('/api/admin/preview-cache'),
  ]);
  if (ov.ok && ov.data) overview.value = ov.data;
  if (us.ok && us.data) users.value = us.data;
  if (pf.ok && pf.data) platforms.value = pf.data;
  if (sc.ok && sc.data) sources.value = sc.data;
  if (pc.ok && pc.data) {
    cacheInfo.value = pc.data;
    cacheForm.maxTracks = pc.data.settings.maxTracks;
    cacheForm.maxMB = Math.round(pc.data.settings.maxBytes / CACHE_MB);
  }
  loading.value = false;
}

/** 音源变更后：同步音源列表 + 平台映射（后端已重探），一次刷新到位 */
function applyMutate(data: MutateResult) {
  sources.value = data.sources || [];
  platforms.value = { order: data.order || [], health: data.health || {}, allPlatforms: data.allPlatforms };
  store.platformOrder = data.order || [];
}

async function refreshPlatforms() {
  if (busy.value) return;
  busy.value = 'platforms';
  const r = await api<PlatformData>('/api/admin/platforms/refresh', { method: 'POST' });
  if (r.ok && r.data) {
    platforms.value = r.data;
    store.platformOrder = r.data.order || [];
    store.showToast('平台可用性已重新探测');
  } else store.showToast(r.error || '探测失败');
  busy.value = '';
}

async function flushCache() {
  if (busy.value) return;
  busy.value = 'cache';
  const r = await api('/api/admin/cache/flush', { method: 'POST' });
  if (r.ok && r.data) {
    if (overview.value) overview.value = { ...overview.value, cache: r.data as Overview['cache'] };
    store.showToast('已保存到磁盘');
  } else store.showToast(r.error || '保存失败');
  busy.value = '';
}

// ---- 音源操作 ----
async function addSource() {
  if (busy.value) return;
  if (!form.name.trim() || !form.code.trim()) { store.showToast('请填写文件名和音源内容'); return; }
  busy.value = 'source';
  const r = await api<MutateResult>('/api/admin/sources/add', {
    method: 'POST', body: JSON.stringify({ name: form.name.trim(), code: form.code }),
  });
  if (r.ok && r.data) { applyMutate(r.data); closeModal(); store.showToast('音源已添加并启用'); }
  else store.showToast(r.error || '添加失败');
  busy.value = '';
}
async function deleteSource(s: SourceItem) {
  if (!window.confirm(`确定删除音源「${s.name}」？脚本将从 data/sources 移除。`)) return;
  if (busy.value) return;
  busy.value = 'source';
  const r = await api<MutateResult>('/api/admin/sources/delete', {
    method: 'POST', body: JSON.stringify({ name: s.name }),
  });
  if (r.ok && r.data) { applyMutate(r.data); store.showToast('音源已删除'); }
  else store.showToast(r.error || '删除失败');
  busy.value = '';
}
async function toggleSource(s: SourceItem) {
  if (busy.value) return;
  busy.value = 'source';
  const r = await api<MutateResult>('/api/admin/sources/toggle', {
    method: 'POST', body: JSON.stringify({ name: s.name, enabled: !s.enabled }),
  });
  if (r.ok && r.data) { applyMutate(r.data); store.showToast(s.enabled ? '音源已停用' : '音源已启用'); }
  else store.showToast(r.error || '操作失败');
  busy.value = '';
}

// ---- 用户操作 ----
/** 管理员为当前编辑用户换一个随机 SVG 头像（立即生效，与"确定"独立） */
async function randomizeAvatar() {
  if (!editing.value || busy.value) return;
  busy.value = 'avatar';
  const r = await api<{ avatar: string }>('/api/admin/users/avatar', { method: 'POST', body: JSON.stringify({ id: editing.value.id }) });
  if (r.ok && r.data) {
    editAvatarUrl.value = r.data.avatar;
    // 同步用户列表里的头像，避免关掉弹窗后仍是旧图（带时间戳击穿浏览器缓存）
    const u = users.value.find((x) => x.id === editing.value!.id);
    if (u) u.avatar = r.data.avatar;
    store.showToast('已换成新的随机头像');
  } else store.showToast(r.error || '更换头像失败');
  busy.value = '';
}
async function saveUser() {
  if (busy.value) return;
  if (!form.name.trim()) { store.showToast('用户名不能为空'); return; }
  const isEdit = modal.value === 'user-edit';
  if (!isEdit && form.password.length < 6) { store.showToast('密码至少 6 位'); return; }
  busy.value = 'user';
  const url = isEdit ? '/api/admin/users/update' : '/api/admin/users/create';
  const body: Record<string, unknown> = isEdit
    ? { id: editing.value!.id, username: form.name.trim(), isAdmin: form.isAdmin }
    : { username: form.name.trim(), password: form.password, isAdmin: form.isAdmin };
  if (isEdit && form.password) body.password = form.password; // 留空表示不改密码
  const r = await api(url, { method: 'POST', body: JSON.stringify(body) });
  if (r.ok) {
    const us = await api<AdminUser[]>('/api/admin/users');
    if (us.ok && us.data) users.value = us.data;
    closeModal();
    store.showToast(isEdit ? '用户已更新' : '用户已创建');
  } else store.showToast(r.error || '保存失败');
  busy.value = '';
}
async function deleteUser(u: AdminUser) {
  if (!window.confirm(`确定删除用户「${u.username}」？其歌单也会一并删除。`)) return;
  if (busy.value) return;
  busy.value = 'user';
  const r = await api('/api/admin/users/delete', { method: 'POST', body: JSON.stringify({ id: u.id }) });
  if (r.ok) { users.value = users.value.filter((x) => x.id !== u.id); store.showToast('用户已删除'); }
  else store.showToast(r.error || '删除失败');
  busy.value = '';
}

/** 剪贴板：优先现代 API，HTTP 等非安全上下文回退 execCommand */
async function copyText(text: string, label: string) {
  if (!text) { store.showToast(`暂无可复制的${label}`); return; }
  try {
    if (navigator.clipboard?.writeText && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    store.showToast(`${label}已复制`);
  } catch {
    store.showToast('复制失败，请手动选择');
  }
}

/** 弹窗打开时按 Esc 关闭（mask 是 div，不聚焦时收不到 keydown，所以挂全局监听） */
function onGlobalKey(e: KeyboardEvent) {
  if (e.key === 'Escape' && modal.value) closeModal();
}

onMounted(async () => {
  window.addEventListener('keydown', onGlobalKey);
  await loadAll();
  const info = await loadLocalSummary();
  await loadLocalConnection();
  if (info?.refresh?.running) startLocalPoll();
});
onUnmounted(() => {
  window.removeEventListener('keydown', onGlobalKey);
  if (localPollTimer) { window.clearInterval(localPollTimer); localPollTimer = undefined; }
  if (localWarmTimer) { window.clearTimeout(localWarmTimer); localWarmTimer = undefined; }
});
</script>

<template>
  <section class="page admin-page">
    <!-- 页头：与发现页同款 eyebrow-kicker 眉标 + 标题基线 -->
    <div class="page-header admin-page-header">
      <div class="admin-header-copy">
        <span class="eyebrow-kicker">Console</span>
        <h2>管理后台</h2>
        <span class="admin-sub">服务状态、音源与账号的统一控制台</span>
      </div>
      <button class="admin-refresh" :disabled="loading" @click="loadAll">↻ 刷新</button>
    </div>

    <!-- 六个子 tab：pill 语言沿用发现页，WAI-ARIA tabs 语义 + 方向键切换 -->
    <div class="admin-tabs" role="tablist" aria-label="管理后台分区">
      <button
        v-for="(t, i) in adminTabs"
        :key="t.key"
        :id="`tab-${t.key}`"
        role="tab"
        :class="['admin-tab', activeTab === t.key && 'active']"
        :aria-selected="activeTab === t.key"
        :aria-controls="`panel-${t.key}`"
        :tabindex="activeTab === t.key ? 0 : -1"
        @click="pickTab(t.key)"
        @keydown="onTabKey($event, i)"
      >{{ t.label }}</button>
    </div>

    <div v-if="loading" class="loading">加载中...</div>

    <template v-else>
      <!-- ============ 概览：服务指标 + 存储与缓存 ============ -->
      <div v-if="activeTab === 'overview'" :id="`panel-${activeTab}`" class="admin-panel" role="tabpanel" :aria-labelledby="`tab-${activeTab}`">
        <div class="section-head">
          <div class="section-title">
            <span class="eyebrow-kicker">Overview</span>
            <div class="section-title-line">
              <h2>服务概览</h2>
              <span class="section-sub">关键指标与存储状态</span>
            </div>
          </div>
        </div>

        <div class="admin-stat-grid">
          <div class="admin-stat">
            <span class="admin-stat-icon">♫</span>
            <div class="admin-stat-body">
              <span class="admin-stat-num">{{ overview?.library.songs ?? '—' }}</span>
              <span class="admin-stat-label">曲库歌曲</span>
            </div>
          </div>
          <div class="admin-stat">
            <span class="admin-stat-icon">♬</span>
            <div class="admin-stat-body">
              <span class="admin-stat-num">{{ overview?.library.artists ?? '—' }}</span>
              <span class="admin-stat-label">歌手</span>
            </div>
          </div>
          <div class="admin-stat">
            <span class="admin-stat-icon">◉</span>
            <div class="admin-stat-body">
              <span class="admin-stat-num">{{ overview?.users.total ?? '—' }}</span>
              <span class="admin-stat-label">用户</span>
            </div>
          </div>
          <div class="admin-stat">
            <span class="admin-stat-icon">▤</span>
            <div class="admin-stat-body">
              <span class="admin-stat-num admin-stat-figure"><b>{{ statSize.num }}</b><i>{{ statSize.unit }}</i></span>
              <span class="admin-stat-label">曲库占用</span>
            </div>
          </div>
          <div class="admin-stat">
            <span class="admin-stat-icon">◷</span>
            <div class="admin-stat-body">
              <span class="admin-stat-num admin-stat-figure"><b>{{ statUptime.num }}</b><i>{{ statUptime.unit }}</i></span>
              <span class="admin-stat-label">运行时间</span>
            </div>
          </div>
        </div>

        <div class="section-head">
          <div class="section-title">
            <span class="eyebrow-kicker">Storage</span>
            <div class="section-title-line">
              <h2>存储与缓存</h2>
              <span class="section-sub">磁盘占用与内存缓存状态</span>
            </div>
          </div>
        </div>
        <!-- 磁盘占用：三个并列指标卡，数值与单位分层，避免长串挤压 -->
        <div class="storage-metrics">
          <div class="storage-metric">
            <span class="storage-metric-icon">♫</span>
            <div class="storage-metric-body">
              <span class="storage-metric-label">下载曲库</span>
              <span class="storage-metric-figure"><b>{{ formatSize(overview?.storage.download.bytes) || '0 KB' }}</b></span>
              <span class="storage-metric-sub">{{ overview?.storage.download.files ?? 0 }} 个文件 · FLAC 无损</span>
            </div>
          </div>
          <div class="storage-metric">
            <span class="storage-metric-icon storage-metric-icon-preview">♪</span>
            <div class="storage-metric-body">
              <span class="storage-metric-label">试听缓存</span>
              <span class="storage-metric-figure"><b>{{ formatSize(overview?.storage.preview.bytes) || '0 KB' }}</b></span>
              <span class="storage-metric-sub">{{ overview?.storage.preview.files ?? 0 }} 个文件 · 128k 试听</span>
            </div>
          </div>
          <div class="storage-metric">
            <span class="storage-metric-icon storage-metric-icon-queue">⇅</span>
            <div class="storage-metric-body">
              <span class="storage-metric-label">下载队列</span>
              <span class="storage-metric-figure"><b>{{ overview?.queue.pending ?? 0 }}</b><i>待处理</i></span>
              <span class="storage-metric-sub">{{ overview?.queue.size ?? 0 }} 进行中 · 并发 {{ overview?.queue.concurrency ?? 0 }}</span>
            </div>
          </div>
        </div>

        <!-- 内存缓存：卡片网格，状态点 + 数量徽章，替代原来的长列 KV -->
        <div class="card admin-card admin-cache-card">
          <div class="admin-cache-head">
            <span>内存缓存</span>
            <button class="admin-mini-btn" :disabled="!!busy" @click="flushCache">{{ busy === 'cache' ? '保存中…' : '立即保存' }}</button>
          </div>
          <p class="admin-hint admin-save-hint">改动平时会暂存在内存里，每隔几秒自动保存一次。点「立即保存」会马上把还没写入的数据存到磁盘，避免强制关机时丢失。</p>
          <div class="cache-grid">
            <div v-for="c in cacheRows" :key="c.key" class="cache-tile" :class="{ 'cache-tile-dirty': c.dirty, 'cache-tile-error': c.error }">
              <span class="cache-tile-dot"></span>
              <span class="cache-tile-label">{{ c.label }}<em v-if="c.error" class="admin-cache-error"> · {{ c.error }}</em></span>
              <span class="cache-tile-count">{{ c.keys }} <i>条</i></span>
              <span v-if="c.dirty" class="admin-dirty">待保存</span>
            </div>
          </div>
        </div>

      </div>

      <!-- ============ 音源：平台可用性 + 音源脚本 ============ -->
      <div v-else-if="activeTab === 'sources'" :id="`panel-${activeTab}`" class="admin-panel" role="tabpanel" :aria-labelledby="`tab-${activeTab}`">
        <div class="section-head">
          <div class="section-title">
            <span class="eyebrow-kicker">Sources</span>
            <div class="section-title-line">
              <h2>音源与平台</h2>
              <span class="section-sub">平台可用性与音源脚本，互为补充</span>
            </div>
          </div>
        </div>

        <div class="admin-two-col">
          <div class="card admin-card">
            <div class="card-title">
              平台可用性
              <span class="card-count">{{ availableCount }}/{{ platformRows.length }} 可用</span>
              <button class="admin-mini-btn" :disabled="!!busy" @click="refreshPlatforms">
                {{ busy === 'platforms' ? '探测中…' : '重新探测' }}
              </button>
            </div>
            <p class="admin-hint">仅显示当前启用音源支持的平台；「可用」= 实测能解析出播放链接，搜歌与入口会优先展示可用平台。</p>
            <div class="admin-platform-grid">
              <div v-for="row in platformRows" :key="row.p" class="admin-platform-item">
                <span class="admin-plat-badge" :style="{ background: PLATFORM_COLORS[row.p] || '#999' }">{{ platformShort(row.p) }}</span>
                <span class="admin-plat-name">{{ platformName(row.p) }}</span>
                <span class="admin-plat-src" :title="(row.h?.sources || []).join(' / ')">{{ (row.h?.sources || []).join(' / ') }}</span>
                <span :class="['status-tag', row.h?.available ? 'ok' : 'bad']">{{ row.h?.available ? '可用' : '不可用' }}</span>
              </div>
              <div v-if="!platformRows.length" class="admin-empty-row">暂无启用音源支持的平台</div>
            </div>
          </div>

          <div class="card admin-card">
            <div class="card-title">
              音源脚本
              <span class="card-count">{{ activeSourceCount }}/{{ sources.length }} 生效</span>
              <button class="admin-mini-btn" :disabled="!!busy" @click="openSourceModal">＋ 添加音源</button>
            </div>
            <p class="admin-hint">来源为你自有的 LX / 洛雪脚本，项目不内置音源。导入后写入 <code>data/sources</code>（随数据目录持久化，容器重建不丢）；可同时启用多个，互为补充：某个源解析失败会自动尝试下一个。</p>
            <div class="admin-source-list">
              <div v-for="s in sources" :key="s.name" :class="['admin-source-row', !s.enabled && 'is-off']">
                <div class="admin-source-main">
                  <span class="admin-source-name" :title="s.name">{{ s.name }}<span v-if="s.version" class="admin-source-ver">v{{ s.version }}</span></span>
                  <span class="admin-source-plats">{{ s.platforms.length ? s.platforms.join(' / ') : '无平台' }}</span>
                </div>
                <span :class="['status-tag', s.ok ? 'ok' : 'bad']">{{ s.ok ? '正常' : '异常' }}</span>
                <button
                  :class="['admin-switch', s.enabled && 'on']"
                  :disabled="!!busy"
                  :title="s.enabled ? '点击停用' : '点击启用'"
                  @click="toggleSource(s)"
                ><span></span></button>
                <button class="admin-icon-btn danger" :disabled="!!busy" title="删除音源" @click="deleteSource(s)">✕</button>
              </div>
              <div v-if="!sources.length" class="admin-empty-row">未检测到音源脚本，点右上角添加</div>
            </div>
          </div>
        </div>
      </div>

      <!-- ============ 用户：账号增删改与角色 ============ -->
      <div v-else-if="activeTab === 'users'" :id="`panel-${activeTab}`" class="admin-panel" role="tabpanel" :aria-labelledby="`tab-${activeTab}`">
        <div class="section-head">
          <div class="section-title">
            <span class="eyebrow-kicker">Members</span>
            <div class="section-title-line">
              <h2>用户</h2>
              <span class="section-sub">账号、角色与 Subsonic 配置</span>
            </div>
          </div>
        </div>

        <div class="card admin-card">
          <div class="card-title">
            用户列表
            <span class="card-count">{{ users.length }} 个账号 · {{ overview?.users.admins ?? 0 }} 名管理员</span>
            <button class="admin-mini-btn" :disabled="!!busy" @click="openUserAdd">＋ 新增用户</button>
          </div>
          <div class="admin-user-head">
            <span>用户名</span><span>角色</span><span>注册时间</span><span>歌单</span><span>Subsonic</span><span>操作</span>
          </div>
          <div v-for="u in users" :key="u.id" class="admin-user-row">
            <span class="admin-user-name">{{ u.username }}<span v-if="u.isAdmin" class="admin-admin-tag">管理员</span></span>
            <span>{{ u.isAdmin ? '管理员' : '普通用户' }}</span>
            <span>{{ dateOf(u.createdAt) }}</span>
            <span>{{ u.playlists }}</span>
            <span :class="u.hasSubsonicPass ? 'admin-yes' : 'admin-no'">{{ u.hasSubsonicPass ? '已配置' : '未配置' }}</span>
            <span class="admin-row-actions">
              <button class="admin-icon-btn" :disabled="!!busy" title="编辑" @click="openUserEdit(u)">✎</button>
              <button class="admin-icon-btn danger" :disabled="!!busy" title="删除" @click="deleteUser(u)">✕</button>
            </span>
          </div>
          <div v-if="!users.length" class="admin-empty-row">暂无用户</div>
        </div>
      </div>

      <!-- ============ 缓存：试听缓存容量与清理（独立于共享曲库） ============ -->
      <div v-else-if="activeTab === 'cache'" :id="`panel-${activeTab}`" class="admin-panel" role="tabpanel" :aria-labelledby="`tab-${activeTab}`">
        <div class="section-head">
          <div class="section-title">
            <span class="eyebrow-kicker">Cache</span>
            <div class="section-title-line">
              <h2>试听缓存</h2>
              <span class="section-sub">试听歌曲单独缓存，不进入共享曲库</span>
            </div>
          </div>
        </div>

        <div class="card admin-card">
          <div class="cache-intro">在线试听会生成 128k 临时文件存到这里，方便下次直接播放。它与你下载的曲库完全分开，清理不会影响已下载的音乐。任一上限先到达时，系统会自动删除最旧的缓存。</div>
          <div class="cache-meters">
            <div class="cache-meter">
              <div class="cache-meter-top"><span>曲目数量</span><span>{{ cacheInfo?.stats.tracks ?? 0 }} / {{ cacheInfo?.settings.maxTracks ?? '—' }} 首</span></div>
              <div class="cache-bar"><span :style="{ width: cacheTrackPct + '%' }"></span></div>
            </div>
            <div class="cache-meter">
              <div class="cache-meter-top"><span>占用空间</span><span>{{ formatSize(cacheInfo?.stats.bytes) || '0 KB' }} / {{ cacheInfo ? Math.round(cacheInfo.settings.maxBytes / CACHE_MB) : '—' }} MB</span></div>
              <div class="cache-bar"><span :style="{ width: cacheBytePct + '%' }"></span></div>
            </div>
          </div>
          <div class="cache-settings-row">
            <label class="cache-field"><span>曲目上限</span>
              <input v-model.number="cacheForm.maxTracks" type="number" min="1" max="1000" inputmode="numeric" />
              <em>首</em>
            </label>
            <label class="cache-field"><span>空间上限</span>
              <input v-model.number="cacheForm.maxMB" type="number" min="10" max="10240" inputmode="numeric" />
              <em>MB</em>
            </label>
            <button class="admin-primary-btn" :disabled="!!busy" @click="saveCacheSettings">{{ busy === 'cache-settings' ? '保存中…' : '保存设置' }}</button>
          </div>
          <div class="cache-actions">
            <button class="cache-clear-btn" :disabled="!!busy || !cacheInfo?.stats.tracks" @click="clearPreviewCache">
              {{ busy === 'cache-clear' ? '清理中…' : `一键清空缓存（${cacheInfo?.stats.tracks ?? 0} 首）` }}
            </button>
          </div>
        </div>

        <div v-if="cacheInfo?.entries?.length" class="card admin-card">
          <div class="card-title">缓存曲目</div>
          <p class="admin-hint">按缓存时间从新到旧排列；达到上限时从列表末尾开始清理。</p>
          <div v-for="e in cacheInfo.entries" :key="e.key" class="admin-kv-row cache-entry">
            <span class="cache-entry-name">{{ e.title }}<em>{{ e.artist }}</em></span>
            <span class="cache-entry-meta">{{ (e.quality || '').toUpperCase() }} · {{ formatSize(e.size) }} · {{ dateOf(e.addedAt) }}</span>
          </div>
        </div>
      </div>

      <!-- ============ 本地：CD2 只读索引状态与手动刷新 ============ -->
      <div v-else-if="activeTab === 'local'" :id="`panel-${activeTab}`" class="admin-panel" role="tabpanel" :aria-labelledby="`tab-${activeTab}`">
        <div class="section-head">
          <div class="section-title">
            <span class="eyebrow-kicker">Local Library</span>
            <div class="section-title-line">
              <h2>本地曲库</h2>
              <span class="section-sub">115 网盘曲库只读索引（SQLite 本地库 local-index.db，旧 local-index.json 自动迁移），不改动云盘文件</span>
            </div>
          </div>
        </div>

        <!-- WebDAV 连接：后台填写，不再依赖 compose 环境变量；密码只写不回显 -->
        <div class="card admin-card conn-card">
          <div class="mount-head">
            <div>
              <div class="mount-title">WebDAV 连接</div>
              <div class="section-sub">填写 CD2 只读账号后可直接测试；配置保存在 data/local-library.json，不进镜像与 compose</div>
            </div>
            <span v-if="connInfo?.hasPassword" class="status-tag ok">密码已配置</span>
          </div>
          <div class="conn-fields">
            <label class="admin-field"><span>服务地址</span><input v-model.trim="conn.baseUrl" type="text" placeholder="http://127.0.0.1:19798" spellcheck="false"></label>
            <label class="admin-field"><span>只读账号</span><input v-model.trim="conn.davUser" type="text" placeholder="WebDAV 用户名" autocomplete="off" spellcheck="false"></label>
            <label class="admin-field"><span>密码</span><input v-model="conn.davPass" type="password" :placeholder="connInfo?.hasPassword ? '已配置，留空表示不修改' : '请输入 WebDAV 密码'" autocomplete="new-password"></label>
          </div>
          <div v-if="connInfo?.overridden?.length" class="admin-hint local-hint">
            环境变量仍在覆盖：{{ connInfo.overridden.join('、') }}。后台修改这些字段不会生效，请从 compose / 容器环境移除对应变量后再保存。
          </div>
          <div class="conn-foot">
            <button class="admin-mini-btn" :disabled="!!busy || connTesting || connSaving" @click="testLocalConnection">
              {{ connTesting ? '测试中…' : '测试连接' }}
            </button>
            <button class="admin-glass-btn is-primary" :disabled="!!busy || connTesting || connSaving" @click="saveLocalConnection">
              {{ connSaving ? '保存中…' : '保存配置' }}
            </button>
            <span v-if="connResult" class="conn-result" :class="connResult.ok ? 'is-ok' : 'is-bad'">{{ connResult.text }}</span>
          </div>
          <div v-if="connResult?.dirs?.length" class="conn-dirs">可读取目录：{{ connResult.dirs.slice(0, 6).join('、') }}{{ connResult.dirs.length > 6 ? ' …' : '' }}</div>
        </div>

        <!-- 挂载目录：一个 root=/ 只读账号 + 多个音乐目录，逐个开关 -->
        <div class="card admin-card mount-card">
          <div class="mount-head">
            <div>
              <div class="mount-title">挂载目录</div>
              <div class="section-sub">一个 CD2 只读账号访问多个音乐目录；关掉的目录曲目从曲库移除，索引数据保留、随时可恢复</div>
            </div>
            <button class="admin-glass-btn is-primary" :disabled="!!busy || localInfo?.refresh?.running" @click="openMountAdd">
              <svg class="admin-glass-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
              添加目录
            </button>
          </div>
          <div v-if="localInfo?.legacyMode" class="admin-hint local-hint">当前为旧单目录配置（cloudPrefix）。点「添加目录」保存后会自动迁移为多目录模式，现有曲目 key 不变；也可先不动继续用。</div>
          <div class="mount-list">
            <div v-for="m in localInfo?.mounts || []" :key="m.id" class="mount-item" :class="{ 'is-off': !m.enabled }">
              <button class="mount-toggle" role="switch" :aria-checked="!!m.enabled" :disabled="!!busy" :title="m.enabled ? '点击关闭该目录' : '点击开启该目录'" @click="toggleMount(m)">
                <span class="mount-toggle-track"><span class="mount-toggle-knob"></span></span>
              </button>
              <div class="mount-info">
                <div class="mount-name">{{ m.name }} <span v-if="!m.enabled" class="mount-off-tag">已关闭</span></div>
                <div class="mount-path" :title="m.davRoot">{{ m.davRoot }}</div>
                <div class="mount-meta">{{ m.audio ?? 0 }} 首 · {{ m.id }}</div>
              </div>
              <div class="mount-ops">
                <button class="admin-mini-btn" :class="{ 'is-danger': isMountScanning(m.id) }"
                  :disabled="busy === 'local-cancel' || (!!busy && !isMountScanning(m.id)) || (!isMountScanning(m.id) && !!localInfo?.refresh?.running)"
                  :title="isMountScanning(m.id) ? '中止本次重扫，旧索引和其它目录保持不变' : '只重扫这一个目录（其它曲目不动）'"
                  @click="isMountScanning(m.id) ? cancelLocalScan() : refreshLocal(m.id)">
                  {{ isMountScanning(m.id) ? (localInfo?.refresh?.cancelRequested ? '停止中…' : '中止扫描') : (busy === 'local-refresh-' + m.id ? '启动中' : '重扫') }}
                </button>
                <button class="admin-mini-btn" :disabled="!!busy" @click="openMountEdit(m)">编辑</button>
                <button class="admin-mini-btn is-danger" :disabled="!!busy" @click="deleteMount(m)">移除</button>
              </div>
            </div>
            <div v-if="!localInfo?.mounts?.length" class="mount-empty">还没有配置目录。点「添加目录」把 CD2 里的音乐包加进来。</div>
          </div>
        </div>

        <div class="card admin-card">
          <div class="cache-intro">
            通过 CD2 WebDAV 只读账号扫描云端音乐目录建索引；播放走 CD2 /static 直链（支持 Range 拖动）。
            新增或删除云盘歌曲后，点下方按钮重新扫描（全量约 25 分钟，索引刷新不影响当前播放）。
          </div>
          <!-- 指标小格：按内容分组（索引 / 曲库规模 / 本地缓存），数值与单位分层，不再是一长串键值行 -->
          <div class="local-tiles-group">
            <div class="local-tiles-head">索引</div>
            <div class="local-tiles">
              <div class="local-tile" :class="localInfo?.index.exists ? 'is-ok' : 'is-off'">
                <div class="local-tile-label"><i class="local-tile-dot"></i>索引状态</div>
                <div class="local-tile-figure"><b>{{ localInfo?.index.exists ? '已建立' : '尚未建立' }}</b></div>
                <div class="local-tile-sub">{{ localInfo?.index.exists ? `构建于 ${dateOf(localInfo.index.builtAt)}` : '点下方按钮扫描' }}</div>
              </div>
              <div class="local-tile">
                <div class="local-tile-label">上次构建耗时</div>
                <div class="local-tile-figure">
                  <b>{{ localInfo?.index.tookMs ? Math.round(localInfo.index.tookMs / 1000) : '—' }}</b>
                  <i v-if="localInfo?.index.tookMs">秒</i>
                </div>
                <div class="local-tile-sub">全量扫描 · 不影响播放</div>
              </div>
              <div v-if="localInfo?.index.errors" class="local-tile is-warn">
                <div class="local-tile-label"><i class="local-tile-dot"></i>扫描错误</div>
                <div class="local-tile-figure"><b>{{ localInfo.index.errors }}</b><i>个目录</i></div>
                <div class="local-tile-sub">不影响其它目录</div>
              </div>
            </div>
          </div>

          <div class="local-tiles-group">
            <div class="local-tiles-head">曲库规模</div>
            <div class="local-tiles">
              <div class="local-tile">
                <div class="local-tile-label">曲目</div>
                <div class="local-tile-figure"><b>{{ localTrackCount }}</b><i>首</i></div>
              </div>
              <div class="local-tile">
                <div class="local-tile-label">歌手</div>
                <div class="local-tile-figure"><b>{{ localInfo?.index.artists ?? 0 }}</b><i>位</i></div>
              </div>
              <div class="local-tile">
                <div class="local-tile-label">专辑</div>
                <div class="local-tile-figure"><b>{{ localInfo?.index.albums ?? 0 }}</b><i>张</i></div>
              </div>
              <div class="local-tile">
                <div class="local-tile-label">容量</div>
                <div class="local-tile-figure"><b>{{ localSizeFig.num }}</b><i>{{ localSizeFig.unit }}</i></div>
              </div>
              <div class="local-tile">
                <div class="local-tile-label">有歌词</div>
                <div class="local-tile-figure"><b>{{ localInfo?.index.counts.lyric ?? 0 }}</b><i>首</i></div>
              </div>
              <div class="local-tile">
                <div class="local-tile-label">有封面专辑</div>
                <div class="local-tile-figure"><b>{{ localInfo?.index.albumsWithCover ?? 0 }}</b><i>张</i></div>
              </div>
            </div>
          </div>

          <div class="local-tiles-group">
            <div class="local-tiles-head">本地缓存（NAS 磁盘）</div>
            <div class="local-tiles local-tiles-wide">
              <div class="local-tile local-tile-wide" :class="{ 'is-live': localInfo?.coverWarm?.running }">
                <div class="local-tile-label"><i class="local-tile-dot"></i>封面本地缓存</div>
                <div class="local-tile-figure">
                  <b>{{ localInfo?.coverWarm?.total ? `${localInfo.coverWarm.done} / ${localInfo.coverWarm.total}` : '—' }}</b>
                  <i v-if="localInfo?.coverWarm?.total">张</i>
                </div>
                <div class="local-tile-sub" :title="coverWarmText">{{ coverWarmSub }}</div>
                <div class="cache-bar local-tile-bar"><span :style="{ width: coverWarmPct + '%' }"></span></div>
              </div>
              <div class="local-tile local-tile-wide" :class="{ 'is-live': localInfo?.avatarWarm?.running }">
                <div class="local-tile-label"><i class="local-tile-dot"></i>头像本地缓存</div>
                <div class="local-tile-figure">
                  <b>{{ localInfo?.avatarWarm?.total ? `${localInfo.avatarWarm.done} / ${localInfo.avatarWarm.total}` : '—' }}</b>
                  <i v-if="localInfo?.avatarWarm?.total">位</i>
                </div>
                <div class="local-tile-sub" :title="avatarWarmText">{{ avatarWarmSub }}</div>
                <div class="cache-bar local-tile-bar"><span :style="{ width: avatarWarmPct + '%' }"></span></div>
              </div>
              <div class="local-tile local-tile-wide" :class="{ 'is-live': localInfo?.albumCoverWarm?.running }">
                <div class="local-tile-label"><i class="local-tile-dot"></i>缺封面专辑补图</div>
                <div class="local-tile-figure">
                  <b>{{ missingCoverFig }}</b>
                  <i v-if="localInfo?.albumCoverAuto || localInfo?.albumCoverWarm?.total">张</i>
                </div>
                <div class="local-tile-sub" :title="missingCoverText">{{ missingCoverSub }}</div>
                <div class="cache-bar local-tile-bar"><span :style="{ width: missingCoverPct + '%' }"></span></div>
              </div>
            </div>
          </div>

          <div v-if="localInfo?.refresh?.running" class="cache-meters">
            <div class="cache-meter">
              <div class="cache-meter-top">
                <span>正在扫描目录</span>
                <span>{{ localInfo.refresh.progress?.dirs ?? 0 }} 个目录 · {{ localInfo.refresh.progress?.audio ?? 0 }} 首</span>
              </div>
              <div class="cache-bar is-indeterminate"><span></span></div>
            </div>
          </div>
          <div v-if="localInfo && !localInfo.enabled" class="admin-hint local-hint">本地曲库已在配置中关闭。</div>
          <div v-else-if="localInfo?.index?.stale" class="admin-hint local-hint">当前索引为旧版本格式（缺少实际封面/歌词文件名），建议点「刷新本地曲库索引」重扫一次；旧索引仍可播放，封面会自动探测兜底。</div>
          <div v-else-if="localInfo && !localInfo.hasCredentials" class="admin-hint local-hint">尚未配置 CD2 WebDAV 只读账号（data/local-library.json），刷新会失败。</div>
          <!-- 操作按钮：玻璃态次级按钮（主操作仅用主题色文字强调层级，不做实心） -->
          <div class="local-actions">
            <button class="admin-glass-btn" :class="localInfo?.refresh?.running ? 'is-danger' : 'is-primary'"
              :disabled="busy === 'local-cancel' || (localInfo?.refresh?.running ? false : (!!busy || !localInfo?.enabled))"
              :title="localInfo?.refresh?.running ? '中止后本次扫描结果直接丢弃，继续用当前索引' : '全量重扫所有启用目录'"
              @click="localInfo?.refresh?.running ? cancelLocalScan() : refreshLocal()">
              <svg v-if="localInfo?.refresh?.running" class="admin-glass-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
              <svg v-else class="admin-glass-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.6-5.9M20 4v5h-5" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>
              {{ localInfo?.refresh?.running ? (localInfo.refresh.cancelRequested ? '正在停止…' : '中止扫描（保留原索引）') : (busy === 'local-refresh' ? '启动中…' : '刷新本地曲库索引') }}
            </button>
            <button class="admin-glass-btn" :disabled="!!busy || localInfo?.coverWarm?.running || !localInfo?.enabled || !localInfo?.index?.exists" @click="warmCovers">
              <svg class="admin-glass-ico" viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="4.5" width="17" height="15" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M3.5 15.5l4.6-4.2a1.6 1.6 0 0 1 2.2 0l3.1 2.9m-1.4-1.3 2-1.8a1.6 1.6 0 0 1 2.2 0l4.3 4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>
              {{ localInfo?.coverWarm?.running ? '预热中…' : (busy === 'local-warm' ? '启动中…' : '预热专辑封面缓存') }}
            </button>
            <button class="admin-glass-btn" :disabled="!!busy || localInfo?.avatarWarm?.running || !localInfo?.enabled || !localInfo?.index?.exists" @click="warmAvatars">
              <svg class="admin-glass-ico" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8.5" r="3.6" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M4.8 19.5a7.2 7.2 0 0 1 14.4 0" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>
              {{ localInfo?.avatarWarm?.running ? '预热中…' : (busy === 'local-warm-avatars' ? '启动中…' : '预热歌手头像缓存') }}
            </button>
            <button class="admin-glass-btn" :disabled="!!busy || localInfo?.coverWarm?.running || localInfo?.avatarWarm?.running || localInfo?.albumCoverWarm?.running || !localInfo?.enabled || !localInfo?.index?.exists" @click="warmMissingCovers">
              <svg class="admin-glass-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.5l1.7 4.3 4.3 1.7-4.3 1.7L12 15.5l-1.7-4.3L6 9.5l4.3-1.7z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M18.5 15.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>
              {{ localInfo?.albumCoverWarm?.running ? '补图中…' : (busy === 'local-warm-missing' ? '启动中…' : '补齐缺封面专辑') }}
            </button>
          </div>
        </div>
      </div>

      <!-- ============ 系统：外观配置 + 运行时信息 + 协议连接 ============ -->
      <div v-else :id="`panel-${activeTab}`" class="admin-panel" role="tabpanel" :aria-labelledby="`tab-${activeTab}`">
        <div class="section-head">
          <div class="section-title">
            <span class="eyebrow-kicker">Appearance</span>
            <div class="section-title-line">
              <h2>登录页样式</h2>
              <span class="section-sub">选择后对所有用户生效，下次登录即可看到</span>
            </div>
          </div>
        </div>
        <div class="login-style-grid">
          <button
            v-for="s in loginStyles"
            :key="s.key"
            class="login-style-card"
            :class="{ active: store.loginStyle === s.key }"
            :disabled="!!switchingStyle"
            @click="chooseLoginStyle(s.key)"
          >
            <span class="ls-preview" :style="{ background: `linear-gradient(135deg, ${s.swatch[0]}, ${s.swatch[1]})` }">
              <span class="ls-mini-card">
                <span class="ls-mini-logo" :style="{ background: s.swatch[2] }"></span>
                <span class="ls-mini-line"></span><span class="ls-mini-line short"></span>
                <span class="ls-mini-btn" :style="{ background: s.swatch[1] }"></span>
              </span>
              <span v-if="store.loginStyle === s.key" class="ls-check">✓</span>
            </span>
            <span class="ls-meta">
              <strong>{{ s.label }}</strong>
              <span>{{ s.desc }}</span>
            </span>
          </button>
        </div>

        <div class="admin-two-col admin-system-cards">
          <div class="card admin-card">
            <div class="card-title">系统信息</div>
            <div class="admin-kv-row"><span>版本</span><span>v{{ overview?.service.version ?? '—' }}</span></div>
            <div class="admin-kv-row"><span>运行时</span><span>{{ overview?.service.node ?? '—' }}</span></div>
            <div class="admin-kv-row"><span>运行时长</span><span>{{ overview ? uptime(overview.service.uptimeSec) : '—' }}</span></div>
            <div class="admin-kv-row"><span>监听端口</span><span>{{ overview?.service.port ?? '—' }}</span></div>
            <div class="admin-kv-row admin-kv-path"><span>数据目录</span><span :title="overview?.service.dataDir">{{ overview?.service.dataDir || '—' }}</span></div>
            <div class="admin-kv-row admin-kv-path"><span>音乐目录</span><span :title="overview?.service.musicDir">{{ overview?.service.musicDir || '—' }}</span></div>
          </div>

          <!-- Subsonic 连接信息：对接播放器时一键复制 -->
          <div class="card admin-card">
            <div class="card-title">Subsonic 连接信息</div>
            <div class="admin-kv-row">
              <span>服务器地址</span>
              <span class="admin-copy-group">
                <code class="admin-copy-code" :title="store.subsonicUrl">{{ store.subsonicUrl }}</code>
                <button class="admin-icon-btn" title="复制地址" @click="copyText(store.subsonicUrl, '地址')">⧉</button>
              </span>
            </div>
            <div class="admin-kv-row">
              <span>用户名</span>
              <span class="admin-copy-group">
                <code class="admin-copy-code">{{ store.me?.username || '' }}</code>
                <button class="admin-icon-btn" title="复制用户名" @click="copyText(store.me?.username || '', '用户名')">⧉</button>
              </span>
            </div>
            <div class="admin-kv-row">
              <span>专用密码</span>
              <span class="admin-copy-group">
                <code class="admin-copy-code">{{ store.me?.subsonicPass || '' }}</code>
                <button class="admin-icon-btn" title="复制密码" @click="copyText(store.me?.subsonicPass || '', '密码')">⧉</button>
              </span>
            </div>
            <div class="admin-kv-row">
              <span>接口路径</span>
              <span class="admin-copy-group">
                <code class="admin-copy-code" title="Subsonic / OpenSubsonic 接口前缀">/rest</code>
                <button class="admin-icon-btn" title="复制接口路径" @click="copyText('/rest', '接口路径')">⧉</button>
              </span>
            </div>
            <div class="admin-kv-row">
              <span>协议</span>
              <span>Subsonic / OpenSubsonic</span>
            </div>
            <button class="admin-subsonic" :disabled="!!busy" @click="store.resetSubsonicPass()">重置 Subsonic 密码</button>
          </div>
        </div>

        <div class="admin-capabilities admin-capabilities-wide">
          <strong>已启用能力</strong>
          <p>got 下载队列 · p-queue 并发限流 · ID3 洗版 · Docker 部署配置。前端 Vite + Vue3 + Pinia + TypeScript。</p>
        </div>
      </div>
    </template>

    <!-- 通用弹窗：添加音源 / 新增用户 / 编辑用户 / 挂载目录 -->
    <Teleport to="body">
      <div v-if="modal" class="admin-modal-mask" @click.self="closeModal">
        <div class="admin-modal" role="dialog" aria-modal="true">
          <div class="admin-modal-head">
            <h3>{{ modal === 'source' ? '添加音源' : modal === 'user-add' ? '新增用户' : modal === 'mount' ? (mountForm.id ? '编辑挂载目录' : '添加挂载目录') : '编辑用户' }}</h3>
            <button class="admin-icon-btn" title="关闭" @click="closeModal">✕</button>
          </div>
          <div class="admin-modal-body">
            <template v-if="modal === 'mount'">
              <label class="admin-field"><span>目录名称</span><input v-model="mountForm.name" placeholder="选完目录可自动带出，也可自填" /></label>

              <!-- 防呆：CD2 路径以「逐级点选」为主入口，手填仅作兜底 -->
              <div class="admin-field admin-field-col mount-picker">
                <span class="mount-picker-label">CD2 虚拟根路径 <em>点选目录，不用手敲</em></span>
                <div class="mount-picker-current" :class="{ empty: !mountForm.davRoot }">
                  <span class="mount-picker-path" :title="mountForm.davRoot">{{ mountForm.davRoot || '尚未选择目录' }}</span>
                  <button class="admin-mini-btn" :disabled="!!busy" @click="openBrowse">{{ mountForm.davRoot ? '更换目录' : '浏览选择目录' }}</button>
                </div>

                <div v-if="browseOpen" class="mount-browser">
                  <div class="mount-browser-bar">
                    <button class="admin-mini-btn" :disabled="browseLoading" title="回到根目录" @click="browseRoot">⌂ 根</button>
                    <button class="admin-mini-btn" :disabled="browseLoading || !browsePath" title="返回上一级" @click="browseUp">↑ 上级</button>
                    <span class="mount-browser-crumbs">
                      <button @click="browseCrumb(-1)">全部云盘</button>
                      <template v-for="(seg, i) in browseTrail" :key="i">
                        <span class="crumb-sep">/</span>
                        <button @click="browseCrumb(i)">{{ seg }}</button>
                      </template>
                    </span>
                  </div>
                  <div class="mount-browser-list">
                    <div v-if="browseLoading" class="mount-browser-empty">正在读取目录…</div>
                    <div v-else-if="browseError" class="mount-browser-empty is-error">{{ browseError }}</div>
                    <div v-else-if="!browseDirs.length" class="mount-browser-empty">这一层没有子目录（当前已是可选目录，点下方「选择当前目录」）</div>
                    <button v-for="d in browseDirs" :key="d.path" class="mount-browser-item" @click="browseInto(d)">
                      <span class="mount-browser-icon">📁</span>
                      <span class="mount-browser-name">{{ d.name }}</span>
                      <span class="mount-browser-arrow">›</span>
                    </button>
                  </div>
                  <div class="mount-browser-foot">
                    <span class="mount-browser-now" :title="browsePath">当前：{{ browsePath || '（根目录，请选择云盘）' }}</span>
                    <button class="admin-mini-btn is-primary" :disabled="browseLoading || !!browseError || !browsePath" @click="pickBrowsePath">选择当前目录</button>
                  </div>
                </div>

                <details class="mount-manual">
                  <summary>手动输入路径（不推荐，容易出错）</summary>
                  <input v-model="mountForm.davRoot" class="admin-code" placeholder="115open(336430593)/700 - 套装精品大包/吉辰音乐大包V9版本" spellcheck="false" />
                  <p class="admin-hint">路径为 CD2 虚拟根下的完整路径（以云盘名开头，不带前导 /）。优先用上方点选。</p>
                </details>
              </div>

              <label class="admin-field admin-check"><input v-model="mountForm.enabled" type="checkbox" /><span>启用该目录（关闭后曲目从曲库移除，索引数据保留）</span></label>
              <p class="admin-hint">保存后点该目录卡片的「重扫」即可纳入曲目（只扫这一个目录，不影响其它）。</p>
            </template>
            <template v-else-if="modal === 'source'">
              <label class="admin-field"><span>文件名</span><input v-model="form.name" placeholder="例如 my-source（自动补 .js）" /></label>
              <label class="admin-field admin-field-col"><span>LX / 洛雪音源脚本内容</span>
                <textarea v-model="form.code" class="admin-code" placeholder="粘贴音源 JS 代码…" spellcheck="false"></textarea>
              </label>
              <p class="admin-hint">脚本将保存为 sources/ 下的独立文件并立即启用，可随时在列表中停用或删除。</p>
            </template>
            <template v-else>
              <div v-if="modal === 'user-edit'" class="admin-field admin-avatar-row">
                <span>头像</span>
                <div class="admin-avatar-edit">
                  <img :src="editAvatarUrl" class="admin-avatar-preview" alt="用户头像预览" />
                  <button class="admin-mini-btn" :disabled="!!busy" @click="randomizeAvatar">{{ busy === 'avatar' ? '生成中…' : '切换随机头像' }}</button>
                </div>
                <p class="admin-hint">点击立即换成一个新的内置 SVG 图案（12 配色 × 10 图案）；若之前上传过头像会被清除。</p>
              </div>
              <label class="admin-field"><span>用户名</span><input v-model="form.name" placeholder="登录账号" /></label>
              <label class="admin-field"><span>{{ modal === 'user-edit' ? '新密码' : '密码' }}</span>
                <input v-model="form.password" type="password" :placeholder="modal === 'user-edit' ? '留空表示不修改' : '至少 6 位'" />
              </label>
              <label class="admin-field admin-check"><input v-model="form.isAdmin" type="checkbox" /><span>设为管理员</span></label>
            </template>
          </div>
          <div class="admin-modal-foot">
            <button class="admin-mini-btn" @click="closeModal">取消</button>
            <button class="admin-primary-btn" :disabled="!!busy" @click="modal === 'source' ? addSource() : modal === 'mount' ? saveMounts() : saveUser()">
              {{ busy ? '处理中…' : '确定' }}
            </button>
          </div>
        </div>
      </div>
    </Teleport>
  </section>
</template>
