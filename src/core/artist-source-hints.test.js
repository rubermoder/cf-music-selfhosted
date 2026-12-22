/** 歌手平台预指令单元测试：node src/core/artist-source-hints.test.js */
import assert from 'node:assert/strict';
import { hintFor, reorderCandidates, shouldEarlyExpand, listHints } from './artist-source-hints.js';

let pass = 0;
function ok(name, fn) { fn(); console.log(`  ✓ ${name}`); pass++; }

console.log('== 歌手平台预指令 ==');

ok('周杰伦命中网易降权，提示含腾讯系来源', () => {
  const h = hintFor('周杰伦');
  assert.ok(h, '应命中');
  assert.ok(h.avoid.has('wy'), '网易应被降权');
  assert.ok(!h.avoid.has('kg'), '酷狗不应被降权');
});

ok('英文别名 / 合唱前缀归一后命中', () => {
  assert.ok(hintFor('Jay Chou'), '英文别名命中');
  assert.ok(hintFor('周杰伦 / 费玉清'), '合唱取第一歌手命中');
  assert.ok(hintFor('S.H.E'), '带点别名命中');
});

ok('华晨宇反向：腾讯系降权、网易不降权', () => {
  const h = hintFor('华晨宇');
  assert.ok(h, '应命中');
  assert.ok(h.avoid.has('tx') && h.avoid.has('kg') && h.avoid.has('kw'), '腾讯系降权');
  assert.ok(!h.avoid.has('wy'), '网易不降权');
});

ok('未知歌手不命中', () => {
  assert.equal(hintFor('林某某不存在的歌手'), null);
  assert.equal(hintFor(''), null);
});

ok('重排：降权平台后置、其余保持原序且不删除', () => {
  const h = hintFor('周杰伦');
  const c = [
    { platform: 'wy', songId: '1' },
    { platform: 'kg', songId: '2' },
    { platform: 'wy', songId: '3' },
    { platform: 'mg', songId: '4' },
  ];
  const out = reorderCandidates(c, h);
  assert.deepEqual(out.map((x) => x.platform), ['kg', 'mg', 'wy', 'wy'], '网易后置，其余原序');
  assert.equal(out.length, c.length, '不删除任何候选');
  assert.deepEqual(c.map((x) => x.platform), ['wy', 'kg', 'wy', 'mg'], '入参未被修改');
});

ok('提前补源判断：候选全在降权平台才触发', () => {
  const h = hintFor('周杰伦');
  assert.equal(shouldEarlyExpand([{ platform: 'wy', songId: '1' }], h), true, '只有网易 → 触发');
  assert.equal(shouldEarlyExpand([{ platform: 'wy' }, { platform: 'kg' }], h), false, '已有酷狗 → 不触发');
  assert.equal(shouldEarlyExpand([], h), false, '空候选不触发');
  assert.equal(shouldEarlyExpand([{ platform: 'wy' }], null), false, '无指令不触发');
});

ok('名单规模与去重', () => {
  const list = listHints();
  assert.ok(list.length >= 15, `名单数量 ${list.length} >= 15`);
  const keys = new Set(list.map((x) => x.artist));
  assert.equal(keys.size, list.length, '无重复 key');
});

console.log(`\n全部通过：${pass} 项`);
