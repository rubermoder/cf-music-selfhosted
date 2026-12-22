<script setup lang="ts">
/** 搜索页：主流音乐 App 排版 —— 搜索框 + Tab + 歌手卡片 + 分列表格分区 */
import { computed, ref, onMounted, onUnmounted } from 'vue';
import { useAppStore } from '../stores/app';
import SongTable from './SongTable.vue';
import CoverArt from './CoverArt.vue';
import ArtistAvatar from './ArtistAvatar.vue';
import type { Song, SearchTab, PlaylistSearchItem } from '../types';
import { formatCount } from '../format';

const store = useAppStore();

/* 手机端搜索框与搜索按钮同行（约 270px 宽），长示例文案会被截断，窄屏只留主语义 */
const narrow = ref(window.innerWidth <= 680);
function onResizeNarrow() { narrow.value = window.innerWidth <= 680; }
onMounted(() => {
  onResizeNarrow();
  window.addEventListener('resize', onResizeNarrow);
});
onUnmounted(() => window.removeEventListener('resize', onResizeNarrow));
const searchPlaceholder = computed(() =>
  narrow.value ? '搜索歌曲、歌手' : '搜索歌曲、歌手，如「周杰伦 七里香」');

const tabs: { key: SearchTab; label: string }[] = [
  { key: 'comprehensive', label: '综合' },
  { key: 'songs', label: '歌曲' },
  { key: 'artists', label: '歌手' },
  { key: 'albums', label: '专辑' },
  { key: 'playlists', label: '歌单' },
];

/** 从搜索结果聚合歌手出现次数（「你可能想搜」与歌手 Tab 共用同一份统计，不各算一遍） */
const artistCounts = computed(() => {
  const counts = new Map<string, number>();
  for (const s of store.searchResults) {
    for (const a of String(s.artist || '').split(/[、,，/]/)) {
      const name = a.trim();
      if (name) counts.set(name, (counts.get(name) || 0) + 1);
    }
  }
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count);
});

/** 综合视图的「你可能想搜」：取出现次数最多的一位歌手 */
const topArtist = computed(() => artistCounts.value[0] || null);

/** 综合视图：歌曲列表最多 6 条；歌曲视图：全部展示 */
const shownSongs = computed<Song[]>(() => store.searchResults);
const songLimit = computed(() => (store.searchTab === 'comprehensive' ? 6 : 0));

/** 专辑搜索结果（专辑 Tab / 综合分区），来自网易 cloudsearch(type=10)，不再从歌曲聚合 */
const albumGroups = computed(() => store.albumSearch?.albums || []);
const openAlbum = (al: { key: string; id: string; name: string; artist: string; platform: string }) => {
  store.openAlbum(al);
};

/** 歌单搜索结果（网易 type=1000）：来源平台 + 歌曲数 + 创建者 + 播放/收藏量 */
const playlistGroups = computed(() => store.playlistSearch?.playlists || []);
const openPlaylist = (pl: PlaylistSearchItem) => store.openOnlinePlaylist(pl.id, pl.platform || 'wy');

/** 歌手分区：取前 8 位 */
const artistGroups = computed(() => artistCounts.value.slice(0, 8));

/** 「你可能想搜」：直接打开该歌手主页（热门单曲 + 专辑），而不是停在歌手 Tab 的头像列表；
    origin=search 让详情页返回按钮回到搜索结果。 */
function openSuggestedArtist(name: string) {
  store.openArtist(name);
}

</script>

