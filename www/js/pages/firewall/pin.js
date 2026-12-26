// Keeps the traffic map in view while the matrix below it is read: once the map would scroll away it stays at the top of
// the window, drawn small enough that the matrix fits under it. The height it gives up stays as a blank margin, so the
// page below does not move under the pointer. Only on windows wide and tall enough for both.
import { h } from '../../core/dom.js';
import { stickyBottom } from '../../core/sections.js';

const ROOMY = '(min-width: 992px) and (min-height: 700px)';
// The smallest the pinned map gets; below this its text is hard to read.
const MIN_HEIGHT = 260;

// `pane` holds `map.svg`; `rest` are the elements to fit under it. Returns the pane with a marker before it.
export function pinnedMap(pane, map, rest) {
  const marker = h('div');
  let pinned = null;
  const update = resized => {
    if (!pane.isConnected) {
      removeEventListener('scroll', onScroll);
      removeEventListener('resize', onResize);
      return;
    }
    const top = stickyBottom();
    const roomy = matchMedia(ROOMY).matches;
    const scrolled = roomy && marker.getBoundingClientRect().top < top;
    pane.classList.toggle('fw-map-pinned', roomy);
    pane.style.top = `${top}px`;
    if (scrolled === pinned && !resized) return;
    pinned = scrolled;
    map.fit(null);
    pane.style.marginBottom = '';
    if (!scrolled) return;
    const full = pane.offsetHeight;
    const chrome = full - map.svg.clientHeight;
    const room = innerHeight - top - rest.reduce((n, el) => n + el.offsetHeight, 0);
    const size = Math.max(MIN_HEIGHT, room - chrome);
    if (size < map.svg.clientHeight) {
      map.fit(size);
      pane.style.marginBottom = `${full - pane.offsetHeight}px`;
    }
  };
  const onScroll = () => update(false);
  const onResize = () => update(true);
  addEventListener('scroll', onScroll, { passive: true });
  addEventListener('resize', onResize, { passive: true });
  requestAnimationFrame(() => update(false));
  return [marker, pane];
}
