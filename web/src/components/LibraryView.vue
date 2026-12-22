<script setup lang="ts">
/** 共享曲库：服务端分页/懒加载 + 歌手/专辑归档 + 搜索排序 + 歌曲列表 */
import { computed, ref, watch, onMounted, onUnmounted } from 'vue';
import { useAppStore } from '../stores/app';
import { api, formatSize } from '../api';
import { fmtTime } from '../lyrics';
import type { LibraryEntry } from '../types';
import ArtistAvatar from './ArtistAvatar.vue';
import CoverArt from './CoverArt.vue';

const store = useAppStore();
const tab = ref<'artist' | 'album' | 'song'>('artist');
const keyword = ref('');
const sort = ref<'recent' | 'title' | 'artist' | 'size'>('recent');
const sortAsc = ref(false);

const TABS = [
  { key: 'artist', label: '歌手归档' },
  { key: 'album', label: '专辑归档' },
  { key: 'song', label: '歌曲列表' },
] as const;

watch(sort, (v) => { sortAsc.value = v === 'title' || v === 'artist'; });

const ARTIST_SPLIT = /\s*(?:\/|、|,|，|&|＆|;|；|\||\+|＋|\bfeat\.?|\bft\.?|\bwith\b|\bvs\.?)\s*/i;
const ARTIST_PLACEHOLDER = new Set(['网络歌手', '群星', '各种艺人', '未知歌手', '未知', '佚名', 'unknown', 'various artists', '—', '-']);
const ALBUM_PLACEHOLDER = new Set(['未知专辑', '无专辑', '单曲', '—', '-']);
const norm = (s: string) => String(s || '').trim().toLowerCase();

function realArtists(raw: string): string[] {
  return String(raw || '').split(ARTIST_SPLIT)
    .map((s) => s.trim())
    .filter((s) => s && !ARTIST_PLACEHOLDER.has(norm(s)));
}
function firstArtist(song: LibraryEntry): string {
  return realArtists(song.artist)[0] || '';
}
function canOpenAlbum(song: LibraryEntry): boolean {
  const album = String(song.album || '').trim();
  return !!album && !ALBUM_PLACEHOLDER.has(norm(album)) && norm(album) !== norm(song.title);
}
function songSize(song: LibraryEntry): number {
  return song.download?.size || song.preview?.size || song.size || 0;
}
function fmtDate(ts?: number): string {
  if (!ts) return '';
  return new Date(ts).toLocaleDateString('zh-CN');
}

/* ---- 浏览方式：瀑布流（滚动追加）/ 翻页（按页取数），偏好持久化 ---- */
type BrowseMode = 'flow' | 'page';
const BROWSE_SIZES = [24, 48, 96, 192] as const;
const browseMode = ref<BrowseMode>(localStorage.getItem('cfm-lib-browse-mode') === 'page' ? 'page' : 'flow');
const pageSize = ref(BROWSE_SIZES.includes(Number(localStorage.getItem('cfm-lib-page-size')) as any)
  ? Number(localStorage.getItem('cfm-lib-page-size')) : 48);

function setBrowseMode(mode: BrowseMode) {
  if (browseMode.value === mode) return;
  browseMode.value = mode;
  localStorage.setItem('cfm-lib-browse-mode', mode);
}
function setPageSize(n: number) {
  pageSize.value = n;
  localStorage.setItem('cfm-lib-page-size', String(n));
}

interface ArtistItem { key: string; name: string; songCount: number; albumCount: number; cover: string }
interface AlbumItem { key: string; name: string; artist: string; cover: string; platform: string; songCount: number }
interface LibraryStats { songs: number; artists: number; albums: number; bytes: number; latestAt: number }

const stats = ref<LibraryStats | null>(null);
const total = ref(0);
const page = ref(1);
const pageItems = ref<any[]>([]);
const allItems = ref<any[]>([]);
const loading = ref(false);
const error = ref('');
let fetchSeq = 0;
let fetchTimer: number | undefined;

const artistItems = computed<ArtistItem[]>(() =>
  (browseMode.value === 'flow' ? allItems.value : pageItems.value) as ArtistItem[]);
const albumItems = computed<AlbumItem[]>(() =>
  (browseMode.value === 'flow' ? allItems.value : pageItems.value) as AlbumItem[]);
const songItems = computed<LibraryEntry[]>(() =>
  (browseMode.value === 'flow' ? allItems.value : pageItems.value) as LibraryEntry[]);

const songCount = computed(() => stats.value?.songs ?? store.library.length);
const artistCount = computed(() => stats.value?.artists ?? 0);
const albumCount = computed(() => stats.value?.albums ?? 0);
const totalSize = computed(() => stats.value?.bytes ?? store.library.reduce((sum, s) => sum + songSize(s), 0));
const latestDate = computed(() => stats.value?.latestAt ? fmtDate(stats.value.latestAt) : '—');

