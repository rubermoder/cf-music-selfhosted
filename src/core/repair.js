/**
 * 曲库元数据一次性修复工具：
 * - 标题：去掉与歌手重复的版本后缀（苏打绿的「苏打绿版」），保留 Live/女声版等有效标注
 * - 封面：对指定 key 忽略负缓存，按严格歌名+歌手规则重查并覆盖错误图
 * 用法：npm run repair:metadata -- wy:5257138 tx:004Z8Ihr0JIu5s
 */
import { pathToFileURL } from 'node:url';
import { store } from './store.js';
import { displayTitle } from './search.js';
import { repairCover } from './cover-backfill.js';

export async function repairMetadata({ forceCovers = [] } = {}) {
  const lib = store.getOnlineLibrary();
  let titles = 0;
  let covers = 0;

  for (const entry of Object.values(lib)) {
    const next = displayTitle(entry.title, entry.artist);
    if (next && next !== entry.title) {
      entry.title = next;
      titles++;
    }
  }
  if (titles) store.saveLibrary(lib);

  for (const key of forceCovers) {
    if (!lib[key]) continue;
    const hit = await repairCover(lib[key]);
    if (hit) covers++;
  }
  if (covers) store.saveLibrary(lib);

  return { titles, covers };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const keys = process.argv.slice(2);
  const result = await repairMetadata({ forceCovers: keys });
  console.log(`修复完成：标题 ${result.titles} 条，封面 ${result.covers} 张`);
}
