/** CF Music 全局状态 · 评论抽屉 / 收藏与歌单 / 我的音乐（从 stores/app.ts 拆出，行为不变） */
import { api } from '../../api';
import { DAILY_PLAYLIST_NAME } from '../../daily';
import type { Song, LibraryEntry, Playlist, CommentData } from '../../types';

export const playlistActions = {
    async openComments(this: any) {
      if (!this.playing) return;
      this.commentDrawer = true;
      this.commentPage = 1;
      await this.loadComments(1);
    },

    closeComments(this: any) { this.commentDrawer = false; },

    async loadComments(this: any, page?: number) {
      const p = this.playing;
      if (!p) return;
      const cur = page ?? this.commentPage;
      this.commentLoading = true;
      this.commentPage = cur;
      const sources = (p as any).sources || [{ platform: p.platform, songId: p.songId }];
      const r = await api<CommentData>('/api/comment?platform=' + encodeURIComponent(p.platform)
        + '&id=' + encodeURIComponent(p.songId)
        + '&sources=' + encodeURIComponent(JSON.stringify(sources))
        + '&title=' + encodeURIComponent(p.title || '')
        + '&artist=' + encodeURIComponent(p.artist || '')
        + '&page=' + cur + '&limit=20');
      this.commentLoading = false;
      if (r.ok && r.data) {
        if (cur === 1) this.comments = r.data;
        else if (this.comments) {
          this.comments.comments = [...this.comments.comments, ...r.data.comments];
          this.comments.total = r.data.total;
        }
      } else this.showToast(r.error || '评论加载失败');
    },

    // ---- 收藏到歌单浮层 ----

    toggleFavoriteMenu(this: any, key: string) {
      this.favoriteMenuFor = this.favoriteMenuFor === key ? null : key;
      this.newPlaylistName = '';
    },

    async addToPlaylist(this: any, key: string, list: string, title: string, artist: string) {
      const r = await api<Playlist>('/api/playlist/add', {
        method: 'POST',
        body: JSON.stringify({ key, list, title, artist }),
      });
      if (r.ok && r.data) {
        this.playlist = r.data;
        this.favoriteMenuFor = null;
        this.showToast(list === 'favorite' ? '已收藏到我喜欢的音乐' : `已收藏到「${list}」`);
      } else this.showToast(r.error || '收藏失败');
    },

    async createPlaylistAndAdd(this: any, key: string, title: string, artist: string) {
      const name = this.newPlaylistName.trim();
      if (!name) { this.showToast('请输入歌单名'); return; }
      const cr = await api<Playlist>('/api/playlist/create', {
        method: 'POST', body: JSON.stringify({ name }),
      });
      if (!cr.ok) { this.showToast(cr.error || '创建歌单失败'); return; }
      this.playlist = cr.data as Playlist;
      this.newPlaylistName = '';
      await this.addToPlaylist(key, name, title, artist);
    },

    async favorite(this: any, song: LibraryEntry | Song) {
      const r = await api<Playlist>('/api/playlist/add', {
        method: 'POST',
        body: JSON.stringify({ key: song.key, list: 'favorite', title: song.title, artist: song.artist }),
      });
      if (r.ok && r.data) { this.playlist = r.data; this.showToast('已收藏到我的音乐'); }
      else this.showToast(r.error || '收藏失败');
    },

    isFavorite(this: any, key: string): boolean {
      return this.playlist.favorite?.includes(key) || false;
    },

    async unfavorite(this: any, key: string) {
      const r = await api<Playlist>('/api/playlist/remove', { method: 'POST', body: JSON.stringify({ key, list: 'favorite' }) });
      if (r.ok && r.data) { this.playlist = r.data; this.showToast('已移除'); }
    },

    async loadSources(this: any) {
      const r = await api<any[]>('/api/admin/sources');
      if (r.ok && r.data) this.sources = r.data;
      else this.showToast(r.error || '加载失败');
    },

    /** 搜索结果行内的收藏：先入库到曲库再收藏 */

    async favoriteSearchSong(this: any, song: Song) {
      const src = this.activeSource(song);
      const existing = this.library.find((x: LibraryEntry) => x.key === (src.platform + ':' + src.songId));
      if (!existing) {
        const res = await this.ingest(song, 'preview', '128k', false);
        if (!res.ok || !res.entry) { this.showToast('入库失败：' + res.error, 4000); return; }
        await this.favorite(res.entry);
      } else {
        await this.favorite(existing);
      }
    },

    // ---- 「我的音乐」歌单详情与批量收藏 ----

    openPlaylist(this: any, name: string) { this.openPlaylistName = name; this.favoriteMenuFor = null; },

    closePlaylist(this: any) { this.openPlaylistName = null; },

    /** 打开「每日推荐」歌单详情：虚拟歌单（当天 12 首由日期种子生成，不写入服务端自建歌单），
     *  推入导航栈以便返回原页面。 */
    openDailyPlaylist(this: any) {
      this.openPlaylistName = DAILY_PLAYLIST_NAME;
      this.favoriteMenuFor = null;
      this.pushView('playlist');
    },

    /** 从自建歌单移除歌曲（不删曲库文件，只解除引用） */

    async removeFromPlaylist(this: any, key: string, list: string) {
      const r = await api<Playlist>('/api/playlist/remove', {
        method: 'POST', body: JSON.stringify({ key, list }),
      });
      if (r.ok && r.data) { this.playlist = r.data; this.showToast(`已从「${list}」移除`); }
      else this.showToast(r.error || '移除失败');
    },

    /** 当前在线歌单是否已一键收藏（按同名歌单的来源标记匹配；红心点亮依据） */

    isOnlinePlaylistCollected(this: any): boolean {
      const d = this.onlinePlaylist;
      if (!d?.name) return false;
      const c = this.playlist.collects?.[d.name.trim().slice(0, 40)];
      return !!c && c.sourceId === String(d.id) && c.platform === String(d.source || 'wy');
    },
    /** 在线歌单页红心：一键收藏整单 / 取消收藏，不再弹「收藏到」选择浮层 */

    async toggleOnlinePlaylistCollect(this: any) {
      const d = this.onlinePlaylist;
      if (!d?.songs?.length) { this.showToast('歌单暂无可收藏的歌曲'); return; }
      const name = d.name.trim().slice(0, 40);
      if (this.isOnlinePlaylistCollected()) {
        const r = await api<Playlist>('/api/playlist/uncollect-online', {
          method: 'POST', body: JSON.stringify({ name }),
        });
        if (r.ok && r.data) { this.playlist = r.data; this.showToast(`已取消收藏「${name}」`); }
        else this.showToast(r.error || '取消收藏失败');
        return;
      }
      const songs = d.songs.map((s: any) => ({
        key: s.key || `${s.platform}:${s.songId}`,
        title: s.title, artist: s.artist, album: s.album, cover: s.cover,
        platform: s.platform, songId: s.songId,
      }));
      const r = await api<Playlist & { count?: number }>('/api/playlist/collect-online', {
        method: 'POST',
        body: JSON.stringify({ name, sourceId: d.id, platform: d.source || 'wy',
          cover: d.cover, songCount: d.songCount || songs.length, songs }),
      });
      if (r.ok && r.data) {
        this.playlist = r.data;
        this.showToast(`已收藏「${name}」到我的音乐 · ${r.data.count ?? songs.length} 首`);
      } else this.showToast(r.error || '收藏失败', 4000);
    },

    /** 新建空歌单（我的音乐页头部入口） */

    async createPlaylist(this: any, name: string): Promise<boolean> {
      const title = String(name || '').trim().slice(0, 40);
      if (!title) { this.showToast('请输入歌单名'); return false; }
      const cr = await api<Playlist>('/api/playlist/create', { method: 'POST', body: JSON.stringify({ name: title }) });
      if (!cr.ok) { this.showToast(cr.error || '创建歌单失败'); return false; }
      this.playlist = cr.data as Playlist;
      this.showToast(`已创建歌单「${title}」`);
      return true;
    },
};
