/**
 * LX 自定义音源沙箱
 * 用 node:vm 模拟洛雪音乐的音源运行时（globalThis.lx）
 * 音源脚本通过 on(EVENT_NAMES.request, handler) 注册处理器，
 * 通过 send(EVENT_NAMES.inited, {...}) 上报能力。
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import http from 'node:http';
import https from 'node:https';
import { config } from '../../config.js';

// LX Music 事件名（与洛雪音源 SDK 对齐）
const EVENT_NAMES = {
  inited: 'inited',
  request: 'request',
  updateAlert: 'updateAlert',
  log: 'log',
};

/**
 * 模拟 LX 的 request(url, options, callback) 回调式 HTTP 客户端
 * 音源脚本用的是回调风格，这里用 Node 原生 http/https 实现
 */
function lxRequest(url, options = {}, callback) {
  const opts = typeof options === 'function' ? {} : options;
  const cb = typeof options === 'function' ? options : callback;
  let parsed;
  try {
    parsed = new URL(url);
  } catch (err) {
    return process.nextTick(() => cb(err));
  }
  const client = parsed.protocol === 'https:' ? https : http;
  const timeout = opts.timeout || config.sandbox.timeoutMs;
  const req = client.request(
    parsed,
    {
      method: opts.method || 'GET',
      headers: opts.headers || {},
      timeout,
    },
    (res) => {
      // 跟随重定向
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        const maxFollow = opts.follow_max ?? 3;
        if (maxFollow > 0) {
          return lxRequest(
            new URL(res.headers.location, url).href,
            { ...opts, follow_max: maxFollow - 1 },
            cb,
          );
        }
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        cb(null, { statusCode: res.statusCode, status: res.statusCode, body, headers: res.headers });
      });
    },
  );
  req.on('timeout', () => req.destroy(new Error('request timeout')));
  req.on('error', cb);
  if (opts.body) req.write(typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body));
  req.end();
}

/**
 * 加载单个音源脚本，返回可调用的 source 对象
 */
export function loadSource(filepath) {
  const name = path.basename(filepath, '.js');
  let code;
  try {
    code = fs.readFileSync(filepath, 'utf8');
  } catch (err) {
    // 单个文件读不了（权限/被删）只标记该音源不可用，不能让整个服务起不来
    return { name, filepath, ok: false, error: `读取失败: ${err.message}`, logs: [] };
  }

  let requestHandler = null;
  let initedPayload = null;
  const logs = [];

  // 构造注入沙箱的 lx 对象
  const lx = {
    EVENT_NAMES,
    request: lxRequest,
    on: (event, handler) => {
      if (event === EVENT_NAMES.request) requestHandler = handler;
    },
    send: (event, payload) => {
      if (event === EVENT_NAMES.inited) initedPayload = payload;
    },
    env: 'node',
    version: '1.0.0',
    // 部分音源会用到这些
    isElectron: false,
    os: 'linux',
  };

  const sandbox = {
    console: {
      log: (...args) => logs.push({ level: 'info', args: args.map(String) }),
      error: (...args) => logs.push({ level: 'error', args: args.map(String) }),
      warn: (...args) => logs.push({ level: 'warn', args: args.map(String) }),
    },
    globalThis: { lx },
    lx,
    setTimeout,
    clearTimeout,
    Buffer,
    URL,
    URLSearchParams,
    Date,
    Math,
    JSON,
  };
  sandbox.globalThis = Object.assign(sandbox, { lx });

  const context = vm.createContext(sandbox, {
    name: `cfmusic-source-${name}`,
    codeGeneration: { strings: false, wasm: false }, // 禁止 eval，提升安全性
  });

  try {
    // 禁用动态 import 的脚本执行
    new vm.Script(code, { filename: name }).runInContext(context, {
      timeout: config.sandbox.timeoutMs,
    });
  } catch (err) {
    return { name, filepath, ok: false, error: err.message, logs };
  }

  const sources = initedPayload?.sources || {};
  const supportedPlatforms = Object.keys(sources);

  return {
    name,
    filepath,
    ok: Boolean(requestHandler),
    logs,
    supportedPlatforms,
    sources,
    version: initedPayload?.version,
    /** 调用音源解析播放链接 */
    async getMusicUrl(platform, musicInfo, quality) {
      if (!requestHandler) throw new Error(`音源 ${name} 未注册 request 处理器`);
      const result = await requestHandler({
        action: 'musicUrl',
        source: platform,
        info: { type: quality, musicInfo },
      });
      return typeof result === 'string' ? result : result?.url;
    },
  };
}

/**
 * 加载 data/sources/ 目录下所有 .js 音源（随 data 目录持久化）
 */
export function loadAllSources() {
  const dir = config.paths.sources;
  const results = [];
  if (!fs.existsSync(dir)) return results;
  for (const file of fs.readdirSync(dir)) {
    if (!file.endsWith('.js')) continue;
    results.push(loadSource(path.join(dir, file)));
  }
  return results;
}
