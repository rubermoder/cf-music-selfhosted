<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue';
import { useAppStore } from '../stores/app';
import BrandMark from './BrandMark.vue';
import SidePlayer from './SidePlayer.vue';
import UserAvatar from './UserAvatar.vue';
import DownloadProgress from './DownloadProgress.vue';
const store = useAppStore();
const themeOpen = ref(false);
const accountMenuOpen = ref(false);
/** 未播放态装饰频谱：确定性生成 21 根条的高度峰值/相位/周期，避免每次渲染跳变。
    来源：docs/设计调研-侧栏未播放频谱动效.md（纯 CSS equalizer，scaleY + 错开 delay） */
const idleBars = Array.from({ length: 21 }, (_, i) => {
  const t = i / 20;                          // 0..1 归一化位置
  const envelope = Math.sin(t * Math.PI);    // 中间高两端低的山峰包络
  const wobble = Math.sin(i * 1.7) * 0.5 + Math.sin(i * 0.6) * 0.5; // 确定性扰动，打破对称
  const peak = Math.min(1, Math.max(0.28, 0.3 + envelope * 0.48 + wobble * 0.18));
  return {
    peak: peak.toFixed(3),
    delay: `${(-i * 0.13).toFixed(2)}s`,      // 负延迟：首帧即处于不同相位，无需等待错峰
    dur: `${(1.15 + (i % 5) * 0.14).toFixed(2)}s`, // 5 档周期打散同步感
  };
});
/** 按明暗分成两组渲染（浅色在前、深色在后），组内沿用 THEMES 数组已排好的色相环顺序 */
const themeGroups = computed(() => [
  { mode: 'light', label: '浅色主题', items: store.themes.filter((t) => t.mode === 'light') },
  { mode: 'dark', label: '深色主题 · 夜间护眼', items: store.themes.filter((t) => t.mode === 'dark') },
]);

function pickTheme(id: any) {
  store.setTheme(id);
  themeOpen.value = false;
  accountMenuOpen.value = false;
  // 测量主题按钮中心，作为 toast 退场「缩回」的终点，适配桌面/窄屏/移动抽屉
  const btn = document.querySelector('.theme-chip-btn');
  const r = btn?.getBoundingClientRect();
  const target = r ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } : null;
  store.showToast(`已切换到「${store.themes.find((t) => t.id === id)?.name}」主题`, 2600, 'theme', target);
}

/** 点击浮层与按钮之外的地方收起主题面板 */
function onDocClick(e: MouseEvent) {
  const el = e.target as HTMLElement;
  if (themeOpen.value && !el.closest('.theme-popover') && !el.closest('.theme-chip-btn')) themeOpen.value = false;
  if (accountMenuOpen.value && !el.closest('.user-menu') && !el.closest('.user-identity')) accountMenuOpen.value = false;
}
/** 浮层按 Esc 收起 */
function onDocKey(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    themeOpen.value = false;
    accountMenuOpen.value = false;
  }
}
onMounted(() => {
  document.addEventListener('click', onDocClick);
  document.addEventListener('keydown', onDocKey);
});
onUnmounted(() => {
  document.removeEventListener('click', onDocClick);
  document.removeEventListener('keydown', onDocKey);
});

function goAdmin() {
  store.switchView('admin');
  store.loadSources();
  accountMenuOpen.value = false;
}

/** 底部折叠按钮：桌面切 rail 折叠，窄屏抽屉态等同收起抽屉（避免点了没反应的死按钮）。 */
function onCollapseClick() {
  if (window.innerWidth <= 900) {
    store.mobileNavOpen = false;
    return;
  }
  store.toggleSidebarCollapsed();
}

/** 账号菜单与主题面板互斥：点一个收另一个，避免玻璃浮层叠成两层 */
function toggleAccountMenu() {
  themeOpen.value = false;
  accountMenuOpen.value = !accountMenuOpen.value;
}

function logout() {
  accountMenuOpen.value = false;
  store.logout();
}
</script>

