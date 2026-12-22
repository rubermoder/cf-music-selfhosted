/**
 * 站点全局配置：登录页样式。
 * - GET 公开（未登录也要读登录页样式）
 * - POST 仅管理员，白名单校验
 */
import { config } from '../../../config.js';
import { store, verifyPassword } from '../../core/store.js';
import { json, parseBody, requireUser } from './api-context.js';

export const LOGIN_STYLES = ['midnight', 'aurora', 'neon', 'paper'];
const DEFAULT_STYLE = 'midnight';

/** config.js 里写死的内置默认口令：只有仍在用它时才算「未配置的演示账号」 */
const BUILTIN_DEFAULT_PASS = 'cfmusic123456';

/**
 * 登录页的「演示管理员账号」提示，只在「这台机器根本没配过口令」时才下发：
 *  1) 没有用 CFM_ADMIN_PASS 覆盖（一旦覆盖，config.admin.password 就是真实口令，
 *     绝不能回显到公开接口——NAS 就是这种情况）；
 *  2) 管理员口令哈希确实仍等于内置默认值（后台上改过密码同样不再提示）。
 */
function demoHint() {
  if (process.env.CFM_ADMIN_PASS) return null;
  const admin = Object.values(store.getUsers() || {}).find((u) => u.isAdmin);
  if (!admin) return null;
  if (!verifyPassword(BUILTIN_DEFAULT_PASS, admin.salt, admin.hash)) return null;
  return { username: config.admin.username, password: BUILTIN_DEFAULT_PASS };
}

/** 读取站点配置（公开） */
export async function hGetSiteConfig(c) {
  const { res } = c;
  const cfg = store.getSiteConfig() || {};
  const loginStyle = LOGIN_STYLES.includes(cfg.loginStyle) ? cfg.loginStyle : DEFAULT_STYLE;
  return json(res, 200, { ok: true, data: { loginStyle, demoHint: demoHint() } });
}

/** 更新站点配置（管理员） */
export async function hPostSiteConfig(c) {
  const { req, res } = c;
  const user = requireUser(req, res);
  if (!user) return;
  if (!user.isAdmin) return json(res, 403, { ok: false, error: '仅管理员可修改站点配置' });
  const body = await parseBody(req);
  const cfg = store.getSiteConfig() || {};
  if (body.loginStyle !== undefined) {
    if (!LOGIN_STYLES.includes(body.loginStyle)) {
      return json(res, 400, { ok: false, error: '无效的登录页样式' });
    }
    cfg.loginStyle = body.loginStyle;
  }
  store.saveSiteConfig(cfg);
  return json(res, 200, { ok: true, data: { loginStyle: cfg.loginStyle || DEFAULT_STYLE } });
}
