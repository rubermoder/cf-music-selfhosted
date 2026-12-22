/**
 * QQ 音乐 musics.fcg 的 zzc 签名（单一来源）
 *
 * 搜索（search.js）与歌手头像（artist-avatar.js）都要请求 u.y.qq.com/cgi-bin/musics.fcg，
 * 该接口要求 body 的 sha1 派生签名（原样移植自洛雪 tx/utils/crypto.js）。
 * 两处各写一份容易在改动时漏改一处，这里收敛为共享实现。
 */
import crypto from 'node:crypto';

const PART_1_INDEXES = [23, 14, 6, 36, 16, 40, 7, 19];
const PART_2_INDEXES = [16, 1, 32, 12, 19, 27, 8, 5];
const SCRAMBLE_VALUES = [89, 39, 179, 150, 218, 82, 58, 252, 177, 52, 186, 123, 120, 64, 242, 133, 143, 161, 121, 179];

/**
 * 对请求体 JSON 字符串生成 zzc 签名。
 * @param {string} text 已序列化的请求体
 * @returns {string}
 */
export function zzcSign(text) {
  const hash = crypto.createHash('sha1').update(text).digest('hex');
  const pick = (idx) => idx.map((i) => hash[i]).join('');
  const part3 = SCRAMBLE_VALUES.map((v, i) => v ^ parseInt(hash.slice(i * 2, i * 2 + 2), 16));
  const b64 = Buffer.from(part3).toString('base64').replace(/[\\/+=]/g, '');
  return `zzc${pick(PART_1_INDEXES)}${b64}${pick(PART_2_INDEXES)}`.toLowerCase();
}

/** 每次请求随机生成的 searchid（32 位十六进制 + 5 位数字） */
export function randomSearchId() {
  let guid = '';
  for (let i = 0; i < 32; i++) guid += Math.floor(Math.random() * 16).toString(16);
  return guid.toUpperCase() + String(Math.floor(Math.random() * 100000)).padStart(5, '0');
}
