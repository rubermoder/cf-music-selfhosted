/** CF Music 全局状态 · 播放引擎 / 队列 / 音质音源浮层 / 本地命中 / 下载与曲库（从 stores/app.ts 拆出，行为不变） */
import { api, musicUrl } from '../../api';
import type { Song, LibraryEntry, Playlist, ApiResponse, Source, QueueItem, PlayMode } from '../../types';
import { audio } from '../../audio';
import { PLATFORM_NAMES, qualityRank, defaultQuality } from '../app-constants';
import { NATIVE_EXTS, normTrack, mainArtist, autoFetched } from './helpers';

export const playbackActions = {
    qualitiesFor(this: any, platform: string, hitQualities: string[] = []): string[] {
      const supported = this.availableQualities[platform] || [];
      const pool = supported.length ? supported : (hitQualities.length ? hitQualities : ['128k']);
      return [...pool].sort((a, b) => {
        const ha = hitQualities.includes(a) ? 0 : 1;
        const hb = hitQualities.includes(b) ? 0 : 1;
        return ha - hb;
      });
    },

    currentQualities(this: any, song: Song): string[] {
      const src = this.activeSource(song);
      return this.qualitiesFor(src.platform, src.qualities || []);
    },

    selectSource(this: any, song: Song, si: number) {
      song._active = si;
      const src = song.sources[si];
      const qs = this.qualitiesFor(src.platform, src.qualities);
      song._quality = defaultQuality(qs);
      this.sourceMenuId = null;
    },

    toggleQueueMenu(this: any, id: string) {
      this.queueMenuId = this.queueMenuId === id ? null : id;
      this.qualityMenuId = null;
      this.sourceMenuId = null;
      this.artistMenuId = null;
    },

    toggleSourceMenu(this: any, song: Song) {
      this.sourceMenuId = this.sourceMenuId === song.id ? null : song.id;
      this.qualityMenuId = null;
      this.artistMenuId = null;
    },

    toggleQualityMenu(this: any, song: Song) {
      if (this.qualityMenuId === song.id) { this.qualityMenuId = null; return; }
      this.qualityMenuId = song.id;
      this.sourceMenuId = null;
      this.artistMenuId = null;
      const qs = this.currentQualities(song);
      if (!qs.includes(song._quality || '')) {
        song._quality = defaultQuality(qs);
      }
    },

    /** 歌手列超量折叠：切换「+N」完整歌手浮层，与音源/音质/选集互斥 */

    toggleArtistMenu(this: any, song: Song) {
      this.artistMenuId = this.artistMenuId === song.id ? null : song.id;
      this.sourceMenuId = null;
      this.qualityMenuId = null;
      this.biliPartsMenuId = null;
    },

    chooseQuality(this: any, song: Song, q: string) {
      song._quality = q;
      this.qualityMenuId = null;
      this.downloadSong(song);
    },

    async loadLibrary(this: any) {
      const r = await api<LibraryEntry[]>('/api/library');
      if (r.ok && r.data) this.library = r.data;
      // 试听缓存独立索引：与曲库一并加载，供本地命中（不出现在任何曲库列表 UI）
      const pr = await api<LibraryEntry[]>('/api/preview-cache');
      if (pr.ok && pr.data) this.previewCache = pr.data;
    },

    async loadPlaylist(this: any) {
      const r = await api<Playlist>('/api/playlist');
      if (r.ok && r.data) this.playlist = r.data;
    },

    /** 入库（试听 preview / 下载 download），多来源交给后端自动回退 */

    async ingest(this: any, song: Song, mode: 'preview' | 'download', quality: string, doBusy = true) {
      const src = this.activeSource(song);
      const fallbackKey = src.platform + ':' + src.songId;
      if (doBusy) this.busy[song.id] = mode;
      let r: ApiResponse<any>;
      try {
        r = await api<any>('/api/library/add', {
          method: 'POST',
          body: JSON.stringify({
            platform: src.platform,
            songId: src.songId,
            sources: (song.sources || []).map((s) => ({ platform: s.platform, songId: s.songId, qualities: s.qualities || [] })),
            title: song.title,
            artist: song.artist,
            album: song.album,
            cover: song.cover,
            mode,
            quality,
          }),
        });
      } finally {
        if (doBusy) delete this.busy[song.id];
      }
      if (r.ok) await this.loadLibrary(); // 内部分别刷新 library 与 previewCache
      // 试听条目写独立缓存、不在 library 里；优先两处查找，兜底用后端返回的 data
      const entry = r.data
        ? (this.library.find((x: LibraryEntry) => x.key === (r.data.key || fallbackKey))
          || this.previewCache.find((x: LibraryEntry) => x.key === (r.data.key || fallbackKey))
          || r.data)
        : null;
      return { ok: r.ok, data: r.data, error: r.error, entry };
    },

    /**
     * 本地命中：在线歌曲若已在曲库缓存/下载，返回对应 LibraryEntry，否则 null。
     * 与后端 album-detail.markLocal 的归一化保持一致（主歌手严格相等，防串台）。
     * 命中优先级：后端 libraryKey → 精确 key → sources 逐个 key → 歌名+主歌手归一化。
     */

    findLocalEntry(this: any, song: any): LibraryEntry | null {
      // 共享曲库优先，其次试听缓存（两者都可能命中本地文件）
      const pools = [this.library, this.previewCache];
      const byKey = (k?: string) => {
        if (!k) return undefined;
        for (const pool of pools) {
          const hit = pool.find((x: LibraryEntry) => x.key === k);
          if (hit) return hit;
        }
        return undefined;
      };
      const direct = byKey(song.libraryKey) || byKey(song.key)
        || (song.sources || []).map((s: any) => byKey(`${s.platform}:${s.songId}`)).find(Boolean);
      if (direct) return direct;
      // 兜底归一化：与文件顶部 normTrack/mainArtist 共用同一实现（小写 + 去标点 + 主歌手取第一段）
      const wantT = normTrack(song.title);
      const wantA = normTrack(mainArtist(song.artist));
      if (!wantT || !wantA) return null;
      for (const pool of pools) {
        const hit = pool.find((x: LibraryEntry) => normTrack(x.title) === wantT && normTrack(mainArtist(x.artist)) === wantA);
        if (hit) return hit;
      }
      return null;
    },

    /** 本地是否已有可播放文件（下载版优先，其次试听缓存） */

    localPlayFile(this: any, entry?: LibraryEntry | null): string | null {
      if (!entry) return null;
      return (entry.download?.file || entry.preview?.file || entry.file || null) as string | null;
    },

    /** 本地条目是否需要服务端转码（ape/wma/dsf/dff/aiff… 浏览器 <audio> 不支持） */

    isTranscodeEntry(this: any, entry?: LibraryEntry | null): boolean {
      if (!entry) return false;
      const ext = String((entry as any).ext || '').toLowerCase().replace(/^\./, '');
      if (ext) return !NATIVE_EXTS.includes(ext);
      // 老数据没有 ext 时按音质兜底
      const q = String(entry.download?.quality || entry.quality || '').toLowerCase();
      return /^(ape|wma|dsf|dff|aiff|alac|mpc)$/.test(q);
    },

    /** 是否已存在来源可信的正式下载版（platform 不是 local 且 download.file 落在本机下载目录）。
     *  用于「本地特殊格式 → 音源下载正式版」补档的去重与命中判断。 */

    officialDownloadOf(this: any, song: any): LibraryEntry | null {
      const isOfficial = (e?: any) => !!e && e.platform !== 'local' && !e.local && !e.readonly
        && !!e.download?.file;
      // 逐个候选 key 查（libraryKey 可能指向 local 只读条目，需跳过继续找下一个）
      const keys = [song?.key, song?.libraryKey, ...(song?.sources || []).map((s: any) => `${s.platform}:${s.songId}`)]
        .filter(Boolean);
      for (const k of keys) {
        const hit = this.library.find((x: any) => x.key === k);
        if (isOfficial(hit)) return hit as LibraryEntry;
      }
      // 归一化兜底：本地只读条目 key=local:xxx，下载版是 wy:xxx，key 不同但同曲
      const wantT = normTrack(song?.title), wantA = normTrack(mainArtist(song?.artist));
      if (!wantT || !wantA) return null;
      return (this.library.find((x: any) => x.platform !== 'local' && !x.local && !x.readonly
        && x.download?.file && normTrack(x.title) === wantT && normTrack(mainArtist(x.artist)) === wantA) || null) as LibraryEntry | null;
    },

    /** 是否该为这首「本地特殊格式」曲目从音源补一份可信正式版。
     *  条件：命中本地条目且需转码 + 曲库里还没有可信下载版 + 本会话未补过 + 该在线曲有可用音源。 */

    shouldAutoFetchOfficial(this: any, song: any, localEntry: LibraryEntry | null): boolean {
      if (!localEntry || !this.isTranscodeEntry(localEntry)) return false;
      if (this.officialDownloadOf(song)) return false;
      const tk = `${normTrack(song?.title)}|${normTrack(mainArtist(song?.artist))}`;
      if (!normTrack(song?.title) || autoFetched.has(tk)) return false;
      // 至少有一个非 local 的在线来源可解析
      const srcs = [
        ...(song?.sources || []).map((s: any) => s?.platform),
        song?.platform,
      ].filter((p: any) => p && p !== 'local');
      return srcs.length > 0;
    },

    /**
     * 后台从音源补一份可信正式版：复用 downloadSong 的完整链路
     * （平台标注音质 → 标准命名「歌名 - 歌手」→ ID3 标签 → 同名 .lrc/.trans.lrc → 封面 → 写曲库）。
     * 复用统一进度浮层展示，但用独立 key 避免与用户主动下载互相顶掉 busy 状态。
     * 下载成功后保持进度无缝切到正式文件；失败则静默，继续用转码播放，不打扰用户。
     */

    async autoFetchOfficial(this: any, song: any): Promise<void> {
      const tk = `${normTrack(song?.title)}|${normTrack(mainArtist(song?.artist))}`;
      if (autoFetched.has(tk)) return;
      autoFetched.add(tk); // 先占位，避免并发重复触发
      if (this.officialDownloadOf(song)) return;
      const qs = this.currentQualities(song);
      // 优先无损档（与用户选下载时的默认一致），无 flac 则用 defaultQuality 兜底
      const quality = qs.includes('flac') ? 'flac' : defaultQuality(qs);
      this.startDownloadTask('song', song.title || '单曲', 1);
      this.updateDownloadTask(0, `音源补档 · ${quality.toUpperCase()}`);
      try {
        const res = await this.ingest(song, 'download', quality, false);
        if (!res.ok) {
          this.finishDownloadTask('failed', '音源补档失败，继续本地无损播放', 3200);
          return;
        }
        const actualQ = res.data?.quality || quality;
        const entry = res.entry || res.data;
        this.updateDownloadTask(1, `${song.artist ? song.artist + ' · ' : ''}${actualQ.toUpperCase()}`);
        this.finishDownloadTask('done', `已从音源存可信版（${actualQ.toUpperCase()}）`, 3400);
        // 切歌竞态：仅当用户仍停在原始挂载条目（或已播的仍是这首歌）时才无缝切过去
        const cur = this.playing as any;
        const curKey = String(cur?.key || '');
        if (cur && (curKey === String(song?.libraryKey || '') || normTrack(cur?.title) === normTrack(song?.title))) {
          await this.upgradePlayingToDownload(song, entry, actualQ, true);
        }
      } catch {
        this.finishDownloadTask('failed', '音源补档失败，继续本地无损播放', 3200);
      }
    },

    /** 记录本地播放历史（最近播放）：最多 20 条、按 key 去重置顶；存储失败静默 */
    recordRecentPlay(this: any, raw: any) {
      if (!raw) return;
      const key = String(raw.libraryKey || raw.key || raw.id
        || (raw.platform && raw.songId ? `${raw.platform}:${raw.songId}` : '')
        || `${raw.title || ''}::${raw.artist || ''}`);
      if (!key || !raw.title) return;
      const item = {
        key,
        title: String(raw.title || ''),
        artist: String(raw.artist || ''),
        album: String(raw.album || ''),
        cover: String(raw.cover || ''),
        platform: String(raw.platform || ''),
        songId: raw.songId ? String(raw.songId) : '',
        local: Boolean(raw.preview?.file || raw.download?.file || raw.file || raw.platform === 'local'),
      };
      const prev = Array.isArray(this.recentPlayed) ? this.recentPlayed : [];
      this.recentPlayed = [item, ...prev.filter((x: any) => x.key !== key)].slice(0, 20);
      try { localStorage.setItem('cfm-recent-played', JSON.stringify(this.recentPlayed)); } catch { /* 隐私模式忽略 */ }
    },

    /**
     * 单曲播放。keepQueue=true 时由队列调度（playQueueAt）调用，不重建队列；
     * context 为歌曲所在列表，点列表里的歌时用它建立队列上下文，下一首可续播。
     */

    async playSong(this: any, song: Song, opts: { keepQueue?: boolean; context?: any[] } = {}) {
      if (this.isBusy(song, 'preview') || this.isBusy(song, 'download')) return;
      this.syncDockToSidebar(); // 展开侧栏→播放器先落侧栏，收起→落底部
      if (!opts.keepQueue) {
        if (opts.context?.length) {
          const at = Math.max(0, opts.context.findIndex((x: any) => this.queueIdOf(x, false) === this.queueIdOf(song, false)));
          this.setQueue(opts.context, false, at, false);
        } else {
          this.setQueue([song], false, 0, false);
        }
      }
      // 本地优先：已缓存/已下载的歌直接播本地文件，零网络往返，不发 /api/library/add
      const rawLocal = this.findLocalEntry(song);
      // 若这首本地特殊格式（ape/wma…）已从音源补过可信正式版，优先播正式版，不再转码来路不明的挂载文件
      const official = rawLocal && this.isTranscodeEntry(rawLocal) ? this.officialDownloadOf(song) : null;
      const localEntry = official || rawLocal;
      const localFile = this.localPlayFile(localEntry);
      if (localEntry && localFile) {
        // 挂载目录里的 APE/WMA 等常没有同目录封面图；在线搜索结果有封面，
        // 命中本地条目时补进去，避免播放条与全屏播放器掉回占位图标。
        const enriched = localEntry.cover ? localEntry : { ...localEntry, cover: song.cover || '' };
        // 队列已由本方法建立好，这里必须 keepQueue，避免被重置成单曲
        await this.playLibrarySong(enriched, true);
        const q = localEntry.download?.quality || localEntry.preview?.quality || localEntry.quality || '';
        const transcoded = this.isTranscodeEntry(localEntry);
        this.showToast(
          official
            ? `播放已从音源下载的可信版本 · ${q.toUpperCase()}`
            : transcoded
              ? `本地 ${q.toUpperCase()} 正在转码为无损 FLAC，即将开始播放`
              : `${localEntry.platform === 'local' ? '直接播放本地曲库' : '直接播放本地文件'}${q ? ` · ${q.toUpperCase()}` : ''}`,
          3000,
        );
        // 本地特殊格式（ape/wma…）来路不明且无封面/歌词：后台从音源补一份可信正式版，
        // 走完整下载链路（标准命名 + ID3 标签 + 同名歌词 + 封面），下好后无缝切过去。
        // 不 await：转码播放已完成，补档在后台进行，不阻塞用户听歌。
        if (!official && this.shouldAutoFetchOfficial(song, rawLocal)) void this.autoFetchOfficial(song);
        return;
      }
      this.showToast('正在解析试听链接，若当前音源不可用会自动切换...');
      const res = await this.ingest(song, 'preview', '128k');
      if (!res.ok) { this.showToast('试听失败：' + res.error, 5000); return; }
      const entry = res.entry;
      // 后端发现已有下载文件时会直接返回 download 路径，避免重复占用 preview
      const playFile = res.data?.playFile || entry?.preview?.file;
      // entry 必须存在：后续换源/提示都依赖它；后端直返 download 但库里查不到时不应进入播放分支
      if (playFile && entry) {
        this.playing = entry;
        this.recordRecentPlay({
          ...song, libraryKey: entry.key, key: song.key || entry.key, songId: song.songId || entry.songId,
          cover: entry.cover || song.cover,
        });
        // 记录全部候选来源：本地文件若运行时失败（损坏/过期），handlePlayError 可继续换源
        this.playSources = this.sourcesOf(song);
        this.playSourceIndex = Math.max(0, this.playSources.findIndex((s: { platform: string; songId: string }) => s.platform === entry.platform && s.songId === entry.songId));
        this.audioSrc = musicUrl(playFile);
        this.currentTime = 0;
        this.duration = 0;
        await audio.setSrc(this.audioSrc, true, () => this.handlePlayError());
        this.loadLyric();
        const fb = res.data?.fallbackFrom;
        let msg = res.data?.fromDownload
          ? '试听（直接播放已下载的高音质文件）'
          : (res.data?.dedup ? '试听（复用缓存）' : '试听（已存 128k 到预览目录）');
        if (fb) {
          const idx = (song.sources || []).findIndex((s) => s.platform === entry.platform && s.songId === entry.songId);
          if (idx >= 0) song._active = idx;
          const hitName = PLATFORM_NAMES[entry.platform] || entry.platform.toUpperCase();
          const fromName = PLATFORM_NAMES[fb.platform] || fb.platform.toUpperCase();
          msg += ` · 原平台无版权，已从${hitName}找到同款（原 ${fromName}）`;
        }
        this.showToast(msg, 4000);
      } else {
        this.showToast('试听文件未就绪', 5000);
      }
    },

    /** 当前播放条目转成 Song：供全屏播放器/播放条复用列表页同一条下载链路 */

    playingAsSong(this: any): Song | null {
      const p = this.playing as any;
      if (!p) return null;
      const platform = String(p.platform || '');
      const songId = String(p.songId || '');
      const key = p.key || `${platform}:${songId}`;
      const platformName = PLATFORM_NAMES[platform] || platform.toUpperCase();
      const rawSources: any[] = p.sources?.length
        ? p.sources
        : [{ platform, songId, key, qualities: p.qualities || (p.quality ? [p.quality] : []) }];
      // 曲库条目的 sources 只存 platform/songId，补齐展示用的平台名，浮层标题才不会空白
      const sources: Source[] = rawSources.map((s) => {
        const sp = String(s.platform || platform);
        return {
          ...s,
          platform: sp,
          songId: String(s.songId || songId),
          key: s.key || `${sp}:${s.songId || songId}`,
          platformName: s.platformName || PLATFORM_NAMES[sp] || sp.toUpperCase(),
          qualities: s.qualities || [],
        };
      });
      return {
        id: key, title: p.title || '', artist: p.artist || '', album: p.album || '',
        cover: p.cover || '', duration: p.duration || 0, durationText: p.durationText || '',
        platform, platformName, songId, key,
        qualities: sources[0]?.qualities || [], sourceCount: sources.length, sources,
        _active: 0, _quality: p.quality || '320k',
      } as Song;
    },

    async downloadSong(this: any, song: Song) {
      if (this.isBusy(song, 'preview') || this.isBusy(song, 'download')) return;
      const src = this.activeSource(song);
      const quality = song._quality || '320k';
      this.startDownloadTask('song', song.title || '单曲', 1);
      this.updateDownloadTask(0, `${src.platformName} · ${quality}`);
      const res = await this.ingest(song, 'download', quality);
      if (!res.ok) {
        this.finishDownloadTask('failed', '下载失败', 3200);
        this.showToast('下载失败：' + res.error, 5000);
        return;
      }
      const fb = res.data?.fallbackFrom;
      const actualQ = res.data?.quality || quality;
      const msg = res.data?.dedup ? `已存在，直接复用（${actualQ}）` : `已下载到曲库（${actualQ}）`;
      this.updateDownloadTask(1, `${song.artist ? song.artist + ' · ' : ''}${actualQ}`);
      this.finishDownloadTask('done', msg);
      if (fb) {
        const hitName = PLATFORM_NAMES[res.data.platform] || res.data.platform.toUpperCase();
        this.showToast(`原平台无版权，已从${hitName}找到同款`, 4500);
      }
      // 试听中下载了更高音质的本地文件 → 保持进度无缝切过去（若当前播的不是这首则不动）
      await this.upgradePlayingToDownload(song, res.entry || res.data, actualQ);
    },

    /**
     * 整张专辑批量下载（串行 + 限频）。
     * 音源方限制「各档位日限额 1000 次、每分钟 50 次调用」，故每首之间固定间隔
     * ALBUM_DL_INTERVAL_MS（默认 2500ms ≈ 24 次/分钟，仅占上限约一半），
     * 给下载失败自动换源的重试也留出余量，避免触发 429 限流。
     * 已在曲库且有下载文件的曲目直接跳过，不重复消耗音源调用额度。
     */

    async downloadAlbum(this: any, songs: Song[], quality = '320k', label = '专辑') {
      if (this.albumDownloading) { this.showToast('已有批量下载任务进行中，请稍候'); return; }
      const list = (songs || []).filter(Boolean);
      if (!list.length) { this.showToast('这个专辑还没有歌曲'); return; }
      const INTERVAL_MS = 2500;
      const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
      this.albumDownloading = { done: 0, total: list.length, current: '', failed: 0 };
      const kind = label === '歌单' ? 'playlist' : 'album';
      this.startDownloadTask(kind, `${label}下载`, list.length);
      let failed = 0;
      try {
        for (let i = 0; i < list.length; i++) {
          const s = list[i];
          const key = String((s as any).key || `${s.platform}:${s.songId}`);
          this.albumDownloading.current = s.title || key;
          this.updateDownloadTask(this.albumDownloading.done, s.title || key, failed);
          // 限频：第一首立即开始，之后每首前等待固定间隔
          if (i > 0) await sleep(INTERVAL_MS);
          // 已下载：跳过，不调用音源；预览版或缺失则走正常下载。
          // 用专辑详情 markLocal 标记的 libraryKey（歌名+主歌手匹配，与页面「N 首已在曲库」一致），
          // 避免在线搜索后跨平台 ID 不同导致重复下载整张专辑；同时要求已有音质 >= 请求音质，
          // 防止已下的 128k 挡住用户升级 FLAC。
          const primaryKey = String((s as any).libraryKey || key);
          const existing = Array.from(new Set([primaryKey, key]))
            .map((k) => this.library.find((x: any) => x.key === k))
            .find((x: any) => x?.download?.file && qualityRank(x.download.quality) >= qualityRank(quality));
          if (existing) {
            this.albumDownloading.done++;
            this.updateDownloadTask(this.albumDownloading.done, s.title || key, failed);
            continue;
          }
          const res = await this.ingest(s, 'download', quality, false);
          if (res.ok) this.albumDownloading.done++;
          else failed++;
          this.albumDownloading.failed = failed;
          this.updateDownloadTask(this.albumDownloading.done, s.title || key, failed);
        }
        const summary = `成功 ${this.albumDownloading.done} 首${failed ? `，失败 ${failed} 首` : ''}`;
        this.finishDownloadTask('done', summary, 3400);
      } catch (e: any) {
        this.finishDownloadTask('failed', '下载中断：' + (e?.message || '未知错误'), 3600);
        throw e;
      } finally {
        this.albumDownloading = null;
      }
    },

    /** 整份歌单下载：与专辑共用串行限频（每首间隔 2500ms）与已下载跳过逻辑 */

    async downloadPlaylist(this: any, songs: Song[], quality = '320k') {
      return this.downloadAlbum(songs, quality, '歌单');
    },

    /**
     * 下载完成后：当前若正播放同一首歌、且新文件音质更高，则保持进度切到本地下载版。
     * 只升级「正在播放的这首」，避免从列表页下载别的歌时打断当前播放。
     * @param fromLocalTranscode=true 用于「本地特殊格式→音源正式版」补档：本地条目 key=local:xxx
     *   与下载版 key=wy:xxx 不同，改按归一化歌名+主歌手同曲判定，并放宽音质门槛（转码 ape
     *   与 flac 同为无损，rank 相近不该挡住切换到来源可信的正式文件）。
     */

    async upgradePlayingToDownload(this: any, song: Song, downloaded: any, quality: string, fromLocalTranscode = false) {
      const cur = this.playing as any;
      if (!cur || !downloaded) return;
      const curKey = String(cur.key || `${cur.platform}:${cur.songId}`);
      const dlKey = String(downloaded.key || `${downloaded.platform}:${downloaded.songId}`);
      const sameSong = curKey === dlKey || (
        fromLocalTranscode
        && normTrack(cur.title) === normTrack(downloaded.title)
        && normTrack(mainArtist(cur.artist)) === normTrack(mainArtist(downloaded.artist))
      );
      if (!sameSong) return; // 下载的不是当前播放曲目
      const file = downloaded.download?.file || downloaded.playFile;
      if (!file) return;
      const curQ = cur.download?.quality || cur.preview?.quality || cur.quality || '128k';
      if (!fromLocalTranscode && qualityRank(quality) <= qualityRank(curQ)) return; // 非更高音质不替换
      // 已经在播这个文件就不重复切换（如从曲库点进来的高音质条目）
      if (this.audioSrc === musicUrl(file)) return;

      const pos = audio.currentTime;
      const wasPlaying = !audio.paused;
      const src = musicUrl(file);
      // 封面：下载条目通常已带 bestCover；缺失时借搜索结果封面，避免切过去掉图
      const playEntry = { ...downloaded, cover: downloaded.cover || song?.cover || '' };
      this.playing = playEntry;
      this.audioSrc = src;
      // 保留候选来源供运行时换源；本地文件若损坏，handlePlayError 从当前索引继续回退
      this.playSources = this.sourcesOf(playEntry);
      this.playSourceIndex = Math.max(0, this.playSources.findIndex(
        (s: { platform: string; songId: string }) => s.platform === downloaded.platform && s.songId === downloaded.songId,
      ));
      await audio.switchToKeepProgress(src, pos, wasPlaying, () => this.handlePlayError());
      this.showToast(fromLocalTranscode
        ? `已切换到音源正式版（${quality.toUpperCase()}）`
        : `已切换到本地 ${quality.toUpperCase()} 高音质播放`, 4000);
    },

    /** 当前播放可用的候选来源：曲库条目的 sources + 自身 */

    sourcesOf(this: any, song: LibraryEntry | Song): { platform: string; songId: string }[] {
      const out: { platform: string; songId: string }[] = [];
      const push = (p?: string, sid?: string) => {
        if (p && sid && !out.some((x) => x.platform === p && x.songId === sid)) out.push({ platform: p, songId: String(sid) });
      };
      const s = song as any;
      for (const src of (s.sources || [])) push(src.platform, src.songId);
      push(s.platform, s.songId);
      return out;
    },

    async playLibrarySong(this: any, input?: LibraryEntry, keepQueue = false, context?: any[]) {
      if (!input) return;
      this.syncDockToSidebar(); // 展开侧栏→播放器先落侧栏，收起→落底部
      // 入参可能是「在线形态的精简 Song」（如歌手页 toSong()：有 libraryKey 但无 download/quality），
      // 用 key 回查权威曲库条目补齐本地文件路径，避免本地已有 FLAC 却走在线 128k。
      // 找不到的条目也保留原对象（兼容直接传入的完整 LibraryEntry）。
      const localEntry = this.findLocalEntry(input);
      const song = (localEntry && !this.localPlayFile(input as any))
        ? localEntry
        : (input as LibraryEntry);
      if (!keepQueue) {
        // 单曲点播：用所在列表建立队列上下文；无上下文时队列仅此一首
        if (context?.length) {
          const at = Math.max(0, context.findIndex((x: any) => (x?.libraryKey || x?.key) === ((input as any)?.libraryKey || input?.key)));
          this.setQueue(context, true, at, false);
        } else {
          this.setQueue([input], true, 0, false);
        }
      }
      // 记住旧状态：新曲解析失败时恢复，绝不允许「UI 显示新歌、音频还在播旧歌」
      const prevPlaying = this.playing;
      const prevSrc = this.audioSrc;
      const prevTime = this.currentTime;
      const prevDuration = this.duration;
      // 封面兜底：本地条目无同目录封面时，从队列里同一首的在线条目借封面
      const queuedCover = this.queue
        .find((q: QueueItem) => this.queueIdOf(q.raw, q.local) === this.queueIdOf(input, false))
        ?.raw?.cover;
      this.playing = song.cover ? song : { ...song, cover: queuedCover || '' };
      this.playSources = this.sourcesOf(song);
      this.playSourceIndex = 0;
      // 切歌即清零进度：即使 timeupdate 尚未触发，也不残留旧曲 currentTime（消除 04:35/04:29 错位）
      this.currentTime = 0;
      this.duration = 0;
      const file = song.download?.file || song.preview?.file || song.file;
      let ok = false;
      if (file) {
        // 本地文件：解析 candidate 便于失败时换源，但先播本地
        this.audioSrc = musicUrl(file);
        await audio.setSrc(this.audioSrc, true, () => this.handlePlayError());
        ok = true; // 本地文件 src 已设置；运行时失败交给 error→handlePlayError 换源链
      } else {
        ok = await this.resolveAndPlay(0, song.quality || '320k');
      }
      if (!ok) {
        // 在线解析失败（超时/无源）：回退到旧曲及旧进度，保持 UI 与实际音频完全一致
        this.playing = prevPlaying;
        this.audioSrc = prevSrc;
        this.currentTime = prevTime;
        this.duration = prevDuration;
        this.showToast(`《${song.title || '该歌曲'}》暂无可用音源，请稍后重试或切换音源`, 5000);
        return;
      }
      this.recordRecentPlay(song);
      this.loadLyric();
    },

    /** 队列项去重标识：优先显式 key，其次 platform:songId，最后歌名+歌手兜底 */

    queueIdOf(this: any, raw: any, local: boolean): string {
      if (!raw) return '';
      const base = String(raw.libraryKey || raw.key || raw.id
        || (raw.platform && raw.songId ? `${raw.platform}:${raw.songId}` : '')
        || `${raw.title || ''}::${raw.artist || ''}`);
      return local ? `${base}|local` : base;
    },

    /** 把任意来源（在线 Song / 曲库条目）包装成统一队列项 */

    makeQueueItem(this: any, raw: any, local = false): QueueItem {
      return {
        id: this.queueIdOf(raw, local),
        title: raw?.title || raw?.key || '未命名歌曲',
        artist: raw?.artist || '',
        album: raw?.album || '',
        cover: raw?.cover || '',
        durationText: raw?.durationText || '',
        raw: raw as Song | LibraryEntry,
        local,
      };
    },

    /**
     * 建立/替换播放队列。autoPlay=false 只更新状态（供单曲点播预处理），
     * true 则从 startIndex 开始播放。
     */

    setQueue(this: any, items: any[], local = false, startIndex = 0, autoPlay = true) {
      const mapped = (items || []).filter(Boolean).map((x) => this.makeQueueItem(x, local));
      this.queue = mapped;
      this.queueIndex = mapped.length ? Math.min(Math.max(startIndex, 0), mapped.length - 1) : -1;
      if (autoPlay && this.queueIndex >= 0) return this.playQueueAt(this.queueIndex);
    },

    /** 播放全部：用该列表替换队列并从第一首开始 */

    playAll(this: any, items: any[], local = false) {
      if (!items?.length) { this.showToast('列表里还没有歌曲'); return; }
      return this.setQueue(items, local, 0, true);
    },

    /** 播放队列指定位置（支持负数回绕），按队列项来源自动走本地/在线播放链路 */

    async playQueueAt(this: any, index: number) {
      const len = this.queue.length;
      if (!len) return;
      const i = ((index % len) + len) % len;
      this.queueIndex = i;
      const item = this.queue[i];
      if (item.local) await this.playLibrarySong(item.raw as LibraryEntry, true);
      else await this.playSong(item.raw as Song, { keepQueue: true });
    },

    /** 加入队列：next=插到当前项之后（下一首播放），end=追加队尾 */

    addToQueue(this: any, raw: any, local = false, position: 'next' | 'end' = 'end') {
      if (!raw) return;
      // 队列为空或尚未播放：直接以此为队列开始播放，避免操作变成静默 no-op
      if (!this.queue.length || !this.playing) {
        this.setQueue([raw], local, 0, true);
        this.showToast(`已开始播放《${raw.title || '该歌曲'}》`);
        return;
      }
      const item = this.makeQueueItem(raw, local);
      const at = position === 'next' ? this.queueIndex + 1 : this.queue.length;
      this.queue.splice(at, 0, item);
      this.showToast(position === 'next'
        ? `下一首播放《${item.title}》`
        : `已加入播放队列 · ${this.queue.length} 首`);
    },

    /** 移除待播项；当前项不可移除（避免播放中队列索引漂移） */

    removeQueueAt(this: any, index: number) {
      if (index <= this.queueIndex || index < 0 || index >= this.queue.length) return;
      const [removed] = this.queue.splice(index, 1);
      this.showToast(`已从队列移除《${removed?.title || '该歌曲'}》`);
    },

    /** 在待播区间内移动：拖拽与上下移按钮共用同一套编辑逻辑 */

    moveQueueItem(this: any, from: number, to: number) {
      const min = this.queueIndex + 1;
      if (from < min || to < min || from >= this.queue.length || to >= this.queue.length || from === to) return;
      const [item] = this.queue.splice(from, 1);
      this.queue.splice(to, 0, item);
    },

    /** 清空待播：当前歌曲继续播放，范围在 toast 里说清楚 */

    clearUpNext(this: any) {
      const n = this.queue.length - this.queueIndex - 1;
      if (n <= 0) { this.showToast('没有待播歌曲'); return; }
      this.queue.splice(this.queueIndex + 1);
      this.showToast(`已清空 ${n} 首待播歌曲，当前播放不受影响`);
    },

    cyclePlayMode(this: any) {
      const order: PlayMode[] = ['loop-all', 'sequence', 'loop-one', 'shuffle'];
      this.playMode = order[(order.indexOf(this.playMode) + 1) % order.length];
      this.showToast(`播放模式：${this.playModeLabel()}`);
    },

    playModeLabel(this: any): string {
      const labels: Record<PlayMode, string> = {
        'loop-all': '列表循环', sequence: '顺序播放', 'loop-one': '单曲循环', shuffle: '随机播放',
      };
      return labels[this.playMode as PlayMode];
    },

    openQueue(this: any) { this.queueOpen = true; },

    closeQueue(this: any) { this.queueOpen = false; },

    toggleQueue(this: any) { this.queueOpen = !this.queueOpen; },

    /** 下一首：auto=true 由播放结束触发、必须遵守模式；手动点击始终回绕 */

    async playNext(this: any, auto = false) {
      if (!this.queue.length || this.queueIndex < 0) {
        if (!auto) this.showToast('队列为空：点「播放全部」或歌曲的「加入队列」建立播放队列');
        return;
      }
      if (this.playMode === 'shuffle' && this.queue.length > 1) {
        const candidates = this.queue.map((_: QueueItem, i: number) => i).filter((i: number) => i !== this.queueIndex);
        await this.playQueueAt(candidates[Math.floor(Math.random() * candidates.length)]);
        return;
      }
      if (this.queueIndex + 1 < this.queue.length) { await this.playQueueAt(this.queueIndex + 1); return; }
      // 已到队尾
      if (this.playMode === 'loop-all' || !auto) { await this.playQueueAt(0); return; }
      if (this.playMode === 'sequence') { this.isPlaying = false; return; }
      await this.playQueueAt(this.queueIndex); // loop-one 自动重播当前
    },

    async playPrev(this: any) {
      if (!this.queue.length || this.queueIndex < 0) { this.showToast('队列为空：点「播放全部」建立播放队列'); return; }
      // 主流播放器约定：播放超过 3 秒时，上一首先回到本曲开头
      if (this.currentTime > 3) { audio.seek(0); this.currentTime = 0; return; }
      if (this.queueIndex > 0) { await this.playQueueAt(this.queueIndex - 1); return; }
      if (this.playMode === 'loop-all' || this.playMode === 'shuffle') await this.playQueueAt(this.queue.length - 1);
      else this.showToast('已经是第一首');
    },

    /** 音频自然结束：单曲循环重播，其余按模式切下一首 */

    async handleEnded(this: any) {
      this.isPlaying = false;
      if (!this.queue.length) return;
      if (this.playMode === 'loop-one') {
        audio.seek(0);
        await audio.toggle(() => this.handlePlayError());
        return;
      }
      await this.playNext(true);
    },

    /** 随便听听：Fisher-Yates 洗牌后取前 N 首，作为队列立即播放 */

    async shuffleLibrary(this: any, limit = 10) {
      const pool = [...this.library];
      if (!pool.length) { this.showToast('曲库还是空的'); return; }
      for (let i = pool.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [pool[i], pool[j]] = [pool[j], pool[i]];
      }
      const picked = pool.slice(0, Math.min(limit, pool.length));
      this.setQueue(picked, true, 0, false);
      this.showToast(`随便听听：已随机抽取 ${picked.length} 首`);
      await this.playQueueAt(0);
    },

    /** 管理员删除曲库条目：同时清掉试听缓存/下载文件与其他音质残留 */

    async deleteLibrarySong(this: any, song: LibraryEntry) {
      if (!this.me?.isAdmin) { this.showToast('只有管理员可以删除曲库歌曲'); return; }
      const ok = window.confirm(`确定删除《${song.title || song.key}》吗？\n将同时删除本地试听缓存与已下载文件，并移除所有歌单引用，此操作不可恢复。`);
      if (!ok) return;
      const r = await api('/api/library/delete', { method: 'POST', body: JSON.stringify({ key: song.key }) });
      if (!r.ok) { this.showToast(r.error || '删除失败', 4000); return; }
      this.library = this.library.filter((x: LibraryEntry) => x.key !== song.key);
      // 同步清理播放队列（本地队列项 id 带 |local 后缀）
      const qi = this.queue.findIndex((x: QueueItem) => x.id === song.key || x.id === `${song.key}|local`);
      if (qi >= 0) {
        this.queue.splice(qi, 1);
        if (qi < this.queueIndex) this.queueIndex -= 1;
        else if (qi === this.queueIndex) this.queueIndex = Math.min(this.queueIndex, this.queue.length - 1);
        if (!this.queue.length) this.queueIndex = -1;
      }
      if (this.playing?.key === song.key) {
        audio.stop();
        this.playing = null;
        this.audioSrc = '';
        this.currentTime = 0;
        this.duration = 0;
        this.isPlaying = false;
        this.playerExpanded = false;
        this.commentDrawer = false;
      }
      this.loadPlaylist();
      this.showToast(`已删除《${song.title || song.key}》及本地文件，共 ${r.data?.removedFiles?.length || 0} 个`, 4000);
    },

    /** 按候选索引解析播放地址并播放（自动换源的核心） */

    async resolveAndPlay(this: any, index: number, quality = '320k'): Promise<boolean> {
      const song = this.playing as any;
      if (!song) return false;
      const list = this.playSources.length ? this.playSources : this.sourcesOf(song);
      if (!list.length) { this.showToast('没有可用的播放来源', 4000); return false; }
      if (index >= list.length) { this.showToast('所有音源均无法播放', 5000); return false; }
      const src = list[index];
      const params = new URLSearchParams({
        platform: src.platform, songId: src.songId,
        quality, sources: JSON.stringify(list),
        title: song.title || '', artist: song.artist || '',
      });
      if (song.key) params.set('key', song.key);
      const r = await api<{ url: string; platform: string; songId: string; quality: string }>('/api/url?' + params.toString());
      if (!r.ok || !r.data?.url) return false;
      const data = r.data;
      // 后端可能换到了另一个平台，同步索引与提示
      const hitIndex = list.findIndex((x: { platform: string; songId: string }) => x.platform === data.platform && x.songId === data.songId);
      this.playSourceIndex = hitIndex >= 0 ? hitIndex : index;
      if (data.platform !== src.platform && this.playSourceIndex > 0) {
        this.showToast(`已自动切换到 ${data.platform.toUpperCase()} 播放`, 3000);
      }
      this.audioSrc = data.url;
      this.currentTime = 0;
      this.duration = 0;
      await audio.setSrc(this.audioSrc, true, () => this.handlePlayError());
      return true;
    },

    /** 当前音频地址是否为本地文件路径（musicUrl() 产出的 /music/... 形态）。
     *  本地文件失效（下载文件被清理/路径迁徙/损坏）时，当前来源「还没在线解析过」，
     *  必须先按同一来源索引走在线重试，而不能直接跳到下一个来源。 */

    audioSrcIsLocal(this: any): boolean {
      return /^\/music\//.test(this.audioSrc || '');
    },

    /** 音频运行时出错（403/404/格式错误）：自动尝试下一个来源 */

    async handlePlayError(this: any) {
      if (this.switchingSource || !this.playing) return;
      // 本地文件播放失败 → 从「当前来源」在线重试（该来源此前只尝试了本地文件，未走在线解析）；
      // 在线地址失败 → 才推进到下一个候选来源。
      // 修复：此前一律 +1，单来源歌曲（如只有 wy 一条来源）会越界，
      // 导致唯一的在线源从未被尝试，界面卡在「播放中但无声」。
      // 典型场景：下载文件被清理后 library.json 仍记着失效的绝对路径。
      this.switchingSource = true;
      try {
        const localFileFailed = this.audioSrcIsLocal();
        const next = localFileFailed ? this.playSourceIndex : this.playSourceIndex + 1;
        const ok = await this.resolveAndPlay(next, '320k');
        if (ok) this.showToast(localFileFailed ? '本地文件不可用，已自动切换到在线音源' : '播放失败，已自动换源', 3000);
      } finally {
        this.switchingSource = false;
      }
    },

    // ---- 播放控制（底部条与展开页共用）----

    togglePlay(this: any) { audio.toggle(() => this.handlePlayError()); },

    seek(this: any, t: number) { audio.seek(t); this.currentTime = t; },

    setVolume(this: any, v: number) { this.volume = v; audio.setVolume(v); },

    togglePlayer(this: any) {
      this.playerExpanded = !this.playerExpanded;
      if (this.playerExpanded) this.commentDrawer = false;
    },
    /** 在底部播放条与侧栏小播放器之间切换（互斥：只显示一处） */

    togglePlayerDock(this: any) {
      this.playerDocked = !this.playerDocked;
      if (this.playerDocked) this.playerExpanded = false; // 停靠侧栏时收起全屏页，避免三种形态叠加
    },
    /** 全屏页 → 切回侧栏小播放器（明确落到侧栏形态） */

    dockPlayerToSide(this: any) {
      this.playerDocked = true;
      this.playerExpanded = false;
    },
    /** 全屏页 → 切回底部播放条（明确落到底部形态） */

    dockPlayerToBottom(this: any) {
      this.playerDocked = false;
      this.playerExpanded = false;
    },

    /** 侧栏抽屉切换（shadcn Sidebar collapsible="icon" 模式）：
     *  收起 → 播放器落底部条；展开 → 若正在播放则停靠侧栏。
     *  状态写 localStorage；html.sidebar-collapsed 类由 App.vue watch 同步驱动 CSS。 */

    toggleSidebarCollapsed(this: any) {
      this.sidebarCollapsed = !this.sidebarCollapsed;
      localStorage.setItem('cfm-sidebar-collapsed', this.sidebarCollapsed ? '1' : '0');
      if (this.sidebarCollapsed) {
        // 收起成窄 rail 后侧栏放不下播放器 → 回到底部条
        this.dockPlayerToBottom();
      } else if (this.playing && !this.playerExpanded) {
        // 展开后优先把播放器放回侧栏；全屏态保持不动
        this.dockPlayerToSide();
      }
    },

    /** 新曲开播时按侧栏形态决定播放器初始位置（用户铁律：展开侧栏优先、收起落底部）。
     *  仅在桌面宽屏（>900px，侧栏非常驻抽屉）生效；窄屏维持底部条不动。
     *  全屏态不动；用户手动 dock 会在下一次切歌时按此规则复位——与「播放器先位于侧栏」一致。 */

    syncDockToSidebar(this: any) {
      if (typeof window === 'undefined' || !window.matchMedia('(min-width: 901px)').matches) return;
      if (this.playerExpanded) return;
      this.playerDocked = !this.sidebarCollapsed;
    },

    // ---- 歌词 ----
};
