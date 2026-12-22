/**
 * 封面清晰度归一化：搜索接口常返回 120/300 的小图（酷我尤其明显），
 * 这些图床的同源高清图通常只是路径里的尺寸段不同，直接升级即可，
 * 不跨平台取图就不会张冠李戴。无法同源升级时再由 cover-backfill 严格匹配跨源替换。
 */

/** 把 URL 转成 https，并把已知小图路径升级到同源高清图 */
export function upgradeCoverUrl(raw) {
  let url = String(raw || '').trim().replace(/^http:/, 'https:');
  if (!url) return '';

  // 酷我：/star/albumcover/120|300/xxx.jpg → /star/albumcover/500/xxx.jpg（实测 120/300/500/800 均可用）
  url = url.replace(/(\/star\/albumcover\/)(?:120|300)(\/)/, '$1500$2');
  // 酷狗：/stdmusic/300/ → /stdmusic/500/
  url = url.replace(/(\/stdmusic\/)300(\/)/, '$1500$2');
  // QQ：T002R300x300 / T002R150x150 → T002R500x500（专辑图）
  url = url.replace(/T002R(?:150x150|300x300)/, 'T002R500x500');
  // QQ 歌手头像：T001R150x150 / T001R300x300 → T001R500x500（同源实测 150/300/500/800 均可用）
  url = url.replace(/T001R(?:150x150|300x300)/, 'T001R500x500');
  // 网易：music.126.net 原图很大，CDN 支持 ?param=500y500 按需缩放
  if (/music\.126\.net\//.test(url) && !/[?&]param=/.test(url)) {
    url += (url.includes('?') ? '&' : '?') + 'param=500y500';
  }
  return url;
}

/** 估算图片边长：用于判断是否值得跨源替换，未知来源按 500 处理 */
export function coverScore(raw) {
  const url = String(raw || '');
  let m = url.match(/\/star\/albumcover\/(\d+)\//);
  if (m) return Number(m[1]);
  m = url.match(/\/stdmusic\/(\d+)\//);
  if (m) return Number(m[1]);
  m = url.match(/\/wmvpic\/(\d+)\//);
  if (m) return Number(m[1]);
  m = url.match(/T002R(\d+)x\d+/);
  if (m) return Number(m[1]);
  m = url.match(/[?&]param=(\d+)y/);
  if (m) return Number(m[1]);
  return url ? 500 : 0;
}

/** 明显低清、值得尝试跨源替换 */
export function isLowResCover(raw) {
  const score = coverScore(raw);
  return score > 0 && score < 500;
}
