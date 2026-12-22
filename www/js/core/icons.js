// Icons: Tabler Icons (MIT, https://tabler.io/icons) drawn from one sprite, vendor/tabler-icons.svg, so the UI needs no icon font.
// The sprite holds only the icons the app uses, under the names the app uses; tools/icons.json lists them and
// tools/gen-icons.mjs rebuilds the file. To add an icon, add its name and the Tabler icon behind it to icons.json and run the script.

import { svgEl } from './dom.js';

const SPRITE = 'vendor/tabler-icons.svg';

// Inline <svg> for a named icon, marked up the way the Tabler docs do (https://docs.tabler.io/ui/components/icon): the `icon` class sets the
// size and the stroke, and `icon-sm`, `icon-md` and `icon-lg` change the size. `size` is a pixel size that picks the class (16 and
// below is small, up to 24 the default (1.25rem), up to 32 medium, above that large); `cls` adds classes, such as `dropdown-item-icon`.
// An unknown name draws nothing.
export function icon(name, size = 16, cls = '') {
  const sizeClass = size <= 16 ? ' icon-sm' : size <= 24 ? '' : size <= 32 ? ' icon-md' : ' icon-lg';
  return svgEl('svg', {
    xmlns: 'http://www.w3.org/2000/svg', width: 24, height: 24, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 2,
    'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false', class: `icon${sizeClass}${cls ? ` ${cls}` : ''}`,
  }, svgEl('use', { href: `${SPRITE}#${name}` }));
}
