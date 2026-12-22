<script setup lang="ts">
/**
 * 发现音乐首页（全主题统一）：朝霞设计语言顶部（DawnHomeTop）+ 经典 6 个 tab。
 * 顶部：日期问候 / 胶囊搜索 / 热门搜索 / 三主卡（每日推荐 / 私人漫游 / 编辑精选）/ 最近播放；
 * 下方：精选推荐 / 歌单广场 / 热门榜单 / 新歌速递 / 歌手图鉴 / 最近播放（本地播放历史列表）。
 * 在线数据由后端聚合多平台内容成一份（交错排列、每条带平台角标），
 * 用户无需切换即可一次浏览；30 分钟缓存，断网时为空不影响本地内容。
 */
import { computed, ref, onMounted, nextTick } from 'vue';
import { Swiper as SwiperComponent, SwiperSlide } from 'swiper/vue';
import { EffectCoverflow, Autoplay, A11y } from 'swiper/modules';
import 'swiper/css';
import 'swiper/css/effect-coverflow';
import type { Swiper as SwiperClass } from 'swiper';
import { useAppStore } from '../stores/app';
import CoverArt from './CoverArt.vue';
import DawnHomeTop from './DawnHomeTop.vue';
import type { LibraryEntry, RecentPlayed, Song } from '../types';
import { formatCount } from '../format';

const store = useAppStore();

/** 各平台的品牌色角标（数据自带 platform，展示在每张卡片上） */
const platformBadge: Record<string, { name: string; short: string; color: string }> = {
  wy: { name: '网易云', short: '网', color: '#e8413b' },
  tx: { name: 'QQ音乐', short: 'Q', color: '#31c27c' },
  kg: { name: '酷狗', short: '狗', color: '#2b8cff' },
  kw: { name: '酷我', short: '酷', color: '#ff7a45' },
  bili: { name: '哔哩哔哩', short: 'B', color: '#fb7299' },
};
const badge = (key?: string) => platformBadge[key || ''] || platformBadge.wy;

const recent = computed(() => store.discover?.recent || []);
const artistWall = computed(() => store.discover?.artistWall || []);

// 三个在线模块共享一份多平台复合数据
const playlists = computed(() => store.onlineHome?.playlists || []);
const charts = computed(() => store.onlineHome?.charts || []);
const newSongs = computed(() => store.onlineHome?.newSongs || []);
// 歌手发现：四平台热门榜 + 编辑精选经典组（后端取回更大的池，前端首屏限量 + 倍量展开）
const hotArtists = computed(() => store.onlineArtists?.hot || []);
const classicGroups = computed(() => store.onlineArtists?.classics || []);

/* ---- 歌手区倍量展开：首屏限量，点「查看更多」按倍量(k*2)逐步放出，封顶后端取回量 ----
   设计依据见 docs/设计调研-歌手查看更多倍量展开.md（Show More / 渐进呈现 / 全站 .section-expand 语言）。
   热门区与每个经典组各自独立展开态；精选聚合 tab 只限量、不显示按钮（与其它模块一致）。 */
const HOT_PREVIEW = 8;                 // 歌手 tab 热门首屏 8 → 16 → 32
const CLASSIC_PREVIEW = 6;            // 歌手 tab 经典组每组首屏 6 → 12
/** 精选 tab 热门歌手 Rail 预览量：横向滚动不怕多，8 位在一屏内滑动浏览；
    经典组完整下沉到「歌手」tab。依据 Spotify Circular Artist Card + Horizontal Rail
    + 网易云 2023「推荐页聚焦精简、完整内容下沉独立 tab」改版。 */
const FEATURED_HOT = 8;
const hotVisible = ref(HOT_PREVIEW);
const classicVisible = ref<Record<string, number>>({});

/** 精选态取固定预览量；歌手 tab 取可倍量展开量 */
const displayHotArtists = computed(() =>
  hotArtists.value.slice(0, isFeatured.value ? FEATURED_HOT : hotVisible.value));
