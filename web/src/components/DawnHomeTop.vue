<script setup lang="ts">
/**
 * 朝霞设计语言首页顶部（全主题共用）：
 * 日期问候 + 胶囊搜索 + 热门搜索 → 每日推荐 / 私人漫游 / 编辑精选 三主卡 → 最近播放（预览 3 首）。
 * 发现页（DiscoverView.vue）在所有主题下都挂载这一套设计语言与排版，
 * 只读既有 store 数据，不直接发请求（由父组件负责加载）。
 */
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { useAppStore } from '../stores/app';
import CoverArt from './CoverArt.vue';
import DailyCover from './DailyCover.vue';
import { dailyTracksFor, seededShuffle } from '../daily';
import type { LibraryEntry, RecentPlayed, Song } from '../types';

interface Track {
  key: string;
  title: string;
  artist: string;
  album?: string;
  cover?: string;
  raw: any;
  local: boolean;
}

const store = useAppStore();
/** 「最近播放」tab 下由下方独立列表承载，顶部预览列表隐藏，避免同页重复 */
const props = defineProps<{ hideRecent?: boolean }>();
/** 首页最近播放预览右侧「查看更多」：切到下方「最近播放」tab（完整列表） */
const emit = defineEmits<{ (e: 'open-recent'): void }>();

/* ---- 问候：本地日期 + 时段 ---- */
const now = new Date();
const dateLabel = `${now.getMonth() + 1}月${now.getDate()}日 星期${'日一二三四五六'[now.getDay()]}`;
const greeting = computed(() => {
  const h = new Date().getHours();
  if (h < 5) return '夜深了，听点音乐吧';
  if (h < 11) return '早上好，听点音乐吧';
  if (h < 14) return '中午好，听点音乐吧';
  if (h < 18) return '下午好，听点音乐吧';
  return '晚上好，听点音乐吧';
});

const hotKeywords = ['周杰伦', '林俊杰', '苏打绿', '陈奕迅', '五月天', '邓紫棋', '时代少年团', '毛不易'];

const narrow = ref(window.innerWidth <= 680);
const heroPlaceholder = computed(() => (narrow.value ? '搜索歌曲、歌手' : '搜索歌曲、歌手，如「周杰伦 七里香」'));
function onResize() { narrow.value = window.innerWidth <= 680; }

function goSearch() {
  const kw = store.keyword.trim();
  if (kw) store.searchFor(kw);
  else store.pushView('search');
}
function hotSearch(k: string) { store.searchFor(k); }

/* ---- 平台品牌色（角标 / 来源文字沿用全站约定） ---- */
const platformBadge: Record<string, { name: string; short: string; color: string }> = {
  wy: { name: '网易云', short: '网', color: '#e8413b' },
  tx: { name: 'QQ音乐', short: 'Q', color: '#31c27c' },
  kg: { name: '酷狗', short: '狗', color: '#2b8cff' },
  kw: { name: '酷我', short: '酷', color: '#ff7a45' },
  bili: { name: '哔哩哔哩', short: 'B', color: '#fb7299' },
};
const badge = (key?: string) => platformBadge[key || ''] || platformBadge.wy;

/* ---- 数据池：在线新歌（私人漫游兜底；每日推荐池见 daily.ts） ---- */
const newTracks = computed<Track[]>(() => (store.onlineHome?.newSongs || []).map((s: Song) => ({
  key: s.key, title: s.title, artist: s.artist, album: s.album, cover: s.cover, raw: s, local: false,
})));

/** 每日推荐：按本地日期做种子的确定性洗牌（同一天稳定、跨天变化）。
 *  计算逻辑抽到 daily.ts，发现页卡片与「每日推荐」歌单详情共用同一份 12 首。 */
const today = ref(new Date());
const daily = computed(() => dailyTracksFor(store, today.value));
const dailyTracks = computed<Track[]>(() => daily.value.tracks);
const dailyHero = computed<Track | null>(() => dailyTracks.value[0] || null);

function playDaily() {
  if (!dailyTracks.value.length) { store.showToast('曲库还在准备中，稍后再试'); return; }
  store.playAll(dailyTracks.value.map((t) => t.raw), daily.value.local);
}
/** 点击卡片：点开「每日推荐」歌单详情（虚拟歌单，不写入服务端自建歌单） */
function openDaily() { store.openDailyPlaylist(); }

