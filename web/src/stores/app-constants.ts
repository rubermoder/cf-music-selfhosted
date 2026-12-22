/** app store 的纯数据与工具函数（无 this 依赖）：平台名 / 音质档位 / 主题定义。
 *  从 app.ts 抽出以降低主文件体积；app.ts re-export 保持对外导入路径不变。 */

export const PLATFORM_NAMES: Record<string, string> = {
  wy: '网易云', tx: 'QQ音乐', kg: '酷狗', kw: '酷我', mg: '咪咕', qs: '汽水', bili: '哔哩哔哩', local: '本地曲库',
};

/** 音质档位（低→高）：用于判断下载版是否值得替换当前正在播放的试听版 */
const QUALITY_RANK: Record<string, number> = {
  '32k': 1, '64k': 2, '128k': 3, '256k': 4, '320k': 5,
  ape: 5.5, wav: 6, m4a: 4.5, aac: 4.5,
  flac: 6, flac24bit: 7, hires: 8, atmos: 9, atmos_plus: 10, master: 11,
};
export const qualityRank = (q?: string) => QUALITY_RANK[(q || '').toLowerCase()] || 0;

/** 下载默认音质：优先 FLAC（通用无损），确实没有 FLAC 时取可用档位中最高的一档。
 *  注意不用数组末位——qualitiesFor 只按「搜索命中优先」稳定排序，末位不一定是最高档。 */
export function defaultQuality(qs?: string[]): string {
  if (!qs?.length) return '128k';
  if (qs.includes('flac')) return 'flac';
  return [...qs].sort((a, b) => qualityRank(b) - qualityRank(a))[0] || '128k';
}

/** 主题定义：id 对应 CSS 的 [data-theme]，swatch 为侧栏切换器的双色示意。
 *  排序逻辑（用户可理解的心智模型）：先按明暗分组（浅色在前、深色在后），组内按色相环
 *  红→橙→绿→蓝→紫排列；参考 TablePro 外观设置 / VS Code 内置主题 / Kite 主题系统规范。 */
export type ThemeId = 'dawn' | 'classic' | 'midnight' | 'sky' | 'mint' | 'violet' | 'coffee' | 'night';
export interface ThemeMeta { id: ThemeId; name: string; desc: string; swatch: string; mode: 'light' | 'dark'; }
/** 全屏播放器样式（仅展开态生效；侧栏/底部播放器永远保持原样）。
 *  注册表思路参考 Folia 的 VisualizerRegistryEntry：id 对应 CSS 的 .fp-style-{id}，
 *  swatch 为样式选择面板的缩略预览，新增样式只加一项 + 一段 CSS，不碰组件分支。 */
export type PlayerStyleId = 'classic' | 'divine' | 'aurora' | 'neon' | 'ink' | 'prism';
export interface PlayerStyleMeta { id: PlayerStyleId; name: string; desc: string; swatch: string; }
export const PLAYER_STYLES: PlayerStyleMeta[] = [
  { id: 'prism',   name: '星环',     desc: '默认 · 唱片 + 环形频谱', swatch: 'linear-gradient(135deg,#fff3e3 0%,#ffd9ea 42%,#b9a6ff 78%,#8fe3d2 100%)' },
  { id: 'classic', name: '经典分栏', desc: '封面 + 歌词双栏', swatch: 'linear-gradient(135deg,#f7f7f8 50%,#ec4141 50%)' },
  { id: 'divine',  name: '神光',     desc: '大字歌词 + 镭射光束', swatch: 'linear-gradient(135deg,#3b2b6b 0%,#8f6ce0 55%,#e9d5ff 100%)' },
  { id: 'aurora',  name: '极光',     desc: '流动光带 + 沉浸大字', swatch: 'linear-gradient(135deg,#0f2027 0%,#2c5364 50%,#7ce8c0 100%)' },
  { id: 'neon',    name: '霓虹',     desc: '暗底霓虹描边字',       swatch: 'linear-gradient(135deg,#0b1026 0%,#3a1d6e 55%,#ff4fd8 100%)' },
  { id: 'ink',     name: '静谧',     desc: '浅色柔和大字',         swatch: 'linear-gradient(135deg,#f4f1ea 0%,#dfe6e9 55%,#9fb3c8 100%)' },
];

export const THEMES: ThemeMeta[] = [
  /* ---- 浅色系（朝霞为默认主题，其余按色相环：红 → 橙棕 → 绿 → 蓝 → 紫） ---- */
  /* 朝霞：粉紫渐变画布 + 白玻璃卡 + 紫罗兰主色，全站默认主题（见 dawn.css / dawn-ui.css） */
  { id: 'dawn',      name: '朝霞黛', desc: '粉紫渐变', mode: 'light', swatch: 'linear-gradient(135deg,#ffe9d6 0%,#f6d3ea 46%,#6c5ce7 100%)' },
  { id: 'classic',   name: '初雪红', desc: '经典红白',   mode: 'light', swatch: 'linear-gradient(135deg,#fff7f7 50%,#ec4141 50%)' },
  { id: 'coffee',    name: '醇香咖', desc: '复古暖棕',   mode: 'light', swatch: 'linear-gradient(135deg,#f5efe6 50%,#795548 50%)' },
  { id: 'mint',      name: '薄荷绿', desc: '清新叶绿',   mode: 'light', swatch: 'linear-gradient(135deg,#eff1f5 50%,#40a02b 50%)' },
  { id: 'sky',       name: '晴空蓝', desc: '北欧冷蓝',   mode: 'light', swatch: 'linear-gradient(135deg,#eceff4 50%,#5e81ac 50%)' },
  /* 紫罗兰：Catppuccin Latte 紫主色 #8839ef + Mocha Mauve #cba6f7（官方调色板） */
  { id: 'violet',    name: '紫罗兰', desc: '柔雾薰衣草', mode: 'light', swatch: 'linear-gradient(135deg,#f6f2fb 50%,#8839ef 50%)' },
  /* ---- 深色系（暖金 → 冷蓝，冷暖区分） ---- */
  { id: 'midnight',  name: '曜金黑', desc: '暗夜鎏金',   mode: 'dark',  swatch: 'linear-gradient(135deg,#161b22 50%,#d29922 50%)' },
  /* 极夜蓝：Nord Polar Night 深蓝灰（夜间护眼）+ Frost 冰蓝强调，与曜金黑黑金暖调形成冷暖区分 */
  { id: 'night',     name: '极夜蓝', desc: '深夜护眼',   mode: 'dark',  swatch: 'linear-gradient(135deg,#2e3440 50%,#88c0d0 50%)' },
];
