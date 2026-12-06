// The System card of the Overview: which router this is and what it runs.
import { h } from '../../core/dom.js';
import { cardHead, datagrid, datagridItem } from '../../core/ui.js';
import { getLocale, t } from '../../core/i18n.js';

// Hover text of the build line: the full description and, when known, when the image was built.
function buildTitle(release) {
  const built = +release.builddate;
  return [release.description, built ? t('built {date}', { date: new Date(built * 1000).toLocaleString(getLocale()) }) : ''].filter(Boolean).join(' · ');
}

// The card from `system board` (`b`) and `system info` (`info`): the model with its host name and release in the header, then the build, the kernel, the processor, the target,
// when the router started and its load average. The uptime itself is the figure of the Uptime stat card.
export function systemCard(b, info) {
  const load = info.load.map(l => (l / 65536).toFixed(2));
  const release = b.release ?? {};
  const mono = text => h('span', { className: 'font-monospace' }, text);
  return h('div', { className: 'card ov-system' },
    cardHead({ iconName: 'router', title: b.model, subtitle: [b.hostname, `${release.distribution ?? 'OpenWrt'} ${release.version ?? ''}`.trim()].filter(Boolean).join(' · ') }),
    h('div', { className: 'card-body' }, datagrid([
      datagridItem(t('Build'), mono(release.revision ?? release.description), { tooltip: buildTitle(release) }),
      datagridItem(t('Kernel'), mono(b.kernel)),
      datagridItem(t('Processor'), b.system ?? '–'),
      datagridItem(t('Target'), release.target ?? '–'),
      b.board_name ? datagridItem(t('Board'), mono(b.board_name), { tooltip: t('The board name from /etc/board.json') }) : null,
      +release.builddate ? datagridItem(t('Built'), new Date(release.builddate * 1000).toLocaleDateString(getLocale()), { tooltip: t('When this firmware image was built') }) : null,
      datagridItem(t('Running since'), new Date(Date.now() - info.uptime * 1000).toLocaleString(getLocale()), { tooltip: t('When the router last started') }),
      datagridItem(t('Load average'), mono(load.join(' · ')), { tooltip: t('1, 5 and 15 minutes') })], { width: '11rem' })));
}
