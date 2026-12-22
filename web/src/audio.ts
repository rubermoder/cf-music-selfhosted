/** 全局单例音频管理器：底部播放条与展开播放器共用同一个 audio 元素 */
class AudioManager {
  private el: HTMLAudioElement;

  constructor() {
    this.el = new Audio();
    this.el.preload = 'metadata';
  }

  /** 绑定原生事件（App 挂载时调用一次） */
  bind(handlers: {
    onTime: (t: number) => void;
    onLoaded: (d: number) => void;
    onPlay: () => void;
    onPause: () => void;
    onEnded: () => void;
    onError?: () => void;
  }) {
    this.el.addEventListener('timeupdate', () => handlers.onTime(this.el.currentTime));
    this.el.addEventListener('loadedmetadata', () => handlers.onLoaded(this.el.duration || 0));
    this.el.addEventListener('play', () => handlers.onPlay());
    this.el.addEventListener('pause', () => handlers.onPause());
    this.el.addEventListener('ended', () => handlers.onEnded());
    // 音频加载/播放失败（403/404/格式错误）→ 触发上层自动换源
    if (handlers.onError) this.el.addEventListener('error', () => handlers.onError!());
  }

  /**
   * 切换音源并播放。关键时序（MDN）：换 src 后元素进入 HAVE_NOTHING，
   * 此时同步设 currentTime=0 常被忽略（旧进度残留 → 进度条出现 04:35/04:29 错位）。
   * 正确做法：先 pause + load 重置 ended 状态，在 loadedmetadata 后再归零。
   * onPlayFail 上报自动播放/解码失败，不再静默吞掉。
   */
  setSrc(src: string, autoplay = true, onPlayFail?: (e: unknown) => void): Promise<void> {
    this.el.pause();
    this.el.src = src;
    this.el.load();
    // 元数据就绪后再归零，确保旧 currentTime 不残留到新曲
    const reset = () => { try { this.el.currentTime = 0; } catch { /* 元数据未就绪 */ } };
    if (this.el.readyState >= 1) reset();
    else this.el.addEventListener('loadedmetadata', reset, { once: true });
    if (!autoplay) return Promise.resolve();
    return this.el.play().catch((e) => {
      // AbortError（快速切歌被打断）属正常，不打扰用户；其它失败上报
      if (e?.name !== 'AbortError') onPlayFail?.(e);
    });
  }

  /**
   * 切换音源但保持播放进度：试听中下载了更高音质的本地文件后无缝升级。
   * HTMLAudioElement 换 src 会重置进度，需等 loadedmetadata 后 seek 回去；
   * 同时保留原播放/暂停状态（切换过程中不打断用户）。
   */
  switchToKeepProgress(src: string, startAt: number, autoplay = true, onPlayFail?: (e: unknown) => void): Promise<void> {
    if (!src) return Promise.resolve();
    const resume = () => {
      if (isFinite(this.el.duration) && startAt > 0) {
        try { this.el.currentTime = Math.min(startAt, Math.max(0, this.el.duration - 0.1)); } catch { /* 元数据未就绪 */ }
      }
    };
    if (this.el.readyState >= 1 && this.el.currentSrc === src) {
      resume(); // 同一个源且元数据已加载：直接 seek，不重复 setSrc
    } else {
      this.el.addEventListener('loadedmetadata', resume, { once: true });
      this.el.src = src;
    }
    if (!autoplay) { this.el.pause(); return Promise.resolve(); }
    return this.el.play().catch((e) => {
      if (e?.name !== 'AbortError') onPlayFail?.(e);
    });
  }

  /**
   * 播放/暂停切换。恢复播放失败（音源过期/解码失败）时通过 onPlayFail 上报，
   * 不静默吞——否则用户点播放后 isPlaying 不变、界面毫无反馈（同 setSrc 的教训）。
   */
  toggle(onPlayFail?: (e: unknown) => void): Promise<void> {
    if (this.el.paused) {
      return this.el.play().catch((e) => {
        if (e?.name !== 'AbortError') onPlayFail?.(e);
      });
    }
    this.el.pause();
    return Promise.resolve();
  }

  /** 曲库条目被删除时彻底停止播放并释放音频源 */
  stop(): void {
    this.el.pause();
    this.el.removeAttribute('src');
    this.el.load();
  }

  seek(t: number) {
    if (isFinite(this.el.duration)) this.el.currentTime = t;
  }

  setVolume(v: number) {
    this.el.volume = Math.min(1, Math.max(0, v));
  }

  get currentTime() { return this.el.currentTime; }
  get duration() { return this.el.duration || 0; }
  get paused() { return this.el.paused; }
}

export const audio = new AudioManager();
