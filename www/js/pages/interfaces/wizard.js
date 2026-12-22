// The "New network" wizard of the Devices and Interfaces page: a side drawer (core/drawer.js) in three steps and a last page.
//   1  Where does it connect?    an existing device, a new VLAN device or a new bridge
//   2  How does it get its address?   the protocol cards
//   3  Details and name          the name, the address (a free private /24 is suggested), the PPPoE login, ...
// The wizard does not touch the draft while the user is choosing: each step shows what the draft WOULD be (wizardmodel.js previewChoice runs the model's
// own validation on a copy) and Finish applies the choice to the real draft once (applyChoice). Nothing is saved: the page's review banner and
// "Save and apply" do that. The last page lists what the flow does not do, with links to the pages that do.
import { h } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { badge, button, muted } from '../../core/ui.js';
import { note, warningNotes } from '../../core/forms.js';
import { openDrawer } from '../../core/drawer.js';
import { portOwners } from './model.js';
import { DEVICE_NAME_MAX, interfaceNameMax, suggestSubnet } from './panelmodel.js';
import {
  WHERE, applyChoice, bridgePortChoices, chooseVid, chooseVlanBase, defaultChoice, deviceNameOf, existingDevices, nameFor, notDone, previewChoice, stepErrors, summaryLines,
  vlanBases,
} from './wizardmodel.js';
import { optionList, protoCards, section, choiceButton, choiceGrid, fieldRows } from './panelparts.js';
import { portList, portRow } from './controls.js';
import { t, tn } from '../../core/i18n.js';

// How many wizards are open: the page must not replace its draft (a poll redraw) while one is, because the wizard adds to the draft it was opened on.
let openCount = 0;

// Whether a wizard is open (the board keeps its polling paused meanwhile).
export const wizardOpen = () => openCount > 0;

// The names of the three steps, for the header.
const STEPS = ['Where does it connect?', 'How does it get its address?', 'Details and name'];

