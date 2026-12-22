<script setup lang="ts">
/**
 * 欢迎卡片 → 左下角用户模块的连续过渡（Material Design 3 Container Transform）。
 *
 * 时间线：流光聚焦（径向光晕浮现 + conic-gradient 扫光环绕，抓住第一眼焦点）
 *        → 折纸收拢 → 连续缩放位移 → 落位成侧栏底部「用户 / 主题 / 退出」模块。
 * 起点动态测量：Banner 底缘与热门歌单标题之间的视觉中心，正对第一眼焦点区；
 * 关键约束：整段动画只有一个卡片容器，绝不在途中换成另一张卡（避免跳变）。
 */
import { onMounted, onBeforeUnmount, ref } from 'vue';
import BrandMark from './BrandMark.vue';
import { useAppStore } from '../stores/app';

const store = useAppStore();
const emit = defineEmits<{ done: [] }>();

const card = ref<HTMLElement | null>(null);
const paper = ref<HTMLElement | null>(null);
const surface = ref<HTMLElement | null>(null);
const introPane = ref<HTMLElement | null>(null);
const userPane = ref<HTMLElement | null>(null);
const crease = ref<HTMLElement | null>(null);
const halo = ref<HTMLElement | null>(null);
const sweep = ref<HTMLElement | null>(null);

let raf = 0;
let focusRaf = 0;
let introTimer: ReturnType<typeof setTimeout> | null = null;
const FOCUS_MS = 320;  // 轻量聚焦：光晕/扫光快速到位，不拖慢进入内容页的节奏
const INTRO_MS = 650;  // 欢迎文案短暂停留，足够读清但不喧宾夺主
const FOLD_MS = 620;   // 折叠落位收敛：低幅度折纸 + 统一主轴位移

type Rect = { left: number; top: number; width: number; height: number };
let from: Rect | null = null;
let to: Rect | null = null;
let foldStart = 0;
let focusStart = 0;

const clamp01 = (t: number) => Math.max(0, Math.min(1, t));
const easeInOut = (t: number) => (t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** 测量两端矩形：起点=Banner 底与热门歌单之间视觉中心，终点=左下角 user-chip */
function measure() {
  const el = card.value;
  if (!el) return;
  const w = 280, h = 68;

  // 起点：Banner 底缘与「热门歌单」标题顶缘的中点，正对第一眼焦点区；
  // 取不到参照（如非精选 tab）时回落到主区垂直中部。
  const banner = document.querySelector('.discover-carousel') as HTMLElement | null;
  const shelf = document.querySelector('.discover-section') as HTMLElement | null;
  const main = document.querySelector('.main') as HTMLElement | null;
  const br = banner?.getBoundingClientRect();
  const sr = shelf?.getBoundingClientRect();
  const mr = main?.getBoundingClientRect();
  const topEdge = br ? br.bottom : (mr ? mr.top + 120 : window.innerHeight * 0.28);
  const bottomEdge = sr ? sr.top : (mr ? mr.top + (mr.height || 0) * 0.55 : window.innerHeight * 0.55);
  const midY = (topEdge + bottomEdge) / 2;
  const centerX = mr ? mr.left + mr.width / 2 : window.innerWidth / 2;
  from = { left: centerX - w / 2, top: midY - h / 2, width: w, height: h };
  // 立即把起点落到 DOM，避免 CSS 默认顶部位置闪一帧
  el.style.left = `${from.left}px`;
  el.style.top = `${from.top}px`;
  el.style.width = `${w}px`;
  el.style.height = `${h}px`;
  // 流光层锚定到卡片中心（折叠时会在 0.3 内淡完，无需跟随卡片移动）
  const cx = centerX, cy = midY;
  if (halo.value) { halo.value.style.left = `${cx}px`; halo.value.style.top = `${cy}px`; }
  if (sweep.value) {
    sweep.value.style.left = `${from.left}px`;
    sweep.value.style.top = `${from.top}px`;
    sweep.value.style.width = `${w}px`;
    sweep.value.style.height = `${h}px`;
  }

  const chip = document.querySelector('.user-chip') as HTMLElement | null;
  const cr = chip?.getBoundingClientRect();
  // 移动端侧栏是未展开的抽屉，user-chip 在视口外：退化为屏幕左下角落点
  const visible = cr && cr.width > 0 && cr.left >= -4 && cr.left < window.innerWidth;
  to = visible
    ? { left: cr!.left, top: cr!.top, width: cr!.width, height: cr!.height }
    : { left: 12, top: window.innerHeight - 62, width: Math.min(220, window.innerWidth - 24), height: 44 };
}

/** 流光聚焦：卡片先稳定淡入（文字很快清晰），光晕/扫光再从容环绕增强 */
function focus(now: number) {
  const p = clamp01((now - focusStart) / FOCUS_MS);
  const e = easeInOut(p);
  // 卡片自身用更快的 easeOut，在前 45% 就完全不透明，避免文字长时间半透明难读
  const cardIn = easeOut(clamp01(p / 0.45));
  if (card.value) {
    card.value.style.opacity = String(cardIn);
    card.value.style.transform = `scale(${lerp(0.98, 1, e)})`;
  }
  if (halo.value) {
    halo.value.style.opacity = String(e);
    // 由大收拢到卡片：光线向中心汇聚的聚焦感（而非由小放大）
    halo.value.style.transform = `translate(-50%, -50%) scale(${lerp(1.14, 1, e)})`;
  }
  if (sweep.value) sweep.value.style.opacity = String(e);
  if (p < 1) focusRaf = requestAnimationFrame(focus);
  else {
    if (card.value) { card.value.style.opacity = '1'; card.value.style.transform = 'scale(1)'; }
    if (halo.value) halo.value.style.opacity = '1';
  }
}

/** t=0 欢迎卡原样；t=1 与左下角 user-chip 严格同形同位 */
function apply(t: number) {
  if (!card.value || !paper.value || !from || !to) return;
  const e = easeInOut(t);

  // 容器几何：矩形与圆角走同一条曲线（Material 容器变形的核心）
  card.value.style.left = `${lerp(from.left, to.left, e)}px`;
  card.value.style.top = `${lerp(from.top, to.top, e)}px`;
  card.value.style.width = `${lerp(from.width, to.width, e)}px`;
  card.value.style.height = `${lerp(from.height, to.height, e)}px`;
  card.value.style.borderRadius = `${lerp(18, 10, e)}px`;

  // 折纸：先对折抬起，飞行途中展开，落位时完全摊平
  const foldUp = easeOut(clamp01(t / .22));
  const unfold = easeInOut(clamp01((t - .22) / .68));
  const angle = -12 * foldUp * (1 - unfold);
  paper.value.style.transform = `rotateX(${angle.toFixed(2)}deg)`;
  // 折叠强度驱动纸片的受光/背光面对比（伪元素明暗层），纸感更强
  const foldK = Math.abs(angle) / 12;
  paper.value.style.setProperty('--fold-k', foldK.toFixed(3));
  if (crease.value) crease.value.style.opacity = String(foldK * .9);

  // 折叠一开始流光收束消失：聚焦光晕先淡出，扫光随卡片一起离开
  const focusFade = 1 - easeOut(clamp01(t / .3));
  if (halo.value) halo.value.style.opacity = String(focusFade);
  if (sweep.value) sweep.value.style.opacity = String(focusFade);

  // 内容编排：欢迎文案先保持清晰到 30%，再缓慢离场；末态内容后到场，避免文字一闪而过
  if (introPane.value) introPane.value.style.opacity = String(1 - easeInOut(clamp01((t - .30) / .45)));
  if (userPane.value) userPane.value.style.opacity = String(easeInOut(clamp01((t - .62) / .30)));
  if (surface.value) surface.value.style.opacity = String(1 - easeInOut(clamp01((t - .45) / .37)));
}

function tick(now: number) {
  const t = clamp01((now - foldStart) / FOLD_MS);
  apply(t);
  if (t < 1) {
    raf = requestAnimationFrame(tick);
  } else {
    // 末帧严格对齐，下一帧交接给真实 user-chip，视觉零跳变
    apply(1);
    emit('done');
  }
}

function cleanup() {
  if (raf) cancelAnimationFrame(raf);
  if (focusRaf) cancelAnimationFrame(focusRaf);
  if (introTimer) clearTimeout(introTimer);
}

onMounted(() => {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    emit('done');
    return;
  }
  // 挂载即同步测量落位：CSS 默认位置(50%/44%)绝不能被绘制出来，否则会闪一帧
  measure();
  focusStart = performance.now();
  focusRaf = requestAnimationFrame(focus);
  introTimer = setTimeout(() => {
    foldStart = performance.now();
    raf = requestAnimationFrame(tick);
  }, INTRO_MS);
});
onBeforeUnmount(cleanup);

