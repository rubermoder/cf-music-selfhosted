/** 本地音源标签自检：localInfo 生成 + 同曲跨类归并，纯逻辑无 IO */
import assert from 'node:assert/strict';
import { localInfoOf, formatsFromDownload, formatsFromMount, mergeLocalSongs, mergeLocalInfo } from './local-info.js';

const extOfQuality = (q) => (/flac|hires|master|atmos/i.test(q) ? 'flac' : 'mp3');
const mkDownload = (platform, quality, file) => ({
  key: `${platform}:123`, platform, songId: '123', title: '一路向北', artist: '周杰伦', album: '十一月的萧邦',
  download: { file: `/music/download/${platform}_123.${extOfQuality(quality)}`, quality, size: 1 },
  quality, file,
});
const mkMount = (mountId, quality, ext) => ({
  key: `local:${mountId}${quality}`, platform: 'local', songId: `${mountId}${quality}`, readonly: true, origin: 'local',
  title: '一路向北', artist: '周杰伦', album: '十一月的萧邦', ext,
  variants: [{ key: `local:${mountId}${quality}`, mountId, quality, ext, size: 1, path: '', cloudPath: '' }],
});

// 1. 下载 FLAC → local/kind=download/platform=wy/格式 flac
{
  const info = localInfoOf(mkDownload('wy', 'flac'));
  assert.equal(info.local, true);
  assert.equal(info.kind, 'download');
  assert.equal(info.downloadPlatform, 'wy');
  assert.deepEqual(info.formats, ['flac']);
  console.log('✓ 下载 FLAC 标签正确');
}

// 2. 下载 320k → 格式 mp3（不算 preview）
{
  const e = mkDownload('kg', '320k');
  e.preview = { file: '/music/preview/x.flac', quality: '128k' };
  const info = localInfoOf(e);
  assert.deepEqual(info.formats, ['mp3']);
  console.log('✓ 下载有损映射 MP3，试听缓存不计入');
}

// 3. 挂载多目录 → kind=mount/mountCount=2/格式并集降序
{
  const e = {
    key: 'local:merge', platform: 'local', readonly: true, title: '一路向北', artist: '周杰伦', album: '十一月的萧邦',
    variants: [
      { key: 'k1', mountId: 'v9', quality: 'flac', ext: '.flac' },
      { key: 'k2', mountId: 'v9', quality: 'flac', ext: '.flac' },
      { key: 'k3', mountId: 'kugou', quality: 'ape', ext: '.ape' },
    ],
  };
  const info = localInfoOf(e);
  assert.equal(info.kind, 'mount');
  assert.equal(info.mountCount, 2);
  assert.deepEqual(info.formats, ['flac', 'ape']);
  console.log('✓ 挂载多目录去重计数、格式并集降序');
}

// 4. 纯在线条目 → undefined（不打标）
{
  assert.equal(localInfoOf({ key: 'wy:999', platform: 'wy', title: '在线歌', artist: '某' }), undefined);
  console.log('✓ 纯在线曲目返回 undefined');
}

// 5. flac24bit 档位 → flac24
{
  assert.deepEqual(formatsFromDownload(mkDownload('wy', 'flac24bit')), ['flac24']);
  console.log('✓ 24bit 档位映射 flac24');
}

// 6. 同曲跨类归并 → both，一个「挂」、平台保留、格式并集
{
  const dl = { ...mkDownload('wy', 'flac'), localInfo: localInfoOf(mkDownload('wy', 'flac')), key: 'wy:123', cover: '' };
  const m1 = { ...mkMount('v9', 'flac', '.flac'), localInfo: localInfoOf(mkMount('v9', 'flac', '.flac')), cover: '/cover' };
  const m2 = { ...mkMount('kugou', 'ape', '.ape'), localInfo: localInfoOf(mkMount('kugou', 'ape', '.ape')), cover: '' };
  // m1/m2 key 需不同以模拟两条挂载条目
  const out = mergeLocalSongs([dl, m1, m2]);
  assert.equal(out.length, 1);
  assert.equal(out[0].localInfo.kind, 'both');
  assert.equal(out[0].localInfo.downloadPlatform, 'wy');
  assert.equal(out[0].localInfo.mountCount, 2);
  assert.deepEqual(out[0].localInfo.formats, ['flac', 'ape']);
  console.log('✓ 同曲下载+挂载合并成一条，挂角标去重');
}

// 7. 纯下载同名不同音质不合并（保护 key）
{
  const a = { ...mkDownload('wy', 'flac'), localInfo: localInfoOf(mkDownload('wy', 'flac')) };
  const b = { ...mkDownload('kg', '320k'), localInfo: localInfoOf(mkDownload('kg', '320k')) };
  b.key = 'kg:456';
  const out = mergeLocalSongs([a, b]);
  assert.equal(out.length, 2);
  console.log('✓ 纯下载同名曲不合并，key 引用稳定');
}

// 8. mergeLocalInfo 边界
{
  assert.equal(mergeLocalInfo(undefined, undefined), undefined);
  assert.deepEqual(mergeLocalInfo(undefined, { local: true, kind: 'mount', mountCount: 1, formats: ['flac'] }),
    { local: true, kind: 'mount', mountCount: 1, formats: ['flac'] });
  console.log('✓ mergeLocalInfo 边界正确');
}

// 9. 不变量：任何 local 曲目至少有一个来源角标（下载平台方块 / NAS 图标 / 格式角标），
//    因此前端可安全移除冗余的 local 主标签，不会出现「裸奔」的空白行。
{
  const cases = [
    mkDownload('wy', 'flac'),
    mkDownload('kg', '320k'),
    mkMount('v9', 'flac', '.flac'),
    { ...mkMount('v9', 'flac', '.flac'), variants: [] }, // 退化为条目级 mountId
  ];
  for (const e of cases) {
    const li = localInfoOf(e);
    assert.equal(li.local, true);
    const hasDownloadMark = !!li.downloadPlatform;
    const hasMountMark = li.kind === 'mount' || li.kind === 'both';
    const hasFormatMark = li.formats.length > 0;
    assert.ok(hasDownloadMark || hasMountMark || hasFormatMark,
      `local 曲目必须至少带一个角标：${JSON.stringify(li)}`);
  }
  console.log('✓ 不变量：local 曲目必有来源角标，local 主标签可安全移除');
}

console.log('\n✓ 本地音源标签自检全部通过');
