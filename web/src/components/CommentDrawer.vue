<script setup lang="ts">
/** 评论抽屉：评论由后端按同歌多来源自动降级获取，无需展示来源平台 */
import { onMounted, onUnmounted } from 'vue';
import { useAppStore } from '../stores/app';
import { coverUrl } from '../api';
import { formatCount } from '../format';
import type { CommentItem } from '../types';

const store = useAppStore();

/** 评论发布日期：yyyy-MM-dd（与歌词时间轴的 fmtTime 不是一回事，名字分开避免混淆） */
function fmtDate(t: number): string {
  if (!t) return '';
  const d = new Date(t);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function avatarUrl(c: CommentItem): string {
  return c.avatar ? coverUrl(c.avatar, 'avatar') : '';
}
/** 抽屉按 Esc 关闭（mask 是 div，不聚焦时收不到 keydown，所以挂全局监听） */
function onGlobalKey(e: KeyboardEvent) {
  if (e.key === 'Escape') store.closeComments();
}
onMounted(() => window.addEventListener('keydown', onGlobalKey));
onUnmounted(() => window.removeEventListener('keydown', onGlobalKey));
</script>

<template>
  <div class="comment-mask" @click="store.closeComments()">
    <aside class="comment-drawer" @click.stop>
      <div class="cd-head">
        <div class="cd-title">评论 <span v-if="store.comments?.total" class="cd-count">({{ formatCount(store.comments.total) }})</span></div>
        <button class="cd-close" title="关闭" aria-label="关闭评论" @click="store.closeComments()">✕</button>
      </div>
      <div class="cd-list">
        <div v-if="store.commentLoading && !store.comments" class="cd-empty">评论加载中…</div>
        <template v-else-if="store.comments">
          <div v-if="store.comments.note" class="cd-note">{{ store.comments.note }}</div>

          <div v-if="store.comments.hot.length" class="cd-section-label">精彩评论</div>
          <div v-for="c in store.comments.hot" :key="'h' + c.id" class="cd-item">
            <img v-if="c.avatar" class="cd-avatar" :src="avatarUrl(c)" :alt="c.nickname" @error="($event.target as HTMLImageElement).style.visibility='hidden'">
            <div v-else class="cd-avatar cd-avatar-ph">♫</div>
            <div class="cd-content">
              <div class="cd-user">{{ c.nickname }}</div>
              <div class="cd-text">{{ c.content }}</div>
              <div v-if="c.reply" class="cd-reply">回复 {{ c.reply.nickname }}：{{ c.reply.content }}</div>
              <div class="cd-foot">
                <span class="cd-time">{{ fmtDate(c.time) }}</span>
                <span class="cd-liked">♡ {{ formatCount(c.liked) || '0' }}</span>
              </div>
            </div>
          </div>

          <div v-if="store.comments.comments.length" class="cd-section-label">最新评论</div>
          <div v-for="c in store.comments.comments" :key="'c' + c.id" class="cd-item">
            <img v-if="c.avatar" class="cd-avatar" :src="avatarUrl(c)" :alt="c.nickname" @error="($event.target as HTMLImageElement).style.visibility='hidden'">
            <div v-else class="cd-avatar cd-avatar-ph">♫</div>
            <div class="cd-content">
              <div class="cd-user">{{ c.nickname }}</div>
              <div class="cd-text">{{ c.content }}</div>
              <div v-if="c.reply" class="cd-reply">回复 {{ c.reply.nickname }}：{{ c.reply.content }}</div>
              <div class="cd-foot">
                <span class="cd-time">{{ fmtDate(c.time) }}</span>
                <span class="cd-liked">♡ {{ formatCount(c.liked) || '0' }}</span>
              </div>
            </div>
          </div>

          <button v-if="store.comments.comments.length >= 20 && store.comments.total > store.comments.comments.length" class="cd-more" :disabled="store.commentLoading" @click="store.loadComments(store.commentPage + 1)">
            {{ store.commentLoading ? '加载中…' : '加载更多评论' }}
          </button>
        </template>
      </div>
    </aside>
  </div>
</template>
