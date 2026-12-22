<script setup lang="ts">
/** 底部播放条：三区布局 + 内联 SVG 图标，与展开播放器共用 store/audio 单例 */
import { computed } from 'vue';
import { useAppStore } from '../stores/app';
import { qualityLabel } from '../api';
import { fmtTime } from '../lyrics';
import CoverArt from './CoverArt.vue';
import DownloadButton from './DownloadButton.vue';

const store = useAppStore();
const playTitle = computed(() => (store.playing as any)?.title || (store.playing as any)?.key || '');
const playArtist = computed(() => {
  const artist = (store.playing as any)?.artist || '';
  return store.queue.length > 1 ? `${artist} · ${store.queueIndex + 1}/${store.queue.length}` : artist;
});
const playCover = computed(() => (store.playing as any)?.cover || '');
const playQuality = computed(() => {
  const p = store.playing as any;
  return p?.download?.quality || p?.preview?.quality || p?.quality || '128k';
});
const liked = computed(() => store.playing?.key ? store.isFavorite(store.playing.key) : false);
/** 下载复用列表页链路：把当前播放条目转成带 sources 的 Song */
const downloadSong = computed(() => store.playingAsSong());
/** 进度条已播部分用品牌红填充 */
const progressStyle = computed(() => ({
  '--progress': `${Math.min(100, (store.currentTime / (store.duration || 1)) * 100)}%`,
}));

function toggleLike() {
  if (!store.playing?.key) return;
  if (liked.value) store.unfavorite(store.playing.key);
  else store.favorite(store.playing as any);
}
</script>

<template>
  <div class="player-bar">
    <div class="player-left">
      <button class="player-cover-btn" title="展开播放器" @click="store.togglePlayer()">
        <CoverArt :raw="playCover" :label="playTitle" class="player-cover" />
        <span class="expand-hint">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 14 6-6 6 6" /></svg>
        </span>
      </button>
      <div class="player-meta">
        <div class="player-title">{{ playTitle }}</div>
        <div class="player-artist">{{ playArtist }}</div>
      </div>
      <button class="player-like" :class="{ liked }" :title="liked ? '取消喜欢' : '喜欢'" @click="toggleLike">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M12 20s-7-4.4-7-9a4 4 0 0 1 7-2.6A4 4 0 0 1 19 11c0 4.6-7 9-7 9Z" :fill="liked ? 'currentColor' : 'none'" />
        </svg>
      </button>

      <!-- 音源组：音质标识（信息）+ 下载（动作），都指向「这首歌的文件」，
           放在左侧信息区右端，既用掉歌曲信息后的空档，也不去挤右侧图标带。 -->
      <div class="pr-group pr-file">
        <span class="quality-pill" :title="qualityLabel(playQuality)">{{ playQuality }}</span>
        <DownloadButton :song="downloadSong" menu-id="player-bar" />
      </div>
    </div>

    <div class="player-center">
      <!-- 播放三键仍是绝对主角；评论 / 队列退为左右两翼（wing）的次级操作，
           居中不动、视觉弱化，hover 才提亮。来源：docs/设计调研-评论队列移至播放键两侧与右侧呼吸感.md -->
      <div class="player-controls">
        <button class="ctrl wing comment-btn" title="评论" aria-label="评论" @click="store.openComments()">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 15a3 3 0 0 1-3 3H8l-4 3V6a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3v9Z" /></svg>
        </button>
        <button class="ctrl" title="上一首" @click="store.playPrev()">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 5v14M18 5l-9 7 9 7V5Z" /></svg>
        </button>
        <button class="ctrl play" :title="store.isPlaying ? '暂停' : '播放'" @click="store.togglePlay()">
          <svg v-if="store.isPlaying" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M9 5v14M15 5v14" /></svg>
          <svg v-else viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5l11 7-11 7V5Z" /></svg>
        </button>
        <button class="ctrl" title="下一首" @click="store.playNext()">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 5v14M6 5l9 7-9 7V5Z" /></svg>
        </button>
        <button class="ctrl wing queue-btn" title="播放队列" aria-label="播放队列" @click="store.openQueue()">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M4 6h11M4 12h11M4 18h7" /><path d="m17 15 5 3-5 3v-6Z" />
          </svg>
        </button>
      </div>
      <div class="player-progress" :style="progressStyle">
        <span class="time">{{ fmtTime(store.currentTime) }}</span>
        <input type="range" class="progress" min="0" :max="store.duration || 100" step="0.1" :value="store.currentTime" @input="store.seek(Number(($event.target as HTMLInputElement).value))">
        <span class="time">{{ fmtTime(store.duration) }}</span>
      </div>
    </div>

    <!-- 右侧只留两个单元：「换个形态 → 调输出」。评论/队列已移入播放三键两侧（见上），
         右侧因此不再拥挤；单元之间用更大 gap 拉开，呼吸感更足。
         来源：docs/设计调研-评论队列移至播放键两侧与右侧呼吸感.md -->
    <div class="player-right">
      <!-- 播放器形态：全屏页 / 停靠侧栏。两格共用一个胶囊，读成「一个开关，两个位置」 -->
      <div class="pr-group pr-form">
        <button class="form-switch full-btn" title="全屏播放" aria-label="全屏播放" @click="store.togglePlayer()">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M9 4.5H6.6A2.1 2.1 0 0 0 4.5 6.6V9" />
            <path d="M15 4.5h2.4a2.1 2.1 0 0 1 2.1 2.1V9" />
            <path d="M9 19.5H6.6a2.1 2.1 0 0 1-2.1-2.1V15" />
            <path d="M15 19.5h2.4a2.1 2.1 0 0 0 2.1-2.1V15" />
          </svg>
        </button>
        <button class="form-switch dock-btn" title="停靠到侧栏" aria-label="停靠到侧栏" @click="store.togglePlayerDock()">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect x="3.6" y="4.6" width="16.8" height="14.8" rx="2.4" />
            <path d="M9.4 4.6v14.8" />
            <path d="M9.4 4.6H6a2.4 2.4 0 0 0-2.4 2.4v10a2.4 2.4 0 0 0 2.4 2.4h3.4z" fill="currentColor" stroke="none" opacity=".18" />
          </svg>
        </button>
      </div>

      <div class="volume-wrap">
        <svg class="bar-icon vol-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5 6 9H3v6h3l5 4V5ZM15 9a4 4 0 0 1 0 6M18 6a8 8 0 0 1 0 12" /></svg>
        <input type="range" class="volume" min="0" max="1" step="0.01" :value="store.volume" @input="store.setVolume(Number(($event.target as HTMLInputElement).value))">
      </div>
    </div>
  </div>
</template>
