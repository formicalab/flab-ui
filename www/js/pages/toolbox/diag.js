// The Toolbox tools: a connectivity check, ping, traceroute / MTR (one entry, two methods), DNS lookups (one server, or several to compare), a DNS
// trace, a certificate check, a packet capture, an iperf3 server and Wake-on-LAN. Each runs on the router with its output
// streaming in as it is produced, shown as statistics, a hop table, the answers, a certificate chain or a checklist (the
// views of the richer tools are in diagviews.js and the files next to it).
//
// The plugin (rpcd/ucode/flab.diag.uc) runs each tool as a detached job; this module starts it, then polls `read`
// every half second until the job ends (the page's own poll is not involved, and it is not needed: a job is a few
// seconds long, or, for the iperf3 server and a capture, ends by itself at the limit). The form and the job live in the
// page's state (`state.diag`), so they survive redraws and leaving the page; the result is painted into one element that
// the view creates on every redraw, so a redraw in the middle of a job simply continues with the new element.
import { h, onEnter } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { can, ubus } from '../../core/ubus.js';
import { copyButton } from '../../core/clipboard.js';
import { badge, button, mono, muted, spinner } from '../../core/ui.js';
import { getLocale, t, tn } from '../../core/i18n.js';
import { CAPTURE, DNS_PROTOS, DNS_TYPES, dnsReply, durationLabel, IPERF_MINUTES, MAX_SERVERS, PUBLIC_RESOLVERS, STARTTLS, TLS_ALPNS, TLS_GROUP_PRESETS, WEAK_NSLOOKUP, blankForm, endOf, fmtMs, hostOf, isAddress, isMac, normMac, parseBlocks, parsePing, parseTraceroute, pingVerdict, requestOf, scriptProblem } from './diagmodel.js';
import { checkBody, compareBody, stat, statGrid, tlsBody, wolBody } from './diagviews.js';
import { pingChart } from './charts.js';
import { captureBody } from './captureview.js';
import { iperfBody } from './iperfview.js';
import { dnsTraceBody } from './dnstraceview.js';
import { asnLine, asPathView, mtrBody } from './pathview.js';
import { parseAsn } from './pathmodel.js';
import { retainOutput } from './output.js';
import { banner, failure, rich, tableFrame, timeBar, working } from './parts.js';

// How often a running job is read, in milliseconds.
const READ_EVERY = 500;
// How long the tool list and interface names are reused before they are read again, in milliseconds.
const STATUS_TTL = 60000;

// The tools offered, with their labels: [id, label]. The label is also the heading of the tool's result.
const TOOLS = [['check', 'Connectivity check'], ['ping', 'Ping'], ['traceroute', 'Traceroute / MTR'], ['dns', 'DNS'], ['tls', 'TLS certificate'], ['capture', 'Packet capture'], ['iperf', 'iperf3 server'], ['wol', 'Wake-on-LAN']];

// The heading of a result for each job. The DNS entry runs three jobs: a lookup of one server (`dns`), of several (the plugin's `compare` tool) and a trace from the root servers (`trace`, chosen with the entry's Method).
const TITLES = { ...Object.fromEntries(TOOLS), traceroute: 'Traceroute', mtr: 'MTR', dns: 'DNS lookup', compare: 'DNS lookup', trace: 'DNS trace' };

// The entry of the tool list that holds a tool that has none of its own: Traceroute / MTR runs either, DNS a lookup or a trace.
const TAB_OF = { mtr: 'traceroute', trace: 'dns' };

// Whether the router has what `tool` needs (`status` is the plugin's answer).
const available = (status, tool) => {
  const has = status.tools ?? {};
  return { ping: has.ping, traceroute: has.traceroute || has.mtr, mtr: has.mtr, dns: Boolean(status.dns_tool), trace: has.kdig, check: has.ping && Boolean(status.dns_tool), tls: has.openssl, capture: Boolean(status.capture), iperf: Boolean(status.iperf), wol: Boolean(status.wol) }[tool];
};

// The tools whose host the page remembers and suggests, and how many recent hosts it keeps.
const HOST_TOOLS = ['check', 'ping', 'traceroute', 'mtr', 'tls', 'capture'];
const RECENT_HOSTS = 8;

// The select value of "Another MAC address…" in the Wake-on-LAN host list.
const WOL_OTHER = '__other';

// The last tool list and interface names read from the plugin, and when.
let cached = null;
let cachedAt = 0;

// The state of the page: the form, the error under it, the current job with its poll timer (and whether a read is under way)
// and result element, whether a button elsewhere asked for a run (`autorun`), the plugin's last `status`, whether the
// result's "Raw output" is open, what each tool's form and last result looked like when another tool was chosen (`saved`, so a tool
// comes back as it was left), and the hosts run before (`recent`, newest first).
export const newDiag = () => ({ form: blankForm(), formError: null, job: null, timer: null, polling: false, resultEl: null, autorun: false, autoPtr: false, status: null, rawOpen: false, saved: {}, recent: [] });

// Reads what the router can run (the tools, the DNS tool it would use, its interfaces), reusing the last answer for a
// minute because it does not change while the page is open.
export async function loadDiag() {
  if (!cached || Date.now() - cachedAt > STATUS_TTL) {
    cached = await ubus('flab.diag', 'status');
    cachedAt = Date.now();
  }
  return { status: cached };
}

//#region Running a job

// Seconds a job has been running, or ran for.
const elapsed = job => Math.max(0, Math.round(((job.t1 ?? Date.now()) - job.t0) / 1000));

// The plugin's refusal in the page's language: a sentence with values comes with its template (`key`) and values (`vars`).
const refusal = r => (r.key ? t(r.key, r.vars) : t(r.error));

// The command line the plugin reports; the words it adds to one are translated the same way.
const commandOf = r => (r.command_key ? t(r.command_key, r.command_vars) : r.command);

