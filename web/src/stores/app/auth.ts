/** CF Music 全局状态 · 认证 / 主题与登录页样式 / toast / 下载浮层任务（从 stores/app.ts 拆出，行为不变） */
import { api } from '../../api';
import type { Me } from '../../types';
import { THEMES, PLAYER_STYLES } from '../app-constants';
import type { ThemeId, PlayerStyleId } from '../app-constants';

export const authActions = {
    setTheme(this: any, id: ThemeId) {
      if (!THEMES.some((t) => t.id === id)) id = 'dawn';
      this.theme = id;
      document.documentElement.setAttribute('data-theme', id);
      localStorage.setItem('cfm-theme', id);
    },
    /** 启动时恢复主题（App onMounted 调用；不依赖登录态） */

    loadTheme(this: any) {
      this.setTheme(this.theme);
    },

    /** 切换全屏播放器样式：校验 id 后写 localStorage，下次打开全屏仍保持 */

    setPlayerStyle(this: any, id: PlayerStyleId) {
      if (!PLAYER_STYLES.some((s) => s.id === id)) id = 'prism';
      this.playerStyle = id;
      localStorage.setItem('cfm-player-style', id);
      this.playerStylePanelOpen = false;
      this.showToast(`播放器样式：${PLAYER_STYLES.find((s) => s.id === id)?.name || '星环'}`);
    },

    /** 启动时读取站点配置（公开接口，未登录也能读登录页样式） */

    async loadSiteConfig(this: any) {
      const r = await api<{ loginStyle: string; demoHint?: { username: string; password: string } | null }>('/api/site-config');
      if (r.ok && r.data?.loginStyle) this.applyLoginStyle(r.data.loginStyle as any);
      // 只有管理员口令仍是默认值时后端才下发；改过口令就不显示演示账号提示
      this.demoHint = r.ok ? (r.data?.demoHint || null) : null;
    },
    /** 本地应用登录页样式（不写后端，用于首屏/读取后端后同步） */

    applyLoginStyle(this: any, style: string) {
      const allowed = ['midnight', 'aurora', 'neon', 'paper'];
      const s = (allowed.includes(style) ? style : 'midnight') as typeof this.loginStyle;
      this.loginStyle = s;
      localStorage.setItem('cfm-login-style', s);
    },
    /** 管理员切换登录页样式：持久化到后端，全局生效 */

    async setLoginStyle(this: any, style: string) {
      const r = await api<{ loginStyle: string }>('/api/site-config', {
        method: 'POST', body: JSON.stringify({ loginStyle: style }),
      });
      if (!r.ok) { this.showToast(r.error || '切换失败'); return false; }
      this.applyLoginStyle(r.data?.loginStyle || style);
      return true;
    },

    showToast(this: any, msg: string, ms = 2500, variant: 'normal' | 'theme' = 'normal', target: { x: number; y: number } | null = null) {
      this.toast = msg;
      this.toastVariant = variant;
      this.toastTarget = target;
      if (this._toastTimer) clearTimeout(this._toastTimer);
      this._toastTimer = setTimeout(() => {
        this.toast = '';
        this.toastVariant = 'normal';
        this.toastTarget = null;
      }, ms);
    },

    /**
     * 统一下载浮层：开一个任务。kind=song 时 total 传 1（不确定环形，靠动画表达"进行中"）；
     * album/playlist 传真实总数，done 随每首完成递增。重复开任务会覆盖并重置计时。
     */

    startDownloadTask(this: any, kind: 'song' | 'album' | 'playlist', title: string, total: number) {
      if (this._downloadTaskTimer) { clearTimeout(this._downloadTaskTimer); this._downloadTaskTimer = null; }
      this.downloadTask = { kind, title, sub: '', done: 0, total, failed: 0, phase: 'running' };
    },
    /** 更新下载浮层进度：done 完成数、sub 当前曲目名、failed 失败数 */

    updateDownloadTask(this: any, done: number, sub = '', failed?: number) {
      if (!this.downloadTask) return;
      this.downloadTask.done = done;
      this.downloadTask.sub = sub;
      if (typeof failed === 'number') this.downloadTask.failed = failed;
    },
    /**
     * 收尾下载浮层：进入 done/failed 态显示完成提示，停留 dwellMs 后清空触发缓缓淡出。
     * 单曲下载靠这个把"已下载"提示也统一进浮层，不再单独弹 toast。
     */

    finishDownloadTask(this: any, phase: 'done' | 'failed', sub = '', dwellMs = 2600) {
      if (!this.downloadTask) return;
      this.downloadTask.phase = phase;
      this.downloadTask.sub = sub;
      if (this._downloadTaskTimer) clearTimeout(this._downloadTaskTimer);
      this._downloadTaskTimer = setTimeout(() => {
        this.downloadTask = null;
        this._downloadTaskTimer = null;
      }, dwellMs);
    },

    async checkAuth(this: any) {
      const r = await api<Me>('/api/me');
      if (r.ok && r.data) this.me = r.data;
    },

    async doAuth(this: any) {
      this.authLoading = true;
      this.authError = '';
      const url = this.authMode === 'login' ? '/api/login' : '/api/register';
      const r = await api<Me>(url, { method: 'POST', body: JSON.stringify(this.authForm) });
      this.authLoading = false;
      if (!r.ok) {
        this.authError = r.error || '登录失败';
        return;
      }
      this.pendingMe = r.data as Me;
      // 尊重减少动效偏好：直接登录，跳过华丽过场
      const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (reduce) {
        this.commitLogin();
        return;
      }
      // 进入过场：先让登录页光谱做轻微蓄能（280ms，与四套皮肤的 is-charging 动画同步），
      // 随后切到按皮肤分化的轻量化过场层
      this.warpStage = 'charging';
      if (this._warpTimer) clearTimeout(this._warpTimer);
      this._warpTimer = setTimeout(() => {
        // 交接前采样真实光谱球中心，warp 层据此从同一位置起飞，位置零跳变
        const orb = document.querySelector('.spectrum') as HTMLElement | null;
        if (orb) {
          const r = orb.getBoundingClientRect();
          this.warpOrigin = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        }
        this.warpStage = 'warping';
        this.commitLogin();
      }, 280);
    },

    /** 真正提交登录态：把 pendingMe 落地、切回发现页、加载用户数据 */

    commitLogin(this: any) {
      if (this.pendingMe) this.me = this.pendingMe;
      this.pendingMe = null;
      this.navStack = [];
      this.view = 'discover';
      // 强制改密状态下业务接口全部 403，先不拉用户数据（改密成功后由 changePassword 统一加载）
      if (this.me?.mustChangePassword) return;
      this.loadLibrary();
      this.loadPlaylist();
      this.loadQualities();
      this.loadPlatforms();
    },

    /** 过场动画结束：收起全屏层，露出主界面并启动欢迎卡片折叠落位 */

    finishWarp(this: any) {
      this.warpStage = 'idle';
      if (this._warpTimer) { clearTimeout(this._warpTimer); this._warpTimer = null; }
      this.welcomeVisible = true;
    },

    /** 欢迎卡片已折叠到左下角：收起覆盖层，露出真实用户模块 */

    finishWelcome(this: any) {
      this.welcomeVisible = false;
    },

    async logout(this: any) {
      await api('/api/logout', { method: 'POST' });
      this.me = null;
      this.playing = null;
      this.audioSrc = '';
      this.warpStage = 'idle';
      this.pendingMe = null;
      this.welcomeVisible = false;
      if (this._warpTimer) { clearTimeout(this._warpTimer); this._warpTimer = null; }
    },

    /**
     * 自助改密（首次登录强制改密 / 主动改密共用）。
     * 成功后后端会清 mustChangePassword 并签发新会话 Cookie（当前设备不掉登录），这里顺带加载用户数据。
     */

    async changePassword(this: any, currentPassword: string, newPassword: string): Promise<{ ok: boolean; error?: string }> {
      const r = await api<{ changed: boolean }>('/api/account/password', {
        method: 'POST', body: JSON.stringify({ currentPassword, newPassword }),
      });
      if (!r.ok) return { ok: false, error: r.error || '修改失败' };
      if (this.me) this.me.mustChangePassword = false;
      this.navStack = [];
      this.view = 'discover';
      this.loadLibrary();
      this.loadPlaylist();
      this.loadQualities();
      this.loadPlatforms();
      return { ok: true };
    },

    async resetSubsonicPass(this: any) {
      const r = await api<{ subsonicPass: string }>('/api/subsonic/reset', { method: 'POST' });
      if (r.ok && r.data && this.me) {
        this.me.subsonicPass = r.data.subsonicPass;
        this.showToast('Subsonic 密码已重置');
      } else this.showToast(r.error || '重置失败');
    },

    async loadQualities(this: any) {
      const r = await api<Record<string, string[]>>('/api/qualities');
      if (r.ok && r.data) this.availableQualities = r.data;
    },

    /** 平台可用性：按音源实测可播排序，供入口/下拉/搜索统一优先展示 */

    async loadPlatforms(this: any) {
      const r = await api<{ order: string[]; health: Record<string, { available: boolean }> }>('/api/platforms');
      if (r.ok && r.data?.order?.length) this.platformOrder = r.data.order;
    },
};
