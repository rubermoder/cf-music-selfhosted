import assert from 'node:assert/strict';
import { needsTranscode, cacheKeyOf, cachePathOf } from './transcode.js';

console.log('=== CF Music 本地格式转码自检 ===\n');

// 1. 浏览器原生可播格式直出，不做无谓转码
for (const ext of ['.mp3', '.flac', '.m4a', '.aac', '.wav', '.ogg', '.opus', 'MP3', 'flac']) {
  assert.equal(needsTranscode(ext), false, `${ext} 应直出`);
}
console.log('✓ 原生格式（mp3/flac/m4a/wav/ogg…）直出');

// 2. APE 等浏览器不支持的格式必须转码
for (const ext of ['.ape', '.wma', '.dsf', '.dff', '.aiff', '.alac', 'APE']) {
  assert.equal(needsTranscode(ext), true, `${ext} 应转码`);
}
assert.equal(needsTranscode(''), false, '无扩展名交回原链路');
console.log('✓ APE/WMA/DSF/AIFF 等进入转码链路');

// 3. 缓存 key 稳定、随源文件变化
const track = { key: 'local:abc', path: '苏打绿 - 我好想你.ape', size: 36_998_160, ext: '.ape' };
const k1 = cacheKeyOf(track);
assert.equal(cacheKeyOf({ ...track }), k1, '同曲目缓存 key 必须稳定');
assert.notEqual(cacheKeyOf({ ...track, size: track.size + 1 }), k1, '文件大小变化应换 key');
assert.ok(cachePathOf(track).endsWith(`${k1}.flac`));
console.log('✓ 缓存 key 稳定且随源文件变化失效');

console.log('\n全部转码基础检查通过');
