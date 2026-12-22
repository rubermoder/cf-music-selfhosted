/**
 * 首次启动强制改密自检（离线）：
 * 真实拉起 src/server.js，验证
 *   1) 未配置 CFM_ADMIN_PASS：默认口令建的管理员登录后 mustChangePassword=true；
 *   2) 改密前业务接口一律 403 code=PASSWORD_CHANGE_REQUIRED，/api/me 与 /api/logout 仍可用；
 *   3) POST /api/account/password 校验当前密码 / 新密码长度 / 新旧相同；
 *   4) 改密成功后：旧 Cookie 失效、当前设备拿新 Cookie 且标记清除、业务接口恢复 200；
 *      旧口令登录 401，新口令登录 200 且不再要求改密；
 *   5) 配置了 CFM_ADMIN_PASS 时直接可用，不强制改密；
 *   6) 旧库升级：已存在且仍用默认口令的管理员，启动时自动补上强制改密标记。
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const DEFAULT_PASS = 'cfmusic123456';

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function startServer({ adminPass, seedUsers } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cfm-forcepass-'));
  const dataDir = path.join(tmp, 'data');
  const musicDir = path.join(tmp, 'music');
  fs.mkdirSync(dataDir, { recursive: true });
  if (seedUsers) fs.writeFileSync(path.join(dataDir, 'users.json'), JSON.stringify(seedUsers));
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const env = { ...process.env, CFM_HOST: '127.0.0.1', CFM_PORT: String(port), CFM_DATA_DIR: dataDir, CFM_MUSIC_DIR: musicDir, CFM_ADMIN_USER: 'admin' };
  delete env.CFM_ADMIN_PASS;
  delete env.HTTP_PROXY; delete env.HTTPS_PROXY; delete env.http_proxy; delete env.https_proxy;
  if (adminPass !== undefined) env.CFM_ADMIN_PASS = adminPass;
  const child = spawn(process.execPath, ['src/server.js'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  const exited = new Promise((resolve) => child.once('exit', (code) => resolve(code)));
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`服务提前退出（code=${child.exitCode}）：\n${log}`);
    try { const r = await fetch(`${base}/api/health`); if (r.ok) break; } catch { /* 还没起来 */ }
    await new Promise((r) => setTimeout(r, 120));
  }
  return { tmp, dataDir, base, child, exited, getLog: () => log };
}

function cleanup(ctx) {
  if (ctx.child.exitCode === null) ctx.child.kill('SIGKILL');
  fs.rmSync(ctx.tmp, { recursive: true, force: true });
}

