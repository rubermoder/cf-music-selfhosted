<script setup lang="ts">
/**
 * CF Music 品牌标识：黑胶唱片 + 中心红标 + 居中 C + 唱针构成的 F。
 * 三处复用（侧栏 / 登录页 / favicon 同款），零依赖、可缩放、任意背景可用。
 */
import { useId } from 'vue';

withDefaults(defineProps<{ size?: number | string }>(), { size: 34 });

// 同一页面会有多个实例（侧栏/登录页品牌侧/移动端品牌），渐变 ID 必须唯一，
// 否则浏览器会引用第一个实例的 defs；第一个实例被 display:none 时渐变会失效。
const uid = useId();
const ids = {
  disc: `cfm-disc-${uid}`,
  label: `cfm-label-${uid}`,
  arm: `cfm-arm-${uid}`,
};
const url = (id: string) => `url(#${id})`;
</script>

<template>
  <svg
    :width="size"
    :height="size"
    viewBox="0 0 64 64"
    role="img"
    aria-label="CF Music"
    xmlns="http://www.w3.org/2000/svg"
  >
    <defs>
      <radialGradient :id="ids.disc" cx="36%" cy="28%" r="78%">
        <stop offset="0" stop-color="#43434a" />
        <stop offset="0.55" stop-color="#2a2a30" />
        <stop offset="1" stop-color="#151518" />
      </radialGradient>
      <linearGradient :id="ids.label" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stop-color="#f45757" />
        <stop offset="1" stop-color="#d93838" />
      </linearGradient>
      <!-- 唱臂金属金：高光→暖金→暗金，模拟金属杆反光 -->
      <linearGradient :id="ids.arm" gradientUnits="userSpaceOnUse" x1="40" y1="12" x2="35" y2="40">
        <stop offset="0" stop-color="#fbeab0" />
        <stop offset="0.45" stop-color="#e6c366" />
        <stop offset="1" stop-color="#c99a34" />
      </linearGradient>
    </defs>
    <!-- 黑胶盘体 + 稀疏沟纹 + 高光，延续旧版黑胶基因 -->
    <circle cx="32" cy="32" r="30" :fill="url(ids.disc)" />
    <g fill="none" stroke="#ffffff" stroke-opacity="0.075" stroke-width="1">
      <circle cx="32" cy="32" r="27" />
      <circle cx="32" cy="32" r="24" />
    </g>
    <path d="M12.5 21.5A23 23 0 0 1 28 9.2" fill="none" stroke="#ffffff" stroke-opacity="0.14" stroke-width="1.8" stroke-linecap="round" />
    <!-- 中心红标（品牌红） -->
    <circle cx="32" cy="32" r="17" :fill="url(ids.label)" />
    <circle cx="32" cy="32" r="16.5" fill="none" stroke="#ffffff" stroke-opacity="0.18" stroke-width="0.8" />
    <!-- C：与黑胶唱片同圆心的正圆弧（圆心 32,32 / 半径 8 / 开口朝右）；银灰呼应沟纹 -->
    <path d="M36.59 25.45A8 8 0 1 0 36.59 38.55" fill="none" stroke="#c9cdd4" stroke-width="4.2" stroke-linecap="round" />
    <!-- F：唱针结构 —— 配重构成上横、唱臂构成竖笔、唱头构成中横、针尖落在唱片上；金属金渐变 -->
    <path d="M40.5 14h7" fill="none" :stroke="url(ids.arm)" stroke-width="4.2" stroke-linecap="round" />
    <path d="M42 15L36.8 38" fill="none" :stroke="url(ids.arm)" stroke-width="3.2" stroke-linecap="round" />
    <path d="M39.4 25.5h4.6" fill="none" :stroke="url(ids.arm)" stroke-width="3.2" stroke-linecap="round" />
    <circle cx="36.8" cy="38" r="1.5" :fill="url(ids.arm)" />
  </svg>
</template>
