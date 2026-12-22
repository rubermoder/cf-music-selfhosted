/**
 * 文件命名与迁移自检
 * 运行：node src/core/naming.test.js
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sanitizeName, audioExt, songFileName, migrateNames } from './naming.js';

// 1. 非法字符清洗
assert.equal(sanitizeName('a/b:c*?"<>|d'), 'a_b_c______d');
assert.equal(sanitizeName('  美人鱼  '), '美人鱼');
assert.equal(sanitizeName(''), '未命名');
assert.equal(sanitizeName('...'), '未命名');
console.log('✓ 清洗非法字符');

// 2. 扩展名判定
assert.equal(audioExt('320k'), 'mp3');
assert.equal(audioExt('flac'), 'flac');
assert.equal(audioExt('hires'), 'flac');
assert.equal(audioExt('atmos'), 'flac');
console.log('✓ 音质到扩展名映射');

// 3. 友好文件名（不含音质）
assert.equal(
  songFileName({ title: '美人鱼', artist: '林俊杰', platform: 'wy', songId: '123', quality: '320k', lib: {} }),
  '美人鱼 - 林俊杰.mp3',
);
assert.equal(
  songFileName({ title: '我好想你 (苏打绿版)', artist: '苏打绿', platform: 'kw', songId: '1', lib: {} }),
  '我好想你 - 苏打绿.mp3',
);
assert.equal(
  songFileName({ title: '江南 (Live)', artist: '林俊杰', platform: 'kw', songId: '2', lib: {} }),
  '江南 (Live) - 林俊杰.mp3',
);
assert.equal(
  songFileName({ title: '江南 (现场版)', artist: '林俊杰', platform: 'kw', songId: '3', lib: {} }),
  '江南 (现场版) - 林俊杰.mp3',
);
console.log('✓ 歌名 - 歌手（去普通括号标注，保留 Live）');

// 4. 同名不同 ID 冲突消歧
const lib = {
  'wy:123': { preview: null, download: { file: '/music/download/美人鱼 - 林俊杰.mp3' } },
};
const conflict = songFileName({ title: '美人鱼', artist: '林俊杰', platform: 'kw', songId: '987654321', quality: '320k', lib });
assert.equal(conflict, '美人鱼 - 林俊杰_kw87654321.mp3');
console.log('✓ 同名冲突追加平台+ID消歧');

// 5. 自身条目不算冲突
assert.equal(
  songFileName({ title: '美人鱼', artist: '林俊杰', platform: 'wy', songId: '123', quality: '320k', lib }),
  '美人鱼 - 林俊杰.mp3',
);
console.log('✓ 自身条目不触发消歧');

// 6. 旧格式迁移（平台_ID_音质）与幂等
function makeTmpLib(oldName) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cfm-naming-'));
  const oldFile = path.join(tmp, oldName);
  fs.writeFileSync(oldFile, 'fake-audio');
  return {
    tmp,
    lib: {
      'wy:123': {
        key: 'wy:123', platform: 'wy', songId: '123', title: '美人鱼', artist: '林俊杰',
        preview: null, download: { file: oldFile, quality: '320k' }, file: oldFile,
      },
    },
  };
}
const a = makeTmpLib('wy_123_320k.mp3');
assert.equal(migrateNames(a.lib), 1);
assert.equal(path.basename(a.lib['wy:123'].download.file), '美人鱼 - 林俊杰.mp3');
assert.equal(a.lib['wy:123'].file, a.lib['wy:123'].download.file);
assert.equal(migrateNames(a.lib), 0);
fs.rmSync(a.tmp, { recursive: true, force: true });
console.log('✓ 平台_ID_音质 旧文件迁移与幂等');

// 7. 二次迁移：去掉上一版文件名里的音质后缀
const b = makeTmpLib('美人鱼 - 林俊杰_320k.mp3');
assert.equal(migrateNames(b.lib), 1);
assert.equal(path.basename(b.lib['wy:123'].download.file), '美人鱼 - 林俊杰.mp3');
assert.equal(migrateNames(b.lib), 0);
fs.rmSync(b.tmp, { recursive: true, force: true });
console.log('✓ 带音质后缀的上一版文件名二次迁移');

console.log('\n全部命名测试通过');
