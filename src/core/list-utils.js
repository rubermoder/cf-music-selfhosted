/**
 * 列表小工具（叶子模块，零依赖）
 *
 * 多平台聚合展示（歌单搜索、在线发现首页）都要把几组结果 round-robin 交错合并，
 * 让不同平台的内容穿插出现而不是扎堆成块。原先在 playlist-search.js 与
 * online-discover.js 各写了一份，这里收敛为单一实现。
 */

/**
 * 交错合并多组数据（round-robin）：按「第 1 组的第 1 条、第 2 组的第 1 条…」的顺序输出，
 * 短组耗尽后继续输出剩余长组。返回新数组，不修改入参。
 * @param {...Array} groups
 * @returns {Array}
 */
export function interleave(...groups) {
  const out = [];
  const max = Math.max(0, ...groups.map((g) => g.length));
  for (let i = 0; i < max; i++) {
    for (const g of groups) if (g[i]) out.push(g[i]);
  }
  return out;
}
