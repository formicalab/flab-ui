// Calls in progress section of the Overview (reply of `flab.asterisk active`, with the PJSIP reply for the far ends): tiles over all calls, then for each call a
// diagram of its media path (far end, codec and quality of each side, the bridge) over the table of its channels. A channel row opens a side panel with
// everything known about it. The data is turned into facts by callsmodel.js; this file only draws.
import { h, onActivate } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { openDrawer } from '../../core/drawer.js';
import { badge, mono, muted, statCard, statCards, trend } from '../../core/ui.js';
import { fmtSpan } from '../../core/format.js';
import { t, tn } from '../../core/i18n.js';
import {
  BRIDGE_TEXT, DIRECTION_TEXT, callerFirst, codecOf, directionOfActive, endpointOf, groupActive, hangupKind, lossPct, lossText, onHold, peerAddresses, qualityOf,
  stamp, summarizeActive, transcodingOf, trunkNames,
} from './callsmodel.js';
import { acard, block, chips, dataTable, directionTag, dot, facts, wire } from './parts.js';
import { qos } from './state.js';

// The facts of the side panel, in columns that fit its width.
const dfacts = rows => facts(rows, '9rem');

// A delay in ms from seconds (two decimals under 10 ms).
const ms = seconds => `${(seconds * 1000).toFixed(seconds < 0.01 ? 2 : 1)} ms`;
// A loss percentage; anything above zero but tiny reads "<0.1%".
const pct = v => v === 0 ? '0%' : v < 0.05 ? '<0.1%' : `${v.toFixed(v < 10 ? 1 : 0)}%`;
// Tooltip of the "on hold" badge.
const HOLD_TEXT = 'Asterisk reports the endpoint On Hold: music on hold is played on this channel. Asterisk generates that music in its own format and converts it to the codec of the channel.';
// Text color of a quality or urgency kind.
const KIND_CLASS = { success: 'text-success', warning: 'text-warning', danger: 'text-danger' };

// Why a channel is converted. Music on hold and the prompts of a menu are audio of Asterisk's own (in its own format, converted to the channel's codec),
// which is normal. In a bridge it is a real conversion between the two sides of the call.
function transcodingBadge(ch, trans, held) {
  if (held) {
    return badge('transcoding', 'info', trans.detail
      ? t('Music on hold is audio of Asterisk’s own, converted to the codec of the channel ({path}). This is normal.', { path: trans.detail })
      : t('Music on hold is audio of Asterisk’s own, converted to the codec of the channel. This is normal.'));
  }
  return ch.bridge
    ? badge('transcoding', 'warning', trans.detail
      ? t('The two sides of this call do not share a codec, or Asterisk is playing its own audio on it, so it converts the audio ({path}).', { path: trans.detail })
      : t('The two sides of this call do not share a codec, or Asterisk is playing its own audio on it, so it converts the audio.'))
    : badge('transcoding', 'info', trans.detail
      ? t('Asterisk plays audio of its own on this channel (a prompt, a menu, an announcement) in a different format than the codec of the channel, and converts it ({path}). This is normal.', { path: trans.detail })
      : t('Asterisk plays audio of its own on this channel (a prompt, a menu, an announcement) in a different format than the codec of the channel, and converts it. This is normal.'));
}

// The RTP statistics of a channel: the quality dot, loss, jitter and round trip, and the recent history of the jitter.
function rtpCell(ch) {
  const q = qualityOf(ch.rtp);
  if (!q) return muted('–');
  const { rx, tx, rtt } = ch.rtp;
  const line = [t('loss in {rx} · out {tx}', { rx: pct(lossPct(rx)), tx: pct(lossPct(tx)) }), t('jitter in {rx} · out {tx}', { rx: ms(rx.jitter), tx: ms(tx.jitter) }), rtt ? `RTT ${ms(rtt)}` : null].filter(Boolean).join(' · ');
  return h('div', { title: t('Received: {rx}. Sent: {tx}.', { rx: lossText(rx), tx: lossText(tx) }) }, h('div', {}, dot(q.kind), line),
    h('div', { title: t('Jitter over the last polls'), className: 'mt-1', style: 'width: 7rem' }, trend(qos.get(ch.uniqueid || ch.channel) ?? [], { min: 0, label: t('Jitter over the last polls'), height: '1.25rem' })));
}