<template>
  <aside class="sidebar">
    <!-- 背景层：主题色流光（缓慢漂移）+ 黑胶沟纹线条，纯装饰不拦截交互。
         来源：docs/设计调研-侧栏玻璃态沉浸改造.md（Apple Liquid Glass / CSS aurora 高性能做法） -->
    <div class="sidebar-aurora" aria-hidden="true">
      <span class="aurora-blob aurora-blob-1"></span>
      <span class="aurora-blob aurora-blob-2"></span>
      <span class="aurora-blob aurora-blob-3"></span>
      <span class="aurora-grooves"></span>
      <span class="aurora-dots"></span>
    </div>

    <!-- 品牌：CF 黑胶徽记 + 字标，呼应首页 Hero 的柔和调性。
         折叠触发器在左下角用户操作区（用户反馈：顶部按钮挤占 logo 字标）。 -->
    <div class="brand">
      <BrandMark :size="40" class="brand-mark" />
      <span class="brand-text">
        <strong>CF Music</strong>
        <small>私享音乐空间</small>
      </span>
    </div>

    <nav class="nav" @click="store.mobileNavOpen = false">
      <button class="nav-item" title="发现音乐" :class="{ active: store.view === 'discover' || store.view === 'search' }" :aria-current="store.view === 'discover' || store.view === 'search' ? 'page' : undefined" @click="store.switchView('discover')">
        <span class="nav-icon-box"><svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="12" cy="12" r="9"/><path d="M15.8 8.2l-2.1 5.5-5.5 2.1 2.1-5.5 5.5-2.1z"/>
        </svg></span>
        <span class="nav-text">发现音乐</span>
        <span class="nav-active-dot" aria-hidden="true"></span>
      </button>
      <button class="nav-item" title="共享曲库" :class="{ active: store.view === 'library' }" :aria-current="store.view === 'library' ? 'page' : undefined" @click="store.switchView('library')">
        <span class="nav-icon-box"><svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <rect x="3.5" y="4" width="4" height="16" rx="1.4"/><rect x="10" y="4" width="4" height="16" rx="1.4"/>
          <path d="M17.2 5.6l3 15a1.3 1.3 0 0 1-1.5 1.5l-1.6-.3"/>
        </svg></span>
        <span class="nav-text">共享曲库</span>
        <span class="nav-active-dot" aria-hidden="true"></span>
      </button>
      <button class="nav-item" title="我的音乐" :class="{ active: store.view === 'playlist' }" :aria-current="store.view === 'playlist' ? 'page' : undefined" @click="store.switchView('playlist')">
        <span class="nav-icon-box"><svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <path d="M20.8 5.6a5 5 0 0 0-7.1 0L12 7.3l-1.7-1.7a5 5 0 0 0-7.1 7.1L12 21l8.8-8.3a5 5 0 0 0 0-7.1z"/>
        </svg></span>
        <span class="nav-text">我的音乐</span>
        <span class="nav-active-dot" aria-hidden="true"></span>
      </button>
    </nav>

    <!-- 播放槽位常驻：flex:1 吃掉导航与用户卡之间的全部剩余空间，
         播放/未播放只换槽位内容、不改高度，底部用户卡永远贴底，杜绝布局跳动 -->
    <div class="player-slot">
      <SidePlayer v-if="store.playing && store.playerDocked && !store.playerExpanded" />
      <!-- 未播放：无边框的主题主色频谱跳动（纯 CSS scaleY，只动 transform） -->
      <div v-else class="player-idle" aria-hidden="true">
        <span
          v-for="(bar, i) in idleBars"
          :key="i"
          class="idle-bar"
          :style="{ '--peak': bar.peak, '--delay': bar.delay, '--dur': bar.dur }"
        ></span>
      </div>
    </div>

    <!-- 底部：用户卡片（头像+用户名）+ 主题调色板 + 退出，压成紧凑一行 -->
    <div class="sidebar-footer">
      <!-- 统一下载进度浮层：锚在用户卡上方，绝对定位不占 player-slot 的 flex 空间 -->
      <DownloadProgress />
      <!-- 主题面板：从用户卡上方弹出，七个色卡（含极夜蓝夜间护眼主题） -->
      <div v-if="themeOpen" class="theme-popover" @click.stop>
        <div class="theme-popover-head">
          <span>主题外观</span>
          <button class="theme-popover-close" title="收起" @click="themeOpen = false">×</button>
        </div>
        <div class="theme-options">
          <template v-for="group in themeGroups" :key="group.mode">
            <div class="theme-group-label">{{ group.label }}</div>
            <button
              v-for="t in group.items"
              :key="t.id"
              class="theme-option"
              :class="{ active: store.theme === t.id }"
              :title="t.desc"
              @click="pickTheme(t.id)"
            >
              <span class="theme-swatch" :style="{ background: t.swatch }"></span>
              <span class="theme-meta">
                <strong>{{ t.name }}</strong>
                <small>{{ t.desc }}</small>
              </span>
              <svg v-if="store.theme === t.id" class="theme-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m20 6-11 11-5-5"/></svg>
            </button>
          </template>
        </div>
      </div>

      <!-- 登录过场进行中或欢迎卡折叠动画中一律隐藏：warp 层 reveal 阶段会先露出底层，
           若只看 welcomeVisible，左下角用户名会抢先闪现再消失（先闪现的 bug） -->
      <div class="user-chip" :class="{ 'user-chip-pending': store.warpStage !== 'idle' || store.welcomeVisible }">
        <!-- 两行布局：上排账号（点按展开账户菜单），下排主题外观。
             来源：docs/设计调研-侧栏收起与退出去混淆.md（shadcn SidebarFooter account dropdown） -->
        <div class="user-account-wrap">
          <button
            class="user-identity"
            :class="{ active: accountMenuOpen }"
            :aria-expanded="accountMenuOpen"
            title="账号操作"
            @click="toggleAccountMenu"
          >
            <UserAvatar :uploadable="false" />
            <span class="user-meta">
              <strong class="user-name">{{ store.me?.username }}</strong>
              <span class="user-tag">{{ store.me?.isAdmin ? '管理员' : '普通用户' }}</span>
            </span>
            <svg class="user-menu-caret" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
          </button>
          <!-- 账号菜单：仅保留危险动作「退出登录」文字项；管理后台已回到底部操作行，避免重复。 -->
          <div v-if="accountMenuOpen" class="user-menu" @click.stop>
            <div class="user-menu-head">
              <strong>{{ store.me?.username }}</strong>
              <span>{{ store.me?.isAdmin ? '管理员' : '普通用户' }}</span>
            </div>
            <button class="user-menu-item danger" @click="logout">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="M16 17l5-5-5-5"/><path d="M21 12H9"/></svg>
              <span>退出登录</span>
            </button>
          </div>
        </div>
        <!-- 下排操作：折叠 / 管理 / 主题三按钮均分，恢复饱满感。
             折叠回到底部显式按钮（rail 细把手仅作补充点击区，不再是唯一入口）——
             用户反馈上一轮把它藏进右缘后「找不到怎么展开和折叠」。退出继续只在账号菜单，
             折叠与退出分层，不回到曾被吐槽混淆的裸图标并排。 -->
        <div class="user-actions">
          <button class="chip-icon-btn sidebar-collapse-btn"
            :title="store.sidebarCollapsed ? '展开侧边栏（⌘/Ctrl+B）' : '收起侧边栏（⌘/Ctrl+B）'"
            :aria-label="store.sidebarCollapsed ? '展开侧边栏' : '收起侧边栏'"
            :aria-expanded="!store.sidebarCollapsed"
            @click="onCollapseClick">
            <svg class="chip-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <rect x="3" y="4" width="18" height="16" rx="2"/>
              <path d="M9 4v16"/>
              <template v-if="store.sidebarCollapsed"><path d="m14 9 3 3-3 3"/></template>
              <template v-else><path d="m16 9-3 3 3 3"/></template>
            </svg>
          </button>
          <button v-if="store.me?.isAdmin" class="chip-icon-btn admin-chip-btn" :class="{ active: store.view === 'admin' }" title="管理后台" :aria-current="store.view === 'admin' ? 'page' : undefined" @click="goAdmin">
            <svg class="chip-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="3.2"/>
              <path d="M19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-1.8-.3 1.6 1.6 0 0 0-1 1.5v.2a2 2 0 1 1-4 0v-.1a1.6 1.6 0 0 0-1-1.5 1.6 1.6 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.6 1.6 0 0 0 .3-1.8 1.6 1.6 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.6 1.6 0 0 0 1.5-1 1.6 1.6 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.6 1.6 0 0 0 1.8.3H9a1.6 1.6 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 1 1.5 1.6 1.6 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0-.3 1.8V9a1.6 1.6 0 0 0 1.5 1h.2a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.5 1z"/>
            </svg>
          </button>
          <button class="chip-icon-btn theme-chip-btn" :class="{ active: themeOpen }" title="切换主题外观" :aria-expanded="themeOpen" @click="themeOpen = !themeOpen; accountMenuOpen = false">
            <svg class="chip-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 0 0 18c.8 0 1.2-.7 1.2-1.4 0-.5-.2-.9-.5-1.2-.3-.3-.5-.7-.5-1.2 0-.8.6-1.4 1.4-1.4H16a5 5 0 0 0 5-5c0-4.4-4-8-9-8z"/><circle cx="7.5" cy="11.5" r="1"/><circle cx="10" cy="7.5" r="1"/><circle cx="15" cy="7.5" r="1"/>
            </svg>
          </button>
        </div>
      </div>
    </div>
    <!-- 侧栏边缘 rail：独立的折叠把手，与左下角账号/退出操作彻底分层。
         来源：docs/设计调研-侧栏收起与退出去混淆.md（shadcn SidebarRail） -->
    <button
      class="sidebar-rail-toggle"
      :title="store.sidebarCollapsed ? '展开侧边栏（⌘/Ctrl+B）' : '收起侧边栏（⌘/Ctrl+B）'"
      :aria-label="store.sidebarCollapsed ? '展开侧边栏' : '收起侧边栏'"
      :aria-expanded="!store.sidebarCollapsed"
      @click="store.toggleSidebarCollapsed()"
    >
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <rect x="3" y="4" width="18" height="16" rx="2"/>
        <path d="M9 4v16"/>
        <template v-if="store.sidebarCollapsed"><path d="m14 9 3 3-3 3"/></template>
        <template v-else><path d="m16 9-3 3 3 3"/></template>
      </svg>
    </button>
  </aside>
</template>