// Starts a job from the form. A refused request (the plugin checks everything again) becomes the job's error.
async function start(state) {
  const d = state.diag;
  if (d.job?.running) return;
  if (d.form.tool === 'wol' && !d.form.wolOther && d.status?.hosts?.length && !hostOf(d.status.hosts, d.form.host)) {
    d.formError = t('Choose a host from the list, or pick "Another MAC address…" and enter one.');
    return state.rerender();
  }
  const req = requestOf(d.form);
  if (req.error) { d.formError = req.error; return state.rerender(); }
  d.formError = null;
  if (req.args.host && HOST_TOOLS.includes(req.args.tool)) d.recent = [req.args.host, ...d.recent.filter(x => x !== req.args.host)].slice(0, RECENT_HOSTS);
  const job = {
    tool: req.args.tool, host: req.args.tool === 'iperf' || req.args.tool === 'capture' ? '' : req.args.host ?? req.args.mac ?? cached?.check_host ?? 'example.com', id: null, command: '', text: '', size: 0, running: true, exit: null, stopped: false, stopRequested: false, timedOut: false, error: null, limit: null, t0: Date.now(), t1: null,
    name: req.args.sni ?? (isAddress(req.args.host) ? null : req.args.host), target: req.args.port ? `${req.args.host}:${req.args.port}` : req.args.host, total: req.args.servers?.length ?? null,
    port: req.args.port ?? null, sni: req.args.sni ?? null, proto: req.args.proto ?? null,
    dnsType: req.args.type ?? null, asn: Boolean(req.args.asn), iperf: req.args.tool === 'iperf' ? { port: req.args.port ?? d.status?.iperf?.port ?? 5201, bind: req.args.bind ?? null, minutes: req.args.minutes } : null,
  };
  // The connectivity check's port and optional source interface are shown with its host; without a host the plugin's default name is used.
  if (req.args.tool === 'check') {
    job.port = req.args.port ?? null;
    job.source = req.args.source ?? null;
    job.target = job.port ? `${job.host}:${job.port}` : job.host;
    if (job.source) job.target = t('{target} via {iface}', { target: job.target, iface: job.source });
  }
  // A packet capture remembers what it was asked for, to say how it ended and to name the file.
  if (req.args.tool === 'capture') {
    const a = req.args;
    job.cap = { iface: a.iface, seconds: a.seconds, packets: a.packets, snaplen: a.snaplen, filter: [a.proto, a.host && `host ${a.host}`, a.port && `port ${a.port}`, a.filter && (a.proto || a.host || a.port ? `(${a.filter})` : a.filter)].filter(Boolean).join(' and ') };
  }
  d.job = job;
  state.rerender();
  // Waking a host is one quick call, not a job to follow: its answer is the whole result.
  if (req.args.tool === 'wol') {
    try {
      const r = await ubus('flab.diag', 'wake', { mac: req.args.mac, ...(req.args.iface ? { iface: req.args.iface } : {}) });
      job.wake = r;
      job.command = commandOf(r) ?? '';
      job.text = retainOutput('', r.output).text;
      job.exit = r.ok ? 0 : 1;
      if (!r.ok) job.error = refusal(r);
    } catch (e) {
      job.error = failure(e);
    }
    job.running = false; job.t1 = Date.now();
    return state.rerender();
  }
  try {
    const r = await ubus('flab.diag', 'start', req.args);
    if (!r.ok) { job.running = false; job.error = refusal(r); job.t1 = Date.now(); }
    else { job.id = r.id; job.command = commandOf(r); job.limit = r.limit; }
  } catch (e) {
    job.running = false; job.error = failure(e); job.t1 = Date.now();
  }
  if (job.running && d.job !== job) release(job.id);
  else if (job.running) track(state);
  else state.rerender();
}

// Asks the router to end a job nobody follows any more (the page started another one meanwhile); a failure is ignored because
// the plugin also ends every job at its time limit.
const release = id => { ubus('flab.diag', 'stop', { id }).catch(() => {}); };

// Asks the router to end the running job; the next read reports it as stopped. The job notes that the user asked, because a
// server that ends on a TERM (iperf3) reports a clean exit that would otherwise look like a normal end.
async function stop(state) {
  const job = state.diag.job;
  if (!job?.id || !job.running) return;
  job.stopRequested = true;
  try { await ubus('flab.diag', 'stop', { id: job.id }); } catch { /* the next read shows what happened */ }
}

// Cancels a pending job-poll timer (and suppresses rescheduling from an in-flight read) when leaving the Toolbox route;
// the running job itself keeps its state and resumes on the next view.
export function pauseDiag(state) {
  state.diag.unmounted = true;
  clearTimeout(state.diag.timer);
  state.diag.timer = null;
}

// Reads the job every READ_EVERY ms until it ends, repainting the result each time. It stops by itself when the job
// ends, and when the page is no longer showing it (the job then keeps its state and resumes on the next view). Exported for the
// polling tests.
export function track(state) {
  const d = state.diag;
  d.unmounted = false;
  if (d.timer || d.polling) return;
  // One poll: appends the new output, repaints, and schedules the next poll while the job runs. `d.polling` covers the read
  // itself, so a redraw during it (which calls track again) cannot start a second chain that would append the same chunk twice.
  const tick = async () => {
    const job = d.job;
    d.timer = null;
    if (!job?.running || !job.id) return;
    if (!d.resultEl?.isConnected) return;
    d.polling = true;
    try {
      const r = await ubus('flab.diag', 'read', { id: job.id, from: job.size });
      if (!r.ok) { job.running = false; job.error = t(r.error); }
      else {
        const retained = retainOutput(job.text, r.text);
        job.text = retained.text;
        job.size = r.size;
        // Drain already-finished jobs too: "truncated" historically means another chunk remains.
        job.running = r.running || r.truncated;
        job.exit = r.exit;
        job.stopped = r.stopped;
        job.timedOut = r.timed_out;
        if (retained.limited || (r.output_limited && !r.truncated)) {
          if (r.running) {
            try { await ubus('flab.diag', 'stop', { id: job.id }); } catch { /* the server also caps every job */ }
          }
          job.running = false;
          job.error = t('Output limit reached. The diagnostic was stopped and its output was truncated.');
        }
      }
    } catch (e) {
      job.running = false; job.error = failure(e);
    } finally {
      d.polling = false;
    }
    // A reply that was overtaken by a new job (discardJob) must not paint or schedule a second polling chain; the new job, if
    // it is running already, takes over.
    if (d.job !== job) return track(state);
    if (!job.running) job.t1 = Date.now();
    if (job.running && !d.unmounted) { paint(state); d.timer = setTimeout(tick, READ_EVERY); }
    else state.rerender();
  };
  d.timer = setTimeout(tick, 250);
}

// Repaints the result card's content from the job.
function paint(state) {
  const d = state.diag;
  if (d.resultEl?.isConnected) d.resultEl.replaceChildren(...resultNodes(d, state));
}

//#endregion

//#region The form

// What each tool is for, with the icon of its entry in the tool list: [icon, one line].
const TOOL_INFO = {
  check: ['check-circle', 'Is the router online? Follows the route, the name lookups and a secure connection, and says where it breaks.'],
  ping: ['activity', 'How fast and how reliably a host answers: round trip, jitter and loss, live.'],
  traceroute: ['signpost-split', 'The routers a packet crosses on its way to a host, with the delay and loss of each.'],
  dns: ['globe2', 'Look a name up, compare servers, or follow it from the root servers down.'],
  tls: ['shield-lock', 'The TLS session and the certificate chain a server sends, with the expiry of each.'],
  capture: ['broadcast', 'Record packets on an interface, see who talks to whom, and download the capture.'],
  iperf: ['hdd-network', 'Measure the throughput between a computer and the router.'],
  wol: ['power', 'Wake a host that is switched off with a magic packet.'],
};

// The tools of each group of the tool list, in order; a group with no available tool is left out.
const GROUPS = [['Reachability', ['check', 'ping', 'traceroute']], ['Names and certificates', ['dns', 'tls']], ['Traffic', ['capture', 'iperf']], ['Wake', ['wol']]];

