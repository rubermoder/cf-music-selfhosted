<script setup lang="ts">
/**
 * 皮肤②极光玻璃 Aurora Glass：青蓝紫流体 mesh + 毛玻璃卡 + 漂浮光球 + 顶部高光描边。
 * 来源：Aurora-Glass-Auth / hsr88/glass-login-form / Awwwards 渐变趋势。
 */
import { useAuthForm } from '../composables/useAuthForm';
import BrandMark from './BrandMark.vue';

const { store, showPassword, pwdFocused, shaking, cardStyle, onStageMove, onStageLeave, submit } = useAuthForm();
</script>

<template>
  <div class="g-stage" @mousemove="onStageMove" @mouseleave="onStageLeave">
    <!-- 流体 mesh：多层 blur 光球缓慢漂移 -->
    <div class="g-mesh" aria-hidden="true">
      <span class="blob b1"></span><span class="blob b2"></span><span class="blob b3"></span><span class="blob b4"></span>
    </div>
    <div class="g-dots" aria-hidden="true"></div>

    <header class="g-top">
      <div class="g-brand"><span class="g-badge"><BrandMark :size="24" /></span><strong>CF Music</strong></div>
      <span class="g-tag">AURORA GLASS</span>
    </header>

    <main class="g-shell">
      <div class="g-frame" :class="{ shake: shaking }">
        <div class="g-card" :style="cardStyle">
          <div class="spectrum" :class="{ 'is-charging': store.warpStage === 'charging' }" aria-hidden="true">
            <div class="g-orb-glow"></div>
            <div class="g-orb"><BrandMark :size="42" class="g-orb-logo" /></div>
            <div class="g-orbit o1"></div><div class="g-orbit o2"></div>
          </div>

          <header class="g-head">
            <span class="g-kicker">CF MUSIC · PRIVATE SPACE</span>
            <h1>{{ store.authMode === 'login' ? '沉入音乐的极光' : '开启声音之旅' }}</h1>
            <p>{{ store.authMode === 'login' ? '登录，继续你的私人聆听' : '注册，收藏属于你的旋律' }}</p>
          </header>

          <div class="g-seg" role="tablist" aria-label="登录或注册">
            <span class="g-seg-ind" :class="store.authMode" aria-hidden="true"></span>
            <button type="button" role="tab" :aria-selected="store.authMode === 'login'" :class="{ active: store.authMode === 'login' }" @click="store.authMode = 'login'">登录</button>
            <button type="button" role="tab" :aria-selected="store.authMode === 'register'" :class="{ active: store.authMode === 'register' }" @click="store.authMode = 'register'">注册</button>
          </div>

          <form @submit.prevent="submit">
            <div class="g-field" :class="{ filled: store.authForm.username }">
              <input id="g-user" v-model="store.authForm.username" name="username" autocomplete="username" autocapitalize="off" spellcheck="false" placeholder=" " required>
              <label for="g-user">用户名</label>
            </div>
            <div class="g-field" :class="{ filled: store.authForm.password }">
              <input id="g-pwd" v-model="store.authForm.password" :type="showPassword ? 'text' : 'password'" name="password" :autocomplete="store.authMode === 'login' ? 'current-password' : 'new-password'" placeholder=" " required
                @focus="pwdFocused = true" @blur="pwdFocused = false">
              <label for="g-pwd">密码</label>
              <button type="button" class="g-eye" :aria-label="showPassword ? '隐藏密码' : '显示密码'" @click="showPassword = !showPassword">
                <svg v-if="showPassword" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M3 3l18 18M10.6 10.6a2 2 0 0 0 2.8 2.8"/></svg>
                <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M2.5 12C3.5 9.2 7 5 12 5s8.5 4.2 9.5 7c-1 2.8-4.5 7-9.5 7s-8.5-4.2-9.5-7Z"/><circle cx="12" cy="12" r="2.6"/></svg>
              </button>
            </div>
            <div v-if="store.authError" class="g-err" role="alert">{{ store.authError }}</div>
            <button type="submit" class="g-submit" :disabled="store.authLoading">
              <span>{{ store.authLoading ? '请稍候...' : (store.authMode === 'login' ? '进入音乐空间' : '创建账号并进入') }}</span>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M5 12h13M13 6l6 6-6 6"/></svg>
            </button>
          </form>
          <!-- 仅当管理员口令仍是默认值时后端才下发 demoHint -->
          <p v-if="store.demoHint" class="g-hint">演示管理员 <strong>{{ store.demoHint.username }}</strong> / <strong>{{ store.demoHint.password }}</strong></p>
        </div>
      </div>
    </main>

    <footer class="g-foot"><span>Shared Library · Private Listening</span></footer>
  </div>
