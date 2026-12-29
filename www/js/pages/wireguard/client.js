// "Add client": the side panel that sets up a client (a phone, a laptop) for an interface. It makes the client's key pair in the browser,
// adds the client as a peer of the interface in the form (its public key and the next free tunnel address; nothing is saved until
// "Save and apply"), and shows the client's WireGuard configuration once, as a QR code (for the WireGuard app of a phone) and as text with
// copy and download buttons. The client's private key exists only in this panel: the router never receives it. The panel is closed
// (and its contents dropped) when the route changes, like every drawer.
import { h } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { copyButton } from '../../core/clipboard.js';
import { saveFile } from '../../core/download.js';
import { openDrawer } from '../../core/drawer.js';
import { button, muted } from '../../core/ui.js';
import { qrBox } from '../../core/qr.js';
import { note } from '../../core/forms.js';
import { t } from '../../core/i18n.js';
import { addPeer, clientAllowedIps, clientConfig, clientFileName, clientPlan, endpointText, ownAddress } from './model.js';
import { generateKeyPair, generatePresharedKey } from './keys.js';
import { isHostname } from './addr.js';
import { parseAddress } from '../../core/ip.js';

// A row of the form: a label, a control and an optional hint.
const row = (label, control, hint) => h('div', { className: 'set-field' }, h('label', { className: 'form-label' }, t(label)), control, hint ? h('div', { className: 'text-secondary set-hint' }, t(hint)) : null);

// The QR code of `text` in a bordered box (Tabler utilities). The square is as large as the panel allows, up to 340 px; the box keeps its size while the
// encoder loads, so the panel does not jump.
function qr(text, label) {
  const size = Math.min(340, Math.max(200, document.documentElement.clientWidth - 120));
  const box = qrBox(text, muted('The configuration is too long for a QR code.'), { ecc: 'L', label, size });
  box.classList.add('d-flex', 'border', 'rounded', 'overflow-hidden');
  box.style.minWidth = box.style.minHeight = `${size}px`;
  return box;
}

