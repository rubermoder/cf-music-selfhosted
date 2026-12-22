<script setup lang="ts">
/**
 * 统一下载进度浮层：单曲 / 专辑 / 歌单下载共用一个侧栏常驻浮层。
 * 视觉借鉴 @deftlycreative/progress-ring 的 SVG 渐变弧 + progress-ring-component 的
 * 缓动状态机，零依赖自研、完全复用站点主题变量（--accent-rgb）。
 * 进度与生命周期由 store.downloadTask 驱动；完成后进入 done 态显示对勾提示，
 * store 停留 dwellMs 后清空，本组件用 Transition 缓缓淡出（见 dl-float-leave-active）。
 */
import { computed } from 'vue';
import { useAppStore } from '../stores/app';

const store = useAppStore();

const R = 30;
const C = 2 * Math.PI * R;          // 环形周长 ≈ 188.5
const task = computed(() => store.downloadTask);
const isRunning = computed(() => task.value?.phase === 'running');
const isDone = computed(() => task.value?.phase === 'done');
const isFailed = computed(() => task.value?.phase === 'failed');
/** 单曲下载无可细分进度：total<=1 时走不确定态（短弧旋转 + 中心脉冲） */
const isIndeterminate = computed(() => isRunning.value && (task.value?.kind === 'song' || (task.value?.total || 0) <= 1));

const pct = computed(() => {
  const t = task.value;
  if (!t) return 0;
  if (t.phase === 'done') return 1;
  if (isIndeterminate.value) return 0;
  return t.total ? Math.min(1, Math.max(0, t.done / t.total)) : 0;
});
const dashOffset = computed(() => C * (1 - pct.value));
const pctLabel = computed(() => `${Math.round(pct.value * 100)}%`);
const countLabel = computed(() => {
  const t = task.value;
  if (!t || t.kind === 'song' || t.total <= 1) return '';
  return `${t.done} / ${t.total}`;
});
const titleText = computed(() => {
  const t = task.value;
  if (!t) return '';
  if (isDone.value) return t.kind === 'song' ? '下载完成' : `${t.title}完成`;
  if (isFailed.value) return '下载未完成';
  return t.title;
});

function dismiss() { store.downloadTask = null; }
</script>

<template>
  <Transition name="dl-float">
    <div v-if="task" class="dl-float" :class="['dl-' + task.phase, 'dl-' + task.kind]" role="status" aria-live="polite">
      <div class="dl-float-body">
        <div class="dl-ring-wrap">
          <svg class="dl-ring" viewBox="0 0 72 72" aria-hidden="true">
            <defs>
              <linearGradient id="cfm-dl-grad" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stop-color="rgb(var(--accent-rgb))" stop-opacity="1" />
                <stop offset="100%" stop-color="rgb(var(--accent-rgb))" stop-opacity=".42" />
              </linearGradient>
            </defs>
            <circle class="dl-ring-track" cx="36" cy="36" :r="R" />
            <circle
              class="dl-ring-bar"
              :class="{ 'dl-spin': isIndeterminate }"
              cx="36" cy="36" :r="R"
              :stroke-dasharray="isIndeterminate ? '46 143' : C"
              :stroke-dashoffset="isIndeterminate ? 0 : dashOffset"
            />
          </svg>
          <div class="dl-ring-center">
            <svg v-if="isDone" class="dl-mark dl-mark-ok" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m20 6-11 11-5-5" /></svg>
            <svg v-else-if="isFailed" class="dl-mark dl-mark-fail" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 7.5v5.5M12 16.6h.01" /></svg>
            <span v-else-if="isIndeterminate" class="dl-pulse" aria-hidden="true"></span>
            <strong v-else class="dl-pct">{{ pctLabel }}</strong>
          </div>
        </div>

        <div class="dl-info">
          <div class="dl-title">{{ titleText }}</div>
          <div class="dl-sub">{{ task.sub }}</div>
          <div v-if="countLabel && isRunning" class="dl-count">已处理 {{ countLabel }} 首</div>
        </div>

        <button v-if="isDone || isFailed" class="dl-close" title="收起" aria-label="收起下载提示" @click="dismiss">×</button>
      </div>
      <div class="dl-track" aria-hidden="true"><span :style="{ width: (pct * 100) + '%' }"></span></div>
    </div>
  </Transition>
</template>