/* ---- 私人漫游：优先随机本地曲库，空库回退在线新歌 ---- */
const roamTrack = computed<Track | null>(() => {
  const p = store.playing as any;
  if (p?.title) {
    return { key: p.key || '', title: p.title, artist: p.artist || '', album: p.album || '', cover: p.cover || '', raw: p, local: true };
  }
  return dailyHero.value;
});
async function startRoam() {
  if (store.library.length) { await store.shuffleLibrary(12); return; }
  if (newTracks.value.length) {
    const picked = seededShuffle(newTracks.value, Date.now() % 2147483647).slice(0, 12);
    await store.playAll(picked.map((t) => t.raw), false);
    return;
  }
  store.showToast('曲库还在准备中，稍后再试');
}

/* ---- 编辑精选：在线歌单首条 ---- */
const featured = computed(() => (store.onlineHome?.playlists || [])[0] || null);
function openFeatured() {
  if (featured.value) store.openOnlinePlaylist(featured.value.id, featured.value.platform);
  else document.getElementById('dawn-playlists')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

/* ---- 最近播放：本地历史回放（首页仅预览最近 3 首，完整列表在下方「最近播放」tab） ---- */
const recentPlayed = computed<RecentPlayed[]>(() => (store.recentPlayed || []).slice(0, 3));

function resolvePlayable(item: RecentPlayed): { raw: any; local: boolean } | null {
  const entry = store.library.find((e: LibraryEntry) => e.key === item.key
    || (item.platform && item.songId && e.platform === item.platform && String(e.songId) === String(item.songId)));
  if (entry) return { raw: entry, local: true };
  if (item.platform && item.songId) {
    const pName = badge(item.platform).name;
    const song: Song = {
      id: item.key, title: item.title, artist: item.artist, album: item.album || '', cover: item.cover || '',
      duration: 0, durationText: '', platform: item.platform, platformName: pName,
      songId: item.songId, key: item.key, qualities: ['128k'], sourceCount: 1,
      sources: [{ platform: item.platform, platformName: pName, songId: item.songId, key: item.key, qualities: ['128k'] }],
    };
    return { raw: song, local: false };
  }
  return null;
}
function playRecentItem(item: RecentPlayed) {
  const p = resolvePlayable(item);
  if (!p) { store.showToast('这首歌暂时无法回放'); return; }
  if (p.local) store.playLibrarySong(p.raw);
  else store.playSong(p.raw);
}
const isLiked = (item: RecentPlayed) => store.isFavorite(item.key);
async function toggleLike(item: RecentPlayed) {
  if (isLiked(item)) { await store.unfavorite(item.key); return; }
  const p = resolvePlayable(item);
  if (p) await store.favorite(p.raw);
}

onMounted(() => {
  window.addEventListener('resize', onResize);
  onResize();
});
onUnmounted(() => window.removeEventListener('resize', onResize));
</script>

<template>
  <div class="dawn-home-top">
    <!-- 顶部：日期 + 问候 + 胶囊搜索 + 热词 -->
    <header class="dawn-hero">
      <div class="dawn-greet">
        <span class="dawn-date">{{ dateLabel }}</span>
        <h1>{{ greeting }}</h1>
        <p class="dawn-sub">多平台聚合搜索 · 自动匹配最佳版本 · 一个曲库，处处可听</p>
      </div>

      <div class="dawn-search-row">
        <div class="dawn-search">
          <span class="dawn-search-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
          </span>
          <input
            v-model="store.keyword"
            class="dawn-input"
            :placeholder="heroPlaceholder"
            aria-label="搜索歌曲或歌手"
            @keyup.enter="goSearch"
          >
          <button v-if="store.keyword" class="dawn-clear" title="清空" @click="store.keyword = ''">×</button>
          <button class="dawn-search-btn" @click="goSearch">搜索</button>
        </div>
      </div>

      <div class="dawn-hot">
        <span class="dawn-hot-label">热门搜索</span>
        <button v-for="k in hotKeywords" :key="k" class="dawn-hot-chip" @click="hotSearch(k)">{{ k }}</button>
      </div>
    </header>

    <!-- 三主卡：每日推荐 / 私人漫游 / 编辑精选（参考案例的横排主视觉卡） -->
    <section class="dawn-feature-grid" aria-label="今日推荐">
      <!-- 每日推荐：整卡点击进入「每日推荐」歌单详情；卡内「播放」按钮直接播放 12 首 -->
      <div class="dawn-feature dawn-feature--daily" role="button" tabindex="0" @click="openDaily" @keyup.enter="openDaily">
        <span class="dawn-feature-eyebrow">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15" rx="3"/><path d="M8 3v4M16 3v4M3.5 10h17"/></svg>
          每天 {{ dailyTracks.length || 12 }} 首
        </span>
        <strong class="dawn-feature-title">每日推荐</strong>
        <span class="dawn-feature-sub">{{ dailyHero ? `${dailyHero.artist} · ${dailyHero.title}` : '曲库更新后为你挑选' }}</span>
        <button class="dawn-pill-btn" title="播放今日 12 首" @click.stop="playDaily">
          <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5l11 7-11 7V5Z"/></svg> 播放
        </button>
        <span class="dawn-daily-art" aria-hidden="true">
          <DailyCover :date="today" class="dawn-daily-cover" />
        </span>
      </div>

      <button class="dawn-feature dawn-feature--roam" @click="startRoam">
        <span class="dawn-feature-eyebrow">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12h3l2.5-6 5 12 2.5-6h3"/></svg>
          私人漫游
        </span>
        <strong class="dawn-feature-title">{{ roamTrack?.title || '开启你的漫游' }}</strong>
        <span class="dawn-feature-sub">{{ roamTrack ? roamTrack.artist : '从曲库里随机挑一些好歌' }}</span>
        <span class="dawn-roam-actions">
          <span class="dawn-pill-btn dawn-pill-btn--light"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5l11 7-11 7V5Z"/></svg> 开始漫游</span>
          <span class="dawn-round-btn" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 5l7 7-7 7V5ZM13 5l7 7-7 7V5Z"/></svg>
          </span>
        </span>
        <span class="dawn-roam-art" aria-hidden="true">
          <CoverArt :raw="roamTrack?.cover" :label="roamTrack?.title || '私人漫游'" class="dawn-roam-cover" />
        </span>
      </button>

      <button class="dawn-feature dawn-feature--pick" @click="openFeatured">
        <span class="dawn-feature-eyebrow">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l2.2 5.3L20 9.2l-4.2 3.8L17 19l-5-3.1L7 19l1.2-6L4 9.2l5.8-.9L12 3Z"/></svg>
          编辑精选
        </span>
        <strong class="dawn-feature-title">{{ featured?.name || '歌单广场' }}</strong>
        <span class="dawn-feature-sub">{{ featured ? `${badge(featured.platform).name} · 精选歌单` : '发现更多主题歌单' }}</span>
        <span class="dawn-soft-btn">去看看 <span aria-hidden="true">›</span></span>
        <span class="dawn-pick-art" aria-hidden="true">
          <CoverArt :raw="featured?.cover" :label="featured?.name || '歌单广场'" class="dawn-pick-cover" />
        </span>
      </button>
    </section>

    <!-- 最近播放：本地历史（localStorage），首页只预览最近 3 首，查看更多切到下方完整列表 tab -->
    <section v-if="!props.hideRecent" id="dawn-recent" class="dawn-section">
      <div class="dawn-section-head">
        <h2>最近播放</h2>
        <button v-if="recentPlayed.length" class="dawn-section-more" title="查看全部最近播放" @click="emit('open-recent')">查看更多 <span aria-hidden="true">›</span></button>
      </div>
      <div v-if="recentPlayed.length" class="dawn-recent-list">
        <div
          v-for="item in recentPlayed"
          :key="item.key"
          class="dawn-recent-row"
          role="button"
          tabindex="0"
          @click="playRecentItem(item)"
          @keyup.enter="playRecentItem(item)"
        >
          <span class="dawn-recent-cover"><CoverArt :raw="item.cover" :label="item.title" /></span>
          <span class="dawn-recent-main">
            <strong class="dawn-recent-title">{{ item.title }}</strong>
            <small class="dawn-recent-sub">{{ item.artist }}</small>
          </span>
          <span class="dawn-recent-album">{{ item.album || '—' }}</span>
          <span class="dawn-recent-actions">
            <button class="dawn-icon-btn" :class="{ liked: isLiked(item) }" :title="isLiked(item) ? '取消喜欢' : '喜欢'" @click.stop="toggleLike(item)">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20s-7-4.4-7-9a4 4 0 0 1 7-2.6A4 4 0 0 1 19 11c0 4.6-7 9-7 9Z" :fill="isLiked(item) ? 'currentColor' : 'none'" /></svg>
            </button>
            <button class="dawn-icon-btn dawn-play-mini" title="播放" @click.stop="playRecentItem(item)">
              <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5l11 7-11 7V5Z"/></svg>
            </button>
          </span>
        </div>
      </div>
      <div v-else class="dawn-empty">
        <span class="dawn-empty-ico" aria-hidden="true">♪</span>
        <p>还没有播放记录，点上方卡片或搜索一首歌开始吧</p>
      </div>
    </section>
  </div>
</template>
