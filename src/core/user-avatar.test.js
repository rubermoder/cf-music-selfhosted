/** 用户随机头像自检：确定性 SVG、配色/图案覆盖、上传落盘读写删（无网络） */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfm-useravatar-'));
process.env.CFM_DATA_DIR = tmpDir;

const { buildAvatarSvg, randomAvatarSeed, saveUploadedAvatar, readUploadedAvatar, removeUploadedAvatar, avatarUrlFor } = await import('./user-avatar.js');

// 1) 确定性 + 合法性
const seed = 123456789;
const a = buildAvatarSvg(seed);
const b = buildAvatarSvg(seed);
assert.equal(a, b, '同 seed 输出应完全一致');
assert.ok(a.startsWith('<svg') && a.endsWith('</svg>'), '应为完整 SVG');
assert.ok(!/[A-Za-z]<\/text>/.test(a), '不应包含文字节点（无字母头像）');
assert.ok(a.includes('linearGradient') && a.includes('viewBox="0 0 96 96"'), '含渐变背景与视窗');

// 2) 120 种组合全部可生成且彼此有差异（12 色 × 10 图）
const seen = new Set();
for (let i = 0; i < 120; i++) {
  const svg = buildAvatarSvg(i + 1);
  const body = svg.replace(/id="a\d+"/g, '').replace(/url\(#a\d+\)/g, '');
  seen.add(body);
}
assert.ok(seen.size >= 100, `120 个种子应产出大量不同图形，实际 ${seen.size}`);
assert.notEqual(buildAvatarSvg(1), buildAvatarSvg(2), '相邻种子图形应不同');

// 3) 随机种子范围
for (let i = 0; i < 200; i++) {
  const n = randomAvatarSeed();
  assert.ok(Number.isInteger(n) && n > 0 && n < 0x80000000, '种子应为正整数');
}

// 4) 上传/读取/清理
const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(64, 7)]);
assert.ok(saveUploadedAvatar('u-test1', 'png', png), '保存应成功');
const got = readUploadedAvatar({ id: 'u-test1', avatar: 'png' });
assert.equal(got?.type, 'image/png');
assert.deepEqual(got.data, png, '读回内容应与写入一致');
assert.equal(readUploadedAvatar({ id: 'u-test1' }), null, '未上传时返回 null');
assert.equal(saveUploadedAvatar('../evil', 'png', png), false, '拒绝非法用户 id');
assert.equal(saveUploadedAvatar('u-test1', 'exe', png), false, '拒绝非法扩展名');
// 换 jpeg 会清理旧 png，避免残留两份
const jpg = Buffer.concat([Buffer.from('ffd8ff', 'hex'), Buffer.alloc(32, 9)]);
assert.ok(saveUploadedAvatar('u-test1', 'jpeg', jpg));
assert.equal(fs.existsSync(path.join(tmpDir, 'avatars', 'u-test1.png')), false, '旧扩展名文件应被清理');
assert.equal(readUploadedAvatar({ id: 'u-test1', avatar: 'jpeg' })?.type, 'image/jpeg');
removeUploadedAvatar('u-test1');
assert.equal(readUploadedAvatar({ id: 'u-test1', avatar: 'jpeg' }), null, '删除后读不到');

// 5) URL 带版本号
assert.equal(avatarUrlFor({ id: 'u-1', avatarSeed: 42 }), '/api/avatar?id=u-1&v=42');
assert.equal(avatarUrlFor({ id: 'u-1', avatarSeed: 42, avatarVersion: 999 }), '/api/avatar?id=u-1&v=999');

fs.rmSync(tmpDir, { recursive: true, force: true });
console.log('✓ 用户随机头像：确定性 SVG / 120 组合 / 上传落盘读写清理 / URL 版本 全部通过');
