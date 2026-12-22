// Combined DNS page: the local resolver and ddns-scripts share one navigation entry and switch with the view drop-down (#dns / #ddns).
import { pauseControl, tabsControl } from '../../core/controls.js';
import resolver from './resolver.js';
import dynamic from '../ddns/index.js';

const state = { tab: 'resolver' };
// One user-toggled Pause button shared across both views, combined in isPaused() with the active view's own editor/action pause check.
const live = { paused: false };
const pages = { resolver, dynamic };
// The view on show.
const page = () => pages[state.tab];
// The route that opens a view.
export const routeForTab = tab => tab === 'dynamic' ? '#ddns' : '#dns';

// The old #ddns route opens this tab before the shell creates the controls.
export function openTab(tab) {
  if (pages[tab]) state.tab = tab;
}

// Page object registered in pages/index.js (contract documented there): it hands each call to the view on show.
export default {
  interval: 10000,
  isPaused: () => live.paused || (page().isPaused?.() ?? false),
  teardown: () => Object.values(pages).forEach(p => p.teardown?.()),

  async load() {
    const tab = state.tab;
    return { tab, data: await pages[tab].load() };
  },

  controls({ rerender, reload }) {
    const controls = Object.fromEntries(Object.entries(pages).map(([key, child]) => [
      key,
      child.controls?.({ rerender, reload }) ?? { nodes: [] },
    ]));
    const tabs = tabsControl(state, 'tab', tab => { location.hash = routeForTab(tab); });
    tabs.setOptions([['resolver', 'DNS resolver'], ['dynamic', 'Dynamic DNS']]);
    const show = () => {
      for (const [key, ctl] of Object.entries(controls))
        ctl.nodes.forEach(node => { node.hidden = key !== state.tab; });
    };
    show();
    return {
      nodes: [tabs.node, pauseControl(live), ...Object.values(controls).flatMap(ctl => ctl.nodes)],
      update(data) {
        show();
        controls[data.tab].update?.(data.data);
      },
    };
  },

  view(data, rerender) {
    return pages[data.tab].view(data.data, rerender);
  },
};
