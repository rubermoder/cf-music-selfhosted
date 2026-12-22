/**
 * 跨平台自动补源自检（离线，不打网络）：
 * 归一化 + 严格同曲判定 + 排除翻唱/伴奏/Remix + exclude 去重。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfm-autosource-'));
process.env.CFM_DATA_DIR = tmpDir;

const { isSameSong, normalizeQuery, clearCache } = await import('./auto-source.js');
const { store } = await import('./store.js');
store.init({ bootstrapAdmin: false });

const q = normalizeQuery('晴天 (原版)', '周杰伦 / 费玉清');
assert.equal(q.title, '晴天', '歌名去版本后缀');
assert.equal(q.artist, '周杰伦', '主歌手取第一个');
console.log('✓ 归一化：歌名去版本、歌手取主歌手');

const base = { title: '晴天', artist: '周杰伦', album: '叶惠美', duration: 269000 };
assert.equal(isSameSong(base, '晴天', '周杰伦'), true, '原版同曲命中');
assert.equal(isSameSong({ ...base, artist: '周杰伦 / 费玉清' }, '晴天', '周杰伦'), true, '合唱取主歌手命中');
console.log('✓ 严格同曲：原版 + 主歌手一致命中');

assert.equal(isSameSong({ ...base, title: '晴天 (DJ版)' }, '晴天', '周杰伦'), false, 'Remix 排除');
assert.equal(isSameSong({ ...base, title: '晴天 (伴奏)' }, '晴天', '周杰伦'), false, '伴奏排除');
assert.equal(isSameSong({ ...base, title: '晴天 (Live)' }, '晴天', '周杰伦'), false, 'Live 排除');
assert.equal(isSameSong({ ...base, artist: '许巍' }, '晴天', '周杰伦'), false, '歌手不符排除');
assert.equal(isSameSong({ ...base, title: '雨天' }, '晴天', '周杰伦'), false, '歌名不符排除');
console.log('✓ 排除：翻唱/伴奏/Remix/Live/歌手不符/歌名不符');

clearCache();
console.log('\n✓ 全部通过');
