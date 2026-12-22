<script setup lang="ts">
/**
 * 歌手全量曲库（独立页）：从歌手主页「探索全部作品」进入，与热门单曲/热门专辑分层。
 * 所有歌曲 / 所有专辑 pill tab 切换、分页按需加载；数据按歌手名分桶缓存在 store，切走再回来不重复请求。
 */
import { computed } from 'vue';
import { useAppStore } from '../stores/app';
import { coverUrl } from '../api';
import type { Song, ArtistCatalogAlbum } from '../types';
import ArtistAvatar from './ArtistAvatar.vue';
import CoverArt from './CoverArt.vue';
import SongTable from './SongTable.vue';

const store = useAppStore();
const detail = computed(() => store.artistDetail);
const name = computed(() => detail.value?.name || '');

const catalogTab = computed(() => store.artistCatalogTab);
const catalog = computed(() => name.value ? store.artistCatalog[name.value]?.[catalogTab.value] : undefined);
const catalogSongs = computed(() => (catalog.value?.items || []) as Song[]);
const catalogAlbums = computed(() => ((catalog.value?.items || []) as ArtistCatalogAlbum[]).filter(
  (al) => !store.hiddenFakeAlbums.includes(`${al.artist || name.value}|${al.name}`),
));
const catalogHasMore = computed(() => name.value ? store.artistCatalogHasMore(name.value, catalogTab.value) : false);
const catalogTotal = computed(() => catalog.value?.total || 0);
const heroCover = computed(() => {
  const av = detail.value?.avatar;
  return av ? coverUrl(av, 'avatar') : coverUrl(detail.value?.cover || '');
});

function switchCatalogTab(tab: 'songs' | 'albums') {
  store.artistCatalogTab = tab;
  const bucket = name.value ? store.artistCatalog[name.value]?.[tab] : undefined;
  if (name.value && !bucket?.loaded) store.loadArtistCatalog(name.value, tab);
}
function loadMoreCatalog() {
  if (name.value) store.loadArtistCatalog(name.value, catalogTab.value);
}
const catalogYear = (al: ArtistCatalogAlbum) => al.publishTime ? new Date(al.publishTime).getFullYear() : '';

/** 专辑排序方向：desc=最新在前（默认，与后端返回一致），asc=最早在前。
 *  状态在 store（含 localStorage 持久化），进入专辑详情再返回时视图重建也不会重置偏好。
 *  只排已加载项，不动 store 缓存与分页。 */
const albumSort = computed(() => store.artistCatalogSort);
const sortedCatalogAlbums = computed(() => {
  const list = [...catalogAlbums.value];
  const sign = albumSort.value === 'desc' ? -1 : 1;
  // 无发行时间的专辑统一沉到末尾，避免 0 在正序时排到最前
  return list.sort((a, b) => {
    const ta = a.publishTime || 0;
    const tb = b.publishTime || 0;
    if (!ta && !tb) return 0;
    if (!ta) return 1;
    if (!tb) return -1;
    return (ta - tb) * sign;
  });
});
function toggleAlbumSort() {
  store.toggleArtistCatalogSort();
}
</script>

<template>
  <section class="page artist-catalog-view">
    <button class="album-back" :title="`返回${store.backLabel}`" @click="store.back()">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6" /></svg>
      返回{{ store.backLabel }}
    </button>

    <div v-if="!detail" class="empty-hint">未找到该歌手</div>

    <template v-else>
      <!-- 紧凑 Hero：延续歌手主页的封面取色沉浸语言，但更矮，让全量内容更快进入视野 -->
      <div class="catalog-hero" :style="{ '--hero-cover': `url('${heroCover}')` }">
        <div class="detail-hero-bg"></div>
        <div class="detail-hero-veil"></div>
        <div class="catalog-hero-inner">
          <div class="detail-hero-cover detail-avatar-cover">
            <ArtistAvatar :name="detail.name" :fallback="detail.avatar" large class="detail-avatar-inner" />
          </div>
          <div class="catalog-hero-info">
            <div class="eyebrow-kicker">The Full Catalog · 完整曲库</div>
            <h1>{{ detail.name }} · 全部作品</h1>
            <p>{{ detail.musicSize }} 首歌曲 · {{ detail.albumSize }} 张专辑</p>
          </div>
        </div>
      </div>

      <div class="catalog-block catalog-block-page">
        <div class="catalog-head">
          <div class="catalog-head-row">
            <h2>探索全部作品</h2>
            <div class="tabs catalog-tabs">
              <button :class="{ active: catalogTab === 'songs' }" @click="switchCatalogTab('songs')">所有歌曲</button>
              <button :class="{ active: catalogTab === 'albums' }" @click="switchCatalogTab('albums')">所有专辑</button>
            </div>
          </div>
          <div class="catalog-sub-row">
            <p class="catalog-sub">
              {{ catalogTab === 'songs'
                ? `${catalogSongs.length} / ${catalogTotal} 首 · 按热度排序`
                : `${catalogAlbums.length} / ${catalogTotal} 张 · 按发行时间排序（${albumSort === 'desc' ? '最新在前' : '最早在前'}）` }}
            </p>
            <button
              v-if="catalogTab === 'albums'"
              class="catalog-sort-btn"
              :aria-label="albumSort === 'desc' ? '当前最新在前，点击切换为最早在前' : '当前最早在前，点击切换为最新在前'"
              :title="albumSort === 'desc' ? '当前：最新在前，点击切换' : '当前：最早在前，点击切换'"
              @click="toggleAlbumSort"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <template v-if="albumSort === 'desc'"><path d="M12 5v14"/><path d="m18 13-6 6-6-6"/></template>
                <template v-else><path d="M12 19V5"/><path d="m6 11 6-6 6 6"/></template>
              </svg>
              <span>{{ albumSort === 'desc' ? '最新在前' : '最早在前' }}</span>
            </button>
          </div>
        </div>

        <div v-if="catalog?.loading && !catalog.items.length" class="loading catalog-loading">加载曲库...</div>

        <template v-else-if="catalogTab === 'songs'">
          <div v-if="catalogSongs.length" class="detail-song-card catalog-song-card">
            <SongTable :songs="catalogSongs" :library-mode="detail.source === 'local'" />
          </div>
          <div v-else class="empty-hint catalog-empty">暂无可加载的歌曲</div>
        </template>

        <template v-else>
          <div v-if="catalogAlbums.length" class="album-wall catalog-album-wall">
            <button
              v-for="(al, i) in sortedCatalogAlbums"
              :key="al.key + al.name + i"
              class="album-wall-item catalog-album-item"
              :title="`查看专辑「${al.name}」`"
              @click="store.openAlbum({ ...al, local: detail.source === 'local' })"
            >
              <CoverArt :raw="al.cover" :label="al.name" :artist="al.artist || name" :album="al.name" hide-on-miss
                @cover-miss="store.hideFakeAlbum(al.artist || name, al.name)" class="album-wall-cover" />
              <div class="album-wall-name">{{ al.name }}</div>
              <div class="catalog-album-meta">{{ catalogYear(al) || al.artist }}</div>
            </button>
          </div>
          <div v-else class="empty-hint catalog-empty">暂无可加载的专辑</div>
        </template>

        <button v-if="catalogHasMore" class="artist-show-more catalog-more" :disabled="!!catalog?.loading" @click="loadMoreCatalog">
          {{ catalog?.loading ? '加载中...' : `加载更多${catalogTab === 'songs' ? '歌曲' : '专辑'} ›` }}
        </button>
      </div>
    </template>
  </section>
</template>
