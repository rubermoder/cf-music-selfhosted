<script setup lang="ts">
/**
 * 皮肤③暗夜霓虹 Neon Noir：近黑透视网格 + 霓虹青/品红辉光 + 标题文字解码入场 + 扫描线。
 * 来源：Dark-Neon-UI / rgzn7 animation-patterns（暗底辉光、文字 scramble、渐变描边）。
 */
import { ref, onMounted, onUnmounted, computed, watch } from 'vue';
import { useAuthForm } from '../composables/useAuthForm';
import BrandMark from './BrandMark.vue';

const { store, showPassword, pwdFocused, shaking, onStageMove, onStageLeave, submit } = useAuthForm();

// 标题文字解码（scramble）：字符随机翻转后逐个锁定
const GLYPHS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789#%&@$';
const target = computed(() => store.authMode === 'login' ? 'WELCOME BACK' : 'JOIN THE SOUND');
const decoded = ref('');
let raf = 0;
function scramble() {
  const txt = target.value;
  const start = performance.now();
  const dur = 900;
  const tick = (now: number) => {
    const p = Math.min(1, (now - start) / dur);
    const locked = Math.floor(p * txt.length);
    let out = '';
    for (let i = 0; i < txt.length; i++) {
      if (txt[i] === ' ') { out += ' '; continue; }
      out += i < locked ? txt[i] : GLYPHS[Math.floor(Math.random() * GLYPHS.length)];
    }
    decoded.value = out;
    if (p < 1) raf = requestAnimationFrame(tick);
    else decoded.value = txt;
  };
  raf = requestAnimationFrame(tick);
}
onMounted(scramble);
onUnmounted(() => cancelAnimationFrame(raf));
// 登录/注册切换时重放解码
watch(() => store.authMode, () => { cancelAnimationFrame(raf); scramble(); });
</script>

<template>
  <div class="n-stage" @mousemove="onStageMove" @mouseleave="onStageLeave">
    <div class="n-grid" aria-hidden="true"></div>
    <div class="n-glow n-glow-a" aria-hidden="true"></div>
    <div class="n-glow n-glow-b" aria-hidden="true"></div>
    <div class="n-scan" aria-hidden="true"></div>

    <header class="n-top">
      <div class="n-brand"><span class="n-badge"><BrandMark :size="24" /></span><strong>CF MUSIC</strong></div>
      <span class="n-tag">// SECURE ACCESS</span>
    </header>

    <main class="n-shell">
      <div class="n-frame" :class="{ shake: shaking }">
        <div class="n-card">
          <div class="spectrum" :class="{ 'is-charging': store.warpStage === 'charging' }" aria-hidden="true">
            <div class="n-orb"><BrandMark :size="44" class="n-orb-logo" /></div>
            <div class="n-ring r1"></div><div class="n-ring r2"></div>
            <span class="n-corner tl"></span><span class="n-corner tr"></span><span class="n-corner bl"></span><span class="n-corner br"></span>
          </div>

          <header class="n-head">
            <span class="n-decode">{{ decoded }}</span>
            <h1>{{ store.authMode === 'login' ? '身份验证' : '创建身份' }}</h1>
            <p>{{ store.authMode === 'login' ? '输入凭证以解锁私人曲库' : '注册新账号，开启专属音乐空间' }}</p>
          </header>

          <div class="n-seg" role="tablist" aria-label="登录或注册">
            <button type="button" role="tab" :aria-selected="store.authMode === 'login'" :class="{ active: store.authMode === 'login' }" @click="store.authMode = 'login'">登录</button>
            <button type="button" role="tab" :aria-selected="store.authMode === 'register'" :class="{ active: store.authMode === 'register' }" @click="store.authMode = 'register'">注册</button>
          </div>

          <form @submit.prevent="submit">
            <div class="n-field">
              <span class="n-field-tag">01 / ID</span>
              <input id="n-user" v-model="store.authForm.username" name="username" autocomplete="username" autocapitalize="off" spellcheck="false" placeholder="用户名" required>
            </div>
            <div class="n-field">
              <span class="n-field-tag">02 / KEY</span>
              <input id="n-pwd" v-model="store.authForm.password" :type="showPassword ? 'text' : 'password'" name="password" :autocomplete="store.authMode === 'login' ? 'current-password' : 'new-password'" placeholder="密码" required
                @focus="pwdFocused = true" @blur="pwdFocused = false">
              <button type="button" class="n-eye" :aria-label="showPassword ? '隐藏密码' : '显示密码'" @click="showPassword = !showPassword">{{ showPassword ? 'HIDE' : 'SHOW' }}</button>
            </div>
            <div v-if="store.authError" class="n-err" role="alert">&gt; ERR: {{ store.authError }}</div>
            <button type="submit" class="n-submit" :disabled="store.authLoading">
              <span>{{ store.authLoading ? 'AUTHENTICATING...' : (store.authMode === 'login' ? 'ACCESS GRANTED →' : 'INITIALIZE →') }}</span>
            </button>
          </form>
          <!-- 仅当管理员口令仍是默认值时后端才下发 demoHint -->
          <p v-if="store.demoHint" class="n-hint">ADMIN: <strong>{{ store.demoHint.username }}</strong> / <strong>{{ store.demoHint.password }}</strong></p>
        </div>
      </div>
    </main>

    <footer class="n-foot"><span>SYS.ONLINE · SHARED LIBRARY · ENCRYPTED</span></footer>
  </div>
