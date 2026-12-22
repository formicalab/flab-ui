// The side panels of the DHCP page (openItemDrawer in itemdrawer.js): one for an interface pool (every option odhcpd reads for it, in the groups of
// POOL_GROUPS), one for a static lease and one for a network boot entry. Each is given the key of the item in the draft (null: a new one) and works on a copy.
import { h } from '../../core/dom.js';
import { BOOT6_FIELDS, HOST_FIELDS, POOL_FIELDS, POOL_GROUPS } from './schema.js';
import { bootTitle, freeInterfaces, hostTitle, isBlankBoot, isBlankHost, newBoot, newHost, newPoolValues, poolList } from './model.js';
import { BOOT_HELP } from './boot6.js';
import { controlFor } from './fields.js';
import { openItemDrawer } from './itemdrawer.js';
import { t } from '../../core/i18n.js';

// The section name a new item is checked under while its form is open (the real one is made when the form is accepted).
const NEW = '__new';

// A paragraph that says what the form is for.
const intro = text => h('p', { className: 'text-secondary small mb-0' }, text);

// Opens the panel for the pool `section` of the draft (null: a new pool). `onSave({ iface, values })` receives the form when it is accepted.
export function openPoolDrawer({ data, getDraft, canEdit, section, onSave, onClose }) {
  const isNew = section == null;
  const key = isNew ? NEW : section;
  const free = freeInterfaces(data, getDraft());
  const pool = isNew ? null : poolList(data, getDraft()).find(p => p.section === section);
  const form = { iface: isNew ? free[0] : pool.iface, values: isNew ? newPoolValues() : structuredClone(getDraft().pools[section]) };

  return openItemDrawer({
    data, canEdit,
    title: isNew ? t('Add a pool') : t('Settings of pool {name}', { name: pool.iface }),
    subtitle: 'DHCP',
    isNew,
    keyPrefix: `pool:${key}:`,
    trial: () => {
      const d = getDraft();
      return isNew
        ? { ...d, added: [...d.added, { section: NEW, iface: form.iface }], pools: { ...d.pools, [NEW]: form.values } }
        : { ...d, pools: { ...d.pools, [section]: form.values } };
    },
    warnPrefix: () => `${form.iface}: `,
    build: ctx => [
      isNew ? h('div', { className: 'set-field' }, h('label', { className: 'form-label' }, t('Interface')),
        h('select', { className: 'form-select form-select-sm', disabled: !canEdit, onchange: e => { form.iface = e.target.value; ctx.touched(); } },
          free.map(n => h('option', { value: n, selected: n === form.iface }, n))),
        h('div', { className: 'text-secondary small mt-1' }, t('The interface to serve. Its options are then those of the other pools; the pool is a `config dhcp` section named after it.'))) : null,
      intro(isNew ? t('Starts as a server for DHCPv4, DHCPv6 and router advertisements; only the options that differ from the default are written.') : t('The dhcp section "{section}" of /etc/config/dhcp.', { section })),
      ...POOL_GROUPS.map(g => h('section', { className: 'vstack gap-3' },
        h('div', {}, h('div', { className: 'subheader' }, t(g.title)), h('p', { className: 'text-secondary small mb-0 mt-1' }, t(g.legend))),
        ...POOL_FIELDS.filter(f => f.group === g.id).map(f => controlFor(ctx, f, `pool:${key}:${f.key}`, form.values)))),
    ],
    onSave: () => onSave({ iface: form.iface, values: form.values }),
    onClose,
  });
}

// Opens the panel for the static lease `rowKey` of the draft (null: a new one, starting from `prefill`, the values of a client made static). `onSave(values)`
// receives the form when it is accepted.
export function openHostDrawer({ data, getDraft, canEdit, rowKey, prefill = null, onSave, onClose }) {
  const isNew = rowKey == null;
  const key = isNew ? NEW : rowKey;
  const form = { values: structuredClone(isNew ? prefill ?? newHost({ hosts: [], next: 0 }).values : getDraft().hosts.find(r => r.key === rowKey).values) };

  return openItemDrawer({
    data, canEdit,
    title: isNew ? t('Add a static lease') : t('Static lease {name}', { name: hostTitle(form.values) }),
    subtitle: 'DHCP',
    isNew,
    keyPrefix: `host:${key}:`,
    trial: () => {
      const d = getDraft();
      const row = { key, section: null, removed: false, values: form.values };
      return { ...d, hosts: isNew ? [...d.hosts, row] : d.hosts.map(r => (r.key === rowKey ? { ...r, values: form.values } : r)) };
    },
    warnPrefix: () => `${t('Static lease {name}', { name: hostTitle(form.values) })}: `,
    blank: () => isNew && isBlankHost({ section: null, values: form.values }),
    build: ctx => [
      intro(t('A name, and a MAC address or a DUID, identify the client; several of either go in the same box, separated by spaces. The IPv4 address "ignore" makes odhcpd ignore the client. With only a name and a MAC the address stays dynamic.')),
      ...HOST_FIELDS.map(f => controlFor(ctx, f, `host:${key}:${f.key}`, form.values)),
    ],
    onSave: () => onSave(form.values),
    onClose,
  });
}

// Opens the panel for the network boot entry `rowKey` of the draft (null: a new one). `onSave(values)` receives the form when it is accepted.
export function openBootDrawer({ data, getDraft, canEdit, rowKey, onSave, onClose }) {
  const isNew = rowKey == null;
  const key = isNew ? NEW : rowKey;
  const form = { values: structuredClone(isNew ? newBoot({ boot6: [], nextBoot: 0 }).values : getDraft().boot6.find(r => r.key === rowKey).values) };

  return openItemDrawer({
    data, canEdit,
    title: isNew ? t('Add a network boot entry') : t('Network boot {name}', { name: bootTitle(form.values) }),
    subtitle: 'DHCP',
    isNew,
    keyPrefix: `boot6:${key}:`,
    trial: () => {
      const d = getDraft();
      const row = { key, section: null, removed: false, values: form.values };
      return { ...d, boot6: isNew ? [...d.boot6, row] : d.boot6.map(r => (r.key === rowKey ? { ...r, values: form.values } : r)) };
    },
    warnPrefix: () => `${t('Network boot {name}', { name: bootTitle(form.values) })}: `,
    blank: () => isNew && isBlankBoot({ section: null, values: form.values }),
    build: ctx => [
      intro(t(BOOT_HELP)),
      ...BOOT6_FIELDS.map(f => controlFor(ctx, f, `boot6:${key}:${f.key}`, form.values)),
    ],
    onSave: () => onSave(form.values),
    onClose,
  });
}
