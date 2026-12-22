/**
 * 用户头像：默认按 avatarSeed 确定性生成「纯图形」SVG（无字母、无外部资源），
 * 12 套配色 × 10 种音乐抽象图案 = 120 种组合；上传的头像落盘到 data/avatars/<userId>.<ext>。
 * 前端无需任何依赖：GET /api/avatar?id=<userId>&v=<version> 直接拿到图片。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../../config.js';

const AVATAR_DIR = path.join(config.paths.data, 'avatars');
const MIME = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp' };
const SAFE_ID = /^[A-Za-z0-9_-]{1,80}$/;

/** 生成随机种子（正整数，落库到 user.avatarSeed） */
export function randomAvatarSeed() {
  return crypto.randomInt(1, 0x7fffffff);
}

/** 按字符串（歌手名）生成确定性种子：同一名字永远同一张 SVG，无需落库 */
export function seedFromName(name) {
  const s = String(name || '');
  let h = 2166136261; // FNV-1a
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (Math.abs(h >>> 0) % 0x7fffffff) + 1;
}

/** 后端下发给前端的头像地址；带版本参数避免上传/换 seed 后被浏览器缓存卡住 */
export function avatarUrlFor(user) {
  if (!user?.id) return '';
  const v = user.avatarVersion || user.avatarSeed || 0;
  return `/api/avatar?id=${encodeURIComponent(user.id)}&v=${v}`;
}

/** 每个头像「图案（12 色）× 主题（10 图）」：深浅对比保证小尺寸下依然清晰 */
const PALETTES = [
  { a: '#6d4aff', b: '#9f7bff', fg: '#ffffff', hi: '#e2d6ff' }, // 紫
  { a: '#111114', b: '#33333d', fg: '#ffffff', hi: '#9d9dab' }, // 墨黑
  { a: '#ff6a4d', b: '#ffb199', fg: '#ffffff', hi: '#ffe3da' }, // 珊瑚
  { a: '#0ea98f', b: '#7fe3d2', fg: '#ffffff', hi: '#d9fff7' }, // 青绿
  { a: '#2563eb', b: '#7cb4f8', fg: '#ffffff', hi: '#dbeafe' }, // 蓝
  { a: '#f2a30f', b: '#fbd05e', fg: '#3b2a05', hi: '#fff5d6' }, // 暖黄
  { a: '#db2777', b: '#fb7fa5', fg: '#ffffff', hi: '#ffe1ec' }, // 玫红
  { a: '#0891b2', b: '#67d6ee', fg: '#ffffff', hi: '#dff7ff' }, // 湖蓝
  { a: '#4d7c0f', b: '#a3d95b', fg: '#ffffff', hi: '#f0ffd4' }, // 苔绿
  { a: '#475569', b: '#9aa8bd', fg: '#ffffff', hi: '#e5ecf5' }, // 石墨
  { a: '#3b2a8f', b: '#7c4df0', fg: '#ffffff', hi: '#d5c8ff' }, // 靛夜
  { a: '#f43f5e', b: '#fda4af', fg: '#ffffff', hi: '#ffe4e6' }, // 蔷薇
];

