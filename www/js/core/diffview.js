// "View changes" of an edited file: the changed lines with a few lines around them, in a dialog.
import { h } from './dom.js';
import { t } from './i18n.js';
import { button } from './ui.js';
import { openDialog } from './modal.js';
import { diffLines } from './filedraft.js';

const AROUND = 3;

export function openDiff({ title, before, after }) {
  const ops = diffLines(before, after);
  const near = ops.map((o, i) => o.op !== ' ' || ops.slice(Math.max(0, i - AROUND), i + AROUND + 1).some(x => x.op !== ' '));
  const rows = [];
  ops.forEach((o, i) => {
    if (!near[i]) {
      if (near[i - 1] || i === 0) rows.push(h('div', { className: 'fl-code-row text-secondary' }, h('span', { className: 'fl-code-num' }, '…'), h('span', {})));
      return;
    }
    rows.push(h('div', { className: `fl-code-row ${o.op === '+' ? 'added' : o.op === '-' ? 'removed' : ''}` },
      h('span', { className: 'fl-code-num' }, String(o.b ?? o.a)),
      h('span', {}, `${o.op} ${o.text}`)));
  });
  const dialog = openDialog({
    title: t('Changes to {file}', { file: title }),
    body: h('div', { className: 'fl-code-ro border rounded fl-diff fl-code-tall' }, rows),
    footer: [],
    large: true,
  });
  dialog.setFooter(button('Close', 'x-lg', () => dialog.close()));
}
