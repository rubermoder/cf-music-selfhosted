<script setup lang="ts">
/** 展开式全屏播放器：左侧封面+信息，右侧滚动歌词；底部复用播放控制 */
import { computed, ref, watch, nextTick, onMounted } from 'vue';
import { useAppStore } from '../stores/app';
import { qualityLabel, coverUrl } from '../api';
import { parseLrc, mergeTranslation, currentLineIndex, fmtTime } from '../lyrics';
import CoverArt from './CoverArt.vue';
import DownloadButton from './DownloadButton.vue';
import PrismStage from './PrismStage.vue';

const store = useAppStore();
const song = computed(() => store.playing as any);
/** 播放器内下载：复用列表页同一条音质选择 + ingest 链路 */
const downloadSong = computed(() => store.playingAsSong());
const cover = computed(() => song.value?.cover || '');
const liked = computed(() => song.value?.key ? store.isFavorite(song.value.key) : false);
const quality = computed(() => song.value?.download?.quality || song.value?.preview?.quality || song.value?.quality || '128k');

const lines = computed(() => mergeTranslation(parseLrc(store.lyric.lrc), store.lyric.tlyric).map((l, i) => ({ ...l, idx: i })));
const curIndex = computed(() => currentLineIndex(lines.value, store.lyricTime()));
const listRef = ref<HTMLElement | null>(null);

// ---- 全屏专属播放器样式：仅展开态生效，其余形态不受影响 ----
// prism（星环）用专属 PrismStage 舞台 + 完整滚动歌词，不进入「大字 5 行舞台」分支
const immersive = computed(() => store.playerStyle !== 'classic' && store.playerStyle !== 'prism');
/** 沉浸式大字模式只展示当前行前后各 2 行，避免整页歌词堆叠破坏大字舞台构图 */
const stageLines = computed(() => {
  const idx = curIndex.value;
  if (idx < 0) return [];
  const from = Math.max(0, idx - 2);
  const to = Math.min(lines.value.length - 1, idx + 2);
  return lines.value.slice(from, to + 1).map((line, i) => ({ ...line, idx: from + i }));
});
/** 模糊封面铺底：与网易云「神光模式」一致，封面放大虚化作舞台背景；无封面时用主题渐变兜底 */
const stageCoverStyle = computed(() => cover.value ? { '--stage-cover': `url("${coverUrl(cover.value)}")` } : {});

function scrollActiveIntoCenter() {
  if (immersive.value || !listRef.value) return;
  const el = listRef.value.querySelector('.lyric-line.active') as HTMLElement | null;
  if (el && listRef.value) {
    listRef.value.scrollTo({ top: el.offsetTop - listRef.value.clientHeight / 2 + el.clientHeight / 2, behavior: 'smooth' });
  }
}
watch(curIndex, async () => {
  await nextTick();
  // 沉浸式大字舞台只渲染 5 行窗口，居中由 flex 完成，不再滚动容器（滚动会让大字跳位）
  scrollActiveIntoCenter();
});
// 打开全屏播放器（含从底部条/侧栏带歌进入）时，先把当前歌词滚到视口中央
onMounted(async () => {
  await nextTick();
  scrollActiveIntoCenter();
});

