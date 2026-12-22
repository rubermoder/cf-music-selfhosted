<script setup lang="ts">
/**
 * 皮肤①午夜声浪 Midnight Soundwave：深空极光 + 星点连线 + 72 根环形频谱 + 旋转黑胶。
 * 共享认证交互走 useAuthForm；本文件只负责本套视觉与动画。
 */
import { ref, onMounted, onUnmounted } from 'vue';
import { useAuthForm } from '../composables/useAuthForm';
import BrandMark from './BrandMark.vue';

const { store, showPassword, pwdFocused, shaking, cardStyle, protectedMode, onStageMove, onStageLeave, submit } = useAuthForm();

// Canvas 星点 + 近距连线
const canvas = ref<HTMLCanvasElement | null>(null);
let raf = 0;
let ctx: CanvasRenderingContext2D | null = null;
let width = 0;
let height = 0;
type Particle = { x: number; y: number; vx: number; vy: number; r: number; hue: number };
let particles: Particle[] = [];

function resizeCanvas() {
  const c = canvas.value;
  if (!c) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  width = c.clientWidth;
  height = c.clientHeight;
  c.width = width * dpr;
  c.height = height * dpr;
  ctx = c.getContext('2d');
  ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
  const count = Math.min(72, Math.max(26, Math.floor(width / 22)));
  const hues = [354, 266, 190];
  particles = Array.from({ length: count }, () => ({
    x: Math.random() * width, y: Math.random() * height,
    vx: (Math.random() - 0.5) * 0.28, vy: (Math.random() - 0.5) * 0.28,
    r: Math.random() * 1.5 + 0.6, hue: hues[Math.floor(Math.random() * hues.length)],
  }));
}
// 「减少动态」偏好：缓存查询对象并监听变化，避免每帧新建 MediaQueryList
const reduceMq = window.matchMedia('(prefers-reduced-motion: reduce)');
let reduceMotion = reduceMq.matches;
const onReduceChange = (e: MediaQueryListEvent) => { reduceMotion = e.matches; };
reduceMq.addEventListener?.('change', onReduceChange);

function drawFrame() {
  if (ctx) {
    const reduce = reduceMotion;
    ctx.clearRect(0, 0, width, height);
    for (const p of particles) {
      if (!reduce) {
        p.x += p.vx; p.y += p.vy;
        if (p.x < 0 || p.x > width) p.vx *= -1;
        if (p.y < 0 || p.y > height) p.vy *= -1;
      }
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fillStyle = `hsla(${p.hue}, 88%, 70%, .55)`;
      ctx.fill();
    }
    for (let i = 0; i < particles.length; i++) {
      for (let j = i + 1; j < particles.length; j++) {
        const a = particles[i], b = particles[j];
        const dx = a.x - b.x, dy = a.y - b.y, d2 = dx * dx + dy * dy;
        if (d2 < 15000) {
          ctx.beginPath();
          ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
          ctx.strokeStyle = `rgba(158,126,224,${(1 - d2 / 15000) * 0.15})`;
          ctx.lineWidth = 1; ctx.stroke();
        }
      }
    }
  }
  raf = requestAnimationFrame(drawFrame);
}
onMounted(() => { resizeCanvas(); window.addEventListener('resize', resizeCanvas); raf = requestAnimationFrame(drawFrame); });
onUnmounted(() => {
  cancelAnimationFrame(raf);
  window.removeEventListener('resize', resizeCanvas);
  reduceMq.removeEventListener?.('change', onReduceChange);
});

const bars = Array.from({ length: 34 }, (_, i) => i);
const spectrumBars = Array.from({ length: 72 }, (_, i) => i);
</script>