// The tool list: Tabler's settings-page navigation, a list group with a heading per group and, for each tool, its icon, name and what it is for. Options
// are [value, label]; a click picks one.
function toolNav(options, value, onpick, disabled) {
  const item = ([v, label]) => h('button', {
    type: 'button', role: 'tab', ariaSelected: String(v === value), disabled,
    className: `seg-tab list-group-item list-group-item-action d-flex align-items-center gap-3${v === value ? ' active' : ''}`, onclick: () => { if (v !== value) onpick(v); },
  }, h('span', { className: `avatar avatar-sm flex-shrink-0 ${v === value ? 'bg-primary text-primary-fg' : 'bg-primary-lt'}` }, icon(TOOL_INFO[v][0], 18)),
  h('span', { className: 'd-flex flex-column text-start min-w-0' }, h('span', { className: 'rt-tool-name fw-medium' }, t(label)), h('span', { className: 'small text-secondary d-none d-xl-block' }, t(TOOL_INFO[v][1]))));
  const groups = GROUPS.map(([title, ids]) => [title, options.filter(([v]) => ids.includes(v))]).filter(([, g]) => g.length);
  return h('div', { className: 'card' }, h('div', { className: 'rt-seg list-group list-group-flush', role: 'tablist', ariaLabel: t('Tool') },
    groups.flatMap(([title, g]) => [h('div', { className: 'list-group-header' }, t(title)), ...g.map(item)])));
}

// What the tool is, under its title: always shown (not folded), with the cautions that matter. The element carries `rt-about` so that the form can put it first.
const about = (...kids) => h('p', { className: 'rt-about text-secondary mb-0' }, ...kids);

// One labeled input or select of the form (`control` is the element; `title` is the hint shown on hover); `col` is the label's
// column in the form's row.
function field(label, title, control, className = '', col = 'col-sm-6 col-lg-4 col-xl-3') {
  return h('label', { className: `rt-field ${col} ${className}`.trim(), title }, h('span', { className: 'form-label' }, label), control);
}

// A text or number input bound to form[key].
function textInput(state, key, { placeholder = '', mono: m = false, disabled = false, type = 'text', width = '' } = {}) {
  const input = h('input', {
    className: `form-control form-control-sm ${m ? 'font-monospace' : ''}`.trim(), type, placeholder, value: state.diag.form[key], spellcheck: false, autocomplete: 'off', disabled,
    oninput: e => { state.diag.form[key] = e.target.value; },
    onkeydown: onEnter(() => start(state)),
  });
  if (width) input.style.maxWidth = width;
  return input;
}

// A select bound to form[key]; options are [value, label].
function selectInput(state, key, options, disabled = false) {
  const select = h('select', { className: 'form-select form-select-sm', disabled, onchange: e => {
    state.diag.form[key] = e.target.value;
    if (key === 'type') state.diag.autoPtr = false;
    state.rerender();
  } },
    options.map(([value, label]) => h('option', { value }, label)));
  select.value = state.diag.form[key];
  return select;
}

// Known-device picker for packet captures: fills either the IP filter (`form.host`) or a Layer-2 MAC filter
// (`ether host <mac>` in `form.capFilter`, which also catches DHCP/ARP before the device has an IP) and picks its interface.
function captureDevicePicker(state, status, disabled) {
  const hosts = status.hosts ?? [];
  if (!hosts.length) return null;
  const f = state.diag.form;
  const devices = status.devices ?? [];
  const etherRe = /^ether host ([0-9a-f:]{17})$/i;
  const items = list => list.flatMap(x => {
    const name = x.name ?? t('unnamed');
    return [
      x.ip ? h('option', { value: `ip:${x.mac}` }, `${name} · ${x.ip} (IP)`) : null,
      h('option', { value: `mac:${x.mac}` }, `${name} · ${x.mac} (MAC)`),
    ].filter(Boolean);
  });
  const group = (title, list) => (list.length ? h('optgroup', { label: title }, items(list)) : null);
  const select = h('select', { className: 'form-select form-select-sm', disabled, onchange: e => {
    const v = e.target.value;
    if (!v) {
      f.host = '';
      if (etherRe.test(f.capFilter.trim())) f.capFilter = '';
    } else {
      const [mode, mac] = [v.slice(0, v.indexOf(':')), v.slice(v.indexOf(':') + 1)];
      const hit = hostOf(hosts, mac);
      if (hit?.dev && devices.includes(hit.dev)) f.capIface = hit.dev;
      if (mode === 'ip' && hit?.ip) {
        f.host = hit.ip;
        if (etherRe.test(f.capFilter.trim())) f.capFilter = '';
      } else if (mode === 'mac' && hit?.mac) {
        f.host = '';
        f.capFilter = `ether host ${hit.mac}`;
      }
    }
    state.rerender();
  } },
  h('option', { value: '' }, t('all / manual')),
  group(t('Reservations'), hosts.filter(x => x.reserved)),
  group(t('Seen on the network'), hosts.filter(x => !x.reserved)));
  const macMatch = f.capFilter.trim().match(etherRe);
  const byMac = !f.host && macMatch ? hostOf(hosts, macMatch[1]) : null;
  const byIp = f.host ? hosts.find(x => x.ip === f.host.trim()) : null;
  select.value = byMac ? `mac:${byMac.mac}` : byIp ? `ip:${byIp.mac}` : '';
  return field(t('Device (optional)'), t('Pick a known client by IP address or by MAC address (MAC also catches DHCP and ARP before an IP is assigned)'), select);
}

// The source field: a select of "automatic" and the router's interface names (a value already in the form that is not one of
// them, such as an address, is kept as an extra choice).
function sourceInput(state, status, disabled) {
  const devices = status.devices ?? [];
  const current = state.diag.form.source;
  const extra = current && !devices.includes(current) ? [current] : [];
  return selectInput(state, 'source', [['', t('automatic')], ...[...devices, ...extra].map(d => [d, d])], disabled);
}

// The Run button (`label` reads "Start server" for the iperf3 server); it is disabled for a login that may not start
// diagnostics.
function runButton(state, allowed, label = t('Run')) {
  return button(label, 'play-fill', () => start(state), 'btn-primary', { disabled: !allowed });
}

// The server choices of the DNS lookup: the router's own resolver, the ones it asks upstream, three public ones, and a
// free field for one more. A box toggles the server in form.servers (at most MAX_SERVERS); one server is a plain lookup,
// two or more are compared.
function serverPicker(state, status, disabled) {
  const f = state.diag.form;
  const upstream = status.upstream ?? [];
  const choices = [['router', t('The router\'s resolver')], ...upstream.filter(a => !PUBLIC_RESOLVERS.some(([p]) => p === a)).map(a => [a, t('{address} (upstream)', { address: a })]), ...PUBLIC_RESOLVERS.map(([a, name]) => [a, `${a} (${name})`])];
  const boxes = choices.map(([value, label]) => {
    const box = h('input', { type: 'checkbox', className: 'form-check-input', checked: f.servers.includes(value), disabled, onchange: e => {
      f.servers = e.target.checked ? [...f.servers, value] : f.servers.filter(s => s !== value);
    } });
    return h('label', { className: 'rt-check form-check form-check-inline mb-0' }, box, h('span', { className: 'form-check-label' }, label));
  });
  return h('div', { className: 'rt-servers vstack gap-2 mt-3' }, h('span', { className: 'text-secondary small' }, t('Servers to ask (up to {max}): one for a plain lookup, two or more to compare', { max: MAX_SERVERS })), h('div', { className: 'd-flex flex-wrap row-gap-1 column-gap-3' }, boxes),
    h('div', { className: 'row' }, field(t('One more (optional)'), t('Any other DNS server, by address or name'), textInput(state, 'extraServer', { placeholder: t('e.g. 192.168.1.53'), mono: true, disabled }))));
}

