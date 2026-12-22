/** CF Music 全局状态 · 共享叶子工具（无 store 依赖） */

/** 浏览器 <audio> 原生可播的扩展名，与后端 src/core/transcode.js 的 NATIVE_EXTS 对齐。
 *  本地挂载的其余格式（ape/wma/dsf/dff/aiff…）需服务端转 FLAC 才能播。 */
export const NATIVE_EXTS = ['mp3', 'flac', 'm4a', 'mp4', 'aac', 'wav', 'ogg', 'opus', 'webm'];
/** 归一化歌名+主歌手：用于「本地只读条目 ↔ 在线下载条目」跨 key 同曲判定 */
export const normTrack = (v?: string) => String(v || '').toLowerCase()
  .replace(/[\s·•\-_—:：()（）\[\]【】"'，,、/\\]/g, '').trim();
export const mainArtist = (v?: string) => String(v || '').split(/[\/、,，&]/)[0];

/** 本会话已为这些归一化曲目发起过「本地特殊格式 → 可信正式版」自动补档，避免重复消耗音源额度。
 *  只记内存：重启后 findLocalEntry 若命中已有下载条目便不再触发，见 shouldAutoFetchOfficial。 */
export const autoFetched = new Set<string>();
