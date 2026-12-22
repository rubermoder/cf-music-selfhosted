<script setup lang="ts">
/**
 * 侧栏小播放器：底部播放条「停靠」到侧栏后的形态。
 * 含封面/歌名/歌手、音质、进度、播放控制、还原到底部、展开全屏、滚动歌词。
 * 与底部条共用 store/audio 单例与 lyrics 解析，不额外持有播放状态。
 */
import { computed } from 'vue';
import { useAppStore } from '../stores/app';
import { qualityLabel, coverUrl } from '../api';
import { parseLrc, currentLineIndex, fmtTime } from '../lyrics';
import CoverArt from './CoverArt.vue';
import DownloadButton from './DownloadButton.vue';

const store = useAppStore();
const song = computed(() => store.playing as any);
const title = computed(() => song.value?.title || song.value?.key || '');
const artist = computed(() => song.value?.artist || '');
const cover = computed(() => song.value?.cover || '');
const quality = computed(() => song.value?.download?.quality || song.value?.preview?.quality || song.value?.quality || '128k');
/** 喜欢按钮：与底部播放条共用 store.favorite/unfavorite 链路 */
const liked = computed(() => song.value?.key ? store.isFavorite(song.value.key) : false);
function toggleLike() {
  if (!song.value?.key) return;
  if (liked.value) store.unfavorite(song.value.key);
  else store.favorite(song.value as any);
}
/** 下载复用列表页链路：把当前播放条目转成带 sources 的 Song */
const downloadSong = computed(() => store.playingAsSong());
const progressStyle = computed(() => ({
  '--progress': `${Math.min(100, (store.currentTime / (store.duration || 1)) * 100)}%`,
}));

// KTV 双行歌词：当前行逐字高亮 + 下一行预告，仅展示两行、字号放大
const lines = computed(() => parseLrc(store.lyric.lrc));
const curIndex = computed(() => currentLineIndex(lines.value, store.lyricTime()));
const curLine = computed(() => lines.value[curIndex.value] || null);
const nextLine = computed(() => lines.value[curIndex.value + 1] || null);
/** 当前行已唱进度（0~1）：用行时长均分到字数，驱动从左到右的逐字点亮 */
const ktvProgress = computed(() => {
  const cur = curLine.value;
  if (!cur) return 0;
  const next = nextLine.value;
  const end = next ? next.time : cur.time + 4;
  const span = Math.max(0.4, end - cur.time);
  return Math.min(1, Math.max(0, (store.lyricTime() - cur.time) / span));
});
/** 当前行逐字拆分 + 已点亮字数（逐字跳变，非平滑渐变） */
const ktvCurChars = computed(() => [...(curLine.value?.text || '')]);
const ktvLitChars = computed(() => Math.ceil(ktvProgress.value * ktvCurChars.value.length));
/** 长句自适应：字数越多字号越紧凑，避免自动换行撑高播放器挤压留白（仍完整显示不省略） */
const curTextLen = computed(() => ktvCurChars.value.length);
const nextTextLen = computed(() => [...(nextLine.value?.text || '')].length);
const curSizeClass = computed(() => curTextLen.value > 20 ? 'sz-xs' : curTextLen.value > 14 ? 'sz-sm' : '');
const nextSizeClass = computed(() => nextTextLen.value > 22 ? 'sz-xs' : nextTextLen.value > 16 ? 'sz-sm' : '');
/** 封面氛围光：纯 CSS blur 取色，绕过跨域 canvas 取色的 CORS 限制（Spotify/Apple Music 做法） */
const coverStyle = computed(() => (cover.value ? { '--cover': `url("${coverUrl(cover.value)}")` } : {}));
</script>

