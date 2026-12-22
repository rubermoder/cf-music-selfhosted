/** 由 api.js 拆分生成：路由 handler。ctx 由 api-context.js 提供，行为与原内联路由完全一致。 */
import fs from 'node:fs';
import path from 'node:path';
import got from 'got';
import { config } from '../../../config.js';
import { songFileName, audioExt, friendlyBase } from '../../core/naming.js';
import { store } from '../../core/store.js';
import { displayTitle } from '../../core/search.js';
import { findCrossPlatformSources } from '../../core/auto-source.js';
import { prepareSources, tryResolveSources } from '../../core/source-resolve.js';
import { resolveSongCover, applyCover } from '../../core/cover-backfill.js';
import { upgradeCoverUrl, coverScore, isLowResCover } from '../../core/cover-quality.js';
import { embedSidecarLyrics } from '../../core/lyric-embed.js';
import { resolveBilibiliAudio, getBilibiliDetail, proxyUrl } from '../../core/bilibili.js';
import { downloadQueued, tagFile, readMetadata, queueStats } from '../../core/downloader.js';
import { json, parseBody, qualityRank, requireUser } from './api-context.js';
import { localTrackByKey, staticUrlForTrack, qualityOfExt } from '../../core/local-library.js';
import { buildLibraryView, pageLibraryView, statsOfLibrary } from '../../core/library-view.js';

export async function hGetQueue(c) {
  const { req, res } = c;
  if (!requireUser(req, res)) return;
  return json(res, 200, { ok: true, data: queueStats() });
}

export async function hGetLibrary(c) {
  const { req, res } = c;
  if (!requireUser(req, res)) return;
  const lib = store.getLibrary();
  return json(res, 200, { ok: true, data: Object.values(lib) });
}

/**
 * 共享曲库归档视图（分页 / 懒加载共用）：服务端分组排序后只下发当前页。
 * 参数：view=artist|album|song、keyword、sort、asc=1、offset、limit(≤200)
 */
export async function hGetLibraryView(c) {
  const { req, res, url } = c;
  if (!requireUser(req, res)) return;
  const p = url.searchParams;
  const view = ['artist', 'album', 'song'].includes(p.get('view')) ? p.get('view') : 'song';
  const sort = ['recent', 'title', 'artist', 'size'].includes(p.get('sort')) ? p.get('sort') : 'recent';
  const asc = p.get('asc') === '1';
  const offset = Math.max(0, parseInt(p.get('offset') || '0', 10) || 0);
  const limit = Math.max(1, Math.min(parseInt(p.get('limit') || '48', 10) || 48, 200));
  const built = buildLibraryView(Object.values(store.getLibrary()), {
    keyword: p.get('keyword') || '', sort, asc,
  });
  const page = pageLibraryView(built, view, offset, limit);
  return json(res, 200, { ok: true, data: { ...page, stats: built.stats, view, sort, asc } });
}

/** 曲库概览统计：不随搜索/分页变化，管理页与共享曲库页共用 */
export async function hGetLibraryStats(c) {
  const { req, res } = c;
  if (!requireUser(req, res)) return;
  return json(res, 200, { ok: true, data: statsOfLibrary(Object.values(store.getLibrary())) });
}

/** 试听缓存索引（登录用户可读）：供前端本地命中，避免重复下载 128k */
export async function hGetPreviewCache(c) {
  const { req, res } = c;
  if (!requireUser(req, res)) return;
  const index = store.getPreviewCache();
  const entries = Object.values(index).map((e) => ({
    key: e.key, platform: e.platform, songId: e.songId,
    title: e.title, artist: e.artist, album: e.album, cover: e.cover,
    sources: Array.isArray(e.sources) ? e.sources : undefined,
    preview: e.preview, file: e.file, quality: e.quality || '128k',
    size: e.size || e.preview?.size || 0, addedAt: e.addedAt || 0,
  }));
  return json(res, 200, { ok: true, data: entries });
}

