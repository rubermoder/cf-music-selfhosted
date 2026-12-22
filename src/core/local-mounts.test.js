/** 本地曲库多挂载目录自检（离线 mock WebDAV）：key 稳定 + mountId + 关闭过滤 + 增量合并 + 配置原子写 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfm-mounts-'));
process.env.CFM_DATA_DIR = tmpDir;
process.env.CFM_LOCAL_USER = 'u';
process.env.CFM_LOCAL_PASS = 'p';

/**
 * mock CD2 WebDAV。关键点（对应真实 CD2 行为）：
 *  - legacy：DAV 用户 root 锁在 A 包，PROPFIND /dav/... 返回相对 A 包根的路径（不含 A_ROOT）；
 *  - 多 mount：DAV 用户 root=/，PROPFIND /dav/<davRoot>/... 返回相对虚拟根的完整路径（含 A_ROOT/B_ROOT），
 *    buildIndex 用 stripPrefix=davRoot 剥离 → 相对路径，故两种模式 songId 输入一致、key 稳定。
 */
const A_ROOT = '115open(x)/A大包';
const B_ROOT = '115open(x)/B无损';
const CONTENT = {
  A: {
    '': { dirs: ['中文音乐'] },
    '中文音乐': { dirs: ['歌手A'] },
    '中文音乐/歌手A': { dirs: ['专辑A'] },
    '中文音乐/歌手A/专辑A': { files: [['歌A - 林俊杰.flac', 100]] },
  },
  B: {
    '': { dirs: ['流行'] },
    '流行': { dirs: ['歌手B'] },
    '流行/歌手B': { dirs: ['专辑B'] },
    '流行/歌手B/专辑B': { files: [['周杰伦 - 稻香.ape', 200]] },
  },
};
function respond(rel) {
  let which = 'A';
  let base = rel;
  if (rel === A_ROOT || rel.startsWith(A_ROOT + '/')) { which = 'A'; base = rel.slice(A_ROOT.length).replace(/^\//, ''); }
  else if (rel === B_ROOT || rel.startsWith(B_ROOT + '/')) { which = 'B'; base = rel.slice(B_ROOT.length).replace(/^\//, ''); }
  const node = CONTENT[which][base] || {};
  const prefix = rel ? rel + '/' : '';
  const dirs = (node.dirs || []).map((d) => `${prefix}${d}`);
  const files = (node.files || []).map(([n, size]) => ({ p: `${prefix}${n}`, size }));
  return `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">` +
    [...dirs.map((d) => `<d:response><d:href>/dav/${d}/</d:href><d:resourcetype><d:collection/></d:resourcetype></d:response>`),
     ...files.map((f) => `<d:response><d:href>/dav/${f.p}</d:href><d:resourcetype/><d:getcontentlength>${f.size}</d:getcontentlength></d:response>`)].join('') +
    `</d:multistatus>`;
}
const originalFetch = globalThis.fetch;
globalThis.fetch = async (url, opts) => {
  const u = String(url);
  if (!u.includes('/dav/')) return originalFetch(url, opts);
  const rel = decodeURIComponent(u.split('/dav/')[1].split('?')[0]).replace(/\/+$/, '');
  return { ok: true, status: 207, text: async () => respond(rel) };
};

const cfgFile = path.join(tmpDir, 'local-library.json');
fs.writeFileSync(cfgFile, JSON.stringify({
  enabled: true,
  baseUrl: 'http://127.0.0.1:19798',
  davUser: 'u', davPass: 'p',
  cloudPrefix: A_ROOT,
  rootPath: '',
}));

const L = await import('./local-library.js');
const { songIdOf } = L;

// ---- 1. legacy 模式：只扫一个目录，key = songIdOf(相对 DAV 根路径) ----
let r = await L.buildIndex();
assert.equal(Object.keys(r.tracks).length, 1, 'legacy 只扫一个目录');
const legacyTrack = Object.values(r.tracks)[0];
const REL_A = '中文音乐/歌手A/专辑A/歌A - 林俊杰.flac';
assert.equal(legacyTrack.key, `local:${songIdOf(REL_A)}`);
assert.equal(legacyTrack.path, REL_A, 'legacy path 相对音乐包根（不含 A_ROOT）');
assert.equal(legacyTrack.cloudPath, `${A_ROOT}/${REL_A}`, 'legacy cloudPath = cloudPrefix/path');
console.log('✓ legacy 单目录：key/path/cloudPath 符合改造前语义');

// ---- 2. 迁移到多目录：A 的 key 不变；新增 B ----
const saved = L.saveMounts([
  { id: 'a', name: 'A 大包', davRoot: A_ROOT, enabled: true },
  { id: 'b', name: 'B 无损', davRoot: B_ROOT, enabled: true },
]);
assert.equal(saved.length, 2);
r = await L.buildIndex();
assert.equal(Object.keys(r.tracks).length, 2, '多目录扫到两首');
const aTrack = Object.values(r.tracks).find((t) => t.mountId === 'a');
const bTrack = Object.values(r.tracks).find((t) => t.mountId === 'b');
assert.ok(aTrack && bTrack, '两个 mount 各一首');
assert.equal(aTrack.path, REL_A);
assert.equal(aTrack.key, legacyTrack.key, '★ 迁移后 A 的 key 与 legacy 完全一致（歌单引用不失效）');
assert.equal(aTrack.cloudPath, `${A_ROOT}/${REL_A}`);
assert.equal(bTrack.path, '流行/歌手B/专辑B/周杰伦 - 稻香.ape');
assert.equal(bTrack.ext, '.ape');
assert.equal(bTrack.cloudPath, `${B_ROOT}/流行/歌手B/专辑B/周杰伦 - 稻香.ape`);
console.log('✓ 多目录：两个 mount 各扫各的，A 的 key 稳定，ape 正常');

// ---- 3. 落盘 + 关闭目录过滤 ----
L.saveIndex(r);
L.reloadIndex();
assert.equal(L.getLocalEntries().length, 2);
L.saveMounts([
  { id: 'a', name: 'A 大包', davRoot: A_ROOT, enabled: true },
  { id: 'b', name: 'B 无损', davRoot: B_ROOT, enabled: false },
]);
L.reloadIndex();
assert.equal(L.getLocalEntries().length, 1, '关闭 B 后合并视图只剩 A');
assert.equal(L.getLocalStats().counts.audio, 1, '统计按启用目录重算');
assert.equal(L.getLocalStats().artists, 1);
console.log('✓ 关闭目录：合并视图与统计即时过滤，索引数据未删');

// ---- 4. 单目录增量刷新：只重扫 B，A 的 key 保留 ----
L.saveMounts([
  { id: 'a', name: 'A 大包', davRoot: A_ROOT, enabled: true },
  { id: 'b', name: 'B 无损', davRoot: B_ROOT, enabled: true },
]);
L.reloadIndex();
const before = Object.values(L.loadIndex().tracks).map((t) => t.key).sort();
const inc = await L.refreshLocalIndex({ mountIds: ['b'] });
assert.equal(inc.error, null, '增量刷新无错误');
L.reloadIndex();
const after = Object.values(L.loadIndex().tracks).map((t) => t.key).sort();
assert.deepEqual(after, before, '★ 增量刷新 B 后 A 的 key 全部保留');
console.log('✓ 单目录增量刷新：其它目录 key 不变');

// ---- 5. 配置原子写：凭据保留 ----
const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
assert.equal(cfg.davUser, 'u', '凭据保留');
assert.equal(cfg.mounts.length, 2);
console.log('✓ 配置原子写：凭据字段未被破坏');

// ---- 6. 中途取消：不写盘，旧索引逐字节保留 ----
const davFetch = globalThis.fetch;
globalThis.fetch = async (url, opts) => {
  if (opts?.method === 'PROPFIND' && opts.signal) {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, 120);
      opts.signal.addEventListener('abort', () => {
        clearTimeout(timer);
        reject(opts.signal.reason || new Error('aborted'));
      }, { once: true });
    });
  }
  return davFetch(url, opts);
};
const idxFile = L.getIndexStorageFile(); // SQLite 优先（local-index.db），无 sqlite 回退 local-index.json
const beforeBytes = fs.readFileSync(idxFile);
const beforeKeys = Object.values(L.loadIndex().tracks).map((t) => t.key).sort();
const running = L.refreshLocalIndex({ mountIds: ['a'] });
// 等第一批处理完、扫描进度出现后再取消（模拟用户点「中止扫描」）
for (let i = 0; i < 100 && !L.getRefreshState().progress; i++) await new Promise((r) => setTimeout(r, 5));
const cancelAck = L.cancelLocalRefresh();
assert.equal(cancelAck.cancelRequested, true, '取消请求已受理');
const cancelled = await running;
assert.equal(cancelled.running, false);
assert.equal(cancelled.cancelled, true, '扫描标记为已中止，不是失败');
assert.ok(cancelled.error.includes('原索引保持不变'));
assert.deepEqual(fs.readFileSync(idxFile), beforeBytes, '★ 中止后索引文件逐字节未变');
L.reloadIndex();
assert.deepEqual(Object.values(L.loadIndex().tracks).map((t) => t.key).sort(), beforeKeys, '★ 旧 key / 歌单引用全部保留');
assert.equal(L.cancelLocalRefresh().cancelled, true, '重复取消不会破坏已完成状态');
globalThis.fetch = davFetch;
console.log('✓ 中途取消：旧索引零改动，歌单引用不失效');

// ---- 7. 继承旧条目（无 mountId）：按 cloudPath 归属，目录数不再显示 0 ----
L.saveMounts([
  { id: 'a', name: 'A 大包', davRoot: A_ROOT, enabled: true },
  { id: 'b', name: 'B 无损', davRoot: B_ROOT, enabled: true },
]);
const inherited = { ...legacyTrack };          // legacy 条目没有 mountId，对应线上 V9 的 32553 首
delete inherited.mountId;
L.saveIndex({
  tracks: { [inherited.key]: inherited, [bTrack.key]: bTrack },
  counts: { audio: 1, tracks: 2 },             // 故意模拟线上 meta.counts.audio=1755 的不一致
  perMount: { b: { name: 'B 无损', audio: 1, enabledAt: Date.now() } },
  tookMs: 1,
});
L.reloadIndex();
const s7 = L.getLocalStats();
assert.equal(s7.mounts.find((m) => m.id === 'a').audio, 1, '★ 继承的旧条目归属 A，不显示 0 首');
assert.equal(s7.mounts.find((m) => m.id === 'b').audio, 1, '重扫过的 B 统计仍正确');
assert.equal(s7.counts.audio, 2, '总曲目数按实际条目重算，不受错误的 meta.counts.audio 影响');
assert.equal(L.getLocalEntries().length, 2);
L.saveMounts([
  { id: 'a', name: 'A 大包', davRoot: A_ROOT, enabled: false },
  { id: 'b', name: 'B 无损', davRoot: B_ROOT, enabled: true },
]);
L.reloadIndex();
assert.equal(L.getLocalEntries().length, 1, '★ 关闭 A 后继承条目同步从合并视图移除');
assert.equal(L.getLocalStats().mounts.find((m) => m.id === 'a').audio, 1, '关闭后仍显示上次扫描数（索引未删）');
console.log('✓ 继承旧条目：按 cloudPath 归属统计，关闭目录同步过滤');

// ---- 8. 同曲跨目录归并：元数据继承 + 多格式 + FLAC 优先 + key/索引零改动 ----
L.saveMounts([
  { id: 'a', name: 'A 大包', davRoot: A_ROOT, enabled: true },
  { id: 'b', name: 'B 无损', davRoot: B_ROOT, enabled: true },
]);
// V9 版本：有专辑 + 有封面 + FLAC；酷狗版本：平铺无专辑无封面 + APE
const mk = (key, songId, mountId, rel, album, ext, hasCover) => ({
  key: `local:${key}`, songId, mountId, platform: 'local', path: rel,
  cloudPath: `${mountId === 'b' ? B_ROOT : A_ROOT}/${rel}`,
  title: '丑八怪', artist: '薛之谦', album, genre: '流行', year: 2013,
  ext, size: ext === '.flac' ? 30000000 : 20000000, hasLyric: false, hasCover,
});
const v9Track = mk('aaaa111111111111', 'aaaa111111111111', 'a', '中文/薛之谦/意外/薛之谦 - 丑八怪.flac', '意外', '.flac', true);
const kgTrack = mk('bbbb222222222222', 'bbbb222222222222', 'b', '薛之谦 - 丑八怪.ape', '', '.ape', false);
// 另一个不同专辑的同名曲（不参与合并）
const otherAlbum = mk('cccc333333333333', 'cccc333333333333', 'a', '中文/薛之谦/现场/薛之谦 - 丑八怪.flac', '现场版', '.flac', true);
const idxBefore8 = JSON.stringify({ [v9Track.key]: v9Track, [kgTrack.key]: kgTrack, [otherAlbum.key]: otherAlbum });
L.saveIndex({
  tracks: { [v9Track.key]: v9Track, [kgTrack.key]: kgTrack, [otherAlbum.key]: otherAlbum },
  counts: { audio: 3, tracks: 3 }, perMount: {}, tookMs: 1,
});
L.reloadIndex();
const entries8 = L.getLocalEntries();
const merged = entries8.find((e) => e.key === v9Track.key);
assert.ok(merged, '★ 合并条目的 key = V9 那条（歌单引用不失效）');
assert.equal(entries8.length, 2, '两条同名但一张专辑一张平铺 → 合并成 1 条 + 另一张专辑 1 条 = 2');
assert.equal(merged.album, '意外', '★ 合并条目继承 V9 的专辑标签');
assert.equal(merged.hasCover, true, '★ 合并条目继承封面');
assert.deepEqual(merged.formats, ['flac', 'ape'], '★ 同时显示 FLAC 与 APE 两种格式');
assert.ok(merged.file.includes(encodeURIComponent(v9Track.key)), '★ 播放走 FLAC（V9 key）而非 APE');
assert.equal(merged.quality, 'flac');
assert.equal(JSON.stringify(L.loadIndex().tracks), idxBefore8, '★ 索引文件零改动');
// 关闭 V9：两条都在索引里，酷狗那条应顶上变成独立可播条目
L.saveMounts([
  { id: 'a', name: 'A 大包', davRoot: A_ROOT, enabled: false },
  { id: 'b', name: 'B 无损', davRoot: B_ROOT, enabled: true },
]);
L.reloadIndex();
const afterOff = L.getLocalEntries();
assert.equal(afterOff.length, 1, '关闭 V9 后合并视图只剩酷狗那条 APE');
assert.equal(afterOff[0].key, kgTrack.key, '★ 酷狗 key 仍独立可播（按 key 播放不失效）');
console.log('✓ 同曲归并：元数据继承 / 多格式 / FLAC 优先 / key 与索引零改动');

globalThis.fetch = originalFetch;
fs.rmSync(tmpDir, { recursive: true, force: true });
console.log('\n✓ 多挂载目录自检全部通过');