</template>

<style scoped>
.n-stage{position:relative;min-height:100vh;display:flex;flex-direction:column;overflow:hidden;isolation:isolate;color:#d7fff6;background:radial-gradient(120% 80% at 50% -10%,#0a2b2b 0%,transparent 55%),#04070c;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.n-grid{position:absolute;left:-50%;right:-50%;bottom:-30%;height:90%;z-index:-1;pointer-events:none;background-image:linear-gradient(rgba(34,211,238,.16) 1px,transparent 1px),linear-gradient(90deg,rgba(34,211,238,.16) 1px,transparent 1px);background-size:46px 46px;transform:perspective(420px) rotateX(68deg);transform-origin:bottom center;mask-image:linear-gradient(180deg,transparent,#000 45%,#000);animation:gridMove 6s linear infinite}@keyframes gridMove{to{background-position:0 46px}}
.n-glow{position:absolute;border-radius:50%;filter:blur(80px);z-index:-1;pointer-events:none}.n-glow-a{width:44vw;height:44vw;top:-12vw;left:-8vw;background:radial-gradient(circle,rgba(34,211,238,.32),transparent 66%);animation:ng 18s ease-in-out infinite}.n-glow-b{width:40vw;height:40vw;bottom:-14vw;right:-8vw;background:radial-gradient(circle,rgba(236,72,153,.26),transparent 66%);animation:ng 22s ease-in-out infinite reverse}@keyframes ng{0%,100%{transform:translate(0,0)}50%{transform:translate(6vw,5vh)}}
.n-scan{position:absolute;inset:0;z-index:-1;pointer-events:none;opacity:.35;background:repeating-linear-gradient(180deg,transparent 0 3px,rgba(0,0,0,.32) 3px 4px)}
.n-top{display:flex;align-items:center;justify-content:space-between;padding:26px 42px;position:relative;z-index:2}
.n-brand{display:flex;align-items:center;gap:11px}.n-badge{width:40px;height:40px;display:inline-flex;align-items:center;justify-content:center;border:1px solid rgba(34,211,238,.5);box-shadow:0 0 16px rgba(34,211,238,.35),inset 0 0 12px rgba(34,211,238,.15)}
.n-brand strong{font-size:15px;font-weight:700;letter-spacing:3px;color:#a5f3fc;text-shadow:0 0 12px rgba(34,211,238,.5)}
.n-tag{font-size:10px;letter-spacing:2px;color:rgba(34,211,238,.6)}
.n-shell{flex:1;display:flex;align-items:center;justify-content:center;padding:10px 20px 30px;position:relative;z-index:2}
.n-frame{width:100%;max-width:410px;animation:ni .7s cubic-bezier(.2,.75,.2,1) both}@keyframes ni{from{opacity:0;transform:translateY(20px)}to{opacity:1;transform:none}}
.n-frame.shake{animation:ns .5s cubic-bezier(.36,.07,.19,.97)}@keyframes ns{10%,90%{transform:translateX(-2px)}20%,80%{transform:translateX(4px)}30%,50%,70%{transform:translateX(-7px)}40%,60%{transform:translateX(7px)}}
.n-card{position:relative;padding:26px 30px 24px;background:linear-gradient(160deg,rgba(6,20,26,.9),rgba(4,10,16,.94));border:1px solid rgba(34,211,238,.32);box-shadow:0 0 0 1px rgba(34,211,238,.06),0 0 50px rgba(34,211,238,.12),inset 0 0 40px rgba(34,211,238,.04);clip-path:polygon(0 14px,14px 0,100% 0,100% calc(100% - 14px),calc(100% - 14px) 100%,0 100%)}
.spectrum{position:relative;width:96px;height:96px;margin:0 auto 18px;animation:nf 4s ease-in-out infinite}@keyframes nf{0%,100%{transform:translateY(0)}50%{transform:translateY(-5px)}}
.n-orb{position:absolute;inset:12px;border:1px solid rgba(34,211,238,.6);box-shadow:0 0 24px rgba(34,211,238,.4),inset 0 0 20px rgba(34,211,238,.2);display:flex;align-items:center;justify-content:center;transform:rotate(45deg)}.n-orb-logo{transform:rotate(-45deg);filter:drop-shadow(0 0 8px rgba(34,211,238,.6))}
.n-ring{position:absolute;inset:0;border:1px solid rgba(236,72,153,.4);animation:nr 5s linear infinite}.n-ring.r2{inset:-10px;border-color:rgba(34,211,238,.3);animation-duration:7s;animation-direction:reverse}@keyframes nr{to{transform:rotate(360deg)}}
.n-corner{position:absolute;width:12px;height:12px;border-color:rgba(34,211,238,.9)}.n-corner.tl{top:0;left:0;border-top:2px solid;border-left:2px solid}.n-corner.tr{top:0;right:0;border-top:2px solid;border-right:2px solid}.n-corner.bl{bottom:0;left:0;border-bottom:2px solid;border-left:2px solid}.n-corner.br{bottom:0;right:0;border-bottom:2px solid;border-right:2px solid}
.spectrum.is-charging{animation:nc .28s cubic-bezier(.05,.7,.1,1) forwards}@keyframes nc{0%{transform:scale(1);filter:brightness(1)}55%{transform:scale(1.03);filter:brightness(1.3)}100%{transform:scale(1.03);filter:brightness(1.15)}}
.spectrum.is-charging~.n-head,.spectrum.is-charging~.n-seg,.spectrum.is-charging~form,.spectrum.is-charging~.n-hint{animation:nFade .28s ease forwards}@keyframes nFade{to{opacity:.12;transform:translateY(4px)}}
.n-head{text-align:center;margin-bottom:18px}.n-decode{font-size:11px;letter-spacing:4px;color:#22d3ee;text-shadow:0 0 12px rgba(34,211,238,.7)}.n-head h1{margin-top:10px;font-size:24px;font-weight:700;letter-spacing:2px;color:#e8fffb;text-shadow:0 0 20px rgba(34,211,238,.35)}.n-head p{margin-top:7px;color:rgba(215,255,246,.45);font-size:11.5px}
.n-seg{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:18px}.n-seg button{height:36px;border:1px solid rgba(34,211,238,.25);color:rgba(215,255,246,.55);font-size:12px;letter-spacing:1px;transition:all .2s}.n-seg button.active{border-color:#22d3ee;color:#a5f3fc;background:rgba(34,211,238,.1);box-shadow:0 0 16px rgba(34,211,238,.22),inset 0 0 12px rgba(34,211,238,.08)}
.n-field{position:relative;margin-bottom:14px;padding-top:12px}.n-field-tag{position:absolute;top:0;left:0;font-size:9px;letter-spacing:1.5px;color:rgba(34,211,238,.55)}
.n-field input{width:100%;height:44px;padding:0 68px 0 0;border-bottom:1px solid rgba(34,211,238,.3);background:transparent;color:#e8fffb;outline:none;font-size:13px;font-family:inherit;transition:border-color .2s,box-shadow .2s}
.n-field input::placeholder{color:rgba(215,255,246,.3)}.n-field input:focus{border-color:#22d3ee;box-shadow:0 6px 14px -8px rgba(34,211,238,.7)}
.n-eye{position:absolute;right:0;bottom:12px;font-size:10px;letter-spacing:1px;color:rgba(236,72,153,.7)}.n-eye:hover{color:#f472b6}
.n-err{color:#fb7185;font-size:11.5px;margin:-2px 0 12px;animation:nei .3s ease both}@keyframes nei{from{opacity:0}to{opacity:1}}
.n-submit{position:relative;width:100%;height:46px;margin-top:6px;border:1px solid #22d3ee;background:rgba(34,211,238,.1);color:#a5f3fc;font-family:inherit;font-size:12px;font-weight:700;letter-spacing:2px;box-shadow:0 0 20px rgba(34,211,238,.2),inset 0 0 18px rgba(34,211,238,.08);transition:all .2s;clip-path:polygon(0 0,100% 0,100% calc(100% - 10px),calc(100% - 10px) 100%,0 100%)}
.n-submit:hover:not(:disabled){background:rgba(34,211,238,.2);box-shadow:0 0 32px rgba(34,211,238,.4),inset 0 0 24px rgba(34,211,238,.14);transform:translateY(-1px)}
.n-hint{margin-top:16px;padding-top:12px;border-top:1px solid rgba(34,211,238,.16);text-align:center;color:rgba(215,255,246,.35);font-size:10px;letter-spacing:1px}.n-hint strong{color:rgba(165,243,252,.75)}
.n-foot{padding:0 20px 24px;position:relative;z-index:2;text-align:center;color:rgba(34,211,238,.4);font-size:9px;letter-spacing:2px}
@media(max-width:560px){.n-top{padding:20px 22px}.n-tag{display:none}.n-card{padding:22px 22px 20px}.n-head h1{font-size:21px}}
@media(prefers-reduced-motion:reduce){.n-grid,.n-glow,.n-orb,.n-ring,.spectrum,.n-frame,.n-frame.shake{animation:none!important}}
</style>
