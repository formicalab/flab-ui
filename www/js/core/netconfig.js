// The network config for the pages that edit one part of it (static routes, VLANs, the DHCP server's DUID). It holds secrets (PPPoE
// passwords, SIM PINs, WireGuard keys), so those pages never `uci get` it: the ACL withholds that method on the network config, and
// they read it through the plugin's `flab.network config`, which leaves the secrets out. The reply is turned back into the shape of
// a `uci get` reply, so the models of those pages read it as they always did. The plugin reads the committed config: edits staged in
// this session are not in it (the editors refuse to save over them, see core/editpage.js).
import { ubus } from './ubus.js';
import { t } from './i18n.js';

// The sections of one type of a `flab.network config` reply as `uci get` by type gives them: { name: { '.type', '.name',
// '.anonymous', '.index', ...options } } in file order.
export function sectionsOfType(reply, type) {
  const list = type === 'device' ? reply?.devices : reply?.sections?.[type];
  return Object.fromEntries((Array.isArray(list) ? list : []).map((s, i) => [s.section, {
    '.type': type, '.name': s.section, '.anonymous': Boolean(s.anonymous), '.index': i, ...s.values,
  }]));
}

// The `globals` section as `uci get network globals` gives it ({ '.type', '.name', ...options }), or null when there is none.
export function globalsSection(reply) {
  const g = reply?.globals;
  return g ? { '.type': 'globals', '.name': g.section, '.anonymous': Boolean(g.anonymous), ...g.values } : null;
}

// Reads the plugin's reply. Staged changes are not in it. A reply without `sections` comes from a plugin older than the page: that is
// an error, not an empty config the editor could save over.
export async function readNetworkConfig() {
  const reply = await ubus('flab.network', 'config');
  if (!reply?.sections) throw new Error(t('flab.network config does not report the section types this page needs; the plugin on the router is older than the page.'));
  return reply;
}
