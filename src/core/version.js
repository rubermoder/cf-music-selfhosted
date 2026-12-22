/**
 * 应用版本单一数据源：直接读取 package.json，避免多处硬编码漂移。
 * 用 createRequire 读取 JSON 是 ESM 下的标准做法，无需 import assertions。
 *
 * npm 要求 package.json 的 version 是完整语义化版本（x.y.z），直接写「1.0」会被 npm 拒绝，
 * 所以仓库里写 1.0.0；对外展示统一走 APP_VERSION_LABEL（1.0.0 → 1.0），界面上只会看到 1.0。
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const pkg = require('../../package.json');

/** 完整语义化版本：健康检查、Subsonic serverVersion 等机器可读场景用 */
export const APP_VERSION = pkg.version;
/** 展示用版本：去掉结尾的 .0 段但至少保留 major.minor（1.0.0 → 1.0，1.2.0 → 1.2，1.2.3 不变） */
const labelParts = pkg.version.split('.');
while (labelParts.length > 2 && labelParts[labelParts.length - 1] === '0') labelParts.pop();
export const APP_VERSION_LABEL = labelParts.join('.');
export default APP_VERSION;
