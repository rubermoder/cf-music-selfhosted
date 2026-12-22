/** 本地假专辑剔除判定自检（离线）：只读已落盘的确认 miss，不误伤 hit / 未判过 / 网络抖动 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfm-fake-album-'));
process.env.CFM_DATA_DIR = tmpDir;

const { isLocalAlbumCoverMiss } = await import('./local-album-cover.js');
const { albumKey } = await import('./album-cover.js');
const { artistKey } = await import('./artist-avatar.js');

// 复刻模块内 recordKey：artistKey(artist)|albumKey(album)，与模块读写同一套规则
const rk = (artist, album) => `${artistKey(artist)}|${albumKey(album)}`;
const now = Date.now();
const rec = {
  [rk('张学友', '24K纯金藏集')]: { name: '24K纯金藏集', artist: '张学友', miss: true, at: now },
  [rk('张学友', '不老的传说')]: { name: '不老的传说', artist: '张学友', cover: 'https://p3.music.126.net/x.jpg', at: now },
  [rk('张学友', '临时抖动')]: { name: '临时抖动', artist: '张学友', at: now }, // 无 miss 标记 = 未确认
};
fs.writeFileSync(path.join(tmpDir, 'local-album-covers.json'), JSON.stringify(rec));

// 1. 确认 miss → 判定为假专辑（应剔除）
assert.equal(isLocalAlbumCoverMiss('张学友', '24K纯金藏集'), true);
console.log('✓ 已确认查不到的专辑判定为假专辑');

// 2. 命中封面（hit）→ 不是假专辑
assert.equal(isLocalAlbumCoverMiss('张学友', '不老的传说'), false);
console.log('✓ 已补到官方封面的专辑不误判');

// 3. 从未判过 / 只有网络抖动记录 → 不是假专辑（保留，交前台异步判定）
assert.equal(isLocalAlbumCoverMiss('张学友', '完全没见过的新专辑'), false);
assert.equal(isLocalAlbumCoverMiss('张学友', '临时抖动'), false);
console.log('✓ 未判过与网络抖动的专辑默认保留');

// 4. 空专辑名 → 安全返回 false
assert.equal(isLocalAlbumCoverMiss('张学友', ''), false);
console.log('✓ 空专辑名安全返回 false');

fs.rmSync(tmpDir, { recursive: true, force: true });
console.log('\n✓ 本地假专辑剔除判定自检全部通过');
