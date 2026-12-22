<script setup lang="ts">
/**
 * 每日推荐日期封面：结合当天日期生成的矢量图（SVG，任意尺寸清晰）。
 * 朝霞粉紫渐变 + 半透明唱片沟纹 + 大号「月.日」数字 + 年份/星期，
 * 用作发现页每日推荐卡片缩略封面与「每日推荐」歌单详情封面。
 * 颜色为固定品牌渐变（不随主题变量变化），深色主题下同样清晰可读。
 */
import { computed, useId } from 'vue';
import { dailyCoverDate } from '../daily';

const props = defineProps<{ date?: Date }>();
const info = computed(() => dailyCoverDate(props.date || new Date()));
const uid = useId();
const bgId = `dc-bg-${uid}`;
const glowId = `dc-glow-${uid}`;
</script>

<template>
  <svg
    class="daily-cover"
    viewBox="0 0 200 200"
    preserveAspectRatio="xMidYMid slice"
    role="img"
    :aria-label="`每日推荐 ${info.month}月${info.day}日`"
  >
    <defs>
      <linearGradient :id="bgId" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stop-color="#ffe4c8" />
        <stop offset=".46" stop-color="#f8bfdd" />
        <stop offset="1" stop-color="#8b7cf2" />
      </linearGradient>
      <radialGradient :id="glowId" cx=".78" cy=".16" r=".72">
        <stop offset="0" stop-color="#ffffff" stop-opacity=".58" />
        <stop offset="1" stop-color="#ffffff" stop-opacity="0" />
      </radialGradient>
    </defs>

    <!-- 底：朝霞渐变 + 右上柔光 -->
    <rect width="200" height="200" :fill="`url(#${bgId})`" />
    <rect width="200" height="200" :fill="`url(#${glowId})`" />

    <!-- 右下唱片沟纹（呼应品牌黑胶基因） -->
    <g fill="none" stroke="#ffffff">
      <circle cx="174" cy="172" r="94" stroke-opacity=".26" />
      <circle cx="174" cy="172" r="76" stroke-opacity=".18" />
      <circle cx="174" cy="172" r="58" stroke-opacity=".12" />
      <circle cx="174" cy="172" r="40" fill="#ffffff" fill-opacity=".09" stroke-opacity=".14" />
    </g>

    <!-- 左上标签 -->
    <circle cx="21" cy="26" r="3" fill="#ffffff" fill-opacity=".92" />
    <text x="29" y="30" font-size="11" font-weight="700" fill="#ffffff" letter-spacing="1.2">每日推荐</text>

    <!-- 大号日期：月.日 -->
    <text x="16" y="122" font-size="58" font-weight="800" fill="#ffffff" letter-spacing="-2">{{ info.md }}</text>

    <!-- 底栏：年份 · 星期 -->
    <line x1="18" y1="142" x2="182" y2="142" stroke="#ffffff" stroke-opacity=".38" />
    <text x="18" y="164" font-size="12.5" font-weight="600" fill="#ffffff" fill-opacity=".94">{{ info.year }} · {{ info.weekday }}</text>
    <text x="182" y="164" text-anchor="end" font-size="9.5" font-weight="700" fill="#ffffff" fill-opacity=".72" letter-spacing="1.2">DAILY</text>
  </svg>
</template>