export async function hGetUrl(c) {
  const { req, res, url, sourceManager } = c;
  if (!requireUser(req, res)) return;
  const key = url.searchParams.get('key');
  const quality = url.searchParams.get('quality') || '320k';
  const platformParam = url.searchParams.get('platform');
  const songIdParam = url.searchParams.get('songId');
  const titleParam = url.searchParams.get('title') || '';
  const artistParam = url.searchParams.get('artist') || '';
  let sources = [];
  try { sources = JSON.parse(url.searchParams.get('sources') || '[]'); } catch { sources = []; }

  // 本地曲库（local:<id>）：直接返回 CD2 /static 直链，不经过在线音源
  if (platformParam === 'local' || String(key || '').startsWith('local:')) {
    const track = localTrackByKey(String(key || '').startsWith('local:') ? key : `local:${songIdParam}`);
    if (!track) return json(res, 404, { ok: false, error: '本地曲库中没有这首歌' });
    return json(res, 200, {
      ok: true,
      data: {
        url: staticUrlForTrack(track),
        quality: qualityOfExt(track.ext),
        platform: 'local',
        songId: String(track.songId),
      },
    });
  }

  const lib = store.getLibrary();
  const song = key ? lib[key] : null;

  // 组装候选：显式 sources 优先，其次 platform+songId 参数，最后曲库条目自身
  const candidates = [];
  const push = (p, sid) => {
    if (p && sid && !candidates.some((c) => c.platform === p && c.songId === sid)) candidates.push({ platform: p, songId: sid });
  };
  for (const s of sources) push(s?.platform, s?.songId);
  push(platformParam, songIdParam);
  if (song) {
    for (const s of (song.sources || [])) push(s?.platform, s?.songId);
    push(song.platform, song.songId);
  }
  if (!candidates.length) return json(res, 400, { ok: false, error: '缺少播放来源' });
  const wantTitle = titleParam || song?.title || '';
  const wantArtist = artistParam || song?.artist || '';

  // 歌手预指令重排 + 提前跨平台补源：与 /api/library/add 共用同一地基策略
  const prepared = await prepareSources({ candidates, title: wantTitle, artist: wantArtist, scope: 'artist-hint:url' });
  candidates.length = 0;
  candidates.push(...prepared);

  const errors = [];
  const qualities = [...new Set([quality, '128k'])];
  const resolveViaSourceManager = async (c, q) => {
    const playUrl = await sourceManager.getMusicUrl(c.platform, c.songId, q);
    return playUrl ? { playUrl } : null;
  };
  const resolved = await tryResolveSources(candidates, qualities, resolveViaSourceManager, { errors });
  if (resolved) {
    return json(res, 200, {
      ok: true,
      data: { url: resolved.playUrl, quality: resolved.quality, platform: resolved.platform, songId: String(resolved.songId) },
    });
  }
  // B站内置适配器：返回本地代理地址，浏览器 audio 无需自定义 Referer 即可播放
  for (const c of candidates) {
    if (c.platform === 'bili') {
      try {
        const r = await resolveBilibiliAudio(c.songId);
        if (r?.url) return json(res, 200, { ok: true, data: { url: proxyUrl(c.songId), quality: '128k', platform: 'bili', songId: String(c.songId), format: r.format } });
      } catch (err) { errors.push(`bili: ${err.message}`); }
    }
  }
  // 跨平台自动补源：已知来源全失败时，按歌名+歌手搜索同曲其它平台再解析一轮
  if (wantTitle && wantArtist) {
    try {
      const extra = await findCrossPlatformSources({ title: wantTitle, artist: wantArtist, exclude: candidates });
      if (extra.length) {
        console.log(`[auto-source:url] ${wantTitle} - ${wantArtist}: 补源 ${extra.map((s) => s.platform).join('/')}`);
        const hit = await tryResolveSources(extra, qualities, resolveViaSourceManager, { errors, limit: extra.length });
        if (hit) {
          return json(res, 200, {
            ok: true,
            data: { url: hit.playUrl, quality: hit.quality, platform: hit.platform, songId: String(hit.songId), autoMatched: true },
          });
        }
      }
    } catch (err) {
      console.warn(`[auto-source:url] 补源异常(${wantTitle}): ${err.message}`);
    }
  }
  return json(res, 502, { ok: false, error: `所有音源均解析失败：${errors.slice(0, 3).join(' | ')}` });
}

