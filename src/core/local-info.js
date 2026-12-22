/**
 * 本地音源标签信息：把「这首歌在 NAS 上到底有没有、来自哪个平台/挂载、有哪些格式」
 * 归一成一个运行时字段 localInfo，附加到 LibraryEntry / Song 上供前端统一渲染。
 *
 * 铁律：
 * - 纯在线曲目（本地无文件）返回 undefined → 前端不打 local、不打任何格式角标。
 * - 试听缓存（preview）不算本地资产，绝不参与格式统计；只认 download 槽与挂载 variants。
 * - 只做运行时附加，不落盘、不改歌曲 key / 歌单引用。
 */

/** 格式优先级（高→低），与 local-library.js FORMAT_RANK 对齐并补充下载档位 */
const FORMAT_RANK = { flac24: 9, hires: 9, flac: 8, ape: 7, wav: 6, m4a: 5, mp3: 2 };

/** 下载档位字符串 → 展示格式（不计算 preview） */
function formatFromQuality(raw) {
  const q = String(raw || '').toLowerCase();
  if (!q) return '';
  if (/^(flac24bit|flac24|hires|master|atmos|atmos_plus|sq)$/.test(q)) return 'flac24';
  if (q === 'flac') return 'flac';
  if (q === 'ape') return 'ape';
  if (q === 'wav') return 'wav';
  if (q === 'm4a' || q === 'aac' || q === 'mp4a') return 'm4a';
  if (/^\d+k$/.test(q) || q === 'mp3') return 'mp3';
  return '';
}

/** 扩展名 → 展示格式 */
function formatFromExt(ext) {
  const e = String(ext || '').toLowerCase().replace(/^\./, '');
  if (e === 'flac') return 'flac';
  if (e === 'ape') return 'ape';
  if (e === 'wav') return 'wav';
  if (e === 'm4a' || e === 'aac' || e === 'mp4a') return 'm4a';
  if (e === 'mp3') return 'mp3';
  return '';
}

function sortFormats(list) {
  return [...new Set(list.filter(Boolean))].sort((a, b) => (FORMAT_RANK[b] || 0) - (FORMAT_RANK[a] || 0));
}

/** 从下载条目取格式：一个条目只有一个下载文件，档位优先、扩展名兜底，都不算 preview */
export function formatsFromDownload(entry) {
  const dq = entry?.download?.quality || entry?.quality || '';
  const f = formatFromQuality(dq);
  if (f) return [f]; // 档位已明确（含 flac24），不再从同一文件的 .flac 扩展名重复补一个普通 flac
  const file = String(entry?.download?.file || entry?.file || '');
  const fe = formatFromExt(file.slice(file.lastIndexOf('.')));
  return fe ? [fe] : [];
}

/** 从挂载条目取格式：优先已归并的 variants[].quality，否则用 ext */
export function formatsFromMount(entry) {
  const out = [];
  if (Array.isArray(entry?.variants) && entry.variants.length) {
    for (const v of entry.variants) {
      const f = formatFromQuality(v?.quality) || formatFromExt(v?.ext);
      if (f) out.push(f);
    }
  }
  if (!out.length) {
    const f = formatFromExt(entry?.ext) || formatFromQuality(entry?.quality);
    if (f) out.push(f);
  }
  return sortFormats(out);
}

/**
 * 判定下载槽是否是真实下载文件。
 * 注意：挂载条目（platform=local）的 download 槽只是 /api/local/stream 直链占位，
 * 不是用户下载的文件，绝不能据此判成「下载」来源。试听缓存 preview 同样不算。
 */
function hasRealDownload(entry) {
  if (!entry?.download?.file) return false;
  if (entry.platform === 'local' || entry.readonly === true || entry.origin === 'local') return false;
  return true;
}

/** 判定一个 LibraryEntry 是否是 NAS 本地资产 */
export function isLocalEntry(entry) {
  if (!entry) return false;
  if (entry.platform === 'local' || entry.readonly === true || entry.origin === 'local') return true;
  return hasRealDownload(entry);
}