// How the call of a channel is held, as the text of a badge: the audio stream turned off or one way, or the endpoint reporting On Hold.
const heldOf = (ch, pjsip) => ch.formats?.streams?.find(s => s.type === 'audio' && s.state && s.state !== 'sendrecv')?.state ?? (onHold(ch, pjsip) ? 'on hold' : null);

// A box of the diagram: an icon and some lines of text; `dashed` draws the border dashed (the bridge).
const diagramNode = (iconName, lines, { dashed = false, title = '' } = {}) => h('div', {
  className: `ast-cf-node d-flex align-items-center gap-2 border rounded px-3 py-2 bg-surface-secondary${dashed ? ' ast-cf-bridge' : ''}`, style: `min-width: 9rem${dashed ? '; border-style: dashed' : ''}`, title,
}, h('span', { className: 'text-primary flex-shrink-0' }, icon(iconName)), h('div', {}, lines));

// One end of the diagram: the endpoint with what is known about it (who it is, where it is).
function endNode(leg, pjsip, trunks, lines) {
  const addr = peerAddresses(leg, pjsip);
  return diagramNode(trunks?.has(leg.endpoint) ? 'cloud' : 'telephone', [h('div', { className: 'fw-semibold' }, leg.endpoint ?? leg.channel), lines.filter(Boolean).map(l => h('div', { className: 'small' }, l)),
    addr.length ? h('div', { className: 'text-secondary small font-monospace' }, addr.join(' · ')) : null]);
}

// The media between an end and the bridge: the codec in use, a mark where Asterisk converts, and the quality.
function mediaWire(leg, pjsip, live) {
  const codec = codecOf(leg), trans = transcodingOf(leg), q = qualityOf(leg.rtp), held = heldOf(leg, pjsip);
  return h('div', { className: 'ast-cf-wire flex-fill vstack gap-1 text-center', style: 'min-width: 8rem' },
    h('div', { className: 'small' }, codec.text ? mono(codec.text) : muted('no codec'), trans.active ? [' ', transcodingBadge(leg, trans, Boolean(held))] : null),
    wire(held ? 'held' : live ? 'live' : ''),
    h('div', { className: 'text-secondary small' }, q ? [dot(q.kind), t('{jitter} ms jitter · {loss} loss', { jitter: q.jitter.toFixed(1), loss: pct(q.loss) })] : t('no RTP statistics')));
}

// The middle of the diagram: the bridge, or for a channel in no bridge the application of Asterisk it talks to.
function middleNode(call, leg) {
  const bridge = call.bridge;
  if (call.legs.length > 1 || bridge) {
    return diagramNode('diagram-2', [h('div', { className: 'fw-semibold' }, t('Bridge')), bridge ? h('div', { className: 'small font-monospace' }, bridge.technology) : null,
      bridge ? h('div', { className: 'text-secondary small' }, `${tn('{n} channel', '{n} channels', bridge.channels)} · ${t('up {dur}', { dur: fmtSpan(bridge.duration) })}`) : null],
    { dashed: true, title: bridge && BRIDGE_TEXT[bridge.technology] ? t(BRIDGE_TEXT[bridge.technology]) : '' });
  }
  const talking = leg.state === 'Up';
  return diagramNode('router', [h('div', { className: 'fw-semibold' }, 'Asterisk'), leg.app ? h('div', { className: 'small font-monospace' }, leg.app) : null,
    h('div', { className: 'text-secondary small' }, talking ? `${leg.exten ?? ''}@${leg.context ?? ''}` : t('not connected yet'))],
  { dashed: true, title: t('The channel is in no bridge: it is not connected to another party.') });
}

