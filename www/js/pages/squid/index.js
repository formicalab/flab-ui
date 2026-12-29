// Squid HTTP proxy page (route #squid, optional module flab-ui-mod-squid). Summary cards and what needs attention, then the
// sections: Status (service and a diagram), Access (who may use it, what is blocked, a tester), Clients, Settings and
// Advanced (squid.conf). UCI changes are rollback protected; squid.conf is syntax checked before it replaces the file.
import { h } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { t, tn } from '../../core/i18n.js';
import { can, ubus } from '../../core/ubus.js';
import { badge, cardHead, datagrid, emptyState, healthBanner, mono, muted, replyText, rollbackBadge, statCard, statCards } from '../../core/ui.js';
import { actionDialog } from '../../core/action.js';
import { copyValue } from '../../core/clipboard.js';
import { pauseControl } from '../../core/controls.js';
import { createSections } from '../../core/sections.js';
import { createEditor } from '../../core/editpage.js';
import { fmtDur, fmtRss } from '../../core/format.js';
import { CONFIG, changesOf, checkApplied, confStr, draftFrom, isDirty, plan, problems } from './model.js';
import { firewallVerdict, parseConf, transparentPort } from './rules.js';
import { blockedSites, findings, lanNetworks, networkState, protections } from './policy.js';
import { proxyDiagram } from './diagram.js';
import { PROTECTION_TEXT, accessPanel } from './access.js';
import { advancedPanel, settingsPanel } from './settings.js';
import { clientRows, confOf, live, portOf, proxyHost, table } from './shared.js';

let shown = null;

const ADVANCED = ['squid_conf', 'http_port_options', 'config_file', 'coredump_dir', 'mime_table', 'ssldb', 'ssldb_options'];
const sectionOf = key => (ADVANCED.includes(key) ? 'advanced' : 'settings');
let written = null;

