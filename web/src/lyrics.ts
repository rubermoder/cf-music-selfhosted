/** 轻量 LRC 解析：逐行时间戳 + 翻译映射，供展开播放器滚动高亮 */

export interface LyricLine {
  time: number;
  text: string;
  trans?: string;
}

/** 解析 [mm:ss.xx]文本 多行 LRC */
export function parseLrc(lrc: string): LyricLine[] {
  if (!lrc) return [];
  const lines: LyricLine[] = [];
  const re = /\[(\d{1,3}):(\d{2})(?:\.(\d{1,3}))?\]/g;
  for (const raw of lrc.split(/\r?\n/)) {
    const matches = [...raw.matchAll(re)];
    if (!matches.length) continue;
    const text = raw.replace(re, '').trim();
    if (!text) continue;
    for (const m of matches) {
      const min = Number(m[1]);
      const sec = Number(m[2]);
      const frac = m[3] ? Number(m[3].padEnd(3, '0')) / 1000 : 0;
      lines.push({ time: min * 60 + sec + frac, text });
    }
  }
  return lines.sort((a, b) => a.time - b.time);
}

/** 合并主歌词与翻译（按时间戳对齐） */
export function mergeTranslation(lines: LyricLine[], tlyric: string): LyricLine[] {
  const trans = parseLrc(tlyric);
  if (!trans.length) return lines;
  const map = new Map(trans.map((t) => [t.time.toFixed(2), t.text]));
  return lines.map((l) => ({ ...l, trans: map.get(l.time.toFixed(2)) }));
}

/** 当前时间对应的行索引 */
export function currentLineIndex(lines: LyricLine[], time: number): number {
  if (!lines.length) return -1;
  let idx = 0;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].time <= time + 0.15) idx = i;
    else break;
  }
  return idx;
}

export function fmtTime(sec: number): string {
  if (!sec || !isFinite(sec)) return '00:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}
