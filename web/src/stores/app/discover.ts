/** CF Music 全局状态 · 发现页 / 专辑详情 / 歌手与全量曲库 / 在线模块 / B站多P（从 stores/app.ts 拆出，行为不变） */
import { api } from '../../api';
import type { Song, DiscoverData, AlbumDetail, ArtistDetail, ArtistCatalog, OnlineHomeData, OnlineArtistsData, OnlinePlaylistDetail, BiliDetail } from '../../types';
import { abortPendingAvatars } from '../../avatar-queue';
import { defaultQuality } from '../app-constants';

export const discoverActions = {
    async loadDiscover(this: any) {
      this.discoverLoading = true;
      const r = await api<DiscoverData>('/api/discover');
      this.discoverLoading = false;
      if (r.ok && r.data) this.discover = r.data;
    },

    /** 打开专辑详情：专辑墙/专辑搜索卡片点击后进入 */

    async openAlbum(this: any, album: { key?: string; id?: string; name: string; artist?: string; platform?: string; local?: boolean }) {
      this.pushView('album');
      abortPendingAvatars();
      this.albumLoading = true;
      this.albumDetail = null;
      const params = new URLSearchParams({
        key: album.key || '', id: album.id || '', name: album.name,
        artist: album.artist || '', platform: album.platform || '',
      });
      if (album.local) params.set('local', '1');
      const r = await api<AlbumDetail>('/api/album/detail?' + params.toString());
      this.albumLoading = false;
      if (r.ok && r.data) {
        this.albumDetail = {
          ...r.data,
          songs: r.data.songs.map((song) => {
            const qs = this.qualitiesFor(song.platform, song.qualities || []);
            return { ...song, _active: 0, _quality: defaultQuality(qs) };
          }),
        };
      } else this.showToast(r.error || '专辑加载失败');
    },

    /** 打开歌手详情：首页歌手墙点击后进入歌手主页（热门单曲+专辑），不再发起搜索 */

    async openArtist(this: any, name: string, opts: { local?: boolean } = {}) {
      // 列表页可能在批量加载歌手头像（上千位），先全部取消，避免详情请求排在它们后面
      abortPendingAvatars();
      this.pushView('artist');
      this.artistLoading = true;
      this.artistDetail = null;
      const params = new URLSearchParams({ name });
      if (opts.local) params.set('local', '1');
      const r = await api<ArtistDetail>('/api/artist/detail?' + params.toString());
      this.artistLoading = false;
      if (r.ok && r.data) {
        this.artistDetail = {
          ...r.data,
          songs: r.data.songs.map((song) => {
            const qs = this.qualitiesFor(song.platform, song.qualities || []);
            return { ...song, _active: 0, _quality: defaultQuality(qs) };
          }),
        };
      } else this.showToast(r.error || '歌手加载失败');
    },

    /** 从歌手主页进入独立的全量曲库页（热门列表与全量曲库分层，不与热门同页堆叠） */

    openArtistCatalog(this: any) {
      if (!this.artistDetail) return;
      this.pushView('artist-catalog');
      // 全量页默认先看所有歌曲；已缓存的分区不重复拉取
      this.artistCatalogTab = 'songs';
      const name = this.artistDetail.name;
      const bucket = this.artistCatalog[name]?.[this.artistCatalogTab];
      if (!bucket?.loaded) this.loadArtistCatalog(name, this.artistCatalogTab);
    },

    /** 补图接口确认某专辑查不到官方信息 → 记为假专辑，热门/全量两个视图即时隐藏其卡片 */

    hideFakeAlbum(this: any, artist: string, album: string) {
      const key = `${artist}|${album}`;
      if (!this.hiddenFakeAlbums.includes(key)) this.hiddenFakeAlbums.push(key);
    },

    /** 切换全量曲库专辑排序方向（最新在前 / 最早在前），持久化偏好 */

    toggleArtistCatalogSort(this: any) {
      this.artistCatalogSort = this.artistCatalogSort === 'desc' ? 'asc' : 'desc';
      localStorage.setItem('cfm-artist-catalog-sort', this.artistCatalogSort);
    },

    /** 歌手全量曲库：按需拉取《所有歌曲》/《所有专辑》的一页并累积。
     *  按歌手名分桶缓存，切走再回来不重复请求；local 模式只走曲库归档。 */

    async loadArtistCatalog(this: any, name: string, type: 'songs' | 'albums', { reset = false } = {}) {
      name = String(name || '').trim();
      if (!name) return;
      if (!this.artistCatalog[name]) {
        this.artistCatalog[name] = {
          songs: { items: [], total: 0, loaded: false, loading: false },
          albums: { items: [], total: 0, loaded: false, loading: false },
        };
      }
      const bucket = this.artistCatalog[name][type];
      if (bucket.loading) return;
      if (!reset && bucket.loaded && bucket.items.length >= bucket.total) return;
      const limit = 60;
      const offset = reset ? 0 : bucket.items.length;
      bucket.loading = true;
      const params = new URLSearchParams({ name, type, offset: String(offset), limit: String(limit) });
      if (this.artistDetail?.source === 'local') params.set('local', '1');
      const r = await api<ArtistCatalog>('/api/artist/catalog?' + params.toString());
      bucket.loading = false;
      if (!r.ok || !r.data) { this.showToast(r.error || '曲库加载失败'); return; }
      const data = r.data;
      bucket.total = data.total;
      let items = data.items as any[];
      if (type === 'songs') {
        items = items.map((song) => {
          const qs = this.qualitiesFor(song.platform, song.qualities || []);
          return { ...song, _active: 0, _quality: defaultQuality(qs) };
        });
      }
      bucket.items = reset ? items : [...bucket.items, ...items];
      bucket.loaded = true;
    },

    /** 歌手全量曲库是否还有下一页可加载 */

    artistCatalogHasMore(this: any, name: string, type: 'songs' | 'albums'): boolean {
      const bucket = this.artistCatalog[name]?.[type];
      return !!bucket && bucket.items.length < bucket.total;
    },

    /** 加载首页在线模块：多平台复合数据（all），一次请求三模块共享 */

    async loadOnlineHome(this: any) {
      this.onlineLoading = true;
      const r = await api<OnlineHomeData>('/api/online/discover?platform=all');
      this.onlineLoading = false;
      if (r.ok && r.data) this.onlineHome = r.data;
    },

    /** 歌手发现：四平台热门歌手 + 编辑精选经典组（后端 30 分钟缓存） */

    async loadOnlineArtists(this: any) {
      const r = await api<OnlineArtistsData>('/api/online/artists');
      if (r.ok && r.data) this.onlineArtists = r.data;
    },

    /** 打开在线歌单/榜单详情：曲目直接复用 SongTable 播放 */

    async openOnlinePlaylist(this: any, id: string, platform = 'wy') {
      this.pushView('online-playlist');
      this.onlinePlaylistLoading = true;
      this.onlinePlaylist = null;
      const r = await api<OnlinePlaylistDetail>('/api/online/playlist?id=' + encodeURIComponent(id) + '&platform=' + encodeURIComponent(platform));
      this.onlinePlaylistLoading = false;
      if (r.ok && r.data) this.onlinePlaylist = r.data;
      else this.showToast(r.error || '歌单加载失败');
    },

    closeBiliParts(this: any) {
      this.biliPartsMenuId = null;
    },

    /** B站多P选集：切换行内浮层，首次打开时拉取视频详情与分P列表 */

    async toggleBiliPartsMenu(this: any, song: Song) {
      if (this.biliPartsMenuId === song.id) { this.biliPartsMenuId = null; return; }
      this.biliPartsMenuId = song.id;
      this.qualityMenuId = null;
      this.sourceMenuId = null;
      this.artistMenuId = null;
      const bvid = (song.sources || []).find((s) => s.platform === 'bili')?.songId || (song.platform === 'bili' ? song.songId : '');
      if (!bvid) { this.showToast('该歌曲没有哔哩哔哩来源'); return; }
      this.biliPartsLoading = true;
      this.biliDetail = null;
      const r = await api<BiliDetail>('/api/bili/detail?bvid=' + encodeURIComponent(bvid));
      this.biliPartsLoading = false;
      if (r.ok && r.data) this.biliDetail = r.data;
      else this.showToast(r.error || '分P加载失败');
    },

    /** 选某个分P后试听：构造 bvid#cid 的 songId，走标准 ingest 链路 */

    async playBiliPart(this: any, cid: string) {
      const d = this.biliDetail;
      if (!d) return;
      this.biliPartsMenuId = null;
      const part = d.pages.find((p: BiliDetail['pages'][number]) => p.cid === cid);
      const fake: Song = {
        id: `bili:${d.bvid}#${cid}`,
        title: part?.part || d.title,
        artist: d.artist,
        album: '',
        cover: d.cover,
        duration: part?.duration || d.duration,
        durationText: '',
        platform: 'bili',
        platformName: '哔哩哔哩',
        songId: `${d.bvid}#${cid}`,
        key: `bili:${d.bvid}#${cid}`,
        qualities: ['128k'],
        sourceCount: 1,
        sources: [{ platform: 'bili', platformName: '哔哩哔哩', songId: `${d.bvid}#${cid}`, key: `bili:${d.bvid}#${cid}`, qualities: ['128k'] }],
      };
      this.showToast(`正在试听 P${part?.page || 1} · ${part?.part || ''}`);
      await this.playSong(fake);
    },

    /** 进入详情页：把来源视图压栈（仅当目标 ≠ 当前，避免同页重复压栈）。
     *  详情页入口（openAlbum/openArtist/openArtistCatalog/openOnlinePlaylist）统一调用，
     *  来源取调用瞬间的 this.view，各入口无需手动传 origin。 */
};
