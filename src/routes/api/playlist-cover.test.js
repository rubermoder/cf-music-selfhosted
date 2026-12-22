/** 歌单缺封面兜底自检：历史收藏（QQ 歌单 per-song 图为空）按专辑名补封面，且不污染源数据 */
import assert from 'node:assert/strict';
import { store } from '../../core/store.js';
import { withCoverFallback } from './playlist.js';

console.log('=== CF Music 歌单缺封面兜底自检 ===\n');

store.init({ bootstrapAdmin: false });
// 用真实专辑元数据里的仙剑专辑构造一条「有专辑名、无封面」的引用项
const albums = store.getAlbums();
const albumName = Object.keys(albums).find((k) => albums[k].cover);
if (!albumName) {
  console.log('✓ 无本地专辑元数据（干净部署属正常），跳过封面兜底校验');
  process.exit(0);
}
const expected = albums[albumName].cover;

const pl = {
  favorite: [],
  lists: { list1: ['tx:mock1', 'tx:mock2'] },
  meta: {
    'tx:mock1': { title: '挥剑问情', artist: '骆集益', album: albums[albumName].name },
    'tx:mock2': { title: '已有封面', artist: '某', album: albums[albumName].name, cover: 'https://keep.example/c.jpg' },
  },
};
const before1 = JSON.stringify(pl.meta['tx:mock1']);

const out = withCoverFallback(pl);
const m1 = out.meta['tx:mock1'];
assert.ok(m1.cover, '缺封面的引用项必须补上封面');
assert.equal(JSON.stringify(pl.meta['tx:mock1']), before1, '不得污染源 meta 对象');
assert.equal(out.meta['tx:mock2'].cover, 'https://keep.example/c.jpg', '已有封面不被覆盖');
console.log('✓ 缺封面按专辑名补齐，源数据不污染，已有封面保留');

// 完全没有专辑名/已有封面时原样返回（同一对象引用，零拷贝）
const noop = { favorite: [], lists: {}, meta: { k: { title: 't', artist: 'a' } } };
assert.equal(withCoverFallback(noop), noop, '无专辑名时原样返回');
const withCover = { favorite: [], lists: {}, meta: { k: { title: 't', artist: 'a', album: 'x', cover: 'y' } } };
assert.equal(withCoverFallback(withCover), withCover, '已有封面时原样返回');
console.log('✓ 无需兜底时零拷贝原样返回');

console.log('\n全部歌单封面兜底检查通过');