<template>
  <div class="m-stage" @mousemove="onStageMove" @mouseleave="onStageLeave">
    <canvas ref="canvas" class="m-wave" aria-hidden="true"></canvas>
    <div class="m-aurora" aria-hidden="true"><i class="a1"></i><i class="a2"></i><i class="a3"></i></div>
    <div class="m-noise" aria-hidden="true"></div>

    <header class="m-top">
      <div class="m-brand"><span class="m-badge"><BrandMark :size="24" /></span><strong>CF Music</strong></div>
      <span class="m-top-tag">PRIVATE LISTENING SPACE</span>
    </header>

    <main class="m-shell">
      <div class="m-frame" :class="{ shake: shaking }">
        <div class="m-card" :style="cardStyle">
          <span class="m-halo" aria-hidden="true"></span>

          <!-- 音频频谱律动光环：warp 起飞锚点 .spectrum -->
          <div class="spectrum" :class="{ 'is-private': protectedMode, 'is-charging': store.warpStage === 'charging' }" aria-hidden="true">
            <div class="sp-glow"></div>
            <div class="sp-wave w1"></div><div class="sp-wave w2"></div>
            <div class="sp-disc"><div class="sp-grooves"></div><BrandMark :size="46" class="sp-logo" /></div>
            <div class="sp-ring">
              <i v-for="n in spectrumBars" :key="n" class="sp-bar"
                :style="{ transform: `rotate(${n * 5}deg) translateY(-46px)`, animationDuration: (0.72 + ((n * 7) % 9) * 0.11) + 's', animationDelay: (n * -0.043) + 's' }"></i>
            </div>
            <span class="sp-lock" v-if="protectedMode">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="5" y="10" width="14" height="10" rx="2.5"/><path d="M8 10V7.5a4 4 0 0 1 8 0V10"/></svg>
            </span>
          </div>

          <header class="m-head">
            <span class="m-kicker">WELCOME TO CF MUSIC</span>
            <h1>{{ store.authMode === 'login' ? '欢迎回来' : '开启你的音乐旅程' }}</h1>
            <p>{{ store.authMode === 'login' ? '登录后继续收听你的私人唱片库' : '创建账号，收藏属于你的声音' }}</p>
          </header>

          <div class="m-seg" role="tablist" aria-label="登录或注册">
            <span class="m-seg-ind" :class="store.authMode" aria-hidden="true"></span>
            <button type="button" role="tab" :aria-selected="store.authMode === 'login'" :class="{ active: store.authMode === 'login' }" @click="store.authMode = 'login'">登录</button>
            <button type="button" role="tab" :aria-selected="store.authMode === 'register'" :class="{ active: store.authMode === 'register' }" @click="store.authMode = 'register'">注册</button>
          </div>

          <form @submit.prevent="submit">
            <div class="m-field">
              <svg class="m-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="8" r="3.5"/><path d="M5 20c.7-3.7 3.4-5.5 7-5.5s6.3 1.8 7 5.5"/></svg>
              <input id="m-user" v-model="store.authForm.username" name="username" autocomplete="username" autocapitalize="off" spellcheck="false" placeholder=" " required>
              <label for="m-user">用户名</label>
            </div>
            <div class="m-field">
              <svg class="m-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="5" y="10" width="14" height="10" rx="2.5"/><path d="M8 10V7.5a4 4 0 0 1 8 0V10"/></svg>
              <input id="m-pwd" v-model="store.authForm.password" :type="showPassword ? 'text' : 'password'" name="password" :autocomplete="store.authMode === 'login' ? 'current-password' : 'new-password'" placeholder=" " required
                @focus="pwdFocused = true" @blur="pwdFocused = false">
              <label for="m-pwd">密码</label>
              <button type="button" class="m-eye" :aria-label="showPassword ? '隐藏密码' : '显示密码'" @click="showPassword = !showPassword">
                <svg v-if="showPassword" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M3 3l18 18M10.6 10.6a2 2 0 0 0 2.8 2.8"/><path d="M9.9 5.2A8.7 8.7 0 0 1 12 5c5 0 8.5 4.2 9.5 7a11 11 0 0 1-3 4.2M6.2 6.3C4.2 7.8 2.8 10 2.5 12c1 2.8 4.5 7 9.5 7 1.6 0 3-.5 4.2-1.2"/></svg>
                <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M2.5 12C3.5 9.2 7 5 12 5s8.5 4.2 9.5 7c-1 2.8-4.5 7-9.5 7s-8.5-4.2-9.5-7Z"/><circle cx="12" cy="12" r="2.6"/></svg>
              </button>
            </div>
            <div v-if="store.authError" class="m-err" role="alert">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.5M12 16.5h.01"/></svg>{{ store.authError }}
            </div>
            <button type="submit" class="m-submit" :disabled="store.authLoading">
              <span>{{ store.authLoading ? '请稍候...' : (store.authMode === 'login' ? '进入音乐空间' : '创建账号并进入') }}
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M5 12h13M13 6l6 6-6 6"/></svg>
              </span>
            </button>
          </form>
          <!-- 仅当管理员口令仍是默认值时后端才下发 demoHint；改过口令后不再显示（避免误导与泄露默认口令） -->
          <p v-if="store.demoHint" class="m-hint">演示管理员账号 <strong>{{ store.demoHint.username }}</strong> / <strong>{{ store.demoHint.password }}</strong></p>
        </div>
      </div>
    </main>

    <footer class="m-foot">
      <div class="m-eq" aria-hidden="true"><i v-for="n in bars" :key="n" :style="{ '--i': n, animationDuration: (0.7 + (n % 6) * 0.14) + 's', animationDelay: (n * -0.09) + 's' }"></i></div>
      <span>Shared Library · Private Listening</span>
    </footer>
  </div>
