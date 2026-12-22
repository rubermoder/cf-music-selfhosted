<script setup lang="ts">
/** 汽水音乐风格分列表格：# / 歌曲 / 歌手 / 专辑 / 时长 / 操作 */
import { computed, ref, withDefaults } from 'vue';
import { useAppStore } from '../stores/app';
import { qualityLabel } from '../api';
import { fmtTime } from '../lyrics';
import type { Song } from '../types';

const props = withDefaults(defineProps<{
  songs: Song[];
  /** 默认展示条数，超出部分折叠 */
  limit?: number;
  showHeader?: boolean;
  /** 本地曲库详情：播放直接走已入库文件，歌手/专辑也走本地详情 */
  libraryMode?: boolean;
}>(), {
  limit: 0,
  showHeader: true,
  libraryMode: false,
});

const store = useAppStore();
const expanded = ref(false);
const visible = computed(() => (props.limit && !expanded.value ? props.songs.slice(0, props.limit) : props.songs));
const hiddenCount = computed(() => Math.max(0, props.songs.length - (props.limit || props.songs.length)));

/**
 * 收藏键必须与「红心是否点亮」用同一套推导：都取当前激活音源的 platform:songId。
 * 旧实现 isLiked 看激活音源、toggleLike 看 song.key（=首个音源），用户切过音源后
 * 会出现「红心是亮的但点取消收藏删的是另一个 key」的错位。
 */
function likeKey(song: Song): string {
  const src = song.sources?.[song._active || 0];
  if (src?.platform && src.songId) return `${src.platform}:${src.songId}`;
  return song.key || '';
}

function isLiked(song: Song): boolean {
  const key = likeKey(song);
  return !!key && store.isFavorite(key);
}

/** B站多P合集（>1 个分P）才显示「选集」入口；单P视频按普通歌曲直接播放/下载 */
function isBiliMulti(song: Song): boolean {
  return (song.biliVideos || 0) > 1;
}

/** 同曲多格式角标：兼容旧字段（≥2 种格式的挂载归并条目） */
function formatsOf(song: Song): string[] {
  return song.formats && song.formats.length > 1 ? song.formats : [];
}

/** 下载来源平台 → 彩色角标文字（参考歌单封面平台角标） */
const PLATFORM_MARK: Record<string, string> = {
  wy: '网', tx: 'Q', kg: '酷', kw: '酷我', mg: '咪咕', bili: '哔', qs: '汽',
};
/** 是否 NAS 本地曲目（有 localInfo.local）——纯在线曲目不打任何本地角标 */
function isLocalSong(song: Song): boolean {
  return song.localInfo?.local === true;
}
/** 下载来源角标文字；kind 为 download/both 时才有 */
function downloadMark(song: Song): string {
  const p = song.localInfo?.downloadPlatform;
  return p ? (PLATFORM_MARK[p] || p.slice(0, 2).toUpperCase()) : '';
}
/** 是否显示「挂」角标：kind 为 mount/both，多目录仍只显一个 */
function showMountMark(song: Song): boolean {
  const k = song.localInfo?.kind;
  return k === 'mount' || k === 'both';
}
/** 本地曲目的全部实际格式：localInfo.formats 优先，兼容旧 formats 字段 */
function localFormats(song: Song): string[] {
  const li = song.localInfo?.formats;
  if (li?.length) return li;
  return formatsOf(song);
}
/** 角标悬浮说明 */
function localBadgeTitle(song: Song): string {
  const li = song.localInfo;
  if (!li) return '';
  const bits = ['此曲在 NAS 本地'];
  if (li.downloadPlatform) bits.push(`下载自 ${li.downloadPlatform.toUpperCase()}`);
  if (li.mountCount > 0) bits.push(`挂载目录 ${li.mountCount} 个`);
  if (li.formats?.length) bits.push(`格式 ${li.formats.map((f) => f.toUpperCase()).join(' / ')}`);
  return bits.join(' · ');
}
/** 格式角标展示文字：flac24 → 24BIT，其余大写 */
function formatMark(f: string): string {
  return f === 'flac24' ? '24BIT' : String(f).toUpperCase();
}

