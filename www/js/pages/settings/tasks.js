// Scheduled tasks (cron: /etc/crontabs/root), Cron log level (/etc/config/system), and Local startup (/etc/rc.local)
// section of System settings, wired into the page's unified top-bar pending-changes bell (core/editpage.js).
import { h, onActivate } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { icon } from '../../core/icons.js';
import { can, ubus } from '../../core/ubus.js';
import { badge, button, mono } from '../../core/ui.js';
import { openDrawer } from '../../core/drawer.js';
import { codeEditor } from '../../core/codeeditor.js';
import { CRON_PRESETS, cronLineError, describeCron, formatCrontab, parseCrontab, validateCronSchedule } from './cron-model.js';
import { highlightCron, highlightShell, shellDiagnostics } from './highlight.js';

// `rawMode` shows the crontab text instead of the table; `drawer` and `activeId` are the open task editor and its job.
const taskState = {
  rawMode: false,
  drawer: null,
  activeId: null,
};

// The page does not poll while the task editor is open.
export const tasksBusy = () => Boolean(taskState.drawer?.isOpen());

// The side editor of one cron job (`existing` null adds one); accepting rewrites the crontab of the draft.
function openTaskDrawer(ctx, entries, existing) {
  const isNew = !existing;
  const enCheck = h('input', { type: 'checkbox', className: 'form-check-input', checked: existing ? existing.enabled : true });
  const schedIn = h('input', {
    className: 'form-control form-control-sm font-monospace',
    value: existing?.schedule ?? '0 4 * * *',
    placeholder: '0 4 * * *',
    spellcheck: false,
  });
  const presetSel = h('select', { className: 'form-select form-select-sm' },
    h('option', { value: '' }, t('Choose a schedule preset…')),
    ...CRON_PRESETS.map(([expr, label]) => h('option', { value: expr, selected: expr === existing?.schedule }, `${t(label)} (${expr})`)));
  const preview = h('div', { className: 'text-secondary small' });
  const cmdIn = h('textarea', {
    className: 'form-control form-control-sm font-monospace',
    rows: 3,
    value: existing?.command ?? '',
    placeholder: '/usr/bin/command --arg',
    spellcheck: false,
  });
  const errEl = h('div', { className: 'text-danger small', hidden: true });

  const updatePreview = () => {
    const err = validateCronSchedule(schedIn.value);
    preview.textContent = err ? '' : describeCron(schedIn.value);
    if (err) { errEl.textContent = err; errEl.hidden = false; } else errEl.hidden = true;
  };
  presetSel.onchange = () => { if (presetSel.value) { schedIn.value = presetSel.value; updatePreview(); } };
  schedIn.oninput = updatePreview;
  updatePreview();

  const cancel = button('Cancel', 'x-lg', () => drawer.close(), 'btn-outline-secondary');
  const save = button(isNew ? 'Add to the changes' : 'Update the changes', 'check2', () => {
    const sched = schedIn.value.trim().replace(/\s+/g, ' ');
    const err = validateCronSchedule(sched);
    if (err) { errEl.textContent = err; errEl.hidden = false; return; }
    const cmd = cmdIn.value.trim();
    if (!cmd || /[\r\n]/.test(cmd)) { errEl.textContent = t('Enter a single-line command to run.'); errEl.hidden = false; return; }
    const next = entries.map(e => (existing && e.id === existing.id ? { ...e, enabled: enCheck.checked, schedule: sched, command: cmd } : e));
    if (isNew) next.push({ id: 0, kind: 'job', enabled: enCheck.checked, schedule: sched, command: cmd });
    ctx.draft.tasks.crontab = formatCrontab(next);
    drawer.close();
    ctx.touched();
    ctx.rerender();
  }, 'btn-primary');

  taskState.activeId = existing?.id ?? null;
  const drawer = openDrawer({
    guard: true,
    title: isNew ? t('Add scheduled task') : t('Edit scheduled task'),
    subtitle: t('Queued in pending changes until you click "Save and apply" in the top bar.'),
    icon: icon('clock', 20),
    body: h('div', { className: 'vstack gap-3' },
      h('label', { className: 'form-check form-switch mb-0' }, enCheck, h('span', { className: 'form-check-label' }, t('Enabled'))),
      h('div', {}, h('label', { className: 'form-label' }, t('Preset')), presetSel),
      h('div', {},
        h('label', { className: 'form-label' }, t('Cron schedule (minute · hour · day · month · weekday)')),
        schedIn,
        h('div', { className: 'mt-1 fw-medium' }, preview),
        h('div', { className: 'bg-body-tertiary border rounded p-2 mt-2 small text-secondary vstack gap-1' },
          h('div', {},
            h('strong', { className: 'text-body' }, t('Fields: ')),
            mono('0–59'), ' ', t('min'), ' · ',
            mono('0–23'), ' ', t('hour'), ' · ',
            mono('1–31'), ' ', t('day'), ' · ',
            mono('1–12'), ' ', t('month'), ' · ',
            mono('0–7'), ' ', t('weekday (0 and 7 = Sun)')),
          h('div', {},
            h('strong', { className: 'text-body' }, t('Symbols: ')),
            mono('*'), ' ', t('any'), ' · ',
            mono('*/N'), ' ', t('every N'), ' · ',
            mono('a-b'), ' ', t('range (e.g. 1-5)'), ' · ',
            mono('a,b'), ' ', t('list (e.g. 0,30)')))),
      h('div', {}, h('label', { className: 'form-label' }, t('Command')), cmdIn),
      errEl),
    footer: [cancel, save],
    onClose: () => {
      if (taskState.drawer === drawer) {
        taskState.drawer = null;
        taskState.activeId = null;
        ctx.rerender();
      }
    },
  });
  taskState.drawer = drawer;
  ctx.rerender();
}

