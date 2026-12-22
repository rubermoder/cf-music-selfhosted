/** 歌手头像自检：权重顺序 + 远程落库 + 本地优先 + 强制刷新（需网络） */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// 隔离数据目录：先设 env，再动态 import，确保 config/store 读到临时目录
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfm-artists-'));
process.env.CFM_DATA_DIR = tmpDir;

const { AVATAR_ORDER, findArtistAvatar } = await import('./artist-avatar.js');
const { store, flushAll } = await import('./store.js');

// 自检进程不经过 server.js，必须显式初始化 store 的内存缓存与临时目录；
// bootstrapAdmin:false 跳过默认管理员创建，避免明文密码日志与无意义写入
store.init({ bootstrapAdmin: false });

assert.deepEqual(AVATAR_ORDER, ['wy', 'qs', 'tx', 'kw', 'kg'], '平台权重顺序');
console.log('✓ 平台权重顺序：wy > qs > tx > kw > kg');

// 1) 首次查找：远程命中并落库
const first = await findArtistAvatar('吴克群');
assert.ok(first.url, '应取到歌手头像');
assert.equal(first.platform, 'wy', '网易云权重最高，应优先命中');
assert.equal(first.from, 'remote', '首次应走远程');
assert.ok(/^https:/.test(first.url), '头像应为 https');
const dbFile = path.join(tmpDir, 'artists.json');
assert.ok(fs.existsSync(dbFile), '应生成本地艺术家数据库');
const stored = store.getArtists()['吴克群'];
assert.ok(stored?.avatar, '本地库应有该艺术家头像');
assert.equal(stored.platform, 'wy');
assert.equal(stored.artistId, '5350', '应保存平台歌手 ID');
console.log('✓ 远程实取并落库：', first.url.slice(0, 72) + '...');

// 2) 模拟服务重启：重新加载模块清空内存缓存，应直接读本地库
const fresh = await import('./artist-avatar.js?fresh=' + Date.now());
const second = await fresh.findArtistAvatar('吴克群');
assert.equal(second.from, 'local', '重启后应命中本地艺术家库');
assert.equal(second.url, first.url, '本地头像应与远程一致');
assert.equal(store.getArtists()['吴克群'].hits, 2, '命中数应递增');
console.log('✓ 重启后本地直出，不再请求远程（hits=2）');

// 3) 强制刷新：跳过本地库重新远程取
const refreshed = await fresh.findArtistAvatar('吴克群', { refresh: true });
assert.equal(refreshed.from, 'remote', 'refresh 应强制走远程');
console.log('✓ refresh 强制刷新生效');

// 4) 边界：空名 / 搜不到时不冒用别人头像，且不落库
const empty = await findArtistAvatar('');
assert.deepEqual(empty, { url: '', platform: '', artistId: '', from: 'none' });
const fake = await findArtistAvatar('XYZ_NO_SUCH_ARTIST_20261209_994433');
assert.equal(fake.url, '', '搜不到时不应拿别人的头像冒充');
assert.equal(store.getArtists()['XYZ_NO_SUCH_ARTIST_20261209_994433'], undefined, '失败结果不应落库');
console.log('✓ 空名安全返回 / 搜不到回退占位且不落库');

flushAll();
fs.rmSync(tmpDir, { recursive: true, force: true });
