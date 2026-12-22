/**
 * API 最小链路集成冒烟（离线）：
 * 真实拉起 src/server.js（临时数据目录 + 随机端口），走一遍
 *   health → site-config → 未登录拦截 → 登录（错/对）→ /api/me → /api/library → /api/local/summary
 *   → 管理员权限（未登录 401 / 登录 200）→ 404 → 登出失效
 * 目的：18 个既有 test 基本只覆盖 core/ 叶子，本用例守住 routes/api 这一层的主干不被改坏。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cfm-api-smoke-'));
const dataDir = path.join(tmp, 'data');
const musicDir = path.join(tmp, 'music');
fs.mkdirSync(dataDir, { recursive: true });

const ADMIN_PASS = 'smoke-Pass-4f9a2c';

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

const port = await freePort();
const base = `http://127.0.0.1:${port}`;

const env = { ...process.env, CFM_HOST: '127.0.0.1', CFM_PORT: String(port), CFM_DATA_DIR: dataDir, CFM_MUSIC_DIR: musicDir, CFM_ADMIN_USER: 'admin', CFM_ADMIN_PASS: ADMIN_PASS };
delete env.HTTP_PROXY;
delete env.HTTPS_PROXY;
delete env.http_proxy;
delete env.https_proxy;

const child = spawn(process.execPath, ['src/server.js'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
let serverLog = '';
child.stdout.on('data', (d) => (serverLog += d));
child.stderr.on('data', (d) => (serverLog += d));

async function waitHealth(timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`服务提前退出（code=${child.exitCode}）：\n${serverLog}`);
    try {
      const r = await fetch(`${base}/api/health`);
      if (r.ok) return r;
    } catch {
      /* 还没起来 */
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`等待 /api/health 超时：\n${serverLog}`);
}