/** 歌手/专辑跳转：多歌手按常见分隔符拆开逐个可点，占位名不可点 */
const ARTIST_SPLIT = /\s*(?:\/|、|,|，|&|＆|;|；|\||\+|＋|\bfeat\.?|\bft\.?|\bwith\b|\bvs\.?)\s*/i;
const ARTIST_PLACEHOLDER = new Set(['网络歌手', '群星', '各种艺人', '未知歌手', '未知', '佚名', 'unknown', 'various artists', '—', '-']);
const ALBUM_PLACEHOLDER = new Set(['未知专辑', '无专辑', '单曲', '—', '-']);
const normMeta = (s: string) => String(s || '').trim().toLowerCase();
/** 兜底显示：纯分隔符/空白脏值不直接呈现为「/ / /」，改显示占位符 */
function plainMeta(raw: string, fallback = '—'): string {
  const v = String(raw || '').trim();
  return v && !/^[\s/、,，|&]+$/.test(v) ? v : fallback;
}

/** 歌手列溢出阈值：超过 2 位折叠为「前 2 位 + 等 N 位」，避免几十个 flex 子项被压成一排斜杠 */
const MAX_VISIBLE_ARTISTS = 2;

/** 拆出真实歌手名；「网络歌手」这类占位名直接过滤掉，不给出跳转入口 */
function artistLinks(raw: string): string[] {
  return String(raw || '').split(ARTIST_SPLIT)
    .map((s) => s.trim())
    .filter((s) => s && !ARTIST_PLACEHOLDER.has(normMeta(s)));
}

/** 行内默认展示的歌手（前 N 位）；合唱曲目超量时避免撑爆列宽 */
function visibleArtists(raw: string): string[] {
  return artistLinks(raw).slice(0, MAX_VISIBLE_ARTISTS);
}

/** 被折叠的歌手数；浮层「+N」用它标注，0 表示不需要折叠 */
function hiddenArtistCount(raw: string): number {
  return Math.max(0, artistLinks(raw).length - MAX_VISIBLE_ARTISTS);
}

/** 无专辑 / 占位专辑 / 专辑名与歌名相同（单曲）都不做跳转 */
function canOpenAlbum(song: Song): boolean {
  const album = String(song.album || '').trim();
  return !!album && !ALBUM_PLACEHOLDER.has(normMeta(album)) && normMeta(album) !== normMeta(song.title);
}

function play(song: Song) {
  // 传当前列表作为队列上下文：点其中一首即可续播整张列表
  if (props.libraryMode) store.playLibrarySong(song as any, false, props.songs as any[]);
  else store.playSong(song, { context: props.songs });
}

/**
 * 移动端（compact breakpoint）整行单击播放；桌面保留双击，避免误触。
 * 行内按钮/链接/浮层的点击不算「点行」，防止收藏、下载、切音源时误播。
 */
function onRowClick(song: Song, e: MouseEvent) {
  if (!window.matchMedia('(max-width: 680px)').matches) return;
  const el = e.target as HTMLElement | null;
  if (el?.closest('button, a, .popover')) return;
  play(song);
}

/** 当前正在播放的行（用于移动端高亮反馈，桌面样式不受影响） */
function isCurrent(song: Song): boolean {
  const key = song.key || song.libraryKey;
  return !!key && (store.playing as any)?.key === key;
}

function toggleLike(song: Song) {
  const key = likeKey(song);
  if (key && store.isFavorite(key)) store.unfavorite(key);
  else if (props.libraryMode) store.favorite(song as any);
  else store.favoriteSearchSong(song);
}

function openArtist(name: string) {
  store.openArtist(name, props.libraryMode ? { local: true } : {});
}

function openAlbum(song: Song) {
  store.openAlbum({
    name: song.album,
    artist: artistLinks(song.artist)[0] || '',
    platform: song.platform,
    local: props.libraryMode,
  });
}
</script>

