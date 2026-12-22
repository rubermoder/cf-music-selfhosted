/**
 * 本地曲库索引存储层（叶子模块，零项目内依赖）
 *
 * 首选 node:sqlite（Node 22 内置，data/local-index.db）：
 *   - kv 表存 meta（单行 JSON）；
 *   - tracks 表逐条存曲目（key + json），整表替换放在一个事务里；
 *   - 首次打开时若 db 不存在而旧 local-index.json 存在 → 自动导入，并把旧 JSON 改名为
 *     local-index.json.bak 留作备份（之后不再自动读取，避免旧数据回流）。
 * 运行环境没有 node:sqlite（旧 Node / 未编译 SQLite）时自动回退旧 JSON 原子写（tmp → rename）。
 *
 * 对外只暴露同步的 loadStoredIndex / saveStoredIndex，返回结构与旧 JSON 版一致：{ meta, tracks }。
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

let sqliteMod;
let sqliteProbed = false;
/** 探测 node:sqlite 是否可用（只探测一次；失败静默回退 JSON） */
export function isSqliteAvailable() {
  if (sqliteProbed) return Boolean(sqliteMod);
  sqliteProbed = true;
  try {
    sqliteMod = require('node:sqlite');
  } catch {
    sqliteMod = null;
  }
  return Boolean(sqliteMod);
}

/** 测试用：允许强制走 JSON 回退路径 / 重置探测 */
export function __setSqliteForTest(mod) {
  sqliteProbed = true;
  sqliteMod = mod;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS tracks (key TEXT PRIMARY KEY, json TEXT NOT NULL);
`;

function writeJsonAtomic(file, payload) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(payload), 'utf8');
  fs.renameSync(tmp, file);
}

function writeDb(dbFile, payload) {
  const { DatabaseSync } = sqliteMod;
  fs.mkdirSync(path.dirname(dbFile), { recursive: true });
  const db = new DatabaseSync(dbFile);
  try {
    db.exec('PRAGMA journal_mode = DELETE');
    db.exec(SCHEMA);
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec('DELETE FROM tracks');
      const ins = db.prepare('INSERT INTO tracks (key, json) VALUES (?, ?)');
      for (const [key, track] of Object.entries(payload.tracks || {})) {
        ins.run(key, JSON.stringify(track));
      }
      const putMeta = db.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v');
      putMeta.run('meta', JSON.stringify(payload.meta ?? null));
      db.exec('COMMIT');
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch { /* 事务已结束 */ }
      throw err;
    }
  } finally {
    db.close();
  }
}

function readDb(dbFile) {
  const { DatabaseSync } = sqliteMod;
  const db = new DatabaseSync(dbFile);
  try {
    const rows = db.prepare('SELECT key, json FROM tracks ORDER BY rowid').all();
    const tracks = {};
    for (const r of rows) tracks[r.key] = JSON.parse(r.json);
    const metaRow = db.prepare('SELECT v FROM kv WHERE k = ?').get('meta');
    const meta = metaRow ? JSON.parse(metaRow.v) : null;
    return { meta, tracks };
  } finally {
    db.close();
  }
}

/** 旧 JSON → SQLite 迁移：成功后旧 JSON 改名 .bak（保留备份，不再自动读取） */
function migrateJsonToDb(dbFile, jsonFile) {
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(jsonFile, 'utf8'));
  } catch (err) {
    console.warn(`[local-index] 旧 JSON 解析失败，跳过迁移：${err.message}`);
    return null;
  }
  const payload = { meta: raw?.meta ?? null, tracks: raw?.tracks || {} };
  writeDb(dbFile, payload);
  const bak = jsonFile + '.bak';
  try {
    fs.renameSync(jsonFile, bak);
  } catch (err) {
    console.warn(`[local-index] 旧 JSON 改名备份失败（不影响已写入的 SQLite）：${err.message}`);
  }
  console.log(`[local-index] 已把 ${path.basename(jsonFile)} 迁移到 ${path.basename(dbFile)}（${Object.keys(payload.tracks).length} 首），旧文件保留为 ${path.basename(bak)}`);
  return payload;
}

/**
 * 读索引：优先 SQLite；db 不存在而旧 JSON 存在时自动迁移；都没有返回空索引。
 * db 损坏时抛错，由调用方决定降级（与旧 JSON 读取失败的处理一致）。
 */
export function loadStoredIndex({ dbFile, jsonFile }, opts = {}) {
  const useSqlite = !opts.forceJson && isSqliteAvailable();
  if (!useSqlite) {
    if (!fs.existsSync(jsonFile)) return { meta: null, tracks: {} };
    const raw = JSON.parse(fs.readFileSync(jsonFile, 'utf8'));
    return { meta: raw?.meta ?? null, tracks: raw?.tracks || {} };
  }
  if (fs.existsSync(dbFile)) return readDb(dbFile);
  if (fs.existsSync(jsonFile)) {
    const migrated = migrateJsonToDb(dbFile, jsonFile);
    if (migrated) return migrated;
  }
  return { meta: null, tracks: {} };
}

/** 写索引：SQLite 事务整表替换；无 sqlite 时回退 JSON 原子写。返回写入的 meta。 */
export function saveStoredIndex({ dbFile, jsonFile }, payload, opts = {}) {
  const useSqlite = !opts.forceJson && isSqliteAvailable();
  if (!useSqlite) {
    writeJsonAtomic(jsonFile, payload);
    return payload.meta;
  }
  const dbExisted = fs.existsSync(dbFile);
  writeDb(dbFile, payload);
  // 之前是 JSON 存储（本次直接走保存而非先读）：同样把旧 JSON 改名备份，避免旧数据回流
  if (!dbExisted && fs.existsSync(jsonFile)) {
    try {
      fs.renameSync(jsonFile, jsonFile + '.bak');
      console.log(`[local-index] 已切换到 ${path.basename(dbFile)}，旧 ${path.basename(jsonFile)} 保留为 ${path.basename(jsonFile)}.bak`);
    } catch (err) {
      console.warn(`[local-index] 旧 JSON 改名备份失败：${err.message}`);
    }
  }
  return payload.meta;
}

/** 当前生效的索引文件路径（日志/后台展示用） */
export function activeIndexFile({ dbFile, jsonFile }, opts = {}) {
  if (!opts.forceJson && isSqliteAvailable()) return dbFile;
  return jsonFile;
}
