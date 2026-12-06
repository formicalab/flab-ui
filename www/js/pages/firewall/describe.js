// What a zone, a rule, a port forward or a forwarding does, in plain words, for the tables, the side panels and the review list. Pure functions of
// the form values (see edit.js), so they are unit-tested on their own.
import { t } from '../../core/i18n.js';

// A zone reference in a sentence: "*" is any zone.
const zoneWord = z => (z === '*' ? t('any zone') : t('zone {zone}', { zone: z }));

// A list of words as "a, b and c".
export function andList(words) {
  if (words.length < 2) return words.join('');
  return t('{items} and {last}', { items: words.slice(0, -1).join(', '), last: words.at(-1) });
}

// The protocols of a rule in words; an empty list means TCP and UDP (the firewall's default).
function protoWords(protos) {
  if (!protos.length) return t('TCP and UDP');
  if (protos.some(p => ['all', 'any', '*'].includes(p.toLowerCase()))) return t('every protocol');
  return andList(protos.map(p => ({ icmpv6: 'ICMPv6', 'ipv6-icmp': 'ICMPv6' })[p.toLowerCase()] ?? p.toUpperCase()));
}

// "port 22", "ports 80 and 443", "ports 6666-6670": the ports of a list or a single value with the words around them.
function portPhrase(ports) {
  const list = [].concat(ports).map(p => String(p).trim()).filter(Boolean).map(p => p.replace(':', '-'));
  if (!list.length) return '';
  return list.length === 1 && !list[0].includes('-')
    ? t('port {ports}', { ports: andList(list) })
    : t('ports {ports}', { ports: andList(list) });
}

// The address filter of a rule: "from 10.0.0.0/24", "to 192.168.1.10".
const addressPhrase = (word, list) => {
  const l = [].concat(list).map(a => String(a).trim()).filter(Boolean);
  if (!l.length) return '';
  const items = l.map(a => (a.startsWith('!') ? t('anything but {addr}', { addr: a.slice(1).trim() }) : a)).join(', ');
  return word === 'from' ? t('from {list}', { list: items }) : t('to {list}', { list: items });
};

// The family restriction in words, or ''.
const familyWords = f => (f === 'ipv4' ? t('IPv4 only') : f === 'ipv6' ? t('IPv6 only') : '');

// The schedule of a rule in words, or ''.
function scheduleWords(v) {
  const parts = [];
  if (v.weekdays?.trim()) {
    const inverted = v.weekdays.trim().startsWith('!');
    const days = v.weekdays.replace(/^\s*!/, '').trim().split(/\s+/).filter(Boolean);
    parts.push(inverted ? t('every day except {days}', { days: andList(days) }) : t('on {days}', { days: andList(days) }));
  }
  if (v.start_time?.trim() || v.stop_time?.trim()) {
    parts.push([v.start_time?.trim() ? t('from {val}', { val: v.start_time.trim() }) : '', v.stop_time?.trim() ? t('until {val}', { val: v.stop_time.trim() }) : ''].filter(Boolean).join(' '));
  }
  if (v.start_date?.trim() || v.stop_date?.trim()) {
    parts.push([v.start_date?.trim() ? t('from {val}', { val: v.start_date.trim() }) : '', v.stop_date?.trim() ? t('until {val}', { val: v.stop_date.trim() }) : ''].filter(Boolean).join(' '));
  }
  return parts.length ? `${parts.join(', ')}${v.utc_time ? ' (UTC)' : ''}` : '';
}

// The verb of each rule target.
const VERBS = { ACCEPT: 'Allows', REJECT: 'Rejects', DROP: 'Silently drops', MARK: 'Marks', NOTRACK: 'Exempts from connection tracking' };

