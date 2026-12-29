// What the Squid page's sections share: the draft being shown, edits to squid.conf and small layout helpers.
import { h } from '../../core/dom.js';
import { redirectSources, zoneOf } from './rules.js';

// Kept across redraws: the pause switch, the section on show, the tester's inputs and what is typed into the add boxes.
export const live = { paused: false, section: 'status', probe: { client: '', url: '' }, add: { address: '', site: '' } };

// The squid.conf and port of the draft, or what the router has.
export const confOf = ctx => ctx.draft?.squid_conf ?? ctx.data.squid_conf ?? '';
export const portOf = ctx => Number(ctx.draft?.http_port || ctx.data.config?.http_port) || 3128;

// Changes the draft of squid.conf and redraws, so the diagram and the editor show it.
export function editConf(ctx, change) {
  if (!ctx.draft || !ctx.canEdit) return;
  ctx.draft.squid_conf = change(ctx.draft.squid_conf);
  ctx.touched();
  ctx.rerender();
}

// The router address a LAN device would use as its proxy.
export function proxyHost(data, parsed) {
  const cidr = redirectSources(parsed)[0];
  return (cidr && zoneOf(data.networks, cidr)?.address) || data.hostname;
}

// Connected clients and the requests squid counted for each, busiest first.
export function clientRows(data) {
  const by = new Map();
  const row = ip => by.get(ip) ?? by.set(ip, { ip, name: data.names?.[ip] ?? '', connections: 0, requests: 0, denied: 0, hits: 0 }).get(ip);
  for (const c of data.stats ?? []) Object.assign(row(c.ip), { requests: c.requests, denied: c.denied, hits: c.hits });
  for (const c of data.active?.clients ?? []) row(c.ip).connections = c.connections;
  return [...by.values()].sort((a, b) => b.connections - a.connections || b.requests - a.requests);
}

export const subsection = (title, ...body) => h('div', { className: 'vstack gap-2 pt-3 border-top' }, h('div', { className: 'subheader mb-0' }, title), ...body);

export const table = (head, rows) => h('div', { className: 'table-responsive' }, h('table', { className: 'table table-sm table-vcenter mb-0' },
  h('thead', {}, h('tr', {}, head.map(([label, cls]) => h('th', { className: cls ?? '' }, label)))),
  h('tbody', {}, rows)));
