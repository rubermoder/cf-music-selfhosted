<script setup lang="ts">
/** 智能悬浮导航：回到顶部。
 *  设计依据（见 docs/设计调研-智能悬浮导航按钮.md）：
 *  - Pace Lexicon Back to top：滚动超过阈值才淡入、固定右下角、纯 opacity 过渡、隐藏时移出 Tab 顺序、必带 aria-label、短页不显示。
 *  - Material Design FAB：右下角、滚动时收起、主题化配色。
 *  返回上一级已收敛到各页面顶部返回按钮（store 导航栈动态文字），本组件只保留回顶。
 *  滚动容器是 .main（非 window），故监听 .main 的 scroll、滚顶操作 .main.scrollTo。 */
import { ref, computed, onMounted, onUnmounted, nextTick, watch } from 'vue';
import { useAppStore } from '../stores/app';

const store = useAppStore();

// 滚动状态
const scrollTop = ref(0);
const scrollable = ref(false);
const showTop = computed(() => scrollable.value && scrollTop.value > 400);
let mainEl: HTMLElement | null = null;
let resizeObs: ResizeObserver | null = null;
const THRESHOLD = 400;

function measure() {
  if (!mainEl) return;
  scrollTop.value = mainEl.scrollTop;
  scrollable.value = mainEl.scrollHeight - mainEl.clientHeight > THRESHOLD;
}
function onScroll() { measure(); }

/** 观察 .main 与「当前页面」元素：切视图后页面节点会被替换，必须重新挂观察，
 *  否则新页面里展开列表/加载完成导致的高度变化不会再触发重测，回到顶部按钮会迟滞。 */
function observeTargets() {
  if (!resizeObs || !mainEl) return;
  resizeObs.disconnect();
  resizeObs.observe(mainEl);
  const page = mainEl.firstElementChild;
  if (page) resizeObs.observe(page);
}

// 切视图后 .main 滚动位置可能复位、页面节点也被替换，下一帧重测显隐并重新挂观察
watch(() => store.view, () => { nextTick(() => { measure(); observeTargets(); }); });

function goTop() {
  mainEl?.scrollTo({ top: 0, behavior: 'smooth' });
}

// 全屏播放器 / 评论抽屉 / 过场 / 未登录时不显示（避免遮挡高层浮层）
const suppressed = computed(() =>
  store.playerExpanded || store.commentDrawer || store.warpStage !== 'idle' || store.welcomeVisible);
const visible = computed(() => showTop.value && !suppressed.value);

onMounted(() => {
  mainEl = document.querySelector<HTMLElement>('.main');
  mainEl?.addEventListener('scroll', onScroll, { passive: true });
  measure();
  // 内容高度变化（展开列表/加载完成）时重新判断是否可滚动
  if (mainEl && 'ResizeObserver' in window) {
    resizeObs = new ResizeObserver(measure);
    observeTargets();
  }
});
onUnmounted(() => {
  mainEl?.removeEventListener('scroll', onScroll);
  resizeObs?.disconnect();
  resizeObs = null;
  mainEl = null;
});
</script>

<template>
  <Transition name="fab">
    <div v-if="visible" class="nav-fab-group" :class="{ 'has-player': store.playing && !store.playerDocked }">
      <!-- 回到顶部：滚动超过阈值且页面可滚动时出现 -->
      <button class="nav-fab nav-fab-top" title="回到顶部" aria-label="回到顶部" @click="goTop">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="m18 15-6-6-6 6" />
        </svg>
      </button>
    </div>
  </Transition>
</template>
