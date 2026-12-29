// Editing /etc/bird.conf: its draft in the pending bell, and saving with BIRD's `configure timeout`: the router applies
// the file and puts the previous one back unless the page confirms, which it does once the sessions that were up are back
// (flab.bgp config_save, config_confirm, config_rollback).
import { AuthError, can, ubus } from '../../../core/ubus.js';
import { h, sleep } from '../../../core/dom.js';
import { createEditor } from '../../../core/editpage.js';
import { openDialog } from '../../../core/modal.js';
import { button } from '../../../core/ui.js';
import { checkProblems, fileChange } from '../../../core/filedraft.js';
import { isUp } from './util.js';
import { t } from '../../../core/i18n.js';

export const BIRD_ID = 'bird-conf';
const FILE = '/etc/bird.conf';
// How long the sessions may take to come back, on top of the pause before the first look.
const SETTLE_MS = 5000;
const POLL_MS = 3000;
const POLLS = 15;

// Set by the BGP tab: shows the Configuration section.
export const hooks = { show: () => {} };

// Applying needs a running BIRD (`birdc configure`).
export const birdEditable = data => can('flab.bgp', 'config_save') && can('flab.bgp', 'draft_check')
  && Boolean(data.daemon?.running && data.config?.available) && !data.config.truncated;

// What BIRD says about the file as review items: [{ line, level, message }].
export function birdFindings(reply) {
  if (reply.ok) return [];
  const items = [];
  for (const row of (reply.output ?? '').split('\n')) {
    const at = /^(.+?):(\d+):\d+ (.*)$/.exec(row);
    if (!at) continue;
    const [, file, line, message] = at;
    items.push(file === FILE ? { line: Number(line), level: 'error', message } : { line: null, level: 'error', message: `${file}:${line}: ${message}` });
  }
  return items.length ? items : [{ line: null, level: 'error', message: (reply.output ?? '').trim() }];
}

// The sessions that were up and still exist but are not up now; all of them when BIRD is not running.
export const sessionsDown = (before, after) => (after.daemon?.running
  ? before.filter(name => after.peers.some(p => p.name === name && !isUp(p)))
  : before);

async function waitForSessions(before) {
  await sleep(SETTLE_MS);
  let down = before;
  for (let i = 0; i < POLLS; i++) {
    try {
      down = sessionsDown(before, await ubus('flab.bgp', 'status'));
      if (!down.length) break;
    } catch (e) {
      if (e instanceof AuthError) throw e;
    }
    await sleep(POLL_MS);
  }
  return down;
}

// Asks whether to keep a configuration after which some sessions did not come back. Closing it means no.
const askKeep = down => new Promise(resolve => {
  let keep = false;
  const dialog = openDialog({
    title: 'Some sessions are not back',
    staticBackdrop: true,
    body: h('p', { className: 'mb-0' }, t('{names} did not come back. Keep the new configuration if that is expected. Without an answer the router puts the previous one back by itself.', { names: down.join(', ') })),
    footer: [],
    onClose: () => resolve(keep),
  });
  dialog.setFooter([
    button('Put the previous one back', 'arrow-counterclockwise', () => dialog.close()),
    button('Keep the new one', 'check2', () => { keep = true; dialog.close(); }, 'btn-primary'),
  ]);
});

async function save(base, draft) {
  const before = (base.peers ?? []).filter(isUp).map(p => p.name);
  const saved = await ubus('flab.bgp', 'config_save', { content: draft.text, base: base.config.text });
  if (!saved.ok) throw new Error(saved.error);
  let keep;
  try {
    const down = await waitForSessions(before);
    keep = !down.length || await askKeep(down);
    if (keep) {
      const kept = await ubus('flab.bgp', 'config_confirm');
      if (!kept.ok) throw new Error(kept.error);
    }
  } catch (e) {
    // The router also puts the file back by itself when the timeout runs out.
    await ubus('flab.bgp', 'config_rollback').catch(() => {});
    throw e;
  }
  if (keep) return;
  const undone = await ubus('flab.bgp', 'config_rollback');
  throw new Error(undone.ok ? t('The previous configuration was put back.') : undone.error);
}

const changed = (base, draft) => fileChange('bird_conf', FILE, base.config?.text ?? '', draft.text);

export const birdEditor = createEditor({
  config: null,
  model: {
    draftFrom: data => ({ text: data.config?.text ?? '' }),
    changesOf: (base, draft) => [changed(base, draft)].filter(Boolean),
    isDirty: (base, draft) => Boolean(changed(base, draft)),
    problems: (base, draft) => ({
      errors: checkProblems(BIRD_ID, 'bird_conf', FILE, base.config?.text ?? '', draft.text),
      warnings: changed(base, draft) ? ["BIRD applies the file at once: sessions whose settings change reconnect."] : [],
    }),
    plan: () => [],
  },
  saveExtra: save,
  timeoutS: 90,
  jump: () => hooks.show(),
});
