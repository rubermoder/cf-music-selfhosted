<script setup lang="ts">
/** 我的音乐：自建歌单网格 + 我喜欢的 + 歌单详情（局部展开）；Subsonic 连接信息独立为同层 tab */
import { computed, ref } from 'vue';
import { useAppStore } from '../stores/app';
import { api, coverUrl } from '../api';
import CoverArt from './CoverArt.vue';
import PlaylistPlaceholder from './PlaylistPlaceholder.vue';
import DownloadButton from './DownloadButton.vue';
import DailyCover from './DailyCover.vue';
import { DAILY_PLAYLIST_NAME, dailyCoverDate, dailyTracksFor } from '../daily';

type PlaylistTab = 'songs' | 'connect';
const playlistTabs: { key: PlaylistTab; label: string }[] = [
  { key: 'songs', label: '我的歌单' },
  { key: 'connect', label: '手机客户端连接' },
];
const activeTab = ref<PlaylistTab>('songs');

const store = useAppStore();
const newName = ref('');
const detailName = computed(() => store.openPlaylistName);
/** 每日推荐：虚拟歌单（当天 12 首由 daily.ts 按日期种子生成），与发现页每日推荐卡片完全一致 */
const today = ref(new Date());
const isDaily = computed(() => detailName.value === DAILY_PLAYLIST_NAME);
const daily = computed(() => (isDaily.value ? dailyTracksFor(store, today.value) : { tracks: [], local: false }));
const dailyLabel = computed(() => dailyCoverDate(today.value).label);
const favoriteKeys = computed(() => store.playlist.favorite || []);
const customLists = computed(() => Object.keys(store.playlist.lists || {}));

/** 曲库 key → 条目索引：歌单逐首解析时避免对 3 万首曲库做线性扫描 */
const libIndex = computed(() => {
  const m = new Map<string, any>();
  for (const s of store.library) m.set(s.key, s);
  return m;
});

/** 从曲库 + 歌单元数据解析一首引用歌曲（未入库也能展示，点播时按需解析） */
function resolveSong(key: string) {
  const lib = libIndex.value.get(key);
  const meta = store.playlist.meta?.[key] || {};
  const platform = lib?.platform || meta.platform || String(key).split(':')[0] || '';
  const songId = lib?.songId || meta.songId || String(key).split(':').slice(1).join(':');
  return {
    key,
    title: meta.title || lib?.title || key,
    artist: meta.artist || lib?.artist || '',
    album: meta.album || lib?.album || '',
    cover: meta.cover || lib?.cover || '',
    platform, songId,
    inLibrary: !!lib,
  };
}

const favoriteSongs = computed(() => favoriteKeys.value.map(resolveSong));
/** 详情页歌曲：模板里只读这一份，避免同一份数据在一次渲染中被重复解析多遍 */
const detailSongs = computed(() => {
  if (isDaily.value) {
    return daily.value.tracks.map((t) => ({
      key: t.key, title: t.title, artist: t.artist, album: t.album || '', cover: t.cover || '',
      platform: t.raw?.platform || String(t.key).split(':')[0] || '',
      songId: t.raw?.songId || String(t.key).split(':').slice(1).join(':'),
      inLibrary: t.local,
    }));
  }
  return detailName.value ? songsOf(detailName.value) : [];
});

/** 歌单详情里的歌曲：同样用 meta + 曲库解析 */
function songsOf(list: string) {
  const keys = list === 'favorite' ? favoriteKeys.value : (store.playlist.lists?.[list] || []);
  return keys.map(resolveSong);
}

/** 歌单封面拼贴：取前 4 首有曲库封面的歌拼成 2×2 */
function coversOf(list: string) {
  const keys = list === 'favorite' ? favoriteKeys.value : (store.playlist.lists?.[list] || []);
  const covers = keys.slice(0, 4).map((key) => libIndex.value.get(key)?.cover || '').filter(Boolean);
  return covers.slice(0, 4);
}

