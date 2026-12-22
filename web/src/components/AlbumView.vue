<script setup lang="ts">
/** 专辑详情：点击「专辑精选」进入，展示精准专辑封面与曲目列表 */
import { computed } from 'vue';
import { useAppStore } from '../stores/app';
import { coverUrl } from '../api';
import CoverArt from './CoverArt.vue';
import SongTable from './SongTable.vue';
import DownloadButton from './DownloadButton.vue';

const store = useAppStore();
const detail = computed(() => store.albumDetail);
const songs = computed(() => detail.value?.songs || []);
const localCount = computed(() => songs.value.filter((s) => s.inLibrary).length);
const albumBusy = computed(() => !!store.albumDownloading);

/** 取第一首有音质信息的歌作为 DownloadButton 的音质来源（仅用其平台/音质列表，不触发单曲下载） */
const downloadAnchor = computed(() => songs.value.find((s: any) => (s.qualities || []).length) || songs.value[0] || null);
/** 选好音质后整张专辑串行下载（限频在 store.downloadAlbum 内） */
function downloadWholeAlbum(quality: string) {
  if (detail.value?.source === 'local') { store.showToast('本地曲库歌曲无需下载'); return; }
  store.downloadAlbum(songs.value as any[], quality);
}
/** 沉浸 Hero：封面放大虚化作铺底，URL 交给 CSS filter 渲染 */
const heroCover = computed(() => coverUrl(detail.value?.cover || ''));
function playAll() {
  if (!songs.value.length) return;
  store.playAll(songs.value as any[], detail.value?.source === 'local');
}
</script>

<template>
  <section class="page album-view">
    <button class="album-back" :title="`返回${store.backLabel}`" @click="store.back()">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6" /></svg>
      返回{{ store.backLabel }}
    </button>

    <div v-if="store.albumLoading" class="loading">加载专辑...</div>

    <template v-else-if="detail">
      <!-- 杂志式错落版面：巨型定调标题 + 大封面叠压 + 底部信息操作条（打破呆板上下结构） -->
      <div class="album-editorial" :style="{ '--hero-cover': `url('${heroCover}')` }">
        <div class="ae-bg"></div>
        <div class="ae-veil"></div>
        <div class="ae-inner">
          <div class="ae-kicker">
            <span class="ae-kind">ALBUM</span>
            <span class="ae-rule"></span>
            <span>{{ songs.length }} TRACKS</span>
            <span v-if="detail.source === 'netease'" class="ae-source">NETEASE</span>
          </div>

          <div class="ae-stage">
            <div class="ae-type">
              <h1 class="ae-title">{{ detail.name }}</h1>
              <p class="ae-artist">
                <button v-if="detail.artist" class="ae-artist-link" @click="store.openArtist(detail.artist)">{{ detail.artist }}</button>
                <span v-else>未知歌手</span>
              </p>
            </div>
            <div class="ae-cover-wrap">
              <span class="ae-cover-glow"></span>
              <CoverArt :raw="detail.cover" :label="detail.name" :artist="detail.artist" :album="detail.name" class="ae-cover" />
            </div>
          </div>

          <div class="ae-footbar">
            <div class="ae-actions">
              <button class="ae-play" title="播放全部" @click="playAll">
                <span class="ae-play-icon"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.14v13.72a1 1 0 0 0 1.5.86l11-6.86a1 1 0 0 0 0-1.72l-11-6.86A1 1 0 0 0 8 5.14z" /></svg></span>
                <span>播放全部</span>
              </button>
              <DownloadButton
                v-if="songs.length && detail.source !== 'local'"
                :song="downloadAnchor"
                menu-id="album-detail"
                variant="action"
                label="下载专辑"
                :on-pick="downloadWholeAlbum"
                :external-busy="albumBusy"
              />
              <span v-if="store.albumDownloading" class="ae-progress">
                下载中 {{ store.albumDownloading.done }}/{{ store.albumDownloading.total }} · {{ store.albumDownloading.current }}
              </span>
            </div>
            <div class="ae-footmeta">
              {{ detail.source === 'netease' ? '网易云专辑曲目' : '本地曲库收录' }}
              <span v-if="localCount"> · {{ localCount }} 首已在曲库</span>
            </div>
          </div>
        </div>
      </div>

      <div class="detail-song-card">
        <div class="detail-song-head">
          <h2>歌曲列表</h2>
          <span>{{ songs.length }} 首</span>
        </div>
        <SongTable :songs="songs" :library-mode="detail.source === 'local'" />
      </div>
    </template>

    <div v-else class="empty-hint">专辑不存在或暂无曲目</div>
  </section>
</template>
