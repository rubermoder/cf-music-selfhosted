<script setup lang="ts">
import { onMounted, onUnmounted, computed, watch } from 'vue';
import { useAppStore } from './stores/app';
import { audio } from './audio';
import AuthView from './components/AuthView.vue';
import ForcePasswordChange from './components/ForcePasswordChange.vue';
import WarpOverlay from './components/WarpOverlay.vue';
import WelcomeFold from './components/WelcomeFold.vue';
import SideBar from './components/SideBar.vue';
import DiscoverView from './components/DiscoverView.vue';
import SearchView from './components/SearchView.vue';
import AlbumView from './components/AlbumView.vue';
import ArtistView from './components/ArtistView.vue';
import ArtistCatalogView from './components/ArtistCatalogView.vue';
import OnlinePlaylistView from './components/OnlinePlaylistView.vue';
import LibraryView from './components/LibraryView.vue';
import PlaylistView from './components/PlaylistView.vue';
import AdminView from './components/AdminView.vue';
import PlayerBar from './components/PlayerBar.vue';
import FullPlayer from './components/FullPlayer.vue';
import CommentDrawer from './components/CommentDrawer.vue';
import QueueDrawer from './components/QueueDrawer.vue';
import NavFab from './components/NavFab.vue';

const store = useAppStore();

// 提示框跟随当前播放器形态定位到播放模块附近：
// 全屏展开 → 顶部（全屏播放器上方）；侧栏停靠 → 侧栏播放器上方；底部条 → 底部条上方；无播放器 → 顶部居中
const toastPlacement = computed(() => {
  if (!store.playing) return 'toast-top';
  if (store.playerExpanded) return 'toast-full';
  if (store.playerDocked) return 'toast-side';
  return 'toast-bottom';
});

// 主题 toast 用整数像素定位：视口百分比（50vw/38vh）几乎总是小数像素，
// 落在半像素上会让合成层文字触发双线性插值而发虚。这里统一取整后再交给 CSS。
const themeToastStyle = computed(() => {
  if (store.toastVariant !== 'theme') return undefined;
  const cx = Math.round(window.innerWidth / 2);
  const cy = Math.round(window.innerHeight * 0.38);
  const t = store.toastTarget;
  return {
    '--toast-center-x': `${cx}px`,
    '--toast-center-y': `${cy}px`,
    '--toast-target-x': `${t ? Math.round(t.x) : Math.round(window.innerWidth / 2)}px`,
    '--toast-target-y': `${t ? Math.round(t.y) : Math.round(window.innerHeight * 0.9)}px`,
  };
});

// audio 单例事件 → store 状态
audio.bind({
  onTime: (t) => { store.currentTime = t; },
  onLoaded: (d) => { store.duration = d; },
  onPlay: () => { store.isPlaying = true; },
  onPause: () => { store.isPlaying = false; },
  // 播放结束：按队列模式自动切歌（列表循环回绕 / 顺序停止 / 单曲重播 / 随机）
  onEnded: () => { void store.handleEnded(); },
  // 播放失败自动换源（聚合音源核心）：换到候选里的下一个平台继续播
  onError: () => { store.handlePlayError(); },
});

// 侧栏折叠状态 → html 类（CSS 变量与显隐一处驱动；shadcn Sidebar 的 data-state 思路）
watch(() => store.sidebarCollapsed, (collapsed) => {
  document.documentElement.classList.toggle('sidebar-collapsed', collapsed);
}, { immediate: true });

// Cmd/Ctrl+B 切换侧栏（shadcn/ui Sidebar 同款快捷键）
function onSidebarShortcut(e: KeyboardEvent) {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'b') {
    e.preventDefault();
    if (store.me) store.toggleSidebarCollapsed();
  }
}

function closeMenus(e: MouseEvent) {
  const target = e.target as HTMLElement;
  if (store.qualityMenuId && !target.closest('.download-wrap')) store.qualityMenuId = null;
  if (store.sourceMenuId && !target.closest('.source-wrap')) store.sourceMenuId = null;
  if (store.biliPartsMenuId && !target.closest('.bili-parts-wrap')) store.biliPartsMenuId = null;
  if (store.artistMenuId && !target.closest('.artist-more-wrap')) store.artistMenuId = null;
  if (store.queueMenuId && !target.closest('.queue-more-wrap')) store.queueMenuId = null;
}