// The host choice of Wake-on-LAN: a list of the hosts the router knows (its DHCP reservations first, then the other hosts it
// has seen), and "Another MAC address…", which brings up a text field. Without any known host only the text field shows.
function wolPicker(state, status, disabled) {
  const f = state.diag.form;
  const hosts = status.hosts ?? [];
  if (!hosts.length) f.wolOther = true;
  // The option label of a host: name, address and MAC address, whichever are known.
  const text = host => [host.name ?? t('unnamed'), host.ip, host.mac].filter(Boolean).join(' · ');
  // An option group titled `title` for the hosts in `list`; null when there are none.
  const group = (title, list) => (list.length ? h('optgroup', { label: title }, list.map(x => h('option', { value: x.mac }, text(x)))) : null);
  const input = textInput(state, 'host', { placeholder: 'aa:bb:cc:dd:ee:ff', mono: true, disabled });
  if (!hosts.length) return input;
  const select = h('select', { className: 'form-select form-select-sm', disabled, onchange: e => {
    f.wolOther = e.target.value === WOL_OTHER;
    f.host = f.wolOther || !e.target.value ? '' : e.target.value;
    state.rerender();
  } },
  h('option', { value: '' }, t('Choose a host…')),
  group(t('Reservations'), hosts.filter(x => x.reserved)),
  group(t('Seen on the network'), hosts.filter(x => !x.reserved)),
  h('option', { value: WOL_OTHER }, t('Another MAC address…')));
  select.value = f.wolOther ? WOL_OTHER : (hostOf(hosts, f.host) ? normMac(f.host) : '');
  return [select, f.wolOther ? input : null];
}

// The host suggestions of a tool, as [value, hint] pairs: the hosts run before, then the names and addresses of the clients the router
// knows. A capture takes addresses only.
function hostChoices(d, status, tool) {
  if (!HOST_TOOLS.includes(tool)) return [];
  const seen = new Set();
  const out = [];
  const add = (value, hint) => { if (value && !seen.has(value)) { seen.add(value); out.push([value, hint]); } };
  if (tool !== 'capture') for (const x of d.recent) add(x, t('recent'));
  for (const x of status.hosts ?? []) {
    if (tool !== 'capture') add(x.name, x.ip ?? '');
    add(x.ip, x.name ?? '');
  }
  return out.slice(0, 60);
}

// Chooses the tool `v` in the tool list (`tab` is the entry being left): the form and result of the tool being left are kept, and the ones of `v` come back as they
// were left (a tool seen for the first time starts from the current form, with an empty result).
function pickTool(state, tab, v) {
  const d = state.diag;
  const f = d.form;
  d.saved[tab] = { form: { ...f, servers: [...f.servers] }, job: d.job };
  const kept = d.saved[v];
  if (kept) {
    Object.assign(f, kept.form, { servers: [...kept.form.servers] });
    d.job = kept.job;
  } else {
    f.tool = v === 'traceroute' && d.status?.tools?.mtr ? 'mtr' : v;
    d.job = null;
    if (v === 'wol' && !isMac(f.host)) f.host = '';
    if (v === 'capture' && !isAddress(f.host)) f.host = '';
  }
  d.formError = null;
  state.rerender();
}

// The tools this router offers and the list entry of the chosen one (the tool is corrected when the router lacks what it needs).
function toolsOf(state, status) {
  const f = state.diag.form;
  const tools = TOOLS.filter(([id]) => available(status, id));
  if (f.tool === 'trace' && !available(status, 'trace')) f.tool = 'dns';
  if (f.tool === 'mtr' && !status.tools?.mtr) f.tool = 'traceroute';
  if (f.tool === 'traceroute' && !status.tools?.traceroute && status.tools?.mtr) f.tool = 'mtr';
  const tab = TAB_OF[f.tool] ?? f.tool;
  if (!tools.some(([id]) => id === tab) && tools.length) f.tool = tools[0][0];
  return { tools, tab: TAB_OF[f.tool] ?? f.tool };
}

