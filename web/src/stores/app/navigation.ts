/** CF Music 全局状态 · 视图导航栈（push / back / 平级切换）（从 stores/app.ts 拆出，行为不变） */
import type { ViewName } from '../../types';

export const navigationActions = {
    pushView(this: any, view: ViewName) {
      if (view === this.view) return;
      this.navStack.push(this.view);
      this.view = view;
    },

    /** 返回上一级：弹栈回到来源视图。不清详情数据——层层 pop 时上级页面数据需保留，
     *  下次进入对应详情由 open* 动作重新拉取。 */

    back(this: any) {
      const prev = this.navStack.pop() || 'discover';
      this.view = prev;
    },

    /** 左侧菜单 / 顶层平级切换：清空导航栈（这些是 tab 级导航，不该留「返回」目标）。
     *  DiscoverView 的曲库入口、SideBar 三个主菜单、后台入口统一走这里。 */

    switchView(this: any, view: ViewName) {
      if (view === this.view) return;
      this.navStack = [];
      this.view = view;
    },

    /** 从首页热词/专辑/歌手发起搜索：设置关键词并切到搜索视图 */
};
