/**
 * 预热永久索引自检（离线）：
 *  - 稳定身份命中索引 + 磁盘文件在 → isWarmed true（跳过预热）
 *  - 磁盘文件被清掉 → isWarmed false（能重新预热）
 *  - 不同身份互不串；回填/统计正确
 *  - 歌手名 → SVG seed 确定性
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfm-warm-index-'));
process.env.CFM_DATA_DIR = tmpDir;
process.env.CFM_MUSIC_DIR = path.join(tmpDir, 'music');

const { isWarmed, markWarmed, warmIndexCounts, warmIdKey, flushWarmIndex } = await import('./warm-index.js');
const { seedFromName, buildAvatarSvg } = await import('./user-avatar.js');

// 在 music/covers 下放一张假图，文件名 = diskKey.jpg（cover-proxy 的索引靠读目录建立）
const coversDir = path.join(process.env.CFM_MUSIC_DIR, 'covers');
fs.mkdirSync(coversDir, { recursive: true });
const diskKey = 'a'.repeat(40);
fs.writeFileSync(path.join(coversDir, `${diskKey}.jpg`), Buffer.from('fake-jpeg-bytes'));

// 1. 未记索引 → 未预热
assert.equal(isWarmed('covers', 'V9/张学友/不老的传说'), false);
console.log('✓ 未记录的身份不算已预热');

// 2. 回填索引后 → 命中（稳定身份与磁盘 key 绑定）
markWarmed('covers', 'V9/张学友/不老的传说', diskKey);
flushWarmIndex();
assert.equal(isWarmed('covers', 'V9/张学友/不老的传说'), true);
console.log('✓ 稳定身份命中索引且磁盘文件在 → 判定已预热');

// 3. 另一个身份不串
assert.equal(isWarmed('covers', 'V9/张学友/另一个专辑'), false);
console.log('✓ 不同身份互不串');

// 4. 磁盘文件被清 → 失效（能重新预热）
fs.rmSync(path.join(coversDir, `${diskKey}.jpg`), { force: true });
assert.equal(isWarmed('covers', 'V9/张学友/不老的传说'), false);
console.log('✓ 磁盘文件消失后索引失效，可重新预热');

// 5. 头像命名空间独立；统计正确
markWarmed('avatars', '张学友', 'b'.repeat(40));
flushWarmIndex();
assert.equal(warmIndexCounts().covers, 1);
assert.equal(warmIndexCounts().avatars, 1);
console.log('✓ 封面/头像索引独立，统计正确');

// 6. 稳定 key：同一身份恒定、不同身份不同
assert.equal(warmIdKey('张学友'), warmIdKey('张学友'));
assert.notEqual(warmIdKey('张学友'), warmIdKey('刘德华'));
console.log('✓ warmIdKey 对稳定身份确定且可区分');

// 7. SVG seed 确定性：同一歌手永远同一张图，不同歌手不同图
assert.equal(seedFromName('张学友'), seedFromName('张学友'));
assert.equal(buildAvatarSvg(seedFromName('张学友')), buildAvatarSvg(seedFromName('张学友')));
assert.notEqual(seedFromName('张学友'), seedFromName('刘德华'));
assert.match(buildAvatarSvg(seedFromName('张学友')), /^<svg/);
console.log('✓ 歌手 SVG 图案按名字确定性生成');

// 8. 索引落盘持久化：重新载入文件仍有记录
const raw = JSON.parse(fs.readFileSync(path.join(tmpDir, 'warm-index.json'), 'utf8'));
assert.ok(raw.covers && Object.keys(raw.covers).length === 1);
assert.ok(raw.avatars && Object.keys(raw.avatars).length === 1);
console.log('✓ 索引原子落盘，重启后可恢复');

fs.rmSync(tmpDir, { recursive: true, force: true });
console.log('\n✓ 预热永久索引自检全部通过');
