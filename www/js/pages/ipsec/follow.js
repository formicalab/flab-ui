// "Follow a packet": for an address the user types, the kernel says where it would go (flab.routing lookup) and this
// draws the way it takes through the VPN, or says that it does not use it.
import { h } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { alert, button, cardHead } from '../../core/ui.js';
import { formatAddress, parseAddress, parseCidr } from '../../core/ip.js';
import { leg, stop } from '../../core/path.js';
import { connTitle, encName, kexName } from './names.js';
import { pathTo } from './reach.js';

// Addresses to try: one inside the first network of each destination, and one on the Internet.
function examples(data) {
  const inside = data.sites.map(site => {
    const net = site.prefixes.map(p => parseCidr(p.prefix)).find(c => c && c.prefix > 0 && c.prefix < c.size - 1);
    return net ? [formatAddress(net.family, net.network + 4n), t('behind {names}', { names: site.conns.map(connTitle).join(', ') })] : null;
  }).filter(Boolean);
  return [...inside, ['1.1.1.1', t('on the Internet')]];
}

// The stops of a path joined by legs in `color` (`opts` go to each leg); a column on narrow screens.
const strip = (nodes, color, opts) => h('div', { className: 'rt-path ipsec-path d-flex flex-column flex-md-row align-items-center align-items-md-start gap-3 gap-md-2' },
  nodes.flatMap((node, i) => (i ? [leg(color, opts), node] : [node])));

// The explanation under a path, a paragraph per text; empty ones are skipped.
const lines = (...texts) => h('div', { className: 'vstack gap-1 text-secondary' }, texts.filter(Boolean).map(text => h('p', { className: 'mb-0' }, text)));

// The way through a tunnel.
function throughTunnel(path, data) {
  const { conn, child, sa, others } = path;
  const ike = conn.ike;
  const gateway = ike?.remote_host ?? conn.config.remote_addrs[0] ?? '?';
  const wan = sa.iface?.tunlink ?? '–';
  const cipher = encName(sa.encr, sa.keysize);
  const natt = sa.encap || ike?.nat;
  return [
    strip([
      stop('laptop', t('Your network'), t('a device behind this router'), 'secondary'),
      stop('router', t('This router'), path.network ? t('route {prefix}', { prefix: path.network }) : null),
      stop('building-tunnel', path.dev, [sa.iface?.zone ? t('zone {zone}', { zone: sa.iface.zone }) : null, connTitle(conn)].filter(Boolean).join(' · ')),
      stop('lock', t('Encrypted'), `${cipher} · SPI ${sa.spi_out}`, 'success'),
      stop('globe2', t('Internet'), t('from {address} via {wan}', { address: ike?.local_host ?? '?', wan }), 'secondary'),
      stop('cloud', t('Remote gateway'), gateway),
      stop('hdd-network', path.dst, path.network ?? null, 'success'),
    ], 'success'),
    lines(
      t('{dst} is reached through {name}. The router encrypts the packet with {cipher} and sends it to {gateway} inside {wrapper} packets; on the Internet nobody can read it.', { dst: path.dst, name: connTitle(conn), cipher, gateway, wrapper: natt ? 'UDP 4500' : 'ESP' }),
      others.length ? t('These networks can also go over {names}: the router spreads connections over all of them.', { names: others.map(connTitle).join(', ') }) : null,
      t('Data keys of this tunnel: {kex}.', { kex: kexName(sa.ke ?? sa.ke_configured, sa.ke ? sa.ake : sa.ake_configured) }),
    ),
    h('div', {}, button(t('Show {name}', { name: connTitle(conn) }), 'chevron-right', () => data.open(conn), 'btn-outline-primary', { title: t('Tunnel {child}', { child: child.name }) })),
  ];
}

// The result of a lookup, drawn.
function result(data) {
  const path = pathTo(data.lookup, data.connections);
  if (!path) return null;
  if (path.kind === 'error') return alert('danger', 'x-circle', null, path.error ? t(path.error) : t('No answer from the router.'));
  if (path.kind === 'local') return alert('info', 'info-circle', null, t('{dst} belongs to this router or its local link.', { dst: path.dst }));
  if (path.kind === 'none') return alert('danger', 'x-circle', null, t('{dst} cannot be reached: no route leads there.', { dst: path.dst }));
  if (path.kind === 'tunnel') return throughTunnel(path, data);
  if (path.kind === 'broken') {
    return [
      strip([stop('laptop', t('Your network'), null, 'secondary'), stop('router', t('This router'), path.network), stop('building-tunnel', path.dev, t('no tunnel installed'), 'danger'), stop('x-circle', path.dst, t('dropped'), 'danger')], 'danger', { dead: true }),
      lines(t('{dst} is routed into {dev}, but no tunnel is installed on it, so the packet is dropped.', { dst: path.dst, dev: path.dev })),
    ];
  }
  return [
    strip([stop('laptop', t('Your network'), null, 'secondary'), stop('router', t('This router'), path.network), stop('ethernet', path.dev, path.via ? t('via {gateway}', { gateway: path.via }) : null), stop('globe2', path.dst, t('not through the VPN'), 'secondary')], 'secondary'),
    lines(t('{dst} does not use the VPN: it leaves through {dev} and IPsec does not encrypt it.', { dst: path.dst, dev: path.dev })),
  ];
}

// The card: a form (kept across the redraws in `state`), the examples and the drawn path of the last answer.
export function followCard(data, state, ask) {
  const input = h('input', {
    className: 'form-control font-monospace', value: state.input, placeholder: '10.0.0.4', spellcheck: false, ariaLabel: t('Address to follow'),
    oninput: e => { state.input = e.target.value; },
  });
  const error = state.inputError ? h('div', { className: 'invalid-feedback d-block' }, state.inputError) : null;
  const submit = value => {
    const address = value.trim();
    state.input = address;
    state.inputError = parseAddress(address) ? null : t('Type an IPv4 or IPv6 address.');
    ask(state.inputError ? null : address);
  };
  return h('div', { className: 'card ipsec-follow' },
    cardHead({ iconName: 'signpost-split', title: t('Follow a packet'), subtitle: t('Where would traffic to an address go, and would it be encrypted?') }),
    h('div', { className: 'card-body vstack gap-4' },
      h('form', { onsubmit: e => { e.preventDefault(); submit(input.value); }, noValidate: true },
        h('div', { className: 'input-group' }, input, h('button', { type: 'submit', className: 'btn btn-primary' }, t('Follow'))),
        error,
        h('div', { className: 'd-flex flex-wrap align-items-center gap-2 mt-2 small' }, h('span', { className: 'text-secondary' }, t('Try:')),
          examples(data).map(([address, what]) => h('button', { type: 'button', className: 'btn btn-sm btn-link text-reset text-decoration-none px-1 ipsec-example', onclick: () => submit(address) }, h('span', { className: 'font-monospace text-primary' }, address), h('span', { className: 'ms-1' }, what))))),
      state.query && !data.lookup ? h('div', { className: 'text-secondary' }, t('No answer from the router.')) : result(data)));
}
