/**
 * 每日推荐共享逻辑：全站多个入口（发现页三主卡 / 每日推荐歌单详情）共用同一份
 * 「按本地日期做种子的确定性洗牌」结果——同一天稳定、跨天自动变化，无需后端落库。
 *
 * 数据池策略：优先本地曲库的最近添加（免网络、可离线播 12 首），
 * 本地不足 4 首时回退在线新歌（播放时按音源解析）。
 */
import type { LibraryEntry, Song } from './types';

export interface DailyTrack {
  key: string;
  title: string;
  artist: string;
  album?: string;
  cover?: string;
  raw: any;
  local: boolean;
}

/** 每日推荐在歌单详情里的虚拟歌单名（不写入服务端自建歌单） */
export const DAILY_PLAYLIST_NAME = '每日推荐';

/** 当天日期种子：20261216，保证同一天稳定、跨天变化 */
export function dailyDateKey(d = new Date()): number {
  return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
}

/** 确定性洗牌（LCG 伪随机），同一 seed 输出同一顺序 */
export function seededShuffle<T>(arr: T[], seed: number): T[] {
  const out = [...arr];
  let s = (seed || 1) % 2147483647;
  const rand = () => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296; };
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** 从 store 计算当天 12 首每日推荐（发现页卡片与歌单详情共用，保证两处完全一致） */
export function dailyTracksFor(store: any, date = new Date()): { tracks: DailyTrack[]; local: boolean } {
  const recent: DailyTrack[] = [];
  for (const r of store.discover?.recent || []) {
    const entry = (store.library as LibraryEntry[]).find((x) => x.key === r.key);
    if (entry) recent.push({ key: r.key, title: r.title, artist: r.artist, album: r.album, cover: r.cover, raw: entry, local: true });
  }
  const online: DailyTrack[] = (store.onlineHome?.newSongs || []).map((s: Song) => ({
    key: s.key, title: s.title, artist: s.artist, album: s.album, cover: s.cover, raw: s, local: false,
  }));
  const local = recent.length >= 4;
  const pool = local ? recent : online;
  return { tracks: seededShuffle(pool, dailyDateKey(date)).slice(0, 12), local };
}

/** 封面用的中文日期信息（12.16 / 2026 / 星期三） */
export function dailyCoverDate(d = new Date()) {
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return {
    md: `${mm}.${dd}`,
    month: d.getMonth() + 1,
    day: d.getDate(),
    year: d.getFullYear(),
    weekday: `星期${'日一二三四五六'[d.getDay()]}`,
    label: `${d.getMonth() + 1}月${d.getDate()}日 星期${'日一二三四五六'[d.getDay()]}`,
  };
}
