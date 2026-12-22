<script setup lang="ts">
/**
 * 皮肤④晨曦纸境 Dawn Paper：暖白奶油底 + 柔和渐变光斑 + 纸质噪点 + 大留白 + 珊瑚点缀。
 * 与前三套深色形成强对比。来源：shadcn/Ant Design 浅色表单 + CoodeVerse 自然系。
 */
import { useAuthForm } from '../composables/useAuthForm';
import BrandMark from './BrandMark.vue';

const { store, showPassword, pwdFocused, shaking, onStageMove, onStageLeave, submit } = useAuthForm();
</script>

<template>
  <div class="p-stage" @mousemove="onStageMove" @mouseleave="onStageLeave">
    <div class="p-wash" aria-hidden="true"><span class="w1"></span><span class="w2"></span><span class="w3"></span></div>
    <div class="p-grain" aria-hidden="true"></div>

    <header class="p-top">
      <div class="p-brand"><span class="p-badge"><BrandMark :size="23" /></span><strong>CF Music</strong></div>
      <span class="p-tag">你的私人音乐角落</span>
    </header>

    <main class="p-shell">
      <div class="p-frame" :class="{ shake: shaking }">
        <div class="p-intro">
          <div class="spectrum" :class="{ 'is-charging': store.warpStage === 'charging' }" aria-hidden="true">
            <span class="p-ring"></span>
            <span class="p-orb"><BrandMark :size="40" /></span>
          </div>
          <h1>{{ store.authMode === 'login' ? '早上好，欢迎回来' : '从这一刻开始收藏' }}</h1>
          <p>{{ store.authMode === 'login' ? '音乐在等你，慢慢坐下听一首吧' : '创建账号，让喜欢的旋律有个家' }}</p>
        </div>

        <div class="p-card">
          <div class="p-seg" role="tablist" aria-label="登录或注册">
            <span class="p-seg-ind" :class="store.authMode" aria-hidden="true"></span>
            <button type="button" role="tab" :aria-selected="store.authMode === 'login'" :class="{ active: store.authMode === 'login' }" @click="store.authMode = 'login'">登录</button>
            <button type="button" role="tab" :aria-selected="store.authMode === 'register'" :class="{ active: store.authMode === 'register' }" @click="store.authMode = 'register'">注册</button>
          </div>

          <form @submit.prevent="submit">
            <div class="p-field" :class="{ focus: pwdFocused }">
              <label for="p-user">用户名</label>
              <input id="p-user" v-model="store.authForm.username" name="username" autocomplete="username" autocapitalize="off" spellcheck="false" placeholder="输入你的用户名" required>
            </div>
            <div class="p-field" :class="{ focus: pwdFocused }">
              <label for="p-pwd">密码</label>
              <div class="p-pwd-row">
                <input id="p-pwd" v-model="store.authForm.password" :type="showPassword ? 'text' : 'password'" name="password" :autocomplete="store.authMode === 'login' ? 'current-password' : 'new-password'" placeholder="输入密码" required
                  @focus="pwdFocused = true" @blur="pwdFocused = false">
                <button type="button" class="p-eye" :aria-label="showPassword ? '隐藏密码' : '显示密码'" @click="showPassword = !showPassword">
                  <svg v-if="showPassword" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M3 3l18 18M10.6 10.6a2 2 0 0 0 2.8 2.8"/></svg>
                  <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M2.5 12C3.5 9.2 7 5 12 5s8.5 4.2 9.5 7c-1 2.8-4.5 7-9.5 7s-8.5-4.2-9.5-7Z"/><circle cx="12" cy="12" r="2.6"/></svg>
                </button>
              </div>
            </div>
            <div v-if="store.authError" class="p-err" role="alert">{{ store.authError }}</div>
            <button type="submit" class="p-submit" :disabled="store.authLoading">
              {{ store.authLoading ? '请稍候…' : (store.authMode === 'login' ? '进入我的音乐' : '创建账号') }}
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M5 12h13M13 6l6 6-6 6"/></svg>
            </button>
          </form>

          <!-- 仅当管理员口令仍是默认值时后端才下发 demoHint -->
          <div v-if="store.demoHint" class="p-foot-note">演示账号 <strong>{{ store.demoHint.username }}</strong> / <strong>{{ store.demoHint.password }}</strong></div>
        </div>
        <p class="p-signoff">Shared Library · Made for quiet listening</p>
      </div>
    </main>
  </div>
