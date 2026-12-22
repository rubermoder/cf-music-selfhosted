<script setup lang="ts">
/**
 * 登录页皮肤分发器：按管理员在后台选择的全局样式（store.loginStyle）渲染对应皮肤。
 * 4 套皮肤共享 useAuthForm 认证交互逻辑，只在视觉/动画上差异化。
 * 设计依据见 docs/设计调研-登录页四套皮肤与后台切换.md。
 */
import { computed } from 'vue';
import { useAppStore } from '../stores/app';
import LoginMidnight from './LoginMidnight.vue';
import LoginAurora from './LoginAurora.vue';
import LoginNeon from './LoginNeon.vue';
import LoginPaper from './LoginPaper.vue';

const store = useAppStore();
const skins = {
  midnight: LoginMidnight,
  aurora: LoginAurora,
  neon: LoginNeon,
  paper: LoginPaper,
} as const;
const currentSkin = computed(() => (skins as any)[store.loginStyle] || LoginMidnight);
</script>

<template>
  <component :is="currentSkin" :key="store.loginStyle" />
</template>
