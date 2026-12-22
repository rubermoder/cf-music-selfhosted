/**
 * 文本归一化与 URL 小工具（单一来源 / 叶子模块，零依赖）
 *
 * 封面/歌词/换源/评论/搜索等模块都要做同一套「歌名去版本后缀 + 歌手取首位 +
 * 专辑名忽略数字写法 + 时长格式化 + http→https」的处理。规则散落在各文件时容易随改动漂移
 * （例如某处把「现场」当版本、另一处当普通词），这里收敛成一份实现，各模块只 import 不复制。
 *
 * 本模块不 import 任何项目内模块，因此 search.js / album-detail.js 等都可以安全引用它，
 * 不会与 search.js 形成循环依赖（splitVersion 也一并放在这里）。
 */

/** 括号内内容命中这些词才当作「版本标注」被剥离，普通括号（如 Are You Ready?）保留 */
export const VERSION_HINT = /(版|live|现场|演唱会|伴奏|inst\.?|remix|dj|explicit|cover|翻唱|feat|with|纯音乐|karaoke|mix|edit|version|ver\.?|重制|重录|降调|升调|降key|升key)/i;

/**
 * 把歌名/专辑名里的版本后缀拆出来，避免「我好想你 (苏打绿版)」这类冗余显示。
 * 例：splitVersion('我好想你 (苏打绿版)') -> { title:'我好想你', versions:['苏打绿版'] }
 * @param {string} raw
 * @returns {{title: string, versions: string[]}}
 */
export function splitVersion(raw) {
  let text = String(raw || '').trim();
  const versions = [];
  const re = /[\(（]([^)）]{1,24})[\)）]/g;
  const hits = [];
  let m;
  while ((m = re.exec(text)) !== null) {
    if (VERSION_HINT.test(m[1])) hits.push({ start: m.index, end: re.lastIndex, text: m[1].trim() });
  }
  for (let i = hits.length - 1; i >= 0; i--) {
    const h = hits[i];
    versions.unshift(h.text);
    text = text.slice(0, h.start) + text.slice(h.end);
  }
  // 剥离不加括号、直接跟在歌名后的变调后缀（如「江南 降调版」）
  const tail = /\s+(降调版?|升调版?|降key|升key)$/i.exec(text);
  if (tail) {
    versions.unshift(tail[1]);
    text = text.slice(0, tail.index);
  }
  return { title: text.replace(/\s+/g, ' ').trim(), versions };
}

/**
 * 归一化歌名/专辑名/歌手名：剥离版本后缀（Live/Remix/降调版…）→ 小写
 * → 去掉空白与常见分隔符，用于「是不是同一首歌/同一张专辑」的严格比较。
 */
export const clean = (s) => splitVersion(String(s || '')).title
  .toLowerCase().replace(/[\s·•\-_—:：()（）\[\]【】"'，,、/\\]/g, '').trim();

/** 专辑名比较：在 clean 基础上再忽略数字写法差异（「十一月」≈「11月」） */
export const cleanAlbum = (s) => clean(s).replace(/[0-9零一二三四五六七八九十百]/g, '');

/** 取第一歌手：合唱「周杰伦 / 费玉清」→ 周杰伦 */
export const firstArtist = (s) => String(s || '').split(/[\/、,，&]/)[0].trim();

/** 把所有歌手切分并归一化（过滤空串），用于「合辑里是否包含某歌手」判断 */
export const splitArtists = (s) => String(s || '').split(/[\/、,，&]/).map(clean).filter(Boolean);

/** http → https：各平台图床均支持 https，避免页面混合内容被浏览器拦截 */
export const httpsUrl = (url) => String(url || '').replace(/^http:/, 'https:');

/** 毫秒 → m:ss（不足 1 秒或非法值返回空串，前端据此隐藏时长） */
export function formatDuration(ms) {
  if (!ms || ms <= 0) return '';
  const total = Math.floor(ms / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}
