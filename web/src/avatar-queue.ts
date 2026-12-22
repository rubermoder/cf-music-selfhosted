/**
 * 歌手头像请求调度。
 *
 * 背景：共享曲库一次渲染上千位歌手卡，每张卡都请求 /api/artist/avatar；
 * 远端查不到时会逐个平台降级，浏览器同源只有 6 条连接，
 * 结果把「点歌手进详情」这类关键请求排在几百个头像请求后面（表现为长时间「加载歌手...」）。
 *
 * 策略：
 * - 最多 3 路并发，其余排队；
 * - 进入视口才请求（由 ArtistAvatar 的 IntersectionObserver 触发）；
 * - 切页/进详情时 abortPendingAvatars() 取消排队与在途请求，立即释放连接。
 */
const MAX_CONCURRENT = 3;

let active = 0;
const waiting: { start: () => void; ctrl: AbortController }[] = [];
const running = new Set<AbortController>();

function pump() {
  while (active < MAX_CONCURRENT && waiting.length) {
    const job = waiting.shift()!;
    active += 1;
    running.add(job.ctrl);
    job.start();
  }
}

/** 排队执行一个头像请求，返回取消函数 */
export function requestAvatar(task: (signal: AbortSignal) => Promise<void>): () => void {
  const ctrl = new AbortController();
  const start = () => {
    task(ctrl.signal)
      .catch(() => { /* 失败由调用方回退占位 */ })
      .finally(() => {
        active -= 1;
        running.delete(ctrl);
        pump();
      });
  };
  const cancel = () => {
    const i = waiting.findIndex((job) => job.ctrl === ctrl);
    if (i >= 0) waiting.splice(i, 1);
    ctrl.abort();
  };
  waiting.push({ start, ctrl });
  pump();
  return cancel;
}

/** 取消全部排队与在途头像请求（切换视图/进入详情前调用） */
export function abortPendingAvatars() {
  for (const job of waiting.splice(0)) job.ctrl.abort();
  for (const ctrl of [...running]) ctrl.abort();
}
