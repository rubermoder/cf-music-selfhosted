<script setup lang="ts">
/** 在线歌单/榜单详情：点击首页推荐歌单或热榜进入，曲目复用 SongTable 可直接播放/下载 */
import { computed } from 'vue';
import { useAppStore, PLATFORM_NAMES } from '../stores/app';
import { coverUrl } from '../api';
import CoverArt from './CoverArt.vue';
import SongTable from './SongTable.vue';
import { formatCount } from '../format';

const store = useAppStore();
const detail = computed(() => store.onlinePlaylist);
/** 红心点亮态：直接由 store 的来源标记判断，切歌单/返回再进入都能正确恢复 */
const collected = computed(() => store.isOnlinePlaylistCollected());
const songs = computed(() => detail.value?.songs || []);
const localCount = computed(() => songs.value.filter((s) => s.inLibrary).length);
/** 歌单来源平台：后端已按 platform 返回 source，避免所有歌单都显示成网易云 */
const platformLabel = computed(() => {
  const src = detail.value?.source || '';
  return PLATFORM_NAMES[src] || (src ? src.toUpperCase() : '在线');
});

function playAll() {
  store.playAll(songs.value as any[], false);
}
const heroCover = computed(() => coverUrl(detail.value?.cover || ''));
</script>

<template>
  <section class="page album-view">
    <button class="album-back" :title="`返回${store.backLabel}`" @click="store.back()">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6" /></svg>
      返回{{ store.backLabel }}
    </button>

    <div v-if="store.onlinePlaylistLoading" class="loading">加载歌单...</div>

    <template v-else-if="detail">
      <div class="detail-hero" :style="{ '--hero-cover': `url('${heroCover}')` }">
        <div class="detail-hero-bg"></div>
        <div class="detail-hero-veil"></div>
        <div class="detail-hero-inner">
          <CoverArt :raw="detail.cover" :label="detail.name" class="detail-hero-cover" />
          <div class="detail-hero-info">
            <span class="detail-kind">{{ platformLabel }} · PLAYLIST</span>
            <h1>{{ detail.name }}</h1>
            <p class="detail-hero-meta">
              <span v-if="detail.playCount">{{ formatCount(detail.playCount) }}次播放 ·</span>
              {{ detail.songCount || songs.length }} 首
              <span v-if="localCount"> · {{ localCount }} 首已在曲库</span>
            </p>
            <p v-if="detail.description" class="detail-desc">{{ detail.description }}</p>
            <div class="detail-actions">
              <button class="detail-play" title="播放全部" @click="playAll">
                <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.14v13.72a1 1 0 0 0 1.5.86l11-6.86a1 1 0 0 0 0-1.72l-11-6.86A1 1 0 0 0 8 5.14z" /></svg>
              </button>
              <button class="detail-ghost-btn detail-collect-btn" :class="{ collected }" :aria-pressed="collected"
                :title="collected ? '取消收藏这张歌单' : '收藏这张歌单到我的音乐'" @click="store.toggleOnlinePlaylistCollect()">
                <svg viewBox="0 0 24 24" :fill="collected ? 'currentColor' : 'none'" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8l1.1 1.1L12 21.2l7.8-7.7 1.1-1.1a5.5 5.5 0 0 0-.1-7.8z" /></svg>
                {{ collected ? '已收藏' : '收藏歌单' }}
              </button>
            </div>
          </div>
        </div>
      </div>

      <div class="detail-song-card">
        <div class="detail-song-head">
          <h2>歌曲列表</h2>
          <span>{{ songs.length }} 首</span>
        </div>
        <SongTable :songs="songs" />
      </div>
    </template>

    <div v-else class="empty-hint">歌单不存在或暂时不可用</div>
  </section>
</template>
