<script setup lang="ts">
/** 歌手头像：后端按 网易云 > 汽水 > QQ > 酷我 > 酷狗 权重取图；失败时用歌曲封面兜底，再回退按名字确定性生成的 SVG 图案 */
import { computed, ref, watch, onMounted, onUnmounted } from 'vue';
import { api, coverUrl } from '../api';
import { requestAvatar } from '../avatar-queue';

const props = withDefaults(defineProps<{ name: string; large?: boolean; fallback?: string }>(), {
  large: false,
  fallback: '',
});

const root = ref<HTMLElement | null>(null);
const remote = ref('');
const remoteFailed = ref(false);
const fallbackFailed = ref(false);
// 头像请求结束（成功/失败）后才用歌曲封面兜底：避免列表里上千张卡同时发封面请求
const resolved = ref(false);
const display = computed(() => {
  if (remote.value && !remoteFailed.value) return remote.value;
  if (resolved.value && props.fallback && !fallbackFailed.value) return props.fallback;
  return '';
});
// 远程头像是歌手头像（落 music/avatars），兜底用的是歌曲封面（落 music/covers）
const displayKind = computed<'avatar' | undefined>(() =>
  remote.value && !remoteFailed.value ? 'avatar' : undefined,
);
// 远程头像 + 歌曲封面都失败时，用按名字确定性生成的 SVG 图案（同一歌手永远同一张）
const svgUrl = computed(() => '/api/artist/avatar-svg?name=' + encodeURIComponent(props.name));

// 只有进入视口才请求头像：曲库上千位歌手，避免一次性占满浏览器同源连接
let observer: IntersectionObserver | null = null;
let cancelRequest: (() => void) | null = null;
let requestedFor = '';

function load() {
  const name = props.name;
  if (!name || requestedFor === name) return;
  requestedFor = name;
  cancelRequest?.();
  cancelRequest = requestAvatar(async (signal) => {
    try {
      const res = await api<{ url: string; platform: string }>(
        '/api/artist/avatar?name=' + encodeURIComponent(name),
        { signal },
      );
      if (!signal.aborted && props.name === name) remote.value = res.data?.url || '';
    } catch {
      if (!signal.aborted && props.name === name) remote.value = '';
    }
    if (!signal.aborted && props.name === name) resolved.value = true;
  });
}

function reset() {
  remote.value = '';
  remoteFailed.value = false;
  fallbackFailed.value = false;
  resolved.value = false;
  requestedFor = '';
}

function onError() {
  // 先放弃远程头像；若兜底封面也加载失败，才显示首字母
  if (remote.value && !remoteFailed.value) remoteFailed.value = true;
  else fallbackFailed.value = true;
}

onMounted(() => {
  const el = root.value;
  if (!el || typeof IntersectionObserver === 'undefined') {
    load();
    return;
  }
  observer = new IntersectionObserver((entries) => {
    if (!entries.some((e) => e.isIntersecting)) return;
    observer?.disconnect();
    observer = null;
    load();
  }, { rootMargin: '160px' });
  observer.observe(el);
});

onUnmounted(() => {
  observer?.disconnect();
  observer = null;
  cancelRequest?.();
});

watch(() => props.name, () => {
  reset();
  if (!observer) load();
});
watch(() => props.fallback, () => { fallbackFailed.value = false; });
</script>

<template>
  <span ref="root" class="artist-avatar" :class="{ large }">
    <img
      v-if="display"
      :src="coverUrl(display, displayKind)"
      :alt="name"
      loading="lazy"
      @error="onError"
    >
    <!-- 请求中先用静态首字母占位（避免上千张卡同时请求 SVG）；确认失败后才换确定性 SVG 图案 -->
    <img v-else-if="resolved" :src="svgUrl" :alt="name" class="artist-avatar-svg" loading="lazy">
    <span v-else>{{ name.charAt(0) }}</span>
  </span>
</template>
