<script setup lang="ts">
/** 播放队列抽屉：正在播放 / 接下来播放分区，支持拖拽与按钮双通道排序 */
import { computed, ref } from 'vue';
import { useAppStore } from '../stores/app';
import CoverArt from './CoverArt.vue';

const store = useAppStore();
const current = computed(() => store.currentQueueItem);
const upNext = computed(() => store.upNextQueue);
const dragIndex = ref<number | null>(null);

function playAt(i: number) { void store.playQueueAt(store.queueIndex + 1 + i); }
function move(from: number, to: number) { store.moveQueueItem(store.queueIndex + 1 + from, store.queueIndex + 1 + to); }
function remove(i: number) { store.removeQueueAt(store.queueIndex + 1 + i); }

function onDragStart(i: number, e: DragEvent) {
  dragIndex.value = i;
  if (e.dataTransfer) {
    e.dataTransfer.setData('text/plain', String(i));
    e.dataTransfer.effectAllowed = 'move';
  }
}
function onDragOver(e: DragEvent) {
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
}
function onDrop(i: number, e: DragEvent) {
  e.preventDefault();
  const raw = e.dataTransfer?.getData('text/plain');
  const from = raw ? Number(raw) : dragIndex.value;
  if (from !== null && from !== undefined && !Number.isNaN(from)) move(from, i);
  dragIndex.value = null;
}
</script>

<template>
  <div class="queue-mask" @click="store.closeQueue()">
    <aside class="queue-drawer" role="dialog" aria-label="播放队列" @click.stop>
      <div class="qd-head">
        <div class="qd-heading">
          <div class="qd-title">播放队列</div>
          <div class="qd-sub">{{ store.queue.length }} 首歌曲 · 待播 {{ upNext.length }} 首</div>
        </div>
        <button class="qd-close" aria-label="关闭播放队列" @click="store.closeQueue()">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
        </button>
      </div>

      <div class="qd-toolbar">
        <button class="qd-mode" :title="`当前：${store.playModeLabel()}，点击切换播放模式`" @click="store.cyclePlayMode()">
          <!-- 列表循环 -->
          <svg v-if="store.playMode === 'loop-all'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M17 2l4 4-4 4M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4M21 13v2a3 3 0 0 1-3 3H3" />
          </svg>
          <!-- 顺序播放 -->
          <svg v-else-if="store.playMode === 'sequence'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M4 7h13m0 0-3-3m3 3-3 3M20 17H7m0 0 3-3m-3 3 3 3" />
          </svg>
          <!-- 单曲循环 -->
          <svg v-else-if="store.playMode === 'loop-one'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M17 2l4 4-4 4M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4M21 13v2a3 3 0 0 1-3 3H3" /><circle cx="12" cy="12" r="2.5" />
          </svg>
          <!-- 随机播放 -->
          <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M16 3h5v5M4 20 21 3M21 16v5h-5M15 15l6 6M4 4l5 5" />
          </svg>
          <span>{{ store.playModeLabel() }}</span>
        </button>
        <button class="qd-clear" :disabled="!upNext.length" title="只清空待播歌曲，当前播放不受影响" @click="store.clearUpNext()">清空待播</button>
      </div>

      <div class="qd-body">
        <div class="qd-section-label">正在播放</div>
        <div v-if="current" class="qd-row qd-row-current">
          <span class="qd-playing-bars" aria-hidden="true"><i></i><i></i><i></i></span>
          <CoverArt :raw="current.cover" :label="current.title" class="qd-cover" />
          <div class="qd-info">
            <div class="qd-name">{{ current.title }}</div>
            <div class="qd-artist">{{ current.artist || '未知歌手' }}</div>
          </div>
          <span class="qd-current-tag">播放中</span>
        </div>
        <div v-else class="qd-empty">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M4 6h11M4 12h11M4 18h7" /><path d="m17 15 5 3-5 3v-6Z" />
          </svg>
          <div class="qd-empty-title">队列还是空的</div>
          <div class="qd-empty-sub">点「播放全部」，或用歌曲右侧「⋮」菜单加入队列</div>
        </div>

        <template v-if="upNext.length">
          <div class="qd-section-label qd-section-next">接下来播放 <span>{{ upNext.length }}</span></div>
          <div
            v-for="(item, i) in upNext"
            :key="`${item.id}-${i}`"
            class="qd-row qd-row-next"
            :class="{ dragging: dragIndex === i }"
            draggable="true"
            @dragstart="onDragStart(i, $event)"
            @dragover="onDragOver"
            @drop="onDrop(i, $event)"
            @dragend="dragIndex = null"
          >
            <span class="qd-grip" title="拖拽排序" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="currentColor"><circle cx="9" cy="6" r="1.4" /><circle cx="15" cy="6" r="1.4" /><circle cx="9" cy="12" r="1.4" /><circle cx="15" cy="12" r="1.4" /><circle cx="9" cy="18" r="1.4" /><circle cx="15" cy="18" r="1.4" /></svg>
            </span>
            <button class="qd-row-main" :title="`立即播放《${item.title}》`" @click="playAt(i)">
              <CoverArt :raw="item.cover" :label="item.title" class="qd-cover" />
              <span class="qd-info">
                <span class="qd-name">{{ item.title }}</span>
                <span class="qd-artist">{{ item.artist || '未知歌手' }}</span>
              </span>
            </button>
            <span class="qd-dur">{{ item.durationText }}</span>
            <div class="qd-ops">
              <button class="qd-op" title="上移" :disabled="i === 0" @click="move(i, i - 1)">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 15 6-6 6 6" /></svg>
              </button>
              <button class="qd-op" title="下移" :disabled="i === upNext.length - 1" @click="move(i, i + 1)">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
              </button>
              <button class="qd-op qd-op-remove" title="从播放队列移除（不会删除歌曲）" @click="remove(i)">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
              </button>
            </div>
          </div>
        </template>
      </div>

      <div class="qd-foot">拖拽手柄或上下移按钮调整顺序 · 移除只影响本次播放队列，不会删除歌曲</div>
    </aside>
  </div>
</template>