// The line over a call's diagram and the diagram: direction, who calls whom, hold and a hangup that is near, then the path of the media.
function callBlock(call, pjsip, trunks, now) {
  const [a, b] = callerFirst(call);
  const dir = directionOfActive(call, trunks);
  const held = call.legs.some(l => heldOf(l, pjsip));
  const left = a.formats?.name ? `${a.formats.name} · ${a.callerid}` : a.callerid;
  const dialed = a.formats?.dnid;
  const remaining = Math.min(...call.legs.map(l => l.formats?.hangup_at != null && now != null ? l.formats.hangup_at - now : Infinity));
  const near = Number.isFinite(remaining) ? hangupKind(remaining) : null;
  const live = !held && call.legs.every(l => l.state === 'Up');
  const head = h('div', { className: 'd-flex flex-wrap align-items-center gap-2 mb-2' },
    dir ? directionTag(dir) : null,
    held ? badge('on hold', 'warning', HOLD_TEXT) : null,
    near ? badge(t('hangs up in {dur}', { dur: fmtSpan(Math.max(0, remaining)) }), near === 'danger' ? 'danger' : 'warning', 'The dialplan limits this call (TIMEOUT(absolute)): Asterisk hangs up by itself.') : null);
  const nodes = b
    ? [endNode(a, pjsip, trunks, [left && t('from {who}', { who: left })]), mediaWire(a, pjsip, live), middleNode(call, a), mediaWire(b, pjsip, live), endNode(b, pjsip, trunks, [dialed && t('dialed {num}', { num: dialed })])]
    : [endNode(a, pjsip, trunks, [left && t('from {who}', { who: left }), dialed && t('dialed {num}', { num: dialed })]), mediaWire(a, pjsip, live), middleNode(call, a)];
  return h('tr', {}, h('td', { colSpan: 8 }, head, h('div', { className: 'ast-cf d-flex flex-wrap align-items-center gap-2' }, nodes)));
}

// One channel of a call; the row opens the side panel.
function legRow(ch, call, pjsip, trunks, now) {
  const codec = codecOf(ch), trans = transcodingOf(ch), held = heldOf(ch, pjsip), f = ch.formats;
  const who = [f?.name, ch.callerid].filter(Boolean).join(' · ');
  // The negotiated codecs only when they say more than the codec in use: several of them, or one that is not the one in use (transcoding).
  const native = f?.native ?? [];
  const negotiated = native.length && !(native.length === 1 && native[0] === codec.text) ? native.join(', ') : null;
  const remaining = f?.hangup_at != null && now != null ? f.hangup_at - now : null;
  const open = () => openChannelDrawer(ch, call, pjsip, trunks, now);
  return h('tr', { className: 'ast-row cursor-pointer', tabIndex: 0, title: t('Show everything about this channel'), onclick: open, onkeydown: onActivate(open) },
    h('td', {}, h('div', { className: 'font-monospace' }, ch.channel), who ? h('div', { className: 'text-secondary small' }, who) : null, f?.dnid ? h('div', { className: 'text-secondary small' }, t('called {num}', { num: f.dnid })) : null),
    h('td', {}, badge(ch.state, ch.state === 'Up' ? 'success' : 'info'), held ? [' ', badge(held, 'warning', HOLD_TEXT)] : null),
    h('td', {}, ch.app ? h('span', { className: 'font-monospace' }, ch.app) : muted('–'), ch.exten ? h('div', { className: 'text-secondary small' }, `${ch.exten}@${ch.context}`) : null),
    h('td', { className: 'small' }, ch.allowed?.length ? ch.allowed.join(', ') : muted('–')),
    h('td', {}, codec.text ? h('span', { className: 'font-monospace' }, codec.text) : muted('–'), ' ', trans.active ? transcodingBadge(ch, trans, Boolean(held)) : null,
      negotiated ? h('div', { className: 'text-secondary small', title: t('The codecs both sides agreed on when the call was set up; the one in use is one of them, unless Asterisk converts.') }, t('negotiated: {list}', { list: negotiated })) : null),
    h('td', { className: 'small' }, rtpCell(ch)),
    h('td', { className: 'text-nowrap' }, ch.duration != null && now != null ? stamp(now - ch.duration) : '–'),
    h('td', { className: 'text-nowrap' }, ch.duration != null ? fmtSpan(ch.duration) : '–',
      remaining != null ? h('div', { className: `small ${KIND_CLASS[hangupKind(remaining)] ?? 'text-secondary'}`, title: t('The dialplan limits the call (TIMEOUT(absolute)): Asterisk hangs up by itself at that time.') },
        t('hangs up {when} (in {dur})', { when: stamp(f.hangup_at, now), dur: fmtSpan(Math.max(0, remaining)) })) : null));
}

