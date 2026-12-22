/**
 * 展示层格式化叶子模块（零项目内依赖）：只放纯函数，供各组件 import，不各自复制实现。
 * 与后端 src/core/text-utils.js 同一思路——同类逻辑只保留一份。
 */

/**
 * 播放量 / 收藏量等大数字的中文缩写：541100 → 54.1万，1.2 亿。
 * 0 / 无效值返回空串，调用方用 v-if 决定是否渲染，避免出现「▶  次播放」这种空格文案。
 */
export function formatCount(n?: number | null): string {
  const v = Number(n) || 0;
  if (v <= 0) return '';
  if (v >= 100000000) return (v / 100000000).toFixed(1) + '亿';
  if (v >= 10000) return (v / 10000).toFixed(1) + '万';
  return String(Math.floor(v));
}
