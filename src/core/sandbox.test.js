/**
 * 沙箱自检：验证音源脚本能否加载、是否注册了 request 处理器
 * 运行：node src/core/sandbox.test.js
 */
import { loadAllSources } from './sandbox.js';
import { migrateLegacySources } from './source-manager.js';

console.log('=== CF Music 音源沙箱自检 ===\n');
// 与生产启动路径一致：先把旧 sources/ 合并迁移到 data/sources，再加载
migrateLegacySources();
const sources = loadAllSources();

if (sources.length === 0) {
  console.log('未找到音源（干净部署属正常，请把 .js 音源放进 data/sources/ 目录），跳过沙箱加载校验');
  process.exit(0);
}

for (const s of sources) {
  console.log(`音源: ${s.name}`);
  console.log(`  状态: ${s.ok ? '加载成功' : '加载失败'}`);
  if (s.error) console.log(`  错误: ${s.error}`);
  console.log(`  支持平台: ${s.supportedPlatforms.join(', ') || '无'}`);
  if (s.sources?.wy) {
    console.log(`  网易云音质: ${s.sources.wy.qualitys?.join(', ')}`);
  }
  console.log(`  日志条数: ${s.logs.length}`);
  // 打印初始化日志（脱敏后的）
  for (const line of s.logs.slice(0, 3)) {
    console.log(`    [${line.level}] ${line.args.join(' ')}`);
  }
  console.log('');
}

const anyOk = sources.some((s) => s.ok);
process.exit(anyOk ? 0 : 1);