function toggleLike() {
  if (!song.value?.key) return;
  if (liked.value) store.unfavorite(song.value.key);
  else store.favorite(song.value);
}
/** 大数字收敛为短角标：21811 → 2.1万，避免长数字撑破操作区排版 */
function fmtCount(n: number): string {
  if (!n || n < 0) return '';
  if (n >= 10000) return `${(n / 10000).toFixed(1).replace(/\.0$/, '')}万`;
  if (n >= 1000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  return String(n);
}

// ---- 歌词工具显隐：默认收起，由封面下方操作区按钮触发 ----
const lyricToolsOpen = ref(false);
function toggleLyricTools() {
  lyricToolsOpen.value = !lyricToolsOpen.value;
  // 收起工具条时同时收起挂在工具条上的搜索面板，避免面板孤立显示
  if (!lyricToolsOpen.value) store.lyricSearchOpen = false;
}

// ---- 歌词微调：offset 递进 + 搜索替换 ----
const lyricKeyword = ref('');
const lyricSearchResult = ref('');
const lyricSearchMsg = ref('');
/** 切换「换歌词」面板：打开瞬间用当前歌曲信息预填关键词。
 *  来源：docs/设计调研-歌词搜索预填当前歌曲.md（VS Code seedSearchStringFromSelection / Zed query seeding）
 *  预填「歌名 歌手」正好匹配 searchLyrics 的 split 解析，且后端严格校验要求歌手必填，只输歌名搜不到。 */
function toggleLyricSearch() {
  const opening = !store.lyricSearchOpen;
  store.lyricSearchOpen = opening;
  if (!opening) return;
  const title = String(song.value?.title || '').trim();
  const artist = String(song.value?.artist || '').trim();
  // 多歌手原样填入：后端 lyricSongMatches 按 /[\/、,，&]/ 拆开只校验主歌手
  lyricKeyword.value = [title, artist].filter(Boolean).join(' ');
  lyricSearchResult.value = '';
  lyricSearchMsg.value = '';
}
async function doSearchLyric() {
  if (!lyricKeyword.value.trim()) return;
  store.lyricSearching = true;
  lyricSearchMsg.value = '搜索中…';
  lyricSearchResult.value = '';
  try {
    const lrc = await store.searchLyrics(lyricKeyword.value);
    lyricSearchResult.value = lrc;
    lyricSearchMsg.value = lrc ? '已找到，点「使用此歌词」替换' : '未找到歌词，可试试修改歌名或歌手';
  } finally {
    store.lyricSearching = false;
  }
}
function useSearchedLyric() {
  if (!lyricSearchResult.value) return;
  store.applyCustomLyric(lyricSearchResult.value);
  lyricSearchResult.value = '';
  lyricSearchMsg.value = '';
}
</script>

<template>
  <div class="full-player" :class="`fp-style-${store.playerStyle}`" :style="stageCoverStyle">
    <div class="fp-body">
      <!-- 星环（prism）专属舞台：封面 / 唱片 / 环形频谱 三模式 -->
      <PrismStage
        v-if="store.playerStyle === 'prism'"
        :cover="cover"
        :playing="store.isPlaying"
        :title="song?.title"
        :artist="song?.artist"
      />

      <!-- 沉浸式专属 FX 舞台层：被 cover 虚化铺底 + 光束 / 粒子 / 极光 / 唱片 / 霓虹网格，全部纯 CSS，不压业务 DOM -->
      <div v-if="immersive" class="fp-fx" aria-hidden="true">
        <div class="fp-fx-bg"></div>
        <div v-if="store.playerStyle === 'divine'" class="fp-rays">
          <span v-for="n in 11" :key="n" :style="{ '--ray': (n - 6) * 9 + 'deg', '--delay': (n % 4) * 0.7 + 's' }"></span>
        </div>
        <div v-if="store.playerStyle === 'divine' || store.playerStyle === 'aurora' || store.playerStyle === 'neon'" class="fp-particles">
          <span v-for="n in 22" :key="n" :style="{ '--x': (n * 37 % 97) + '%', '--delay': (n % 7) * 0.9 + 's', '--dur': (7 + n % 6) + 's', '--size': (2 + n % 3) + 'px' }"></span>
        </div>
        <div v-if="store.playerStyle === 'aurora'" class="fp-aurora-bands"><span v-for="n in 4" :key="n" :style="{ '--band': n }"></span></div>
        <div v-if="store.playerStyle === 'neon'" class="fp-neon-grid"></div>
        <div v-if="store.playerStyle === 'ink'" class="fp-ink-wash"></div>
      </div>

      <!-- 左：封面 + 歌曲信息 + 操作 -->
      <div class="fp-left">
        <!-- 形态切换：置于封面上方留白区，默认高透明退居背景，hover 降低透明度浮现 -->
        <div class="fp-dock-top">
          <button class="fp-dock-btn" title="换回侧栏小播放器" @click="store.dockPlayerToSide()">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M4 4h16v16H4z" /><path d="M9 4v16" />
            </svg>
            <span>侧栏</span>
          </button>
          <button class="fp-dock-btn" title="切回下方播放条" @click="store.dockPlayerToBottom()">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M4 17h16M12 4v11m0 0 4-4m-4 4-4-4" />
            </svg>
            <span>底部</span>
          </button>
        </div>
        <div class="fp-cover-wrap">
          <CoverArt :raw="cover" :label="song?.title" class="fp-cover" />
        </div>
        <!-- 歌曲信息 + 操作区：默认 .fp-now 为 display:contents，不改变经典分栏原有布局；
             星环（prism）与神光/极光/霓虹/静谧四套沉浸式样式下合并为一张玻璃卡片（上信息 / 下操作，中间细分隔线） -->
        <div class="fp-now">
        <div class="fp-song-meta">
          <!-- 沉浸式左下信息区封面缩略图（用户截图反馈「这里可以做个封面图」）：
               复用 CoverArt，classic 样式隐藏，仅非 classic 舞台显示；eager 立即加载避免首屏空框。 -->
          <CoverArt :raw="cover" :label="song?.title" :artist="song?.artist" :album="song?.album" eager class="fp-meta-cover" />
          <div class="fp-song-text">
            <div class="fp-song-title">{{ song?.title }} <span class="fp-quality" :title="qualityLabel(quality)">{{ quality }}</span></div>
            <div class="fp-song-sub">{{ song?.artist }}<span v-if="song?.album"> · {{ song?.album }}</span></div>
          </div>
        </div>
        <!-- 操作区：与封面同宽的胶囊栏，图标主导 + 两字标签，数字收敛为角标 -->
        <div class="fp-actions">
          <button class="fp-action" :class="{ liked }" :title="liked ? '取消喜欢' : '喜欢'" @click="toggleLike">
            <span class="fp-action-ico">
              <svg class="fp-action-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M12 20s-7-4.4-7-9a4 4 0 0 1 7-2.6A4 4 0 0 1 19 11c0 4.6-7 9-7 9Z" :fill="liked ? 'currentColor' : 'none'" />
              </svg>
            </span>
            <span class="fp-action-label">{{ liked ? '已喜欢' : '喜欢' }}</span>
          </button>
          <div class="fp-fav-wrap">
            <button class="fp-action" title="收藏到歌单" @click="store.toggleFavoriteMenu(song.key)">
              <span class="fp-action-ico">
                <svg class="fp-action-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
                  <path d="M12 5v14M5 12h14" />
                </svg>
              </span>
              <span class="fp-action-label">收藏</span>
            </button>
            <div v-if="store.favoriteMenuFor === song.key" class="fp-fav-menu" @click.stop>
              <div class="fp-fav-head">收藏到</div>
              <button class="fp-fav-item" @click="store.addToPlaylist(song.key, 'favorite', song.title, song.artist)">♥ 我喜欢的音乐</button>
              <button v-for="(keys, name) in store.playlist.lists" :key="name" class="fp-fav-item" @click="store.addToPlaylist(song.key, name, song.title, song.artist)">▤ {{ name }}</button>
              <div class="fp-fav-new">
                <input v-model="store.newPlaylistName" placeholder="新建歌单名" @keyup.enter="store.createPlaylistAndAdd(song.key, song.title, song.artist)">
                <button @click="store.createPlaylistAndAdd(song.key, song.title, song.artist)">创建并收藏</button>
              </div>
            </div>
          </div>
          <DownloadButton :song="downloadSong" menu-id="full-player" variant="action" />
          <button class="fp-action" title="评论" @click="store.openComments()">
            <span class="fp-action-ico">
              <svg class="fp-action-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M20 15a3 3 0 0 1-3 3H8l-4 3V6a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3v9Z" />
              </svg>
              <span v-if="store.comments?.total" class="fp-action-badge">{{ fmtCount(store.comments.total) }}</span>
            </span>
            <span class="fp-action-label">评论</span>
          </button>
          <!-- 歌词工具开关：默认收起，点击后展开右侧 offset/换歌词工具条 -->
          <button class="fp-action fp-lyric-tool-toggle" :class="{ active: lyricToolsOpen }" :aria-expanded="lyricToolsOpen" title="歌词同步 / 换歌词" @click="toggleLyricTools">
            <span class="fp-action-ico">
              <svg class="fp-action-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M4 6h10M18 6h2M4 12h3M11 12h9M4 18h8M16 18h4" />
                <circle cx="16" cy="6" r="2" /><circle cx="9" cy="12" r="2" /><circle cx="14" cy="18" r="2" />
              </svg>
            </span>
            <span class="fp-action-label">歌词</span>
          </button>
        </div>
        </div>
      </div>

      <!-- 右：歌词 -->
      <div class="fp-right">
        <div v-if="store.lyricLoading" class="fp-lyric-empty">加载歌词中…</div>
        <div v-else-if="!lines.length" class="fp-lyric-empty">该歌曲暂无歌词</div>
        <div v-else ref="listRef" class="fp-lyric-list" :class="{ 'fp-lyric-stage': immersive }">
          <div v-for="(line, i) in immersive ? stageLines : lines" :key="line.idx ?? i" class="lyric-line"
            :class="{ active: (line.idx ?? i) === curIndex, past: (line.idx ?? i) < curIndex,
              'stage-prev': immersive && (line.idx ?? i) < curIndex,
              'stage-next': immersive && (line.idx ?? i) > curIndex }" @click="store.seek(line.time)">
            <div class="lyric-text">{{ line.text }}</div>
            <div v-if="line.trans" class="lyric-trans">{{ line.trans }}</div>
          </div>
        </div>
      </div>
    </div>

    <!-- 底部播放控制 -->
    <div class="fp-controls">
      <div class="fp-progress">
        <span class="time">{{ fmtTime(store.currentTime) }}</span>
        <input type="range" class="progress" min="0" :max="store.duration || 100" step="0.1" :value="store.currentTime" @input="store.seek(Number(($event.target as HTMLInputElement).value))">
        <span class="time">{{ fmtTime(store.duration) }}</span>
      </div>
      <div class="fp-ctrl-row">
        <!-- 三栏 grid：左占位 / 中播放三键 / 右停靠切换，播放键始终视觉居中。
             来源：docs/设计调研-停靠按钮移入播放控制行.md（Spotify miniplayer 右下角 + Radix Toolbar 1fr auto 1fr） -->
        <!-- 左占位：歌词微调工具条落在这里，填掉播放键左侧留白（面板向上弹，不遮歌词） -->
        <div class="fp-ctrl-side fp-ctrl-side-l">
          <div v-if="lyricToolsOpen" class="lyric-tools">
            <div class="lt-offset">
              <span class="lt-offset-hint" title="只调整歌词显示时间，不改变歌曲播放进度">歌词时间</span>
              <button title="歌词延后 0.5 秒（歌词跑太快、提前出现时点这个）" @click="store.adjustLyricOffset(-0.5)"><span class="lt-sign">−</span>延后</button>
              <span class="lt-offset-val" :class="{ active: (store.lyric.offset || 0) !== 0 }" title="当前歌词偏移">
                {{ (store.lyric.offset || 0) === 0 ? '同步' : ((store.lyric.offset || 0) > 0 ? '+' : '') + (store.lyric.offset || 0).toFixed(1) + 's' }}
              </span>
              <button title="歌词提前 0.5 秒（歌词跑太慢、跟不上歌声时点这个）" @click="store.adjustLyricOffset(0.5)">提前<span class="lt-sign">+</span></button>
              <button v-if="(store.lyric.offset || 0) !== 0" class="lt-reset" title="重置偏移" @click="store.resetLyricOffset()">↺</button>
            </div>
            <button class="lt-search-btn" :class="{ active: store.lyricSearchOpen }" @click="toggleLyricSearch">换歌词</button>
          </div>
          <Transition name="fp-panel">
            <div v-if="lyricToolsOpen && store.lyricSearchOpen" class="lyric-search-panel" @click.stop>
              <div class="ls-row">
                <input v-model="lyricKeyword" placeholder="歌名 歌手（如：无名的人 毛不易）" @keyup.enter="doSearchLyric">
                <button :disabled="store.lyricSearching" @click="doSearchLyric">搜索</button>
              </div>
              <div v-if="lyricSearchMsg" class="ls-msg">{{ lyricSearchMsg }}</div>
              <div v-if="lyricSearchResult" class="ls-actions">
                <button class="ls-use" @click="useSearchedLyric">使用此歌词</button>
                <button class="ls-cancel" @click="store.lyricSearchOpen = false">取消</button>
              </div>
              <button v-if="store.lyric.custom" class="ls-restore" @click="store.applyCustomLyric('')">恢复默认歌词</button>
            </div>
          </Transition>
        </div>
        <!-- 播放三键严格居中；队列 + 形态切换作为附属组绝对定位在其右侧，既顺手又不挤占中栏宽度 -->
        <div class="fp-ctrl-main">
          <button class="fp-ctrl" title="上一首" @click="store.playPrev()">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 5v14M18 5l-9 7 9 7V5Z" /></svg>
          </button>
          <button class="fp-ctrl fp-play-btn" :title="store.isPlaying ? '暂停' : '播放'" @click="store.togglePlay()">
            <svg v-if="store.isPlaying" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M9 5v14M15 5v14" /></svg>
            <svg v-else viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5l11 7-11 7V5Z" /></svg>
          </button>
          <button class="fp-ctrl" title="下一首" @click="store.playNext()">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 5v14M6 5l9 7-9 7V5Z" /></svg>
          </button>
          <!-- 队列：作为播放控制附属键，绝对定位在播放键右侧，不挤占中栏宽度 -->
          <div class="fp-ctrl-extras">
            <button class="fp-ctrl fp-queue-ctrl" title="播放队列" @click="store.openQueue()">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h11M4 12h11M4 18h7" /><path d="m17 15 5 3-5 3v-6Z" /></svg>
            </button>
          </div>
        </div>
        <!-- 右占位：播放器样式入口落在这里，填掉播放键右侧留白 -->
        <div class="fp-ctrl-side fp-ctrl-side-r">
          <div class="fp-style-bar">
            <button class="fp-style-entry" :class="{ active: store.playerStylePanelOpen }" :aria-expanded="store.playerStylePanelOpen"
              title="切换全屏播放器样式" @click="store.playerStylePanelOpen = !store.playerStylePanelOpen">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <rect x="3" y="3" width="18" height="18" rx="2" /><path d="M3 9h18M9 9v12" />
              </svg>
              <span>播放器样式</span>
            </button>
            <Transition name="fp-panel">
              <div v-if="store.playerStylePanelOpen" class="fp-style-panel" @click.stop>
                <div class="fps-head">
                  <span>播放器样式</span>
                  <button class="fps-close" title="关闭" @click="store.playerStylePanelOpen = false">✕</button>
                </div>
                <div class="fps-tip">仅全屏播放器生效，切换后自动记住选择</div>
                <div class="fps-grid">
                  <button v-for="s in store.playerStyles" :key="s.id" class="fps-item" :class="{ active: store.playerStyle === s.id }"
                    :aria-pressed="store.playerStyle === s.id" :title="s.desc" @click="store.setPlayerStyle(s.id)">
                    <span class="fps-thumb" :style="{ background: s.swatch }"></span>
                    <span class="fps-name">{{ s.name }}</span>
                    <span v-if="store.playerStyle === s.id" class="fps-check">✓</span>
                  </button>
                </div>
              </div>
            </Transition>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