<template>
  <section class="page search-page">
    <!-- 搜索栏（与发现音乐首页同款风格）：始终跨平台聚合，不暴露音源切换 -->
    <div class="search-bar">
      <button class="search-back" :title="`返回${store.backLabel}`" @click="store.back()">‹ {{ store.backLabel }}</button>
      <div class="search-input-wrap">
        <span class="search-icon">⌕</span>
        <input v-model="store.keyword" @keyup.enter="store.doSearch()" :placeholder="searchPlaceholder" aria-label="搜索歌曲或歌手" class="search-input">
        <button v-if="store.keyword" class="hero-clear" title="清空" @click="store.keyword = ''">×</button>
      </div>
      <button @click="store.doSearch()" class="search-btn">搜索</button>
    </div>

    <!-- 搜索标题 + Tab -->
    <div v-if="store.keyword.trim()" class="search-heading">
      <div class="search-heading-top">
        <h1>“<span class="keyword">{{ store.keyword }}</span>” 的搜索结果</h1>
        <span class="search-result-tip">多平台智能聚合 · 自动匹配最佳版本</span>
      </div>
      <nav class="tabs" role="tablist" aria-label="搜索结果分类">
        <button
          v-for="tab in tabs"
          :key="tab.key"
          role="tab"
          :aria-selected="store.searchTab === tab.key"
          :class="{ active: store.searchTab === tab.key }"
          @click="store.searchTab = tab.key"
        >{{ tab.label }}</button>
      </nav>
    </div>

    <div v-if="store.searchLoading && store.searchTab !== 'albums' && store.searchTab !== 'playlists'" class="loading">搜索中...</div>

    <!-- 专辑 Tab：独立数据源（网易专辑搜索），不受歌曲结果数量影响 -->
    <div v-else-if="store.searchTab === 'albums'" class="card">
      <div class="card-title">专辑 <span class="card-count">{{ store.albumSearch?.total ?? albumGroups.length }}</span></div>
      <div v-if="store.albumSearchLoading" class="loading">专辑加载中...</div>
      <template v-else>
        <div v-if="albumGroups.length" class="album-grid">
          <button v-for="al in albumGroups" :key="al.key" class="album-item album-item-btn" @click="openAlbum(al)">
            <CoverArt :raw="al.cover" :label="al.name" class="album-cover" />
            <div class="album-name" :title="al.name">{{ al.name }}</div>
            <div class="album-artist">{{ al.artist }} · {{ al.size }} 首</div>
          </button>
        </div>
        <div v-else class="empty-hint"><p>没有找到相关专辑</p></div>
      </template>
    </div>

    <!-- 歌单 Tab：独立数据源（网易歌单搜索 type=1000），显示平台/歌曲数/创建者/播放量 -->
    <div v-else-if="store.searchTab === 'playlists'" class="card">
      <div class="card-title">歌单 <span class="card-count">{{ store.playlistSearch?.total ?? playlistGroups.length }}</span></div>
      <div v-if="store.playlistSearchLoading" class="loading">歌单加载中...</div>
      <template v-else>
        <div v-if="playlistGroups.length" class="playlist-search-grid">
          <button v-for="pl in playlistGroups" :key="pl.id" class="playlist-search-item" @click="openPlaylist(pl)">
            <CoverArt :raw="pl.cover" :label="pl.name" class="playlist-search-cover" />
            <span class="playlist-search-info">
              <span class="playlist-search-title" :title="pl.name">{{ pl.name }}</span>
              <span class="playlist-search-meta">
                <span class="platform-badge">{{ pl.platformName }}</span>
                <span>{{ pl.trackCount }} 首</span>
                <span v-if="pl.playCount">· ▶ {{ formatCount(pl.playCount) }}</span>
                <span v-else-if="pl.bookCount">· ★ {{ formatCount(pl.bookCount) }} 收藏</span>
              </span>
              <span class="playlist-search-creator">创建者：{{ pl.creator }}</span>
            </span>
          </button>
        </div>
        <div v-else class="empty-hint"><p>没有找到相关歌单</p></div>
      </template>
    </div>

    <template v-else-if="store.searchResults.length">
      <!-- 综合 / 歌曲 Tab -->
      <template v-if="store.searchTab === 'comprehensive' || store.searchTab === 'songs'">
        <!-- 艺人 spotlight：封面光晕 + 大头像 + 一句话引导，替代旧的大白卡空壳 -->
        <div v-if="store.searchTab === 'comprehensive' && topArtist" class="artist-spotlight">
          <div class="spotlight-aura"></div>
          <span class="eyebrow-kicker spotlight-eyebrow">Curated For You · 为你推荐</span>
          <button class="spotlight-btn" @click="openSuggestedArtist(topArtist.name)">
            <ArtistAvatar :name="topArtist.name" large class="spotlight-avatar" />
            <span class="spotlight-info">
              <strong>{{ topArtist.name }}</strong>
              <span>{{ topArtist.count }} 首相关歌曲 · 查看歌手主页</span>
            </span>
            <span class="spotlight-arrow">›</span>
          </button>
        </div>

        <!-- 歌曲分区 -->
        <div class="card songs-card">
          <div class="card-title">歌曲 <span class="card-count">{{ shownSongs.length }}</span></div>
          <SongTable :songs="shownSongs" :limit="songLimit" />
        </div>

        <!-- 歌单分区（仅综合，来自网易歌单搜索） -->
        <div v-if="store.searchTab === 'comprehensive' && playlistGroups.length" class="card playlists-card">
          <div class="card-title">歌单 <span class="card-count">{{ store.playlistSearch?.total ?? playlistGroups.length }}</span></div>
          <div class="playlist-search-grid compact">
            <button v-for="pl in playlistGroups.slice(0, 6)" :key="pl.id" class="playlist-search-item" @click="openPlaylist(pl)">
              <CoverArt :raw="pl.cover" :label="pl.name" class="playlist-search-cover" />
              <span class="playlist-search-info">
                <span class="playlist-search-title" :title="pl.name">{{ pl.name }}</span>
                <span class="playlist-search-meta">
                  <span class="platform-badge">{{ pl.platformName }}</span>
                  <span>{{ pl.trackCount }} 首</span>
                  <span v-if="pl.playCount">· ▶ {{ formatCount(pl.playCount) }}</span>
                </span>
              </span>
            </button>
          </div>
        </div>

        <!-- 专辑分区（仅综合，来自网易专辑搜索） -->
        <div v-if="store.searchTab === 'comprehensive' && albumGroups.length" class="card albums-card">
          <div class="card-title">专辑 <span class="card-count">{{ store.albumSearch?.total ?? albumGroups.length }}</span></div>
          <div class="album-grid">
            <button v-for="al in albumGroups.slice(0, 6)" :key="al.key" class="album-item album-item-btn" @click="openAlbum(al)">
              <CoverArt :raw="al.cover" :label="al.name" class="album-cover" />
              <div class="album-name" :title="al.name">{{ al.name }}</div>
              <div class="album-artist">{{ al.artist }} · {{ al.size }} 首</div>
            </button>
          </div>
        </div>
      </template>

      <!-- 歌手 Tab -->
      <div v-else-if="store.searchTab === 'artists'" class="card">
        <div class="card-title">歌手 <span class="card-count">{{ artistGroups.length }}</span></div>
        <div class="artist-grid">
          <button v-for="ar in artistGroups" :key="ar.name" class="artist-tile" @click="openSuggestedArtist(ar.name)">
            <ArtistAvatar :name="ar.name" large />
            <span class="artist-name">{{ ar.name }}</span>
            <span class="artist-sub">{{ ar.count }} 首</span>
          </button>
        </div>
      </div>

    </template>

    <div v-else-if="!store.keyword.trim()" class="empty-hint">
      <div class="empty-icon">⌕</div>
      <p>输入关键词开始搜索</p>
      <p class="sub">多平台聚合，按相关度智能排序。搜索「歌手 歌名」更精准。</p>
    </div>

    <div v-else class="empty-hint">
      <div class="empty-icon">∅</div>
      <p>没有找到相关结果</p>
      <p class="sub">换个关键词试试，或检查平台通道是否可用</p>
    </div>
  </section>
</template>
