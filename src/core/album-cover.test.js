/** 专辑封面元数据自检：权重选取 + 落库 + 本地直出 + 防低质量覆盖（离线） */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfm-albums-'));
process.env.CFM_DATA_DIR = tmpDir;

const { COVER_PRIORITY, albumKey, saveAlbumCovers, getAlbumCover } = await import('./album-cover.js');
const { upgradeCoverUrl } = await import('./cover-quality.js');
const { store, flushAll } = await import('./store.js');

// 自检进程不经过 server.js，必须显式初始化 store 的内存缓存与临时目录；
// bootstrapAdmin:false 跳过默认管理员创建，避免明文密码日志与无意义写入
store.init({ bootstrapAdmin: false });

// 落库时会统一做同源清晰度归一化（网易图加 ?param=500y500）
const highCover = upgradeCoverUrl('https://p3.music.126.net/high.jpg');

// 权重顺序与歌手头像一致
assert.ok(COVER_PRIORITY.wy > COVER_PRIORITY.qs);
assert.ok(COVER_PRIORITY.qs > COVER_PRIORITY.tx);
assert.ok(COVER_PRIORITY.tx > COVER_PRIORITY.kw);
assert.ok(COVER_PRIORITY.kw > COVER_PRIORITY.kg);
console.log('✓ 平台权重：wy > qs > tx > kw > kg');

// 乱序结果：高权重平台封面应胜出
saveAlbumCovers([
  { album: '测试专辑', artist: '测试歌手', cover: 'https://p3.music.126.net/low.jpg', platform: 'kw' },
  { album: '测试专辑', artist: '测试歌手', cover: 'https://p3.music.126.net/high.jpg', platform: 'wy' },
]);
const key = albumKey('测试专辑');
const rec = store.getAlbums()[key];
assert.equal(rec.platform, 'wy');
assert.equal(rec.cover, highCover);
console.log('✓ 搜索结果按权重落库：网易封面胜出');

// 低权重后来者不能覆盖高权重
saveAlbumCovers([{ album: '测试专辑', cover: 'https://p3.music.126.net/worse.jpg', platform: 'kg' }]);
assert.equal(store.getAlbums()[key].cover, highCover);
console.log('✓ 低权重封面不覆盖高权重');

// 本地直出 + 命中统计
assert.equal(getAlbumCover('测试专辑'), highCover);
assert.equal(store.getAlbums()[key].hits, 2);
console.log('✓ 本地直出并更新 hits');

flushAll();
fs.rmSync(tmpDir, { recursive: true, force: true });