/** 未入库歌曲：按 meta 构造 Song 走 playSong（自动解析入库；已有下载版会自动命中高音质） */
function play(item: any) {
  // 每日推荐：直接用 daily.ts 产出的原始条目播放（本地曲库 / 在线新歌各走各的链路）
  if (isDaily.value) {
    const t = daily.value.tracks.find((x) => x.key === item.key);
    if (t) { if (t.local) store.playLibrarySong(t.raw); else store.playSong(t.raw); return; }
  }
  const lib = libIndex.value.get(item.key);
  if (lib) { store.playLibrarySong(lib); return; }
  if (!item.platform || !item.songId) { store.showToast('缺少音源信息，无法播放'); return; }
  store.playSong({
    id: item.key, key: item.key, title: item.title, artist: item.artist, album: item.album || '',
    cover: item.cover, duration: 0, durationText: '', platform: item.platform,
    platformName: '', songId: item.songId, qualities: [], sourceCount: 1,
    sources: [{ platform: item.platform, songId: item.songId, key: item.key, platformName: '', qualities: [] }],
    _active: 0, _quality: '320k',
  } as any);
}

/**
 * 与在线歌单 SongTable 一致：桌面双击行播放，移动端（<=680px）整行单击播放。
 * 行内「播放/移除」按钮的点击不算「点行」，防止重复触发；按钮自身用 @dblclick.stop 拦住冒泡。
 */
function onRowClick(s: any, e: MouseEvent) {
  if (!window.matchMedia('(max-width: 680px)').matches) return;
  const el = e.target as HTMLElement | null;
  if (el?.closest('button, a')) return;
  play(s);
}

function playAll(list: string) {
  if (isDaily.value) {
    if (!daily.value.tracks.length) { store.showToast('曲库还在准备中，稍后再试'); return; }
    store.playAll(daily.value.tracks.map((t) => t.raw), daily.value.local);
    return;
  }
  const songs = songsOf(list);
  if (!songs.length) { store.showToast('这个歌单还没有歌曲'); return; }
  store.playAll(songs as any[], false);
}

/** 引用项 → 完整 Song：批量下载链路需要 sources / platform / songId 才能解析音源 */
function toSong(item: any) {
  const lib = libIndex.value.get(item.key);
  const platform = item.platform || lib?.platform || '';
  const songId = item.songId || lib?.songId || '';
  const qualities = lib?.download?.quality ? [lib.download.quality] : (lib?.qualities || []);
  return {
    id: item.key, key: item.key, libraryKey: item.key,
    title: item.title, artist: item.artist, album: item.album || lib?.album || '',
    cover: item.cover, duration: lib?.duration || 0, durationText: '',
    platform, platformName: '', songId, qualities, sourceCount: 1,
    sources: [{ platform, songId, key: item.key, platformName: '', qualities }],
    _active: 0, _quality: qualities[0] || '320k',
  } as any;
}

/** 音质浮层锚点：优先选已入库带音质的曲目，保证浮层能列出候选档位 */
const downloadAnchor = computed(() => {
  const list = detailSongs.value;
  const anchor = list.find((s: any) => libIndex.value.get(s.key)?.download?.quality)
    || list.find((s: any) => s.platform && s.songId)
    || list[0];
  return anchor ? toSong(anchor) : null;
});

/** 整份歌单下载：复用专辑的串行限频链路（每首 2500ms，已下载自动跳过） */
function downloadWholePlaylist(quality: string) {
  const list = detailSongs.value;
  if (!list.length) { store.showToast('这个歌单还没有歌曲'); return; }
  const usable = list.filter((s: any) => s.platform && s.songId);
  if (usable.length !== list.length) store.showToast(`${list.length - usable.length} 首缺少音源信息，将跳过`, 4000);
  if (!usable.length) return;
  store.downloadPlaylist(usable.map(toSong) as any[], quality);
}

async function createList() {
  const name = newName.value.trim();
  if (!name) { store.showToast('请输入歌单名'); return; }
  if (await store.createPlaylist(name)) newName.value = '';
}

function openList(name: string) { store.openPlaylist(name); }
function back() { store.closePlaylist(); }
function removeSong(key: string, list: string) { store.removeFromPlaylist(key, list); }

