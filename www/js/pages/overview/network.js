// The verdict of the Internet stat card at the top of the Overview; the details are in the home network map (netmap.js).
import { t } from '../../core/i18n.js';

// The overall state for the Internet stat card: { text, tone, note } (which WAN carries the traffic, or why there is none).
export function connectionSummary(network) {
  if (network.unavailable) return { text: t('Unknown'), tone: 'secondary', note: t('Connection data is unavailable') };
  if (network.upstream) return { text: t('Upstream router'), tone: 'info', note: t('Default route via {gateway} on {name}', { gateway: network.ipv4.gateway, name: network.ipv4.name }) };
  if (network.online) return { text: t('Connected'), tone: 'success', note: t('Via {sources}', { sources: network.sources.join(' + ') }) };
  return { text: t('Offline'), tone: 'danger', note: network.sources.length ? t('{sources} has no usable address', { sources: network.sources.join(' + ') }) : t('No WAN default route is installed') };
}
