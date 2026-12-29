// The Wi-Fi guide: what the names in the Wi-Fi client details stand for and how the security score is computed. A dialog, opened from the Connected devices view and the client drawer.
// The points and the grades are the table of the flab.wifi `clients` reply (`scoring`), the one the backend computes the score with; only the descriptions are here.
import { h } from './dom.js';
import { t } from './i18n.js';
import { openDialog } from './modal.js';
import { badge, button, muted, table, wifiGeneration, GRADE_KIND } from './ui.js';

const STANDARDS = [
  ['802.11n', '2.4 and 5 GHz, up to 40 MHz'],
  ['802.11ac', '5 GHz only, up to 160 MHz'],
  ['802.11ax', '2.4 and 5 GHz; on 6 GHz it is called Wi-Fi 6E'],
  ['802.11be', '2.4, 5 and 6 GHz, up to 320 MHz, several links at once (MLO)'],
];

const AKM = {
  'SAE': 'WPA3-Personal: the password is never sent and recorded traffic cannot be used to guess it',
  'SAE-EXT': 'WPA3-Personal with a stronger key exchange, used by Wi-Fi 7 devices',
  'FT-SAE': 'WPA3-Personal with fast roaming (802.11r)',
  'FT-SAE-EXT': 'The Wi-Fi 7 form of WPA3-Personal with fast roaming (802.11r)',
  'PSK': 'WPA2-Personal: a recorded connection can be used to guess a weak password offline',
  'PSK-SHA256': 'WPA2-Personal with SHA-256, needed for protected management frames on some devices',
  'FT-PSK': 'WPA2-Personal with fast roaming (802.11r)',
  'WPA-SHA256': '802.1X with SHA-256 (WPA2-Enterprise)',
  '802.1X': 'WPA2/WPA3-Enterprise: every user signs in with their own credentials',
  'FT-802.1X': 'Enterprise sign-in with fast roaming (802.11r)',
  'FT-802.1X-SHA384': 'Enterprise sign-in with fast roaming (802.11r) and SHA-384',
  'Suite-B': 'Enterprise sign-in with the Suite B algorithms, 128-bit strength',
  'Suite-B-192': 'WPA3-Enterprise 192-bit mode',
  'OWE': 'Enhanced Open: encrypted without a password',
};

const CIPHER = {
  'CCMP': 'AES, 128-bit: the standard cipher of WPA2 and WPA3',
  'CCMP-256': 'AES, 256-bit',
  'GCMP': 'AES-GCM, 128-bit: faster than CCMP',
  'GCMP-256': 'AES-GCM, 256-bit: the strongest, used by WPA3 and Wi-Fi 7',
  'TKIP': 'Old WPA cipher, broken: do not use',
};

const GROUP = { '19': '256-bit elliptic curve, the usual choice', '20': '384-bit elliptic curve', '21': '521-bit elliptic curve' };

// A titled block of the guide.
const section = (title, ...body) => h('div', {}, h('div', { className: 'subheader mb-2' }, t(title)), body);
const note = text => h('p', { className: 'text-secondary small mb-2' }, text);
// Name, meaning and points of each entry of `points`, the highest first.
const pointsTable = (points, texts) => table(['Name', 'Meaning', 'Points'], Object.entries(points).sort((a, b) => b[1] - a[1])
  .map(([name, value]) => [h('span', { className: 'font-monospace text-nowrap' }, name), texts[name] ? t(texts[name]) : muted('–'), value]));

function guide(s) {
  const standards = section('Wi-Fi generations',
    table(['Name', 'Standard', 'Bands and width'], STANDARDS.map(([std, text]) => [h('strong', { className: 'text-nowrap' }, wifiGeneration(std)), std, t(text)])));
  if (!s) return [standards];
  const max = Math.max(...Object.values(s.akm)) + Math.max(...Object.values(s.cipher)) + Math.max(...Object.values(s.group)) + s.pmf_on;
  return [
    standards,
    section('Security score',
      h('p', { className: 'mb-2' }, t('The score is the sum of four parts, at most {max} points: authentication, cipher, key exchange and protected management frames. It rates how the device is connected now, not the whole network.', { max })),
      h('div', { className: 'd-flex flex-wrap gap-2 mb-2' }, s.grades.map(([grade, from], i) => badge(from ? t('{grade}: {from} or more', { grade, from }) : t('{grade}: under {to}', { grade, to: s.grades[i - 1][1] }), GRADE_KIND[grade]))),
      note(t('A * after the score means that the access point did not report one of the values; it was then counted as average.'))),
    section('Authentication (AKM)',
      note(t('AKM (authentication and key management) is how the device proves it may join and how the keys are agreed. FT means fast transition (802.11r), for quicker roaming.')),
      pointsTable(s.akm, AKM), note(t('Unknown: {n} points.', { n: s.akm_unknown }))),
    section('Cipher', note(t('The encryption of the data.')), pointsTable(s.cipher, CIPHER), note(t('Unknown: {n} points.', { n: s.cipher_unknown }))),
    section('Key exchange (SAE group)',
      note(t('SAE (Simultaneous Authentication of Equals) is the WPA3 password handshake. It agrees the keys over a Diffie-Hellman group, numbered by IANA.')),
      pointsTable(s.group, GROUP), note(t('Unknown group: {n} points. Without SAE (WPA2, Enterprise, OWE): {m} points.', { n: s.group_unknown, m: s.no_sae }))),
    section('Protected management frames (PMF)',
      note(t('PMF (802.11w) signs the control messages, so that others cannot disconnect a device with forged ones. WPA3 requires it.')),
      table(['PMF', 'Points'], [[t('In use'), s.pmf_on], [t('Not in use'), s.pmf_off], [t('Unknown'), s.pmf_unknown]])),
  ];
}

// Opens the guide; `scoring` is that of the flab.wifi clients reply (without it, only the generations are shown).
export function openWifiGuide(scoring) {
  const dialog = openDialog({ title: 'Wi-Fi guide', body: h('div', { className: 'vstack gap-4' }, guide(scoring)), large: true,
    footer: button('Close', 'x-lg', () => dialog.close()) });
}
