/**
 * 音源管理器：封装沙箱，提供统一的播放链接解析入口
 *
 * 管理端能力（2026-12-10）：
 * - 音源可启用/停用、添加、删除；状态持久化在 data/sources-config.json
 * - 只有「启用且加载正常」的源参与解析与音质合并；多个启用源互为补充（逐个尝试）
 * - 任一变更都会 reload，并由调用方触发平台可用性重探（见 api.js）
 *
 * 持久化（2026-12-15）：
 * - 导入的脚本写入 data/sources/（与 data 一起 bind mount，容器重建不丢）
 * - 旧版 ROOT/sources/ 仅作一次性合并迁移来源：同名文件以 data 版本为准，不覆盖
 * - 迁移完成写 data/sources/.migrated 标记，避免用户删除的旧脚本在重启后「复活」
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../../config.js';
import { loadAllSources } from './sandbox.js';

const CONFIG_FILE = path.join(config.paths.data, 'sources-config.json');
const MAX_CODE_BYTES = 2 * 1024 * 1024; // 单个音源脚本上限 2MB，防止误传大文件

function readConfig() {
  try {
    if (!fs.existsSync(CONFIG_FILE)) return {};
    const v = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch { return {}; }
}

function writeConfig(cfg) {
  fs.mkdirSync(config.paths.data, { recursive: true });
  const tmp = CONFIG_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), 'utf8');
  fs.renameSync(tmp, CONFIG_FILE);
}

/**
 * 把旧目录（镜像内 ROOT/sources）里的 .js 合并迁移到 data/sources。
 * - data 已有同名文件时不覆盖：用户在后台改过的版本优先
 * - 幂等：每次启动只补缺失项，不产生重复副本
 * - 失败只告警，不影响 data 内已有音源继续加载
 */
export function migrateLegacySources() {
  const legacy = config.paths.legacySources;
  const destDir = config.paths.sources;
  if (!legacy || path.resolve(legacy) === path.resolve(destDir)) return 0;
  const mark = path.join(destDir, '.migrated');
  if (fs.existsSync(mark)) return 0; // 已迁移过：用户主动删除的旧脚本不再复活
  try {
    fs.mkdirSync(destDir, { recursive: true });
    let moved = 0;
    if (fs.existsSync(legacy)) {
      for (const file of fs.readdirSync(legacy)) {
        if (!file.endsWith('.js')) continue;
        const src = path.join(legacy, file);
        const dest = path.join(destDir, file);
        if (!fs.statSync(src).isFile() || fs.existsSync(dest)) continue;
        fs.copyFileSync(src, dest);
        moved++;
      }
    }
    fs.writeFileSync(mark, '1\n', 'utf8');
    if (moved) console.log(`[sources] 已从旧目录迁移 ${moved} 个音源脚本到 data/sources（容器重建不再丢失）`);
    return moved;
  } catch (err) {
    console.warn(`[sources] 旧目录迁移失败（不影响 data 内已有音源）：${err.message}`);
    return 0;
  }
}

/** 把用户输入的文件名安全化：防目录穿越，只允许字母数字与 _-. */
function safeFileName(name) {
  let base = String(name || '').trim().replace(/\.js$/i, '').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 60);
  if (!base) base = 'source-' + crypto.randomBytes(4).toString('hex');
  return base + '.js';
}

export class SourceManager {
  constructor() {
    this.cfg = readConfig();
    migrateLegacySources();
    this.reload();
  }

  /** 重新加载 data/sources/ 下所有脚本，并应用启用状态（缺省视为启用） */
  reload() {
    this.sources = loadAllSources();
    let changed = false;
    for (const s of this.sources) {
      const rec = this.cfg[s.name];
      if (!rec || typeof rec.enabled !== 'boolean') {
        this.cfg[s.name] = { enabled: true };
        changed = true;
        s.enabled = true;
      } else {
        s.enabled = rec.enabled;
      }
    }
    // 清理已删除文件的历史配置
    const names = new Set(this.sources.map((s) => s.name));
    for (const k of Object.keys(this.cfg)) {
      if (!names.has(k)) { delete this.cfg[k]; changed = true; }
    }
    if (changed) writeConfig(this.cfg);
    const ok = this.activeSources();
    console.log(`[sources] 已启用 ${ok.length}/${this.sources.length} 个音源`);
    for (const s of ok) console.log(`[sources]   ${s.name} -> ${s.supportedPlatforms.join('/')}`);
    return this.listSources();
  }