function makeRequest(base) {
  return async (method, p, { cookie, body } = {}) => {
    const headers = {};
    if (cookie) headers.Cookie = cookie;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const r = await fetch(`${base}${p}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    let j = null;
    try { j = await r.json(); } catch { /* 非 JSON */ }
    return { status: r.status, json: j, setCookie: r.headers.get('set-cookie') || '' };
  };
}

let pass = 0;
async function ok(name, fn) {
  await fn();
  console.log(`  ✓ ${name}`);
  pass++;
}

try {
  // ---- 1~4. 默认口令启动 → 强制改密全链路 ----
  {
    const ctx = await startServer();
    try {
      const req = makeRequest(ctx.base);
      let cookie = '';
      await ok('未配置 CFM_ADMIN_PASS：默认口令登录返回 mustChangePassword=true', async () => {
        const r = await req('POST', '/api/login', { body: { username: 'admin', password: DEFAULT_PASS } });
        assert.equal(r.status, 200);
        assert.equal(r.json.data.mustChangePassword, true);
        cookie = r.setCookie.split(';')[0];
        assert.match(cookie, /^cfm_session=/);
        const me = await req('GET', '/api/me', { cookie });
        assert.equal(me.json.data.mustChangePassword, true);
      });

      await ok('改密前：业务接口 403 + code=PASSWORD_CHANGE_REQUIRED，/api/logout 仍可用', async () => {
        for (const p of ['/api/library', '/api/playlist', '/api/admin/overview', '/api/preview-cache', '/api/platforms']) {
          const r = await req('GET', p, { cookie });
          assert.equal(r.status, 403, `${p} 应被拦截`);
          assert.equal(r.json.code, 'PASSWORD_CHANGE_REQUIRED', `${p} code`);
        }
        const out = await req('POST', '/api/logout', { cookie });
        assert.equal(out.status, 200);
      });

      await ok('改密校验：当前密码错误 / 新密码过短 / 新旧相同 → 400', async () => {
        const login = await req('POST', '/api/login', { body: { username: 'admin', password: DEFAULT_PASS } });
        cookie = login.setCookie.split(';')[0];
        const badCur = await req('POST', '/api/account/password', { cookie, body: { currentPassword: 'wrong-pass', newPassword: 'new-Pass-888' } });
        assert.equal(badCur.status, 400);
        assert.match(badCur.json.error, /当前密码不正确/);
        const tooShort = await req('POST', '/api/account/password', { cookie, body: { currentPassword: DEFAULT_PASS, newPassword: '123' } });
        assert.equal(tooShort.status, 400);
        assert.match(tooShort.json.error, /至少/);
        const same = await req('POST', '/api/account/password', { cookie, body: { currentPassword: DEFAULT_PASS, newPassword: DEFAULT_PASS } });
        assert.equal(same.status, 400);
        assert.match(same.json.error, /不能与当前密码相同/);
        // 校验失败后仍处于强制改密状态
        assert.equal((await req('GET', '/api/library', { cookie })).status, 403);
      });

      await ok('改密成功：旧 Cookie 失效、新 Cookie 生效、标记清除、业务接口恢复、旧口令失效', async () => {
        const NEW_PASS = 'New-Pass-9f3a';
        const oldCookie = cookie;
        const r = await req('POST', '/api/account/password', { cookie: oldCookie, body: { currentPassword: DEFAULT_PASS, newPassword: NEW_PASS } });
        assert.equal(r.status, 200);
        assert.equal(r.json.ok, true);
        const newCookie = r.setCookie.split(';')[0];
        assert.match(newCookie, /^cfm_session=/);
        assert.notEqual(newCookie, oldCookie, '应签发新会话');

        // 旧会话已失效
        const meOld = await req('GET', '/api/me', { cookie: oldCookie });
        assert.equal(meOld.json.data, null);
        assert.equal((await req('GET', '/api/library', { cookie: oldCookie })).status, 401);

        // 新会话：标记清除、业务接口 200
        const me = await req('GET', '/api/me', { cookie: newCookie });
        assert.equal(me.json.data.mustChangePassword, false);
        assert.equal((await req('GET', '/api/library', { cookie: newCookie })).status, 200);
        assert.equal((await req('GET', '/api/playlist', { cookie: newCookie })).status, 200);

        // 旧口令登录失败，新口令登录成功且不再强制改密
        assert.equal((await req('POST', '/api/login', { body: { username: 'admin', password: DEFAULT_PASS } })).status, 401);
        const relogin = await req('POST', '/api/login', { body: { username: 'admin', password: NEW_PASS } });
        assert.equal(relogin.status, 200);
        assert.equal(relogin.json.data.mustChangePassword, false);
        const c2 = relogin.setCookie.split(';')[0];
        assert.equal((await req('GET', '/api/library', { cookie: c2 })).status, 200);

        // 登录页演示提示也随之消失（口令已非默认）
        const site = await req('GET', '/api/site-config');
        assert.equal(site.json.data.demoHint, null);
      });
    } finally {
      cleanup(ctx);
    }
  }

  // ---- 5. 配置了 CFM_ADMIN_PASS：不强制改密 ----
  {
    const ctx = await startServer({ adminPass: 'Explicit-Pass-123' });
    try {
      const req = makeRequest(ctx.base);
      await ok('配置 CFM_ADMIN_PASS：登录后 mustChangePassword=false，业务接口直接可用', async () => {
        const r = await req('POST', '/api/login', { body: { username: 'admin', password: 'Explicit-Pass-123' } });
        assert.equal(r.status, 200);
        assert.equal(r.json.data.mustChangePassword, false);
        const cookie = r.setCookie.split(';')[0];
        assert.equal((await req('GET', '/api/library', { cookie })).status, 200);
        assert.equal((await req('GET', '/api/admin/overview', { cookie })).status, 200);
      });
    } finally {
      cleanup(ctx);
    }
  }

  // ---- 6. 旧库升级：已有管理员仍用默认口令 → 启动自动补标 ----
  {
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = crypto.scryptSync(DEFAULT_PASS, salt, 64).toString('hex');
    const seedUsers = {
      'admin-legacy1': { id: 'admin-legacy1', username: 'admin', salt, hash, subsonicPass: 'legacySub123', avatarSeed: 7, isAdmin: true, createdAt: 1 },
    };
    const ctx = await startServer({ seedUsers });
    try {
      const req = makeRequest(ctx.base);
      await ok('旧库升级：仍用默认口令的管理员启动时自动补上强制改密标记', async () => {
        const r = await req('POST', '/api/login', { body: { username: 'admin', password: DEFAULT_PASS } });
        assert.equal(r.status, 200);
        assert.equal(r.json.data.mustChangePassword, true);
        const cookie = r.setCookie.split(';')[0];
        assert.equal((await req('GET', '/api/library', { cookie })).status, 403);
      });
    } finally {
      cleanup(ctx);
    }
  }

  console.log(`\n全部通过：${pass} 项`);
} catch (err) {
  console.error('强制改密自检失败：', err?.stack || err);
  process.exitCode = 1;
}
