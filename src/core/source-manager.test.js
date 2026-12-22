/**
 * 音源脚本持久化自检（离线）：
 *  - 旧 sources/ 脚本首次启动合并迁移到 data/sources
 *  - data 已有同名版本不覆盖；迁移标记避免用户删除的旧脚本「复活」
 *  - 后台导入写到 data/sources（bind mount 持久化目录）
 *  - 删除只删 data 中的文件；启用状态持久化
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cfm-source-persist-'));
const dataDir = path.join(tmp, 'data');
const legacyDir = path.join(tmp, 'legacy-sources');
fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(legacyDir, { recursive: true });

process.env.CFM_DATA_DIR = dataDir;
process.env.CFM_MUSIC_DIR = path.join(tmp, 'music');

const { config } = await import('../../config.js');
config.paths.legacySources = legacyDir; // 自检里把「旧目录」指向临时目录
const { SourceManager } = await import('./source-manager.js');

const SOURCE_CODE = `
lx.send(lx.EVENT_NAMES.inited, { sources: { wy: { qualitys: ['128k'] } }, version: 'test' });
lx.on(lx.EVENT_NAMES.request, () => {});
`;

// 1. 旧目录有两份脚本 → 首次构造自动迁移到 data/sources
fs.writeFileSync(path.join(legacyDir, 'legacy-one.js'), SOURCE_CODE);
fs.writeFileSync(path.join(legacyDir, 'legacy-two.js'), SOURCE_CODE);
let mgr = new SourceManager();
const destDir = config.paths.sources;
assert.equal(destDir, path.join(dataDir, 'sources'));
assert.ok(fs.existsSync(path.join(destDir, 'legacy-one.js')));
assert.ok(fs.existsSync(path.join(destDir, 'legacy-two.js')));
assert.ok(fs.existsSync(path.join(destDir, '.migrated')));
assert.equal(mgr.listSources().filter((s) => s.ok).length, 2);
console.log('✓ 旧目录脚本自动迁移到 data/sources 并正常加载');

// 2. 迁移幂等：data 已有同名版本优先，不被旧目录覆盖
fs.writeFileSync(path.join(legacyDir, 'legacy-one.js'), SOURCE_CODE + '// v2');
fs.writeFileSync(path.join(destDir, 'legacy-one.js'), SOURCE_CODE + '// data-version');
mgr = new SourceManager();
assert.match(fs.readFileSync(path.join(destDir, 'legacy-one.js'), 'utf8'), /data-version/);
console.log('✓ 重复启动不覆盖 data 中已有版本');

// 3. 用户删除的脚本不会因为旧目录仍存在而「复活」
mgr.deleteSource('legacy-two');
assert.equal(fs.existsSync(path.join(destDir, 'legacy-two.js')), false);
mgr = new SourceManager();
assert.equal(fs.existsSync(path.join(destDir, 'legacy-two.js')), false);
assert.equal(mgr.listSources().some((s) => s.name === 'legacy-two'), false);
console.log('✓ 已删除的旧脚本重启后不复活');

// 4. 后台导入写到 data/sources，不在旧目录
mgr.addSource('my-source', SOURCE_CODE);
assert.ok(fs.existsSync(path.join(destDir, 'my-source.js')));
assert.equal(fs.existsSync(path.join(legacyDir, 'my-source.js')), false);
console.log('✓ 导入脚本写入 data/sources（随 data 持久化）');

// 5. 启用状态持久化，删除只删 data 中的文件
mgr.setEnabled('my-source', false);
mgr = new SourceManager();
assert.equal(mgr.listSources().find((s) => s.name === 'my-source')?.enabled, false);
mgr.deleteSource('my-source');
assert.equal(fs.existsSync(path.join(destDir, 'my-source.js')), false);
console.log('✓ 启用状态与删除操作都落在 data 目录');

fs.rmSync(tmp, { recursive: true, force: true });
