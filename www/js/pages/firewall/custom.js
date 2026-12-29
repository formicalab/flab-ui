// The Firewall page's section with the custom nftables files (/etc/nftables.d) in the shared code viewer, checked with
// `fw4 check`.
import { ubus } from '../../core/ubus.js';
import { h } from '../../core/dom.js';
import { badge, mono, muted } from '../../core/ui.js';
import { codeEditor } from '../../core/codeeditor.js';
import { t } from '../../core/i18n.js';

const KEYWORDS = new Set(`add chain table set map element define include flush delete insert type hook priority policy device devices flags
counter log prefix limit rate burst jump goto return queue dnat snat masquerade redirect notrack meta ct state status mark original reply
iifname oifname iif oif ip ip6 inet arp bridge netdev tcp udp udplite sctp icmp icmpv6 ether vlan th saddr daddr sport dport protocol
nexthdr hoplimit ttl dscp fib vmap timeout interval auto-merge size filter nat route input output forward prerouting postrouting ingress
egress flowtable offload`.split(/\s+/));
const VERDICTS = { accept: 'allow', drop: 'deny', reject: 'deny' };

const LEXEMES = [
  ['comment', /#.*/y],
  ['string', /"[^"]*"?/y],
  ['variable', /[$@][A-Za-z_][\w-]*/y],
  ['address', /\d{1,3}(?:\.\d{1,3}){3}(?:\/\d{1,2})?|(?:[0-9a-fA-F]{0,4}:){2,7}[0-9a-fA-F]{0,4}(?:\/\d{1,3})?/y],
  ['word', /[A-Za-z_][\w-]*/y],
  ['number', /\d+(?![\w.])/y],
  ['', /\s+|[^\s#"$@\w]+|\w+/y],
];

// [[{ text, kind }]] per line; the tokens of a line, joined, are the line.
export function highlightNft(text) {
  return text.split('\n').map(line => {
    const tokens = [];
    for (let i = 0; i < line.length;) {
      for (const [kind, re] of LEXEMES) {
        re.lastIndex = i;
        const m = re.exec(line);
        if (!m?.[0]) continue;
        const word = m[0];
        tokens.push({ text: word, kind: kind === 'word' ? VERDICTS[word] ?? (KEYWORDS.has(word) ? 'keyword' : '') : kind });
        i += word.length;
        break;
      }
    }
    return tokens;
  });
}

// What `fw4 check` says about one file: [{ line, level, message }], errors of other files with their name.
export function nftFindings(reply, path) {
  if (reply.error) return [{ line: null, level: 'error', message: reply.error }];
  const items = [];
  for (const row of (reply.output ?? '').split('\n')) {
    const at = /^(.+?):(\d+):[\d-]+: (Error|Warning): (.*)$/.exec(row);
    if (!at) continue;
    const [, file, line, kind, message] = at;
    const level = kind.toLowerCase();
    items.push(file === path ? { line: Number(line), level, message } : { line: null, level, message: `${file}:${line}: ${message}` });
  }
  if (!reply.ok && !items.some(x => x.level === 'error')) items.push({ line: null, level: 'error', message: (reply.output ?? '').trim() });
  return items;
}

const check = path => async () => nftFindings(await ubus('flab.firewall', 'custom_check'), path);

// The section body for the reply of flab.firewall `custom`.
export function customBody(files) {
  if (!files.length) return muted(t('There are no custom nftables files in /etc/nftables.d.'));
  return h('div', { className: 'vstack gap-4' }, files.map(f => h('div', { className: 'vstack gap-2 fw-custom-file' },
    h('div', { className: 'd-flex align-items-center gap-2 flex-wrap' }, mono(f.path),
      f.truncated ? badge(t('shown truncated'), 'warning', 'Only the first part of a very large file is shown') : null),
    codeEditor({
      id: `nft-${f.name}`, label: f.path, value: f.text, highlight: highlightNft,
      reason: t('Editing is not available yet.'), onCheckFile: check(f.path),
    }).node)));
}
