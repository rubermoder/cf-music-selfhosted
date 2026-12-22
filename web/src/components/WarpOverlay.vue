<script setup lang="ts">
/**
 * 登录 → 内容页过场（轻量化、四皮肤差异化）
 *
 * 设计依据：docs/设计调研-登录过渡自然化与四皮肤差异化.md
 * 原则（Material 3 / Apple HIG）：先淡出旧态再露出新态；统一 Y 轴主轴；
 * 常规转场保持简单，缩放 ≤1.12×、旋转 ≤8°；品牌锚点从登录页 .spectrum
 * 的真实视口坐标起飞，但只做轻微放大后消散，不再重画填满屏幕的球。
 *
 * 四套皮肤各有过场语言：midnight 涟漪 / aurora 扫光 / neon 扫描线 / paper 柔光。
 * 动画只跑 transform / opacity / filter，无 Canvas 重绘、无额外依赖。
 */
import { computed, onMounted, onBeforeUnmount } from 'vue';
import { useAppStore } from '../stores/app';
import BrandMark from './BrandMark.vue';

const emit = defineEmits<{ (e: 'done'): void }>();
const store = useAppStore();

type Skin = 'midnight' | 'aurora' | 'neon' | 'paper';
const skin = computed<Skin>(() => (store.loginStyle as Skin) || 'midnight');

/** 全屏过场时长：比原 2600ms 缩短约 4/5，每套皮肤保留细微节奏差 */
const DURATIONS: Record<Skin, number> = { midnight: 560, aurora: 620, neon: 480, paper: 540 };
const duration = computed(() => DURATIONS[skin.value] || 560);
const label = computed(() => ({
  midnight: 'ENTERING CF MUSIC',
  aurora: 'OPENING YOUR SPACE',
  neon: 'SYS.ACCESS GRANTED',
  paper: 'WELCOME BACK',
}[skin.value]));

// setup 阶段同步读取，避免首帧以 0,0 渲染造成锚点从左上角飞入
const _origin = store.warpOrigin;
const origin = {
  x: _origin?.x ?? window.innerWidth / 2,
  y: _origin?.y ?? window.innerHeight / 2,
};
const cssVars = computed(() => ({
  '--ox': `${origin.x}px`,
  '--oy': `${origin.y}px`,
  '--dur': `${duration.value}ms`,
}));

let timer: ReturnType<typeof setTimeout> | null = null;
onMounted(() => { timer = setTimeout(() => emit('done'), duration.value); });
onBeforeUnmount(() => { if (timer) clearTimeout(timer); });
</script>

<template>
  <div class="warp" :class="`skin-${skin}`" :style="cssVars" aria-hidden="true">
    <div class="warp-bg"></div>

    <!-- 品牌锚点：与登录页 .spectrum 同一中心起飞，轻微放大后消散 -->
    <div class="anchor">
      <i class="anchor-ring ring-a"></i>
      <i class="anchor-ring ring-b"></i>
      <span class="anchor-core"><BrandMark :size="32" /></span>
    </div>

    <!-- midnight：同心涟漪从锚点扩散 -->
    <template v-if="skin === 'midnight'">
      <i class="ripple ripple-a"></i>
      <i class="ripple ripple-b"></i>
    </template>

    <!-- aurora：冷光带横向扫过，主界面随光带渐显 -->
    <template v-else-if="skin === 'aurora'">
      <div class="aurora-sweep"><i class="aurora-edge"></i></div>
    </template>

    <!-- neon：CRT 扫描线 + 一条高亮扫描光栅 -->
    <template v-else-if="skin === 'neon'">
      <div class="neon-scan"></div>
      <i class="neon-line"></i>
    </template>

    <!-- paper：米白柔光扩散，纸张轻掀 -->
    <template v-else>
      <div class="paper-wash"></div>
    </template>

    <div class="warp-label"><span class="label-dot"></span>{{ label }}</div>
  </div>
</template>

