<script setup lang="ts">
/**
 * 星环播放器舞台（prism 播放器样式专属）：
 * 顶部居中「封面 / 唱片 / 频谱」三模式切换，共用同一块舞台视觉。
 * - 封面：悬浮方形封面卡
 * - 唱片：CSS 黑胶 + 唱臂，播放时旋转、暂停即停
 * - 频谱：唱片 + Canvas 2D 环形频谱 / 轨道波纹 / 光点
 * 频谱为纯装饰动效（基于时间的确定性波形），不接 Web Audio，不依赖播放源 CORS；
 * 暂停时降速定格，prefers-reduced-motion 下冻结为静态帧。
 * 参考：docs/设计调研-朝霞主题与星环播放器.md
 */
import { nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import CoverArt from './CoverArt.vue';

const props = defineProps<{
  cover?: string;
  playing?: boolean;
  title?: string;
  artist?: string;
}>();

type PrismMode = 'cover' | 'vinyl' | 'spectrum';
const mode = ref<PrismMode>('cover');
const modes: Array<{ id: PrismMode; label: string }> = [
  { id: 'cover', label: '封面' },
  { id: 'vinyl', label: '唱片' },
  { id: 'spectrum', label: '频谱' },
];

const canvasRef = ref<HTMLCanvasElement | null>(null);
const reduceMotion = typeof window !== 'undefined'
  && typeof window.matchMedia === 'function'
  && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

let raf = 0;
let startedAt = performance.now();
let running = false;

function sizeCanvas() {
  const c = canvasRef.value;
  if (!c) return;
  const rect = c.getBoundingClientRect();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.max(1, Math.round((rect.width || 360) * dpr));
  const h = Math.max(1, Math.round((rect.height || 360) * dpr));
  if (c.width !== w) c.width = w;
  if (c.height !== h) c.height = h;
}

function draw(now: number) {
  const c = canvasRef.value;
  if (!c) return;
  const ctx = c.getContext('2d');
  if (!ctx) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = c.width / dpr;
  const h = c.height / dpr;
  if (w < 2 || h < 2) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const cx = w / 2;
  const cy = h / 2;
  const speed = props.playing ? 1 : 0.12;
  const t = (reduceMotion ? 0.35 : (now - startedAt) / 1000) * speed;
  const base = Math.min(w, h) * 0.31;
  const maxLen = Math.min(w, h) * 0.065;
  const bars = 84;
  const colors = ['#ff9a7a', '#ff7fb6', '#c084fc', '#6c5ce7', '#45c7c0', '#8fe3d2'];

  // 轨道波纹环
  ctx.lineWidth = 1;
  for (let r = 0; r < 3; r++) {
    ctx.strokeStyle = `rgba(108, 92, 231, ${0.16 - r * 0.04})`;
    ctx.beginPath();
    ctx.arc(cx, cy, base + maxLen * (0.6 + r * 0.72), 0, Math.PI * 2);
    ctx.stroke();
  }

  // 环形频谱柱
  const step = (Math.PI * 2) / bars;
  ctx.lineCap = 'round';
  for (let i = 0; i < bars; i++) {
    const a = i * step - Math.PI / 2 + t * 0.18;
    const wave = 0.45
      + 0.3 * Math.sin(i * 0.42 + t * 2.1)
      + 0.25 * Math.sin(i * 0.17 - t * 1.3);
    const len = Math.max(4, maxLen * (0.28 + Math.abs(wave) * 0.9));
    const x0 = cx + Math.cos(a) * base;
    const y0 = cy + Math.sin(a) * base;
    const x1 = cx + Math.cos(a) * (base + len);
    const y1 = cy + Math.sin(a) * (base + len);
    const grad = ctx.createLinearGradient(x0, y0, x1, y1);
    grad.addColorStop(0, colors[i % colors.length]);
    grad.addColorStop(1, 'rgba(255, 255, 255, 0.18)');
    ctx.strokeStyle = grad;
    ctx.lineWidth = Math.max(2, base * step * 0.5);
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
  }

  // 环绕光点
  for (let k = 0; k < 6; k++) {
    const a = t * 0.35 + (k * Math.PI) / 3;
    const rr = base + maxLen * (1.8 + 0.55 * Math.sin(t * 1.7 + k));
    ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
    ctx.beginPath();
    ctx.arc(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr, 2.2, 0, Math.PI * 2);
    ctx.fill();
  }
}

function tick(now: number) {
  draw(now);
  if (running && !reduceMotion && props.playing && mode.value === 'spectrum') {
    raf = requestAnimationFrame(tick);
  } else {
    running = false;
  }
}
function start() {
  if (reduceMotion || running) return;
  running = true;
  startedAt = performance.now() - 1200;
  raf = requestAnimationFrame(tick);
}
function stop() {
  running = false;
  if (raf) cancelAnimationFrame(raf);
  raf = 0;
}

function onResize() {
  if (mode.value !== 'spectrum') return;
  sizeCanvas();
  draw(performance.now());
}

watch(mode, async (m) => {
  stop();
  if (m !== 'spectrum') return;
  await nextTick();
  sizeCanvas();
  draw(performance.now());
  if (props.playing) start();
});

watch(() => props.playing, (p) => {
  if (mode.value !== 'spectrum') return;
  if (p) start();
  else {
    stop();
    draw(performance.now());
  }
});

watch(() => props.cover, () => {
  if (mode.value === 'spectrum') {
    sizeCanvas();
    draw(performance.now());
  }
});

onMounted(() => {
  window.addEventListener('resize', onResize);
  if (mode.value === 'spectrum') {
    void nextTick(() => {
      sizeCanvas();
      draw(performance.now());
      if (props.playing) start();
    });
  }
});
onUnmounted(() => {
  stop();
  window.removeEventListener('resize', onResize);
});
</script>

<template>
  <div class="prism-stage" :class="`prism-mode-${mode}`">
    <div class="prism-mode-tabs" role="tablist" aria-label="播放器视觉模式">
      <button
        v-for="m in modes"
        :key="m.id"
        class="prism-mode-tab"
        :class="{ active: mode === m.id }"
        role="tab"
        :aria-selected="mode === m.id"
        @click="mode = m.id"
      >{{ m.label }}</button>
    </div>

    <div class="prism-visual" :class="{ playing: props.playing }">
      <!-- 封面模式：悬浮方形封面卡 -->
      <div v-if="mode === 'cover'" class="prism-cover-card">
        <CoverArt :raw="props.cover" :label="props.title || '封面'" eager />
      </div>

      <!-- 唱片模式：黑胶 + 唱臂 -->
      <div v-else-if="mode === 'vinyl'" class="prism-vinyl-wrap">
        <div class="prism-vinyl-disc">
          <div class="prism-vinyl-cover">
            <CoverArt :raw="props.cover" :label="props.title || '封面'" eager />
          </div>
          <span class="prism-vinyl-hole" aria-hidden="true"></span>
        </div>
        <span class="prism-tonearm" aria-hidden="true"></span>
      </div>

      <!-- 频谱模式：唱片 + Canvas 环形频谱（不显示中心轴孔） -->
      <div v-else class="prism-spectrum-wrap">
        <canvas ref="canvasRef" class="prism-spectrum-canvas" aria-hidden="true"></canvas>
        <div class="prism-vinyl-disc">
          <div class="prism-vinyl-cover">
            <CoverArt :raw="props.cover" :label="props.title || '封面'" eager />
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
