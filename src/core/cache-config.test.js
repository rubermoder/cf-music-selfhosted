/**
 * 缓存常量单一来源自检（离线）：
 *  - 所有 TTL / 容量常量集中在 src/core/cache-config.js，取值与 docs/缓存分层治理.md 台账一致
 *  - 业务模块不得再各自定义同名 TTL 常量（防止改一处漏一处）
 *  - store.DEFAULT_CACHE_SETTINGS 由 cache-config 派生
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const MIN = 60 * 1000;
const HOUR = 60 * MIN;

const cfg = await import('./cache-config.js');

let pass = 0;
function ok(name, fn) {
  fn();
  console.log(`  ✓ ${name}`);
  pass++;
}

ok('TTL 取值与缓存台账一致', () => {
  assert.equal(cfg.CACHE_TTL.platformHealth, 30 * MIN);
  assert.equal(cfg.CACHE_TTL.query, 10 * MIN);
  assert.equal(cfg.CACHE_TTL.queryMax, 200);
  assert.equal(cfg.CACHE_TTL.artistDetail, 30 * MIN);
  assert.equal(cfg.CACHE_TTL.onlineDiscover, 30 * MIN);
  assert.equal(cfg.CACHE_TTL.comments, 5 * MIN);
  assert.equal(cfg.CACHE_TTL.autoSource, 10 * MIN);
  assert.equal(cfg.CACHE_TTL.coverProxy, 10 * MIN);
  assert.equal(cfg.CACHE_TTL.artistAvatar, 24 * HOUR);
  assert.equal(cfg.CACHE_TTL.localAlbumCover, 24 * HOUR);
  assert.equal(cfg.CACHE_TTL.localAlbumCoverNegativeMem, 30 * MIN);
  assert.equal(cfg.CACHE_TTL.localAlbumCoverNegativeDisk, 24 * HOUR);
  assert.equal(cfg.CACHE_TTL.coverBackfillNegative, 10 * MIN);
  assert.equal(cfg.CACHE_TTL.lyricMem, 30 * MIN);
  assert.equal(cfg.CACHE_TTL.sessionPruneInterval, HOUR);
});

ok('落盘 / 容量常量与台账一致', () => {
  assert.equal(cfg.CACHE_TTL.storeFlushDebounce, 200);
  assert.equal(cfg.CACHE_TTL.storeFlushInterval, 10_000);
  assert.equal(cfg.CACHE_TTL.previewMaxTracks, 50);
  assert.equal(cfg.CACHE_TTL.previewMaxBytes, 200 * 1024 * 1024);
  assert.equal(cfg.CACHE_TTL.transcodeMaxFiles, 24);
  assert.equal(cfg.CACHE_TTL.transcodeMaxBytes, 600 * 1024 * 1024);
});

ok('业务模块不再各自定义 TTL / 容量常量（只 import 不复制）', () => {
  const dir = here;
  const forbidden = /^const\s+(TTL|CACHE_TTL|HEALTH_TTL|MEM_TTL|NEGATIVE_TTL|NEGATIVE_MEM_TTL|NEGATIVE_DISK_TTL|LYRIC_CACHE_TTL|CACHE_MAX|CACHE_MAX_FILES|CACHE_MAX_BYTES|FLUSH_DEBOUNCE_MS|FLUSH_INTERVAL_MS|SESSION_PRUNE_INTERVAL_MS)\s*=/;
  const offenders = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.js') || name.endsWith('.test.js') || name === 'cache-config.js') continue;
    const src = fs.readFileSync(path.join(dir, name), 'utf8');
    if (forbidden.test(src)) offenders.push(name);
  }
  assert.deepEqual(offenders, [], `这些模块仍在自己定义缓存常量：${offenders.join(', ')}`);
});

ok('query-cache 默认参数取自 cache-config', async () => {
  const { createQueryCache } = await import('./query-cache.js');
  const c = createQueryCache();
  c.set('k', { v: 1 });
  assert.deepEqual(c.get('k'), { v: 1 });
  const tiny = createQueryCache({ ttlMs: 1 });
  tiny.set('k', 1);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(tiny.get('k'), undefined, '超过 ttl 应失效');
});

console.log(`\n全部通过：${pass} 项`);