export async function hGetBiliDetail(c) {
  const { req, res, url } = c;
  if (!requireUser(req, res)) return;
  const bvid = url.searchParams.get('bvid') || '';
  if (!bvid) return json(res, 400, { ok: false, error: '缺少 bvid' });
  try {
    return json(res, 200, { ok: true, data: await getBilibiliDetail(bvid) });
  } catch (err) {
    return json(res, 502, { ok: false, error: `B站详情失败: ${err.message}` });
  }
}

export async function hGetBiliAudio(c) {
  const { req, res, url } = c;
  if (!requireUser(req, res)) return;
  const songId = url.searchParams.get('songId') || '';
  if (!songId) return json(res, 400, { ok: false, error: '缺少 songId' });
  try {
    const r = await resolveBilibiliAudio(songId);
    const headers = { ...r.headers };
    if (req.headers.range) headers.Range = req.headers.range;
    const upstream = got.stream(r.url, { headers, timeout: { request: 30000 }, retry: { limit: 1 } });
    let headWritten = false;
    upstream.on('response', (resp) => {
      if (headWritten) return;
      headWritten = true;
      // 透传上游状态码（Range 请求为 206）与关键头，浏览器才能正确拖动进度
      const outHeaders = {
        'Content-Type': 'audio/mp4',
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*',
      };
      for (const h of ['content-range', 'content-length']) {
        if (resp.headers[h]) outHeaders[h] = resp.headers[h];
      }
      res.writeHead(resp.statusCode || 200, outHeaders);
    });
    upstream.on('error', (err) => {
      if (!headWritten) {
        res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: `B站音频流失败: ${err.message}` }));
      } else {
        res.destroy(err);
      }
    });
    upstream.pipe(res);
    return;
  } catch (err) {
    return json(res, 502, { ok: false, error: `B站音频解析失败: ${err.message}` });
  }
}

