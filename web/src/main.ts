import { createApp } from 'vue';
import { createPinia } from 'pinia';
import App from './App.vue';
import './styles/app.css';
import { THEMES } from './stores/app-constants';

// 首帧前先落 data-theme（默认朝霞；旧值若为已删除的主题如 mist 也回落到朝霞），避免主题闪烁
const savedTheme = localStorage.getItem('cfm-theme');
document.documentElement.setAttribute(
  'data-theme',
  THEMES.some((t) => t.id === savedTheme) ? (savedTheme as string) : 'dawn',
);

createApp(App).use(createPinia()).mount('#app');
