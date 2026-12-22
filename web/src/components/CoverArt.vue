<script setup lang="ts">
/**
 * 专辑封面：有图显示图片，加载失败回退到音符占位符；默认进入视口才真正请求图片。
 *
 * 传入 album（可选 artist）时启用「缺封面自动补图」：本地专辑目录里没有 cover.jpg、
 * 或原图加载失败时，按「歌手 + 专辑名」向后端要一次在线匹配（后端严格匹配并把图片落到 NAS，
 * 之后同一专辑永远本地直出），拿到就显示；查不到保持占位符，且本会话内不再重复请求。
 */
import { computed, ref, watch, onMounted, onUnmounted } from 'vue';
import { coverUrl } from '../api';

const props = defineProps<{ raw?: string; label?: string; eager?: boolean; artist?: string; album?: string; hideOnMiss?: boolean }>();
// coverMiss：补图接口确认「查不到官方信息」时抛出，父级可据此移除假专辑卡片
const emit = defineEmits<{ (e: 'coverMiss', album: string): void }>();
const failed = ref(false);
const root = ref<HTMLElement | null>(null);
// eager（首屏大图/详情页）立即加载；列表里的封面等进入视口再加载，避免上千张图同时抢占浏览器同源连接
const visible = ref(!!props.eager);
const autoSrc = ref('');
const autoLoading = ref(false);
let observer: IntersectionObserver | null = null;
let autoTried = false;
let objectUrl = '';

/** 优先原图；原图缺失或加载失败后用自动补图 */
const src = computed(() => (props.raw && !failed.value ? coverUrl(props.raw) : autoSrc.value));

function releaseObjectUrl() {
  if (objectUrl) { URL.revokeObjectURL(objectUrl); objectUrl = ''; }
}
function missKey() {
  return `cfm-auto-cover-miss:${(props.artist || '').trim()}|${(props.album || '').trim()}`;
}

/** 缺封面时向后端要一次在线匹配；同一组件只试一次，本会话查不到的也不再重试 */
async function tryAutoCover() {
  if (autoTried || !visible.value) return;
  if (props.raw && !failed.value) return;
  const album = (props.album || '').trim();
  if (!album) return;
  autoTried = true;
  const key = missKey();
  try { if (sessionStorage.getItem(key)) return; } catch { /* 隐私模式忽略 */ }
  autoLoading.value = true;
  try {
    const params = new URLSearchParams({ artist: props.artist || '', album });
    const res = await fetch(`/api/local/album-cover?${params.toString()}`, { credentials: 'same-origin' });
    if (!res.ok) {
      // 后端确认查不到官方信息（假专辑）→ 通知父级移除卡片；网络抖动不带该头，保留卡片下次重试
      if (props.hideOnMiss && res.headers.get('X-CFM-Cover-Miss') === '1') {
        emit('coverMiss', album);
        return;
      }
      try { sessionStorage.setItem(key, '1'); } catch { /* 忽略 */ }
      return;
    }
    const blob = await res.blob();
    if (!blob.size) return;
    releaseObjectUrl();
    objectUrl = URL.createObjectURL(blob);
    autoSrc.value = objectUrl;
  } catch { /* 网络异常保持占位符 */ } finally {
    autoLoading.value = false;
  }
}

function onError() {
  // 原图挂了 → 走自动补图；补图也挂了 → 回到占位符
  if (props.raw && !failed.value) { failed.value = true; tryAutoCover(); return; }
  autoSrc.value = '';
}

watch(() => [props.raw, props.album, props.artist], () => {
  failed.value = false;
  autoTried = false;
  autoSrc.value = '';
  releaseObjectUrl();
  tryAutoCover();
});
watch(visible, (v) => { if (v) tryAutoCover(); });

onMounted(() => {
  if (props.eager || visible.value) { tryAutoCover(); return; }
  if (typeof IntersectionObserver === 'undefined') {
    visible.value = true;
    return;
  }
  observer = new IntersectionObserver((entries) => {
    if (!entries.some((e) => e.isIntersecting)) return;
    visible.value = true;
    observer?.disconnect();
    observer = null;
  }, { rootMargin: '240px' });
  if (root.value) observer.observe(root.value);
});

onUnmounted(() => {
  observer?.disconnect();
  observer = null;
  releaseObjectUrl();
});
</script>

<template>
  <div ref="root" class="cover-art">
    <img
      v-if="src && visible"
      :src="src"
      :alt="label || '封面'"
      :loading="eager ? 'eager' : 'lazy'"
      @error="onError"
    >
    <div v-else-if="autoLoading || (raw && !failed)" class="cover-placeholder cover-placeholder--idle" />
    <div v-else class="cover-placeholder">♫</div>
  </div>
</template>