onMounted(async () => {
  // 星云展台模块已整体移除：清掉旧偏好键（一次性清理，避免残留无用 localStorage）
  try { localStorage.removeItem('cfm-display-playlist'); } catch { /* ignore */ }
  // 最先恢复主题（含未登录的登录页也要跟随），再走认证
  store.loadTheme();
  // 读取站点配置（登录页样式等，公开接口；与认证并行发起，未登录也能拿到）
  void store.loadSiteConfig();
  // 先确认登录态，再拉用户数据，避免未登录时产生 401 噪音
  await store.checkAuth();
  if (store.me && !store.me.mustChangePassword) {
    store.loadLibrary();
    store.loadPlaylist();
    store.loadQualities();
    store.loadPlatforms();
  }
  document.addEventListener('click', closeMenus);
  document.addEventListener('keydown', onSidebarShortcut);
});
onUnmounted(() => {
  document.removeEventListener('click', closeMenus);
  document.removeEventListener('keydown', onSidebarShortcut);
});
</script>

<template>
  <!-- 未登录：登录/注册 -->
  <AuthView v-if="!store.me" />

  <!-- 已登录但仍用默认口令：强制改密（改密前后端业务接口全部 403） -->
  <ForcePasswordChange v-else-if="store.me.mustChangePassword" />

  <!-- 已登录：主界面 -->
  <div v-else class="layout" :class="{ 'drawer-open': store.mobileNavOpen }">
    <!-- 移动端导航抽屉：scrim 遮罩（点击关闭）+ 侧栏本体（窄屏变 modal 抽屉） -->
    <Transition name="nav-scrim">
      <div v-if="store.mobileNavOpen" class="nav-scrim" @click="store.mobileNavOpen = false"></div>
    </Transition>
    <SideBar />
    <!-- 移动端顶部汉堡：唤起侧栏抽屉 -->
    <button class="mobile-nav-toggle" :aria-label="store.mobileNavOpen ? '关闭菜单' : '打开菜单'" :aria-expanded="store.mobileNavOpen" @click="store.mobileNavOpen = !store.mobileNavOpen">
      <svg v-if="!store.mobileNavOpen" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h16"/></svg>
      <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>
    </button>
    <main class="main">
      <!-- 发现页全主题统一：朝霞设计语言顶部 + 经典 6 个 tab（DiscoverView 内部渲染 DawnHomeTop） -->
      <DiscoverView v-if="store.view === 'discover'" />
      <SearchView v-else-if="store.view === 'search'" />
      <AlbumView v-else-if="store.view === 'album'" />
      <ArtistView v-else-if="store.view === 'artist'" />
      <ArtistCatalogView v-else-if="store.view === 'artist-catalog'" />
      <OnlinePlaylistView v-else-if="store.view === 'online-playlist'" />
      <LibraryView v-else-if="store.view === 'library'" />
      <PlaylistView v-else-if="store.view === 'playlist'" />
      <AdminView v-else-if="store.view === 'admin'" />
    </main>
  </div>

  <!-- 底部播放条：停靠到侧栏时隐藏（同一时刻只显示一处播放控制） -->
  <PlayerBar v-if="store.me && store.playing && !store.playerDocked" />

  <!-- 展开式全屏播放器 -->
  <FullPlayer v-if="store.me && store.playing && store.playerExpanded" />

  <!-- 评论抽屉 -->
  <CommentDrawer v-if="store.me && store.commentDrawer" />

  <!-- 播放队列抽屉：当前播放 + 接下来播放，支持排序/移除/模式切换 -->
  <QueueDrawer v-if="store.me && store.queueOpen" />

  <!-- 智能悬浮导航：仅保留回到顶部（返回上一级由各详情页顶部按钮承担） -->
  <NavFab v-if="store.me && !store.me.mustChangePassword" />

  <!-- 登录宇宙漩涡过场：覆盖在最上层，动画结束 emit done 后收起，露出下方发现页 -->
  <WarpOverlay v-if="store.warpStage === 'warping'" @done="store.finishWarp()" />

  <!-- 登录欢迎卡片：带 LOGO 的浮卡连续折叠、缩放、落位成左下角用户模块 -->
  <WelcomeFold v-if="store.welcomeVisible && !store.me?.mustChangePassword" @done="store.finishWelcome()" />

  <!-- 全局提示：默认跟随播放器形态定位；主题切换专属动效（居中弹出→缩回主题按钮） -->
  <Transition name="toast">
    <div
      v-if="store.toast"
      class="toast"
      :class="store.toastVariant === 'theme' ? 'toast-theme' : [toastPlacement]"
      :style="themeToastStyle"
      role="status"
      aria-live="polite"
    >
      <span class="toast-dot" aria-hidden="true"></span>
      <span class="toast-text">{{ store.toast }}</span>
      <span v-if="store.toastVariant === 'theme'" class="toast-glow" aria-hidden="true"></span>
    </div>
  </Transition>
</template>