// Opens the panel for the interface `item` of ifaceList(). `ctx` is the page's context (data, draft, touched, redraw); `onClosed()` is
// called when the panel closes, however it was closed. Returns the drawer.
export function openClientDrawer(ctx, item, onClosed) {
  const plan = clientPlan(ctx.data, ctx.draft, item.id);
  const drawer = openDrawer({ title: t('Add a client to {name}', { name: item.name }), subtitle: 'A phone, a laptop or any other WireGuard client', icon: icon('gear', 20), body: h('div', {}), footer: [], guard: true, onClose: () => onClosed?.() });
  // Closes the panel.
  const close = () => drawer.close();

  if (plan.error) {
    drawer.setBody(note('warn', plan.error));
    drawer.setFooter(button('Close', 'x-lg', close));
    return drawer;
  }

  const d = ctx.draft.interfaces[item.id];
  const name = h('input', { className: 'form-control form-control-sm', placeholder: t('My phone'), spellcheck: false, autocomplete: 'off' });
  const host = h('input', { className: 'form-control form-control-sm', value: location.hostname, spellcheck: false, autocomplete: 'off' });
  const port = h('input', { className: 'form-control form-control-sm', value: plan.port, inputMode: 'numeric', autocomplete: 'off' });
  const routes = h('select', { className: 'form-select form-select-sm' },
    h('option', { value: 'tunnel' }, t('Only the tunnel network ({networks})', { networks: plan.tunnels.join(', ') })),
    h('option', { value: 'all' }, t('All its traffic (0.0.0.0/0, ::/0)')),
    h('option', { value: 'custom' }, t('These networks…')));
  const custom = h('input', { className: 'form-control form-control-sm', placeholder: '192.168.1.0/24, 10.8.0.0/24', spellcheck: false, autocomplete: 'off' });
  const customRow = row('Networks', custom);
  customRow.hidden = true;
  routes.onchange = () => { customRow.hidden = routes.value !== 'custom'; };
  const dns = h('input', { className: 'form-control form-control-sm', placeholder: ownAddress(d.values) || '10.8.0.1', spellcheck: false, autocomplete: 'off' });
  const keepalive = h('input', { className: 'form-control form-control-sm', value: '25', inputMode: 'numeric', autocomplete: 'off' });
  const usePsk = h('input', { className: 'form-check-input', type: 'checkbox', checked: true });
  const error = h('div', {});

  const form = h('div', { className: 'vstack gap-3' },
    h('p', { className: 'text-secondary mb-0' }, t('The client gets the address {addresses} in the tunnel. Its keys are made now, in your browser; only its public key goes to the router.', { addresses: plan.addresses.join(` ${t('and')} `) })),
    row('Client name', name, 'A label for the client. It becomes the description of the peer.'),
    row('Router address the client connects to', host, 'The public name or address of this router as the client sees it, not necessarily the one you use now (a dynamic DNS name is a good choice).'),
    row('Router UDP port', port, 'The listen port of the interface; the firewall must allow it from where the client connects.'),
    row('What the client sends through the tunnel', routes, 'The client decides what it routes into the tunnel: only the tunnel network, everything, or the networks you list.'),
    customRow,
    row('DNS server for the client (optional)', dns, 'An address the client asks for names while connected, for example the router\'s tunnel address when it runs a DNS server the tunnel may reach.'),
    row('Keepalive (seconds)', keepalive, 'Keeps the path open through the client\'s NAT. 25 is the usual value; empty turns it off.'),
    h('label', { className: 'form-check set-check' }, usePsk, h('span', {}, t('Use a pre-shared key'), h('div', { className: 'text-secondary set-hint' }, t('An extra shared secret for this client (made now, stored on the router, never shown again here).')))),
    error);

  // Checks the form and returns the settings, or shows the first problem and returns null.
  const read = () => {
    // Shows `text` as the problem and gives up (null).
    const fail = text => { error.replaceChildren(note('bad', text)); return null; };
    if (!name.value.trim()) return fail(t('Give the client a name.'));
    if (/[\r\n]/.test(name.value)) return fail(t('The name must be a single line.'));
    // An IPv6 address may be typed in square brackets.
    const typed = host.value.trim(), address = typed.replace(/^\[(.*)\]$/, '$1');
    if (!typed || (!parseAddress(address) && !isHostname(typed))) return fail(t('Enter the router\'s host name or IP address, without a port.'));
    if (!/^\d+$/.test(port.value.trim()) || +port.value < 1 || +port.value > 65535) return fail(t('The port must be a number from 1 to 65535.'));
    const ka = keepalive.value.trim();
    if (ka && (!/^\d+$/.test(ka) || +ka > 65535)) return fail(t('The keepalive must be a number of seconds, or empty.'));
    const allowed = clientAllowedIps(routes.value, plan.tunnels, custom.value);
    if (allowed.error) return fail(allowed.error);
    if (dns.value.trim() && !/^[A-Za-z0-9.:, _-]+$/.test(dns.value)) return fail(t('The DNS server must be an address or a list of addresses.'));
    return { name: name.value.trim(), host: address, port: port.value.trim(), allowed: allowed.list, dns: dns.value.trim(), keepalive: ka, psk: usePsk.checked };
  };

  // Makes the keys, adds the peer to the draft and shows the configuration for the client.
  const create = async () => {
    const s = read();
    if (!s) return;
    let pair, psk = '';
    try {
      pair = await generateKeyPair();
      if (s.psk) psk = generatePresharedKey();
    } catch (e) {
      error.replaceChildren(note('bad', e.message));
      return;
    }
    addPeer(ctx.draft, item.id, { description: s.name, public_key: pair.publicKey, preshared_key: psk, allowed_ips: [...plan.addresses] });
    ctx.touched();
    ctx.redraw();
    const text = clientConfig({ privateKey: pair.privateKey, addresses: plan.addresses, dns: s.dns, serverKey: plan.serverKey, presharedKey: psk, endpoint: endpointText(s.host, s.port), allowedIps: s.allowed, keepalive: s.keepalive });
    const file = clientFileName(item.name, s.name);
    drawer.setTitle(t('Client {name}', { name: s.name }), t('Added to {name} in the form', { name: item.name }));
    drawer.setBody(h('div', { className: 'vstack gap-3' },
      note('warn', t('This is the only time the client\'s configuration is shown: its private key exists only here and is not stored on the router. Scan the QR code, or copy or download the configuration, now.')),
      note('info', t('The client was added to {name} in the form. It works only after you press "Save and apply".', { name: item.name })),
      h('div', { className: 'd-flex flex-column align-items-center gap-2 text-center' },
        qr(text, t('QR code of the configuration of {name}', { name: s.name })),
        h('div', { className: 'text-secondary' }, t('In the WireGuard app, add a tunnel and scan this QR code.'))),
      h('pre', { className: 'wg-conf font-monospace text-body user-select-all border rounded bg-surface-secondary p-3 mb-0', style: 'white-space: pre-wrap; word-break: break-all' }, text)));
    drawer.setFooter([copyButton(text), button('Download', 'download', () => saveFile(file, text)), button('Close', 'x-lg', close, 'btn-primary')]);
  };

  drawer.setBody(form);
  drawer.setFooter([button('Cancel', 'x-lg', close), button('Create the client', 'key', create, 'btn-primary')]);
  name.focus();
  return drawer;
}
