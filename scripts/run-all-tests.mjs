#!/usr/bin/env node
/**
 * 聚合测试入口：npm test [-- --offline] [-- --only=test:api,test:sandbox]
 *
 * - 自动收集 package.json 里所有 `test:*` 脚本（不含 `test` 自身），逐个执行并汇总。
 * - `--offline` 或环境变量 `CFM_TEST_OFFLINE=1`：跳过标注「需外网」的用例（test:avatar），供 CI / 断网环境使用。
 * - 任一用例失败 → 退出码 1，并打印该用例最后 15 行输出，便于定位。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const args = process.argv.slice(2);
const offline = args.includes('--offline') || process.env.CFM_TEST_OFFLINE === '1';
const onlyArg = args.find((a) => a.startsWith('--only='));
const only = onlyArg ? new Set(onlyArg.slice('--only='.length).split(',').map((s) => s.trim()).filter(Boolean)) : null;

/** 依赖外网的用例：仅 `npm test`（全量）时运行，离线/CI 模式跳过 */
const NETWORK_TESTS = new Set(['test:avatar']);

const all = Object.keys(pkg.scripts).filter((n) => n.startsWith('test:'));
const selected = all.filter((n) => (!only || only.has(n)) && !(offline && NETWORK_TESTS.has(n)));
const skipped = all.filter((n) => !selected.includes(n));

if (selected.length === 0) {
  console.error('没有可执行的 test:* 用例');
  process.exit(1);
}

const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const results = [];
const t0 = Date.now();

for (const name of selected) {
  const started = Date.now();
  const r = spawnSync(npm, ['run', '--silent', name], { cwd: root, encoding: 'utf8' });
  const ms = Date.now() - started;
  const ok = r.status === 0;
  results.push({ name, ok, ms });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  (${ms}ms)`);
  if (!ok) {
    const tail = `${r.stdout || ''}${r.stderr || ''}`.trim().split('\n').slice(-15);
    console.log(tail.map((l) => `      ${l}`).join('\n'));
  }
}

const passed = results.filter((r) => r.ok).length;
const failed = results.filter((r) => !r.ok);
console.log(
  `\n汇总：${passed}/${results.length} 通过，${failed.length} 失败` +
    `${skipped.length ? `，跳过 ${skipped.length}（${skipped.join(' / ')}${offline ? '，离线模式' : ''}）` : ''}` +
    `，耗时 ${((Date.now() - t0) / 1000).toFixed(1)}s`
);
if (failed.length) {
  console.log(`失败用例：${failed.map((r) => r.name).join(' / ')}`);
  process.exit(1);
}
