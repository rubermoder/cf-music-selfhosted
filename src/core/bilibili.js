/**
 * 哔哩哔哩平台适配器（个人 NAS 自用）
 *
 * 设计：复用成熟轮子 @bryan-kuang/bilibili-audio-extractor（MIT，零依赖）内置的
 * WBI 签名 + 匿名身份 bootstrap（buvid3/buvid4），避开了被风控的旧 /view 接口，
 * 改写走可用的 /wbi/view + /wbi/playurl。库本身只做「URL→音频流」，本模块补齐：
 *   1. 关键词搜索（/x/web-interface/search/type，实测可用）
 *   2. 视频详情与分P列表（/wbi/view 的 pages，供「曲目选择」）
 *   3. 音频直链解析（/wbi/playurl 的 DASH audio，选最高码率 mp4a）
 *
 * 关键约束：CDN 音频直链必须带 Referer（无 Referer 403），浏览器 audio 无法自定义
 * header，因此对外不暴露直链，而是返回本地代理地址 /api/bili/audio?bvid=&cid=，
 * 由后端用 got 带 Referer 流式转发（支持 Range）。这样播放/下载/平台探测三条链路
 * 都复用同一套，前端零改动。
 *
 * 合规：仅做「用户主动点播的视频 → 音频流」提取，等价于浏览器点播放；不缓存音频、
 * 不 redistribution、不破解会员限制。匿名身份 tops out 在标准音质。
 */
import { BilibiliAudioExtractor } from '@bryan-kuang/bilibili-audio-extractor';
import got from 'got';
import { formatDuration } from './text-utils.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const REFERER = 'https://www.bilibili.com/';
const TIMEOUT = 12000;

// 单例：wbi key 缓存 12h、buvid cookie 缓存于实例内，复用避免每请求都 bootstrap
let extractor = null;
function ex() {
  if (!extractor) extractor = new BilibiliAudioExtractor({ timeoutMs: TIMEOUT, userAgent: UA });
  return extractor;
}

/** 搜索短视频/音乐投稿 → 统一 Song 结构（复用 search.js 的 item 语义，但独立构造避免循环依赖） */
export async function searchBilibili(keyword, limit = 20) {
  const client = ex();
  // 搜索接口只需完整匿名头，无需 WBI 签名；复用 client 的 cookie/header 构造
  const headers = await client.headers();
  const resp = await got('https://api.bilibili.com/x/web-interface/search/type', {
    headers,
    searchParams: { search_type: 'video', keyword, page: 1 },
    timeout: { request: TIMEOUT },
    responseType: 'json',
  });
  const body = resp.body;
  if (body?.code !== 0 || !Array.isArray(body?.data?.result)) {
    throw new Error(body?.message || `B站搜索失败(${body?.code})`);
  }
  return body.data.result.slice(0, limit).map((v) => {
    const bvid = v.bvid || (v.aid ? `av${v.aid}` : '');
    const title = String(v.title || '').replace(/<[^>]+>/g, '').replace(/&quot;/g, '"').replace(/&amp;/g, '&').trim();
    const cover = v.pic ? (v.pic.startsWith('//') ? `https:${v.pic}` : v.pic) : '';
    const dur = parseDuration(v.duration); // "mm:ss" 或 "h:mm:ss"
    return {
      key: `bili:${bvid}`,
      platform: 'bili',
      platformName: '哔哩哔哩',
      songId: String(bvid),
      title,
      version: '',
      artist: v.author || 'UP主',
      album: '',
      duration: dur,
      durationText: formatDuration(dur),
      qualities: ['128k'], // B站匿名音频为 mp4a ~64-128kbps，无固定档位
      cover,
      video: true,          // 标记为视频源，前端可提示「可看分P」
      videos: v.videos || 1, // 分P数
    };
  }).filter((s) => s.songId && s.title);
}

/** 视频详情 + 分P列表（供「曲目选择」）；cid 可指定分P */
export async function getBilibiliDetail(bvid) {
  const client = ex();
  const view = await client.getJson('/x/web-interface/wbi/view', await client.signWbiParams({ bvid }));
  if (view?.code !== 0 || !view?.data) throw new Error(view?.message || 'B站详情获取失败');
  const d = view.data;
  const pages = (d.pages || []).map((p, i) => ({
    cid: String(p.cid),
    page: p.page || i + 1,
    part: p.part || `P${i + 1}`,
    duration: (p.duration || 0) * 1000,
  }));
  const cover = d.pic ? (d.pic.startsWith('//') ? `https:${d.pic}` : d.pic) : '';
  return {
    bvid: d.bvid || bvid,
    title: d.title || '',
    artist: d.owner?.name || 'UP主',
    cover,
    duration: (d.duration || 0) * 1000,
    viewCount: d.stat?.view || 0,
    pages,
  };
}

/**
 * 解析音频：返回最高码率的 DASH 音频直链 + 请求头（给下载用）。
 * songId 支持 bvid 或 "bvid#cid" 指定分P。
 * 不接受音质参数：匿名身份下 B 站只有一条 mp4a 音频流，档位由平台决定。
 */
export async function resolveBilibiliAudio(songId) {
  const client = ex();
  const [bvid, cidPart] = String(songId).split('#');
  let cid = cidPart;
  if (!cid) {
    const view = await client.getJson('/x/web-interface/wbi/view', await client.signWbiParams({ bvid }));
    if (view?.code !== 0 || !view?.data?.cid) throw new Error(view?.message || 'B站详情获取失败');
    cid = String(view.data.cid);
  }
  const play = await client.getJson('/x/player/wbi/playurl', await client.signWbiParams({
    bvid, cid, fnval: 16, fnver: 0, fourk: 0, qn: 64,
  }));
  if (play?.code !== 0 || !Array.isArray(play?.data?.dash?.audio)) {
    throw new Error(play?.message || 'B站音频流解析失败');
  }
  const audio = play.data.dash.audio
    .filter((a) => a.baseUrl || a.base_url)
    .sort((a, b) => (b.bandwidth || 0) - (a.bandwidth || 0))[0];
  if (!audio) throw new Error('B站无可用音频流');
  const url = audio.baseUrl || audio.base_url;
  return {
    url,
    headers: { Referer: REFERER, 'User-Agent': UA },
    format: audio.codecs || 'mp4a',
    bandwidth: audio.bandwidth || 0,
    cid,
  };
}

/** 本地代理地址：给前端 audio / 下载链路使用，后端代理时再带 Referer 取直链 */
export function proxyUrl(songId) {
  return `/api/bili/audio?songId=${encodeURIComponent(songId)}`;
}

function parseDuration(s) {
  const parts = String(s || '').split(':').map((n) => parseInt(n, 10) || 0);
  if (parts.length === 3) return (parts[0] * 3600 + parts[1] * 60 + parts[2]) * 1000;
  if (parts.length === 2) return (parts[0] * 60 + parts[1]) * 1000;
  return 0;
}