<style scoped>
.warp {
  position: fixed;
  inset: 0;
  z-index: 9999;
  overflow: hidden;
  pointer-events: none;
  --ease: cubic-bezier(.05, .7, .1, 1);
}
.warp-bg { position: absolute; inset: 0; animation: bg-out var(--dur) var(--ease) both; }
.skin-midnight .warp-bg {
  background: radial-gradient(120% 90% at 82% 8%, #2a1b52 0%, transparent 52%),
              radial-gradient(110% 80% at 12% 92%, #102a3a 0%, transparent 55%),
              linear-gradient(155deg, #0b0916 0%, #120d24 48%, #080a16 100%);
}
.skin-aurora .warp-bg { background: linear-gradient(160deg, #071a2b 0%, #0d2b3d 45%, #101a3a 100%); }
.skin-neon .warp-bg {
  background: radial-gradient(120% 80% at 50% -10%, #0a2b2b 0%, transparent 55%), #04070c;
}
.skin-paper .warp-bg { background: linear-gradient(155deg, #fdf9f2 0%, #f6efe4 52%, #faf4ec 100%); }
@keyframes bg-out {
  0% { opacity: 1; }
  52% { opacity: .94; }
  100% { opacity: 0; }
}

/* 锚点：中心固定在采样坐标，整体只轻微放大后淡出 */
.anchor {
  position: absolute;
  left: var(--ox);
  top: var(--oy);
  width: 0;
  height: 0;
  animation: anchor-out var(--dur) var(--ease) both;
  will-change: transform, opacity;
}
.anchor-core {
  position: absolute;
  left: -17px;
  top: -17px;
  width: 34px;
  height: 34px;
  display: grid;
  place-items: center;
  filter: drop-shadow(0 0 10px rgba(255, 90, 140, .45));
}
.skin-aurora .anchor-core { filter: drop-shadow(0 0 10px rgba(34, 211, 238, .55)); }
.skin-neon .anchor-core { filter: drop-shadow(0 0 10px rgba(34, 211, 238, .8)); }
.skin-paper .anchor-core { filter: drop-shadow(0 0 8px rgba(180, 140, 110, .3)); }
.anchor-ring {
  position: absolute;
  left: -26px;
  top: -26px;
  width: 52px;
  height: 52px;
  border: 1px solid currentColor;
  border-radius: 50%;
  opacity: 0;
  animation: ring-out calc(var(--dur) * .82) var(--ease) both;
}
.ring-a { color: rgba(255, 106, 154, .55); }
.ring-b { color: rgba(168, 85, 247, .45); animation-delay: 70ms; }
.skin-aurora .ring-a { color: rgba(34, 211, 238, .6); }
.skin-aurora .ring-b { color: rgba(129, 140, 248, .5); }
.skin-neon .ring-a { color: rgba(34, 211, 238, .7); }
.skin-neon .ring-b { color: rgba(236, 72, 153, .55); }
.skin-paper .ring-a { color: rgba(224, 160, 120, .5); }
.skin-paper .ring-b { color: rgba(168, 198, 178, .5); }
@keyframes anchor-out {
  0% { opacity: 1; transform: scale(1); }
  38% { opacity: 1; transform: scale(1.12); }
  100% { opacity: 0; transform: scale(.94); }
}
@keyframes ring-out {
  0% { opacity: 0; transform: scale(.7); }
  26% { opacity: .9; }
  100% { opacity: 0; transform: scale(2.6); }
}

/* midnight：同心涟漪 */
.ripple {
  position: absolute;
  left: var(--ox);
  top: var(--oy);
  width: 42vmax;
  height: 42vmax;
  margin: -21vmax 0 0 -21vmax;
  border: 1px solid rgba(255, 106, 154, .5);
  border-radius: 50%;
  animation: ripple-out var(--dur) var(--ease) both;
  will-change: transform, opacity;
}
.ripple-b { border-color: rgba(168, 85, 247, .36); animation-delay: 90ms; }
@keyframes ripple-out {
  0% { opacity: .9; transform: scale(.14); }
  100% { opacity: 0; transform: scale(1); }
}

/* aurora：横向冷光扫带 */
.aurora-sweep {
  position: absolute;
  left: 0;
  top: calc(var(--oy) - 22vh);
  width: 100%;
  height: 44vh;
  background: linear-gradient(90deg,
    transparent 0%, rgba(34, 211, 238, .03) 18%, rgba(34, 211, 238, .34) 42%,
    rgba(129, 140, 248, .4) 54%, rgba(168, 85, 247, .16) 72%, transparent 100%);
  filter: blur(14px);
  animation: aurora-sweep var(--dur) var(--ease) both;
  will-change: transform, opacity;
}
.aurora-edge {
  position: absolute;
  left: 52%;
  top: 0;
  width: 1px;
  height: 100%;
  background: linear-gradient(180deg, transparent, rgba(224, 242, 255, .7), transparent);
  box-shadow: 0 0 26px 6px rgba(34, 211, 238, .42);
}
@keyframes aurora-sweep {
  0% { transform: translateX(-110%); opacity: 0; }
  20% { opacity: 1; }
  80% { opacity: 1; }
  100% { transform: translateX(110%); opacity: 0; }
}

/* neon：扫描线 + 高亮光栅 */
.neon-scan {
  position: absolute;
  inset: 0;
  background: repeating-linear-gradient(0deg, rgba(34, 211, 238, .13) 0 1px, transparent 1px 5px);
  animation: neon-scan-out var(--dur) linear both;
}
@keyframes neon-scan-out {
  0% { opacity: .85; transform: translateY(-6px); }
  100% { opacity: 0; transform: translateY(6px); }
}
.neon-line {
  position: absolute;
  left: 0;
  right: 0;
  top: 0;
  height: 2px;
  background: linear-gradient(90deg, transparent, rgba(34, 211, 238, .9), rgba(236, 72, 153, .8), transparent);
  box-shadow: 0 0 24px 4px rgba(34, 211, 238, .6);
  animation: neon-line var(--dur) var(--ease) both;
  will-change: transform, opacity;
}
@keyframes neon-line {
  0% { transform: translateY(-2vh); opacity: 0; }
  14% { opacity: 1; }
  86% { opacity: .9; }
  100% { transform: translateY(102vh); opacity: 0; }
}

/* paper：米白柔光由锚点扩散 */
.paper-wash {
  position: absolute;
  left: var(--ox);
  top: var(--oy);
  width: 80vmax;
  height: 80vmax;
  margin: -40vmax 0 0 -40vmax;
  border-radius: 50%;
  background: radial-gradient(circle, rgba(255, 252, 244, .8), rgba(226, 238, 222, .28) 42%, transparent 70%);
  animation: paper-wash-out var(--dur) var(--ease) both;
  will-change: transform, opacity;
}
@keyframes paper-wash-out {
  0% { opacity: 0; transform: scale(.2); }
  42% { opacity: .9; }
  100% { opacity: 0; transform: scale(1); }
}

.warp-label {
  position: absolute;
  left: 50%;
  bottom: 7%;
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 10px;
  font-weight: 800;
  letter-spacing: 4px;
  color: rgba(255, 255, 255, .66);
  animation: label-out var(--dur) ease-out both;
  will-change: transform, opacity;
}
.skin-paper .warp-label { color: rgba(74, 64, 56, .6); }
.label-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: #ff6a9a;
  box-shadow: 0 0 10px #ff6a9a;
}
.skin-aurora .label-dot, .skin-neon .label-dot { background: #22d3ee; box-shadow: 0 0 10px #22d3ee; }
.skin-paper .label-dot { background: #e0a078; box-shadow: 0 0 10px #e0a078; }
@keyframes label-out {
  0% { opacity: 0; transform: translate(-50%, 6px); letter-spacing: 8px; }
  25% { opacity: .8; transform: translate(-50%, 0); letter-spacing: 4px; }
  76% { opacity: .8; }
  100% { opacity: 0; }
}

@media (prefers-reduced-motion: reduce) {
  .warp * { animation: none !important; }
}
</style>
