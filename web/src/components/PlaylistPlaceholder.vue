<script setup lang="ts">
/**
 * 自建歌单默认封面：SVG 渐变底纹 + 品牌 LOGO 的基础款占位图。
 * 歌单名做稳定 hash 选色，多个无封面歌单自动区分、同一歌单每次一致（非纯随机，避免重渲染跳色）。
 */
import { computed, useId } from 'vue';
import BrandMark from './BrandMark.vue';

const props = defineProps<{ name: string }>();

// 8 套柔和渐变，明度接近，白字与深色 LOGO 都能清晰呈现
const PALETTES: [string, string][] = [
  ['#ff9a9e', '#f0766b'], // 珊瑚
  ['#6a8dff', '#3d5bd6'], // 靛蓝
  ['#b388ff', '#7b4fd1'], // 紫罗兰
  ['#6ee7c8', '#2cae8e'], // 薄荷
  ['#ffc078', '#f08c3c'], // 蜜橘
  ['#ff8fc8', '#d95697'], // 玫红
  ['#7dd3fc', '#3b96cf'], // 天青
  ['#b5e26a', '#6fa83c'], // 青柠
];

// djb2 变体：对歌单名逐字符累积，稳定映射到一套配色
const palette = computed(() => {
  let h = 5381;
  for (let i = 0; i < props.name.length; i++) h = ((h << 5) + h + props.name.charCodeAt(i)) >>> 0;
  return PALETTES[h % PALETTES.length];
});
const gradId = `cfm-ph-${useId()}`;
</script>

<template>
  <div class="pl-generated-cover" :style="{ background: `linear-gradient(135deg, ${palette[0]} 0%, ${palette[1]} 100%)` }">
    <!-- 唱片沟纹装饰：同心圆 + 高光，呼应品牌黑胶基因 -->
    <svg class="pl-gen-art" viewBox="0 0 200 200" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <defs>
        <radialGradient :id="gradId" cx="50%" cy="38%" r="72%">
          <stop offset="0" stop-color="#fff" stop-opacity=".22" />
          <stop offset="1" stop-color="#fff" stop-opacity="0" />
        </radialGradient>
      </defs>
      <rect width="200" height="200" :fill="`url(#${gradId})`" />
      <g fill="none" stroke="#fff" stroke-width="1">
        <circle cx="100" cy="96" r="82" stroke-opacity=".14" />
        <circle cx="100" cy="96" r="66" stroke-opacity=".1" />
        <circle cx="100" cy="96" r="50" stroke-opacity=".08" />
      </g>
      <path d="M40 34A78 78 0 0 1 92 20" fill="none" stroke="#fff" stroke-opacity=".2" stroke-width="2.4" stroke-linecap="round" />
    </svg>
    <!-- 白色圆盘衬底，保证 LOGO 在任意渐变上都清晰；无文字，LOGO 几何居中 -->
    <span class="pl-gen-disc"><BrandMark :size="66" /></span>
  </div>
</template>