// Opens the wizard on the editing context `ctx` and calls `onDone({ iface, device })` with the draft ids it added when the user finishes; the last page then offers a
// button that calls `onOpen(ids)` (the page shows the new interface in the drawer, which replaces the wizard's). A context may offer
// `current()` returning the page's latest context (the page redraws on every poll and makes a new one); without it `ctx` is used as it is.
export function openWizard(ctx, onDone, onOpen) {
  const cur = () => (typeof ctx.current === 'function' ? ctx.current() : ctx);
  openCount++;
  const glyph = icon('diagram-3', 20);
  if (!ctx.canEdit) {
    const close = button(t('Close'), 'x-lg', () => drawer.close());
    const drawer = openDrawer({ title: t('New network'), icon: glyph, body: note('warn', t('This login is not allowed to change the configuration, so a network cannot be added.')), footer: [close], onClose: () => { openCount--; } });
    return;
  }

  const choice = defaultChoice(cur().base, cur().draft);
  let step = 1;
  let finished = null;
  // The inputs of the current page by name (`part:field`), so the errors can mark them; the nodes the light refresh updates; the last preview.
  let inputs = {}, problemsBox = null, summaryBox = null, nextBtn = null, preview = null;
  const drawer = openDrawer({ title: t('New network'), subtitle: t('Add a network to the draft; nothing is saved until you press "Save and apply".'), icon: glyph, body: h('div', {}), footer: [],
    onClose: () => { openCount--; } });

  // Recomputes the interface's name from what was chosen, unless the user typed one.
  const autoName = () => { if (!choice.nameChosen) choice.name = nameFor(cur().base, cur().draft, choice); };

  // A labeled field: the control, its label and a hint.
  const field = (label, control, hint, wide = false) => h('div', { className: `set-field${wide ? ' wide' : ''}` }, h('label', { className: 'form-label' }, label), control, hint ? h('div', { className: 'text-secondary small set-hint' }, hint) : null);
  // A text box bound to `read()`/`write(value)`, registered under `key` so errors can mark it.
  const textBox = (key, read, write, attrs = {}) => {
    const input = h('input', { className: 'form-control form-control-sm', value: read(), spellcheck: false, autocomplete: 'off', oninput: e => { write(e.target.value); refresh(); }, ...attrs });
    inputs[key] = input;
    return input;
  };

  //#region Pages

  // The three ways to connect, as cards, one under the other in the drawer.
  const whereCards = () => choiceGrid(WHERE.map(w => {
    const on = choice.where === w.id;
    const b = choiceButton(on, false, () => { choice.where = w.id; autoName(); render(); },
      h('div', { className: 'd-flex flex-wrap align-items-center gap-1 column-gap-2' }, h('strong', {}, t(w.title)), on ? badge(t('selected'), 'info') : null), h('div', { className: 'text-secondary small' }, t(w.blurb)));
    b.dataset.where = w.id;
    return b;
  }), undefined, 'col-12');

  // The form of the chosen way of step 1.
  function whereForm() {
    const { base, draft } = cur();
    if (choice.where === 'device') {
      const { free, hidden } = existingDevices(base, draft);
      return [
        free.length ? optionList({ name: 'np-w-dev', items: free, value: choice.device, onPick: v => { choice.device = v; autoName(); render(); } }) : muted(t('Every device already carries an interface. Make a new VLAN device or a new bridge.')),
        hidden ? muted(tn('{n} more device already carry an interface and is not listed: an interface sits on one device only.', '{n} more devices already carry an interface and are not listed: an interface sits on one device only.', hidden)) : null,
      ];
    }
    if (choice.where === 'vlan') {
      const bases = vlanBases(base, draft);
      const idBox = textBox('device:vid', () => choice.vid, v => { chooseVid(choice, v); autoName(); nameBox.value = choice.vlanName; }, { type: 'number', min: 1, max: 4094, step: 1, inputMode: 'numeric', placeholder: t('1 to 4094') });
      const nameBox = textBox('device:name', () => choice.vlanName, v => { choice.vlanName = v; autoName(); }, { placeholder: 'eth1.200' });
      return [
        h('p', { className: 'small mb-0' }, h('strong', {}, t('Base device')), muted(t(': the port or bridge whose frames carry the tag.'))),
        optionList({ name: 'np-w-base', items: bases, value: choice.vlanBase, onPick: v => { chooseVlanBase(base, draft, choice, v); autoName(); render(); } }),
        fieldRows([field(t('VLAN ID'), idBox, t('The VLAN number, 1 to 4094. The switch or the provider on the other end must use the same.')),
          field(t('Device name'), nameBox, t('Usually base.id. At most {max} characters.', { max: DEVICE_NAME_MAX }))]),
      ];
    }
    const owners = portOwners(base, draft);
    const nameBox = textBox('device:name', () => choice.bridgeName, v => { choice.bridgeName = v; autoName(); }, { placeholder: 'br-guest' });
    const grid = portList(bridgePortChoices(base, draft, choice).map(p => {
      const in_ = (owners.get(p.name) ?? []).map(b => b.name.trim()).filter(Boolean);
      return portRow({ name: p.name, label: p.label, up: p.up, checked: choice.ports.includes(p.name),
        onchange: e => { choice.ports = e.target.checked ? [...choice.ports, p.name] : choice.ports.filter(x => x !== p.name); render(); } },
      in_.length ? badge(t('in {bridges}', { bridges: in_.join(', ') }), 'info', 'Ticking it here moves it out of that bridge') : null);
    }));
    inputs['device:ports'] = grid;
    return [
      fieldRows([field(t('Bridge name'), nameBox, t('Usually br-<something>. At most {max} characters.', { max: DEVICE_NAME_MAX }))]),
      h('p', { className: 'small mb-0' }, h('strong', {}, t('Ports')), muted(t(': the network devices to join. A port can be in one bridge only; one that is in another bridge moves out of it. Wi-Fi networks join later, from the Wi-Fi radios page.'))),
      grid, h('div', { className: 'invalid-feedback' }, t('Choose the ports of the bridge.')),
    ];
  }

  // The page of step 3 holds the details of the protocol.
  function detailsForm() {
    const max = interfaceNameMax(choice.proto);
    const nameHint = choice.proto === 'pppoe'
      ? t('Letters, digits and underscores. For PPPoE the session device is called pppoe-<name>, and the kernel limits a device name to {limit} characters, so use at most {max}.', { limit: DEVICE_NAME_MAX, max })
      : t('Letters, digits and underscores. This is the name the firewall and the DHCP server use for the network.');
    const fields = [field(t('Network name'), textBox('iface:name', () => choice.name, v => { choice.name = v; choice.nameChosen = true; }, { placeholder: 'guest' }), nameHint)];
    if (choice.proto === 'static') {
      const suggestion = suggestSubnet(cur().base, cur().draft);
      const addr = textBox('iface:ipaddr', () => choice.address, v => { choice.address = v; }, { placeholder: '192.168.10.1/24' });
      const use = button(t('Use the suggestion'), null, () => { choice.address = suggestion?.address ?? ''; addr.value = choice.address; refresh(); }, 'btn-outline-secondary', { disabled: !suggestion });
      fields.push(field(t('Address of the router, with prefix length'), addr,
        suggestion ? t('{network} overlaps none of your networks, so {address} is suggested. Clients get addresses from the DHCP server you set up on the DHCP page.', { network: suggestion.network, address: suggestion.address }) : t('Every private /24 range is taken; type the address yourself.')),
      field(t('Gateway (optional)'), textBox('iface:gateway', () => choice.gateway, v => { choice.gateway = v; }, { placeholder: t('none') }),
        t('Leave it empty for a network the router serves. A gateway makes this interface the one the default route goes out of.')));
      fields.push(h('div', {}, use));
    } else if (choice.proto === 'pppoe') {
      const pw = h('input', { className: 'form-control form-control-sm', type: 'password', value: choice.password, placeholder: t('not set'), spellcheck: false, autocomplete: 'new-password', oninput: e => { choice.password = e.target.value; refresh(); } });
      const reveal = button(null, 'eye', () => { const show = pw.type === 'password'; pw.type = show ? 'text' : 'password'; reveal.replaceChildren(icon(show ? 'eye-slash' : 'eye')); },
        'btn-outline-secondary', { title: t('Show or hide what you typed'), ariaLabel: t('Show or hide what you typed') });
      fields.push(field(t('PAP/CHAP username'), textBox('iface:username', () => choice.username, v => { choice.username = v; }), t('The user name of the PPPoE account your provider gave you.')),
        field(t('PAP/CHAP password'), h('div', { className: 'set-row input-group input-group-sm' }, pw, reveal), t('Stored in the file but never shown again: the page only ever says whether one is stored.')));
    }
    const lead = { static: t('The address you give the router on this network.'), dhcp: t('Nothing else to fill in: the address, gateway and DNS come from the DHCP server.'),
      dhcpv6: t('Nothing else to fill in: the provider hands out the address and the prefix.'), pppoe: t('The login of your provider.'), none: t('Nothing else to fill in: netifd leaves the interface alone.') }[choice.proto];
    return [muted(lead), fieldRows(fields)];
  }

  // The page after Finish: what was added, and what the flow did not do.
  function donePage() {
    const closeOnClick = a => { a.addEventListener('click', () => drawer.close()); return a; };
    return h('div', { className: 'vstack gap-3' },
      note('ok', t('The network is in the draft. Nothing is saved yet.')),
      section(null, t('Added to the draft'), t('Review it in the banner at the top of the page; "Save and apply" writes it to the router with an automatic rollback if the router stops answering.'),
        h('ul', { className: 'mb-0 ps-3' }, finished.lines.map(line => h('li', { className: 'mb-1' }, line)))),
      section(null, t('What this did not do'), t('The wizard only edits the network configuration. These are separate, and each has a page:'),
        h('ul', { className: 'mb-0 ps-3' }, notDone(finished.proto).map(n => h('li', { className: 'mb-1' }, n.text, ' ', closeOnClick(h('a', { href: n.href }, n.link)))))));
  }

  //#endregion

  // Updates what changes while the user types: the problems, the summary, the Next button and the marks on the inputs.
  function refresh() {
    const { base, draft } = cur();
    preview = previewChoice(base, draft, choice);
    const errors = stepErrors(preview, step);
    for (const el of Object.values(inputs)) el?.classList.remove('is-invalid');
    for (const e of errors) inputs[`${e.part}:${e.field}`]?.classList.add('is-invalid');
    if (problemsBox) {
      problemsBox.replaceChildren(...errors.map(e => note(step === 3 ? 'bad' : 'warn', e.text)), ...(step === 1 || step === 3 ? warningNotes(preview.warnings) : []));
      problemsBox.hidden = !problemsBox.childNodes.length;
    }
    if (summaryBox) summaryBox.replaceChildren(...summaryLines(choice).map(line => h('li', { className: 'mb-1' }, line)));
    if (nextBtn) nextBtn.disabled = errors.length > 0;
  }

  // Draws the page of the current step, with its buttons.
  function render() {
    inputs = {};
    problemsBox = h('div', { className: 'set-notes np-problems vstack gap-2', hidden: true });
    summaryBox = null;
    nextBtn = null;
    if (finished) {
      drawer.setTitle(t('New network'), t('In the draft; nothing is saved yet.'));
      drawer.setBody(donePage());
      drawer.setFooter([button(t('Close'), 'x-lg', () => drawer.close()),
        button(t('Open {name}', { name: finished.name }), 'gear', () => { if (onOpen) onOpen(finished.ids); else drawer.close(); }, 'btn-primary', { title: t('Opens the new interface in the side panel') })]);
      return;
    }
    // Tabler's steps: the current step is active, the ones before it are shown as done.
    const stepper = h('div', { className: 'np-steps steps' }, STEPS.map((step_, i) => h('span', { className: `step-item${i + 1 === step ? ' active' : ''}` }, t(step_))));
    let page;
    if (step === 1) {
      page = section(null, t(STEPS[0]), t('A network is an interface (a "logical network") that sits on one device. Choose the device it will sit on: one that exists, or a new VLAN device or bridge made now.'), whereCards(), ...whereForm());
    } else if (step === 2) {
      page = section(null, t(STEPS[1]), t('The protocol is what the interface speaks on its device.'),
        protoCards({ current: choice.proto, cols: 'col-12', onPick: p => { choice.proto = p; autoName(); render(); } }));
    } else {
      summaryBox = h('ul', { className: 'mb-0 ps-3' });
      const name = choice.name.trim(), device = deviceNameOf(choice);
      const where = name
        ? (device ? t('The network {name} will sit on {device}.', { name, device }) : t('The network {name} will sit on the device you chose.', { name }))
        : (device ? t('The network you are adding will sit on {device}.', { device }) : t('The network you are adding will sit on the device you chose.'));
      page = section(null, t(STEPS[2]), where,
        ...detailsForm(), h('div', { className: 'card card-sm card-dashed' }, h('div', { className: 'card-body p-2' }, h('h4', { className: 'mb-2' }, t('What Finish adds to the draft')), summaryBox)));
    }
    const back = button(t('Back'), null, () => { step--; render(); }, 'btn-outline-secondary', { disabled: step === 1 });
    nextBtn = step === 3 ? button(t('Finish'), 'check2', finish, 'btn-primary') : button(t('Next'), 'arrow-right', () => { step++; render(); }, 'btn-primary');
    drawer.setBody(h('div', { className: 'vstack gap-3' }, stepper, page, problemsBox));
    drawer.setFooter([button(t('Cancel'), 'x-lg', () => drawer.close()), step > 1 ? back : null, nextBtn].filter(Boolean));
    refresh();
  }

  // Adds the network to the draft the page holds now, tells the page, and shows the last page.
  function finish() {
    const c = cur();
    if (previewChoice(c.base, c.draft, choice).errors.length) { refresh(); return; }
    const ids = applyChoice(c.base, c.draft, choice);
    finished = { ids, lines: summaryLines(choice), proto: choice.proto, name: choice.name.trim() };
    choice.password = '';
    c.touched();
    c.redraw();
    render();
    onDone?.(ids);
  }

  render();
}