const PATTERNS = [
  // 1. 黑胶唱片
  (fg, hi, bg) => `
    <circle cx="48" cy="48" r="29" fill="none" stroke="${fg}" stroke-width="2.4" opacity=".35"/>
    <circle cx="48" cy="48" r="20" fill="none" stroke="${fg}" stroke-width="2.4" opacity=".55"/>
    <circle cx="48" cy="48" r="12" fill="${fg}"/>
    <circle cx="48" cy="48" r="4" fill="${bg}"/>
    <path d="M59 27a25 25 0 0 1 15 16" fill="none" stroke="${hi}" stroke-width="2.6" stroke-linecap="round"/>`,
  // 2. 均衡器竖条
  (fg, hi) => `
    <g fill="${fg}">
      <rect x="20" y="44" width="9" height="28" rx="4.5"/>
      <rect x="33" y="30" width="9" height="42" rx="4.5" opacity=".85"/>
      <rect x="46" y="38" width="9" height="34" rx="4.5"/>
      <rect x="59" y="22" width="9" height="50" rx="4.5" opacity=".85"/>
    </g>
    <rect x="72" y="48" width="9" height="24" rx="4.5" fill="${hi}"/>`,
  // 3. 声波三叠
  (fg) => `
    <g fill="none" stroke="${fg}" stroke-width="3.2" stroke-linecap="round">
      <path d="M14 38c9-9 18-9 26 0s17 9 25 0 12-7 17-4"/>
      <path d="M14 50c9-9 18-9 26 0s17 9 25 0 12-7 17-4" opacity=".68"/>
      <path d="M14 62c9-9 18-9 26 0s17 9 25 0 12-7 17-4" opacity=".38"/>
    </g>`,
  // 4. 音符
  (fg, hi) => `
    <path d="M55 64V27l15-4v37" fill="none" stroke="${fg}" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/>
    <ellipse cx="46" cy="65" rx="10.5" ry="8" fill="${fg}"/>
    <path d="M55 27l15-4v7.5l-15 4z" fill="${hi}" opacity=".92"/>`,
  // 5. 同心圆环
  (fg, hi) => `
    <circle cx="48" cy="48" r="30" fill="none" stroke="${fg}" stroke-width="3" opacity=".85"/>
    <circle cx="48" cy="48" r="19" fill="none" stroke="${fg}" stroke-width="3" opacity=".5"/>
    <circle cx="48" cy="48" r="8" fill="${hi}"/>`,
  // 6. 点阵
  (fg, hi) => `
    <g fill="${fg}">
      <circle cx="29" cy="29" r="5"/><circle cx="48" cy="29" r="5" opacity=".4"/><circle cx="67" cy="29" r="5"/>
      <circle cx="29" cy="48" r="5" opacity=".4"/><circle cx="48" cy="48" r="7.5" fill="${hi}"/><circle cx="67" cy="48" r="5" opacity=".4"/>
      <circle cx="29" cy="67" r="5"/><circle cx="48" cy="67" r="5" opacity=".4"/><circle cx="67" cy="67" r="5"/>
    </g>`,
  // 7. 音频脉冲
  (fg) => `
    <path d="M12 52h13l7-19 11 36 8-25 5 8h28" fill="none" stroke="${fg}" stroke-width="4.2" stroke-linecap="round" stroke-linejoin="round"/>`,
  // 8. 轨道
  (fg, hi) => `
    <ellipse cx="48" cy="48" rx="31" ry="14" fill="none" stroke="${fg}" stroke-width="3" transform="rotate(-28 48 48)" opacity=".8"/>
    <circle cx="48" cy="48" r="12" fill="${fg}"/>
    <circle cx="73" cy="29" r="5.2" fill="${hi}"/>`,
  // 9. 菱形叠层
  (fg, hi) => `
    <rect x="27" y="27" width="31" height="31" rx="6" transform="rotate(45 42.5 42.5)" fill="${fg}" opacity=".85"/>
    <rect x="35" y="35" width="31" height="31" rx="6" transform="rotate(45 50.5 50.5)" fill="${hi}" opacity=".9"/>`,
  // 10. 星芒
  (fg, hi) => `
    <path d="M48 15l6.8 19.7L74 41.5l-19.2 6.8L48 68l-6.8-19.7L22 41.5l19.2-6.8z" fill="${fg}"/>
    <circle cx="71" cy="25" r="4.2" fill="${hi}"/>
    <circle cx="25" cy="69" r="3.2" fill="${hi}" opacity=".8"/>`,
];

/** 按 seed 生成确定性 SVG 字符串（96×96，圆角由外层 CSS 裁切） */
export function buildAvatarSvg(seed) {
  const n = Number.isFinite(Number(seed)) ? Math.abs(Math.trunc(Number(seed))) : 1;
  const pal = PALETTES[n % PALETTES.length];
  const pat = PATTERNS[Math.floor(n / PALETTES.length) % PATTERNS.length];
  const gid = 'a' + (n % 100003);
  const art = pat(pal.fg, pal.hi, pal.a);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96" width="96" height="96">`
    + `<defs><linearGradient id="${gid}" x1="0" y1="0" x2="1" y2="1">`
    + `<stop offset="0" stop-color="${pal.a}"/><stop offset="1" stop-color="${pal.b}"/>`
    + `</linearGradient></defs>`
    + `<rect width="96" height="96" fill="url(#${gid})"/>${art}</svg>`;
}

/** 上传头像落盘：清理旧扩展名文件，原子写入 */
export function saveUploadedAvatar(userId, ext, buf) {
  try {
    if (!MIME[ext] || !SAFE_ID.test(String(userId))) return false;
    fs.mkdirSync(AVATAR_DIR, { recursive: true });
    for (const e of Object.keys(MIME)) {
      if (e === ext) continue;
      const old = path.join(AVATAR_DIR, `${userId}.${e}`);
      if (fs.existsSync(old)) fs.rmSync(old, { force: true });
    }
    const file = path.join(AVATAR_DIR, `${userId}.${ext}`);
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, file);
    return true;
  } catch (err) {
    console.error('[avatar] 保存失败', err.message);
    return false;
  }
}

/** 读取上传过的头像（返回 { type, data }；未上传/文件丢失返回 null） */
export function readUploadedAvatar(user) {
  if (!user?.avatar || !MIME[user.avatar] || !SAFE_ID.test(String(user.id))) return null;
  try {
    const file = path.join(AVATAR_DIR, `${user.id}.${user.avatar}`);
    return { type: MIME[user.avatar], data: fs.readFileSync(file) };
  } catch {
    return null;
  }
}

/** 删除上传头像（恢复默认随机 SVG 时调用） */
export function removeUploadedAvatar(userId) {
  if (!SAFE_ID.test(String(userId))) return;
  for (const e of Object.keys(MIME)) {
    try { fs.rmSync(path.join(AVATAR_DIR, `${userId}.${e}`), { force: true }); } catch { /* ignore */ }
  }
}
