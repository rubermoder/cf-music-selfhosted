/** CF Music 全局状态 · 搜索（综合 / 专辑 / 歌单）（从 stores/app.ts 拆出，行为不变） */
import { api } from '../../api';
import type { Song, Source, AlbumSearchData, PlaylistSearchData } from '../../types';
import { defaultQuality } from '../app-constants';

export const searchActions = {
    searchFor(this: any, keyword: string) {
      this.keyword = keyword;
      this.searchTab = 'comprehensive';
      this.searchPlatform = 'all';
      this.pushView('search');
      this.doSearch();
    },

    /** 专辑搜索：独立调用网易专辑接口，避免只能从歌曲结果聚合 */

    async loadAlbumSearch(this: any, page = 1) {
      if (!this.keyword.trim()) return;
      this.albumSearchLoading = true;
      const r = await api<AlbumSearchData>('/api/album/search?q=' + encodeURIComponent(this.keyword)
        + '&page=' + page + '&limit=30');
      this.albumSearchLoading = false;
      if (r.ok && r.data) this.albumSearch = r.data;
    },

    /** 歌单搜索：独立调用网易歌单搜索(type=1000)，与歌曲/专辑搜索并行 */

    async loadPlaylistSearch(this: any, page = 1) {
      if (!this.keyword.trim()) return;
      this.playlistSearchLoading = true;
      const r = await api<PlaylistSearchData>('/api/playlist/search?q=' + encodeURIComponent(this.keyword)
        + '&page=' + page + '&limit=30');
      this.playlistSearchLoading = false;
      if (r.ok && r.data) this.playlistSearch = r.data;
    },

    async doSearch(this: any) {
      if (!this.keyword.trim()) return;
      this.searchLoading = true;
      this.searchResults = [];
      this.albumSearch = null;
      this.playlistSearch = null;
      // 搜索永远是跨平台聚合（platform=all）：用户要的是「听这首歌 + 最好版本」，
      // 音源选择是后台回退/聚合逻辑，不再作为用户可见筛选（TanG 反馈 2026-12-16）。
      const [r] = await Promise.all([
        api<Song[]>('/api/search?q=' + encodeURIComponent(this.keyword) + '&platform=all&group=1'),
        this.loadAlbumSearch(1),
        this.loadPlaylistSearch(1),
      ]);
      this.searchLoading = false;
      if (r.ok && r.data) {
        this.searchResults = r.data.map((song) => {
          const src = song.sources?.[0] || ({} as Source);
          const qs = this.qualitiesFor(src.platform, src.qualities);
          return { ...song, _active: 0, _quality: defaultQuality(qs) };
        });
      } else this.showToast(r.error || '搜索失败');
    },

    /** 音质档位：音源上报优先，搜索命中的排前，兜底 128k */
};