<template>
  <div class="side-player" :style="coverStyle">
    <!-- 封面氛围光：当前封面模糊放大铺底，向外漫出，与侧栏玻璃和主题色呼应 -->
    <div class="sp-ambient" aria-hidden="true"></div>
    <!-- 移回底部播放条：绝对定位播放器右上角，默认隐藏、hover 才显现 -->
    <button class="sp-icon-btn sp-dock-bottom" title="移回底部播放条" @click="store.togglePlayerDock()">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M4 17h16M12 4v11m0 0 4-4m-4 4-4-4" />
      </svg>
    </button>

    <!-- 封面：点击展开全屏播放器 -->
    <button class="sp-cover-btn" title="展开全屏播放器" @click="store.togglePlayer()">
      <CoverArt :raw="cover" :label="title" class="sp-cover" />
      <span class="sp-expand-hint">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3H5a2 2 0 0 0-2 2v3m13-5h3a2 2 0 0 1 2 2v3M8 21H5a2 2 0 0 1-2-2v-3m13 5h3a2 2 0 0 0 2-2v-3" /></svg>
      </span>
    </button>

    <!-- 歌曲信息 -->
    <div class="sp-meta">
      <div class="sp-title" :title="title">{{ title }}</div>
      <div class="sp-sub">
        <span class="sp-artist" :title="artist">{{ artist }}</span>
        <span class="sp-quality" :title="qualityLabel(quality)">{{ quality }}</span>
        <!-- 下载挂在音质标签旁：语义上正是「下载当前音质」，也把控制行让给核心三键 -->
        <DownloadButton :song="downloadSong" menu-id="side-player" variant="bar" />
      </div>
    </div>

    <!-- 进度 -->
    <div class="sp-progress" :style="progressStyle">
      <span class="sp-time">{{ fmtTime(store.currentTime) }}</span>
      <input type="range" class="progress" min="0" :max="store.duration || 100" step="0.1" :value="store.currentTime" @input="store.seek(Number(($event.target as HTMLInputElement).value))">
      <span class="sp-time">{{ fmtTime(store.duration) }}</span>
    </div>

    <!-- 播放控制：三栏 grid —— 左「喜欢」/ 中「上一首·播放·下一首」/ 右「队列·下载」。
         中栏是 auto 宽度，核心三键因此严格视觉居中；两侧辅助键小一档、颜色更淡，
         形成「中间重、两翼轻」的层级，解决原先 6 键均分带来的播放键偏心与拥挤。 -->
    <div class="sp-controls">
      <div class="sp-ctrl-l">
        <button class="ctrl sp-like sp-wing" :class="{ liked }" :title="liked ? '取消喜欢' : '喜欢'" @click="toggleLike">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M12 20s-7-4.4-7-9a4 4 0 0 1 7-2.6A4 4 0 0 1 19 11c0 4.6-7 9-7 9Z" :fill="liked ? 'currentColor' : 'none'" />
          </svg>
        </button>
      </div>
      <div class="sp-ctrl-main">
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
      </div>
      <div class="sp-ctrl-r">
        <button class="ctrl sp-queue sp-wing" title="播放队列" @click="store.openQueue()">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M4 6h11M4 12h11M4 18h7" /><path d="m17 15 5 3-5 3v-6Z" />
          </svg>
        </button>
      </div>
    </div>

    <!-- KTV 双行歌词：当前行逐字点亮 + 下一行预告 -->
    <div class="sp-lyric-label">歌词</div>
    <div class="sp-ktv-wrap">
      <div v-if="store.lyricLoading" class="sp-ktv-empty">加载歌词中…</div>
      <div v-else-if="!lines.length" class="sp-ktv-empty">该歌曲暂无歌词</div>
      <template v-else>
        <div class="sp-ktv-line sp-ktv-cur" :class="curSizeClass" @click="curLine && store.seek(curLine.time)">
          <template v-if="curLine">
            <span v-for="(ch, i) in ktvCurChars" :key="i" class="ktv-ch" :class="{ lit: i < ktvLitChars }">{{ ch }}</span>
          </template>
          <span v-else class="ktv-placeholder">♪</span>
        </div>
        <div class="sp-ktv-line sp-ktv-next" :class="nextSizeClass" @click="nextLine && store.seek(nextLine.time)">
          {{ nextLine?.text || '· · ·' }}
        </div>
      </template>
    </div>
  </div>
</template>
