/**
 * 数据层落盘自检（离线）：
 *  - 正常 save → flushAll 落盘成功，cacheStats 无 error
 *  - 落盘失败（目录只读）时 dirty 保持 true 且 cacheStats 暴露 error（管理端可见，不静默丢数据）
 *  - 故障恢复后再次 flush 成功：error 清空、dirty 归 false、数据完整写入
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cfm-store-persist-'));
const dataDir = path.join(tmp, 'data');
fs.mkdirSync(dataDir, { recursive: true });
process.env.CFM_DATA_DIR = dataDir;
process.env.CFM_MUSIC_DIR = path.join(tmp, 'music');

const { store, flushAll, cacheStats } = await import('./store.js');
store.init({ bootstrapAdmin: false });
const usersFile = path.join(dataDir, 'users.json');

let pass = 0;
function ok(name, fn) {
  fn();
  console.log(`  ✓ ${name}`);
  pass++;
}

ok('正常保存 → flushAll 落盘成功，cacheStats 无 error', () => {
  const users = store.getUsers();
  users.u1 = { id: 'u1', username: 'alice' };
  store.saveUsers(users);
  const st = flushAll();
  assert.equal(st.users.error, null);
  assert.equal(st.users.dirty, false);
  const disk = JSON.parse(fs.readFileSync(usersFile, 'utf8'));
  assert.equal(disk.u1?.username, 'alice');
});

ok('落盘失败：dirty 保持 true 且 cacheStats 暴露 error（不静默丢数据）', () => {
  const users = store.getUsers();
  users.u2 = { id: 'u2', username: 'bob' };
  store.saveUsers(users);
  fs.chmodSync(dataDir, 0o500); // 目录只读 → 写 tmp/rename 失败
  try {
    const st = flushAll();
    assert.ok(st.users.error, 'flush 失败必须在 cacheStats 中可见');
    assert.equal(st.users.dirty, true, '失败后仍应标记 dirty 等待重试');
    assert.equal(cacheStats().users.error, st.users.error);
  } finally {
    fs.chmodSync(dataDir, 0o700);
  }
});

ok('故障恢复后再次 flush：error 清空、数据完整落盘', () => {
  const st = flushAll();
  assert.equal(st.users.error, null);
  assert.equal(st.users.dirty, false);
  const disk = JSON.parse(fs.readFileSync(usersFile, 'utf8'));
  assert.equal(disk.u1?.username, 'alice', '此前已成功的数据不丢');
  assert.equal(disk.u2?.username, 'bob', '失败期间的数据在恢复后补写成功');
});

fs.chmodSync(dataDir, 0o700);
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n全部通过：${pass} 项`);