<template>
  <div class="song-table">
    <div v-if="showHeader" class="table-head">
      <span class="col-index">#</span>
      <span class="col-song">歌曲</span>
      <span class="col-artist">歌手</span>
      <span class="col-album">专辑</span>
      <span class="col-duration">时长</span>
      <span class="col-actions"></span>
    </div>

    <div
      v-for="(song, idx) in visible"
      :key="song.id"
      class="table-row"
      :class="{ 'is-current': isCurrent(song) }"
      @click="onRowClick(song, $event)"
      @dblclick="play(song)"
    >
      <span class="col-index">
        <span class="row-num">{{ String(idx + 1).padStart(2, '0') }}</span>
        <button
          class="like-btn"
          :class="{ liked: isLiked(song) }"
          :title="isLiked(song) ? '取消收藏' : '收藏'"
          @click="toggleLike(song)"
        >{{ isLiked(song) ? '♥' : '♡' }}</button>
      </span>

      <div class="col-song">
        <div class="song-name-line">
          <span class="song-name" :title="song.title">{{ song.title }}</span>
          <span v-if="song.versionLabel" class="version-tag" :class="'v-' + (song.versionType || 'other')">{{ song.versionLabel }}</span>
          <span v-else-if="song.version" class="version-tag">{{ song.version }}</span>
        </div>
        <!-- 音源行：本地曲目=下载来源角标 + NAS 图标 + 格式角标（有角标即 local，不再单列 local 主标签）；纯在线=平台名，不打格式角标 -->
        <div class="source-line">
          <template v-if="isLocalSong(song)">
            <span v-if="downloadMark(song)" class="plat-mark" :class="'pm-' + song.localInfo!.downloadPlatform" :title="`下载自 ${song.localInfo!.downloadPlatform}`">{{ downloadMark(song) }}</span>
            <span v-if="showMountMark(song)" class="mount-mark" :title="`来自 NAS 挂载目录（${song.localInfo!.mountCount} 个）`">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <rect x="2.5" y="5" width="19" height="14" rx="2.2" fill="none" stroke="currentColor" stroke-width="1.8"/>
                <circle cx="6.6" cy="10" r="1.25" fill="currentColor"/>
                <circle cx="6.6" cy="15" r="1.25" fill="currentColor"/>
                <path d="M10.5 10h7M10.5 15h7" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>
              </svg>
            </span>
            <span v-if="localFormats(song).length" class="format-tags" :title="localBadgeTitle(song)">
              <span v-for="(f, fi) in localFormats(song)" :key="f" class="format-tag" :class="['fmt-' + f, { 'is-best': fi === 0 }]">{{ formatMark(f) }}</span>
            </span>
          </template>
          <span v-else class="source-tag">{{ store.activeSource(song).platformName || '—' }}</span>
          <div class="source-wrap">
            <button v-if="song.sources?.length > 1" class="source-count" @click="store.toggleSourceMenu(song)">
              {{ song.sources.length }} 个音源 ▾
            </button>
            <div v-if="store.sourceMenuId === song.id" class="popover source-popover" @click.stop>
              <div class="popover-head">切换音源</div>
              <button
                v-for="(src, si) in song.sources"
                :key="src.platform + ':' + src.songId"
                class="popover-item"
                :class="{ selected: (song._active || 0) === si }"
                @click="store.selectSource(song, si)"
              >
                <span class="pi-name">{{ src.platformName }}</span>
                <span class="pi-sub">{{ src.qualities?.slice(0, 3).join(' / ') }}</span>
              </button>
            </div>
          </div>
          <!-- B站多P合集：轻量「选集」入口，行内浮层列出分P；单P视频不显示 -->
          <div v-if="isBiliMulti(song)" class="bili-parts-wrap">
            <button class="bili-parts-toggle" @click="store.toggleBiliPartsMenu(song)">
              {{ song.biliVideos }} P 选集 ▾
            </button>
            <div v-if="store.biliPartsMenuId === song.id" class="popover bili-parts-popover" @click.stop>
              <div class="popover-head">选分P · 共 {{ song.biliVideos }} P</div>
              <div v-if="store.biliPartsLoading" class="bp-empty">加载中…</div>
              <button
                v-for="p in (store.biliDetail?.pages || [])"
                :key="p.cid"
                class="popover-item bp-item"
                @click="store.playBiliPart(p.cid)"
              >
                <span class="pi-name">P{{ p.page }} · {{ p.part }}</span>
                <span class="pi-sub">{{ fmtTime((p.duration || 0) / 1000) }}</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      <span class="col-artist" :title="song.artist">
        <template v-if="artistLinks(song.artist).length">
          <template v-for="(ar, ai) in visibleArtists(song.artist)" :key="ar + ai">
            <span v-if="ai" class="meta-sep">/</span>
            <button class="meta-link" :title="ar" @click.stop="openArtist(ar)" @dblclick.stop>{{ ar }}</button>
          </template>
          <!-- 超量歌手折叠：+N 轻量按钮 + 浮层列出全部，避免几十个链接被压成一排斜杠 -->
          <span v-if="hiddenArtistCount(song.artist) > 0" class="artist-more-wrap">
            <button
              class="artist-more"
              :title="`还有 ${hiddenArtistCount(song.artist)} 位歌手：${artistLinks(song.artist).slice(MAX_VISIBLE_ARTISTS).join(' / ')}`"
              :aria-label="`还有 ${hiddenArtistCount(song.artist)} 位歌手，点击查看全部`"
              :aria-expanded="store.artistMenuId === song.id"
              @click.stop="store.toggleArtistMenu(song)"
              @dblclick.stop
            >+{{ hiddenArtistCount(song.artist) }}</button>
            <div v-if="store.artistMenuId === song.id" class="popover artist-popover" @click.stop @dblclick.stop>
              <div class="popover-head">全部歌手 · {{ artistLinks(song.artist).length }} 位</div>
              <button
                v-for="(ar, ai) in artistLinks(song.artist)"
                :key="ar + ai"
                class="popover-item artist-popover-item"
                :title="ar"
                @click.stop="openArtist(ar)"
                @dblclick.stop
              >{{ ar }}</button>
            </div>
          </span>
        </template>
        <span v-else class="meta-plain">{{ plainMeta(song.artist) }}</span>
      </span>
      <span class="col-album" :title="song.album">
        <button v-if="canOpenAlbum(song)" class="meta-link" :title="song.album" @click.stop="openAlbum(song)" @dblclick.stop>{{ song.album }}</button>
        <span v-else class="meta-plain">{{ plainMeta(song.album) }}</span>
      </span>
      <span class="col-duration">{{ song.durationText }}</span>

      <div class="col-actions">
        <!-- 移动端专属「喜欢」：放在右侧操作区（trailing），放大到 44px 触控热区；桌面隐藏、沿用序号列的 like-btn -->
        <button
          class="like-btn like-btn-touch"
          :class="{ liked: isLiked(song) }"
          :aria-label="isLiked(song) ? '取消收藏' : '收藏'"
          :title="isLiked(song) ? '取消收藏' : '收藏'"
          @click.stop="toggleLike(song)"
        >{{ isLiked(song) ? '♥' : '♡' }}</button>
        <button class="row-play" title="试听（128k）" :disabled="store.isBusy(song, 'preview') || store.isBusy(song, 'download')" @click="play(song)">
          {{ store.isBusy(song, 'preview') ? '…' : '♪' }}
        </button>
        <div class="queue-more-wrap">
          <button class="row-queue-more" title="加入播放队列" :aria-expanded="store.queueMenuId === song.id" @click.stop="store.toggleQueueMenu(song.id)">
            <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="12" cy="5" r="1.6" /><circle cx="12" cy="12" r="1.6" /><circle cx="12" cy="19" r="1.6" /></svg>
          </button>
          <div v-if="store.queueMenuId === song.id" class="popover queue-popover" @click.stop>
            <div class="popover-head">加入播放队列</div>
            <button class="popover-item" @click.stop="store.addToQueue(song, props.libraryMode, 'next'); store.queueMenuId = null">
              <span class="pi-name">下一首播放</span><span class="pi-sub">插到当前歌曲之后</span>
            </button>
            <button class="popover-item" @click.stop="store.addToQueue(song, props.libraryMode, 'end'); store.queueMenuId = null">
              <span class="pi-name">加入队尾</span><span class="pi-sub">追加到队列最后</span>
            </button>
          </div>
        </div>
        <div class="download-wrap">
          <button class="row-more" title="下载（选择音质）" :disabled="store.isBusy(song, 'preview') || store.isBusy(song, 'download')" @click="store.toggleQualityMenu(song)">
            {{ store.isBusy(song, 'download') ? '…' : '↓' }}
          </button>
          <div v-if="store.qualityMenuId === song.id" class="popover quality-popover" @click.stop>
            <div class="popover-head">选择音质 · {{ store.activeSource(song).platformName }}</div>
            <button
              v-for="q in store.currentQualities(song)"
              :key="q"
              class="popover-item quality-item"
              :class="{ selected: (song._quality || '320k') === q }"
              @click="store.chooseQuality(song, q)"
            >
              <span class="pi-name">{{ q }}</span>
              <span class="pi-sub">{{ qualityLabel(q) }}</span>
            </button>
          </div>
        </div>
      </div>
    </div>

    <button v-if="hiddenCount > 0" class="show-all" @click="expanded = true">
      查看所有歌曲 <span class="chev">›</span>
    </button>
    <button v-else-if="props.limit && visible.length > props.limit" class="show-all" @click="expanded = false">
      收起 <span class="chev">⌃</span>
    </button>
  </div>
</template>