</template>

<style scoped>
.m-stage{position:relative;min-height:100vh;display:flex;flex-direction:column;overflow:hidden;isolation:isolate;color:#f4f2ff;background:radial-gradient(120% 90% at 82% 8%,#2a1b52 0%,transparent 52%),radial-gradient(110% 80% at 12% 92%,#102a3a 0%,transparent 55%),linear-gradient(155deg,#0b0916 0%,#120d24 48%,#080a16 100%)}
.m-wave{position:absolute;inset:0;width:100%;height:100%;z-index:-1;opacity:.9;pointer-events:none}
.m-aurora{position:absolute;inset:0;z-index:-1;overflow:hidden;pointer-events:none}
.m-aurora i{position:absolute;border-radius:50%;filter:blur(70px);opacity:.42;will-change:transform}
.m-aurora .a1{width:46vw;height:46vw;top:-14vw;left:-8vw;background:radial-gradient(circle,#ff2e63,transparent 68%);animation:da 19s ease-in-out infinite}
.m-aurora .a2{width:40vw;height:40vw;bottom:-12vw;right:-6vw;background:radial-gradient(circle,#7b5cff,transparent 68%);animation:db 23s ease-in-out infinite}
.m-aurora .a3{width:30vw;height:30vw;top:34%;left:46%;background:radial-gradient(circle,#1ec8d6,transparent 70%);opacity:.24;animation:dc 27s ease-in-out infinite}
@keyframes da{0%,100%{transform:translate(0,0) scale(1)}50%{transform:translate(8vw,6vh) scale(1.12)}}
@keyframes db{0%,100%{transform:translate(0,0) scale(1.06)}50%{transform:translate(-7vw,-5vh) scale(.94)}}
@keyframes dc{0%,100%{transform:translate(0,0)}50%{transform:translate(-6vw,8vh)}}
.m-noise{position:absolute;inset:0;z-index:-1;pointer-events:none;opacity:.05;background-image:url("data:image/svg+xml,%3Csvg viewBox='0 0 180 180' xmlns='http://www.w3.org/2000/svg'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.9' numOctaves='3' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E")}
.m-top{display:flex;align-items:center;justify-content:space-between;padding:26px 42px;position:relative;z-index:2}
.m-brand{display:flex;align-items:center;gap:11px}.m-badge{width:42px;height:42px;display:inline-flex;align-items:center;justify-content:center;border-radius:13px;background:rgba(255,255,255,.07);border:1px solid rgba(255,255,255,.13)}
.m-brand strong{font-size:16px;font-weight:700;letter-spacing:.6px}
.m-top-tag{font-size:10px;font-weight:700;letter-spacing:3px;color:rgba(255,255,255,.42);padding:7px 14px;border-radius:999px;border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.04)}
.m-shell{flex:1;display:flex;align-items:center;justify-content:center;padding:10px 20px 30px;position:relative;z-index:2}
.m-frame{width:100%;max-width:408px;animation:fi .8s cubic-bezier(.2,.75,.2,1) both}
@keyframes fi{from{opacity:0;transform:translateY(26px) scale(.97)}to{opacity:1;transform:none}}
.m-frame.shake{animation:fs .5s cubic-bezier(.36,.07,.19,.97)}
@keyframes fs{10%,90%{transform:translateX(-2px)}20%,80%{transform:translateX(4px)}30%,50%,70%{transform:translateX(-7px)}40%,60%{transform:translateX(7px)}}
.m-card{position:relative;padding:26px 32px 24px;border-radius:24px;background:linear-gradient(155deg,rgba(38,32,64,.78),rgba(18,16,34,.82));border:1px solid rgba(255,255,255,.13);box-shadow:0 30px 80px rgba(0,0,0,.5),inset 0 1px 0 rgba(255,255,255,.14);backdrop-filter:blur(26px) saturate(1.3);transition:transform .25s cubic-bezier(.2,.7,.2,1);will-change:transform}
.m-card::before{content:'';position:absolute;inset:-1px;border-radius:inherit;padding:1px;background:conic-gradient(from var(--spin,0deg),transparent 0 55%,rgba(255,46,99,.55) 68%,rgba(123,92,255,.6) 82%,transparent 92%);-webkit-mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);-webkit-mask-composite:xor;mask-composite:exclude;opacity:.8;pointer-events:none;animation:spin 8s linear infinite}
@property --spin{syntax:'<angle>';inherits:false;initial-value:0deg}@keyframes spin{to{--spin:360deg}}
.m-halo{position:absolute;left:50%;top:-40px;width:180px;height:90px;transform:translateX(-50%);background:radial-gradient(ellipse,rgba(255,46,99,.35),transparent 70%);filter:blur(26px);pointer-events:none}
.spectrum{position:relative;width:116px;height:116px;margin:0 auto 14px;animation:float 4.6s ease-in-out infinite}@keyframes float{0%,100%{transform:translateY(0)}50%{transform:translateY(-6px)}}
.sp-glow{position:absolute;inset:-18px;border-radius:50%;background:radial-gradient(circle,rgba(123,92,255,.36),rgba(255,46,99,.14) 46%,transparent 70%);filter:blur(14px);transition:background .5s}
.sp-wave{position:absolute;inset:8px;border-radius:50%;border:1px solid rgba(255,120,160,.42);animation:wave 3.4s ease-out infinite}.sp-wave.w2{animation-delay:1.7s}@keyframes wave{0%{transform:scale(.62);opacity:.7}100%{transform:scale(1.5);opacity:0}}
.sp-disc{position:absolute;left:50%;top:50%;width:74px;height:74px;margin:-37px 0 0 -37px;border-radius:50%;background:conic-gradient(from 0deg,#2c2b38,#14141b,#343342,#14141b,#2c2b38);box-shadow:inset 0 0 22px rgba(0,0,0,.75),0 12px 28px rgba(0,0,0,.5),0 0 0 1px rgba(255,255,255,.08);display:flex;align-items:center;justify-content:center;animation:disc 12s linear infinite}
.sp-grooves{position:absolute;inset:0;border-radius:50%;background:repeating-radial-gradient(circle at 50% 50%,rgba(255,255,255,.05) 0 1px,transparent 1px 4px)}.sp-logo{position:relative;z-index:1}@keyframes disc{to{transform:rotate(360deg)}}
.sp-ring{position:absolute;inset:0}.sp-bar{position:absolute;left:50%;top:50%;width:2.5px;height:13px;margin:-6.5px 0 0 -1.25px;border-radius:3px;background:linear-gradient(180deg,#ff6a9a,#a855f7);box-shadow:0 0 5px rgba(255,90,140,.55);transform-origin:center center;animation:jump .9s ease-in-out infinite alternate}@keyframes jump{0%{height:5px;opacity:.45}100%{height:22px;opacity:1}}
.spectrum.is-private .sp-bar{background:linear-gradient(180deg,#5ee7d6,#3aa0d8);animation-duration:1.7s!important}
.spectrum.is-private .sp-glow{background:radial-gradient(circle,rgba(58,160,216,.4),rgba(94,231,214,.12) 46%,transparent 70%)}
.spectrum.is-private .sp-wave{border-color:rgba(94,231,214,.5)}
.sp-lock{position:absolute;right:8px;bottom:8px;width:24px;height:24px;padding:5px;border-radius:50%;color:#0b2b2b;background:linear-gradient(135deg,#7bf0e0,#4fc3e8);box-shadow:0 4px 14px rgba(58,160,216,.55);animation:pop .34s cubic-bezier(.2,1.5,.4,1)}.sp-lock svg{width:100%;height:100%}@keyframes pop{from{transform:scale(0) rotate(-30deg)}to{transform:scale(1)}}
.spectrum.is-charging{animation:charge .28s cubic-bezier(.05,.7,.1,1) forwards}@keyframes charge{0%{transform:scale(1) rotate(0)}60%{transform:scale(1.04) rotate(8deg)}100%{transform:scale(1.04) rotate(8deg)}}
.spectrum.is-charging .sp-bar{animation-duration:.3s!important;background:linear-gradient(180deg,#fff0f6,#ff6a9a 45%,#a855f7)}
.spectrum.is-charging .sp-disc{animation-duration:.9s}
.is-charging~.m-head,.is-charging~.m-seg,.is-charging~form,.is-charging~.m-hint{animation:cf .28s ease forwards}@keyframes cf{to{opacity:.12;transform:translateY(4px)}}
.m-head{text-align:center;margin-bottom:20px}.m-kicker{font-size:9px;font-weight:800;letter-spacing:2.6px;color:#ff6b8a}.m-head h1{margin-top:9px;font-size:26px;font-weight:750;letter-spacing:.3px}.m-head p{margin-top:7px;color:rgba(255,255,255,.5);font-size:12.5px}
.m-seg{position:relative;display:grid;grid-template-columns:1fr 1fr;padding:4px;margin-bottom:18px;border-radius:13px;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.08)}
.m-seg button{position:relative;z-index:1;height:37px;border-radius:9px;font-size:13px;color:rgba(255,255,255,.55);transition:color .25s}.m-seg button:hover{color:rgba(255,255,255,.82)}.m-seg button.active{color:#fff;font-weight:700}
.m-seg-ind{position:absolute;z-index:0;top:4px;left:4px;width:calc(50% - 4px);height:37px;border-radius:9px;background:linear-gradient(135deg,#f45757,#d93838);box-shadow:0 6px 18px rgba(236,65,65,.32);transition:transform .32s cubic-bezier(.2,.8,.2,1)}.m-seg-ind.register{transform:translateX(100%)}
.m-field{position:relative;margin-bottom:16px}.m-ico{position:absolute;left:15px;top:50%;width:18px;height:18px;transform:translateY(-50%);color:rgba(255,255,255,.38);pointer-events:none;z-index:1;transition:color .2s,transform .2s}
.m-field input{width:100%;height:56px;padding:22px 48px 6px 46px;border-radius:13px;border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.055);color:#fff;outline:none;transition:border-color .2s,background .2s,box-shadow .2s}
.m-field input::placeholder{color:transparent}.m-field input:focus{border-color:rgba(255,90,120,.7);background:rgba(255,255,255,.09);box-shadow:0 0 0 4px rgba(255,46,99,.12)}
.m-field label{position:absolute;left:44px;top:50%;transform:translateY(-50%);color:rgba(255,255,255,.5);font-size:14px;pointer-events:none;transform-origin:left center;transition:transform .2s,color .2s,top .2s}
.m-field input:focus~label,.m-field input:not(:placeholder-shown)~label{top:9px;transform:translateY(0) scale(.76);color:#ff8fa6}
.m-field:focus-within .m-ico{color:#ff6b8a;transform:translateY(-50%) scale(1.08)}
.m-eye{position:absolute;right:10px;top:50%;width:34px;height:34px;transform:translateY(-50%);display:flex;align-items:center;justify-content:center;border-radius:9px;color:rgba(255,255,255,.45);z-index:1}.m-eye:hover{background:rgba(255,255,255,.08);color:#fff}.m-eye svg{width:17px;height:17px}
.m-err{display:flex;align-items:center;gap:7px;color:#ff8098;font-size:12.5px;margin:-2px 0 12px;animation:ei .3s ease both}.m-err svg{width:15px;height:15px;flex-shrink:0}@keyframes ei{from{opacity:0;transform:translateX(-6px)}to{opacity:1}}
.m-submit{position:relative;overflow:hidden;width:100%;height:48px;margin-top:4px;border-radius:13px;background:linear-gradient(120deg,#f45757,#e0347c 55%,#8b5cf6);background-size:200% 100%;color:#fff;box-shadow:0 12px 30px rgba(220,50,110,.3);transition:transform .18s,box-shadow .18s;animation:flow 7s ease-in-out infinite}@keyframes flow{0%,100%{background-position:0 50%}50%{background-position:100% 50%}}
.m-submit span{display:inline-flex;align-items:center;gap:9px;font-weight:700;letter-spacing:.4px;font-size:14px}.m-submit span svg{width:18px;height:18px;transition:transform .2s}
.m-submit::after{content:'';position:absolute;top:0;left:-60%;width:40%;height:100%;background:linear-gradient(100deg,transparent,rgba(255,255,255,.38),transparent);transform:skewX(-20deg);animation:shine 3.8s ease-in-out infinite;pointer-events:none}@keyframes shine{0%,60%{left:-60%}88%,100%{left:140%}}
.m-submit:hover:not(:disabled){transform:translateY(-2px);box-shadow:0 16px 38px rgba(220,50,110,.42)}.m-submit:hover:not(:disabled) span svg{transform:translateX(4px)}
.m-hint{margin-top:16px;padding-top:14px;border-top:1px solid rgba(255,255,255,.09);text-align:center;color:rgba(255,255,255,.38);font-size:11px;line-height:1.7}.m-hint strong{color:rgba(255,255,255,.68)}
.m-foot{display:flex;align-items:center;justify-content:center;gap:14px;padding:0 20px 24px;position:relative;z-index:2;color:rgba(255,255,255,.34);font-size:10px;letter-spacing:1.6px}
.m-eq{display:flex;align-items:center;gap:3px;height:20px}.m-eq i{display:block;width:2.5px;height:calc(4px + var(--i)*.55px);border-radius:2px;background:linear-gradient(180deg,#ff5a8a,#7b5cff);transform-origin:bottom;animation:eq 1s ease-in-out infinite alternate}@keyframes eq{from{transform:scaleY(.3);opacity:.55}to{transform:scaleY(1.25);opacity:1}}
@media(max-width:560px){.m-top{padding:20px 22px}.m-top-tag{display:none}.m-card{padding:22px 22px 20px}.spectrum{width:104px;height:104px}.m-head h1{font-size:23px}.m-hint{font-size:10px}.m-foot{gap:10px}.m-foot span{font-size:9px;white-space:nowrap;letter-spacing:.8px}.m-eq i:nth-child(even){display:none}}
@media(prefers-reduced-motion:reduce){.m-aurora i,.spectrum,.sp-disc,.sp-bar,.sp-wave,.sp-lock,.m-card::before,.m-submit,.m-submit::after,.m-eq i,.m-frame,.m-frame.shake{animation:none!important}.m-card{transition:none}}
</style>
