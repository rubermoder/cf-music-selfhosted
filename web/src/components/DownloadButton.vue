<script setup lang="ts">
/** 播放器内下载入口：与列表页共用 store.chooseQuality → downloadSong 链路（含音质浮层） */
import { computed, onMounted, onUnmounted, ref, type CSSProperties } from 'vue';
import { autoUpdate, flip, offset, shift, size, useFloating } from '@floating-ui/vue';
import { useAppStore } from '../stores/app';
import { qualityLabel } from '../api';

const props = withDefaults(defineProps<{
  /** 当前播放条目转换出的 Song；空值时按钮禁用 */
  song: any;
  /** 全局音质浮层 id，避免与列表行冲突 */
  menuId: string;
  /** bar：播放条图标按钮；action：全屏播放器图文按钮 */
  variant?: 'bar' | 'action';
  /** 自定义选质回调（如专辑批量下载）；不传则走默认单曲 chooseQuality→downloadSong */
  onPick?: (quality: string) => void;
  /** 自定义 busy 状态（专辑下载进行中禁用按钮） */
  externalBusy?: boolean;
  /** 按钮文案（action 变体）：默认「下载」，专辑页传「下载专辑」 */
  label?: string;
}>(), { variant: 'bar', externalBusy: false, label: '' });

const store = useAppStore();
const open = computed(() => store.qualityMenuId === props.menuId);
const qualities = computed(() => (props.song ? store.currentQualities(props.song) : []));
const current = computed(() => props.song?._quality || '');
const busy = computed(() => props.externalBusy || (!!props.song && (store.isBusy(props.song, 'download') || store.isBusy(props.song, 'preview'))));
const platformName = computed(() => (props.song ? store.activeSource(props.song).platformName : '') || '当前音源');
/** action 按钮文案：busy 时统一「下载中…」，否则用自定义 label（如「下载专辑」）或默认「下载」 */
const btnLabel = computed(() => busy.value ? '下载中…' : (props.label || '下载'));
/** 音质档位对应的等级色调，用于浮层选项左侧色条 */
function qualityTone(q: string): string {
  if (/24bit|master|atmos/i.test(q)) return 'var(--tone-master)';
  if (/hires|flac|sq/i.test(q)) return 'var(--tone-lossless)';
  if (/320|hq/i.test(q)) return 'var(--tone-high)';
  return 'var(--tone-standard)';
}

// 浮层挂载到 body，用 Floating UI 锚定触发按钮：空间不足自动上翻，横向 shift 防止溢出屏幕。
const triggerRef = ref<HTMLElement | null>(null);
const floatingRef = ref<HTMLElement | null>(null);
const { floatingStyles, placement: finalPlacement, isPositioned } = useFloating(triggerRef, floatingRef, {
  placement: 'bottom',
  strategy: 'fixed',
  middleware: [
    offset(8),
    flip({ fallbackPlacements: ['top'], padding: 12 }),
    shift({ padding: 12 }),
    // 按可视空间限制高度，超高时只在浮层内部滚动，不撑开页面滚动条。
    size({
      padding: 12,
      apply({ availableHeight, elements }) {
        elements.floating.style.maxHeight = `${Math.max(0, Math.min(420, availableHeight))}px`;
      },
    }),
  ],
  whileElementsMounted: autoUpdate,
});
const floatSide = computed(() => String(finalPlacement.value || 'bottom').split('-')[0]);
const floatingStyle = computed((): CSSProperties => ({
  ...floatingStyles.value,
  visibility: isPositioned.value ? 'visible' : 'hidden',
}));

function toggle() {
  if (!props.song || busy.value) return;
  store.qualityMenuId = open.value ? null : props.menuId;
  store.sourceMenuId = null;
  store.biliPartsMenuId = null;
}

function pick(q: string) {
  // 先更新锚点歌曲的 _quality，让浮层勾选立即跟随用户点击（专辑批量下载走 onPick 分支时尤其需要）
  if (props.song) props.song._quality = q;
  if (props.onPick) { props.onPick(q); return; }
  if (props.song) store.chooseQuality(props.song, q);
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape' && open.value) store.qualityMenuId = null;
}

onMounted(() => document.addEventListener('keydown', onKeydown));
onUnmounted(() => {
  document.removeEventListener('keydown', onKeydown);
  if (store.qualityMenuId === props.menuId) store.qualityMenuId = null;
});
</script>

<template>
  <div class="download-wrap" :class="'dl-' + variant">
    <button
      ref="triggerRef"
      class="dl-btn"
      :disabled="!song || busy"
      :title="busy ? '下载中…' : '下载（选择音质）'"
      :aria-expanded="open"
      aria-haspopup="menu"
      @click.stop="toggle"
    >
      <svg class="dl-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M12 3v11m0 0 4-4m-4 4-4-4M4 18h16" />
      </svg>
      <span v-if="variant === 'action'" class="dl-label">{{ btnLabel }}</span>
    </button>
    <Teleport to="body">
      <div
        v-if="open"
        ref="floatingRef"
        class="popover dl-popover dl-floating"
        :class="'dl-at-' + floatSide"
        :style="floatingStyle"
        role="menu"
        @click.stop
      >
        <div class="popover-head">
          <svg class="ph-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v11m0 0 4-4m-4 4-4-4M4 18h16" /></svg>
          <span class="ph-title">选择音质</span>
          <span class="ph-platform">{{ platformName }}</span>
        </div>
        <div class="dl-options">
          <button
            v-for="q in qualities"
            :key="q"
            class="popover-item"
            :class="{ selected: current === q, 'tone-master': qualityTone(q).includes('master'), 'tone-lossless': qualityTone(q).includes('lossless'), 'tone-high': qualityTone(q).includes('high') }"
            role="menuitem"
            @click="pick(q)"
          >
            <span class="pi-tone"></span>
            <span class="pi-text">
              <span class="pi-name">{{ q }}</span>
              <span class="pi-sub">{{ qualityLabel(q) }}</span>
            </span>
            <svg class="pi-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12 5 5L19 7" /></svg>
          </button>
        </div>
      </div>
    </Teleport>
  </div>
</template>