/** 自建歌单自定义封面 URL（后端存本地文件，直连不走外网封面代理） */
const coverUploading = ref(false);
/** 封面加载失败记录：自定义封面失效 / 拼贴单张失效时回退到渐变占位图，杜绝破图标 */
const coverFailed = ref<Record<string, boolean>>({});
const tileFailed = ref<Record<string, boolean>>({});
/** 自定义封面的缓存击穿时间戳：只在上传成功后刷新，避免每次渲染都变导致图片反复重载 */
const coverStamp = ref<Record<string, number>>({});
function customCoverUrl(name: string): string {
  if (coverFailed.value[name]) return '';
  return (store.playlist as any).covers?.[name]
    ? `/api/playlist/cover?list=${encodeURIComponent(name)}&t=${coverStamp.value[name] || 0}`
    : '';
}
function onCoverError(name: string) { coverFailed.value = { ...coverFailed.value, [name]: true }; }
function onTileError(name: string, cover: string) {
  tileFailed.value = { ...tileFailed.value, [`${name}|${cover}`]: true };
}
/** 可用拼贴封面：滤掉加载失败的单张 */
function validCovers(list: string) {
  return coversOf(list).filter((c) => !tileFailed.value[`${list}|${c}`]);
}
async function uploadCover(event: Event, name: string) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = ''; // 允许重复选同一张
  if (!file) return;
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) { store.showToast('仅支持 JPG/PNG/WEBP 图片'); return; }
  if (file.size > 5 * 1024 * 1024) { store.showToast('图片不能超过 5MB'); return; }
  coverUploading.value = true;
  try {
    const dataUrl: string = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
    // 直接 fetch 避免 api() 强加 JSON header 之外的行为差异
    const r = await fetch('/api/playlist/cover', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ list: name, image: dataUrl }),
    });
    const j = await r.json();
    if (!j.ok) { store.showToast('封面上传失败：' + (j.error || '未知错误')); return; }
    if (coverFailed.value[name]) { const m = { ...coverFailed.value }; delete m[name]; coverFailed.value = m; }
    coverStamp.value = { ...coverStamp.value, [name]: Date.now() };
    await store.loadPlaylist();
    store.showToast('封面已更新');
  } catch {
    store.showToast('封面上传失败，请重试');
  } finally {
    coverUploading.value = false;
  }
}
function copy(text: string) {
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(text).then(() => store.showToast('已复制')).catch(() => fallbackCopy(text));
  } else fallbackCopy(text);
}
function fallbackCopy(text: string) {
  const ta = document.createElement('textarea');
  ta.value = text; document.body.appendChild(ta); ta.select();
  try { document.execCommand('copy'); store.showToast('已复制'); } catch { store.showToast('复制失败'); }
  document.body.removeChild(ta);
}

/* ---- 导入外部歌单：链接解析 → 预览 → 新建/合并，封面由后端缓存到本地 ---- */
const importOpen = ref(false);
const importLink = ref('');
const importPlatform = ref('');
const importParsing = ref(false);
const importBusy = ref(false);
const importError = ref('');
const importPreview = ref<any>(null);
const importName = ref('');
const importMode = ref<'new' | 'merge'>('new');
const importTarget = ref('');
const IMPORT_PLATFORMS = [
  { value: '', label: '自动识别（推荐）' },
  { value: 'wy', label: '网易云音乐' },
  { value: 'tx', label: 'QQ音乐' },
  { value: 'kg', label: '酷狗音乐' },
  { value: 'kw', label: '酷我音乐' },
];