const totalPages = computed(() => Math.max(1, Math.ceil(total.value / pageSize.value)));
const songStartIndex = computed(() => browseMode.value === 'page' ? (page.value - 1) * pageSize.value : 0);
const hasMore = computed(() => browseMode.value === 'flow' && allItems.value.length < total.value);

/** 大曲库页码可达数百页：只展示当前页附近 2 页 + 首尾，避免按钮铺满整行 */
const pagerPages = computed<(number | string)[]>(() => {
  const t = totalPages.value; const cur = page.value;
  if (t <= 7) return Array.from({ length: t }, (_, i) => i + 1);
  const set = new Set<number>([1, t]);
  for (let p = cur - 2; p <= cur + 2; p++) if (p >= 1 && p <= t) set.add(p);
  let prev = 0;
  const out: (number | string)[] = [];
  for (const p of [...set].sort((a, b) => a - b)) {
    if (prev && p - prev > 1) out.push('…');
    out.push(p); prev = p;
  }
  return out;
});

async function loadStats() {
  const r = await api<LibraryStats>('/api/library/stats');
  if (r.ok && r.data) stats.value = r.data;
}

async function fetchItems() {
  if (loading.value) return;
  const seq = ++fetchSeq;
  loading.value = true;
  error.value = '';
  const offset = browseMode.value === 'page' ? (page.value - 1) * pageSize.value : allItems.value.length;
  const qs = new URLSearchParams({
    view: tab.value, keyword: keyword.value.trim(), sort: sort.value,
    asc: sortAsc.value ? '1' : '0', offset: String(offset), limit: String(pageSize.value),
  });
  try {
    const r = await api<any>(`/api/library/view?${qs.toString()}`);
    if (seq !== fetchSeq) return;
    if (!r.ok || !r.data) { error.value = r.error || '加载失败'; return; }
    total.value = r.data.total;
    if (r.data.stats) stats.value = r.data.stats;
    if (browseMode.value === 'page') pageItems.value = r.data.items || [];
    else allItems.value = [...allItems.value, ...(r.data.items || [])];
  } catch (e: any) {
    if (seq === fetchSeq) error.value = e?.message || '加载失败';
  } finally {
    if (seq === fetchSeq) loading.value = false;
  }
}

function resetAndFetch() {
  fetchSeq++;
  loading.value = false;
  error.value = '';
  total.value = 0;
  page.value = 1;
  pageItems.value = [];
  allItems.value = [];
  fetchItems();
}
function scheduleFetch() {
  if (fetchTimer) window.clearTimeout(fetchTimer);
  fetchTimer = window.setTimeout(resetAndFetch, 180);
}
function goPage(p: number) {
  if (p < 1 || p > totalPages.value || p === page.value) return;
  page.value = p;
  fetchItems();
}

watch([tab, keyword, sort, sortAsc, browseMode, pageSize], scheduleFetch);

/* ---- 瀑布流哨兵：进入视口追加下一批，避免一次渲染上千卡片 ---- */
const moreEl = ref<HTMLElement | null>(null);
let moreObserver: IntersectionObserver | null = null;
watch(moreEl, (el) => {
  moreObserver?.disconnect();
  moreObserver = null;
  if (!el || browseMode.value !== 'flow' || !hasMore.value) return;
  if (typeof IntersectionObserver === 'undefined') return;
  moreObserver = new IntersectionObserver((entries) => {
    if (entries.some((e) => e.isIntersecting) && hasMore.value) fetchItems();
  }, { rootMargin: '600px' });
  moreObserver.observe(el);
});

function artistSub(g: ArtistItem): string {
  return g.albumCount ? `${g.songCount} 首 · ${g.albumCount} 张专辑` : `${g.songCount} 首歌曲`;
}
function openArtist(name: string) {
  store.openArtist(name, { local: true });
}
function openAlbum(g: AlbumItem) {
  store.openAlbum({ name: g.name, artist: g.artist, platform: g.platform, local: true });
}
function openSongAlbum(song: LibraryEntry) {
  store.openAlbum({ name: song.album, artist: firstArtist(song), platform: song.platform, local: true });
}
function shuffle() {
  store.shuffleLibrary(10);
}

onMounted(() => {
  loadStats();
  resetAndFetch();
});
onUnmounted(() => {
  if (fetchTimer) window.clearTimeout(fetchTimer);
  moreObserver?.disconnect();
  moreObserver = null;
});
</script>