</template>

<style scoped>
.g-stage{position:relative;min-height:100vh;display:flex;flex-direction:column;overflow:hidden;isolation:isolate;color:#eaf6ff;background:linear-gradient(160deg,#071a2b 0%,#0d2b3d 45%,#101a3a 100%)}
.g-mesh{position:absolute;inset:0;z-index:-1;overflow:hidden;filter:blur(70px)}
.blob{position:absolute;border-radius:50%;will-change:transform}
.b1{width:52vw;height:52vw;top:-18vw;left:-10vw;background:radial-gradient(circle,#22d3ee,transparent 66%);opacity:.55;animation:fb1 21s ease-in-out infinite}
.b2{width:46vw;height:46vw;bottom:-16vw;right:-8vw;background:radial-gradient(circle,#818cf8,transparent 66%);opacity:.6;animation:fb2 25s ease-in-out infinite}
.b3{width:38vw;height:38vw;top:20%;right:8%;background:radial-gradient(circle,#a855f7,transparent 68%);opacity:.4;animation:fb3 29s ease-in-out infinite}
.b4{width:30vw;height:30vw;bottom:6%;left:12%;background:radial-gradient(circle,#34d399,transparent 70%);opacity:.32;animation:fb4 23s ease-in-out infinite}
@keyframes fb1{0%,100%{transform:translate(0,0) scale(1)}50%{transform:translate(9vw,7vh) scale(1.14)}}
@keyframes fb2{0%,100%{transform:translate(0,0) scale(1.08)}50%{transform:translate(-8vw,-6vh) scale(.92)}}
@keyframes fb3{0%,100%{transform:translate(0,0)}50%{transform:translate(-7vw,9vh)}}
@keyframes fb4{0%,100%{transform:translate(0,0)}50%{transform:translate(6vw,-8vh)}}
.g-dots{position:absolute;inset:0;z-index:-1;pointer-events:none;opacity:.3;background-image:radial-gradient(rgba(190,230,255,.5) 1px,transparent 1px);background-size:26px 26px;mask-image:linear-gradient(180deg,transparent,#000 30%,#000 70%,transparent)}
.g-top{display:flex;align-items:center;justify-content:space-between;padding:26px 42px;position:relative;z-index:2}
.g-brand{display:flex;align-items:center;gap:11px}.g-badge{width:42px;height:42px;display:inline-flex;align-items:center;justify-content:center;border-radius:13px;background:rgba(255,255,255,.12);border:1px solid rgba(255,255,255,.28);box-shadow:inset 0 1px 0 rgba(255,255,255,.35)}
.g-brand strong{font-size:16px;font-weight:700;letter-spacing:.6px}
.g-tag{font-size:10px;font-weight:700;letter-spacing:3px;color:rgba(255,255,255,.6);padding:7px 14px;border-radius:999px;border:1px solid rgba(255,255,255,.2);background:rgba(255,255,255,.08)}
.g-shell{flex:1;display:flex;align-items:center;justify-content:center;padding:10px 20px 30px;position:relative;z-index:2}
.g-frame{width:100%;max-width:412px;animation:gi .85s cubic-bezier(.2,.75,.2,1) both}@keyframes gi{from{opacity:0;transform:translateY(28px) scale(.96)}to{opacity:1;transform:none}}
.g-frame.shake{animation:gs .5s cubic-bezier(.36,.07,.19,.97)}@keyframes gs{10%,90%{transform:translateX(-2px)}20%,80%{transform:translateX(4px)}30%,50%,70%{transform:translateX(-7px)}40%,60%{transform:translateX(7px)}}
.g-card{position:relative;padding:24px 32px 26px;border-radius:26px;background:linear-gradient(150deg,rgba(255,255,255,.18),rgba(255,255,255,.07));border:1px solid rgba(255,255,255,.32);box-shadow:0 30px 90px rgba(4,20,40,.55),inset 0 1px 0 rgba(255,255,255,.5),inset 0 0 0 1px rgba(255,255,255,.06);backdrop-filter:blur(30px) saturate(1.5);transition:transform .25s cubic-bezier(.2,.7,.2,1);will-change:transform}
.g-card::before{content:'';position:absolute;left:12%;right:12%;top:0;height:1px;background:linear-gradient(90deg,transparent,rgba(255,255,255,.85),transparent)}
.spectrum{position:relative;width:104px;height:104px;margin:2px auto 18px;animation:gf 5s ease-in-out infinite}@keyframes gf{0%,100%{transform:translateY(0)}50%{transform:translateY(-6px)}}
.g-orb-glow{position:absolute;inset:-22px;border-radius:50%;background:radial-gradient(circle,rgba(56,189,248,.5),rgba(167,139,250,.25) 50%,transparent 72%);filter:blur(16px)}
.g-orb{position:absolute;inset:14px;border-radius:50%;background:linear-gradient(145deg,rgba(255,255,255,.55),rgba(255,255,255,.12));border:1px solid rgba(255,255,255,.65);box-shadow:inset 0 2px 10px rgba(255,255,255,.5),0 10px 30px rgba(56,189,248,.3);display:flex;align-items:center;justify-content:center;backdrop-filter:blur(6px)}
.g-orb-logo{filter:drop-shadow(0 2px 6px rgba(14,116,144,.4))}
.g-orbit{position:absolute;inset:0;border-radius:50%;border:1px solid rgba(125,211,252,.5);animation:go 4s linear infinite}.g-orbit.o1{transform:rotateX(66deg)}.g-orbit.o2{transform:rotateY(66deg);animation-duration:5.5s;animation-direction:reverse}@keyframes go{to{transform:rotateX(66deg) rotateZ(360deg)}}
.spectrum.is-charging{animation:gc .28s cubic-bezier(.05,.7,.1,1) forwards}@keyframes gc{0%{transform:translateY(0) scale(1)}60%{transform:translateY(-5px) scale(1.03)}100%{transform:translateY(-5px) scale(1.03)}}
.spectrum.is-charging .g-orbit{animation-duration:1.2s}
.spectrum.is-charging~.g-head,.spectrum.is-charging~.g-seg,.spectrum.is-charging~form,.spectrum.is-charging~.g-hint{animation:gcFade .28s ease forwards}@keyframes gcFade{to{opacity:.12;transform:translateY(4px)}}
.g-head{text-align:center;margin-bottom:18px}.g-kicker{font-size:9px;font-weight:800;letter-spacing:2.6px;color:#7dd3fc}.g-head h1{margin-top:9px;font-size:25px;font-weight:750;letter-spacing:.3px;text-shadow:0 2px 20px rgba(56,189,248,.3)}.g-head p{margin-top:7px;color:rgba(234,246,255,.62);font-size:12.5px}
.g-seg{position:relative;display:grid;grid-template-columns:1fr 1fr;padding:4px;margin-bottom:16px;border-radius:13px;background:rgba(255,255,255,.1);border:1px solid rgba(255,255,255,.2)}
.g-seg button{position:relative;z-index:1;height:37px;border-radius:9px;font-size:13px;color:rgba(234,246,255,.6);transition:color .25s}.g-seg button.active{color:#0b2b3d;font-weight:700}
.g-seg-ind{position:absolute;z-index:0;top:4px;left:4px;width:calc(50% - 4px);height:37px;border-radius:9px;background:linear-gradient(135deg,#a5f3fc,#67e8f9);box-shadow:0 6px 18px rgba(34,211,238,.35);transition:transform .32s cubic-bezier(.2,.8,.2,1)}.g-seg-ind.register{transform:translateX(100%)}
.g-field{position:relative;margin-bottom:16px}.g-field input{width:100%;height:56px;padding:22px 46px 6px 16px;border-radius:13px;border:1px solid rgba(255,255,255,.25);background:rgba(255,255,255,.1);color:#fff;font-size:14px;outline:none;transition:border-color .2s,background .2s,box-shadow .2s}
.g-field input::placeholder{color:transparent}.g-field input:focus{border-color:rgba(125,211,252,.85);background:rgba(255,255,255,.16);box-shadow:0 0 0 4px rgba(34,211,238,.16)}
.g-field label{position:absolute;left:16px;top:50%;transform:translateY(-50%);color:rgba(234,246,255,.55);font-size:14px;pointer-events:none;transform-origin:left center;transition:transform .2s,color .2s,top .2s}
.g-field input:focus~label,.g-field.filled label{top:9px;transform:translateY(0) scale(.76);color:#a5f3fc}
.g-eye{position:absolute;right:10px;top:50%;width:34px;height:34px;transform:translateY(-50%);display:flex;align-items:center;justify-content:center;border-radius:9px;color:rgba(234,246,255,.5)}.g-eye:hover{background:rgba(255,255,255,.12);color:#fff}.g-eye svg{width:17px;height:17px}
.g-err{color:#fda4af;font-size:12.5px;margin:-2px 0 12px;animation:gei .3s ease both}@keyframes gei{from{opacity:0;transform:translateX(-6px)}to{opacity:1}}
.g-submit{position:relative;overflow:hidden;width:100%;height:48px;margin-top:4px;border-radius:13px;background:linear-gradient(120deg,#22d3ee,#6366f1 55%,#a855f7);color:#fff;box-shadow:0 12px 30px rgba(34,211,238,.3);display:flex;align-items:center;justify-content:center;gap:9px;transition:transform .18s,box-shadow .18s}
.g-submit span{font-weight:700;letter-spacing:.4px;font-size:14px}.g-submit svg{width:18px;height:18px;transition:transform .2s}
.g-submit::after{content:'';position:absolute;top:0;left:-60%;width:40%;height:100%;background:linear-gradient(100deg,transparent,rgba(255,255,255,.5),transparent);transform:skewX(-20deg);animation:gShine 3.6s ease-in-out infinite;pointer-events:none}@keyframes gShine{0%,60%{left:-60%}88%,100%{left:140%}}
.g-submit:hover:not(:disabled){transform:translateY(-2px);box-shadow:0 16px 38px rgba(34,211,238,.42)}.g-submit:hover svg{transform:translateX(4px)}
.g-hint{margin-top:15px;padding-top:13px;border-top:1px solid rgba(255,255,255,.16);text-align:center;color:rgba(234,246,255,.44);font-size:11px}.g-hint strong{color:rgba(234,246,255,.78)}
.g-foot{padding:0 20px 24px;position:relative;z-index:2;text-align:center;color:rgba(234,246,255,.4);font-size:10px;letter-spacing:1.6px}
@media(max-width:560px){.g-top{padding:20px 22px}.g-tag{display:none}.g-card{padding:22px 22px 20px}.g-head h1{font-size:23px}}
@media(prefers-reduced-motion:reduce){.blob,.spectrum,.g-orbit,.g-submit,.g-submit::after,.g-frame,.g-frame.shake{animation:none!important}.g-card{transition:none}}
</style>