/**
 * 生成 localInfo。
 * @param {object} entry 本地曲库条目
 * @returns {{local:boolean, kind:string, downloadPlatform?:string, mountCount:number, formats:string[]}|undefined}
 */
export function localInfoOf(entry) {
  if (!isLocalEntry(entry)) return undefined;
  const isMount = entry.platform === 'local' || entry.readonly === true || entry.origin === 'local';
  const hasDownload = hasRealDownload(entry);
  const mountIds = new Set();
  if (isMount) {
    if (Array.isArray(entry.variants)) {
      for (const v of entry.variants) if (v?.mountId) mountIds.add(v.mountId);
    }
    if (!mountIds.size && entry.mountId) mountIds.add(entry.mountId);
  }
  const info = {
    local: true,
    kind: isMount && hasDownload ? 'both' : (isMount ? 'mount' : 'download'),
    mountCount: mountIds.size,
    formats: isMount ? formatsFromMount(entry) : formatsFromDownload(entry),
  };
  if (hasDownload && entry.platform) info.downloadPlatform = entry.platform;
  return info;
}

/**
 * 合并两个 localInfo（同曲跨类归并用）：下载平台保留、挂载数累加、格式取并集降序。
 */
export function mergeLocalInfo(a, b) {
  if (!a) return b ? { ...b } : undefined;
  if (!b) return { ...a };
  const platforms = [a.downloadPlatform, b.downloadPlatform].filter(Boolean);
  const formats = sortFormats([...(a.formats || []), ...(b.formats || [])]);
  return {
    local: true,
    kind: 'both',
    downloadPlatform: platforms[0],
    mountCount: (a.mountCount || 0) + (b.mountCount || 0),
    formats,
  };
}

/** 归一化歌手/标题用于同曲分组 */
function normKey(s) {
  return String(s || '').toLowerCase().replace(/[\s·・\-_（）()\[\]【】]/g, '').trim();
}

/**
 * 同曲跨类归并（视图层，仅用于纯本地曲库列表）：
 * 同一首歌的下载版（platform=wy/kg…）与挂载版（platform=local）合并成一条，
 * localInfo.kind='both'、格式取并集、封面/专辑取信息最全者。
 * 只合并「既有下载又有挂载」的组；纯多版本下载同名曲保持独立（不动 key/歌单引用）。
 * @param {Array} songs fromLibrary() 生成的 Song 列表
 */
export function mergeLocalSongs(songs) {
  const groups = new Map();
  const order = [];
  for (const s of songs) {
    const li = s.localInfo;
    if (!li?.local) { order.push({ single: s }); continue; }
    const key = `${normKey(s.artist)}\u0000${normKey(s.title)}`;
    if (!groups.has(key)) {
      const g = { items: [] };
      groups.set(key, g);
      order.push({ group: g });
    }
    groups.get(key).items.push(s);
  }
  const out = [];
  for (const item of order) {
    if (item.single) { out.push(item.single); continue; }
    const items = item.group.items;
    const hasDL = items.some((s) => s.localInfo.kind === 'download' || s.localInfo.kind === 'both');
    const hasMount = items.some((s) => s.localInfo.kind === 'mount' || s.localInfo.kind === 'both');
    if (!(hasDL && hasMount)) { out.push(...items); continue; }
    // 主条目优先挂载版（专辑/封面信息更全，key 稳定），下载版并入 localInfo
    const ranked = [...items].sort((a, b) => {
      const sa = (a.localInfo.kind === 'mount' ? 2 : 0) + (a.cover ? 1 : 0);
      const sb = (b.localInfo.kind === 'mount' ? 2 : 0) + (b.cover ? 1 : 0);
      return sb - sa;
    });
    const primary = ranked[0];
    let li;
    for (const s of ranked) li = mergeLocalInfo(li, s.localInfo);
    out.push({
      ...primary,
      localInfo: li,
      cover: primary.cover || ranked.find((s) => s.cover)?.cover || '',
      formats: li.formats,
    });
  }
  return out;
}
