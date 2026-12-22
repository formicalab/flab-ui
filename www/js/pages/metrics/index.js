// Historical telemetry page (route #metrics, optional flab-ui-mod-metrics): renders collectd RRD time-series
// charts via `flab.metrics list` and `flab.metrics series`, fetching only the selected section.
import { t } from '../../core/i18n.js';
import { ubus } from '../../core/ubus.js';
import { emptyState, statCard, statCards } from '../../core/ui.js';
import { pauseControl, selectControl } from '../../core/controls.js';
import { createSections } from '../../core/sections.js';
import { chartCard } from './chart.js';

const RANGES = [
  ['1h', 'Last 1 hour'],
  ['6h', 'Last 6 hours'],
  ['24h', 'Last 24 hours'],
  ['7d', 'Last 7 days'],
  ['30d', 'Last 30 days'],
];

const GROUP_ICON = { System: 'cpu', Network: 'diagram-3', Power: 'lightning-charge-fill', Other: 'activity' };
const GROUP_ORDER = ['System', 'Network', 'Power', 'Other'];

const state = { paused: false, range: '6h', host: null, plugin: null, reload: () => {} };

// Deep link from another page (pages/index.js openMetric): shows that section.
export function openMetric(pluginId) {
  if (pluginId) state.plugin = pluginId;
}

// Reads the catalog of RRD files, then only the series of the selected host and section.
async function load() {
  const catalog = await ubus('flab.metrics', 'list');
  if (!catalog.installed || !catalog.hosts?.length) return { catalog, series: null };
  const hostObj = catalog.hosts.find(x => x.host === state.host) ?? catalog.hosts[0];
  state.host = hostObj.host;
  const plugins = hostObj.plugins ?? [];
  const chosen = plugins.find(p => p.id === state.plugin) ?? plugins.find(p => p.id === 'load') ?? plugins[0];
  state.plugin = chosen?.id ?? null;
  if (!chosen) return { catalog, hostObj, series: null };
  const series = await ubus('flab.metrics', 'series', { host: hostObj.host, plugin: chosen.id, range: state.range });
  return { catalog, hostObj, series };
}

export default {
  interval: 30000,
  isPaused: () => state.paused,
  load,

  controls({ reload }) {
    state.reload = reload;
    const rangeSel = selectControl(state, 'range', reload, 'Time range');
    rangeSel.setOptions(RANGES);
    return { nodes: [rangeSel.node, pauseControl(state)] };
  },

  view(data) {
    const { catalog, hostObj, series } = data;
    if (!catalog.installed) {
      return [emptyState(t('rrdtool is not installed. Install collectd and collectd-mod-rrdtool (with rrdtool) to view historical metrics.'))];
    }
    if (!hostObj?.plugins?.length) {
      return [emptyState(t('No collectd RRD files were found in {dir}.', { dir: catalog.dir ?? '/tmp/rrd' }))];
    }

    const plugins = [...hostObj.plugins].sort((a, b) =>
      GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group) || a.title.localeCompare(b.title));

    const stats = statCards(
      statCard('Host', hostObj.host, catalog.dir ?? '/tmp/rrd', { iconName: 'router' }),
      statCard('Metric groups', String(plugins.length), t('discovered from collectd RRDs'), { iconName: 'activity' }),
      statCard('Window', RANGES.find(([k]) => k === state.range)?.[1] ?? state.range, t('AVERAGE consolidation'), { iconName: 'clock' }));

    const items = plugins.map(p => ({
      id: p.id,
      title: p.title,
      iconName: GROUP_ICON[p.group] ?? 'activity',
      blurb: `${p.files.length} RRD`,
      group: p.group,
    }));
    const layout = createSections({
      prefix: 'met',
      label: 'Metric sections',
      items,
      current: state.plugin,
      onPick: id => {
        if (state.plugin !== id) {
          state.plugin = id;
          state.reload();
        }
      },
    });
    const charts = series?.ok && series.charts?.length
      ? series.charts.map(c => chartCard(c, state.range))
      : [emptyState(series?.error || t('No metric data available for this selection.'))];
    layout.panelOf(state.plugin, ...charts);
    return [stats, layout.build()];
  },
};