const hotHasMore = computed(() => !isFeatured.value && hotArtists.value.length > HOT_PREVIEW);
/** 经典组当前展示条数：精选 tab 固定首屏限量；歌手 tab 按各组展开态 */
function classicVisibleCount(id: string) {
  return isFeatured.value ? CLASSIC_PREVIEW : (classicVisible.value[id] ?? CLASSIC_PREVIEW);
}
function classicItems(group: { id: string; items: any[] }) {
  return group.items.slice(0, classicVisibleCount(group.id));
}
function classicHasMore(group: { id: string; items: any[] }) {
  return !isFeatured.value && group.items.length > CLASSIC_PREVIEW;
}
/** 倍量展开：当前展示数翻倍，封顶数据池长度；已全部展开则收起回首屏 */
function toggleHot() {
  if (hotVisible.value >= hotArtists.value.length) hotVisible.value = HOT_PREVIEW;
  else hotVisible.value = Math.min(hotVisible.value * 2, hotArtists.value.length);
}
function hotExpanded() {
  return hotVisible.value >= hotArtists.value.length;
}
function toggleClassic(group: { id: string; items: any[] }) {
  if (classicVisibleCount(group.id) >= group.items.length) classicVisible.value[group.id] = CLASSIC_PREVIEW;
  else classicVisible.value[group.id] = Math.min(classicVisibleCount(group.id) * 2, group.items.length);
}
function classicExpanded(group: { id: string; items: any[] }) {
  return classicVisibleCount(group.id) >= group.items.length;
}
/** 切换 tab 时收起所有歌手展开态，回到首屏限量视图 */
function resetArtistExpand() {
  hotVisible.value = HOT_PREVIEW;
  classicVisible.value = {};
}

/* ---- Banner 轮播：EffectCoverflow 3D 封面流（全主题统一） ---- */
const slides = computed(() => playlists.value.slice(0, 9));
const coverflowModules = [EffectCoverflow, Autoplay, A11y];
/** 减少动态：关 3D 与自动播放 */
const reduceMotion = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const coverflowEffect = {
  rotate: reduceMotion ? 0 : 26,
  stretch: 0,
  depth: reduceMotion ? 0 : 170,
  scale: reduceMotion ? 1 : .82,
  modifier: 1,
  slideShadows: false,
};
const swiperSpeed = reduceMotion ? 0 : 620;
const swiperAutoplay = reduceMotion ? false : { delay: 5000, disableOnInteraction: false, pauseOnMouseEnter: true };

const swiperRef = ref<SwiperClass | null>(null);
const activeDot = ref(0);
function onSwiper(sw: SwiperClass) { swiperRef.value = sw; activeDot.value = sw.realIndex; }
function onSlideChange(sw: SwiperClass) { activeDot.value = sw.realIndex; }
function nextSlide() { swiperRef.value?.slideNext(); }
function prevSlide() { swiperRef.value?.slidePrev(); }
function goSlide(i: number) { swiperRef.value?.slideToLoop(i); }
/** tab 切换 / 数据加载后刷新 Swiper 布局；autoplay 随组件 v-if 销毁重建自然启停 */
function startSlides() { swiperRef.value?.update(); }
function stopSlides() { swiperRef.value?.autoplay?.stop(); }

/* ---- 子选项卡：仿网易云首页分类，label 统一四字以求排版齐整 ----
   点击只看对应模块，避免首屏把全部内容堆在一起导致下滑超长；
   「精选」为聚合视图，各模块限量展示，点进具体 tab 再看全部。文案只用于渲染，逻辑一律走 key。 */
