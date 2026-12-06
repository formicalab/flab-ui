// Shared command-bar controls: the drop-down that offers the views of a page.
import assert from 'node:assert/strict';
import test from 'node:test';

class Element {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.attributes = {};
  }

  append(...children) {
    this.children.push(...children.flat(Infinity).filter(child => child != null && child !== false));
  }

  replaceChildren(...children) {
    this.children = children.flat(Infinity).filter(child => child != null && child !== false);
  }

  setAttribute(name, value) {
    this.attributes[name] = String(value);
  }

  querySelector() {
    return null;
  }

  focus() {
    globalThis.focused = this;
  }
}

globalThis.document = { createElement: tag => new Element(tag) };
const { tabsControl } = await import('../../www/js/core/controls.js');
const { fmtInterval } = await import('../../www/js/core/format.js');
const { effectiveInterval, getRefreshOverride, setRefreshOverride } = await import('../../www/js/core/prefs.js');
const { routeForTab } = await import('../../www/js/pages/dns/index.js');

test('DNS tabs have stable navigation routes', () => {
  assert.equal(routeForTab('resolver'), '#dns');
  assert.equal(routeForTab('dynamic'), '#ddns');
});

test('the views are a labelled drop-down: one choice per view, the current one selected, hidden below two views', () => {
  const state = { tab: 'resolver' };
  const views = tabsControl(state, 'tab', () => {});
  views.setOptions([['resolver', 'Resolver']]);
  assert.equal(views.node.hidden, true);
  views.setOptions([['resolver', 'Resolver'], null, ['dynamic', 'Dynamic DNS']]);

  assert.equal(views.node.tag, 'select');
  assert.equal(views.node.ariaLabel, 'View');
  assert.equal(views.node.hidden, false);
  assert.deepEqual(views.node.children.map(child => child.tag), ['option', 'hr', 'option']);
  assert.equal(views.node.value, 'resolver');
});

test('a choice changes the state and tells the page; a view that is gone falls back to the first; go() chooses like a click', () => {
  const state = { tab: 'dynamic' };
  const changed = [];
  const views = tabsControl(state, 'tab', value => changed.push(value));
  views.setOptions([['resolver', 'Resolver'], ['other', 'Other']]);
  assert.equal(state.tab, 'resolver', 'the selection falls back to the first view');

  views.node.onchange({ target: { value: 'other' } });
  assert.deepEqual([state.tab, changed], ['other', ['other']]);
  views.node.onchange({ target: { value: 'other' } });
  assert.deepEqual(changed, ['other'], 'choosing the current view again does nothing');

  assert.equal(views.go('resolver'), true);
  assert.deepEqual([state.tab, changed.at(-1), views.node.value], ['resolver', 'resolver', 'resolver']);
  assert.equal(views.go('nope'), false);
});

test('fmtInterval formats polling periods compactly and drops non-positive or invalid values', () => {
  assert.equal(fmtInterval(3000), '3s');
  assert.equal(fmtInterval(5000), '5s');
  assert.equal(fmtInterval(10000), '10s');
  assert.equal(fmtInterval(60000), '1m');
  assert.equal(fmtInterval(90000), '1m 30s');
  assert.equal(fmtInterval(500), '1s');
  assert.equal(fmtInterval(0), '');
  assert.equal(fmtInterval(null), '');
  assert.equal(fmtInterval(NaN), '');
});

test('refresh-interval override persists in storage and preserves unpolled views', () => {
  const map = new Map();
  const storage = { getItem: k => map.get(k) ?? null, setItem: (k, v) => map.set(k, v), removeItem: k => map.delete(k) };
  assert.equal(getRefreshOverride(storage), null);
  assert.equal(effectiveInterval(5000, getRefreshOverride(storage)), 5000);
  assert.equal(effectiveInterval(null, 3000), null, 'unpolled views stay unpolled even with an override');

  setRefreshOverride(10000, storage);
  assert.equal(getRefreshOverride(storage), 10000);
  assert.equal(effectiveInterval(3000, getRefreshOverride(storage)), 10000);

  setRefreshOverride(0, storage);
  assert.equal(getRefreshOverride(storage), 0);
  assert.equal(effectiveInterval(5000, getRefreshOverride(storage)), 0);

  setRefreshOverride(null, storage);
  assert.equal(getRefreshOverride(storage), null);
  assert.equal(effectiveInterval(5000, getRefreshOverride(storage)), 5000);
});