// The form card: the tool's name and purpose, the host and the options that tool has, the cautions, and Run / Stop.
function formCard(state, status) {
  const d = state.diag;
  const f = d.form;
  const running = Boolean(d.job?.running);
  const allowed = can('flab.diag', f.tool === 'wol' ? 'wake' : 'start');
  const { tab } = toolsOf(state, status);
  // A capture starts on the LAN bridge when the router has one, otherwise on every interface.
  if (f.tool === 'capture' && !f.capIface) f.capIface = (status.devices ?? []).includes('br-lan') ? 'br-lan' : 'any';
  // The address family field, shared by the tools that resolve names.
  const family = () => field(t('Address family'), t('Force IPv4 or IPv6 name resolution'), selectInput(state, 'family', [['', t('automatic')], ['4', 'IPv4'], ['6', 'IPv6']], running));
  // The DNS entry's method: ask servers (lookup and comparison), or follow the delegations from the root servers (trace, which needs kdig).
  const method = () => available(status, 'trace') ? field(t('Method'), t('Ask one or more servers for the answer, or trace it from the root servers down to the zone\'s own server, step by step'), h('select', {
    className: 'form-select form-select-sm', disabled: running,
    onchange: e => { f.tool = e.target.value; if (f.tool === 'trace' && f.type === 'PTR') f.type = 'A'; d.formError = null; state.rerender(); },
  }, [['dns', t('ask servers')], ['trace', t('trace from the root')]].map(([value, label]) => h('option', { value, selected: f.tool === value }, label)))) : null;
  // The Traceroute / MTR entry's method: MTR (repeated rounds, with loss and delay per hop) or a single traceroute pass, when the router has both.
  const routeMethod = () => status.tools?.mtr && status.tools?.traceroute ? field(t('Method'), t('MTR probes every hop for several rounds and shows its loss and delay, which tells a router that limits its replies from a real fault; traceroute makes one pass and lists every router of a load-balanced hop'), h('select', {
    className: 'form-select form-select-sm', disabled: running,
    onchange: e => { f.tool = e.target.value; d.formError = null; state.rerender(); },
  }, [['mtr', t('MTR (rounds)')], ['traceroute', t('Traceroute (one pass)')]].map(([value, label]) => h('option', { value, selected: f.tool === value }, label)))) : null;
  // The optional source field (the interface the probes leave from), shared by ping and traceroute.
  const source = () => field(t('From'), t('The interface the probes leave from; automatic lets the routing table decide'), sourceInput(state, status, running));

  const dnsProtos = status.dns_protos ?? ['udp'];
  if (f.dnsProto && !dnsProtos.includes(f.dnsProto)) f.dnsProto = '';
  let typeSelect = null;

  const names = () => field(t('Host names'), t('Look up the name of every router that answers. It shows who runs each hop, but is slower when the resolver has no reverse records'), selectInput(state, 'resolve', [['', t('addresses only')], ['1', t('look up names')]], running));
  const lookUp = () => [['1', t('look up')], ['', t('off')]];
  const labelled = list => list.map(([value, label]) => [value, t(label)]);
  const options = f.tool === 'ping' ? [
    field(t('Pings'), t('How many echo requests to send (1 to {max}), one a second', { max: status.max_pings ?? 60 }), textInput(state, 'count', { type: 'number', disabled: running })),
    field(t('Size (bytes)'), t('The payload size (0 to 1400)'), textInput(state, 'size', { type: 'number', disabled: running })),
    family(), source(),
  ] : f.tool === 'traceroute' ? [
    routeMethod(),
    field(t('Max hops'), t('The most routers to trace (1 to 30)'), textInput(state, 'hops', { type: 'number', disabled: running })),
    field(t('Probes per hop'), t('How many probes each router gets (1 to 3)'), textInput(state, 'probes', { type: 'number', disabled: running })),
    field(t('Probe type'), t('UDP probes are the traditional kind; ICMP passes some firewalls that block UDP'), selectInput(state, 'method', [['udp', 'UDP'], ['icmp', 'ICMP echo']], running)),
    names(),
    status.asn ? field(t('Networks (AS)'), t('Look up which network (autonomous system) and organization each router that answered belongs to, from Team Cymru\'s DNS service, asked through the router\'s resolver'), selectInput(state, 'asn', lookUp(), running)) : null,
    family(), source(),
  ] : f.tool === 'mtr' ? [
    routeMethod(),
    field(t('Rounds'), t('How many probes each hop gets, one a second ({min} to {max})', { min: status.mtr_cycles?.[0] ?? 3, max: status.mtr_cycles?.[1] ?? 60 }), textInput(state, 'cycles', { type: 'number', disabled: running })),
    field(t('Probe type'), t('ICMP echo is what mtr sends by default; UDP passes some firewalls that block ICMP; TCP SYN passes a firewall that only lets web traffic through (to the port you give)'), selectInput(state, 'mtrMethod', [['icmp', 'ICMP echo'], ['udp', 'UDP'], ['tcp', 'TCP SYN']], running)),
    f.mtrMethod !== 'icmp' ? field(t('Port'), f.mtrMethod === 'tcp' ? t('The TCP port to connect to (80 when empty)') : t('The UDP destination port; empty lets mtr pick one per probe'), textInput(state, 'mtrPort', { type: 'number', placeholder: f.mtrMethod === 'tcp' ? '80' : t('automatic'), disabled: running })) : null,
    f.mtrMethod !== 'tcp' ? field(t('Size (bytes)'), t('The packet size with its headers (28 to 1400); empty uses the 64 bytes mtr sends by default'), textInput(state, 'mtrSize', { type: 'number', placeholder: '64', disabled: running })) : null,
    names(),
    status.asn ? field(t('Networks (AS)'), t('Look up which network (autonomous system) and organization each router that answered belongs to, from Team Cymru\'s DNS service, asked through the router\'s resolver once the run has ended'), selectInput(state, 'asn', lookUp(), running)) : null,
    family(), source(),
  ] : f.tool === 'check' ? [
    field(t('Port'), t('The port of the last step. 443 (the default) is a TLS handshake; another port is a TCP connection, which is also judged as TLS when the service speaks it'), textInput(state, 'checkPort', { type: 'number', placeholder: '443', disabled: running })),
    source(),
  ] : f.tool === 'dns' ? [
    method(),
    field(t('Record type'), t('The kind of DNS record to ask for (entering an IP address switches to PTR automatically)'), (typeSelect = selectInput(state, 'type', DNS_TYPES.map(x => [x, x]), running))),
    dnsProtos.length > 1 ? field(t('Protocol'), t('Query over UDP or TCP on port 53, or encrypted DNS (DoT/DoQ/DoH) via kdig when the chosen server supports it'), selectInput(state, 'dnsProto', labelled(DNS_PROTOS.filter(([p]) => !p || dnsProtos.includes(p))), running)) : null,
  ] : f.tool === 'trace' ? [
    method(),
    field(t('Record type'), t('The kind of DNS record to look up'), selectInput(state, 'type', DNS_TYPES.filter(x => x !== 'PTR').map(x => [x, x]), running)),
    field(t('Address family'), t('Ask the servers over IPv4 or IPv6'), selectInput(state, 'family', [['', 'IPv4'], ['6', 'IPv6']], running)),
  ] : f.tool === 'tls' ? [
    field(t('Port'), t('The TCP port to connect to (default 443)'), textInput(state, 'port', { type: 'number', placeholder: '443', disabled: running })),
    field(t('Server name (optional)'), t('The name to ask the server for (SNI) and to check the certificate against. Enter it when the host is an IP address and the certificate is for a name, or when the name differs from the host'), textInput(state, 'sni', { placeholder: t('same as the host'), mono: true, disabled: running })),
    field('STARTTLS', t('Start in plain text and upgrade to TLS, as mail and FTP servers do'), selectInput(state, 'starttls', [['', t('none (TLS from the start)')], ...STARTTLS.map(s => [s, s.toUpperCase()])], running)),
    field('ALPN', t('Application-layer protocols to offer in ClientHello (e.g. h2 and http/1.1 for HTTPS servers)'), selectInput(state, 'tlsAlpn', labelled(TLS_ALPNS), running)),
    field(t('Key exchange'), t('Which key-exchange groups to offer in ClientHello'), selectInput(state, 'tlsGroups', labelled(TLS_GROUP_PRESETS.filter(([k]) => !k || k === 'classical' || status.tls_pq !== false)), running)),
  ] : f.tool === 'iperf' ? [
    field(t('Run for'), t('The server stops by itself after this time'), selectInput(state, 'minutes', [...IPERF_MINUTES].sort((a, b) => a - b).map(m => [String(m), tn('{n} minute', '{n} minutes', m)]), running)),
    field(t('Port'), t('The TCP and UDP port the server listens on (1024 to 65535, default 5201)'), textInput(state, 'iperfPort', { type: 'number', placeholder: '5201', disabled: running })),
    field(t('Listen on'), t('Every address of the router (the firewall decides who can connect), or just one of them'), selectInput(state, 'bind', [['', t('every address')], ...(status.iperf?.addresses ?? []).map(a => [a.ip, `${a.ip} (${a.iface}${a.zone ? `, ${a.zone}` : ''})`])], running)),
  ] : f.tool === 'capture' ? [
    captureDevicePicker(state, status, running),
    field(t('Interface'), t('Where to listen: one network device, or every interface at once (any)'), selectInput(state, 'capIface', [['any', t('all interfaces (any)')], ...(status.devices ?? []).map(x => [x, x])], running)),
    field(t('Protocol'), t('Only packets of this protocol'), selectInput(state, 'capProto', [['', t('all')], ...CAPTURE.protos], running)),
    !f.capProto || f.capProto === 'tcp' || f.capProto === 'udp' ? field(t('Port'), t('Only packets to or from this port'), textInput(state, 'capPort', { type: 'number', placeholder: t('any'), disabled: running })) : null,
    field(t('Advanced filter (optional)'), t('A tcpdump (BPF) expression, combined with the choices above by "and". Examples: not port 443 · host 10.0.0.1 or host 10.0.0.2 · tcp[tcpflags] & tcp-syn != 0 · net 192.168.1.0/24 and not arp'), textInput(state, 'capFilter', { placeholder: t('e.g. not port 443'), mono: true, disabled: running }), 'rt-capfilter', 'col-sm-12 col-lg-8 col-xl-6'),
    field(t('Duration'), t('The capture stops by itself after this time'), selectInput(state, 'capSeconds', CAPTURE.seconds.map(s => [String(s), s < 60 ? t('{n} seconds', { n: s }) : tn('{n} minute', '{n} minutes', s / 60)]), running)),
    field(t('Packets'), t('It also stops after this many packets'), selectInput(state, 'capPackets', CAPTURE.packets.map(n => [String(n), n.toLocaleString(getLocale())]), running)),
    field(t('Keep per packet'), t('How much of each packet is stored. Headers are enough to see who talks to whom; whole packets also keep what is not encrypted'), selectInput(state, 'capSnap', [['96', t('headers only (96 bytes)')], ['256', t('256 bytes')], ['1514', t('whole packets (1514 bytes)')]], running)),
  ] : f.tool === 'wol' ? [
    field(t('Interface'), t('The network the host is on. Automatic uses the interface the router last saw the host on, or br-lan'), selectInput(state, 'iface', [['', t('automatic')], ...(status.devices ?? []).map(x => [x, x])], running)),
  ] : [];

  const weak = f.tool === 'dns' && status.dns_tool === 'nslookup' && WEAK_NSLOOKUP.includes(f.type);
  const hostLabel = f.tool === 'check' ? t('Host to test (optional)') : f.tool === 'capture' ? t('Host to filter on (optional)') : f.tool === 'dns' ? t('Name to look up') : f.tool === 'trace' ? t('Name to trace') : f.tool === 'wol' ? t('Host to wake') : t('Host or address');
  const hostHint = f.tool === 'check' ? t('The name used for the DNS and TLS steps ({host} by default)', { host: status.check_host ?? 'example.com' }) : f.tool === 'capture' ? t('Only packets to or from this IP address (an address, not a name)') : f.tool === 'dns' ? t('The name every server is asked about (an address for a PTR lookup)') : f.tool === 'trace' ? t('The name whose path from the root servers is traced') : f.tool === 'wol' ? t('A host the router knows: its DHCP reservations first, then the other hosts it has seen. Or enter another MAC address') : t('The name or address to probe');
  const hostHolder = f.tool === 'check' ? (status.check_host ?? 'example.com') : f.tool === 'capture' ? t('e.g. 192.168.1.50') : f.tool === 'wol' ? 'aa:bb:cc:dd:ee:ff' : f.tool === 'trace' ? t('e.g. www.example.com') : t('e.g. example.com or 1.1.1.1');
  const choices = hostChoices(d, status, f.tool);
  const hostInput = textInput(state, 'host', { placeholder: hostHolder, mono: true, disabled: running });
  if (f.tool === 'dns') {
    hostInput.addEventListener('input', e => {
      const v = e.target.value.trim();
      if (isAddress(v) && (f.type === 'A' || f.type === 'AAAA')) {
        f.type = 'PTR'; d.autoPtr = true; if (typeSelect) typeSelect.value = 'PTR';
      } else if (!isAddress(v) && d.autoPtr && f.type === 'PTR') {
        f.type = 'A'; d.autoPtr = false; if (typeSelect) typeSelect.value = 'A';
      }
    });
  }
  if (choices.length) hostInput.setAttribute('list', 'rt-host-list');
  const hostControl = f.tool === 'wol' ? wolPicker(state, status, running)
    : choices.length ? [hostInput, h('datalist', { id: 'rt-host-list' }, choices.map(([value, label]) => h('option', { value, label })))] : hostInput;
  const serving = f.tool === 'iperf';
  const capturing = f.tool === 'capture';
  const freeMb = status.capture?.tmp_free_kb != null ? Math.round(status.capture.tmp_free_kb / 1024) : null;
  // An explanation or caution line under the form: an icon and muted text.
  const note = (iconName, text) => h('div', { className: 'rt-note d-flex align-items-center gap-2 text-secondary' }, icon(iconName), text);
  const notes = [
    d.formError ? banner(d.formError) : null,
    !allowed ? banner(t('This login is not allowed to run diagnostics.')) : null,
    weak ? note('info-circle', t('This router only has busybox nslookup, which cannot show {type} records in full. Installing bind-dig, knot-dig or ldns-drill gives complete answers.', { type: f.type })) : null,
    ['dns', 'check'].includes(f.tool) && status.dns_tool && status.dns_tool !== 'nslookup' ? note('info-circle', t('Using {tool}.', { tool: ['tls', 'quic', 'https'].includes(f.dnsProto) && f.tool === 'dns' ? 'kdig' : status.dns_tool })) : null,
    capturing ? note('exclamation-triangle', freeMb != null ? t('A capture sees everyone\'s traffic, including what is not encrypted (stored in /tmp: {mb} MB available), so keep the filter narrow and the capture short.', { mb: freeMb }) : t('A capture sees everyone\'s traffic, including what is not encrypted, so keep the filter narrow and the capture short.')) : null,
    f.tool === 'ping' ? about(t('Sends echo requests to a host and shows how many were answered, the fastest, average and slowest round trip and the jitter, updating as it runs, with a chart of every ping. A gap in the sequence numbers is a lost packet. Use it to see whether a host is reachable and how fast; the interface in "From" chooses where the packets leave, and the address family forces IPv4 or IPv6.')) : null,
    f.tool === 'traceroute' ? about(t('Lists the routers a packet crosses on its way to a host, one row per hop as it arrives, with the round-trip time of each probe (* is a lost probe) and the routers that answered. A hop that says "no reply" is a router that does not answer such probes, not necessarily a fault. "Networks (AS)" adds which network and organization each public router belongs to.')) : null,
    f.tool === 'dns' ? about(t('Asks the DNS servers you tick for a record of a name (entering an IP address switches to a PTR reverse lookup) over UDP, TCP or encrypted DNS (DoT/DoQ/DoH when kdig supports them), and shows the answers, the server that replied and its output. Tick two or more servers to compare response times and DNSSEC validation; different answers are normal for CDN names. The Method "trace from the root" follows the delegations instead.')) : null,
    f.tool === 'tls' ? about(t('Connects to a host and port and shows the TLS session (protocol, cipher, key exchange, ALPN and whether the key exchange is post-quantum), what the router offered in ClientHello versus what the server picked, and the certificates exactly as the server sent them, with a picture of the chain and when each certificate expires. Use Server name when it differs from the host, STARTTLS for mail and FTP servers that begin in plain text, ALPN to offer application protocols such as HTTP/2 (h2) and HTTP/1.1 on HTTPS ports (leave on none for non-HTTP services), and Key exchange to choose which curves or post-quantum (PQ) ML-KEM groups ClientHello offers (OpenSSL default, all post-quantum + classical, post-quantum only or classical only).')) : null,
    f.tool === 'check' ? about(t('Walks down the stack: default route (or the route on the interface chosen in "From"), next hop, internet, DNS (through the router and a public resolver), IPv6 and a connection to the host (a secure one on port 443; with another port, a plain TCP connection unless the service speaks TLS). About 15 seconds.')) : null,
    f.tool === 'trace' ? about(t('Asks a root server, then the servers it points to, down to the one that answers: the way a resolver finds a name. It shows who answered, how long each step took and the DNSSEC records on the way, and ends with what the router\'s own resolver says.')) : null,
    f.tool === 'mtr' ? about(t('Probes every hop once a second for the chosen number of rounds and keeps its loss and delay up to date, like ping and traceroute in one. Loss that does not reach the last hop is a router limiting its own replies, not a fault. It follows one path per run, so it does not show the alternatives of a load-balanced hop; Traceroute does.')) : null,
    serving ? about(t('Starts an iperf3 server on the router that stops by itself. From a computer in the network run the command shown once it listens; the test measures the path to the router (and the router\'s CPU), not to the internet.')) : null,
    capturing ? about(t('Records the packets that cross the chosen interface with tcpdump and lists them as they arrive. The capture stops by itself at the time or the packet count, is kept in the router\'s memory (the newest only, for ten minutes after it ends) and can be downloaded as a .pcap file for Wireshark. Traffic between two devices on the same switch port does not pass the router and is not seen; the page\'s own connection to the router is, when you capture its address.')) : null,
    f.tool === 'wol' ? about(status.wol === 'etherwake' ? t('Sends one magic packet as an Ethernet frame (etherwake). The host has to be switched off but connected, with Wake-on-LAN enabled in its firmware and operating system, and on the same network as the chosen interface.') : t('Sends one magic packet as a UDP broadcast to port 9 (socat). The host has to be switched off but connected, with Wake-on-LAN enabled in its firmware and operating system, and on the same network as the chosen interface.')) : null,
  ];
  const lead = notes.filter(n => n?.classList?.contains('rt-about'));
  const rest = notes.filter(n => n && !n.classList.contains('rt-about'));
  return h('div', { className: 'card' },
    h('div', { className: 'card-header' },
      h('span', { className: 'avatar avatar-sm bg-primary-lt me-3' }, icon(TOOL_INFO[tab][0], 20)),
      h('h3', { className: 'card-title' }, t(TOOLS.find(([id]) => id === tab)?.[1] ?? tab))),
    h('div', { className: 'card-body rt-diag vstack gap-3' },
      ...lead,
      h('div', { className: 'rt-diagform row g-3' },
        serving ? null : field(hostLabel, hostHint, hostControl, 'rt-host', 'col-12 col-lg-8 col-xl-6'),
        ...options),
      f.tool === 'dns' ? serverPicker(state, status, running) : null,
      rest.length ? h('div', { className: 'vstack gap-2' }, rest) : null,
      h('div', { className: 'rt-actions d-flex align-items-center gap-2 pt-3 border-top' },
        running ? button(serving ? t('Stop server') : capturing ? t('Stop capture') : t('Stop'), 'x-lg', () => stop(state)) : runButton(state, allowed, serving ? t('Start server') : capturing ? t('Start capture') : t('Run')),
        d.job && !running ? button(t('Clear'), 'trash', () => { d.job = null; d.formError = null; state.rerender(); }) : null)));
}