function openImport() {
  importOpen.value = true;
  importLink.value = '';
  importPlatform.value = '';
  importPreview.value = null;
  importName.value = '';
  importMode.value = 'new';
  importTarget.value = '';
  importError.value = '';
}
function closeImport() {
  if (importParsing.value || importBusy.value) return;
  importOpen.value = false;
}
async function parseImport() {
  if (!importLink.value.trim()) { store.showToast('请粘贴歌单链接'); return; }
  importParsing.value = true;
  importError.value = '';
  importPreview.value = null;
  const r = await api<any>('/api/playlist/import/preview', {
    method: 'POST',
    body: JSON.stringify({ link: importLink.value.trim(), platform: importPlatform.value }),
  });
  importParsing.value = false;
  if (!r.ok) { importError.value = r.error || '解析失败'; return; }
  importPreview.value = r.data;
  importName.value = r.data?.name || '';
  if (customLists.value.includes(importName.value)) {
    importMode.value = 'merge';
    importTarget.value = importName.value;
  }
}
async function confirmImport() {
  const p = importPreview.value;
  if (!p) return;
  const name = importName.value.trim();
  if (!name) { store.showToast('请填写歌单名'); return; }
  if (importMode.value === 'merge' && !importTarget.value) { store.showToast('请选择要合并的歌单'); return; }
  importBusy.value = true;
  const r = await api<any>('/api/playlist/import', {
    method: 'POST',
    body: JSON.stringify({
      link: importLink.value.trim(), platform: importPlatform.value,
      name: importMode.value === 'merge' ? importTarget.value : name,
      mode: importMode.value,
    }),
  });
  importBusy.value = false;
  if (!r.ok) { store.showToast(r.error || '导入失败', 5000); return; }
  await store.loadPlaylist();
  importOpen.value = false;
  const d = r.data || {};
  store.showToast(`已导入 ${d.added ?? 0} 首${d.coverCached ? '，封面已缓存' : ''}（已匹配 ${d.matched ?? 0} / ${p.loadedTrackCount ?? p.tracks?.length ?? 0} 首）`, 5000);
}
</script>

