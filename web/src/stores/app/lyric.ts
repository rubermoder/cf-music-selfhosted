/** CF Music 全局状态 · 歌词加载 / 偏移微调 / 搜索替换（从 stores/app.ts 拆出，行为不变） */
import { api } from '../../api';
import type { LyricData } from '../../types';

export const lyricActions = {
    async loadLyric(this: any) {
      const p = this.playing;
      if (!p) return;
      this.lyricLoading = true;
      // 换歌即清空歌词与偏移，避免新歌加载期间残留上一首的偏移/文本
      this.lyric = { lrc: '', tlyric: '', offset: 0 };
      const sources = (p as any).sources || [{ platform: p.platform, songId: p.songId }];
      const r = await api<LyricData>('/api/lyric?id=' + encodeURIComponent(p.songId)
        + '&platform=' + encodeURIComponent(p.platform)
        + '&title=' + encodeURIComponent(p.title)
        + '&artist=' + encodeURIComponent(p.artist)
        + '&sources=' + encodeURIComponent(JSON.stringify(sources)));
      this.lyricLoading = false;
      if (r.ok && r.data) this.lyric = { ...r.data, offset: r.data.offset || 0 };
    },

    /** 当前用于歌词定位的有效时间：叠加用户微调偏移（正=歌词提前） */

    lyricTime(this: any): number {
      return this.currentTime + (this.lyric.offset || 0);
    },

    /** 调整歌词偏移（秒），±0.5 递进；持久化到后端 */

    async adjustLyricOffset(this: any, delta: number) {
      const p = this.playing as any;
      if (!p) return;
      const next = Math.max(-30, Math.min(30, (this.lyric.offset || 0) + delta));
      this.lyric.offset = next;
      const r = await api<any>('/api/lyric/tweak', {
        method: 'POST',
        body: JSON.stringify({ platform: p.platform, songId: p.songId, offset: next }),
      });
      this.showToast(r.ok ? `歌词${next >= 0 ? '提前' : '延后'} ${Math.abs(next).toFixed(1)}s` : '偏移保存失败');
    },

    /** 重置歌词偏移 */

    async resetLyricOffset(this: any) {
      const p = this.playing as any;
      if (!p) return;
      this.lyric.offset = 0;
      await api<any>('/api/lyric/tweak', {
        method: 'POST',
        body: JSON.stringify({ platform: p.platform, songId: p.songId, offset: 0 }),
      });
      this.showToast('歌词偏移已重置');
    },

    /** 按用户输入的歌名/歌手搜索在线歌词（复用多源 getLyricSmart），返回 lrc 文本 */

    async searchLyrics(this: any, keyword: string): Promise<string> {
      if (!keyword.trim()) return '';
      // 支持「歌名 歌手」或「歌名 - 歌手」，也支持只搜歌名
      const parts = keyword.split(/\s+[-—]\s+|\s+/).filter(Boolean);
      const title = parts[0] || '';
      const artist = parts.slice(1).join(' ') || '';
      const r = await api<LyricData>('/api/lyric?id=&platform=wy&title=' + encodeURIComponent(title)
        + '&artist=' + encodeURIComponent(artist) + '&sources=%5B%5D');
      return r.ok ? (r.data?.lrc || '') : '';
    },

    /** 用搜索到的歌词替换当前歌词（持久化），keyword 为空则恢复默认歌词 */

    async applyCustomLyric(this: any, lrc: string) {
      const p = this.playing as any;
      if (!p) return;
      const r = await api<any>('/api/lyric/tweak', {
        method: 'POST',
        body: JSON.stringify({ platform: p.platform, songId: p.songId, lyric: lrc }),
      });
      if (!r.ok) { this.showToast('歌词保存失败'); return; }
      this.lyricSearchOpen = false;
      if (lrc) {
        this.lyric.lrc = lrc;
        this.lyric.custom = true;
        this.showToast('已替换为搜索到的歌词');
      } else {
        // 恢复默认：后端已清掉自定义歌词，这里必须重新拉取音源歌词，
        // 否则界面仍显示刚才那份自定义文本（后端其实已经回退）。
        this.lyric.custom = false;
        await this.loadLyric();
        this.showToast('已恢复默认歌词');
      }
    },

    // ---- 评论 ----
};