<template>
  <section class="page library-page">
    <div class="page-header">
      <div class="lib-heading">
        <h2>共享曲库</h2>
        <span class="badge">{{ songCount }} 首 · 去重存储</span>
      </div>
      <span class="lib-hint">按歌手与专辑归档，点击卡片查看详情</span>
    </div>

    <template v-if="songCount || loading || total">
      <div class="card lib-overview">
        <div class="lib-stat"><b>{{ songCount }}</b><span>歌曲</span></div>
        <div class="lib-stat"><b>{{ artistCount }}</b><span>歌手</span></div>
        <div class="lib-stat"><b>{{ albumCount }}</b><span>专辑</span></div>
        <div class="lib-stat"><b>{{ formatSize(totalSize) }}</b><span>占用</span></div>
        <div class="lib-stat"><b>{{ latestDate }}</b><span>最近更新</span></div>
      </div>

      <div class="card lib-panel">
        <div class="lib-toolbar">
          <div class="lib-tabs">
            <button
              v-for="t in TABS"
              :key="t.key"
              class="lib-tab"
              :class="{ active: tab === t.key }"
              @click="tab = t.key"
            >{{ t.label }}</button>
          </div>
          <div class="lib-tools">
            <!-- 浏览方式：瀑布流 / 翻页（与展示方式分段控件同款，放在工具区最左侧便于顺手切换） -->
            <div class="display-switch browse-switch" role="group" aria-label="浏览方式">
              <button :class="{ active: browseMode === 'flow' }" :aria-pressed="browseMode === 'flow'" title="瀑布流：滚动自动加载" @click="setBrowseMode('flow')">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="3" y="4" width="18" height="6" rx="1.5"/><rect x="3" y="14" width="18" height="6" rx="1.5"/><path d="M7 20v2M17 20v2"/></svg>
                瀑布流
              </button>
              <button :class="{ active: browseMode === 'page' }" :aria-pressed="browseMode === 'page'" title="翻页：按页浏览" @click="setBrowseMode('page')">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 8h8M8 12h8M8 16h5"/></svg>
                翻页
              </button>
            </div>
            <!-- 单页数量：仅翻页模式显示，和浏览方式挨在一起，改完立即回到第 1 页 -->
            <label v-if="browseMode === 'page'" class="lib-page-size">
              <span>每页</span>
              <select :value="pageSize" aria-label="单页显示数量" @change="setPageSize(Number(($event.target as HTMLSelectElement).value))">
                <option v-for="n in BROWSE_SIZES" :key="n" :value="n">{{ n }}</option>
              </select>
            </label>
            <button class="lib-shuffle" @click="shuffle">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 3h5v5M4 20 21 3M21 16v5h-5M15 15l6 6M4 4l5 5" /></svg>
              随便听听
            </button>
            <input v-model="keyword" class="lib-search" type="search" placeholder="搜索歌曲 / 歌手 / 专辑" aria-label="搜索曲库">
            <select v-model="sort" class="lib-select" aria-label="排序方式">
              <option value="recent">最近添加</option>
              <option value="title">歌曲名</option>
              <option value="artist">歌手</option>
              <option value="size">文件大小</option>
            </select>
          </div>
        </div>

        <div v-if="error" class="lib-error">{{ error }} <button @click="resetAndFetch">重试</button></div>
        <div v-if="loading && !total" class="lib-loading">曲线库中…</div>

        <!-- 歌手归档：头像卡片，进入歌手主页 -->
        <div v-else-if="tab === 'artist'" class="lib-grid lib-artist-grid">
          <button v-for="g in artistItems" :key="g.key" class="lib-artist-card" @click="openArtist(g.name)">
            <ArtistAvatar :name="g.name" :fallback="g.cover" />
            <span class="lib-card-name">{{ g.name }}</span>
            <span class="lib-card-sub">{{ artistSub(g) }}</span>
          </button>
          <div v-if="!loading && !artistItems.length" class="lib-empty">没有匹配的歌手</div>
        </div>

        <!-- 专辑归档：封面卡片，进入专辑详情 -->
        <div v-else-if="tab === 'album'" class="lib-grid lib-album-grid">
          <button v-for="g in albumItems" :key="g.key" class="lib-album-card" @click="openAlbum(g)">
            <span class="lib-album-cover">
              <CoverArt :raw="g.cover" :label="g.name" :artist="g.artist" :album="g.name" />
            </span>
            <span class="lib-card-name">{{ g.name }}</span>
            <span class="lib-card-sub">{{ g.artist || '未知歌手' }} · {{ g.songCount }} 首</span>
          </button>
          <div v-if="!loading && !albumItems.length" class="lib-empty">没有匹配的专辑</div>
        </div>

        <!-- 歌曲列表：保留双槽状态与播放/收藏 -->
        <div v-else class="library-list">
          <div class="lib-table-head">
            <button class="lib-sort" :title="sortAsc ? '当前升序，点击降序' : '当前降序，点击升序'" @click="sortAsc = !sortAsc">
              <span>#</span>
              <svg class="lib-sort-icon" :class="{ asc: sortAsc }" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14m0-14-4 4m4-4 4 4" /></svg>
            </button><span>歌曲</span><span>歌手</span><span>专辑</span>
            <span>音质</span><span>时长</span><span>本地文件</span><span>操作</span>
          </div>
          <div
            v-for="(song, idx) in songItems"
            :key="song.key"
            class="library-row"
            @dblclick="store.playLibrarySong(song)"
          >
            <span class="lib-index">{{ String(songStartIndex + idx + 1).padStart(2, '0') }}</span>
            <div class="lib-song">
              <CoverArt :raw="song.cover" :label="song.title" class="lib-song-cover" />
              <div class="lib-info">
                <div class="lib-title" :title="song.title">{{ song.title || song.key }}</div>
                <div class="lib-meta">
                  <template v-if="song.readonly">本地曲库 · {{ song.genre || '云盘只读' }}</template>
                  <template v-else>{{ fmtDate(song.addedAt) }} 入库</template>
                  <template v-if="song.refCount"> · {{ song.refCount }} 个歌单引用</template>
                </div>
              </div>
            </div>
            <div class="lib-links">
              <template v-for="name in realArtists(song.artist)" :key="name">
                <button class="lib-link" @click.stop="openArtist(name)">{{ name }}</button>
              </template>
              <span v-if="!realArtists(song.artist).length" class="lib-link-plain">{{ song.artist || '—' }}</span>
            </div>
            <div class="lib-links">
              <button v-if="canOpenAlbum(song)" class="lib-link" @click.stop="openSongAlbum(song)">{{ song.album }}</button>
              <span v-else class="lib-link-plain">{{ song.album || '—' }}</span>
            </div>
            <span class="quality-pill">{{ song.download?.quality || song.preview?.quality || song.quality || '—' }}</span>
            <span class="lib-duration">{{ fmtTime((song.duration || 0) / 1000) }}</span>
            <div class="file-slots">
              <span class="slot" :class="{ has: song.preview?.file }">试听 {{ song.preview?.quality || '—' }}</span>
              <span class="slot" :class="{ has: song.download?.file }">{{ song.readonly ? '云盘' : '下载' }} {{ song.download?.quality || '—' }}<template v-if="song.download?.size"> · {{ formatSize(song.download.size) }}</template></span>
            </div>
            <div class="lib-actions">
              <button class="mini-btn" @click="store.playLibrarySong(song)">▶ 播放</button>
              <button class="mini-btn outline" @click="store.favorite(song)">♡ 收藏</button>
              <button
                v-if="store.me?.isAdmin && !song.readonly"
                class="mini-btn danger"
                :title="`删除《${song.title}》及本地文件`"
                @click="store.deleteLibrarySong(song)"
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 4v5m4-5v5" /></svg>
              </button>
            </div>
          </div>
          <div v-if="!loading && !songItems.length" class="lib-empty">没有匹配的歌曲</div>
        </div>

        <!-- 瀑布流：底部哨兵 + 手动兜底按钮 -->
        <button v-if="browseMode === 'flow' && hasMore" ref="moreEl" class="lib-more" :disabled="loading" @click="fetchItems">
          {{ loading ? '加载中…' : `已加载 ${allItems.length} / ${total} 条，继续滚动或点此加载更多` }}
        </button>

        <!-- 翻页：单页数量在工具栏，翻页控件放在内容底部（看完再翻，符合阅读动线） -->
        <div v-if="browseMode === 'page' && totalPages > 1" class="lib-pager">
          <span class="lib-pager-info">共 {{ total }} 条 · 第 {{ page }} / {{ totalPages }} 页</span>
          <div class="lib-pager-btns">
            <button class="lib-page-btn" :disabled="page <= 1" @click="goPage(page - 1)">上一页</button>
            <template v-for="(p, i) in pagerPages" :key="`${p}-${i}`">
              <span v-if="p === '…'" class="lib-page-ellipsis">…</span>
              <button v-else class="lib-page-btn" :class="{ active: p === page }" @click="goPage(p as number)">{{ p }}</button>
            </template>
            <button class="lib-page-btn" :disabled="page >= totalPages" @click="goPage(page + 1)">下一页</button>
          </div>
        </div>
      </div>
    </template>

    <div v-else class="empty-hint">
      <div class="empty-icon">▤</div>
      <p>曲库还是空的</p>
      <p class="sub">去“发现音乐”搜索并入库吧</p>
    </div>
  </section>
</template>