// The stat cards over all calls in progress.
function summaryTiles(calls, trunks, pjsip) {
  const s = summarizeActive(calls, trunks, pjsip);
  const dirs = [s.in && t('{n} incoming', { n: s.in }), s.out && t('{n} outgoing', { n: s.out }), s.internal && t('{n} internal', { n: s.internal })].filter(Boolean).join(' · ');
  const lossKind = s.loss >= 5 ? 'danger' : s.loss >= 1 ? 'warning' : 'success';
  const jitterKind = s.jitter >= 80 ? 'danger' : s.jitter >= 30 ? 'warning' : 'success';
  const measured = s.worst !== 'success' || s.loss > 0 || s.jitter > 0 || calls.some(c => c.legs.some(l => l.rtp));
  return statCards(
    statCard('Calls now', String(s.calls), dirs || tn('{n} channel', '{n} channels', s.channels), { iconName: 'phone-call' }),
    statCard('Transcoding', s.transcoding ? tn('{n} channel', '{n} channels', s.transcoding) : 'none', s.between ? t('{n} in a bridge', { n: s.between }) : s.transcoding ? 'menu or music on hold' : 'no conversion', { iconName: 'arrow-left-right', tone: s.between ? 'warning' : 'primary', valueClass: s.between ? 'text-warning' : '' }),
    statCard('Worst loss', measured ? pct(s.loss) : '–', 'over all channels', { iconName: 'activity', tone: measured ? lossKind : 'secondary', valueClass: measured ? KIND_CLASS[lossKind] : '' }),
    statCard('Worst jitter', measured ? `${s.jitter.toFixed(1)} ms` : '–', 'over all channels', { iconName: 'clock', tone: measured ? jitterKind : 'secondary', valueClass: measured ? KIND_CLASS[jitterKind] : '' }),
    statCard('On hold', String(s.held), s.held ? 'music on hold is playing' : 'none', { iconName: 'pause-fill', tone: s.held ? 'warning' : 'secondary', valueClass: s.held ? 'text-warning' : '' }));
}

// The calls in progress (reply of `flab.asterisk active`), with the codecs of every channel: the stat cards over them, then the card with a diagram and the
// channels of each call; a card that says so instead when they could not be read or there are none.
export function activeNodes(a, pjsip) {
  if (!a) return [acard('phone-call', 'Calls in progress', h('div', { className: 'card-body text-secondary' }, t('The calls in progress could not be read.')))];
  if (!a.available) return [acard('phone-call', 'Calls in progress', h('div', { className: 'card-body text-secondary' }, t('Asterisk is not running or does not answer, so its channels cannot be read.')))];
  const calls = groupActive(a.channels, a.bridges);
  if (!calls.length) return [acard('phone-call', 'Calls in progress', h('div', { className: 'card-body text-secondary' }, t('No call is in progress.')))];
  const trunks = trunkNames(pjsip);
  const note = h('div', { className: 'card-body border-bottom text-secondary' },
    `${tn('{n} call', '{n} calls', calls.length)}, ${tn('{n} channel', '{n} channels', a.channels.length)}. `,
    t('Codecs, in the order they are decided: Our endpoint allows = what this router is configured to accept for the endpoint (its allow list, in our order of preference); Codec in use = the codec that is actually flowing, picked among those that both sides support (shown as negotiated under it when that adds something). The far side’s own list is not kept by Asterisk. Click a channel for everything known about it'),
    a.truncated ? t('; the codecs of the channels beyond the first ones are not read') : '', '.');
  return [
    summaryTiles(calls, trunks, pjsip),
    acard('phone-call', 'Calls in progress', [note,
      dataTable([['Channel'], ['State'], ['Doing'],
        ['Our endpoint allows', 'Step 1. The codecs the PJSIP endpoint of this channel is configured to accept (its allow option), in our order of preference. The far side can only pick from these; its own list is not shown because Asterisk does not keep it after negotiating.'],
        ['Codec in use', 'Step 2. What Asterisk reads from and writes to the channel at this moment, chosen among the codecs both sides support (agreed when the call was set up). The agreed codecs are listed under it when they say more than the codec in use. When the audio Asterisk has is in another format, it converts it (transcoding).'],
        ['RTP'], ['Started'], ['Duration']],
      calls.map(call => h('tbody', {}, callBlock(call, pjsip, trunks, a.now), callerFirst(call).map(ch => legRow(ch, call, pjsip, trunks, a.now)))), 'ast-calls table-hover')],
    { subtitle: tn('{n} call', '{n} calls', calls.length) }),
  ];
}

