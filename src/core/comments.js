/**
 * 多平台评论聚合
 *
 * 设计（参考 GitHub nikeyda/musicApi 的"按 vendor 路由 getComment"思路）：
 * - 各平台评论接口结构差异大，这里统一归一化为 { total, hot[], comments[], note }
 * - wy 复用项目已有依赖 NeteaseCloudMusicApi 的 comment_music（实测可用，热评+评论齐备）
 * - tx 用 QQ 公开 fcg 接口（objectid=歌曲 mid）
 * - kw/kg/mg 暂无稳定公开评论接口，返回空列表 + 说明，不阻塞前端
 * - 5 分钟内存缓存，避免频繁请求触发平台风控
 */
import { COMMENTS_TTL_MS as TTL } from './cache-config.js';
import NcmApi from 'NeteaseCloudMusicApi';
import got from 'got';
import { search } from './search.js';
import { clean, firstArtist } from './text-utils.js';

const cache = new Map();

const UA = 'Mozilla/5.0 (Windows NT 10.0; WOW64) AppleWebKit/537.36 Chrome/69.0 Safari/537.36';

function norm(s) {
  return {
    id: String(s.id || s.commentId || ''),
    nickname: s.user?.nickname || s.nick || s.nickname || '匿名',
    avatar: s.user?.avatarUrl || s.user?.avatarurl || s.avatarurl || s.avatar || '',
    content: String(s.content || s.text || ''),
    time: s.time || s.createTime || s.timestamp || 0,
    liked: Number(s.likedCount ?? s.praisenum ?? s.liked ?? 0),
    reply: s.reply
      ? {
          nickname: s.reply.user?.nickname || s.reply.nick || '',
          content: String(s.reply.content || ''),
        }
      : null,
  };
}

async function fetchWy(id, page, limit) {
  const r = await NcmApi.comment_music({ id: Number(id), limit, offset: (page - 1) * limit });
  const b = r?.body || {};
  if (b.code !== 200) throw new Error(b.msg || '网易评论接口返回异常');
  return {
    total: Number(b.total || 0),
    hot: (b.hotComments || []).map(norm),
    comments: (b.comments || []).map(norm),
  };
}

async function fetchTx(id, page, limit) {
  const r = await got('https://c.y.qq.com/base/fcgi-bin/fcg_global_comment_h5.fcg', {
    searchParams: {
      g_tk: 5381, loginUin: 0, hostUin: 0, format: 'json', inCharset: 'utf8',
      outCharset: 'utf-8', notice: 0, platform: 'yqq.json', needNewCode: 0,
      biztype: 1, cmd: 8, objectid: id, reqnum: limit, pagenum: page - 1,
    },
    headers: { 'User-Agent': UA, Referer: 'https://y.qq.com/' },
    responseType: 'text', timeout: { request: 8000 },
  });
  const j = JSON.parse(r.body);
  const c = j?.comment || {};
  const h = j?.hot_comment || {};
  return {
    total: Number(c.commenttotal || h.commenttotal || 0),
    hot: (h.commentlist || []).map(norm),
    comments: (c.commentlist || []).map(norm),
  };
}

/**
 * 拉取评论
 * @param {string} platform 平台代号 wy/tx/kw/kg/mg
 * @param {string} songId 该平台歌曲 ID
 * @param {number} page 页码，从 1 开始
 * @param {number} limit 每页条数
 */
export async function getComments(platform, songId, page = 1, limit = 20) {
  const key = `${platform}:${songId}:${page}:${limit}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return { ...hit.data, cached: true };

  let data;
  const noteMap = {
    kw: '酷我音乐暂无公开评论接口，可切换到其他来源查看评论',
    kg: '酷狗音乐暂无公开评论接口，可切换到其他来源查看评论',
    mg: '咪咕音乐暂无公开评论接口，可切换到其他来源查看评论',
  };
  try {
    if (platform === 'wy') data = await fetchWy(songId, page, limit);
    else if (platform === 'tx') data = await fetchTx(songId, page, limit);
    else {
      data = { total: 0, hot: [], comments: [] };
      data.note = noteMap[platform] || '该来源平台暂不支持评论';
      return data;
    }
    if (!data.total && !data.hot.length && !data.comments.length) {
      data.note = '该歌曲在此平台暂无公开评论（也可能是版权/地区限制）';
    }
    data.platform = platform;
    cache.set(key, { data, at: Date.now() });
    return data;
  } catch (err) {
    return { platform, total: 0, hot: [], comments: [], note: `评论获取失败：${err.message}` };
  }
}

const COMMENT_PRIORITY = { wy: 3, tx: 2 };

/**
 * 智能取评论：按「同歌多来源 → 歌名+歌手搜网易」依次降级，返回第一个真正有评论的平台。
 * 借鉴 GitHub musicApi 的按 vendor 路由思路，降级与去重在这里集中处理：
 * - 播放源为酷狗/酷我/咪咕（无公开评论接口）时不再暴露平台失败提示
 * - 同歌来源里 wy/tx 优先；都没有就按歌名严格匹配搜一条网易 ID 兜底
 */
export async function getCommentsSmart({
  platform = 'wy', songId = '', sources = [], title = '', artist = '', page = 1, limit = 20,
} = {}) {
  const seen = new Set();
  const candidates = [...(Array.isArray(sources) ? sources : []), { platform, songId }]
    .filter((c) => c && c.songId)
    .sort((a, b) => (COMMENT_PRIORITY[b.platform] || 0) - (COMMENT_PRIORITY[a.platform] || 0));

  let last = null;
  for (const c of candidates.slice(0, 5)) {
    const sig = `${c.platform}:${c.songId}`;
    if (seen.has(sig)) continue;
    seen.add(sig);
    try {
      const data = await getComments(c.platform, c.songId, page, limit);
      last = data;
      if (data.total > 0 || data.hot.length || data.comments.length) {
        // 成功取到评论：清掉中间平台的失败说明，UI 不需要知道降级过程
        return { ...data, usingPlatform: c.platform, note: '' };
      }
    } catch { /* 该来源不可用，继续下一个 */ }
  }

  // 同歌来源都拿不到：按「歌名 + 歌手」在网易搜同曲，严格校验后取评论
  if (title) {
    try {
      const list = await search(`${title} ${artist}`.trim(), 'wy', 8);
      const want = clean(title);
      const wantArtist = clean(firstArtist(artist));
      const hit = list.find((s) => clean(s.title) === want
        && (!wantArtist || clean(s.artist).includes(wantArtist)))
        || list.find((s) => clean(s.title) === want)
        || (list.length === 1 ? list[0] : null);
      if (hit?.songId) {
        const data = await getComments('wy', hit.songId, page, limit);
        last = data;
        if (data.total > 0 || data.hot.length || data.comments.length) {
          return { ...data, usingPlatform: 'wy', note: '' };
        }
      }
    } catch { /* 兜底失败走中性空态 */ }
  }

  // 全部失败：只给中性提示，不暴露「某平台无接口」这类内部细节
  return {
    platform: platform || 'wy',
    total: 0, hot: [], comments: [],
    note: '这首歌暂时没有可显示的评论',
    ...(last?.cached ? { cached: true } : {}),
  };
}
