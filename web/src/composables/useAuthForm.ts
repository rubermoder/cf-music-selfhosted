/**
 * 登录表单共享交互逻辑：4 套皮肤共用，皮肤只负责视觉与动画。
 * 集中管理：密码显隐、输入框聚焦态、错误抖动、卡片 3D 倾斜、输密码私密锁态、提交。
 * 视觉皮肤各自读取这些状态套用不同样式，避免四份重复逻辑。
 */
import { ref, computed, watch } from 'vue';
import { useAppStore } from '../stores/app';

export function useAuthForm() {
  const store = useAppStore();
  const showPassword = ref(false);
  const pwdFocused = ref(false);
  const mouse = ref({ x: 0, y: 0 });
  const shaking = ref(false);

  // 卡片 3D 倾斜：与入场/抖动动画分层，互不覆盖 transform
  const cardStyle = computed(() => ({
    transform: `perspective(1100px) rotateX(${(-mouse.value.y * 4.5).toFixed(2)}deg) rotateY(${(mouse.value.x * 6).toFixed(2)}deg)`,
  }));

  // 输入密码（且未显示明文）时进入「私密保护」态
  const protectedMode = computed(
    () => pwdFocused.value && !showPassword.value && store.authForm.password.length > 0,
  );

  function onStageMove(e: MouseEvent) {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    mouse.value = {
      x: Math.max(-1, Math.min(1, ((e.clientX - r.left) / r.width) * 2 - 1)),
      y: Math.max(-1, Math.min(1, ((e.clientY - r.top) / r.height) * 2 - 1)),
    };
  }
  function onStageLeave() {
    mouse.value = { x: 0, y: 0 };
  }

  // 登录失败抖动一次（借鉴 vue-login 的 error shake），用 rAF 重置保证连续错误也能重放
  let shakeTimer = 0;
  watch(
    () => store.authError,
    (v) => {
      if (!v) return;
      shaking.value = false;
      requestAnimationFrame(() => { shaking.value = true; });
      window.clearTimeout(shakeTimer);
      shakeTimer = window.setTimeout(() => { shaking.value = false; }, 520);
    },
  );

  function submit() { store.doAuth(); }

  return {
    store,
    showPassword, pwdFocused, mouse, shaking,
    cardStyle, protectedMode,
    onStageMove, onStageLeave, submit,
  };
}