</template>

<style scoped>
.p-stage{position:relative;min-height:100vh;display:flex;flex-direction:column;overflow:hidden;isolation:isolate;color:#4a4038;background:linear-gradient(155deg,#fdf9f2 0%,#f6efe4 52%,#faf4ec 100%);font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif}
.p-wash{position:absolute;inset:0;z-index:-1;overflow:hidden}.p-wash span{position:absolute;border-radius:50%;filter:blur(80px);will-change:transform}
.w1{width:46vw;height:46vw;top:-16vw;left:-10vw;background:radial-gradient(circle,rgba(251,191,150,.42),transparent 68%);animation:pw1 24s ease-in-out infinite}
.w2{width:40vw;height:40vw;bottom:-14vw;right:-8vw;background:radial-gradient(circle,rgba(168,198,178,.4),transparent 68%);animation:pw2 28s ease-in-out infinite}
.w3{width:32vw;height:32vw;top:26%;right:12%;background:radial-gradient(circle,rgba(214,188,224,.3),transparent 70%);animation:pw3 32s ease-in-out infinite}
@keyframes pw1{0%,100%{transform:translate(0,0) scale(1)}50%{transform:translate(7vw,5vh) scale(1.1)}}
@keyframes pw2{0%,100%{transform:translate(0,0)}50%{transform:translate(-6vw,-7vh)}}
@keyframes pw3{0%,100%{transform:translate(0,0)}50%{transform:translate(-5vw,8vh)}}
.p-grain{position:absolute;inset:0;z-index:-1;pointer-events:none;opacity:.4;background-image:url("data:image/svg+xml,%3Csvg viewBox='0 0 200 200' xmlns='http://www.w3.org/2000/svg'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.8' numOctaves='4' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)' opacity='.06'/%3E%3C/svg%3E")}
.p-top{display:flex;align-items:center;justify-content:space-between;padding:26px 42px;position:relative;z-index:2}
.p-brand{display:flex;align-items:center;gap:11px}.p-badge{width:42px;height:42px;display:inline-flex;align-items:center;justify-content:center;border-radius:14px;background:#fff;border:1px solid rgba(190,160,130,.2);box-shadow:0 6px 18px rgba(160,120,90,.1)}
.p-brand strong{font-size:16px;font-weight:700;letter-spacing:.4px;color:#5a4c3f}
.p-tag{font-size:12px;color:#9b8a78;letter-spacing:1px}
.p-shell{flex:1;display:flex;align-items:center;justify-content:center;padding:10px 20px 30px;position:relative;z-index:2}
.p-frame{width:100%;max-width:400px;animation:pi .85s cubic-bezier(.2,.75,.2,1) both}@keyframes pi{from{opacity:0;transform:translateY(24px)}to{opacity:1;transform:none}}
.p-frame.shake{animation:ps .5s cubic-bezier(.36,.07,.19,.97)}@keyframes ps{10%,90%{transform:translateX(-2px)}20%,80%{transform:translateX(4px)}30%,50%,70%{transform:translateX(-7px)}40%,60%{transform:translateX(7px)}}
.p-intro{text-align:center;margin-bottom:22px}
.spectrum{position:relative;width:88px;height:88px;margin:0 auto 14px;animation:pf 5s ease-in-out infinite}@keyframes pf{0%,100%{transform:translateY(0)}50%{transform:translateY(-5px)}}
.p-ring{position:absolute;inset:-6px;border-radius:50%;border:1px solid rgba(224,160,120,.4);animation:pr 7s linear infinite}@keyframes pr{to{transform:rotate(360deg)}}
.p-orb{position:absolute;inset:0;border-radius:50%;background:linear-gradient(145deg,#fff,#f4e9dc);box-shadow:0 12px 30px rgba(180,130,90,.18),inset 0 2px 6px #fff,inset 0 -2px 6px rgba(180,130,90,.08);display:flex;align-items:center;justify-content:center}
.p-intro h1{font-size:25px;font-weight:700;color:#4a3c30;letter-spacing:.5px}.p-intro p{margin-top:8px;font-size:12.5px;color:#9b8a78}
.spectrum.is-charging{animation:pc .28s cubic-bezier(.05,.7,.1,1) forwards}@keyframes pc{0%{transform:translateY(0) scale(1)}60%{transform:translateY(-2px) scale(1.02)}100%{transform:translateY(-2px) scale(1.02)}}
.spectrum.is-charging~h1,.spectrum.is-charging~p{animation:pFade .28s ease forwards}@keyframes pFade{to{opacity:.12}}
.p-card{padding:24px 28px 22px;border-radius:22px;background:rgba(255,255,255,.78);border:1px solid rgba(255,255,255,.9);box-shadow:0 24px 60px rgba(150,110,80,.12),0 3px 10px rgba(150,110,80,.06),inset 0 1px 0 #fff;backdrop-filter:blur(14px)}
.p-seg{position:relative;display:grid;grid-template-columns:1fr 1fr;padding:4px;margin-bottom:20px;border-radius:12px;background:#f3ece2}
.p-seg button{position:relative;z-index:1;height:36px;border-radius:9px;font-size:13px;color:#a08e7c;transition:color .25s}.p-seg button.active{color:#fff;font-weight:700}
.p-seg-ind{position:absolute;z-index:0;top:4px;left:4px;width:calc(50% - 4px);height:36px;border-radius:9px;background:linear-gradient(135deg,#efa07c,#e07a5f);box-shadow:0 5px 14px rgba(224,122,95,.3);transition:transform .32s cubic-bezier(.2,.8,.2,1)}.p-seg-ind.register{transform:translateX(100%)}
.p-field{margin-bottom:15px}.p-field label{display:block;font-size:11px;font-weight:600;color:#9b8a78;margin-bottom:6px;letter-spacing:.5px}
.p-field input{width:100%;height:46px;padding:0 14px;border-radius:11px;border:1px solid #e8ded2;background:#fff;color:#4a4038;font-size:13px;outline:none;transition:border-color .2s,box-shadow .2s}
.p-field input::placeholder{color:#c4b6a6}.p-field input:focus{border-color:#e8a286;box-shadow:0 0 0 4px rgba(232,162,134,.14)}
.p-pwd-row{position:relative}.p-pwd-row input{padding-right:48px}
.p-eye{position:absolute;right:6px;top:50%;width:34px;height:34px;transform:translateY(-50%);display:flex;align-items:center;justify-content:center;border-radius:8px;color:#b5a392}.p-eye:hover{background:#f7f0e7;color:#e07a5f}.p-eye svg{width:16px;height:16px}
.p-err{color:#d96060;font-size:12px;margin:-4px 0 12px;animation:pei .3s ease both}@keyframes pei{from{opacity:0;transform:translateY(-4px)}to{opacity:1}}
.p-submit{position:relative;overflow:hidden;width:100%;height:48px;margin-top:4px;border-radius:12px;background:linear-gradient(120deg,#f0a47f,#e07a5f);color:#fff;font-size:14px;font-weight:700;letter-spacing:.5px;box-shadow:0 12px 26px rgba(224,122,95,.28);display:flex;align-items:center;justify-content:center;gap:9px;transition:transform .18s,box-shadow .18s}
.p-submit svg{width:18px;height:18px;transition:transform .2s}.p-submit::after{content:'';position:absolute;top:0;left:-60%;width:40%;height:100%;background:linear-gradient(100deg,transparent,rgba(255,255,255,.4),transparent);transform:skewX(-20deg);animation:pShine 4s ease-in-out infinite;pointer-events:none}@keyframes pShine{0%,60%{left:-60%}88%,100%{left:140%}}
.p-submit:hover:not(:disabled){transform:translateY(-2px);box-shadow:0 16px 32px rgba(224,122,95,.36)}.p-submit:hover svg{transform:translateX(4px)}
.p-foot-note{margin-top:18px;padding-top:14px;border-top:1px solid #f0e8de;text-align:center;color:#b5a392;font-size:11px}.p-foot-note strong{color:#8a7765}
.p-signoff{margin-top:18px;text-align:center;color:#b8a896;font-size:10px;letter-spacing:1px}
@media(max-width:560px){.p-top{padding:20px 22px}.p-tag{display:none}.p-card{padding:22px 22px 20px}.p-intro h1{font-size:22px}}
@media(prefers-reduced-motion:reduce){.p-wash span,.spectrum,.p-ring,.p-submit,.p-submit::after,.p-frame,.p-frame.shake{animation:none!important}}
</style>