const editor = createEditor({
  // The firewall belongs to the save only while the redirect of transparent mode changes.
  config: () => {
    const { base, draft } = editor.state;
    return base && draft && plan(base, draft).some(o => o.config === 'firewall') ? [CONFIG, 'firewall'] : CONFIG;
  },
  readAfter: () => ubus('flab.squid', 'status'),
  model: { draftFrom, changesOf, isDirty, problems, plan },
  verify: (base, draft, after) => checkApplied(base, after, draft),
  // The intercept port must be listening before the firewall sends port 80 to it.
  extraFirst: (base, draft) => transparentPort(draft.squid_conf) != null,
  saveExtra: async (base, draft) => {
    const next = confStr(draft?.squid_conf);
    // What the router has now: after a save that failed later, the text it already wrote. `base` stays as it was, so the
    // redirect change is still pending.
    const current = written?.base === base ? written.text : confStr(base?.squid_conf);
    const changed = current !== next;
    if (changed) {
      const r = await ubus('flab.squid', 'config_save', { content: next, base: current });
      if (!r?.ok) throw new Error(r?.error ? t(r.error) : t('Could not save squid.conf.'));
      written = { base, text: next };
      // Saved, but squid did not take it on reload.
      if (r.warning) return r.warning;
    }
    // Squid restarts to take the new file; wait for it, so the page is not reloaded while it looks down.
    const port = transparentPort(next);
    const wanted = port ?? (changed && base?.service?.running ? Number(draft.http_port) : null);
    if (!wanted) return null;
    for (let i = 0; i < 20; i++) {
      if ((await ubus('flab.squid', 'status')).listening?.includes(wanted)) return null;
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    if (!port) return t('squid.conf was saved, but Squid is not listening on port {port}. Check the system log.', { port: wanted });
    // A redirect that may already point at the previous port: put the previous file back, so web traffic keeps working.
    if (changed) {
      const undone = await ubus('flab.squid', 'config_save', { content: current, base: next });
      written = null;
      if (undone?.ok) return t('Squid did not listen on port {port}, so the previous squid.conf was put back. Check the system log.', { port });
    }
    return t('Squid is not listening on port {port}, so the firewall redirect was not added. Check the system log.', { port });
  },
  jump: key => {
    shown?.layout.jump(sectionOf(key));
    const el = shown?.inputs[key];
    el?.scrollIntoView({ block: 'center' });
    el?.focus({ preventScroll: true });
  },
});

// The sentence of one finding, naming the section where it is fixed.
function findingText(f) {
  if (f.key.startsWith('missing-')) return `${t(PROTECTION_TEXT[f.key.slice(8)][1])} ${t('Add the protection in Access.')}`;
  switch (f.key) {
    case 'ipv6': return `${t('{network}: devices that connect over IPv6 are refused.', { network: f.iface })} ${f.bySwitch ? t('Allow the network again in Access.') : t('Change it in Advanced.')}`;
    case 'dupport': return t('squid.conf also listens on port {port}, which the UCI settings already add.', { port: f.port });
    case 'halfset': return t('The firewall redirect of port 80 does not match squid.conf. Repair it in Settings.');
    default: return t('squid.conf includes other files, which this page does not read; the verdicts may be incomplete.');
  }
}

function attention(data, found) {
  const list = found.map(f => ({ level: f.level, text: findingText(f) }));
  if (!data.service.running) list.unshift({ level: 'bad', text: t('Squid is not running.') });
  else if (data.effective && data.squid_conf && !data.effective.startsWith(data.squid_conf))
    list.push({ level: 'warn', text: t('Squid is running an older squid.conf than the file on the router.') });
  return healthBanner(list, t('Squid is running and the standard protections are in place.'));
}

// The networks that can really use the proxy: allowed by the rules and let in by the firewall.
const allowedNetworks = (ctx, conf) => lanNetworks(ctx.data)
  .filter(n => n.v4 && networkState(conf, [n.v4]).state !== 'off' && firewallVerdict(ctx.data, n.zone, n.v4, portOf(ctx)).target === 'ACCEPT')
  .map(n => n.iface);

function statusPanel(ctx, found) {
  const { data } = ctx;
  const parsed = parseConf(confOf(ctx));
  const s = data.service;
  const warn = new Set(found.filter(f => f.level === 'warn').map(f => (f.key.startsWith('missing-') ? 'rules' : f.key === 'ipv6' ? 'clients' : 'listener')));
  return h('div', { className: 'vstack gap-4' },
    datagrid([
      ['Version', data.version ? mono(data.version) : muted('–')],
      ['Process ID', s.pid ? mono(String(s.pid)) : muted('–')],
      ['Running for', s.uptime != null ? fmtDur(s.uptime) : muted('–')],
      ['Memory (RSS)', fmtRss(s.rss_kb)],
      ['Listening on', data.listening?.length ? mono(data.listening.join(', ')) : muted('–')],
      ['Access log', parsed.accessLog ? mono(parsed.accessLog) : muted('–')],
      ['Cache log', parsed.cacheLog ? mono(parsed.cacheLog) : muted('–')],
    ]),
    h('div', { className: 'table-responsive pt-3 border-top' }, proxyDiagram({
      data, parsed, port: portOf(ctx), transparent: transparentPort(confOf(ctx)), warn, jump: id => ctx.layout.jump(id),
    })));
}

function clientsPanel(ctx) {
  const rows = clientRows(ctx.data);
  if (!rows.length) return h('div', { className: 'text-secondary' }, t('No client has used the proxy yet.'));
  const num = v => h('td', { className: 'text-end num' }, String(v));
  return h('div', { className: 'vstack gap-2' },
    table([[t('Device')], [t('Client IP')], [t('Open connections'), 'text-end'], [t('Requests'), 'text-end'], [t('Denied'), 'text-end'], [t('From cache'), 'text-end']],
      rows.map(c => h('tr', {}, h('td', {}, c.name || muted('–')), h('td', {}, copyValue(c.ip)), num(c.connections), num(c.requests), num(c.denied), num(c.hits)))),
    h('div', { className: 'form-hint' }, t('Requests are counted since Squid started.')));
}

// Restart, after a confirmation: the one change that does not go through the pending-changes bell.
function confirmRestart(reload) {
  actionDialog({
    title: t('Restart Squid'), body: h('p', { className: 'mb-0' }, t('Open connections through the proxy are cut and the request counts start again.')),
    confirm: 'Restart', icon: 'arrow-clockwise',
    run: async () => {
      const reply = await ubus('flab.squid', 'restart');
      return reply.ok ? { kind: 'ok', text: t('Squid restarted.') } : { kind: 'bad', text: replyText(reply, t('No answer from the router.')) };
    },
    onDone: reload,
  });
}

export default {
  interval: 10000,
  isPaused: () => live.paused || editor.paused('.squid-form'),

  load: async () => editor.withStaged(await ubus('flab.squid', 'status')),

  controls({ reload }) {
    const restart = can('flab.squid', 'restart')
      ? h('button', { type: 'button', className: 'btn btn-outline-secondary cmd-left ms-2', onclick: () => confirmRestart(reload) }, icon('arrow-clockwise', 16), ' ', t('Restart'))
      : null;
    return { nodes: [restart, pauseControl(live), editor.attach(reload)].filter(Boolean) };
  },

  view(data, rerender) {
    if (!data.installed) return [emptyState(t('Squid is not installed on this router.'))];
    const canEdit = editor.begin(data, rerender);
    const ctx = { data, get draft() { return editor.state.draft; }, canEdit, inputs: {}, sync: () => {}, touched: () => {}, rerender, layout: null };

    const conf = confOf(ctx);
    const parsed = parseConf(conf);
    const found = findings(data, conf, portOf(ctx));
    const saved = parseConf(data.squid_conf);
    const transparent = transparentPort(data.squid_conf);
    const requests = (data.stats ?? []).reduce((n, c) => n + c.requests, 0);
    const denied = (data.stats ?? []).reduce((n, c) => n + c.denied, 0);
    const allowed = allowedNetworks(ctx, data.squid_conf);
    // With nothing refusing unlisted addresses, the list of networks would understate who can use it.
    const open = protections(data.squid_conf).some(p => p.key === 'others' && p.ok === false);
    const sites = blockedSites(data.squid_conf).length;
    const cards = statCards(
      statCard('Squid proxy', data.service.running ? t('Running') : t('Stopped'),
        data.version ? `v${data.version} · ${fmtRss(data.service.rss_kb)}` : fmtRss(data.service.rss_kb),
        { iconName: 'globe2', tone: data.service.running ? 'success' : 'danger', valueClass: data.service.running ? 'text-success' : 'text-danger' }),
      statCard('Clients reach it', transparent ? t('Transparently') : t('Set up by hand'), `${proxyHost(data, saved)}:${data.config?.http_port || 3128}`, { iconName: 'broadcast', tone: 'info' }),
      statCard('Who may use it', open ? t('anyone') : allowed.length ? allowed.join(', ') : t('nobody'), tn('{n} blocked site', '{n} blocked sites', sites),
        { iconName: 'shield-check', tone: open || !allowed.length ? 'danger' : 'success' }),
      statCard('Requests', data.stats ? String(requests) : '–', t('{n} denied', { n: denied }), { iconName: 'people' }));

    const items = [
      { id: 'status', group: 'Overview', title: 'Status', iconName: 'diagram-3', blurb: data.service.running ? t('Running') : t('Stopped') },
      { id: 'access', group: 'Policy', title: 'Access', iconName: 'shield-check', blurb: t('Who may use it and what is blocked') },
      { id: 'clients', group: 'Activity', title: 'Clients', iconName: 'people', blurb: tn('{n} client', '{n} clients', clientRows(data).length) },
      { id: 'settings', group: 'Configuration', title: 'Settings', iconName: 'gear', blurb: t('Port, transparent mode, log, memory') },
      { id: 'advanced', group: 'Configuration', title: 'Advanced', iconName: 'journal-text', blurb: 'squid.conf' },
    ];
    const layout = createSections({ prefix: 'squid', label: 'Squid sections', items, current: live.section, onPick: id => { live.section = id; } });
    ctx.layout = layout;
    ctx.touched = editor.touched(ctx);
    ctx.sync = () => { editor.markErrors(ctx.inputs, canEdit); layout.markErrors(); };

    const notes = () => editor.notes(data);
    const head = (iconName, title, subtitle, end = null) => cardHead({ iconName, title, subtitle, end });
    layout.panel('status', head('diagram-3', 'Status', t('The service and how a request passes through it'),
      badge(data.service.running ? t('Running') : t('Stopped'), data.service.running ? 'success' : 'danger')), statusPanel(ctx, found));
    layout.panel('access', head('shield-check', 'Access', t('Who may use the proxy and what it refuses')), h('div', { className: 'vstack gap-3' }, ...notes(), accessPanel(ctx)));
    layout.panel('clients', head('people', 'Clients', t('Devices that have used the proxy')), clientsPanel(ctx));
    layout.panel('settings', head('gear', 'Settings', t('Saved together with the other changes'), rollbackBadge(30)),
      h('div', { className: 'vstack gap-3' }, ...notes(), settingsPanel(ctx, { halfSet: found.some(f => f.key === 'halfset') })));
    layout.panel('advanced', head('journal-text', 'Advanced', mono(data.conf_path || '/etc/squid/squid.conf'), rollbackBadge(30)),
      h('div', { className: 'vstack gap-3' }, ...notes(), advancedPanel(ctx)));

    ctx.sync();
    shown = ctx;
    return [cards, attention(data, found), h('div', {}, layout.build())];
  },
};
