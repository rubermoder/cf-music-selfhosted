/**
 * Subsonic 兼容层冒烟（离线）：
 * 真实拉起 src/server.js（临时数据目录 + 预置 2 首在线曲库 + 随机端口），验证
 *   1) 未认证 / 错误口令 → failed + error.code=10（JSON 与 XML 两种格式）；
 *   2) 口令（p= / p=enc:hex）与 token+salt（md5(secret+salt)）三种认证都能 ping；
 *      /rest/ping.view 与 /ping.view 两种路径都通；
 *   3) 曲库映射：getUser / getLicense / getMusicFolders / getScanStatus / getArtists；
 *   4) 检索与详情：search3 命中歌曲与专辑；getAlbum 返回歌曲；不存在的专辑 → code 70；
 *   5) 默认返回 XML（根元素 subsonic-response status="ok"）。
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const ADMIN_PASS = 'subsonic-Pass-9a3f';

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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cfm-subsonic-smoke-'));
const dataDir = path.join(tmp, 'data');
const musicDir = path.join(tmp, 'music');
fs.mkdirSync(dataDir, { recursive: true });

// 预置 2 首在线曲库（同歌手两专辑），用于验证歌手/专辑/搜索映射
fs.writeFileSync(path.join(dataDir, 'library.json'), JSON.stringify({
  'wy:101': { key: 'wy:101', platform: 'wy', songId: '101', title: '夜曲', artist: '周杰伦', album: '十一月的萧邦', quality: '320k', file: path.join(musicDir, '夜曲 - 周杰伦.mp3'), size: 4200000, addedAt: 1796800000000 },
  'tx:202': { key: 'tx:202', platform: 'tx', songId: '202', title: '晴天', artist: '周杰伦', album: '叶惠美', quality: '320k', file: path.join(musicDir, '晴天 - 周杰伦.mp3'), size: 4100000, addedAt: 1796800001000 },
}));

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
      if (r.ok) return;
    } catch { /* 还没起来 */ }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`等待 /api/health 超时：\n${serverLog}`);
}

let pass = 0;
async function ok(name, fn) {
  await fn();
  console.log(`  ✓ ${name}`);
  pass++;
}

let subPass = '';
const qs = (o) => new URLSearchParams(o).toString();

