/** 歌单链接识别自检：只测叶子函数，不访问任何平台接口 */
import assert from 'node:assert/strict';
import { normalizePlaylistLink, normalizePlaylistId, supportedPlatforms } from './playlist-import.js';

assert.equal(normalizePlaylistLink('https://music.163.com/playlist?id=2756674066').platform, 'wy');
assert.equal(normalizePlaylistLink('https://music.163.com/#/playlist?id=123').id, '123');
assert.equal(normalizePlaylistLink('https://y.qq.com/n/ryqq/playlist/9044196528').platform, 'tx');
assert.equal(normalizePlaylistLink('https://y.qq.com/n/ryqq_v2/playlist/8740590963').id, '8740590963');
assert.equal(normalizePlaylistLink('https://www.kugou.com/yy/playlist/6222311.html').platform, 'kg');
assert.equal(normalizePlaylistLink('https://www.kuwo.cn/playlist_detail/3387576633').platform, 'kw');
assert.equal(normalizePlaylistLink('来听歌 https://music.163.com/playlist?id=42 谢谢').id, '42');
assert.equal(normalizePlaylistLink('随便一段文字'), null);
assert.equal(normalizePlaylistLink('https://example.com/playlist/1'), null);

assert.deepEqual(normalizePlaylistId('123456', 'wy'), { platform: 'wy', id: '123456', url: '' });
assert.equal(normalizePlaylistId('123456', 'bili'), null);
assert.deepEqual(supportedPlatforms, ['wy', 'tx', 'kg', 'kw']);

console.log('✓ 歌单链接识别自检全部通过');