// The side panel of one channel: its identity, the parties, the far end, the codecs, the RTP numbers, the bridge and the timing.
function openChannelDrawer(ch, call, pjsip, trunks, now) {
  const f = ch.formats ?? {}, q = qualityOf(ch.rtp), bridge = call.bridge, ep = endpointOf(ch, pjsip), addr = peerAddresses(ch, pjsip);
  const dir = directionOfActive(call, trunks), held = heldOf(ch, pjsip), trans = transcodingOf(ch), codec = codecOf(ch);
  const list = xs => xs?.length ? mono(xs.join(', ')) : muted('–');
  const text = v => v ? mono(String(v)) : muted('–');
  const side = (label, s) => s ? [label, t('{packets} packets · {lost} lost ({pct}) · jitter {jitter}', { packets: s.packets, lost: s.lost, pct: pct(lossPct(s)), jitter: ms(s.jitter) })] : null;
  const remaining = f.hangup_at != null && now != null ? f.hangup_at - now : null;
  const body = h('div', {},
    chips([badge(ch.state, ch.state === 'Up' ? 'success' : 'info'), dir ? directionTag(dir) : null, held ? badge(held, 'warning', HOLD_TEXT) : null,
      trans.active ? transcodingBadge(ch, trans, Boolean(held)) : null, q ? badge(q.kind === 'success' ? 'quality good' : q.kind === 'warning' ? 'quality fair' : 'quality poor', q.kind) : null].filter(Boolean), 'mb-4 align-items-center'),
    block('Channel', dfacts([['Channel', text(ch.channel)], ['Unique id', text(ch.uniqueid)], ['Linked id', text(f.linked)], ['Call identifier', text(f.identifier)],
      ['Doing', ch.app ? text(ch.app) : muted('–')], ['Dialplan position', ch.context ? text(`${ch.context},${ch.exten || 's'},${ch.priority}`) : muted('–')]])),
    block('Parties', dfacts([['Caller', text([f.name, ch.callerid].filter(Boolean).join(' · '))], ['Number dialed', text(f.dnid)]])),
    block('Far end', dfacts([['Endpoint', text(ch.endpoint)], ['Kind', ep ? text(t(ep.role === 'trunk' ? 'trunk' : ep.role === 'phone' ? 'phone' : ep.role)) : muted('–')],
      ['State', ep ? text(t(ep.state)) : muted('–')], ['Address', addr.length ? text(addr.join(' · ')) : muted('not known')]])),
    block('Codecs', dfacts([['Our endpoint allows', list(ch.allowed)], ['Negotiated', list(f.native)], ['Read (from the far end)', text(f.read)], ['Write (to the far end)', text(f.write)],
      ['Converted on read', f.read_transcode ? text(f.read_transcode === true ? t('yes') : f.read_transcode) : text(t('no'))], ['Converted on write', f.write_transcode ? text(f.write_transcode === true ? t('yes') : f.write_transcode) : text(t('no'))],
      ['In use', text(codec.text)]].concat((f.streams ?? []).map(s => [t('Stream {name}', { name: s.name }), text(`${s.type} · ${s.state}${s.formats?.length ? ` · ${s.formats.join(', ')}` : ''}`)])))),
    ch.rtp ? block('RTP', dfacts([['Codec', text(ch.rtp.codec)], ['Up for', text(ch.rtp.uptime)], side('Received', ch.rtp.rx), side('Sent', ch.rtp.tx),
      ['Round trip', ch.rtp.rtt ? text(ms(ch.rtp.rtt)) : muted('not reported by the far end (no RTCP)')]])) : null,
    block('Bridge', bridge ? dfacts([['Bridge', text(bridge.id)], ['Technology', text(bridge.technology)], ['Type', text(bridge.type)], ['Channels', text(bridge.channels)], ['Up for', text(fmtSpan(bridge.duration))],
      ['Media', h('span', { className: 'small' }, BRIDGE_TEXT[bridge.technology] ? t(BRIDGE_TEXT[bridge.technology]) : '–')]]) : h('div', { className: 'text-secondary small' }, t('The channel is in no bridge: it is not connected to another party.'))),
    block('Timing', dfacts([['Started', text(now != null && ch.duration != null ? stamp(now - ch.duration) : null)], ['Duration', text(ch.duration != null ? fmtSpan(ch.duration) : null)],
      f.hangup_at != null ? ['Hangs up by itself', text(remaining != null ? t('{when} (in {dur})', { when: stamp(f.hangup_at, now), dur: fmtSpan(Math.max(0, remaining)) }) : stamp(f.hangup_at, now))] : null])));
  openDrawer({ title: ch.channel, subtitle: `${t(DIRECTION_TEXT[dir] ?? 'Call')}${ch.app ? ` · ${ch.app}` : ''}`, icon: icon('telephone'), body });
}