//#endregion

//#region The result

// The status at the top of a result: a spinner while it runs, otherwise how it ended and how long it took.
function statusBadge(job) {
  if (job.running) return working(t('Running · {s} s', { s: elapsed(job) }));
  const end = endOf(job, job.limit);
  return h('span', {}, badge(end.text, { ok: 'success', stopped: 'info', limit: 'warning', failed: 'danger' }[end.kind]), ` ${elapsed(job)} s`);
}

// The ping result: the figures, the latency chart and a verdict.
function pingBody(job) {
  const p = parsePing(job.text);
  if (p.error && !p.replies.length) return banner(t('ping failed: {error}', { error: p.error }));
  const verdict = pingVerdict(p);
  const kind = { ok: 'ok', lossy: 'warn', down: 'bad' }[verdict] ?? '';
  return h('div', { className: 'vstack gap-3' },
    statGrid([
      stat(t('Sent'), p.sent ? String(p.sent) : '–'),
      stat(t('Received'), p.sent ? String(p.sent - p.lost) : '–'),
      stat(t('Loss'), p.lossPct == null ? '–' : `${p.lossPct}%`, kind),
      stat(t('Fastest'), fmtMs(p.stats?.min)), stat(t('Average'), fmtMs(p.stats?.avg)), stat(t('Slowest'), fmtMs(p.stats?.max)),
      stat('Jitter', fmtMs(p.stats?.jitter))]),
    pingChart(p, !job.running),
    !job.running && verdict === 'down' ? banner(t('No reply from {host}. It may be down, unreachable, or it may not answer pings.', { host: p.target?.ip ?? job.host })) : null,
    !job.running && verdict === 'lossy' ? banner(t('{pct}% of the pings were lost.', { pct: p.lossPct }), 'warn') : null);
}

