/**
 * 多平台搜索模块
 *
 * 设计说明：
 * - 洛雪官方自定义源规范中，源脚本只有 musicUrl/lyric/pic 动作，**没有搜索能力**。
 *   搜索由洛雪内置的 musicSdk 完成（lyswhut/lx-music-desktop，Apache-2.0）。
 * - 本模块复用洛雪内置音源的搜索接口地址与数据解析逻辑（musicSdk 各平台目录下的 musicSearch.js），
 *   用项目已有的 got 重写其 Electron 专用请求层（request.js 依赖 needle/tunnel/process.versions.app，无法直接用）。
 * - 输出统一结构：{ key, platform, songId, title, artist, album, duration, qualities }
 *   其中 songId 是"传给音源解析播放链接的 ID"，各平台形态不同：
 *     wy → 网易数字 ID；kw → 酷我 MUSICRID 数字；kg → FileHash
 * - 搜索结果不落库，只有用户点"收藏/下载"时才写入共享曲库。
 */
import { LYRIC_MEM_TTL_MS as LYRIC_CACHE_TTL } from './cache-config.js';
import NcmApi from 'NeteaseCloudMusicApi';
import got from 'got';
import { COVER_PRIORITY } from './album-cover.js';
import { upgradeCoverUrl } from './cover-quality.js';
import { rank as platformRank } from './platform-health.js';
import { searchBilibili } from './bilibili.js';
import { splitVersion, firstArtist, formatDuration } from './text-utils.js';
import { zzcSign, randomSearchId } from './qq-sign.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; WOW64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/69.0.3497.100 Safari/537.36';

/** 统一歌手字段：新版 API 用 ar，旧版用 artists */
function artistNames(song) {
  const list = song.ar || song.artists || [];
  return list.map((a) => a.name).join(' / ') || '未知';
}

/** 平台中文名 */
export const PLATFORM_NAMES = {
  wy: '网易云',
  kw: '酷我',
  kg: '酷狗',
  tx: 'QQ音乐',
  mg: '咪咕',
  bili: '哔哩哔哩',
};

/**
 * 曲库展示用标题：去掉与歌手重复的版本后缀（如苏打绿的「苏打绿版」），
 * 但保留 Live / 女声版 等真正有区分意义的标注。
 */
export function displayTitle(rawTitle, artist) {
  const { title, versions } = splitVersion(rawTitle);
  const kept = stripRedundantVersion(versions.join(' · '), artist);
  return kept ? `${title} (${kept})` : title;
}

/**
 * 隐藏与歌手名重复的版本标签：如歌手"苏打绿"的"苏打绿版"属于冗余。
 * 只去掉"版/重制/重录"等词尾后完全等于某个歌手名才隐藏，
 * 保留 Live、Live in summer、女声版等有区分意义的标签。
 */
