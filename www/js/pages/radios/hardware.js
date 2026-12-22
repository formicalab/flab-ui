// What a radio is, as hardware: the chip and driver, the Wi-Fi generation, the widest channel and the spatial streams, MU-MIMO and the like, what roles it can take (access point,
// client, mesh, monitor), how many networks it can run at once and the channels the regulatory domain leaves it. Shown in the Hardware card of the radio's section (section.js);
// the header of the radio's card carries the summary line (hardwareSummary). The data is the flab.radio status: `hardware` (iwinfo and sysfs), `standards`, `antennas`, `channels` and `caps` (iw phy info; a router
// with an older plugin has no `caps`, and the facts that come from it are left out).
import { h } from '../../core/dom.js';
import { badge, datagrid, datagridItem, muted } from '../../core/ui.js';
import { t, tn } from '../../core/i18n.js';
import { chipName } from './parts.js';

// The marketing name of each standard the phy advertises.
const GENERATION = { '802.11n': 'Wi-Fi 4', '802.11ac': 'Wi-Fi 5', '802.11ax': 'Wi-Fi 6', '802.11be': 'Wi-Fi 7' };

// The newest generation of a radio, in words: "Wi-Fi 6" (Wi-Fi 6E in the 6 GHz band), or '' when the phy lists none.
function generation(r) {
  const top = [...(r.standards ?? [])].reverse().find(s => GENERATION[s]);
  if (!top) return '';
  return top === '802.11ax' && r.band === '6g' ? 'Wi-Fi 6E' : GENERATION[top];
}

// The roles an iw interface mode stands for; the modes that are not a role of this page (VLAN and P2P modes) are left out.
const ROLES = { AP: 'access point', managed: 'client', 'mesh point': 'mesh', monitor: 'monitor', IBSS: 'ad hoc' };

// The roles a radio can take, from its `caps.modes`, in the order above.
const rolesOf = r => Object.entries(ROLES).filter(([mode]) => r.caps?.modes?.includes(mode)).map(([, role]) => role);

// The line under a radio's name in its card header: the generation, the chip and the widest channel, as far as they are known.
export const hardwareSummary = r => [generation(r), chipName(r), r.caps?.width ? t('up to {n} MHz', { n: r.caps.width }) : null].filter(Boolean).join(' · ');

// One fact of the datagrid: `sub` is the dimmed line under the value.
const fact = (label, value, sub) => datagridItem(label, value, { note: sub });

// How many networks the phy runs at once, in words.
function capacity(limits) {
  if (!limits) return null;
  const parts = [limits.ap != null ? t('{n} access or mesh points', { n: limits.ap }) : null, limits.total != null ? t('{n} interfaces in all', { n: limits.total }) : null,
    limits.channels != null ? tn('{n} channel at a time', '{n} channels at a time', limits.channels) : null].filter(Boolean);
  return parts.length ? t('up to {list}', { list: parts.join(', ') }) : null;
}

// The facts of the Hardware block inside the radio card (non-redundant with the card header, live figures and channel strip).
export function hardwareInfo(r) {
  const hw = r.hardware ?? {}, caps = r.caps ?? {};
  const modes = hw.hwmodes ?? (r.standards?.length ? r.standards.map(s => s.replace('802.', '')).join(', ') : null);
  const features = [
    hw.wed === true ? badge('WED', 'success', 'Wireless Ethernet Dispatch: Wi-Fi frames offloaded to hardware PPE')
      : hw.wed === false ? badge('WED off', 'warning', 'Wireless Ethernet Dispatch is supported by the driver but disabled') : null,
    caps.mu_mimo ? badge('MU-MIMO', 'info', 'Serves several clients at the same time') : null,
    caps.su_beamformer ? badge('Beamforming', 'info', 'Focuses the signal on the client') : null,
    caps.twt ? badge('TWT', 'info', 'Target wake time: clients sleep between agreed wake-ups') : null,
  ].filter(Boolean);
  const items = [
    fact('Driver', hw.driver ? [hw.driver, hw.bus].filter(Boolean).join(' · ') : null, hw.pci_id ?? hw.usb_id ?? null),
    fact('Device', hw.compatible ?? r.config?.path ?? null, [r.phy, hw.compatible ? r.config?.path : null].filter(Boolean).join(' · ')),
    fact('Modes', modes),
    fact('Spatial streams', caps.streams ?? null),
    features.length ? fact('Features', h('div', { className: 'badge-list' }, features)) : null,
    rolesOf(r).length ? fact('Can run as', h('div', { className: 'badge-list' }, rolesOf(r).map(x => badge(x)))) : null,
    fact('Capacity', capacity(caps.limits)),
  ].filter(Boolean);
  return items.length ? datagrid(items, { width: '12rem', padding: '1rem' }) : muted('Nothing is known about the hardware of this radio.');
}