// The traceroute result: one row per hop with the routers that answered, the network each belongs to (when the AS lookup
// was asked for) and the round-trip times, and below the table the networks the path crosses.
function traceBody(job) {
  const trace = parseTraceroute(job.text);
  if (trace.error && !trace.hops.length) return banner(t('traceroute failed: {error}', { error: trace.error }));
  const asn = job.asn ? parseAsn(job.text) : null;
  const max = Math.max(1, ...trace.hops.map(x => x.avg ?? 0));
  const rows = trace.hops.map(hop => h('tr', { className: hop.addrs.includes(trace.target?.ip) ? 'rt-hit table-success' : '' },
    h('td', { className: 'text-end font-monospace' }, String(hop.n)),
    h('td', {}, hop.silent ? muted(t('no reply')) : h('div', { className: 'vstack gap-1' }, hop.routers.map(r => h('div', { className: 'd-flex flex-column align-items-start' },
      r.name ? [h('span', { className: 'rt-rname fw-bold', title: r.name }, r.name), h('span', { className: 'rt-raddr text-secondary font-monospace' }, r.addr)] : mono(r.addr), asn ? asnLine(asn, r.addr) : null)))),
    h('td', {}, h('span', { className: 'badge-list' }, hop.probes.map(p => p ? h('span', { className: 'badge badge-outline' }, fmtMs(p.rtt)) : h('span', { className: 'badge badge-outline text-secondary' }, '*')))),
    h('td', { className: 'text-end text-nowrap' }, hop.avg == null ? muted('–') : timeBar(fmtMs(hop.avg), hop.avg, max)),
    h('td', {}, hop.addrs.includes(trace.target?.ip) ? badge(t('destination'), 'success') : null)));
  return h('div', { className: 'vstack gap-3' },
    tableFrame(h('table', { className: 'table table-vcenter table-hover card-table mb-0 rt-trace' },
      h('thead', {}, h('tr', {}, [t('Hop'), t('Router'), t('Round trips'), t('Average'), ''].map((c, i) => h('th', { className: i === 0 || i === 3 ? 'text-end' : '' }, c)))),
      h('tbody', {}, rows.length ? rows : h('tr', {}, h('td', { colSpan: 5, className: 'text-secondary' }, job.running ? t('Waiting for the first hop…') : t('No hops')))))),
    asn ? asPathView(trace.hops, asn) : null,
    !job.running && trace.hops.length && !trace.reached ? banner(t('The destination did not answer within {n} hops. Routers that do not send replies show as "no reply"; the trace may still have passed through them.', { n: trace.maxHops ?? trace.hops.length }), 'warn') : null);
}

// A command's output as a Tabler card holding a monospace block (Tabler's own dark `pre`; long lines scroll).
const outputPane = text => h('div', { className: 'card card-sm overflow-hidden' }, h('pre', { className: 'rt-raw-out mb-0 rounded-0' }, text));