export function stripRedundantVersion(version, artist) {
  if (!version) return '';
  const artists = String(artist || '')
    .split(/[\/、,，&]/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (!artists.length) return version;
  const kept = String(version)
    .split('·')
    .map((s) => s.trim())
    .filter(Boolean)
    .filter((part) => {
      const core = part.toLowerCase().replace(/(版|重制|重录|现场|演唱会)$/i, '').trim();
      // 去掉词尾后是纯歌手名 → 冗余，隐藏
      return !artists.includes(core) && !artists.some((a) => part.toLowerCase() === `${a}版`);
    });
  return kept.join(' · ');
}

/** 统一构造搜索结果项 */
function item(platform, songId, title, artist, album, durationMs, qualities = [], cover = '') {
  const t = splitVersion(title);
  const a = splitVersion(album);
  return {
    key: `${platform}:${songId}`,
    platform,
    platformName: PLATFORM_NAMES[platform] || platform,
    songId: String(songId),
    title: t.title || title,
    version: t.versions.join(' · '),
    artist,
    album: a.title,
    duration: durationMs || 0,
    durationText: formatDuration(durationMs),
    qualities,
    cover: upgradeCoverUrl(cover),
  };
}

/** 网易云：复用 NeteaseCloudMusicApi（移植自洛雪 wy/musicSearch.js 的对等能力） */
async function searchNetease(keyword, limit = 20) {
  const r = await NcmApi.cloudsearch({ keywords: keyword, limit, type: 1, offset: 0 });
  const songs = r?.body?.result?.songs || [];
  return songs.map((s) => item(
    'wy', s.id, s.name, artistNames(s), s.al?.name || s.album?.name || '', s.duration || s.dt || 0,
    [], s.al?.picUrl || s.album?.picUrl || '',
  ));
}

/** 酷我：移植洛雪 kw/musicSearch.js（http://search.kuwo.cn/r.s） */
async function searchKuwo(keyword, limit = 20) {
  const url = 'http://search.kuwo.cn/r.s?client=kt'
    + `&all=${encodeURIComponent(keyword)}&pn=0&rn=${limit}`
    + '&uid=794762570&ver=kwplayer_ar_9.2.2.1&vipver=1&show_copyright_off=1'
    + '&newver=1&ft=music&cluster=0&strategy=2012&encoding=utf8'
    + '&rformat=json&vermerge=1&mobi=1&issubtitle=1';
  const resp = await got(url, { headers: { 'User-Agent': UA }, timeout: { request: 12000 }, responseType: 'text' });
  // 酷我返回体可能带 padding，截取 JSON 部分
  let text = resp.body.trim();
  const s = text.indexOf('{');
  const e = text.lastIndexOf('}');
  if (s >= 0 && e > s) text = text.slice(s, e + 1);
  const data = JSON.parse(text);
  const list = data.abslist || [];
  return list.filter((x) => x.MUSICRID).map((x) => {
    // 解析 N_MINFO 里的音质档位（洛雪 regExps.mInfo）
    const qualities = [];
    const re = /level:(\w+),bitrate:(\d+),format:(\w+),size:([\w.]+)/g;
    let m;
    while ((m = re.exec(x.N_MINFO || '')) !== null) {
      const map = { '4000': 'flac24bit', '2000': 'flac', '320': '320k', '128': '128k' };
      if (map[m[2]]) qualities.push(map[m[2]]);
    }
    return item(
      'kw',
      x.MUSICRID.replace('MUSIC_', ''),
      x.SONGNAME || '',
      x.ARTIST || '',
      x.ALBUM || '',
      (parseInt(x.DURATION, 10) || 0) * 1000,
      [...new Set(qualities)],
      x.hts_MVPIC || (x.web_albumpic_short ? `https://img1.kuwo.cn/star/albumcover/${x.web_albumpic_short}` : ''),
    );
  });
}

/** 酷狗：移植洛雪 kg/musicSearch.js（http://songsearch.kugou.com/song_search_v2） */
async function searchKugou(keyword, limit = 20) {
  const url = 'http://songsearch.kugou.com/song_search_v2?platform=AndroidFilter&iscorrection=1'
    + `&keyword=${encodeURIComponent(keyword)}&hifiquality=0&pagesize=${limit}`
    + '&PrivilegeFilter=0&page=1';
  const { body } = await got(url, { headers: { 'User-Agent': UA }, timeout: { request: 12000 }, responseType: 'json' });
  if (!body || body.error_code !== 0) return [];
  const lists = body.data?.lists || [];
  const out = [];
  const seen = new Set();
  const push = (x) => {
    if (!x) return;
    const id = x.FileHash || x.Audioid;
    if (!id || seen.has(id)) return;
    seen.add(id);
    const qualities = [];
    if (x.FileSize) qualities.push('128k');
    if (x.HQFileSize) qualities.push('320k');
    if (x.SQFileSize) qualities.push('flac');
    if (x.ResFileSize) qualities.push('flac24bit');
    // 音源取 hash 优先：默认用 128k 的 FileHash，下载时可按音质覆盖
    const cover = (x.Image || '').replace('{size}', '300');
    out.push(item('kg', id, x.SongName || '', x.SingerName || '', x.AlbumName || '', (x.Duration || 0) * 1000, qualities, cover));
  };
  lists.forEach((x) => {
    push(x);
    (x.Grp || []).forEach(push);
  });
  return out;
}

/** QQ音乐：移植洛雪 tx/musicSearch.js + tx/utils/crypto.js 的 zzcSign 签名 */
async function searchTencent(keyword, limit = 20) {
  const data = {
    comm: { _channelid: '0', _os_version: '6.2.9200-2', ct: '19', cv: '2151',
      guid: '1F70E520B2EAA7D25E11760783C53CA9', patch: '118', psrf_access_token_expiresAt: 0,
      psrf_qqaccess_token: '', psrf_qqopenid: '', psrf_qqunionid: '', tmeAppID: 'qqmusic',
      tmeLoginType: 0, uin: '0', wid: '7223299733393904640' },
    'music.search.SearchCgiService': {
      module: 'music.search.SearchCgiService', method: 'DoSearchForQQMusicDesktop',
      param: { grp: 1, num_per_page: limit, page_num: 1, query: keyword,
        remoteplace: 'txt.newclient.top', search_type: 0, searchid: randomSearchId() },
    },
  };
  const json = JSON.stringify(data);
  const sign = zzcSign(json);
  const { body } = await got.post(`https://u.y.qq.com/cgi-bin/musics.fcg?sign=${sign}`, {
    headers: { 'User-Agent': 'QQMusic 14090508(android 12)', 'Content-Type': 'application/json' },
    body: json,
    timeout: { request: 12000 }, responseType: 'json',
  });
  const req = body?.['music.search.SearchCgiService'];
  if (!req || req.code !== 0) return [];
  const songList = req.data?.body?.song?.list || req.data?.song?.list || [];
  return songList.map((x) => {
    const qualities = [];
    if (x.file?.size_128mp3) qualities.push('128k');
    if (x.file?.size_320mp3) qualities.push('320k');
    if (x.file?.size_flac) qualities.push('flac');
    if (x.file?.size_hires) qualities.push('flac24bit');
    const albumMid = x.album?.mid;
    const cover = albumMid ? `https://y.qq.com/music/photo_new/T002R300x300M000${albumMid}.jpg` : '';
    return item('tx', x.mid || x.id, x.title || '', (x.singer || []).map((s) => s.name).join(' / '),
      x.album?.name || '', (x.interval || 0) * 1000, qualities, cover);
  });
}

/** 咪咕：移植洛雪 mg 搜索接口（app.c.nf.migu.cn，v3 jadeite 现已返回 411，改用仍可用的老接口） */
async function searchMigu(keyword, limit = 20) {
  const switchParam = encodeURIComponent(JSON.stringify({ song: 1, album: 0 }));
  const url = 'https://app.c.nf.migu.cn/MIGUM2.0/v1.0/content/search_all.do'
    + `?isCopyright=1&isCorrect=1&pageNo=1&pageSize=${limit}`
    + `&searchSwitch=${switchParam}&sort=0&text=${encodeURIComponent(keyword)}`;
  const { body } = await got(url, { headers: { 'User-Agent': 'okhttp/3.9.1' }, timeout: { request: 12000 }, responseType: 'json' });
  if (body?.code !== '000000') return [];
  const groups = body?.songResultData?.resultList || [];
  const out = [];
  for (const group of groups) {
    for (const x of group) {
      const qualities = [];
      for (const f of x.rateFormats || []) {
        if (f.format === '000019' || f.formatType === 'LQ') qualities.push('128k');
        if (f.format === '000020' || f.formatType === 'HQ') qualities.push('320k');
        if (f.formatType === 'SQ' || f.fileType === 'flac') qualities.push('flac');
      }
      const cover = x.albums?.[0]?.img || x.albumImg || x.img || '';
      out.push(item('mg', x.copyrightId || x.id, x.name || '',
        (x.singers || []).map((s) => s.name).join(' / '),
        x.albums?.[0]?.name || '', 0, [...new Set(qualities)], cover));
      if (out.length >= limit) return out;
    }
  }
  return out;
}

const SEARCHERS = {
  wy: searchNetease,
  kw: searchKuwo,
  kg: searchKugou,
  tx: searchTencent,
  mg: searchMigu,
  bili: searchBilibili, // 哔哩哔哩（视频源，复用 bilibili.js 的 WBI 能力）
};

/** 平台是否有内置搜索器（供 platform-health 冷启动探测判断，避免无搜索器平台误报） */
export function hasSearcher(platform) {
  return typeof SEARCHERS[platform] === 'function';
}

/**
 * 同一首歌的归一化标识：歌名 + 歌手（去空格/标点/大小写/常见后缀）。
 * 用于把多平台搜到的同一首歌合并显示。
 */
function normalizeSong(title, artist) {
  const clean = (s) => String(s || '')
    .toLowerCase()
    .replace(/[\s\-_·•&，,、/\\（）()\[\]【】"'"']/g, '')
    .replace(/(live|现场版|演唱会|伴奏|inst\.?|remix|Explicit)/gi, '')
    .trim();
  // title 已在 item() 里去掉版本后缀，这里再兜底清洗一次（兼容历史数据）
  const base = splitVersion(title).title;
  // 歌手取第一主唱：旧实现直接 clean 整串，会把「周杰伦 / 费玉清」压成「周杰伦费玉清」，
  // 与另一平台写的「周杰伦」对不上，导致同一首合唱被拆成两条结果。
  return `${clean(base)}|${clean(firstArtist(artist))}`;
}

/**
 * 判断一条结果的版本类型。优先级：翻唱 > DJ/Remix > 现场/演唱会 > 电台 > 加速 > 原版。
 * 依据歌名版本后缀、专辑名关键词、歌手是否疑似翻唱者综合判断。
 */
export function detectVersion(s) {
  const title = String(s.title || '');
  const album = String(s.album || '');
  const version = String(s.version || '');
  const text = `${title} ${version} ${album}`;
  if (/网友改编|改编|旁白|恶搞|鬼畜/i.test(text)) return 'cover';
  if (/翻唱|cover|致敬|抖音|电摇|女声版|儿童|儿歌/i.test(text)) return 'cover';
  // 变调版（降调/升调）：整体升降音高重新演绎，非原版录音棚版本
  if (/降调|升调|降key|升key|降 Key|升 Key|降调版|升调版/i.test(text)) return 'pitch';
  if (/dj|remix|电音|电摇|remix精选|慢摇|加速|0\.8x|0\.85x|0\.9x|1\.[123]x/i.test(text)) return 'remix';
  if (/演唱会|巡演|live|现场|跨年|梦想的声音|我是歌手|我想和你唱|榜上榜|颁奖| JJ20|武汉站|南京站/i.test(text)) return 'live';
  if (/电台|radio|电台版/i.test(text)) return 'radio';
  if (/伴奏|inst\.?|纯音乐|karaoke|卡拉ok/i.test(text)) return 'instrumental';
  if (/粤语|方言|国语版/i.test(text)) return 'dialect';
  if (/精选|合集|大赏|盘点|音乐进化|作品精选|新歌\+精选|黄金/i.test(album)) return 'compilation';
  return 'original';
}

/** 版本类型的展示标签与排序权重（越大越像"录音棚原版"） */
const VERSION_META = {
  original: { label: '', weight: 100 },
  compilation: { label: '精选', weight: 55 },
  radio: { label: '电台版', weight: 40 },
  dialect: { label: '粤语版', weight: 35 },
  instrumental: { label: '伴奏', weight: 30 },
  live: { label: 'Live', weight: 20 },
  remix: { label: 'Remix', weight: 10 },
  pitch: { label: '变调', weight: 8 },
  cover: { label: '翻唱', weight: 0 },
};

/**
 * 相关度评分：让"歌手+歌名"精确搜索时，录音棚原版排最前。
 * keyword 会被拆成歌手词与歌名词分别匹配。
 * keywordIsArtist：本次查询是否为"搜歌手名"（由 groupSongs 依据结果集判断），
 *   用于区分「苏打绿 - 乐贤baby」这类恶搞与「美人鱼 - 林俊杰」这类正常歌名搜索。
 */
export function searchScore(s, keyword = '', versionType = 'original', keywordIsArtist = false) {
  let score = VERSION_META[versionType]?.weight ?? 50;
  const title = String(s.title || '').toLowerCase();
  const artist = String(s.artist || '').toLowerCase();
  const album = String(s.album || '').toLowerCase();
  const base = splitVersion(s.title).title.toLowerCase();
  const kw = String(keyword || '').toLowerCase().trim();
  const parts = kw.split(/\s+/).filter(Boolean);

  // 拆分查询词：能在歌手字段里命中的当"歌手词"，其余当"歌名词"
  const singerParts = parts.filter((p) => artist.includes(p));
  const songParts = parts.filter((p) => !artist.includes(p));

  if (parts.length >= 2) {
    if (singerParts.length) score += 60;               // 歌手命中，强相关
    else score -= 100;                                  // 完全没歌手 → 翻唱/无关，沉底
    // 歌名部分必须命中标题，否则无关
    if (songParts.length) {
      if (songParts.every((p) => base.includes(p) || title.includes(p))) score += 50;
      else score -= 40;
    }
  } else if (parts.length === 1) {
    const p = parts[0];
    const inTitle = base.includes(p) || title.includes(p);
    const inArtist = artist.includes(p);
    if (inArtist) score += 45;                         // 搜歌手：歌手命中优先
    else if (inTitle) {
      // 分层加权（借鉴 kmgcc/Muci 的字段权重思路）：完全匹配 > 前缀 > 子串
      // 标题精确等于查询词：
      // - 若本次是"搜歌手名"（如"苏打绿"），标题=苏打绿但歌手不沾边 → 恶搞/同名曲，降权
      // - 若本次是"搜歌名"（如"美人鱼"），标题精确命中正是要找的原版 → 强加分
      if (base === p) score += keywordIsArtist ? -30 : 80;
      else if (base.startsWith(p)) score += keywordIsArtist ? 0 : 55;  // 前缀：《美人鱼》原声带
      else score += 30;                                                 // 子串：《美人鱼的玻璃鞋》
    } else score -= 100;                               // 都不沾边
  }

  // 歌名精确等于某个查询词
  if (base && parts.includes(base)) score += 25;
  // 时长合理性：原版通常 3-6 分钟，过短多为片段/加速，过长多为演唱会
  const d = s.duration || 0;
  if (d >= 180000 && d <= 360000) score += 8;
  else if (d > 0 && d < 120000) score -= 35;
  else if (d > 420000) score -= 10;
  // 专辑是正式录音室专辑（非合集/现场）加分
  if (album && !/精选|合集|演唱会|live|现场|跨年|盘点|大赏|风云榜|音乐榜/i.test(album)) score += 6;
  return score;
}

/**
 * 把平铺的多平台搜索结果，按"同一首歌的同一版本"合并成一条，带多个来源标签。
 * 与旧版区别：合并键加入版本类别与时长档，避免把原版/跨年版/DJ版揉成一条；
 * 结果按相关度+原版优先排序，让录音棚原版排在最前。
 * 每条结构：{ ..., version, versionType, sources:[...], score }
 */
export function groupSongs(results, keyword = '') {
  // 判断本次是否为"搜歌手名"：单词查询时，若歌手字段命中该词的结果占比高，
  // 说明用户想找这位歌手的歌（如"苏打绿"）；否则是搜歌名（如"美人鱼"）。
  // 这决定标题精确等于关键词时该加分（歌名搜索）还是降权（歌手搜索的同名恶搞曲）。
  const kwParts = String(keyword || '').toLowerCase().trim().split(/\s+/).filter(Boolean);
  let keywordIsArtist = false;
  if (kwParts.length === 1 && results.length) {
    const p = kwParts[0];
    const artistHits = results.filter((s) => String(s.artist || '').toLowerCase().includes(p)).length;
    keywordIsArtist = artistHits / results.length >= 0.25;
  }
  const groups = new Map();
  /** gid -> 当前封面来源的平台权重，保证高权重平台封面优先 */
  const coverPriority = new Map();
  for (const s of results) {
    const versionType = detectVersion(s);
    // 合并键：歌名+歌手+版本类别+时长档（30秒一档）
    // 这样原版与跨年演唱会版、DJ版不会揉成一条
    const durBucket = s.duration ? Math.round(s.duration / 30000) : 0;
    const gid = `${normalizeSong(s.title, s.artist)}|${versionType}|${durBucket}`;
    if (!groups.has(gid)) {
      groups.set(gid, {
        id: gid,
        title: s.title,
        version: s.version || '',
        versionType,
        versionLabel: VERSION_META[versionType]?.label || '',
        artist: s.artist,
        album: s.album,
        cover: s.cover || '',
        duration: s.duration,
        durationText: s.durationText,
        sources: [],
        // B站视频源：保留标记供前端显示「选分P」入口
        ...(s.video ? { video: true, biliVideos: s.videos || 1 } : {}),
      });
    }
    const g = groups.get(gid);
    // 展示主记录：专辑名优先正规录音室专辑（排除风云榜/颁奖礼/合集等演出出处）
    const albumIsOfficial = (a) => a && !/风云榜|音乐榜|颁奖|演唱会|现场|跨年|精选|合集|盘点|大赏|卡拉ok/i.test(a);
    if (s.album && (!g.album || (albumIsOfficial(s.album) && !albumIsOfficial(g.album)))) {
      g.album = s.album;
    }
    // 封面按平台权重选取（网易 > 汽水 > QQ > 酷我 > 酷狗 > 咪咕），不随机取第一个
    const coverP = COVER_PRIORITY[s.platform] || 0;
    if (s.cover && (!g.cover || coverP > (coverPriority.get(gid) || 0))) {
      g.cover = s.cover;
      coverPriority.set(gid, coverP);
    }
    // 展示时长跟随「音质档位最全」的来源，并且 duration 与 durationText 必须同源。
    // 旧实现只换 durationText 不换 duration，两者会出现对不上的展示时长。
    const bestQualities = g.sources.reduce((m, x) => Math.max(m, x.qualities?.length || 0), 0);
    if ((s.qualities?.length || 0) > bestQualities) {
      if (s.duration) g.duration = s.duration;
      g.durationText = s.durationText || g.durationText;
    }
    if (s.version && !String(g.version || '').includes(s.version)) {
      g.version = g.version ? `${g.version} · ${s.version}` : s.version;
    }
    g.sources.push({
      platform: s.platform,
      platformName: s.platformName || PLATFORM_NAMES[s.platform] || s.platform,
      songId: s.songId,
      key: s.key,
      qualities: s.qualities || [],
      versionType,
      duration: s.duration,
      durationText: s.durationText,
    });
  }
  const out = [];
  for (const g of groups.values()) {
    // 首选来源：原版优先 → 平台可用性（可播平台排前）→ 音质档位多者
    g.sources.sort((a, b) => {
      const wa = VERSION_META[a.versionType]?.weight ?? 50;
      const wb = VERSION_META[b.versionType]?.weight ?? 50;
      if (wa !== wb) return wb - wa;
      const pa = platformRank(a.platform);
      const pb = platformRank(b.platform);
      if (pa !== pb) return pb - pa;
      return b.qualities.length - a.qualities.length;
    });
    // 同平台去重：同一平台同一首歌保留音质最全的一条，避免"10个来源"里8个都是酷狗
    const byPlatform = new Map();
    for (const src of g.sources) {
      const prev = byPlatform.get(src.platform);
      if (!prev || src.qualities.length > prev.qualities.length) byPlatform.set(src.platform, src);
    }
    g.sources = [...byPlatform.values()];
    const first = g.sources[0] || {};
    g.platform = first.platform;
    g.songId = first.songId;
    g.key = first.key;
    g.qualities = first.qualities;
    g.sourceCount = g.sources.length;
    // 与歌手名重复的版本标签（如"苏打绿"的"苏打绿版"）无意义，隐藏
    g.version = stripRedundantVersion(g.version, g.artist);
    // 综合评分：版本权重 + 关键词相关度
    g.score = searchScore(g, keyword, g.versionType, keywordIsArtist) + Math.min(g.sourceCount, 5);
    // 原版组之间不宜出现太多重复平台，去重展示（同平台保留音质最全的一条）
    out.push(g);
  }
  // 排序：评分降序 → 来源数 → 平台可用性（可播平台优先）。同一首歌有多平台时，优先展示当前可用平台
  out.sort((a, b) => b.score - a.score || b.sourceCount - a.sourceCount || platformRank(b.platform) - platformRank(a.platform));
  return out;
}

/** 统一搜索入口。platform='all' 时并发搜所有平台并合并 */
export async function search(keyword, platform = 'wy', limit = 20) {
  if (platform === 'all') {
    const results = await Promise.allSettled(
      Object.entries(SEARCHERS).map(async ([p, fn]) => {
        try { return await fn(keyword, limit); } catch (err) { console.error(`[search:${p}] ${err.message}`); return []; }
      }),
    );
    return results.flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
  }
  const fn = SEARCHERS[platform];
  if (!fn) return [];
  return fn(keyword, limit);
}

/** 获取网易云歌词（仅供已确认是网易数字 ID 时调用） */
export async function getLyric(songId) {
  try {
    const r = await NcmApi.lyric({ id: Number(songId) });
    const body = r?.body || {};
    return {
      lrc: body.lrc?.lyric || '',
      tlyric: body.tlyric?.lyric || '',
    };
  } catch {
    return { lrc: '', tlyric: '' };
  }
}

/**
 * 酷狗歌词：lyrics.kugou.com 搜索候选 → 下载 base64 LRC。
 * 移植洛雪 kg/musicLyric.js 的对等能力，复用项目已有 got。
 * @param {string} hash 酷狗 FileHash（来自 sources 或搜索结果）
 * @param {string} title 期望歌名（用于候选严格校验，防串台）
 * @param {string} artist 期望歌手
 * @param {number} durationSec 歌曲时长（秒，提升候选匹配精度）
 */
async function getLyricKG(hash, title, artist, durationSec = 0) {
  if (!hash) return { lrc: '', tlyric: '' };
  const searchParams = {
    ver: 1, man: 'yes', client: 'pc',
    keyword: `${title} ${artist}`.trim(),
    hash,
  };
  if (durationSec > 0) searchParams.duration = durationSec;
  const sr = await got('http://lyrics.kugou.com/search', {
    searchParams,
    headers: { 'User-Agent': UA, Referer: 'http://www.kugou.com/' },
    timeout: { request: 12000 }, responseType: 'json',
  });
  const candidates = sr.body?.candidates || [];
  for (const c of candidates.slice(0, 8)) {
    // 严格校验候选歌名+歌手，绝不让别的歌歌词串到当前歌
    if (!lyricSongMatches(title, artist, c.song, c.singer)) continue;
    try {
      const dr = await got('http://lyrics.kugou.com/download', {
        searchParams: { ver: 1, client: 'pc', id: c.id, accesskey: c.accesskey, fmt: 'lrc', charset: 'utf8' },
        headers: { 'User-Agent': UA, Referer: 'http://www.kugou.com/' },
        timeout: { request: 12000 }, responseType: 'json',
      });
      let lrc = String(dr.body?.content || '');
      // 酷狗返回 base64 编码的 LRC
      if (lrc) {
        try { lrc = Buffer.from(lrc, 'base64').toString('utf8'); } catch { /* 已是明文 */ }
      }
      if (lrc) return { lrc, tlyric: '' };
    } catch { /* 该候选下载失败，换下一个 */ }
  }
  return { lrc: '', tlyric: '' };
}

/**
 * 酷我歌词：m.kuwo.cn songinfoandlrc → lrclist 拼装 LRC。
 * 移植洛雪 kw/musicLyric.js 的对等能力；songinfo 里带歌名/歌手，校验通过才用。
 * @param {string} rid 酷我 MUSICRID 数字（来自 sources 或搜索结果）
 */
async function getLyricKW(rid, title, artist) {
  if (!rid || !/^\d+$/.test(String(rid))) return { lrc: '', tlyric: '' };
  const r = await got('https://m.kuwo.cn/newh5/singles/songinfoandlrc', {
    searchParams: { musicId: rid },
    headers: { 'User-Agent': UA, Referer: 'https://m.kuwo.cn/' },
    timeout: { request: 12000 }, responseType: 'json',
  });
  const info = r.body?.data?.songinfo || {};
  if (!lyricSongMatches(title, artist, info.songName, info.artist)) return { lrc: '', tlyric: '' };
  const lines = r.body?.data?.lrclist || [];
  // [{ time:'6.93', lineLyric:'词：方文山' }] → [00:06.93]词：方文山
  const lrc = lines.map((l) => {
    const t = Math.round((Number(l.time) || 0) * 100); // 百分秒整数，规避浮点误差
    const mm = String(Math.floor(t / 6000)).padStart(2, '0');
    const ss = String(Math.floor((t % 6000) / 100)).padStart(2, '0');
    const cs = String(t % 100).padStart(2, '0');
    return `[${mm}:${ss}.${cs}]${l.lineLyric || ''}`;
  }).join('\n');
  return { lrc, tlyric: '' };
}

/**
 * 歌词严格校验：歌名（去版本后缀）归一化相同，且歌手严格匹配。
 * 目的：绝不让 A 歌的歌词挂到 B 歌上（如酷我数字 ID 214437 恰是网易《与我同行》）。
 * 允许同一首歌的 Live 版（歌词文本一致）；排除翻唱/其他歌手/不同曲（如「将军令2024」）。
 */
function lyricSongMatches(wantTitle, wantArtist, gotTitle, gotArtist) {
  const norm = (s) => splitVersion(String(s || '')).title
    .toLowerCase().replace(/[\s·•\-_—:：()（）\[\]【】"'`，,、/\\]/g, '').trim();
  const wt = norm(wantTitle);
  const gt = norm(gotTitle);
  if (!wt || !gt || wt !== gt) return false;
  const wants = String(wantArtist || '').split(/[\/、,，&]/).map((s) => norm(s)).filter(Boolean);
  const gots = String(gotArtist || '').split(/[\/、,，&]/).map((s) => norm(s)).filter(Boolean);
  if (!wants.length || !gots.length) return false;
  // 主歌手必须严格相等（避免「翻自」「cover」等串台）
  return wants[0] === gots[0] || gots.includes(wants[0]);
}

const lyricCache = new Map();

/**
 * 智能歌词获取：
 * 1) 只接受同歌的网易来源 ID（sources 中 platform=wy，或当前平台就是 wy 且传了 title/artist 校验通过）；
 * 2) 用 song_detail 校验歌名+歌手，通过才取歌词；
 * 3) 没有可靠网易 ID 时，按「歌名+歌手」搜索网易并取得严格匹配的 ID；
 * 4) 全部失败返回空歌词（前端显示「暂无歌词」），绝不展示串台的歌词。
 */
export async function getLyricSmart({ platform, songId, sources = [], title = '', artist = '' }) {
  const cacheKey = `${platform}:${songId}:${title}:${artist}`;
  const cached = lyricCache.get(cacheKey);
  if (cached && Date.now() - cached.at < LYRIC_CACHE_TTL) return cached.data;

  const setCache = (data) => {
    if (lyricCache.size > 300) lyricCache.clear();
    lyricCache.set(cacheKey, { at: Date.now(), data });
    return data;
  };
  const empty = () => setCache({ lrc: '', tlyric: '' });

  // 候选网易 ID：同歌 sources 里的 wy ID 优先；当前即 wy 时把自身 ID 也纳入（仍要校验）
  const candidates = [];
  for (const s of sources) {
    if (s?.platform === 'wy' && s.songId && /^\d+$/.test(String(s.songId))) candidates.push(String(s.songId));
  }
  if (platform === 'wy' && /^\d+$/.test(String(songId || ''))) candidates.unshift(String(songId));
  const uniq = [...new Set(candidates)];

  // 1) 校验候选 ID 后取歌词
  for (const id of uniq.slice(0, 4)) {
    try {
      const detail = await NcmApi.song_detail({ ids: id });
      const song = detail?.body?.songs?.[0];
      if (!song) continue;
      const gotArtist = artistNames(song);
      if (!lyricSongMatches(title, artist, song.name, gotArtist)) continue;
      const data = await getLyric(id);
      if (data.lrc) return setCache(data);
    } catch { /* 换下一个候选 */ }
  }

  // 2) 歌名+歌手严格搜索网易兜底（网易自身）→ 仍拿不到则转酷狗/酷我
  if (title) {
    try {
      const keyword = artist ? `${title} ${artist}` : title;
      const r = await NcmApi.cloudsearch({ keywords: keyword, type: 1, limit: 30, offset: 0 });
      const songs = r?.body?.result?.songs || [];
      for (const song of songs) {
        if (!lyricSongMatches(title, artist, song.name, artistNames(song))) continue;
        const data = await getLyric(String(song.id));
        if (data.lrc) return setCache(data);
      }
    } catch { /* 继续其它平台兜底 */ }
  }

  // 3) 跨平台兜底：网易没有合适歌词时，用同歌的酷狗/酷我来源 ID 取词。
  //    热门歌曲常因网易版权/版本问题 cloudsearch 命中的是 MV/翻唱版而被严格校验拒绝，
  //    酷狗/酷我有原生歌词接口，按 sources 顺序逐个严格校验，绝不串台。
  if (title) {
    const tryKG = async (hash, durSec = 0) => {
      try {
        const data = await getLyricKG(hash, title, artist, durSec);
        if (data.lrc) return data;
      } catch { /* 换下一个候选 */ }
      return null;
    };
    const tryKW = async (rid) => {
      try {
        const data = await getLyricKW(rid, title, artist);
        if (data.lrc) return data;
      } catch { /* 换下一个候选 */ }
      return null;
    };
    // 3a) 同歌 sources 里的酷狗/酷我 ID 优先（已确认是同一首歌）
    for (const s of sources) {
      const p = String(s?.platform || '').toLowerCase();
      if (p === 'kg' && s.songId) {
        const d = await tryKG(String(s.songId));
        if (d) return setCache(d);
      } else if (p === 'kw' && s.songId) {
        const d = await tryKW(String(s.songId).replace(/^MUSIC_/, ''));
        if (d) return setCache(d);
      }
    }
    // 3b) sources 也没有：按歌名+歌手搜索酷狗/酷我，严格匹配后取词
    const keyword = artist ? `${title} ${artist}` : title;
    try {
      const kgList = await search(keyword, 'kg', 8);
      for (const song of kgList) {
        if (!lyricSongMatches(title, artist, song.title, song.artist)) continue;
        const d = await tryKG(song.songId, Math.round((song.duration || 0) / 1000));
        if (d) return setCache(d);
      }
    } catch { /* 继续酷我 */ }
    try {
      const kwList = await search(keyword, 'kw', 8);
      for (const song of kwList) {
        if (!lyricSongMatches(title, artist, song.title, song.artist)) continue;
        const d = await tryKW(song.songId);
        if (d) return setCache(d);
      }
    } catch { /* 落到空歌词 */ }
  }

  return empty();
}