function req(method, p, { cookie, body } = {}) {
  const headers = {};
  if (cookie) headers.Cookie = cookie;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  return fetch(`${base}${p}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
}

let pass = 0;
async function ok(name, fn) {
  await fn();
  console.log(`  ✓ ${name}`);
  pass++;
}

try {
  await waitHealth();
  let cookie = '';

  await ok('GET /api/health 返回 running + 版本号与 package.json 一致', async () => {
    const r = await req('GET', '/api/health');
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.ok, true);
    assert.equal(j.data.status, 'running');
    assert.equal(j.data.version, pkg.version);
  });

  await ok('GET /api/site-config 下发登录皮肤配置', async () => {
    const j = await (await req('GET', '/api/site-config')).json();
    assert.equal(j.ok, true);
    assert.equal(typeof j.data.loginStyle, 'string');
  });

  await ok('未登录：/api/me 返回 null，/api/library 与 /api/admin/overview 均 401', async () => {
    const me = await (await req('GET', '/api/me')).json();
    assert.equal(me.ok, true);
    assert.equal(me.data, null);
    assert.equal((await req('GET', '/api/library')).status, 401);
    assert.equal((await req('GET', '/api/admin/overview')).status, 401);
  });

  await ok('POST /api/login 错误口令 → 401，正确口令 → 200 + cfm_session Cookie', async () => {
    const bad = await req('POST', '/api/login', { body: { username: 'admin', password: 'wrong-pass' } });
    assert.equal(bad.status, 401);
    const r = await req('POST', '/api/login', { body: { username: 'admin', password: ADMIN_PASS } });
    assert.equal(r.status, 200);
    const setCookie = r.headers.get('set-cookie') || '';
    assert.match(setCookie, /cfm_session=/);
    cookie = setCookie.split(';')[0];
    const j = await r.json();
    assert.equal(j.data.username, 'admin');
    assert.equal(j.data.isAdmin, true);
  });

  await ok('已登录：/api/me 返回 admin；/api/library 返回数组；/api/local/summary 可用', async () => {
    const me = await (await req('GET', '/api/me', { cookie })).json();
    assert.equal(me.data.username, 'admin');
    const lib = await (await req('GET', '/api/library', { cookie })).json();
    assert.equal(lib.ok, true);
    assert.ok(Array.isArray(lib.data));
    const local = await (await req('GET', '/api/local/summary', { cookie })).json();
    assert.equal(local.ok, true);
    assert.equal(local.data.hasCredentials, false, '临时数据目录不应带 CD2 凭据');
  });

  await ok('管理员接口：管理员 Cookie 可访问 /api/admin/overview', async () => {
    const r = await req('GET', '/api/admin/overview', { cookie });
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.ok, true);
  });

  await ok('公开接口：/api/qualities 返回各平台音质映射；/api/admin/sources 需管理员', async () => {
    const q = await (await req('GET', '/api/qualities')).json();
    assert.equal(q.ok, true);
    assert.equal(typeof q.data, 'object');
    assert.ok(q.data !== null);
    assert.equal((await req('GET', '/api/admin/sources')).status, 401);
    const src = await (await req('GET', '/api/admin/sources', { cookie })).json();
    assert.equal(src.ok, true);
  });

  await ok('站点配置：非法 loginStyle → 400，合法值 → 200 且 GET 生效', async () => {
    const bad = await req('POST', '/api/site-config', { cookie, body: { loginStyle: 'not-a-style' } });
    assert.equal(bad.status, 400);
    const good = await req('POST', '/api/site-config', { cookie, body: { loginStyle: 'aurora' } });
    assert.equal(good.status, 200);
    const cfg = await (await req('GET', '/api/site-config')).json();
    assert.equal(cfg.data.loginStyle, 'aurora');
  });

  await ok('歌单 CRUD：创建（重名 409 / 空名 400）→ 加歌 → 批量加歌 → 移除', async () => {
    assert.equal((await req('POST', '/api/playlist/create', { cookie, body: { name: '   ' } })).status, 400);
    const created = await req('POST', '/api/playlist/create', { cookie, body: { name: '通勤' } });
    assert.equal(created.status, 200);
    assert.equal((await req('POST', '/api/playlist/create', { cookie, body: { name: '通勤' } })).status, 409);

    const added = await req('POST', '/api/playlist/add', {
      cookie,
      body: { key: 'wy:123', list: '通勤', title: '测试歌', artist: '测试歌手', platform: 'wy', songId: '123' },
    });
    assert.equal(added.status, 200);
    assert.equal((await req('POST', '/api/playlist/add', { cookie, body: { list: '通勤' } })).status, 400, '缺 key 应 400');

    const batch = await req('POST', '/api/playlist/add-batch', {
      cookie,
      body: { list: '通勤', songs: [{ key: 'tx:1', title: 'a' }, { key: 'tx:2', title: 'b' }] },
    });
    assert.equal(batch.status, 200);

    let pl = (await (await req('GET', '/api/playlist', { cookie })).json()).data;
    assert.deepEqual(pl.lists['通勤'], ['wy:123', 'tx:1', 'tx:2']);
    assert.equal(pl.meta['wy:123'].title, '测试歌');

    const removed = await req('POST', '/api/playlist/remove', { cookie, body: { key: 'wy:123', list: '通勤' } });
    assert.equal(removed.status, 200);
    pl = (await (await req('GET', '/api/playlist', { cookie })).json()).data;
    assert.deepEqual(pl.lists['通勤'], ['tx:1', 'tx:2']);
  });

  await ok('普通用户权限边界：可建歌单，但管理端接口 403（overview / users / site-config）', async () => {
    const weak = await req('POST', '/api/admin/users/create', { cookie, body: { username: 'bob', password: '123' } });
    assert.equal(weak.status, 400, '密码过短应 400');
    const c = await req('POST', '/api/admin/users/create', { cookie, body: { username: 'bob', password: 'bob-pass-123' } });
    assert.equal(c.status, 200);
    const bobId = (await c.json()).data.id;
    assert.equal((await req('POST', '/api/admin/users/create', { cookie, body: { username: 'bob', password: 'bob-pass-123' } })).status, 409, '重名应 409');

    const login = await req('POST', '/api/login', { body: { username: 'bob', password: 'bob-pass-123' } });
    assert.equal(login.status, 200);
    const bobCookie = (login.headers.get('set-cookie') || '').split(';')[0];

    assert.equal((await req('GET', '/api/admin/overview', { cookie: bobCookie })).status, 403);
    assert.equal((await req('GET', '/api/admin/users', { cookie: bobCookie })).status, 403);
    assert.equal((await req('POST', '/api/site-config', { cookie: bobCookie, body: { loginStyle: 'neon' } })).status, 403);
    assert.equal((await req('POST', '/api/playlist/create', { cookie: bobCookie, body: { name: 'bob 的歌单' } })).status, 200);

    // 删除用户：会话立即失效、引用清理
    const del = await req('POST', '/api/admin/users/delete', { cookie, body: { id: bobId } });
    assert.equal(del.status, 200);
    const me = await (await req('GET', '/api/me', { cookie: bobCookie })).json();
    assert.equal(me.data, null, '删用户后旧会话应失效');
    assert.equal((await req('POST', '/api/login', { body: { username: 'bob', password: 'bob-pass-123' } })).status, 401);
    const users = await (await req('GET', '/api/admin/users', { cookie })).json();
    assert.ok(!users.data.some((u) => u.username === 'bob'));
  });

  await ok('管理端缓存：POST /api/admin/cache/flush 返回各文件 dirty/error 状态', async () => {
    const r = await req('POST', '/api/admin/cache/flush', { cookie });
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.ok, true);
    assert.ok(j.data && typeof j.data === 'object');
    assert.ok('users' in j.data && 'library' in j.data);
    assert.equal(j.data.users.error, null);
  });

  await ok('未知路由 → 404', async () => {
    const r = await req('GET', '/api/definitely-not-a-route', { cookie });
    assert.equal(r.status, 404);
  });

  await ok('POST /api/logout 后旧 Cookie 立即失效', async () => {
    const out = await req('POST', '/api/logout', { cookie });
    assert.equal(out.status, 200);
    const me = await (await req('GET', '/api/me', { cookie })).json();
    assert.equal(me.data, null);
    assert.equal((await req('GET', '/api/library', { cookie })).status, 401);
  });

  console.log(`\n全部通过：${pass} 项`);
} catch (err) {
  console.error('API 冒烟失败：', err?.stack || err);
  console.error('--- 服务日志 ---\n' + serverLog);
  process.exitCode = 1;
} finally {
  child.kill('SIGTERM');
  await new Promise((r) => setTimeout(r, 200));
  if (child.exitCode === null) child.kill('SIGKILL');
  fs.rmSync(tmp, { recursive: true, force: true });
}
