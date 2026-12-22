<script setup lang="ts">
/**
 * 歌手主页（热门层）：Hero + 热门单曲 + 热门专辑。
 * 「探索全部作品」按钮进入独立的 artist-catalog 视图，全量曲库与热门列表分层，不与热门同页堆叠。
 */
import { computed, ref, watch } from 'vue';
import { useAppStore } from '../stores/app';
import { coverUrl } from '../api';
import ArtistAvatar from './ArtistAvatar.vue';
import CoverArt from './CoverArt.vue';
import SongTable from './SongTable.vue';

const store = useAppStore();
const detail = computed(() => store.artistDetail);
const songs = computed(() => detail.value?.songs || []);
// 剔除已被补图接口确认「查不到官方信息」的本地假专辑
const albums = computed(() => (detail.value?.albums || []).filter(
  (al) => !store.hiddenFakeAlbums.includes(`${al.artist || detail.value?.name}|${al.name}`),
));
// 参考汽水音乐：热门单曲先展示前 10 首，展开后才列出全部，避免专辑墙被推得太远
const showAllSongs = ref(false);
const visibleSongs = computed(() => showAllSongs.value ? songs.value : songs.value.slice(0, 10));
// 简介书卷：Hero 不再放简介文字，第三个 pill 按钮控制 Hero 下方卷轴展开，避免文字重复
const bioOpen = ref(false);
/** 换歌手时组件实例会被复用，展开态必须跟着重置，否则上一位歌手的「全部歌曲/简介」会带到下一位 */
watch(() => detail.value?.name, () => {
  showAllSongs.value = false;
  bioOpen.value = false;
});

function playAll() {
  if (!songs.value.length) return;
  store.playAll(songs.value as any[], detail.value?.source === 'local');
}
/** 沉浸 Hero 铺底：优先远程头像，其次兜底封面；歌手头像多为方图，blur 后同样成立 */
const heroCover = computed(() => {
  const av = detail.value?.avatar;
  return av ? coverUrl(av, 'avatar') : coverUrl(detail.value?.cover || '');
});
</script>

<template>
  <section class="page artist-view">
    <button class="album-back" :title="`返回${store.backLabel}`" @click="store.back()">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6" /></svg>
      返回{{ store.backLabel }}
    </button>

    <div v-if="store.artistLoading" class="loading">加载歌手...</div>

    <template v-else-if="detail">
      <div class="detail-hero artist-detail-hero" :style="{ '--hero-cover': `url('${heroCover}')` }">
        <div class="detail-hero-bg"></div>
        <div class="detail-hero-veil"></div>
        <div class="detail-hero-inner">
          <div class="detail-hero-cover detail-avatar-cover">
            <ArtistAvatar :name="detail.name" :fallback="detail.avatar" large class="detail-avatar-inner" />
          </div>
          <div class="detail-hero-info">
            <span class="detail-kind">歌手 · ARTIST</span>
            <h1>{{ detail.name }}</h1>
            <p class="detail-hero-meta">{{ detail.musicSize }} 首歌曲 · {{ detail.albumSize }} 张专辑</p>
            <div class="detail-actions artist-hero-actions">
              <!-- 三个按钮同一 pill 语言：实心主操作 / 玻璃次级操作 / 描边展开操作，各有功能辨识度 -->
              <button class="artist-action artist-action--play" title="播放热门单曲" @click="playAll">
                <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.14v13.72a1 1 0 0 0 1.5.86l11-6.86a1 1 0 0 0 0-1.72l-11-6.86A1 1 0 0 0 8 5.14z" /></svg>
                播放热门单曲
              </button>
              <button class="artist-action artist-action--explore" @click="store.openArtistCatalog()">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h10" /><circle cx="19" cy="18" r="2" /></svg>
                探索全部作品
                <span class="artist-action-arrow">›</span>
              </button>
              <button v-if="detail.description" class="artist-action artist-action--bio" :class="{ 'is-active': bioOpen }"
                :aria-expanded="bioOpen" aria-controls="artist-bio-scroll" @click="bioOpen = !bioOpen">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 6.5C10.4 5.2 8.3 4.7 5 5v12c3.3-.3 5.4.2 7 1.5 1.6-1.3 3.7-1.8 7-1.5V5c-3.3-.3-5.4.2-7 1.5z" /><path d="M12 6.5v12" /></svg>
                {{ bioOpen ? '收起简介' : '歌手简介' }}
                <svg class="artist-action-chevron" :class="{ 'is-up': bioOpen }" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
              </button>
            </div>
          </div>
        </div>
      </div>

      <!-- 歌手简介书卷：独立于 Hero，由第三个 pill 按钮控制展开/收起，全文不被 Hero 裁切 -->
      <div v-if="detail.description" id="artist-bio-scroll" class="artist-bio-scroll" :class="{ 'is-open': bioOpen }">
        <div class="artist-bio-scroll-motion">
          <div class="artist-bio-paper" role="region" aria-label="歌手简介">
            <div class="artist-bio-paper-inner">
              <div class="eyebrow-kicker">Artist Note · 歌手简介</div>
              <p class="artist-bio-text">{{ detail.description }}</p>
              <button class="artist-bio-collapse" :aria-expanded="bioOpen" @click="bioOpen = false">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m18 15-6-6-6 6" /></svg>
                收起简介
              </button>
            </div>
          </div>
        </div>
      </div>

      <div v-if="songs.length" class="detail-song-card">
        <div class="detail-song-head">
          <h2>热门单曲</h2>
          <span>{{ detail.source === 'netease' ? '来自平台热门歌曲' : '曲库已收录歌曲' }}</span>
        </div>
        <SongTable :songs="visibleSongs" :library-mode="detail.source === 'local'" />
        <button v-if="songs.length > 10" class="artist-show-more" @click="showAllSongs = !showAllSongs">
          {{ showAllSongs ? '收起歌曲' : `查看全部 ${songs.length} 首 ›` }}
        </button>
      </div>

      <div v-if="albums.length" class="detail-panel">
        <div class="detail-song-head">
          <h2>热门专辑</h2>
          <span>点击进入精准专辑</span>
        </div>
        <div class="album-wall">
          <button
            v-for="(al, i) in albums"
            :key="al.key + al.name + i"
            class="album-wall-item"
            :title="`查看专辑「${al.name}」`"
            @click="store.openAlbum({ ...al, local: detail.source === 'local' })"
          >
            <CoverArt :raw="al.cover" :label="al.name" :artist="al.artist || detail.name" :album="al.name" hide-on-miss
              @cover-miss="store.hideFakeAlbum(al.artist || detail.name, al.name)" class="album-wall-cover" />
            <div class="album-wall-name">{{ al.name }}</div>
          </button>
        </div>
      </div>

      <div v-if="!songs.length && !albums.length" class="empty-hint">暂无该歌手的歌曲或专辑</div>
    </template>

    <div v-else class="empty-hint">未找到该歌手</div>
  </section>
</template>