const username = () => store.me?.username || '';
</script>

<template>
  <div class="wf-stage">
    <!-- 流光聚焦层放在卡片外层（卡片需 overflow:hidden 做折纸裁剪，光晕必须能溢出） -->
    <div ref="halo" class="wf-halo"></div>
    <div ref="sweep" class="wf-sweep"></div>
    <div ref="card" class="wf-card">
      <div ref="paper" class="wf-paper">
        <div ref="surface" class="wf-surface"></div>
        <div ref="introPane" class="wf-intro">
          <BrandMark :size="36" class="wf-logo" />
          <span class="wf-copy">
            <strong>欢迎回来，{{ username() }}</strong>
            <small>CF Music · 私享音乐空间</small>
          </span>
          <span class="wf-spark">✦</span>
        </div>
        <div ref="userPane" class="wf-user">
          <img v-if="store.me?.avatar" class="wf-avatar wf-avatar-img" :src="store.me.avatar" alt="">
          <span v-else class="wf-avatar">{{ username().charAt(0).toUpperCase() }}</span>
          <span class="wf-user-meta">
            <strong>{{ username() }}</strong>
            <small>{{ store.me?.isAdmin ? '管理员' : '普通用户' }}</small>
          </span>
          <span class="wf-mini-btn" title="主题">
            <svg class="chip-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 0 0 18c.8 0 1.2-.7 1.2-1.4 0-.5-.2-.9-.5-1.2-.3-.3-.5-.7-.5-1.2 0-.8.6-1.4 1.4-1.4H16a5 5 0 0 0 5-5c0-4.4-4-8-9-8z"/><circle cx="7.5" cy="11.5" r="1"/><circle cx="10" cy="7.5" r="1"/><circle cx="15" cy="7.5" r="1"/>
            </svg>
          </span>
          <span class="wf-mini-btn" title="退出">
            <svg class="chip-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="M16 17l5-5-5-5"/><path d="M21 12H9"/>
            </svg>
          </span>
        </div>
        <span ref="crease" class="wf-crease"></span>
      </div>
    </div>
  </div>
</template>
