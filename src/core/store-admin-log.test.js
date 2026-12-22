/**
 * 管理员初始化日志自检（离线）：
 *  - 首次启动创建管理员时，启动日志不得出现明文口令（自定义 CFM_ADMIN_PASS / 开发默认口令两种情形）
 *  - 管理员仍正常创建，且能用配置口令通过 verifyPassword 校验（防止「不打日志」顺手把口令写错）
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const storeUrl = pathToFileURL(path.join(here, 'store.js')).href;

// 子进程：真实走一遍 store.init()（首次启动 → 建管理员），校验管理员可登录
const CHILD = `
const { store, verifyPassword, flushAll } = await import(process.env.CFM_STORE_URL);
store.init();
flushAll();
const fs = await import('node:fs');
const users = JSON.parse(fs.readFileSync(process.env.CFM_USERS_FILE, 'utf8'));
const admin = Object.values(users).find((u) => u.isAdmin);
if (!admin) { console.error('NO_ADMIN'); process.exit(3); }
if (!verifyPassword(process.env.CFM_EXPECT_PASS, admin.salt, admin.hash)) { console.error('BAD_HASH'); process.exit(4); }
`;

function runBootstrap(pass) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cfm-admin-log-'));
  const dataDir = path.join(tmp, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const env = {
    ...process.env,
    CFM_DATA_DIR: dataDir,
    CFM_MUSIC_DIR: path.join(tmp, 'music'),
    CFM_STORE_URL: storeUrl,
    CFM_USERS_FILE: path.join(dataDir, 'users.json'),
  };
  delete env.CFM_ADMIN_PASS;
  delete env.CFM_ADMIN_USER;
  if (pass !== undefined) env.CFM_ADMIN_PASS = pass;
  env.CFM_EXPECT_PASS = pass ?? 'cfmusic123456';
  let out = '';
  try {
    out = execFileSync(process.execPath, ['--input-type=module', '-e', CHILD], {
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    out = String(err.stdout || '') + String(err.stderr || '');
    fs.rmSync(tmp, { recursive: true, force: true });
    throw new Error(`bootstrap child failed: ${out}`);
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  return out;
}

let pass = 0;
function ok(name, fn) {
  fn();
  console.log(`  ✓ ${name}`);
  pass++;
}

ok('自定义 CFM_ADMIN_PASS：日志不出现明文口令，且提示来源为环境变量', () => {
  const secret = 'TEST-S3cret-Pass-9f2c';
  const out = runBootstrap(secret);
  assert.match(out, /\[store\] 已创建管理员 admin/);
  assert.ok(!out.includes(secret), '日志泄露了 CFM_ADMIN_PASS 明文口令');
  assert.match(out, /CFM_ADMIN_PASS 环境变量/);
});

ok('未配置 CFM_ADMIN_PASS：日志不出现开发默认口令，且提示用环境变量覆盖', () => {
  const out = runBootstrap(undefined);
  assert.match(out, /\[store\] 已创建管理员 admin/);
  assert.ok(!out.includes('cfmusic123456'), '日志泄露了默认口令');
  assert.match(out, /开发默认值/);
});

ok('bootstrapAdmin:false 不创建管理员、不打印创建日志', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cfm-admin-skip-'));
  const dataDir = path.join(tmp, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const env = {
    ...process.env,
    CFM_DATA_DIR: dataDir,
    CFM_MUSIC_DIR: path.join(tmp, 'music'),
    CFM_STORE_URL: storeUrl,
    CFM_USERS_FILE: path.join(dataDir, 'users.json'),
  };
  delete env.CFM_ADMIN_PASS;
  const code = `const { store } = await import(process.env.CFM_STORE_URL); store.init({ bootstrapAdmin: false });`;
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', code], { env, encoding: 'utf8' });
  assert.ok(!/已创建管理员/.test(out), 'bootstrapAdmin:false 仍打印了创建日志');
  const users = JSON.parse(fs.readFileSync(path.join(dataDir, 'users.json'), 'utf8'));
  assert.equal(Object.values(users).filter((u) => u.isAdmin).length, 0);
  fs.rmSync(tmp, { recursive: true, force: true });
});

console.log(`\n全部通过：${pass} 项`);