export async function hPostLibraryAdd(c) {
  const { req, res, url, sourceManager } = c;
  const user = requireUser(req, res);
  if (!user) return;
  const body = await parseBody(req);
  const mode = body.mode === 'preview' ? 'preview' : 'download';
  const requestedQuality = mode === 'preview' ? '128k' : (body.quality || '320k');
  const { title, artist, album } = body;

  // 候选来源：前端把同歌合并的所有来源都传过来，首选排第一。
  // 某个平台通道临时不可用时，自动回退到其它来源，避免用户点了没反应。
  const candidates = [];
  const pushCandidate = (p, s, q = []) => {
    if (!p || !s) return;
    if (!candidates.some((c) => c.platform === p && c.songId === s)) {
      candidates.push({ platform: p, songId: s, qualities: Array.isArray(q) ? q : [] });
    }
  };
  if (Array.isArray(body.sources)) {
    for (const s of body.sources) pushCandidate(s?.platform, s?.songId, s?.qualities);
  }
  pushCandidate(body.platform, body.songId, body.qualities);
  if (!candidates.length) return json(res, 400, { ok: false, error: '缺少平台或歌曲ID' });

  // 候选准备：与 /api/url 共用同一策略（去重 + 歌手预指令重排 + 提前补源）。
  // 放在去重/本地复用逻辑之前，仅影响「需要真正联网解析」的候选顺序，不改变本地命中结果。
  const prepared = await prepareSources({ candidates, title, artist, scope: 'artist-hint' });
  candidates.length = 0;
  candidates.push(...prepared);

  const lib = store.getOnlineLibrary();
  const incomingCover = upgradeCoverUrl(body.cover);

  /**
   * 选封面：先同源升级小图（酷我 120→500 等，不会串台）；
   * 仍低清时按严格歌名+歌手跨源找高清图，2.5 秒超时不影响播放，
   * 结果写回 albums.json，下次播放直接命中新地址。
   */
  async function bestCover(current, meta) {
    const normalized = upgradeCoverUrl(current || '');
    let best = coverScore(incomingCover) > coverScore(normalized) ? incomingCover : normalized;
    if (!isLowResCover(best)) return best;
    const probe = { key: meta.key, platform: meta.platform, songId: meta.songId, title, artist, album, cover: best };
    try {
      const hit = await Promise.race([
        resolveSongCover(probe, { force: true }),
        new Promise((r) => setTimeout(() => r(null), 2500)),
      ]);
      if (hit?.cover) {
        applyCover(probe, hit);
        best = probe.cover || best;
      }
    } catch { /* 补图失败不影响播放 */ }
    return best;
  }

  /**
   * 已有高音质下载版时清理低音质试听缓存：删 preview 文件 + 清空槽位，
   * 让 file / 试听 / Subsonic 一律命中 download。老数据里两者可能指向同一文件，只清槽位不误删。
   */
  function purgePreviewAfterDownload(entry) {
    if (!entry?.download?.file) return false;
    const p = entry.preview?.file;
    if (p && p !== entry.download.file) {
      try { if (fs.existsSync(p)) fs.unlinkSync(p); } catch { /* 删除失败不影响播放 */ }
    }
    if (entry.file === p) entry.file = entry.download.file;
    if (!entry.preview) return false;
    entry.preview = null;
    return true;
  }

  // 试听优化：任一候选来源已有下载文件时，直接复用高音质文件，不再生成/占用 preview
  // 复用命中后统一走这段返回，避免重复代码
  const reuseDownload = async (k, e, d, c, reuseMode = 'preview') => {
    const nextCover = await bestCover(e.cover, { key: k, platform: c?.platform || e.platform, songId: c?.songId || e.songId });
    if (nextCover && coverScore(nextCover) >= coverScore(e.cover)) e.cover = nextCover;
    purgePreviewAfterDownload(e); // 已有下载版：清掉历史遗留的低音质试听缓存
    store.saveLibrary(lib);
    return json(res, 200, {
      ok: true,
      data: { ...e, dedup: true, mode: reuseMode, quality: d.quality, playFile: d.file, fromDownload: true },
    });
  };
  // 1) 精确来源命中（同一 platform:songId）：仅 preview 需要，避免试听重复生成 128k
  if (mode === 'preview') {
    let hit = false;
    for (const c of candidates) {
      const k = store.songKey(c.platform, c.songId);
      const e = lib[k];
      const d = e?.download;
      if (d?.file && fs.existsSync(d.file)) { hit = true; return await reuseDownload(k, e, d, c, mode); }
    }
  }
  // 2) 跨平台回退：同一首歌在不同平台 ID 不同（如网易 wy:1903149553 与酷我 kw:203270215），
  //    精确 ID 命中不到时，按「歌名归一化 + 主歌手严格相等」在曲库已下载条目里找同歌。
  //    preview：直接复用已下载高音质文件；download：仅当已有音质 >= 请求音质才复用，
  //    避免挡住用户升级更高音质（如已下 320k 再点 FLAC）。修复在线搜索专辑重下已下载整张的问题。
  //    匹配足够严格（主歌手必须一致 + 排除翻唱/DJ/Live 等衍生版本），不会串台。
  if (title && artist) {
    const normTitle = (s) => String(s || '').toLowerCase()
      .replace(/[\s\-_·•&，,、/\\（）()\[\]【】"'`：:]/g, '')
      .replace(/(live|现场版|演唱会|伴奏|inst\.?|remix|dj|翻唱|cover|抖音|加速|降调|升调)/gi, '').trim();
    const mainArtist = (s) => normTitle(String(s || '').split(/[\/、,，&]/)[0]);
    const wantT = normTitle(title), wantA = mainArtist(artist);
    if (wantT && wantA) {
      for (const [k, e] of Object.entries(lib)) {
        const d = e?.download;
        if (!d?.file || !fs.existsSync(d.file)) continue;
        if (normTitle(e.title) !== wantT || mainArtist(e.artist) !== wantA) continue;
        if (mode === 'download' && qualityRank(d.quality) < qualityRank(requestedQuality)) continue;
        return await reuseDownload(k, e, d, { platform: e.platform, songId: e.songId }, mode);
      }
    }
  }

  // 先看任一候选来源是否已存过该用途的文件 → 去重复用
  // 试听(preview)查独立缓存索引，不再查共享曲库的 preview 槽（试听与曲库彻底分离）
  const previewCache = mode === 'preview' ? store.getPreviewCache() : null;
  for (const c of candidates) {
    const k = store.songKey(c.platform, c.songId);
    // preview：命中独立缓存条目；download：仍查共享曲库
    const e = mode === 'preview' ? previewCache[k] : lib[k];
    const slot = mode === 'preview'
      ? (e?.preview || (e?.file ? { file: e.file, quality: e.quality } : null))
      : e?.[mode];
    if (!slot?.file || !fs.existsSync(slot.file)) continue;

    // 下载必须「音质达标」才复用：已有低音质不能挡住用户下更高音质。
    // 典型坑：试听的 128k 被错登记进 download 槽，点 FLAC 却提示「已存在，复用 128k」。
    // preview 模式固定 128k，命中即可复用，不做门槛判断。
    if (mode === 'download' && qualityRank(slot.quality) < qualityRank(requestedQuality)) continue;
    // 下载槽文件必须真的落在 download 目录；误指向 preview 的历史脏数据不予复用，
    // 后续会按请求音质重新下载并覆盖该槽位（自愈）。
    if (mode === 'download') {
      const downloadDir = path.resolve(config.paths.download) + path.sep;
      if (!path.resolve(slot.file).startsWith(downloadDir)) continue;
    }

    const nextCover = await bestCover(e.cover, { key: k, platform: c.platform, songId: c.songId });
    if (nextCover && coverScore(nextCover) >= coverScore(e.cover)) e.cover = nextCover;

    if (mode === 'preview') {
      // 命中试听缓存：只更新索引，绝不写共享曲库
      store.savePreviewCache(previewCache);
      return json(res, 200, {
        ok: true,
        data: { ...e, dedup: true, mode, quality: slot.quality || '128k', playFile: slot.file, fromPreviewCache: true },
      });
    }

    e.refCount = (e.refCount || 0) + 1;
    if (Array.isArray(body.sources) && body.sources.length && !e.sources?.length) {
      e.sources = body.sources.map((s) => ({ platform: s.platform, songId: s.songId }));
    }
    if (mode === 'download') purgePreviewAfterDownload(e);
    lib[k] = e;
    store.saveLibrary(lib);
    return json(res, 200, { ok: true, data: { ...e, dedup: true, mode, quality: slot.quality, playFile: slot.file } });
  }

  // 逐个来源、逐档音质尝试，取第一个解析成功的结果（策略由 source-resolve 统一提供）
  const fallbackQ = mode === 'preview'
    ? ['128k']
    : [...new Set([requestedQuality, '128k'])];
  const errors = [];
  const resolveOne = async (c, q) => {
    if (c.platform === 'bili') {
      // B站：内置适配器解析直链，下载必须带 Referer（否则 CDN 403）
      const r = await resolveBilibiliAudio(c.songId);
      return r?.url ? { playUrl: r.url, headers: r.headers } : null;
    }
    const playUrl = await sourceManager.getMusicUrl(c.platform, c.songId, q);
    return playUrl ? { playUrl } : null;
  };
  const resolveFrom = (list) => tryResolveSources(list, fallbackQ, resolveOne, { errors });

  let resolved = await resolveFrom(candidates);

  // 跨平台自动补源：已知来源全部失败时（如网易无版权、歌单只带网易 ID），
  // 用「歌名 + 歌手」跨平台搜索同一首歌的其它平台来源，再解析一轮。
  // 严格匹配歌名+主歌手且排除翻唱/伴奏，宁可不换也不串台；命中后 sources 写回曲库，
  // 下次播放直接命中。搜索失败/无匹配一律降级为原 502，不影响主链路。
  if (!resolved && title && artist) {
    try {
      const extra = await findCrossPlatformSources({ title, artist, exclude: candidates });
      if (extra.length) {
        console.log(`[auto-source] ${title} - ${artist}: 补源 ${extra.map((s) => s.platform).join('/')}`);
        resolved = await resolveFrom(extra);
        if (resolved) {
          // 把补出的来源并入候选，写回 entry.sources 供下次直接命中/评论歌词按能力切换
          for (const s of extra) {
            if (!candidates.some((c) => c.platform === s.platform && c.songId === s.songId)) {
              candidates.push(s);
            }
          }
        }
      }
    } catch (err) {
      console.warn(`[auto-source] 补源流程异常(${title}): ${err.message}`);
    }
  }
  if (!resolved) {
    return json(res, 502, { ok: false, error: `所有音源均解析失败：${errors.slice(0, 3).join(' | ')}` });
  }

  const { platform, songId, quality, playUrl, headers: dlHeaders } = resolved;
  const key = store.songKey(platform, songId);
  const entry = lib[key] || {};
  const fallbackNote = (platform !== body.platform || songId !== body.songId)
    ? { fallbackFrom: { platform: body.platform, songId: body.songId } }
    : {};

  // 友好文件名「歌名 - 歌手_音质.ext」；去重仍由 library.json 的「平台:ID」键负责
  // B站音频流是 mp4a（m4a 容器），按 128k 会误判成 mp3，需强制 .m4a
  const ext = platform === 'bili' ? 'm4a' : audioExt(quality);
  const dir = mode === 'preview' ? config.paths.preview : config.paths.download;
  const fileName = songFileName({ title, artist, platform, songId, quality, lib }, ext);
  const dest = path.join(dir, fileName);
  try {
    await downloadQueued(playUrl, dest, dlHeaders); // p-queue 限流，避免 NAS 内存打满
  } catch (err) {
    return json(res, 502, { ok: false, error: `下载失败: ${err.message}` });
  }

  await tagFile(dest, { title, artist, album }); // 洗版：写 ID3 标签
  const meta = await readMetadata(dest);
  const stat = fs.statSync(dest);
  const fileInfo = {
    file: dest, quality, size: stat.size,
    duration: meta.duration || undefined, bitrate: meta.bitrate || undefined,
  };

  entry.key = key;
  entry.platform = platform;
  entry.songId = songId;
  // 展示标题去掉与歌手重复的版本后缀（苏打绿版），保留 Live/女声版等有效标注
  entry.title = displayTitle(entry.title || title, artist);
  entry.artist = entry.artist || artist;
  entry.album = entry.album || album;
  const nextCover = await bestCover(entry.cover, { key, platform, songId });
  if (nextCover) entry.cover = nextCover;
  // 保存这首歌的所有候选来源，供评论/歌词按平台能力智能切换
  entry.sources = candidates.map((c) => ({ platform: c.platform, songId: c.songId }));
  entry.addedAt = entry.addedAt || Date.now();
  entry.addedBy = entry.addedBy || user.id;

  if (mode === 'preview') {
    // 试听：写独立缓存索引，绝不污染共享曲库；写后按上限淘汰最旧缓存
    const cacheEntry = {
      key, platform, songId, title: entry.title, artist: entry.artist, album: entry.album,
      cover: entry.cover, sources: entry.sources,
      preview: fileInfo, file: dest, quality: '128k', size: stat.size,
      addedAt: Date.now(),
    };
    const idx = store.getPreviewCache();
    idx[key] = cacheEntry;
    store.savePreviewCache(idx);
    const pruned = store.prunePreviewCache();
    if (pruned.evicted.length) console.log(`[preview-cache] 容量淘汰 ${pruned.evicted.length} 首，释放 ${Math.round(pruned.freedBytes / 1048576)}MB`);
    entry.preview = fileInfo; // 返回给前端播放用（不落库）
    entry.file = dest;
    entry.quality = '128k';
    entry.size = stat.size;
  } else {
    // 下载：写共享曲库（download 槽），高音质到手即删低音质试听缓存
    entry[mode] = fileInfo;
    entry.file = entry.download?.file || dest;
    entry.quality = entry.download?.quality || quality;
    entry.size = entry.download?.size || stat.size;
    entry.duration = entry.download?.duration || fileInfo.duration;
    entry.bitrate = entry.download?.bitrate || fileInfo.bitrate;
    entry.refCount = (entry.refCount || 0) + 1;
    purgePreviewAfterDownload(entry);
    lib[key] = entry;
    store.saveLibrary(lib);
    // 共享曲库已有高音质，独立试听缓存里的同 key 条目一并清掉（文件+索引，避免重复占用）
    const idx = store.getPreviewCache();
    if (idx[key]) {
      const f = idx[key]?.preview?.file || idx[key]?.file;
      try {
        const previewRoot = path.resolve(config.paths.preview) + path.sep;
        if (f && path.resolve(f).startsWith(previewRoot) && fs.existsSync(f) && f !== dest) fs.unlinkSync(f);
      } catch { /* 忽略 */ }
      delete idx[key];
      store.savePreviewCache(idx);
    }
  }
  // 下载完成即把同源歌词存成同名 .lrc 旁车文件（随音频走、完全离线）。
  // 加 8s 超时：歌词抓取最多拖慢一首 8s，超时则跳过（专辑串行下载不被长期阻塞）。
  if (mode === 'download') {
    await Promise.race([
      embedSidecarLyrics({ audioFile: dest, platform, songId, title, artist, sources: candidates }),
      new Promise((r) => setTimeout(r, 8000)),
    ]).catch(() => {});
  }
  return json(res, 200, { ok: true, data: { ...entry, dedup: false, mode, quality, ...fallbackNote } });
}

export async function hPostLibraryDelete(c) {
  const { req, res } = c;
  const user = requireUser(req, res);
  if (!user) return;
  if (!user.isAdmin) return json(res, 403, { ok: false, error: '需要管理员权限' });
  const body = await parseBody(req);
  const key = String(body.key || '');
  if (key.startsWith('local:')) {
    return json(res, 403, { ok: false, error: '本地曲库来自只读网盘，不能在 CF Music 中删除' });
  }
  const lib = store.getOnlineLibrary();
  const entry = lib[key];
  if (!entry) return json(res, 404, { ok: false, error: '曲库中没有这首歌' });
  if (entry.platform === 'local' || entry.readonly) {
    return json(res, 403, { ok: false, error: '本地曲库来自只读网盘，不能在 CF Music 中删除' });
  }

  // 只删除曲库目录内的文件；其他条目仍在引用的同名文件一律保留
  const musicRoot = path.resolve(config.paths.music) + path.sep;
  const protectedFiles = new Set();
  for (const [k, e] of Object.entries(lib)) {
    if (k === key) continue;
    for (const f of [e?.file, e?.download?.file, e?.preview?.file]) {
      if (f) protectedFiles.add(path.resolve(String(f)));
    }
  }
  const candidates = new Set();
  const add = (f) => {
    if (!f) return;
    const abs = path.resolve(String(f));
    if (abs.startsWith(musicRoot) && !protectedFiles.has(abs)) candidates.add(abs);
  };
  add(entry.file);
  add(entry.download?.file);
  add(entry.preview?.file);

  // 新命名不含音质，但早期「歌名 - 歌手_320k.mp3」等残留也要清掉
  const base = friendlyBase(entry.title, entry.artist);
  const idTag = `${String(entry.platform || '').toLowerCase()}${String(entry.songId || '').slice(-8)}`;
  for (const dir of [config.paths.preview, config.paths.download]) {
    let names = [];
    try { names = fs.readdirSync(dir); } catch { continue; }
    for (const name of names) {
      const stem = name.replace(/\.[^.]+$/, '');
      if (stem === base || stem.startsWith(base + '_') || stem.startsWith(base + '_' + idTag)) {
        add(path.join(dir, name));
      }
    }
  }

  const removedFiles = [];
  for (const f of candidates) {
    try {
      fs.unlinkSync(f);
      removedFiles.push(path.relative(config.paths.music, f));
    } catch (err) {
      if (err.code !== 'ENOENT') console.warn('[library/delete] 删除文件失败', f, err.message);
    }
  }

  delete lib[key];
  store.saveLibrary(lib);

  // 引用式歌单：清掉所有用户歌单里的失效 key
  const all = store.getPlaylists();
  let changed = false;
  for (const [uid, pl] of Object.entries(all)) {
    let dirty = false;
    if (Array.isArray(pl?.favorite) && pl.favorite.includes(key)) {
      pl.favorite = pl.favorite.filter((k) => k !== key);
      dirty = true;
    }
    for (const [name, keys] of Object.entries(pl?.lists || {})) {
      if (Array.isArray(keys) && keys.includes(key)) {
        pl.lists[name] = keys.filter((k) => k !== key);
        dirty = true;
      }
    }
    if (pl?.meta && Object.prototype.hasOwnProperty.call(pl.meta, key)) {
      delete pl.meta[key];
      dirty = true;
    }
    if (dirty) { all[uid] = pl; changed = true; }
  }
  if (changed) store.savePlaylists(all);

  return json(res, 200, { ok: true, data: { key, removedFiles } });
}
