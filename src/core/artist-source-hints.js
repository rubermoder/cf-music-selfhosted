/**
 * 歌手平台预指令（加速换源）
 *
 * 背景：歌单/榜单/歌手页的专辑信息多来自网易整理，歌曲只带网易 ID。
 * 部分歌手在网易长期无版权（如周杰伦、王力宏 — 版权集中在腾讯系），
 * 用户在网易云歌手页看到的「所有专辑」完整收录，但试听/下载时
 * 网易 ID 解析必然失败，要等它超时后才跨平台补源——等待时间很长。
 *
 * 本模块维护一份「歌手 → 已知无版权/独家平台」的预指令名单：
 * 命中后，在解析前就把该平台候选降权后置、并让跨平台补源提前触发，
 * 直接去有版权的平台解析，省去等待无版权平台超时的时间。
 *
 * 设计约束（重要）：
 * - 这是「加速提示」不是「硬黑名单」：无版权平台只被降权后置，不删除。
 *   版权归属会变（2026-05 腾讯已宣布放弃独家），即使提示过时，仍保留兜底尝试，
 *   绝不会导致「本来能播的歌变得播不了」。
 * - 只覆盖有明确公开信息、高置信度的歌手；宁可少列，不可错列。
 * - 零新增依赖，复用 text-utils 的归一化（与 auto-source 同一套匹配标准）。
 *
 * 版权信息来源：docs/设计调研-歌手平台预指令加速换源.md（含检索出处与日期）。
 */
import { clean, firstArtist } from './text-utils.js';

/** 归一化歌手名：取第一歌手再 clean，兼容合唱「周杰伦 / 费玉清」 */
const normArtist = (s) => clean(firstArtist(String(s || '')));

/**
 * 预指令名单：归一化歌手名 → { avoid: 已知无版权/解析常失败的平台; note }
 * prefer 不硬编码：由调用方用 auto-source 跨平台搜索结果 + platform-health 动态排序决定，
 * 名单只声明「哪些平台要后置」，避免把某个具体平台写死成唯一答案。
 *
 * 平台代码：wy 网易云 / kg 酷狗 / kw 酷我 / tx QQ音乐 / mg 咪咕 / qs 汽水 / bili B站
 */
const HINTS = new Map();
function add(aliases, avoid, note) {
  for (const name of aliases) HINTS.set(normArtist(name), { avoid: new Set(avoid), note });
}

// 网易云长期缺失版权：录音版权集中在腾讯系（QQ/酷狗/酷我），咪咕有运营商版权。
// 来源：多份 2026 年报道与网易云「今日收听人数」榜（周杰伦/王力宏标注无版权）。
add(['周杰伦', 'Jay Chou'], ['wy'], '杰威尔版权在腾讯系，网易长期无版权');
add(['王力宏', 'Leehom Wang'], ['wy'], '索尼版权，网易标注无版权');
add(['五月天', 'Mayday'], ['wy'], '相信音乐核心曲目不在网易互授范围');
add(['S.H.E', 'SHE', '田馥甄', 'Hebe', 'Selina', 'Ella'], ['wy'], '华研核心曲目保留在腾讯系');
add(['张信哲'], ['wy'], '环球版权，网易经常缺失');
add(['蔡依林', 'Jolin'], ['wy'], '版权受限，收听数据异常偏低');
add(['林俊杰', 'JJ Lin'], ['wy'], '华纳部分专辑在网易需单买/缺失');
add(['阿桑'], ['wy'], '用户实测：华研时期作品在网易常解析失败');
add(['任贤齐', 'Richie Jen'], ['wy'], '经典老歌版权多集中在腾讯系');
add(['周华健', 'Emil Wakin Chau'], ['wy'], '经典老歌版权多集中在腾讯系');
add(['齐秦'], ['wy'], '经典老歌版权多集中在腾讯系');
add(['刘德华', 'Andy Lau'], ['wy'], '经典老歌版权多集中在腾讯系');
add(['张学友', 'Jacky Cheung'], ['wy'], '环球版权，网易部分缺失');
// 韩流：SM 2025 终止与网易续约并批量下架，BIGBANG/BLACKPINK 核心曲目多次缺失
add(['BIGBANG', 'bigbang'], ['wy'], '韩国版权方多次与网易下架纠纷');
add(['BLACKPINK', 'blackpink'], ['wy'], '韩国版权方多次与网易下架纠纷');

// 反向：腾讯系（QQ/酷狗/酷我）无版权，网易云近乎独家。
// 来源：华晨宇与网易云直接签约、2023 合约到期热搜，腾讯系无录音室正版。
add(['华晨宇'], ['tx', 'kg', 'kw'], '网易云近乎独家，腾讯系无录音室专辑');

/**
 * 查询预指令。命中返回 { avoid:Set<string>, note }，否则 null。
 * @param {string} artist
 */
export function hintFor(artist) {
  const a = normArtist(artist);
  if (!a) return null;
  return HINTS.get(a) || null;
}

/**
 * 用预指令重排候选：把 avoid 平台整体后置，其余（含补出的有版权平台）保持原相对顺序前置。
 * 稳定排序，不删除任何候选——保留兜底，避免提示过时时误伤。
 * @param {Array<{platform:string,songId:string}>} candidates
 * @param {{avoid:Set<string>}|null} hint
 * @returns {Array} 新数组（不改入参）
 */
export function reorderCandidates(candidates, hint) {
  if (!hint || !hint.avoid || !hint.avoid.size) return candidates;
  return candidates
    .map((c, i) => ({ c, i, demote: hint.avoid.has(c.platform) ? 1 : 0 }))
    .sort((a, b) => a.demote - b.demote || a.i - b.i)
    .map((x) => x.c);
}

/**
 * 是否需要「提前跨平台补源」：候选里存在被降权的平台，且没有任何非降权来源。
 * 这是触发加速的关键条件——歌单只带网易 ID 时，候选全是 avoid 平台，
 * 与其干等它超时，不如立刻跨平台搜索拿有版权的 ID 先解析。
 * @param {Array<{platform:string}>} candidates
 * @param {{avoid:Set<string>}|null} hint
 */
export function shouldEarlyExpand(candidates, hint) {
  if (!hint || !hint.avoid || !hint.avoid.size) return false;
  let hasAvoid = false;
  for (const c of candidates) {
    if (hint.avoid.has(c.platform)) hasAvoid = true;
    else return false; // 已有非降权来源，按正常顺序解析即可，无需提前搜索
  }
  return hasAvoid;
}

/** 仅供管理端/测试：导出当前名单摘要 */
export function listHints() {
  return [...HINTS.entries()].map(([name, h]) => ({ artist: name, avoid: [...h.avoid], note: h.note }));
}
