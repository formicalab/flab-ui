// The side panels (core/drawer.js, the drawer the other editing pages use) of the WireGuard page: one adds an interface or edits the settings of one, one
// adds a peer or edits one. Each works on a copy of the values and validates as the user types, with the same rules as the page (model.js problems, run on the
// draft as it would be with the form accepted); "Add to the changes" puts it into the draft, and the review in the bell saves everything at once.
// (The panel that adds a client is in client.js.)
import { h } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { openDrawer } from '../../core/drawer.js';
import { button } from '../../core/ui.js';
import { note, warningNotes } from '../../core/forms.js';
import { t } from '../../core/i18n.js';
import { generateKeyPair } from './keys.js';
import { addInterface, addPeer, ifaceList, overlapStart, peerLabel, peerList, peerTitle, problems } from './model.js';
import { interfaceControls, peerControls } from './edit.js';

// The ids a new interface and a new peer are checked under while their form is open (the real ones are made when the form is accepted).
const NEW = '__new';

// A paragraph that says what the form is for.
const intro = text => h('p', { className: 'text-secondary mb-0' }, text);

// Opens a panel for one item. Options: `title`, `subtitle`, `isNew`; `keyPrefix` (the start of the control names of this item in problems(), `if:wg0:`);
// `trial()` (the draft with the form applied, for problems()); `keepWarning(text)` (whether a warning is about this item); `build(ctx)` (the nodes of
// the body; `ctx` is { canEdit, inputs, touched, redraw }); `onSave()` (accepts the form) and `onClose()`. Returns { drawer, ctx }.
function openFormDrawer({ data, canEdit, title, subtitle, isNew, keyPrefix, trial, keepWarning, build, onSave, onClose }) {
  const inputs = {};
  let touchedOnce = false;

  const errorsBox = h('div', { className: 'set-notes vstack gap-1' });
  const save = button(isNew ? 'Add to the changes' : 'Update the changes', 'check2', () => { onSave(); drawer.close(); }, 'btn-primary');
  const cancel = button('Cancel', 'x-lg', () => drawer.close());

  // Checks the form: the errors block the button, and show with the marked inputs once the user has started typing; the warnings always show.
  function validate() {
    const found = problems(data, trial());
    const warnings = found.warnings.filter(keepWarning);
    // An error that names this item as the other party (two interfaces with one port) belongs to this form too.
    const errors = found.errors.filter(e => e.key.startsWith(keyPrefix) || e.also?.startsWith(keyPrefix));
    save.disabled = !canEdit || errors.length > 0;
    for (const el of Object.values(inputs).flat()) el?.classList.remove('is-invalid');
    errorsBox.replaceChildren(...(touchedOnce ? errors.map(e => note('bad', e.text)) : []), ...warningNotes(warnings));
    if (touchedOnce) {
      for (const e of errors) {
        const el = inputs[e.key.startsWith(keyPrefix) ? e.key : e.also];
        (Array.isArray(el) ? el[e.index] : el)?.classList.add('is-invalid');
      }
    }
  }
  // Called after every edit: from then on the problems are shown, and the form is revalidated.
  const touched = () => { touchedOnce = true; validate(); };
  const ctx = { canEdit, inputs, touched, redraw: () => render() };

  // Draws the body again (a list changed its rows, a key was generated), then checks it.
  function render() {
    for (const k of Object.keys(inputs)) delete inputs[k];
    drawer.setBody(h('div', { className: 'vstack gap-3' }, build(ctx)));
    validate();
  }

  const drawer = openDrawer({ title, subtitle, icon: icon('gear', 20), body: h('div', {}), footer: [errorsBox, cancel, save], guard: true, onClose: () => onClose?.() });
  // The messages take a row of their own above the buttons.
  errorsBox.style.flex = '1 0 100%';
  render();
  return { drawer, ctx };
}

