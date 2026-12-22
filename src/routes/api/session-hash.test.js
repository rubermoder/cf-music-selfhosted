/**
 * 会话存储自检（离线）：
 *  - 落盘 data/sessions.json 只存 token 的 SHA-256 摘要，不存明文 token
 *  - 旧版明文 token 的 sessions.json 首次加载自动迁移为摘要 key，且旧 Cookie 仍可鉴权
 *  - createSession / currentUser / touchSession / deleteSession / invalidateUserSessions 全链路
 *  - 过期会话：加载时清理、pruneExpiredSessions 清理并落盘
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cfm-session-hash-'));
const dataDir = path.join(tmp, 'data');
fs.mkdirSync(dataDir, { recursive: true });
process.env.CFM_DATA_DIR = dataDir;
process.env.CFM_MUSIC_DIR = path.join(tmp, 'music');
delete process.env.CFM_ADMIN_PASS;

const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

const { hashPassword, store } = await import('../../core/store.js');
const uid = 'u-test-1';
const { salt, hash } = hashPassword('pw-123456');
// 先写好用户，再 init store（init 只在文件缺失时写空壳）
fs.writeFileSync(
  path.join(dataDir, 'users.json'),
  JSON.stringify({ [uid]: { id: uid, username: 'tester', salt, hash, isAdmin: false, subsonicPass: 'x', avatarSeed: 1 } }),
  'utf8'
);
store.init({ bootstrapAdmin: false });

// 旧版 sessions.json：明文 token 作 key + 一条已过期会话
const legacyRaw = 'legacy-plain-token-abc123';
const expiredRaw = 'expired-plain-token-zzz';
const sessionsFile = path.join(dataDir, 'sessions.json');
fs.writeFileSync(
  sessionsFile,
  JSON.stringify({
    [legacyRaw]: { userId: uid, expireAt: Date.now() + 3600_000 },
    [expiredRaw]: { userId: uid, expireAt: Date.now() - 1000 },
  }),
  'utf8'
);

const ctx = await import('./api-context.js');
const readSessionsFile = () => JSON.parse(fs.readFileSync(sessionsFile, 'utf8'));

let pass = 0;
function ok(name, fn) {
  fn();
  console.log(`  ✓ ${name}`);
  pass++;
}

ok('加载旧版 sessions.json：明文 token 迁移为 SHA-256 key，过期项被清理，磁盘不再留明文', () => {
  const disk = readSessionsFile();
  const keys = Object.keys(disk);
  assert.equal(keys.length, 1, '只应剩 1 条未过期会话');
  assert.equal(keys[0], sha256(legacyRaw), 'key 应为 token 的 sha256');
  assert.ok(!JSON.stringify(disk).includes(legacyRaw), '磁盘不应再出现明文 token');
  assert.ok(!JSON.stringify(disk).includes(expiredRaw), '过期会话应被清理');
  assert.equal(ctx.sessions.has(legacyRaw), false, '内存表也不应以明文 token 为 key');
  assert.equal(ctx.sessions.has(sha256(legacyRaw)), true);
});

ok('迁移后旧 Cookie 仍可鉴权（升级不掉登录）', () => {
  const req = { headers: { cookie: `cfm_session=${legacyRaw}` } };
  const user = ctx.currentUser(req);
  assert.equal(user?.id, uid);
});

ok('createSession：返回原始随机 token，表与磁盘只存摘要', () => {
  const raw = ctx.createSession(uid);
  assert.match(raw, /^[0-9a-f]{48}$/);
  assert.equal(ctx.sessions.has(raw), false, '内存表不应以明文 token 为 key');
  assert.equal(ctx.sessions.has(sha256(raw)), true);
  const diskText = fs.readFileSync(sessionsFile, 'utf8');
  assert.ok(!diskText.includes(raw), 'sessions.json 不应出现明文 token');
  assert.ok(diskText.includes(sha256(raw)), 'sessions.json 应含摘要 key');
  const user = ctx.currentUser({ headers: { cookie: `cfm_session=${raw}` } });
  assert.equal(user?.id, uid);
});

ok('touchSession 滑动续期：摘要命中则顺延 expireAt', () => {
  const raw = ctx.createSession(uid);
  const key = sha256(raw);
  const before = ctx.sessions.get(key).expireAt;
  assert.equal(ctx.touchSession(raw), true);
  assert.ok(ctx.sessions.get(key).expireAt >= before);
  assert.equal(ctx.touchSession('not-a-real-token'), false);
});

ok('deleteSession：登出后 Cookie 立即失效，摘要从磁盘移除', () => {
  const raw = ctx.createSession(uid);
  const key = sha256(raw);
  ctx.deleteSession(raw);
  assert.equal(ctx.currentUser({ headers: { cookie: `cfm_session=${raw}` } }), null);
  assert.ok(!fs.readFileSync(sessionsFile, 'utf8').includes(key));
});

ok('pruneExpiredSessions：清理过期会话并落盘', () => {
  const raw = ctx.createSession(uid);
  const key = sha256(raw);
  ctx.sessions.set(sha256('another-expired'), { userId: uid, expireAt: Date.now() - 5 });
  const removed = ctx.pruneExpiredSessions();
  assert.equal(removed, 1);
  assert.equal(ctx.sessions.has(key), true, '未过期会话保留');
  assert.equal(ctx.sessions.has(sha256('another-expired')), false);
  assert.ok(!fs.readFileSync(sessionsFile, 'utf8').includes(sha256('another-expired')));
});

ok('invalidateUserSessions：某用户全部会话一次性失效', () => {
  ctx.createSession(uid);
  ctx.createSession(uid);
  ctx.invalidateUserSessions(uid);
  assert.equal([...ctx.sessions.values()].filter((s) => s.userId === uid).length, 0);
  assert.deepEqual(readSessionsFile(), {});
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n全部通过：${pass} 项`);