type DiscoverTab = 'featured' | 'playlists' | 'charts' | 'new' | 'artists' | 'recent';
const discoverTabs: { key: DiscoverTab; label: string }[] = [
  { key: 'featured', label: '精选推荐' },
  { key: 'playlists', label: '歌单广场' },
  { key: 'charts', label: '热门榜单' },
  { key: 'new', label: '新歌速递' },
  { key: 'artists', label: '歌手图鉴' },
  { key: 'recent', label: '最近播放' },
];
const activeTab = ref<DiscoverTab>('featured');
const tabsBar = ref<HTMLElement | null>(null);
const isFeatured = computed(() => activeTab.value === 'featured');
/** 该模块是否可见：精选聚合全部，其他 tab 只看自己 */
const show = (key: DiscoverTab) => isFeatured.value || activeTab.value === key;
function pickTab(key: DiscoverTab) {
  activeTab.value = key;
  // 切换 tab 收起展开态，回到松弛的首屏限量视图
  playlistExpanded.value = false;
  chartsExpanded.value = false;
  newExpanded.value = false;
  resetArtistExpand();
  stopSlides();
  if (key === 'featured') startSlides();
  // 长首页顶部 + 6 tab：把 tab 栏滚到吸顶位置，新 tab 内容正好从第一行看起
  nextTick(() => {
    if (tabsBar.value) tabsBar.value.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
}
/* ---- 首屏限量常量（必须先于下方 computed 声明，避免重构时踩 TDZ）---- */
/** 全量 tab 首屏限量：歌单广场 12 张（3 行大卡），排行榜 12 张（3 行）；展开后看全量 */
const PAGE_SIZE = 12;
/** 精选 Tab 预览量：与全量首屏一致给足 12 张，宽屏 auto-fill 出 7~9 列时有卡片填满、不留白 */
const FEATURED_PREVIEW = 12;

/* ---- 精选视图的内容分工（与 Banner 去重）----
   参考网易云首页：顶部 Banner 是「编辑精选 / 运营曝光位」，下方推荐是另一套内容
   （按风格场景或热度组织的歌单），两者不应是同一份数据的两种排版。
   本项目只有一份在线歌单数据，因此按「Banner 取前 9 张做焦点，热门歌单从剩余数据按播放量取 12 张」
   拆分语义：Banner = 编辑精选，下方 = 热门歌单；歌单广场 tab 仍是全量浏览。 */
const featuredPlaylists = computed(() =>
  playlists.value.slice(slides.value.length)
    .sort((a, b) => (b.playCount || 0) - (a.playCount || 0))
    .slice(0, FEATURED_PREVIEW)
);
/* ---- 松弛网格：全量 tab 先限量展示，点「展开全部」再看完整集合，避免一次铺满密密麻麻 ---- */
const playlistExpanded = ref(false);
const chartsExpanded = ref(false);
const newExpanded = ref(false);
const displayPlaylists = computed(() => {
  if (isFeatured.value) return featuredPlaylists.value;
  return playlistExpanded.value ? playlists.value : playlists.value.slice(0, PAGE_SIZE);
});
const displayCharts = computed(() => {
  if (isFeatured.value) return charts.value.slice(0, FEATURED_PREVIEW);
  return chartsExpanded.value ? charts.value : charts.value.slice(0, PAGE_SIZE);
});
const displayNewSongs = computed(() => {
  if (isFeatured.value) return newSongs.value.slice(0, FEATURED_PREVIEW);
  return newExpanded.value ? newSongs.value : newSongs.value.slice(0, PAGE_SIZE);
});
/* ---- 「最近播放」tab：本地播放历史（localStorage，最多 20 条），与首页顶部列表同一套数据与样式 ---- */
const recentPlayed = computed<RecentPlayed[]>(() => store.recentPlayed || []);
function resolveRecentPlayable(item: RecentPlayed): { raw: any; local: boolean } | null {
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
  const p = resolveRecentPlayable(item);
  if (!p) { store.showToast('这首歌暂时无法回放'); return; }
  if (p.local) store.playLibrarySong(p.raw);
  else store.playSong(p.raw);
}
const isRecentLiked = (item: RecentPlayed) => store.isFavorite(item.key);
async function toggleRecentLike(item: RecentPlayed) {
  if (isRecentLiked(item)) { await store.unfavorite(item.key); return; }
  const p = resolveRecentPlayable(item);
  if (p) await store.favorite(p.raw);
}

/** 榜单/新歌序号统一两位补零，视觉更像编辑榜单而非表格行号 */
const rankLabel = (i: number) => String(i + 1).padStart(2, '0');

/** 在线歌单/榜单点击：用该条目自身的平台进详情，保证播放链路正确 */
function openOnline(id: string, platform?: string) {
  store.openOnlinePlaylist(id, platform || 'wy');
}

onMounted(() => {
  store.loadDiscover();
  store.loadOnlineHome().then(startSlides);
  store.loadOnlineArtists();
});
</script>

<template>
  <section class="page discover-page">
    <!-- 全主题统一：朝霞设计语言顶部（日期问候/胶囊搜索/热门搜索/三主卡/最近播放） -->
    <DawnHomeTop :hide-recent="activeTab === 'recent'" @open-recent="pickTab('recent')" />

    <div v-if="store.discoverLoading && !store.discover" class="loading">加载中…</div>

    <template v-else>
      <!-- 子选项卡：仿网易云首页分类，sticky 吸顶 + 横向可滚动 -->
      <div ref="tabsBar" class="discover-tabs" role="tablist">
        <button
          v-for="t in discoverTabs"
          :key="t.key"
          class="discover-tab"
          :class="{ active: activeTab === t.key }"
          role="tab"
          :aria-selected="activeTab === t.key"
          @click="pickTab(t.key)"
        >{{ t.label }}</button>
      </div>

      <!-- 封面流 Banner：Coverflow 主卡固定幅面，两侧按页宽露出多张折叠缩放卡（仅精选 tab） -->
      <div v-if="isFeatured && slides.length" class="discover-carousel">
        <SwiperComponent
          class="coverflow-swiper"
          :modules="coverflowModules"
          effect="coverflow"
          :coverflow-effect="coverflowEffect"
          :centered-slides="true"
          slides-per-view="auto"
          :loop="true"
          :speed="swiperSpeed"
          :autoplay="swiperAutoplay"
          :grab-cursor="true"
          :watch-slides-progress="true"
          :observer="true"
          :observe-parents="true"
          @swiper="onSwiper"
          @slide-change="onSlideChange"
        >
          <!-- 轮播卡按序轮换三套配色/封面造型（与首页三主卡同色系质感）：daily 粉紫 / roam 深紫 / pick 蓝青 -->
          <SwiperSlide v-for="(pl, i) in slides" :key="pl.platform + pl.id" class="coverflow-slide">
            <button class="banner-card" :class="`banner-card--${['daily', 'roam', 'pick'][i % 3]}`" @click="openOnline(pl.id, pl.platform)">
              <!-- 背景层：封面放大虚化铺底，模糊让方图铺横版的比例失衡不再刺眼 -->
              <CoverArt :raw="pl.cover" :label="pl.name" class="banner-bg" />
              <span class="banner-veil"></span>
              <!-- 网易云「左文右图」范式：左侧文案分三层左对齐，右侧独立封面 -->
              <span class="banner-copy">
                <span class="banner-eyebrow">
                  <span class="banner-eyebrow-rule"></span>
                  <span class="platform-tag tag-inline" :style="{ background: badge(pl.platform).color }">{{ badge(pl.platform).short }}</span>
                  {{ badge(pl.platform).name }} · 歌单
                </span>
                <strong class="banner-title">{{ pl.name }}</strong>
                <span v-if="pl.playCount" class="banner-sub">▶ {{ formatCount(pl.playCount) }} 次播放</span>
              </span>
              <span class="banner-cover-frame">
                <CoverArt :raw="pl.cover" :label="pl.name" class="banner-cover" />
              </span>
            </button>
          </SwiperSlide>
        </SwiperComponent>
        <button class="carousel-arrow car-prev" title="上一张" @click.stop="prevSlide()">‹</button>
        <button class="carousel-arrow car-next" title="下一张" @click.stop="nextSlide()">›</button>
        <div class="carousel-dots">
          <button
            v-for="i in slides.length"
            :key="i"
            class="carousel-dot"
            :class="{ active: i - 1 === activeDot }"
            :title="`第 ${i} 张`"
            @click.stop="goSlide(i - 1)"
          ></button>
        </div>
      </div>

      <!-- 精选：热门歌单（Banner 之外的按热度歌单）；歌单广场：全量方卡网格 -->
      <div v-if="show('playlists')" class="discover-section preview-grid-section">
        <div class="section-head">
          <div class="section-title">
            <span class="eyebrow-kicker">{{ isFeatured ? 'Trending Playlists' : 'Playlist Square' }}</span>
            <div class="section-title-line">
              <h2>{{ isFeatured ? '热门歌单' : '歌单广场' }}</h2>
              <span class="section-sub">{{ isFeatured ? '大家都在听' : '为你精选的优质歌单' }}</span>
            </div>
          </div>
          <div class="section-head-actions">
            <button v-if="isFeatured" class="section-more" @click="pickTab('playlists')">更多 ›</button>
          </div>
        </div>
        <div v-if="store.onlineLoading && !displayPlaylists.length" class="module-skeleton">加载中…</div>
        <!-- 精选：方图封面卡（封面铺满，顶部播放量徽章，底部标题叠底） -->
        <div v-else-if="displayPlaylists.length && isFeatured" class="playlist-shelf">
          <button
            v-for="(pl, i) in displayPlaylists"
            :key="pl.platform + pl.id"
            class="shelf-card"
            @click="openOnline(pl.id, pl.platform)"
          >
            <CoverArt :raw="pl.cover" :label="pl.name" class="shelf-cover" />
            <span class="shelf-shade"></span>
            <span class="shelf-rank">{{ rankLabel(i) }}</span>
            <span v-if="pl.playCount" class="shelf-plays">♬ {{ formatCount(pl.playCount) }}</span>
            <span class="platform-tag" :style="{ background: badge(pl.platform).color }">{{ badge(pl.platform).short }}</span>
            <span class="shelf-play">▶</span>
            <span class="shelf-info">
              <strong class="shelf-name">{{ pl.name }}</strong>
              <span class="shelf-sub">{{ badge(pl.platform).name }} · 歌单</span>
            </span>
          </button>
        </div>
        <!-- 歌单广场：1:1 方卡网格（大卡 + 限量 12 张 + 展开全部） -->
        <div v-else-if="displayPlaylists.length" class="playlist-bento">
          <button
            v-for="(pl, i) in displayPlaylists"
            :key="pl.platform + pl.id"
            class="bento-card"
            :class="{ 'bento-feature': i === 0 }"
            @click="openOnline(pl.id, pl.platform)"
          >
            <div class="bento-cover-wrap">
              <CoverArt :raw="pl.cover" :label="pl.name" class="bento-cover" />
              <span class="platform-tag" :style="{ background: badge(pl.platform).color }">{{ badge(pl.platform).short }}</span>
              <span v-if="pl.playCount" class="bento-count">▶ {{ formatCount(pl.playCount) }}</span>
              <span class="bento-play">▶</span>
            </div>
            <div class="bento-name">{{ pl.name }}</div>
          </button>
        </div>
        <button
          v-if="!isFeatured && playlists.length > PAGE_SIZE"
          class="section-expand"
          @click="playlistExpanded = !playlistExpanded"
        >{{ playlistExpanded ? '收起歌单' : `展开全部 ${playlists.length} 个歌单` }} ›</button>
        <div v-if="!store.onlineLoading && !displayPlaylists.length" class="module-skeleton">暂无推荐</div>
      </div>

      <!-- 热榜：多平台复合 -->
      <div v-if="show('charts')" class="discover-section preview-grid-section">
        <div class="section-head">
          <div class="section-title">
            <span class="eyebrow-kicker">Charts</span>
            <div class="section-title-line">
              <h2>{{ isFeatured ? '热榜' : '排行榜' }}</h2>
              <span class="section-sub">聚合多平台 · 实时更新</span>
            </div>
          </div>
          <button v-if="isFeatured" class="section-more" @click="pickTab('charts')">更多 ›</button>
        </div>
        <div v-if="store.onlineLoading && !displayCharts.length" class="module-skeleton">加载中…</div>
        <div v-else-if="displayCharts.length" class="chart-grid">
          <button v-for="(ch, i) in displayCharts" :key="ch.platform + ch.id" class="chart-card" @click="openOnline(ch.id, ch.platform)">
            <CoverArt :raw="ch.cover" :label="ch.name" class="chart-cover" />
            <span class="chart-shade"></span>
            <span class="chart-rank">{{ rankLabel(i) }}</span>
            <span class="chart-platform platform-tag" :style="{ background: badge(ch.platform).color }">{{ badge(ch.platform).short }}</span>
            <span class="chart-info">
              <strong class="chart-name">{{ ch.name }}</strong>
              <small class="chart-update">{{ ch.updateFrequency || '每日更新' }}</small>
            </span>
            <span class="chart-play">▶</span>
          </button>
        </div>
        <button
          v-if="!isFeatured && charts.length > PAGE_SIZE"
          class="section-expand"
          @click="chartsExpanded = !chartsExpanded"
        >{{ chartsExpanded ? '收起榜单' : `展开全部 ${charts.length} 个榜单` }} ›</button>
        <div v-if="!store.onlineLoading && !displayCharts.length" class="module-skeleton">暂无榜单</div>
      </div>

      <!-- 新歌速递：方形封面主导的编辑感网格，与全站大封面语言统一 -->
      <div v-if="show('new')" class="discover-section preview-grid-section">
        <div class="section-head">
          <div class="section-title">
            <span class="eyebrow-kicker">On Air · 新声上架</span>
            <div class="section-title-line">
              <h2>新歌速递</h2>
              <span class="section-sub">近期上线的新鲜好歌</span>
            </div>
          </div>
        </div>
        <div v-if="store.onlineLoading && !displayNewSongs.length" class="module-skeleton">加载中…</div>
        <template v-else-if="displayNewSongs.length">
          <div class="release-grid">
            <button v-for="(song, i) in displayNewSongs" :key="song.platform + song.id" class="release-card" @click="store.playSong(song)">
              <span class="release-cover-wrap">
                <CoverArt :raw="song.cover" :label="song.title" class="release-cover" eager />
                <span class="release-rank">{{ rankLabel(i) }}</span>
                <span class="platform-tag" :style="{ background: badge(song.platform).color }">{{ badge(song.platform).short }}</span>
                <span class="release-play" aria-hidden="true">▶</span>
              </span>
              <span class="release-info">
                <strong class="release-title">{{ song.title }}</strong>
                <small class="release-artist">{{ badge(song.platform).name }} · {{ song.artist }}</small>
              </span>
            </button>
          </div>
          <button v-if="!isFeatured && newSongs.length > PAGE_SIZE" class="section-expand" @click="newExpanded = !newExpanded">
            {{ newExpanded ? '收起新歌' : `展开全部 ${newSongs.length} 首新歌` }} ›
          </button>
        </template>
        <div v-else class="module-skeleton">暂无新歌</div>
      </div>

      <!-- 最近播放 tab：本地播放历史列表（与首页顶部最近播放同一数据与样式；精选态顶部已有，不重复渲染） -->
      <div v-if="!isFeatured && show('recent')" class="discover-section dawn-section">
        <div class="dawn-section-head">
          <h2>最近播放</h2>
          <span class="dawn-section-note">仅保存在本机</span>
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
              <button class="dawn-icon-btn" :class="{ liked: isRecentLiked(item) }" :title="isRecentLiked(item) ? '取消喜欢' : '喜欢'" @click.stop="toggleRecentLike(item)">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20s-7-4.4-7-9a4 4 0 0 1 7-2.6A4 4 0 0 1 19 11c0 4.6-7 9-7 9Z" :fill="isRecentLiked(item) ? 'currentColor' : 'none'" /></svg>
              </button>
              <button class="dawn-icon-btn dawn-play-mini" title="播放" @click.stop="playRecentItem(item)">
                <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5l11 7-11 7V5Z" /></svg>
              </button>
            </span>
          </div>
        </div>
        <div v-else class="dawn-empty">
          <span class="dawn-empty-ico" aria-hidden="true">♪</span>
          <p>还没有播放记录，点上方卡片或搜索一首歌开始吧</p>
        </div>
      </div>

      <!-- 歌手发现：精选态用圆形头像横向 Rail（Spotify 范式，精简新颖）；
           歌手 tab 用 1:1 人物卡 + 3 组编辑精选经典组（完整浏览） -->
      <div v-if="show('artists')" class="discover-section artist-discovery">
        <!-- ===== 精选态：圆形头像横向卡片轨 ===== -->
        <template v-if="isFeatured">
          <div v-if="hotArtists.length" class="artist-rail-panel">
            <div class="artist-rail-head">
              <div>
                <div class="eyebrow-kicker">On Air · 正在热听</div>
                <div class="artist-rail-head-row">
                  <h3>热门歌手</h3>
                  <span>发现更多好声音</span>
                </div>
              </div>
              <button class="section-more" @click="pickTab('artists')">全部歌手 ›</button>
            </div>
            <div class="artist-rail">
              <button v-for="(ar, i) in displayHotArtists" :key="ar.name" class="artist-rail-card" @click="store.openArtist(ar.name)">
                <span class="artist-rail-avatar">
                  <CoverArt :raw="ar.cover" :label="ar.name" class="artist-rail-cover" eager />
                  <span class="artist-rail-rank">{{ rankLabel(i) }}</span>
                </span>
                <strong class="artist-rail-name">{{ ar.name }}</strong>
                <small class="artist-rail-source">{{ ar.source || '综合热度' }}</small>
              </button>
            </div>
          </div>
          <div v-else class="module-skeleton">歌手数据暂不可用</div>
        </template>

        <!-- ===== 歌手 tab：1:1 人物卡 + 编辑精选经典组（完整浏览，可倍量展开） ===== -->
        <template v-else>
          <div v-if="!hotArtists.length && !classicGroups.length" class="module-skeleton">歌手数据暂不可用</div>
          <template v-else>
            <div v-if="hotArtists.length" class="artist-hot-block">
              <div class="artist-hot-head">
                <div class="eyebrow-kicker">On Air · 正在热听</div>
                <div class="artist-hot-head-row">
                  <h3>热门歌手</h3>
                  <span>此刻正在被聆听的声音</span>
                </div>
              </div>
              <div class="artist-portrait-grid">
                <button v-for="(ar, i) in displayHotArtists" :key="ar.name" class="artist-portrait-card" @click="store.openArtist(ar.name)">
                  <CoverArt :raw="ar.cover" :label="ar.name" class="artist-portrait-cover" eager />
                  <span class="artist-portrait-shade"></span>
                  <span class="artist-portrait-rank">{{ rankLabel(i) }}</span>
                  <span class="artist-portrait-info">
                    <strong>{{ ar.name }}</strong>
                    <small>{{ ar.source || '综合热度' }}</small>
                  </span>
                </button>
              </div>
              <button v-if="hotHasMore" class="section-expand" @click="toggleHot">
                {{ hotExpanded() ? '收起' : '查看更多' }} ›
              </button>
            </div>

            <div v-for="c in classicGroups" :key="c.id" v-show="c.items.length" class="classic-block">
              <div class="classic-head">
                <div class="eyebrow-kicker">Editor's Pick · 编辑精选</div>
                <div class="classic-head-row">
                  <h3>{{ c.title }}</h3>
                  <span>{{ c.subtitle }}</span>
                </div>
              </div>
              <div class="classic-grid">
                <button v-for="(ar, i) in classicItems(c)" :key="c.id + ar.name" class="classic-card" @click="store.openArtist(ar.name)">
                  <CoverArt :raw="ar.cover" :label="ar.name" class="classic-cover" eager />
                  <span class="classic-index">{{ rankLabel(i) }}</span>
                  <span class="classic-name">{{ ar.name }}</span>
                </button>
              </div>
              <button v-if="classicHasMore(c)" class="section-expand" @click="toggleClassic(c)">
                {{ classicExpanded(c) ? '收起' : '查看更多' }} ›
              </button>
            </div>
          </template>
        </template>
      </div>

      <!-- 首次使用的引导空态 -->
      <div v-if="!recent.length && !artistWall.length && !hotArtists.length && !classicGroups.length && !playlists.length && !charts.length && !newSongs.length" class="discover-empty">
        <div class="discover-empty-icon">♫</div>
        <h3>曲库还是空的</h3>
        <p>在上方搜索框输入歌曲或歌手，试听或下载后就会收进共享曲库</p>
        <button class="discover-empty-btn" @click="store.searchFor('周杰伦')">试试搜索「周杰伦」</button>
      </div>
    </template>
  </section>
</template>
