/**
 * 共享曲库归档视图自检（离线）：
 *  - 歌手/专辑分组与旧版前端语义一致（去重、主歌手、假专辑过滤）
 *  - 搜索、排序、升降序生效
 *  - 分页切片边界正确，统计基于全量不受搜索影响
 */
import assert from 'node:assert/strict';
import { buildLibraryView, pageLibraryView, statsOfLibrary } from './library-view.js';

const lib = [
  { key: 'a', title: 'A 歌', artist: '周杰伦', album: '叶惠美', cover: 'c1', addedAt: 300, download: { size: 10 } },
  { key: 'b', title: 'B 歌', artist: '周杰伦 / 费玉清', album: '叶惠美', cover: 'c2', addedAt: 100, download: { size: 20 } },
  { key: 'c', title: 'C 歌', artist: '刘德华', album: '可不可以', cover: '', addedAt: 200, preview: { size: 5 } },
  { key: 'd', title: 'D 歌', artist: '群星', album: '未知专辑', cover: '', addedAt: 400, size: 99 },
];

// 1. 分组：歌手去掉占位名；专辑排除无意义专辑；协奏歌手分别成组
const v = buildLibraryView(lib, { sort: 'recent', asc: false });
assert.deepEqual(v.artists.map((x) => x.name).sort(), ['刘德华', '周杰伦', '费玉清']);
assert.equal(v.albums.length, 2);
assert.deepEqual(v.albums.map((x) => x.name).sort(), ['叶惠美', '可不可以'].sort());
assert.equal(v.artists.find((x) => x.name === '周杰伦').songCount, 2);
assert.equal(v.artists.find((x) => x.name === '周杰伦').albumCount, 1);
console.log('✓ 歌手/专辑分组与去重语义正确');

// 2. 搜索只影响视图，不影响统计
const searched = buildLibraryView(lib, { keyword: '杰伦', sort: 'title', asc: true });
assert.equal(searched.songs.length, 2);
assert.equal(searched.artists.length, 2); // 周杰伦 + 费玉清
assert.equal(searched.stats.songs, 4);
assert.equal(statsOfLibrary(lib).artists, 3);
console.log('✓ 搜索过滤生效且概览统计保持全量');

// 3. 排序：recent 默认降序，title 升序
assert.equal(v.songs[0].key, 'd');
assert.equal(searched.songs[0].key, 'a');
console.log('✓ 排序与升降序正确');

// 4. 分页切片：越界 offset 收敛，limit 上限 200
const p1 = pageLibraryView(v, 'artist', 0, 2);
const p2 = pageLibraryView(v, 'artist', 2, 2);
assert.equal(p1.total, 3);
assert.equal(p1.items.length, 2);
assert.equal(p2.items.length, 1);
assert.equal(pageLibraryView(v, 'artist', 999, 2).items.length, 0);
assert.equal(pageLibraryView(v, 'song', 0, 9999).limit, 200);
console.log('✓ 分页边界与 limit 收敛正确');

console.log('\n✓ 共享曲库归档视图自检全部通过');