<template>
  <section class="page pl-page">
    <!-- 详情视图 -->
    <template v-if="detailName">
      <button class="pl-back" @click="isDaily ? store.back() : back()">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6" /></svg>
        {{ isDaily ? '返回发现音乐' : '返回我的音乐' }}
      </button>
      <div class="pl-detail-hero">
        <div class="pl-detail-cover">
          <DailyCover v-if="isDaily" :date="today" class="pl-daily-cover" />
          <img v-else-if="customCoverUrl(detailName)" :src="customCoverUrl(detailName)" alt="歌单封面" class="pl-custom-cover" @error="onCoverError(detailName)">
          <template v-else-if="validCovers(detailName).length">
            <img v-for="(c, i) in validCovers(detailName).slice(0, 4)" :key="i" :src="coverUrl(c)" alt="" class="pl-mosaic-tile" @error="onTileError(detailName, c)">
          </template>
          <PlaylistPlaceholder v-else :name="detailName" />
          <label v-if="!isDaily" class="pl-cover-upload" :class="{ busy: coverUploading }" title="上传自定义封面">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>
            <input type="file" accept="image/jpeg,image/png,image/webp" :disabled="coverUploading" @change="uploadCover($event, detailName)">
          </label>
        </div>
        <div class="pl-detail-meta">
          <h1>{{ detailName === 'favorite' ? '我喜欢的音乐' : detailName }}</h1>
          <p class="pl-detail-sub">{{ isDaily ? `每天 12 首 · ${dailyLabel} · 每日更新` : `${detailSongs.length} 首歌曲` }}</p>
          <div class="pl-detail-actions">
            <button class="pl-primary" @click="playAll(detailName)">▶ 播放全部</button>
            <!-- 每日推荐都是本地曲库歌曲，不需要再下载 -->
            <DownloadButton
              v-if="detailSongs.length && !isDaily"
              :song="downloadAnchor"
              menu-id="playlist-detail"
              variant="action"
              label="下载歌单"
              :on-pick="downloadWholePlaylist"
              :external-busy="!!store.albumDownloading"
            />
            <span v-if="store.albumDownloading" class="pl-dl-progress">
              下载中 {{ store.albumDownloading.done }}/{{ store.albumDownloading.total }} · {{ store.albumDownloading.current }}
            </span>
          </div>
        </div>
      </div>

      <div class="pl-track-card">
        <div class="pl-track-head">
          <span class="pl-col pl-col-idx">#</span>
          <span class="pl-col pl-col-title">标题</span>
          <span class="pl-col pl-col-artist">歌手</span>
          <span class="pl-col pl-col-album">专辑</span>
          <span class="pl-col pl-col-op">操作</span>
        </div>
        <div v-if="detailSongs.length" class="pl-track-list">
          <div v-for="(s, i) in detailSongs" :key="s.key" class="pl-track-row" @click="onRowClick(s, $event)" @dblclick="play(s)">
            <span class="pl-col pl-col-idx">
              <span class="pl-idx-num">{{ i + 1 }}</span>
              <button class="pl-row-play" :disabled="!s.inLibrary && !(s.platform && s.songId)" :title="s.inLibrary ? '播放' : '未入库，点击按音源解析播放'" @click.stop="play(s)" @dblclick.stop>▶</button>
            </span>
            <span class="pl-col pl-col-title">
              <CoverArt v-if="s.cover" :raw="s.cover" :label="s.title" class="pl-track-cover" />
              <span v-else class="pl-track-cover pl-track-cover-empty">♪</span>
              <span class="pl-track-name" :title="s.title">{{ s.title }}</span>
            </span>
            <span class="pl-col pl-col-artist" :title="s.artist">{{ s.artist }}</span>
            <span class="pl-col pl-col-album" :title="s.album">{{ s.album }}</span>
            <span class="pl-col pl-col-op">
              <button v-if="!isDaily" class="pl-mini" @click.stop="removeSong(s.key, detailName)" @dblclick.stop>移除</button>
              <span v-else class="pl-daily-tag">今日</span>
            </span>
          </div>
        </div>
        <div v-else class="pl-empty-inline">这个歌单还是空的，去发现音乐或在线歌单收藏歌曲吧</div>
      </div>
    </template>

    <!-- 概览视图 -->
    <template v-else>
      <div class="pl-hero">
        <div class="pl-hero-disc"><div class="pl-hero-hole"></div></div>
        <div class="pl-hero-text">
          <h1>我的音乐</h1>
          <p>收藏你喜欢的歌曲与歌单，随时畅听</p>
        </div>
        <div class="pl-hero-stats">
          <div class="pl-stat"><strong>{{ favoriteKeys.length }}</strong><span>我喜欢的</span></div>
          <div class="pl-stat"><strong>{{ customLists.length }}</strong><span>自建歌单</span></div>
        </div>
      </div>

      <!-- 同层子 tab：音乐收藏与设备连接功能异构，分面呈现（复用发现页胶囊 tab 样式，全站统一） -->
      <div class="discover-tabs" role="tablist">
        <button
          v-for="t in playlistTabs"
          :key="t.key"
          class="discover-tab"
          :class="{ active: activeTab === t.key }"
          role="tab"
          :aria-selected="activeTab === t.key"
          @click="activeTab = t.key"
        >{{ t.label }}</button>
      </div>

      <template v-if="activeTab === 'songs'">
      <div class="pl-section-head">
        <h3>我的歌单 <span class="card-count">{{ customLists.length + 1 }}</span></h3>
        <div class="pl-create">
          <button class="pl-mini pl-import-btn" @click="openImport">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12m0 0 4-4m-4 4-4-4M4 17v3h16v-3"/></svg>
            导入歌单
          </button>
          <input v-model="newName" placeholder="新建歌单名" maxlength="40" @keyup.enter="createList">
          <button class="pl-mini pl-create-btn" @click="createList">＋ 新建</button>
        </div>
      </div>
      <div class="pl-grid">
        <!-- 我喜欢的（固定卡片） -->
        <button class="pl-card pl-card-favorite" @click="openList('favorite')">
          <div class="pl-card-cover">
            <div class="pl-fav-icon">
              <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 21s-8-4.8-8-10.2A4.6 4.6 0 0 1 12 7.4a4.6 4.6 0 0 1 8 3.4C20 16.2 12 21 12 21Z"/></svg>
            </div>
          </div>
          <div class="pl-card-info">
            <div class="pl-card-title">我喜欢的音乐</div>
            <div class="pl-card-sub">{{ favoriteKeys.length }} 首 · 系统歌单</div>
          </div>
        </button>
        <!-- 自建歌单 -->
        <div v-for="name in customLists" :key="name" class="pl-card" role="button" tabindex="0" @click="openList(name)" @keyup.enter="openList(name)">
          <div class="pl-card-cover">
            <img v-if="customCoverUrl(name)" :src="customCoverUrl(name)" alt="歌单封面" class="pl-custom-cover" @error="onCoverError(name)">
            <template v-else-if="validCovers(name).length">
              <img v-for="(c, i) in validCovers(name).slice(0, 4)" :key="i" :src="coverUrl(c)" alt="" class="pl-mosaic-tile" @error="onTileError(name, c)">
            </template>
            <PlaylistPlaceholder v-else :name="name" />
            <label class="pl-cover-upload" :class="{ busy: coverUploading }" title="上传自定义封面" @click.stop>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>
              <input type="file" accept="image/jpeg,image/png,image/webp" :disabled="coverUploading" @change="uploadCover($event, name)">
            </label>
          </div>
          <div class="pl-card-info">
            <div class="pl-card-title">{{ name }}</div>
            <div class="pl-card-sub">{{ songsOf(name).length }} 首歌曲</div>
          </div>
        </div>
      </div>

      <div class="pl-section-head">
        <h3>我喜欢的 <span class="card-count">{{ favoriteKeys.length }}</span></h3>
      </div>
      <div class="pl-track-card">
        <div class="pl-track-head">
          <span class="pl-col pl-col-idx">#</span>
          <span class="pl-col pl-col-title">标题</span>
          <span class="pl-col pl-col-artist">歌手</span>
          <span class="pl-col pl-col-album">专辑</span>
          <span class="pl-col pl-col-op">操作</span>
        </div>
        <div v-if="favoriteSongs.length" class="pl-track-list">
          <div v-for="(s, i) in favoriteSongs" :key="s.key" class="pl-track-row" @click="onRowClick(s, $event)" @dblclick="play(s)">
            <span class="pl-col pl-col-idx">
              <span class="pl-idx-num">{{ i + 1 }}</span>
              <button class="pl-row-play" :disabled="!s.inLibrary && !(s.platform && s.songId)" :title="s.inLibrary ? '播放' : '未入库，点击按音源解析播放'" @click.stop="play(s)" @dblclick.stop>▶</button>
            </span>
            <span class="pl-col pl-col-title">
              <CoverArt v-if="s.cover" :raw="s.cover" :label="s.title" class="pl-track-cover" />
              <span v-else class="pl-track-cover pl-track-cover-empty">♪</span>
              <span class="pl-track-name" :title="s.title">{{ s.title }}</span>
            </span>
            <span class="pl-col pl-col-artist" :title="s.artist">{{ s.artist }}</span>
            <span class="pl-col pl-col-album" :title="s.album">{{ s.album }}</span>
            <span class="pl-col pl-col-op">
              <button class="pl-mini" @click.stop="store.unfavorite(s.key)" @dblclick.stop>移除</button>
            </span>
          </div>
        </div>
        <div v-else class="pl-empty-inline">还没有收藏的歌曲，去发现音乐点 ♥ 收藏吧</div>
      </div>
      </template>

      <template v-else>
        <div class="pl-connect-panel">
          <div class="pl-connect-intro">
            <div class="pl-connect-icon">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <rect x="5" y="2" width="14" height="20" rx="3"/><path d="M11 18h2"/>
              </svg>
            </div>
            <div>
              <h3>在手机上听你的音乐</h3>
              <p>用音流、Feishin、Symfonium 等支持 Subsonic 的 App，填写下方信息即可连接共享曲库。大多数客户端会自动补上 /rest，填根地址即可。</p>
            </div>
          </div>
          <div class="card subsonic-card">
            <div class="conn-row"><span>服务器地址</span><code>{{ store.subsonicUrl }}</code><button class="pl-mini" @click="copy(store.subsonicUrl)">复制</button></div>
            <div class="conn-row"><span>用户名</span><code>{{ store.me?.username }}</code><button class="pl-mini" @click="copy(store.me?.username || '')">复制</button></div>
            <div class="conn-row"><span>密码</span><code>{{ store.me?.subsonicPass }}</code><button class="pl-mini" @click="copy(store.me?.subsonicPass || '')">复制</button></div>
            <div class="pl-connect-foot">
              <span class="conn-hint">密码仅用于客户端连接，可随时重置</span>
              <button class="mini-btn outline" @click="store.resetSubsonicPass()">重置密码</button>
            </div>
          </div>
        </div>
      </template>
    </template>
    <!-- 导入外部歌单弹窗 -->
    <div v-if="importOpen" class="pl-import-mask" @click.self="closeImport">
      <div class="pl-import-modal" role="dialog" aria-modal="true" aria-label="导入歌单">
        <div class="pl-import-head">
          <div>
            <h3>导入歌单</h3>
            <p>支持网易云音乐 / QQ音乐 / 酷狗 / 酷我公开歌单链接，封面自动缓存到本地</p>
          </div>
          <button class="pl-import-close" :disabled="importParsing || importBusy" aria-label="关闭" @click="closeImport">×</button>
        </div>

        <div class="pl-import-body">
          <div class="pl-import-linkrow">
            <input v-model.trim="importLink" placeholder="粘贴歌单分享链接或歌单 ID" :disabled="importParsing || importBusy" @keyup.enter="parseImport">
            <select v-model="importPlatform" :disabled="importParsing || importBusy" aria-label="歌单平台（选填）">
              <option v-for="p in IMPORT_PLATFORMS" :key="p.value" :value="p.value">{{ p.label }}</option>
            </select>
            <button class="pl-mini" :disabled="importParsing || importBusy || !importLink" @click="parseImport">{{ importParsing ? '解析中…' : '解析' }}</button>
          </div>
          <div v-if="importError" class="pl-import-error">{{ importError }}</div>

          <template v-if="importPreview">
            <div class="pl-import-preview">
              <img v-if="importPreview.coverUrl" :src="coverUrl(importPreview.coverUrl)" alt="歌单封面" class="pl-import-cover">
              <PlaylistPlaceholder v-else :name="importPreview.name || '导入歌单'" class="pl-import-cover" />
              <div class="pl-import-info">
                <div class="pl-import-title">{{ importPreview.name }}</div>
                <div class="pl-import-sub">{{ importPreview.platform }} · {{ importPreview.loadedTrackCount }} 首可导入 · 曲库中已匹配 {{ importPreview.matched }} 首</div>
                <div class="pl-import-tracklist">
                  <span v-for="(t, i) in importPreview.tracks.slice(0, 5)" :key="t.key">{{ i + 1 }}. {{ t.title }} — {{ t.artist }}</span>
                  <span v-if="importPreview.tracks.length > 5" class="pl-import-more">… 还有 {{ importPreview.tracks.length - 5 }} 首</span>
                </div>
                <div v-if="importPreview.isPartial" class="pl-import-warn">平台只返回部分曲目（{{ importPreview.loadedTrackCount }} / {{ importPreview.trackCount }}），可先导入这些再手动补齐</div>
              </div>
            </div>

            <div class="pl-import-options">
              <label class="pl-import-field"><span>歌单名</span><input v-model.trim="importName" maxlength="40" :disabled="importBusy"></label>
              <div class="pl-import-field">
                <span>导入方式</span>
                <div class="pl-import-modes">
                  <button :class="{ active: importMode === 'new' }" :disabled="importBusy" @click="importMode = 'new'">新建歌单</button>
                  <button :class="{ active: importMode === 'merge' }" :disabled="importBusy" @click="importMode = 'merge'">合并到现有</button>
                </div>
              </div>
              <label v-if="importMode === 'merge'" class="pl-import-field"><span>目标歌单</span>
                <select v-model="importTarget" :disabled="importBusy">
                  <option value="" disabled>请选择歌单</option>
                  <option v-for="n in customLists" :key="n" :value="n">{{ n }}</option>
                </select>
              </label>
            </div>
          </template>
        </div>

        <div class="pl-import-foot">
          <button class="pl-mini" :disabled="importParsing || importBusy" @click="closeImport">取消</button>
          <button class="pl-primary" :disabled="!importPreview || importBusy" @click="confirmImport">{{ importBusy ? '导入中…' : '确认导入' }}</button>
        </div>
      </div>
    </div>
  </section>
</template>
