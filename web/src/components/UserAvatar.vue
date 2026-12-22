<script setup lang="ts">
/** 用户头像：显示随机 SVG / 已上传图片；点击可本地选图 → 居中裁成 256×256 PNG 上传 */
import { computed, ref } from 'vue';
import { useAppStore } from '../stores/app';
import { api } from '../api';

const props = defineProps<{ uploadable?: boolean }>();
const store = useAppStore();
const fileEl = ref<HTMLInputElement | null>(null);
const busy = ref(false);
const src = computed(() => store.me?.avatar || '');

function pick() {
  if (!props.uploadable || busy.value) return;
  fileEl.value?.click();
}

/** 居中裁正方形并缩到 size×size（png 保留透明，控制在几百 KB 内） */
function squareDataUrl(file: File, size: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const s = Math.min(img.naturalWidth, img.naturalHeight);
        const sx = (img.naturalWidth - s) / 2;
        const sy = (img.naturalHeight - s) / 2;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('no canvas');
        ctx.drawImage(img, sx, sy, s, s, 0, 0, size, size);
        resolve(canvas.toDataURL('image/png'));
      } catch (err) {
        reject(err);
      } finally {
        URL.revokeObjectURL(url);
      }
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('bad image')); };
    img.src = url;
  });
}

async function onFile(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  if (!file.type.startsWith('image/')) { store.showToast('请选择图片文件'); return; }
  if (file.size > 12 * 1024 * 1024) { store.showToast('图片太大（最大 12MB）'); return; }
  busy.value = true;
  try {
    const dataUrl = await squareDataUrl(file, 256);
    const r = await api<{ url: string }>('/api/avatar', {
      method: 'POST',
      body: JSON.stringify({ dataUrl }),
    });
    if (!r.ok || !r.data?.url) { store.showToast(r.error || '头像上传失败'); return; }
    if (store.me) store.me.avatar = r.data.url;
    store.showToast('头像已更新');
  } catch {
    store.showToast('图片处理失败，请换一张试试');
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <button
    type="button"
    class="avatar user-avatar"
    :class="{ 'is-busy': busy, 'is-static': !uploadable }"
    :disabled="!uploadable || busy"
    :title="uploadable ? '点击更换头像' : undefined"
    :aria-label="uploadable ? '更换头像' : undefined"
    @click="pick"
  >
    <img v-if="src" :src="src" alt="" draggable="false" />
    <span v-if="uploadable" class="user-avatar-cam" aria-hidden="true">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M4 8.5A2.5 2.5 0 0 1 6.5 6h1.2l1-1.5h6.6l1 1.5h1.2A2.5 2.5 0 0 1 20 8.5v8A2.5 2.5 0 0 1 17.5 19h-11A2.5 2.5 0 0 1 4 16.5z"/>
        <circle cx="12" cy="12.5" r="3.2"/>
      </svg>
    </span>
    <input v-if="uploadable" ref="fileEl" type="file" accept="image/*" hidden @change="onFile" />
  </button>
</template>
