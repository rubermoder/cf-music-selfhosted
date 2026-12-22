/** 本地索引存储层自检（离线）：SQLite 首选 + 旧 JSON 自动迁移 + 无 sqlite 回退 JSON */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadStoredIndex, saveStoredIndex, isSqliteAvailable, activeIndexFile } from './local-index-store.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cfm-index-store-'));
let seq = 0;
const newFiles = () => {
  seq++;
  return { dbFile: path.join(tmp, `idx-${seq}.db`), jsonFile: path.join(tmp, `idx-${seq}.json`) };
};
const track = (key, title) => ({
  key, songId: key.replace(/^local:/, ''), platform: 'local', path: `中文音乐/歌手/${title}.flac`,
  cloudPath: `115open(x)/包/中文音乐/歌手/${title}.flac`, title, artist: '歌手', album: '专辑',
  ext: '.flac', size: 1000 + key.length, hasLyric: true, hasCover: false,
});

assert.equal(isSqliteAvailable(), true, '当前 Node 应内置 node:sqlite（Node 22.5+）');

// ---- 1. 空目录：返回空索引且不创建 db ----
{
  const f = newFiles();
  const r = loadStoredIndex(f);
  assert.equal(r.meta, null);
  assert.deepEqual(r.tracks, {});
  assert.equal(fs.existsSync(f.dbFile), false, '空目录读索引不应创建空 db 文件');
  assert.equal(activeIndexFile(f), f.dbFile);
  console.log('✓ 空目录：返回空索引、不创建空 db');
}

// ---- 2. 旧 JSON 自动迁移：内容一致 + 旧 JSON 改名 .bak + 后续只读 db ----
{
  const f = newFiles();
  const meta = { version: 2, builtAt: 1796800000000, tookMs: 1234, counts: { audio: 2, tracks: 2 }, mounts: { a: { audio: 2 } } };
  const tracks = { 'local:aaa': track('local:aaa', '甲'), 'local:bbb': track('local:bbb', '乙') };
  fs.writeFileSync(f.jsonFile, JSON.stringify({ meta, tracks }));
  const r = loadStoredIndex(f);
  assert.deepEqual(r.meta, meta);
  assert.deepEqual(r.tracks, tracks);
  assert.ok(fs.existsSync(f.dbFile), '迁移后应生成 db 文件');
  assert.ok(fs.existsSync(f.jsonFile + '.bak'), '旧 JSON 应改名 .bak 留备份');
  assert.equal(fs.existsSync(f.jsonFile), false, '旧 JSON 不应留在原路径（避免旧数据回流）');
  // 改动 .bak 后重新读取，必须读的是 db 而不是旧 JSON
  const bak = JSON.parse(fs.readFileSync(f.jsonFile + '.bak', 'utf8'));
  bak.tracks['local:zzz'] = track('local:zzz', '旧数据');
  fs.writeFileSync(f.jsonFile + '.bak', JSON.stringify(bak));
  const r2 = loadStoredIndex(f);
  assert.deepEqual(r2.tracks, tracks, '再次读取只认 SQLite');
  assert.equal(r2.meta.builtAt, meta.builtAt);
  console.log('✓ 旧 JSON 自动迁移：meta/tracks 一致，旧 JSON 改名 .bak 且不再回流');
}

// ---- 3. 保存/重读：顺序保持 + 覆盖保存清掉旧曲目 ----
{
  const f = newFiles();
  const tracks = {};
  for (const k of ['local:c3', 'local:c1', 'local:c2']) tracks[k] = track(k, k);
  const meta = { version: 2, builtAt: 1, counts: { tracks: 3 } };
  saveStoredIndex(f, { meta, tracks });
  const r = loadStoredIndex(f);
  assert.deepEqual(Object.keys(r.tracks), ['local:c3', 'local:c1', 'local:c2'], '曲目顺序应与写入一致');
  assert.deepEqual(r.tracks, tracks);
  assert.deepEqual(r.meta, meta);

  const meta2 = { version: 2, builtAt: 2, counts: { tracks: 1 } };
  saveStoredIndex(f, { meta: meta2, tracks: { 'local:c9': track('local:c9', '新') } });
  const r2 = loadStoredIndex(f);
  assert.deepEqual(Object.keys(r2.tracks), ['local:c9'], '整表替换：旧曲目必须清空');
  assert.equal(r2.meta.builtAt, 2);
  console.log('✓ 保存/重读：顺序保持、覆盖保存整表替换');
}

// ---- 4. 有旧 JSON 时直接保存：切到 db 并把旧 JSON 改名 .bak ----
{
  const f = newFiles();
  fs.writeFileSync(f.jsonFile, JSON.stringify({ meta: { version: 1 }, tracks: { 'local:old': track('local:old', '旧') } }));
  saveStoredIndex(f, { meta: { version: 2, builtAt: 5 }, tracks: { 'local:new': track('local:new', '新') } });
  assert.ok(fs.existsSync(f.dbFile));
  assert.ok(fs.existsSync(f.jsonFile + '.bak'));
  assert.equal(fs.existsSync(f.jsonFile), false);
  const r = loadStoredIndex(f);
  assert.deepEqual(Object.keys(r.tracks), ['local:new']);
  console.log('✓ 直接保存：切到 SQLite 并把旧 JSON 改名 .bak');
}

// ---- 5. 损坏的 db：抛错交给调用方降级（不静默返回半截数据） ----
{
  const f = newFiles();
  fs.writeFileSync(f.dbFile, 'this is not a sqlite database at all');
  assert.throws(() => loadStoredIndex(f), '损坏的 db 应抛错');
  console.log('✓ 损坏 db：抛错由调用方降级');
}

// ---- 6. 无 sqlite 回退 JSON：读写都走 local-index.json，不产生 db ----
{
  const f = newFiles();
  const meta = { version: 2, builtAt: 7, counts: { tracks: 1 } };
  const tracks = { 'local:j1': track('local:j1', 'JSON') };
  saveStoredIndex(f, { meta, tracks }, { forceJson: true });
  assert.ok(fs.existsSync(f.jsonFile), '回退模式写 JSON');
  assert.equal(fs.existsSync(f.dbFile), false, '回退模式不产生 db');
  assert.equal(activeIndexFile(f, { forceJson: true }), f.jsonFile);
  const r = loadStoredIndex(f, { forceJson: true });
  assert.deepEqual(r.tracks, tracks);
  assert.deepEqual(r.meta, meta);
  console.log('✓ 无 sqlite 回退 JSON：读写正常、不产生 db');
}

// ---- 7. 规模校验：3000 首写入 + 读回一致（NAS 真实索引约 3.3 万首） ----
{
  const f = newFiles();
  const tracks = {};
  for (let i = 0; i < 3000; i++) tracks[`local:${String(i).padStart(16, '0')}`] = track(`local:${String(i).padStart(16, '0')}`, `歌${i}`);
  const meta = { version: 2, builtAt: 9, counts: { tracks: 3000 } };
  const t0 = Date.now();
  saveStoredIndex(f, { meta, tracks });
  const saveMs = Date.now() - t0;
  const t1 = Date.now();
  const r = loadStoredIndex(f);
  const loadMs = Date.now() - t1;
  assert.equal(Object.keys(r.tracks).length, 3000);
  assert.deepEqual(r.tracks['local:0000000000001499'], tracks['local:0000000000001499']);
  console.log(`✓ 规模校验：3000 首写入 ${saveMs}ms / 读回 ${loadMs}ms，数据一致`);
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log('\n本地索引存储层自检全部通过');
