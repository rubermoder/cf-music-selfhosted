/** 播放源解析地基自检：候选去重、预指令重排、候选×音质顺序与错误收集 */
import assert from 'node:assert/strict';
import { uniqueSources, prepareSources, tryResolveSources } from './source-resolve.js';

// 去重：保留首次出现顺序与扩展字段
const unique = uniqueSources([
  { platform: 'wy', songId: '1', qualities: ['320k'] },
  { platform: 'tx', songId: '2' },
  { platform: 'wy', songId: '1', qualities: ['128k'] },
  null,
  { platform: '', songId: '3' },
]);
assert.deepEqual(unique.map((c) => `${c.platform}:${c.songId}`), ['wy:1', 'tx:2']);
assert.deepEqual(unique[0].qualities, ['320k']);

// 预指令：周杰伦命中 wy 降权；无标题时不触发联网补源，顺序应为 tx 在前
const prepared = await prepareSources({
  candidates: [{ platform: 'wy', songId: '1' }, { platform: 'tx', songId: '2' }],
  artist: '周杰伦',
  title: '',
  scope: 'test',
});
assert.deepEqual(prepared.map((c) => c.platform), ['tx', 'wy']);

// 解析顺序：wy/flac 抛错 → wy/128k 无结果 → tx/flac 命中；错误被收集且不中断
const errors = [];
const calls = [];
const hit = await tryResolveSources(
  [{ platform: 'wy', songId: '1' }, { platform: 'tx', songId: '2', qualities: ['flac'] }],
  ['flac', '128k'],
  async (c, q) => {
    calls.push(`${c.platform}/${q}`);
    if (c.platform === 'wy' && q === 'flac') throw new Error('上游超时');
    if (c.platform === 'tx' && q === 'flac') return { playUrl: 'https://example.test/a.flac', headers: { Referer: 'x' } };
    return null;
  },
  { errors },
);
assert.deepEqual(calls, ['wy/flac', 'wy/128k', 'tx/flac']);
assert.equal(hit?.playUrl, 'https://example.test/a.flac');
assert.equal(hit?.quality, 'flac');
assert.deepEqual(hit?.qualities, ['flac']);
assert.deepEqual(errors, ['wy/flac: 上游超时']);

// limit 生效：第二个候选不会被尝试
let calls2 = 0;
const none = await tryResolveSources(
  [{ platform: 'wy', songId: '1' }, { platform: 'tx', songId: '2' }],
  ['128k'],
  async () => { calls2++; return null; },
  { limit: 1 },
);
assert.equal(none, null);
assert.equal(calls2, 1);

console.log('✓ source-resolve 播放源解析地基检查通过');
