import assert from 'node:assert/strict';
import { markLocal } from './album-detail.js';
import { toLibraryEntry } from './local-library.js';

console.log('=== CF Music 搜索结果本地标记自检 ===\n');

// 复现用户截图场景：在线搜索「苏打绿 - 我好想你」，本地酷狗挂载目录里只有 APE
const online = {
  id: 'wy-55786', key: 'wy:55786', platform: 'wy', songId: '55786',
  title: '我好想你', artist: '苏打绿', album: '秋:故事',
  cover: 'https://example.com/cover.jpg', sources: [{ platform: 'wy', songId: '55786' }],
};
const apeTrack = {
  key: 'local:8e58d6a062828ac1', songId: '8e58d6a062828ac1',
  title: '我好想你', artist: '苏打绿', album: '',
  path: '苏打绿 - 我好想你.ape', ext: '.ape', size: 36998160,
  hasCover: false, readonly: true, local: true, origin: 'local', mountId: 'kg',
};
const lib = [toLibraryEntry(apeTrack)];

markLocal([online], lib);
assert.equal(online.inLibrary, true, '同名同主歌手必须判为本地已有');
assert.equal(online.libraryKey, apeTrack.key, 'libraryKey 指向本地条目');
assert.equal(online.localInfo.local, true);
assert.equal(online.localInfo.kind, 'mount');
assert.deepEqual(online.localInfo.formats, ['ape']);
assert.equal(online.cover, 'https://example.com/cover.jpg', '在线封面不能被无封面本地条目覆盖');
console.log('✓ 在线搜索命中本地 APE：显示「挂 + APE」且保留在线封面');

// 歌手不同不得串台（同名的陈楚生/武艺版本不能污染苏打绿这条）
const other = { ...online, id: 'wy-other', key: 'wy:other', artist: '陈楚生', localInfo: undefined, inLibrary: undefined, libraryKey: undefined };
markLocal([other], lib);
assert.equal(other.inLibrary, undefined, '主歌手不同不能命中');
assert.equal(other.localInfo, undefined);
console.log('✓ 同名不同歌手不串台');

// 已有下载条目时按精确 key 命中，且格式合并不丢
const dl = {
  key: 'wy:55786', platform: 'wy', songId: '55786', title: '我好想你', artist: '苏打绿',
  album: '秋:故事', download: { file: '/app/music/download/wy_55786_320k.mp3', quality: '320k', size: 9 }, localInfo: undefined,
};
const mixed = { ...online, localInfo: undefined, inLibrary: undefined, libraryKey: undefined };
markLocal([mixed], [...lib, dl]);
assert.equal(mixed.libraryKey, dl.key, '精确 key 优先于名字匹配');
assert.deepEqual(mixed.localInfo.formats.sort(), ['ape', 'mp3']);
console.log('✓ 既有下载又有挂载时精确 key 优先、格式并集保留');

console.log('\n全部搜索本地标记检查通过');