try {
  await waitHealth();
  const login = await fetch(`${base}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: ADMIN_PASS }),
  });
  assert.equal(login.status, 200);
  const loginJson = await login.json();
  subPass = loginJson.data.subsonicPass;
  assert.ok(subPass && subPass.length >= 8, '登录应返回 subsonicPass');

  await ok('未认证 / 错误口令 → failed + error.code=10（JSON 与 XML 两种格式）', async () => {
    const noAuth = await (await fetch(`${base}/rest/ping.view?f=json`)).json();
    assert.equal(noAuth['subsonic-response'].status, 'failed');
    assert.equal(noAuth['subsonic-response'].error.code, 10);

    const badPass = await (await fetch(`${base}/rest/ping.view?f=json&u=admin&p=wrong`)).json();
    assert.equal(badPass['subsonic-response'].status, 'failed');
    assert.equal(badPass['subsonic-response'].error.code, 10);

    const xml = await (await fetch(`${base}/rest/ping.view?u=admin&p=wrong`)).text();
    assert.match(xml, /status="failed"/);
    assert.match(xml, /<error code="10"/);
  });

  await ok('三种认证（p= / p=enc:hex / t+s）与两种路径（/rest/ping.view、/ping.view）均可 ping', async () => {
    const enc = 'enc:' + Buffer.from(subPass, 'utf8').toString('hex');
    const salt = 'cfmsalt1';
    const token = crypto.createHash('md5').update(subPass + salt).digest('hex');
    for (const url of [
      `${base}/rest/ping.view?f=json&u=admin&p=${encodeURIComponent(subPass)}`,
      `${base}/rest/ping.view?f=json&u=admin&p=${encodeURIComponent(enc)}`,
      `${base}/rest/ping.view?f=json&u=admin&t=${token}&s=${salt}`,
      `${base}/ping.view?f=json&u=admin&p=${encodeURIComponent(subPass)}`,
      `${base}/rest/ping?f=json&u=admin&p=${encodeURIComponent(subPass)}`,
    ]) {
      const r = await (await fetch(url)).json();
      assert.equal(r['subsonic-response'].status, 'ok', `应通过：${url}`);
      assert.equal(r['subsonic-response'].version, '1.16.1');
      assert.equal(r['subsonic-response'].serverVersion, pkg.version);
    }
    const badToken = await (await fetch(`${base}/rest/ping.view?f=json&u=admin&t=${'0'.repeat(32)}&s=${salt}`)).json();
    assert.equal(badToken['subsonic-response'].status, 'failed');
  });

  await ok('元信息接口：getUser / getLicense / getMusicFolders / getScanStatus / getArtists', async () => {
    const q = `u=admin&p=${encodeURIComponent(subPass)}&f=json`;
    const user = (await (await fetch(`${base}/rest/getUser.view?${q}`)).json())['subsonic-response'];
    assert.equal(user.status, 'ok');
    assert.equal(user.user.username, 'admin');
    assert.equal(user.user.admin, true);

    const lic = (await (await fetch(`${base}/rest/getLicense.view?${q}`)).json())['subsonic-response'];
    assert.equal(lic.license.valid, true);

    const folders = (await (await fetch(`${base}/rest/getMusicFolders.view?${q}`)).json())['subsonic-response'];
    assert.equal(folders.musicFolders.musicFolder[0].id, 1);

    const scan = (await (await fetch(`${base}/rest/getScanStatus.view?${q}`)).json())['subsonic-response'];
    assert.equal(scan.scanStatus.count, 2);

    const artists = (await (await fetch(`${base}/rest/getArtists.view?${q}`)).json())['subsonic-response'];
    const ar = artists.artists.index[0].artist;
    assert.equal(ar.length, 1);
    assert.equal(ar[0].name, '周杰伦');
    assert.equal(ar[0].albumCount, 2);
  });

  await ok('search3 按歌名/专辑/歌手命中；getAlbum 返回歌曲；不存在的专辑 → code 70', async () => {
    const q = `u=admin&p=${encodeURIComponent(subPass)}&f=json`;
    const bySong = (await (await fetch(`${base}/rest/search3.view?${q}&query=${encodeURIComponent('晴天')}&songCount=10&albumCount=10&artistCount=10`)).json())['subsonic-response'];
    assert.equal(bySong.status, 'ok');
    assert.equal(bySong.searchResult3.song.length, 1);
    assert.equal(bySong.searchResult3.song[0].title, '晴天');
    assert.equal(bySong.searchResult3.song[0].id, 'tx:202');

    const byAlbum = (await (await fetch(`${base}/rest/search3.view?${q}&query=${encodeURIComponent('叶惠美')}&songCount=10&albumCount=10&artistCount=10`)).json())['subsonic-response'];
    assert.equal(byAlbum.searchResult3.album.length, 1);
    assert.equal(byAlbum.searchResult3.album[0].name, '叶惠美');

    const byArtist = (await (await fetch(`${base}/rest/search3.view?${q}&query=${encodeURIComponent('周杰伦')}&songCount=10&albumCount=10&artistCount=10`)).json())['subsonic-response'];
    assert.equal(byArtist.searchResult3.song.length, 2);
    assert.equal(byArtist.searchResult3.album.length, 2);
    assert.equal(byArtist.searchResult3.artist.length, 1);
    assert.equal(byArtist.searchResult3.artist[0].name, '周杰伦');

    const albumId = byAlbum.searchResult3.album[0].id;
    const al = (await (await fetch(`${base}/rest/getAlbum.view?${q}&id=${encodeURIComponent(albumId)}`)).json())['subsonic-response'];
    assert.equal(al.status, 'ok');
    assert.equal(al.album.name, '叶惠美');
    assert.equal(al.album.songCount, 1);
    assert.equal(al.album.song[0].title, '晴天');

    const missing = (await (await fetch(`${base}/rest/getAlbum.view?${q}&id=${encodeURIComponent('al-不存在|没有这张')}`)).json())['subsonic-response'];
    assert.equal(missing.status, 'failed');
    assert.equal(missing.error.code, 70);
  });

  await ok('默认返回 XML（f 缺省）：根元素 subsonic-response status="ok" 且含搜索歌曲标题', async () => {
    const xml = await (await fetch(`${base}/rest/search3.view?u=admin&p=${encodeURIComponent(subPass)}&query=${encodeURIComponent('夜曲')}`)).text();
    assert.match(xml, /^<\?xml version="1.0" encoding="UTF-8"\?><subsonic-response status="ok"/);
    assert.match(xml, /夜曲/);
    assert.match(xml, /十一月的萧邦/);
  });

  console.log(`\n全部通过：${pass} 项`);
} catch (err) {
  console.error('Subsonic 冒烟失败：', err?.stack || err);
  console.error('--- 服务日志 ---\n' + serverLog);
  process.exitCode = 1;
} finally {
  child.kill('SIGTERM');
  await new Promise((r) => setTimeout(r, 300));
  if (child.exitCode === null) child.kill('SIGKILL');
  fs.rmSync(tmp, { recursive: true, force: true });
}