// Opens the panel for the interface `id` of the draft (null: a new interface). `onSave({ name, values })` receives the form when it is accepted.
export function openInterfaceDrawer({ data, getDraft, canEdit, id, onSave, onClose }) {
  const isNew = id == null;
  const key = isNew ? NEW : id;
  const form = { name: '', values: null };
  if (isNew) {
    // A new interface starts the way addInterface makes it (the first free name and port, an empty address row); its key is made in the browser.
    const scratch = structuredClone(getDraft());
    const made = addInterface(data, scratch);
    form.name = scratch.added.find(a => a.id === made).name;
    form.values = scratch.interfaces[made].values;
  } else form.values = structuredClone(getDraft().interfaces[id].values);
  const item = isNew ? { id: NEW, name: '', data: null, isNew: true, editable: true, removed: false } : ifaceList(data, getDraft()).find(i => i.id === id);
  const title = () => (isNew ? form.name.trim() : item.name) || t('New interface');

  const { drawer, ctx } = openFormDrawer({
    data, canEdit,
    title: isNew ? 'Add a WireGuard interface' : t('Settings of {name}', { name: item.name }),
    subtitle: 'WireGuard',
    isNew,
    keyPrefix: `if:${key}:`,
    trial: () => {
      const d = getDraft();
      return isNew
        ? { ...d, added: [...d.added, { id: NEW, name: form.name }], interfaces: { ...d.interfaces, [NEW]: { values: form.values, peers: {}, added: [], removed: {} } } }
        : { ...d, interfaces: { ...d.interfaces, [id]: { ...d.interfaces[id], values: form.values } } };
    },
    // The warnings that start with the interface's name are about it, except those about one of its peers.
    keepWarning: w => w.startsWith(title()) && !w.startsWith(peerTitle(title(), '')),
    build: c => [
      intro(isNew
        ? t('A new interface gets a key made in this browser. Give it an address and a port, add its peers after it is saved, and put it in a firewall zone on the Firewall page afterwards.')
        : t('The network section "{id}" of /etc/config/network.', { id })),
      ...interfaceControls(c, item, form, `if:${key}`),
    ],
    onSave: () => onSave({ name: form.name.trim(), values: form.values }),
    onClose,
  });
  if (isNew) {
    generateKeyPair().then(pair => {
      if (!drawer.isOpen()) return;
      form.values.private_key = pair.privateKey;
      ctx.touched();
      ctx.redraw();
    }).catch(() => { /* the form says that a key must be pasted */ });
  }
  return drawer;
}

// Opens the panel for the peer `peerId` of interface `ifId` of the draft (peerId null: a new peer that starts from `seed`, values over the defaults).
// `onSave(values)` receives the form when it is accepted.
export function openPeerDrawer({ data, getDraft, canEdit, ifId, peerId, seed = {}, onSave, onClose }) {
  const isNew = peerId == null;
  const key = isNew ? NEW : peerId;
  const first = getDraft();
  const item = ifaceList(data, first).find(i => i.id === ifId);
  const pe = isNew ? null : peerList(item, first).find(p => p.id === peerId);
  let values;
  if (isNew) {
    // A new peer starts the way addPeer makes it: every option at its default, over which the seed is laid.
    const scratch = structuredClone(first);
    values = scratch.interfaces[ifId].peers[addPeer(scratch, ifId, seed)];
  } else values = structuredClone(first.interfaces[ifId].peers[peerId]);
  const label = () => peerLabel(values, pe?.p?.public_key ?? '');
  const owner = () => item.name.trim() || t('New interface');
  // The labels of the other peers, for the warnings about overlaps with them.
  const others = () => {
    const d = getDraft().interfaces[ifId];
    return peerList(item, getDraft()).filter(p => p.id !== peerId && !p.removed && d.peers[p.id]).map(p => peerLabel(d.peers[p.id], p.p?.public_key ?? ''));
  };

  return openFormDrawer({
    data, canEdit,
    title: isNew ? t('Add a peer to {name}', { name: owner() }) : t('Settings of peer {peer}', { peer: label() }),
    subtitle: `WireGuard · ${owner()}`,
    isNew,
    keyPrefix: `peer:${ifId}:${key}:`,
    trial: () => {
      const d = getDraft();
      const di = d.interfaces[ifId];
      return { ...d, interfaces: { ...d.interfaces, [ifId]: { ...di, peers: { ...di.peers, [key]: values }, added: isNew ? [...di.added, NEW] : di.added } } };
    },
    // The warnings about this peer, and the ones about peers that overlap it.
    keepWarning: w => w.startsWith(`${peerTitle(owner(), label())}: `)
      || others().some(other => w.startsWith(overlapStart(owner(), label(), other)) || w.startsWith(overlapStart(owner(), other, label()))),
    build: c => [
      intro(isNew
        ? t('For a site-to-site link, enter the other router\'s public key, its endpoint and the networks behind it as the allowed IPs. A roaming client such as a phone is easier to set up with Add client.')
        : t('The options of this peer in /etc/config/network. A key box left empty keeps the stored key.')),
      ...peerControls(c, pe, values, `peer:${ifId}:${key}`),
    ],
    onSave: () => onSave(values),
    onClose,
  }).drawer;
}
