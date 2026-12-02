// The color mode is Tabler's. vendor/tabler-theme.min.js reads it (from the `tabler-theme` key of localStorage, else the OS's preference) and
// sets data-bs-theme on <html> before the first paint. This switches it at run time the way Tabler's own switcher does
// (https://docs.tabler.io/ui/getting-started/color-modes): set the attribute, remember the choice.
export function setTheme(mode) {
  document.documentElement.setAttribute('data-bs-theme', mode);
  try { localStorage.setItem('tabler-theme', mode); } catch { /* the choice then lasts until the page is closed */ }
}