// One sentence about a traffic rule, from its form values: "Allows TCP port 22 from zone lan to the router itself, IPv4 only."
export function ruleWords(v) {
  const protos = v.proto ?? [];
  const icmp = protos.some(p => /^(icmp|icmpv6|ipv6-icmp)$/i.test(p));
  const icmpTypes = icmp && v.icmp_type?.length ? andList(v.icmp_type) : '';
  const ports = portPhrase(v.dest_port ?? []);
  const what = `${protoWords(protos)}${ports ? ` ${ports}` : icmpTypes ? ` ${icmpTypes}` : ` ${t('traffic')}`}`;
  const srcPorts = portPhrase(v.src_port ?? []);
  let where;
  if (v.src && v.dest) where = t('from {src} to {dest} (forwarded through the router)', { src: zoneWord(v.src), dest: zoneWord(v.dest) });
  else if (v.src) where = t('from {src} to the router itself', { src: zoneWord(v.src) });
  else if (v.dest) where = t('from the router itself to {dest}', { dest: zoneWord(v.dest) });
  else where = t('from the router itself');
  const extras = [
    addressPhrase('from', v.src_ip ?? []), srcPorts ? t('from {list}', { list: srcPorts }) : '', (v.src_mac ?? []).length ? t('from MAC {list}', { list: v.src_mac.join(', ') }) : '',
    addressPhrase('to', v.dest_ip ?? []),
    v.limit?.trim() ? t('at most {limit}', { limit: v.limit.trim() }) : '', scheduleWords(v), familyWords(v.family),
  ].filter(Boolean);
  const off = v.enabled === false ? ` (${t('the rule is disabled')})` : '';
  const verb = VERBS[v.target] ? t(VERBS[v.target]) : t('Applies {target} to', { target: v.target });
  return `${verb} ${what} ${where}${extras.length ? `, ${extras.join(', ')}` : ''}.${off}`;
}

// One sentence about a port forward or a source NAT, from its form values.
export function redirectWords(v) {
  const protos = protoWords(v.proto ?? []);
  const off = v.enabled === false ? ` (${t('disabled')})` : '';
  if (v.target === 'SNAT') {
    const from = [addressPhrase('from', v.src_ip), v.src ? t('in {zone}', { zone: zoneWord(v.src) }) : ''].filter(Boolean).join(' ');
    const to = [addressPhrase('to', v.dest_ip), portPhrase(v.dest_port)].filter(Boolean).join(' ');
    return `${t('Rewrites the source address of {protos} traffic{from} leaving through {dest}{to} to {addr}{sport}.', {
      protos, from: from ? ` ${from}` : '', dest: zoneWord(v.dest || '?'), to: to ? ` ${to}` : '',
      addr: v.src_dip?.trim() || '?', sport: v.src_dport?.trim() ? t(', source ports {ports}', { ports: v.src_dport.trim() }) : '',
    })}${off}`;
  }
  const arrives = [portPhrase(v.src_dport), v.src_dip?.trim() ? t('at {addr}', { addr: v.src_dip.trim() }) : '', v.src_ip?.trim() ? t('from {list}', { list: v.src_ip.trim() }) : ''].filter(Boolean).join(' ');
  const target = v.dest_ip?.trim()
    ? `${v.dest_ip.trim()}${v.dest_port?.trim() ? ` ${t('port {ports}', { ports: v.dest_port.trim().replace(':', '-') })}` : ''}${v.dest ? ` ${t('in {zone}', { zone: zoneWord(v.dest) })}` : ''}`
    : t('port {port} of the router itself', { port: v.dest_port?.trim() || v.src_dport?.trim() || '?' });
  return `${t('Forwards {protos} {arrives} arriving from {src} to {target}.', { protos, arrives: arrives || t('traffic'), src: zoneWord(v.src || '?'), target })}${v.reflection === false ? '' : ` ${t('Hosts inside reach it through the router\'s address as well.')}`}${off}`;
}

// A forwarding in words: "Lets zone lan send traffic to zone wan".
export const forwardingWords = v => `${t('Lets {src} send traffic to {dest}', { src: zoneWord(v.src || '?'), dest: zoneWord(v.dest || '?') })}${familyWords(v.family) ? ` (${familyWords(v.family)})` : ''}`;

// A zone in one line for the review list: its policies and what it holds.
export function zoneLine(v) {
  const holds = [...v.network, ...v.device, ...v.subnet];
  return `input ${v.input || t('default')}, output ${v.output || t('default')}, forward ${v.forward || t('default')}${v.masq ? ', NAT' : ''}${holds.length ? ` · ${holds.join(', ')}` : ''}`;
}
