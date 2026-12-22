import type { ApiResponse } from './types';

/**
 * 统一 fetch 封装。
 * 网络异常（服务重启 / 断网）与非 JSON 响应统一转成 { ok:false, error }，
 * 避免调用方因抛错而卡在 loading 状态（各 action 都依赖 r.ok 收尾）。
 */
export async function api<T = any>(url: string, options: RequestInit = {}): Promise<ApiResponse<T>> {
  try {
    const res = await fetch(url, {
      credentials: 'same-origin',
      ...options,
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    });
    return await res.json();
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : '网络请求失败' };
  }
}

/** 从音频绝对路径提取 /music/ 下的相对 URL（含 preview/download 子目录） */
export function musicUrl(file?: string): string {
  if (!file) return '';
  // 后端下发的直接播放地址（如本地曲库 /api/local/stream?key=…）原样使用
  if (/^(?:https?:)?\/\//.test(file) || file.startsWith('/api/') || file.startsWith('/music/')) return file;
  const normalized = file.replace(/\\/g, '/');
  const idx = normalized.lastIndexOf('/music/');
  if (idx >= 0) return '/music/' + normalized.slice(idx + 7);
  return '/music/' + normalized.split('/').pop();
}

/** 音质中文标注 */
export function qualityLabel(q: string): string {
  const map: Record<string, string> = {
    '128k': '标准', '320k': '高品质', flac: '无损', ape: 'APE 无损', hires: '高解析',
    atmos: '杜比全景声', atmos_plus: '杜比全景声+', master: '母带', flac24bit: '24bit 无损',
    '32k': '流畅', '64k': '普通', '256k': '较高',
  };
  return map[q] || '';
}

/** 封面代理 URL（后端转发，规避防盗链/混合内容）；kind='avatar' 时后端把歌手头像落到 music/avatars */
export function coverUrl(raw?: string, kind?: 'avatar'): string {
  if (!raw) return '';
  // 同源接口地址（本地曲库封面 /api/local/cover?key=…）直接使用，不走外链代理
  if (raw.startsWith('/api/')) return raw;
  return '/api/cover?url=' + encodeURIComponent(raw) + (kind === 'avatar' ? '&kind=avatar' : '');
}

export function formatSize(bytes?: number): string {
  if (!bytes) return '';
  const KB = 1024, MB = KB * 1024, GB = MB * 1024, TB = GB * 1024;
  if (bytes < MB) return (bytes / KB).toFixed(0) + ' KB';
  if (bytes < GB) return (bytes / MB).toFixed(1) + ' MB';
  // 曲库总量常到几百 GB，止步 MB 会显示成「980869.1 MB」，既难读又会撑破窄屏统计卡
  if (bytes < TB) return (bytes / GB).toFixed(1) + ' GB';
  return (bytes / TB).toFixed(2) + ' TB';
}
