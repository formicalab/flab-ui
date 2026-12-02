// Keeping the keyboard focus in a form that is rebuilt: a page that redraws its drawer (after a poll or an edit that changes the shape of the form)
// notes where the focus was before the redraw and puts it back in the rebuilt controls (the Ethernet ports, Wi-Fi radios and Interfaces panels).
// Exports focusedInput() and restoreFocus().

// The control the keyboard focus is on inside the drawer, as a key into the editing context's `inputs` (and, for a box that holds several controls,
// which one of them), so it can be focused again after a redraw replaced it.
export function focusedInput(handle, inputs) {
  const a = document.activeElement;
  if (!a || !handle?.el.contains(a)) return null;
  for (const [key, v] of Object.entries(inputs)) {
    const list = [v].flat();
    for (let index = 0; index < list.length; index++) {
      const el = list[index];
      if (!el) continue;
      if (el === a) return { key, index, sub: null, from: a.selectionStart, to: a.selectionEnd };
      if (el.contains?.(a)) return { key, index, sub: [...el.querySelectorAll('input, select, textarea, button')].indexOf(a), from: null, to: null };
    }
  }
  return null;
}

// Puts the focus back on the control `at` (focusedInput's answer) in the rebuilt panel.
export function restoreFocus(at, inputs) {
  if (!at) return;
  const el = [inputs[at.key]].flat()[at.index];
  const target = at.sub == null ? el : [...(el?.querySelectorAll?.('input, select, textarea, button') ?? [])][at.sub];
  if (!target) return;
  target.focus({ preventScroll: true });
  if (at.from != null && target.setSelectionRange) { try { target.setSelectionRange(at.from, at.to); } catch { /* an input type without a selection */ } }
}
