<script setup lang="ts">
/**
 * 首次登录强制改密页：
 * 未配置 CFM_ADMIN_PASS 时创建的管理员仍在使用内置默认口令，后端对其业务接口一律返回 403
 * （code=PASSWORD_CHANGE_REQUIRED），前端在改密前只展示本页。
 * 改密成功 → store.changePassword 清除标记并加载用户数据 → App 自动切回主界面。
 */
import { ref, computed } from 'vue';
import { useAppStore } from '../stores/app';

const store = useAppStore();
const currentPassword = ref('');
const newPassword = ref('');
const confirmPassword = ref('');
const submitting = ref(false);
const error = ref('');

const canSubmit = computed(() =>
  currentPassword.value.length > 0 && newPassword.value.length >= 6 && confirmPassword.value.length > 0);

async function submit() {
  if (submitting.value) return;
  error.value = '';
  if (newPassword.value.length < 6) { error.value = '新密码至少 6 位'; return; }
  if (newPassword.value !== confirmPassword.value) { error.value = '两次输入的新密码不一致'; return; }
  if (newPassword.value === currentPassword.value) { error.value = '新密码不能与当前密码相同'; return; }
  submitting.value = true;
  const r = await store.changePassword(currentPassword.value, newPassword.value);
  submitting.value = false;
  if (!r.ok) error.value = r.error || '修改失败，请重试';
}

async function logout() {
  await store.logout();
}
</script>

<template>
  <div class="force-pass">
    <form class="force-pass-card" @submit.prevent="submit">
      <div class="fp-kicker">CF Music</div>
      <h1 class="fp-title">首次登录，请修改默认密码</h1>
      <p class="fp-desc">
        账号 <strong>{{ store.me?.username }}</strong> 仍在使用内置默认密码。为保障曲库与账号安全，请先设置新密码后再继续使用。
      </p>
      <label class="fp-field">
        <span>当前密码</span>
        <input
          v-model="currentPassword"
          type="password"
          autocomplete="current-password"
          placeholder="输入当前使用的密码（默认密码）"
        />
      </label>
      <label class="fp-field">
        <span>新密码</span>
        <input
          v-model="newPassword"
          type="password"
          autocomplete="new-password"
          placeholder="至少 6 位，不能与当前密码相同"
        />
      </label>
      <label class="fp-field">
        <span>确认新密码</span>
        <input
          v-model="confirmPassword"
          type="password"
          autocomplete="new-password"
          placeholder="再次输入新密码"
        />
      </label>
      <p v-if="error" class="fp-error" role="alert">{{ error }}</p>
      <button class="fp-submit" type="submit" :disabled="submitting || !canSubmit">
        {{ submitting ? '正在保存…' : '保存新密码并进入' }}
      </button>
      <button class="fp-logout" type="button" @click="logout">退出登录</button>
    </form>
  </div>
</template>

<style scoped>
.force-pass {
  min-height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px 16px;
  background: var(--bg);
  color: var(--text);
}
.force-pass-card {
  width: min(420px, 100%);
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 30px 28px 24px;
  background: var(--card);
  border: 1px solid var(--border);
  border-radius: 18px;
  box-shadow: var(--shadow);
}
.fp-kicker {
  font-size: 12px;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--text-sub);
}
.fp-title {
  margin: 0;
  font-size: 22px;
  line-height: 1.3;
  font-weight: 700;
}
.fp-desc {
  margin: 0 0 4px;
  font-size: 13.5px;
  line-height: 1.65;
  color: var(--text-soft);
}
.fp-desc strong { color: var(--text); }
.fp-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 13px;
  color: var(--text-soft);
}
.fp-field input {
  width: 100%;
  box-sizing: border-box;
  height: 44px;
  padding: 0 12px;
  font-size: 14px;
  color: var(--text);
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--control-radius);
  outline: none;
  transition: border-color 0.16s ease, box-shadow 0.16s ease;
}
.fp-field input:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-soft);
}
.fp-error {
  margin: 0;
  font-size: 13px;
  color: var(--red);
}
.fp-submit {
  height: var(--action-h);
  border: none;
  border-radius: var(--control-radius);
  background: var(--accent);
  color: var(--on-accent);
  font-size: 15px;
  font-weight: 600;
  cursor: pointer;
  transition: filter 0.16s ease, opacity 0.16s ease;
}
.fp-submit:hover:not(:disabled) { filter: brightness(1.06); }
.fp-submit:disabled { opacity: 0.55; cursor: not-allowed; }
.fp-logout {
  height: 36px;
  border: none;
  background: transparent;
  color: var(--text-sub);
  font-size: 13px;
  cursor: pointer;
}
.fp-logout:hover { color: var(--text); }
@media (max-width: 420px) {
  .force-pass-card { padding: 24px 18px 18px; }
  .fp-title { font-size: 20px; }
}
</style>