// The section: the cron jobs (table or raw text), the cron log level control and the /etc/rc.local editor.
export function tasksPanel(ctx, cronLogControl) {
  const info = ctx.data.tasks;
  const dv = ctx.draft.tasks;
  if (!info || !dv) return h('div', { className: 'text-secondary' }, t('Scheduled tasks are not available on this router.'));

  const canCron = can('flab.system', 'cron_save');
  const canStartup = can('flab.system', 'startup_save');
  const entries = parseCrontab(dv.crontab);
  const jobs = entries.filter(e => e.kind === 'job');

  const cronHeader = h('div', { className: 'd-flex flex-wrap justify-content-between align-items-center gap-2' },
    h('div', { className: 'd-flex align-items-center gap-2' },
      h('div', { className: 'subheader mb-0' }, t('Cron jobs')),
      badge(info.cron_running ? t('crond running') : t('crond stopped'), info.cron_running ? 'success' : 'warning')),
    h('div', { className: 'btn-list align-items-center' },
      button(taskState.rawMode ? t('Table view') : t('Raw crontab'), 'journal-text', () => {
        taskState.rawMode = !taskState.rawMode;
        ctx.rerender();
      }, 'btn-outline-secondary'),
      canCron && !taskState.rawMode ? button('Add task', 'plus-lg', () => openTaskDrawer(ctx, entries, null), 'btn-outline-primary') : null));

  const crontabCheck = text => text.split('\n').flatMap((l, i) => {
    const line = l.trim();
    const error = line && !line.startsWith('#') ? cronLineError(line) : null;
    return error ? [{ line: i + 1, level: 'error', message: error }] : [];
  });

  let cronBody;
  if (taskState.rawMode) {
    const editorView = codeEditor({
      id: 'crontab', label: '/etc/crontabs/root', value: dv.crontab, saved: info.crontab, highlight: highlightCron, check: crontabCheck,
      onInput: canCron ? v => { dv.crontab = v; ctx.touched(); } : undefined,
      reason: canCron ? null : t('This login may not change it.'),
      onChecked: () => ctx.sync(), className: 'fl-code-short',
    });
    if (editorView.input) ctx.inputs['tasks.crontab'] = editorView.input;
    cronBody = editorView.node;
  } else {
    cronBody = jobs.length
      ? h('div', { className: 'table-responsive' }, h('table', { className: 'table table-sm table-vcenter table-hover mb-0' },
        h('thead', {}, h('tr', {},
          h('th', {}, t('Schedule')),
          h('th', {}, t('Command')),
          h('th', {}, t('State')),
          canCron ? h('th', { className: 'text-end' }, '') : null)),
        h('tbody', {}, jobs.map(job => {
          const openEdit = () => openTaskDrawer(ctx, entries, job);
          const toggle = e => {
            e.stopPropagation();
            const next = entries.map(x => (x.id === job.id ? { ...x, enabled: !x.enabled } : x));
            ctx.draft.tasks.crontab = formatCrontab(next);
            ctx.touched();
            ctx.rerender();
          };
          const remove = e => {
            e.stopPropagation();
            ctx.draft.tasks.crontab = formatCrontab(entries.filter(x => x.id !== job.id));
            ctx.touched();
            ctx.rerender();
          };
          const rowCls = [job.enabled ? '' : 'opacity-50', taskState.activeId === job.id ? 'table-active' : '', canCron ? 'cursor-pointer' : ''].filter(Boolean).join(' ');
          return h('tr', {
            className: rowCls,
            ...(canCron ? { tabIndex: 0, onclick: openEdit, onkeydown: onActivate(openEdit) } : {}),
          },
          h('td', { className: 'text-nowrap' },
            h('div', { className: 'fw-medium' }, describeCron(job.schedule)),
            h('div', { className: 'text-secondary small' }, mono(job.schedule))),
          h('td', { className: 'font-monospace small text-break' }, job.command),
          h('td', {}, badge(job.enabled ? t('Enabled') : t('Disabled'), job.enabled ? 'success' : '')),
          canCron ? h('td', { className: 'text-end' }, h('div', { className: 'btn-list flex-nowrap justify-content-end' },
            button(job.enabled ? t('Disable') : t('Enable'), null, toggle),
            button('', 'gear', e => { e.stopPropagation(); openEdit(); }, 'btn-icon btn-ghost-secondary', { title: t('Edit scheduled task'), ariaLabel: t('Edit scheduled task') }),
            button('', 'trash', remove, 'btn-icon btn-ghost-danger', { title: t('Remove scheduled task'), ariaLabel: t('Remove scheduled task') }))) : null);
        }))))
      : h('div', { className: 'text-secondary small' }, t('No cron jobs are configured in /etc/crontabs/root.'));
  }

  const startup = codeEditor({
    id: 'rc-local', label: '/etc/rc.local', value: dv.rc_local, saved: info.rc_local, highlight: highlightShell,
    check: async content => {
      const reply = await ubus('flab.system', 'startup_check', { content });
      if (reply?.error) throw new Error(reply.error);
      return shellDiagnostics(reply);
    },
    onInput: canStartup ? v => { dv.rc_local = v; ctx.touched(); } : undefined,
    reason: canStartup ? null : t('This login may not change it.'),
    onChecked: () => ctx.sync(), className: 'fl-code-short',
  });
  if (startup.input) ctx.inputs['tasks.rc_local'] = startup.input;

  const startupBlock = h('div', { className: 'vstack gap-2 pt-3 border-top' },
    h('div', {},
      h('div', { className: 'subheader mb-0' }, t('Local startup script')),
      h('div', { className: 'text-secondary small' }, mono('/etc/rc.local'), ' · ', t('Commands executed once after system boot completes. Keep exit 0 at the end.'))),
    startup.node);

  return h('div', { className: 'vstack gap-3' },
    cronHeader,
    cronBody,
    cronLogControl ? h('div', { className: 'row g-3 pt-3 border-top' }, h('div', { className: 'col-md-6 col-xl-4' }, cronLogControl)) : null,
    startupBlock);
}