  /** 启用且加载正常的源：唯一参与实际解析的集合 */
  activeSources() {
    return this.sources.filter((s) => s.ok && s.enabled !== false);
  }

  listSources() {
    return this.sources.map((s) => ({
      name: s.name,
      file: `${s.name}.js`,
      enabled: s.enabled !== false,
      ok: s.ok,
      error: s.error,
      platforms: s.supportedPlatforms || [],
      version: s.version || '',
      logCount: s.logs.length,
    }));
  }

  /** 当前激活音源声明支持的平台 → 音源名列表（含 bili 内置适配器） */
  activePlatformMap() {
    const map = new Map();
    for (const s of this.activeSources()) {
      for (const p of s.supportedPlatforms || []) {
        if (!map.has(p)) map.set(p, []);
        map.get(p).push(s.name);
      }
    }
    const bili = map.get('bili') || [];
    bili.push('内置适配器');
    map.set('bili', bili);
    return map;
  }

  /** 音源上报的各平台可用音质档位（仅启用源） */
  getQualities() {
    const merged = {};
    for (const s of this.activeSources()) {
      if (!s.sources) continue;
      for (const [platform, info] of Object.entries(s.sources)) {
        const q = info?.qualitys || [];
        if (!merged[platform]) merged[platform] = [];
        for (const quality of q) {
          if (!merged[platform].includes(quality)) merged[platform].push(quality);
        }
      }
    }
    return merged;
  }

  /** 解析播放链接：启用源逐个尝试，互为补充，直到拿到链接 */
  async getMusicUrl(platform, songId, quality = '320k') {
    const candidates = this.activeSources().filter((s) => s.supportedPlatforms.includes(platform));
    if (candidates.length === 0) {
      throw new Error(`没有启用的音源支持平台 ${platform}`);
    }
    const errors = [];
    for (const source of candidates) {
      try {
        const url = await source.getMusicUrl(platform, { id: songId, songmid: songId, hash: songId }, quality);
        if (url) return url;
        errors.push(`${source.name}: 返回空链接`);
      } catch (err) {
        errors.push(`${source.name}: ${err.message}`);
      }
    }
    throw new Error(errors.join(' | '));
  }

  /** 管理员：添加一个 LX 音源脚本（写入 data/sources/ 后重载，随 data 持久化） */
  addSource(name, code) {
    if (typeof code !== 'string' || !code.trim()) throw new Error('音源内容不能为空');
    if (Buffer.byteLength(code, 'utf8') > MAX_CODE_BYTES) throw new Error('音源脚本超过 2MB 上限');
    const file = safeFileName(name);
    const dest = path.join(config.paths.sources, file);
    fs.mkdirSync(config.paths.sources, { recursive: true });
    // 原子写，避免半截脚本被沙箱读到
    const tmp = dest + '.tmp';
    fs.writeFileSync(tmp, code, 'utf8');
    fs.renameSync(tmp, dest);
    return this.reload();
  }

  /** 管理员：删除一个音源脚本（仅允许 data/sources/ 内的 .js，防目录穿越） */
  deleteSource(name) {
    const file = safeFileName(name);
    const dir = path.resolve(config.paths.sources) + path.sep;
    const dest = path.resolve(config.paths.sources, file);
    if (!dest.startsWith(dir) || path.extname(dest).toLowerCase() !== '.js') {
      throw new Error('非法的音源文件名');
    }
    if (!fs.existsSync(dest)) throw new Error('音源文件不存在');
    fs.unlinkSync(dest);
    delete this.cfg[path.basename(file, '.js')];
    writeConfig(this.cfg);
    return this.reload();
  }

  /** 管理员：启用/停用某音源（停用后不参与解析，平台可用性随之变化） */
  setEnabled(name, enabled) {
    const key = String(name || '').replace(/\.js$/i, '');
    const src = this.sources.find((s) => s.name === key);
    if (!src) throw new Error('音源不存在');
    this.cfg[key] = { enabled: Boolean(enabled) };
    writeConfig(this.cfg);
    return this.reload();
  }
}
