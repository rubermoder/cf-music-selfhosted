/**
 * 优雅退出测试（离线）：
 * 真实拉起 src/server.js（临时数据目录 + 随机端口），验证
 *   1) SIGTERM 时先落盘（debounce 期内刚写的歌单/会话不丢）再快速以 code 0 退出；
 *   2) 有半开连接（只发了一半请求头）拖着时，宽限期到后强制断开仍以 code 0 退出，不会挂死到被 SIGKILL；
 *   3) 连续两次 SIGTERM 幂等，不报错。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ADMIN_PASS = 'shutdown-Pass-7c1e';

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

async function startServer(extraEnv = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cfm-shutdown-'));
  const dataDir = path.join(tmp, 'data');
  const musicDir = path.join(tmp, 'music');
  fs.mkdirSync(dataDir, { recursive: true });
  const port = await freePort();
  const env = {
    ...process.env,
    CFM_HOST: '127.0.0.1',
    CFM_PORT: String(port),
    CFM_DATA_DIR: dataDir,
    CFM_MUSIC_DIR: musicDir,
    CFM_ADMIN_USER: 'admin',
    CFM_ADMIN_PASS: ADMIN_PASS,
    ...extraEnv,
  };
  delete env.HTTP_PROXY;
  delete env.HTTPS_PROXY;
  delete env.http_proxy;
  delete env.https_proxy;
  const child = spawn(process.execPath, ['src/server.js'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  const exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`服务提前退出（code=${child.exitCode}）：\n${log}`);
    try {
      const r = await fetch(`${base}/api/health`);
      if (r.ok) return { tmp, dataDir, base, child, exited, getLog: () => log };
    } catch { /* 还没起来 */ }
    await new Promise((r) => setTimeout(r, 120));
  }
  child.kill('SIGKILL');
  throw new Error(`等待 /api/health 超时：\n${log}`);
}

function cleanup(ctx) {
  if (ctx.child.exitCode === null) ctx.child.kill('SIGKILL');
  fs.rmSync(ctx.tmp, { recursive: true, force: true });
}

let pass = 0;
async function ok(name, fn) {
  await fn();
  console.log(`  ✓ ${name}`);
  pass++;
}

try {
  // 1) SIGTERM 前刚写的歌单（debounce 200ms 未到）必须在退出前落盘，且快速退出
  {
    const ctx = await startServer();
    try {
      const login = await fetch(`${ctx.base}/api/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'admin', password: ADMIN_PASS }),
      });
      assert.equal(login.status, 200);
      const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
      const created = await fetch(`${ctx.base}/api/playlist/create`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ name: '关停落盘验证' }),
      });
      assert.equal(created.status, 200);

      await ok('SIGTERM：debounce 期内的歌单与会话在退出前落盘，1.5s 内以 code 0 退出', async () => {
        const plFile = path.join(ctx.dataDir, 'playlists.json');
        const before = fs.existsSync(plFile) ? JSON.parse(fs.readFileSync(plFile, 'utf8')) : { lists: {} };
        const dirtyNow = Object.values(before).some((u) => u && u.lists && u.lists['关停落盘验证']);
        assert.equal(dirtyNow, false, '刚创建时新歌单还在 debounce 窗口内，尚未落盘');
        const t0 = Date.now();
        ctx.child.kill('SIGTERM');
        const { code } = await Promise.race([
          ctx.exited,
          new Promise((_, rej) => setTimeout(() => rej(new Error('SIGTERM 后 1.5s 未退出')), 1500)),
        ]);
        const cost = Date.now() - t0;
        assert.equal(code, 0, `退出码应为 0，日志：\n${ctx.getLog()}`);
        assert.ok(cost < 1500, `退出耗时 ${cost}ms 应小于 1500ms`);
        const pl = JSON.parse(fs.readFileSync(plFile, 'utf8'));
        assert.ok(Object.values(pl).some((u) => u && u.lists && u.lists['关停落盘验证']), '歌单应已落盘');
        const sessions = JSON.parse(fs.readFileSync(path.join(ctx.dataDir, 'sessions.json'), 'utf8'));
        assert.ok(Object.keys(sessions).length >= 1, '会话应已落盘');
      });
    } finally {
      cleanup(ctx);
    }
  }

  // 2) 有半开连接（只发了一半请求头）拖着时，宽限期到后强制断开退出
  {
    const ctx = await startServer({ CFM_SHUTDOWN_TIMEOUT_MS: '400' });
    let socket;
    try {
      await new Promise((resolve, reject) => {
        socket = net.connect(Number(new URL(ctx.base).port), '127.0.0.1', resolve);
        socket.once('error', reject);
      });
      socket.write('GET /api/health HTTP/1.1\r\nHost: 127.0.0.1\r\n'); // 故意不写结尾空行

      await ok('半开连接拖住时：宽限期（400ms）到后强制断开，2s 内以 code 0 退出', async () => {
        const t0 = Date.now();
        ctx.child.kill('SIGTERM');
        ctx.child.kill('SIGTERM'); // 第二次应被幂等忽略
        const { code } = await Promise.race([
          ctx.exited,
          new Promise((_, rej) => setTimeout(() => rej(new Error('宽限后 2s 仍未退出')), 2000)),
        ]);
        const cost = Date.now() - t0;
        assert.equal(code, 0, `退出码应为 0，日志：\n${ctx.getLog()}`);
        assert.ok(cost >= 300, `应等宽限期（实测 ${cost}ms）`);
        assert.match(ctx.getLog(), /强制断开剩余连接/);
      });
    } finally {
      socket?.destroy();
      cleanup(ctx);
    }
  }

  console.log(`\n全部通过：${pass} 项`);
} catch (err) {
  console.error('优雅退出测试失败：', err?.stack || err);
  process.exitCode = 1;
}