// The DNS result: how the lookup went as figures, the answers as a table (the record's name, TTL, type and data) and, when the lookup gave none (a failure, a
// name that does not exist), what the tool said.
function dnsBody(job) {
  const d = dnsReply(job.text);
  const n = d.answers.length;
  const verdict = { ok: ['success', n ? tn('{n} answer', '{n} answers', n) : t('Answered')], empty: ['warning', t('No answer')], nxdomain: ['danger', t('Name does not exist (NXDOMAIN)')], servfail: ['danger', t('Server failure (SERVFAIL)')], refused: ['danger', t('Refused')], timeout: ['danger', t('No reply from the server')] }[d.verdict];
  const kind = { ok: 'ok', empty: 'warn' }[d.verdict] ?? 'bad';
  return h('div', { className: 'vstack gap-3' },
    job.text ? h('div', { className: 'rt-dnshead d-flex align-items-center flex-wrap gap-2' }, badge(verdict[1], verdict[0]), d.server ? h('span', { className: 'text-secondary' }, rich(t('answered by {server}'), { server: mono(d.server) })) : null) : null,
    job.text && !job.running ? statGrid([stat(t('Result'), verdict[1].split(' (')[0], kind, false), stat(t('Answers'), String(n), '', true), stat(durationLabel(), d.ms == null ? '–' : fmtMs(d.ms)), stat('DNSSEC', d.ad ? t('validated') : t('not validated'), d.ad ? 'ok' : '', false)]) : null,
    n ? tableFrame(h('table', { className: 'table table-vcenter card-table mb-0 rt-answers-table' },
      h('thead', {}, h('tr', {}, [t('Name'), 'TTL', t('Type'), t('Data')].map(c => h('th', {}, c)))),
      h('tbody', {}, d.answers.map(a => h('tr', {}, h('td', { className: 'text-break' }, a.name ?? muted('–')), h('td', { className: 'text-nowrap' }, a.ttl == null ? muted('–') : `${a.ttl} s`), h('td', {}, a.type ? badge(a.type) : muted('–')), h('td', { className: 'font-monospace text-break' }, a.data)))))) : null,
    n ? null : outputPane(job.text || (job.running ? t('Waiting for the answer…') : '')));
}

// The tone, icon and label of a job's state in the result's header: running, or how it ended.
function frameTone(job) {
  if (job.running) return { tone: 'primary', mark: spinner(t('Running')) };
  const kind = endOf(job, job.limit).kind;
  const tone = { ok: 'success', stopped: 'info', limit: 'warning', failed: 'danger' }[kind];
  return { tone, mark: icon({ ok: 'check-circle', stopped: 'info-circle', limit: 'exclamation-triangle', failed: 'x-circle' }[kind], 18) };
}

// The nodes of the result card for the job in `d` (none without a job): a header with the state of the run, what was run and the way to see the raw output or copy it,
// and the tool's own view (or the raw text) as its body.
function resultNodes(d, state) {
  const job = d.job;
  if (!job) return [];
  const bodies = {
    ping: pingBody, traceroute: traceBody, mtr: mtrBody, dns: dnsBody, trace: dnsTraceBody, check: checkBody, compare: j => compareBody(j, d.status), tls: tlsBody, capture: captureBody,
    iperf: j => iperfBody(j, d.status), wol: j => wolBody(j, d.status, ip => d.openPing(ip)),
  };
  const problem = scriptProblem(job);
  // A view that chokes on unexpected output must not stop the polling or leave the page without a result.
  let body;
  try {
    body = job.error && !job.text ? banner(job.error)
      : problem && !parseBlocks(job.text).length ? null : bodies[job.tool](job);
  } catch (e) {
    body = banner(t('The result could not be shown: {message}', { message: e.message }));
  }
  const subject = job.tool === 'iperf' ? '' : job.tool === 'capture' ? ` · ${job.cap.iface}${job.cap.filter ? ` · ${job.cap.filter}` : ''}` : ` · ${job.tool === 'tls' || job.tool === 'check' ? job.target : job.host}`;
  const { tone, mark } = frameTone(job);
  // Result | Raw output: the raw text of the job (not for a capture, whose packets are in the table). The choice is kept in the page state, because the result is rebuilt every time output arrives.
  const hasRaw = job.text && job.tool !== 'capture' && job.tool !== 'wol';
  const raw = hasRaw && d.rawOpen;
  const view = (label, on) => h('button', { type: 'button', role: 'tab', ariaSelected: String(raw === on), className: `nav-link${raw === on ? ' active' : ''}`, onclick: () => { d.rawOpen = on; state.rerender(); } }, label);
  const actions = h('div', { className: 'card-actions d-flex align-items-center flex-wrap gap-2 justify-content-end' },
    h('span', { className: 'rt-state' }, statusBadge(job)),
    hasRaw ? h('div', { className: 'nav nav-segmented nav-sm rt-rawtabs', role: 'tablist', ariaLabel: t('Result view') }, view(t('Result'), false), view(t('Raw output'), true)) : null,
    job.text && job.tool !== 'capture' ? copyButton(job.text, t('Copy output')) : null);
  return [h('div', { className: 'card rt-result' },
    h('div', { className: 'card-status-top bg-' + tone }),
    h('div', { className: 'card-header' },
      h('span', { className: `avatar avatar-sm bg-${tone}-lt text-${tone} me-3 flex-shrink-0` }, mark),
      h('div', { className: 'flex-fill min-w-0' }, h('h3', { className: 'card-title text-truncate' }, `${t(TITLES[job.tool])}${subject}`),
        job.command ? h('div', { className: 'card-subtitle font-monospace text-truncate' }, job.command) : null),
      actions),
    h('div', { className: 'card-body vstack gap-3' },
      problem ? banner(problem) : null,
      raw ? h('pre', { className: 'rt-raw-out mb-0 rounded' }, job.text) : body,
      job.error && job.text ? banner(job.error) : null))];
}

//#endregion

// The nodes of the page. `state` is the page's state (it holds `diag` and `rerender`).
export function diagView(data, state) {
  const d = state.diag;
  d.status = data.status;
  const result = h('div', { className: 'rt-result-slot vstack gap-3' }, ...resultNodes(d, state));
  d.resultEl = result;
  // The Wake-on-LAN result offers a ping of the host it woke: fill the form in and run it.
  d.openPing = ip => { Object.assign(d.form, { tool: 'ping', host: ip }); d.job = null; d.formError = null; d.autorun = true; state.rerender(); };
  if (d.job?.running) track(state);
  // A "ping / trace this address" button on the lookup answer opens the Toolbox with the job ready to start.
  if (d.autorun) { d.autorun = false; queueMicrotask(() => start(state)); }
  const { tools, tab } = toolsOf(state, data.status);
  // The tool list beside the tool and its result (Tabler's settings-page layout; the list stacks above them on a narrow screen).
  return [h('div', { className: 'row g-3 align-items-start' },
    h('div', { className: 'col-12 col-lg-4 col-xl-3' }, toolNav(tools, tab, v => pickTool(state, tab, v), Boolean(d.job?.running))),
    h('div', { className: 'col-12 col-lg-8 col-xl-9 vstack gap-3' }, formCard(state, data.status), result))];
}
