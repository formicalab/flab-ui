// Colors for squid.conf: the tokens of each line with their kinds. Joined, they are the line. Pure.
import { parseConf } from './rules.js';

export const highlightSquid = text => {
  const names = new Set(parseConf(text).acls.keys());
  return String(text).split('\n').map(line => tokenize(line, names));
};

const ADDRESS = /^!?(\d{1,3}(\.\d{1,3}){3}|[0-9a-f]*:[0-9a-f:]+)(\/[\d.]+)?(-[0-9a-f.:]+(\/\d+)?)?$/i;
const NUMBER = /^\d+([-.]\d+)?%?$/;

function kindOf(word, names) {
  if (ADDRESS.test(word)) return 'address';
  if (NUMBER.test(word)) return 'number';
  if (word.startsWith('-')) return 'operator';
  return names.has(word) ? 'name' : '';
}

// [{ text, kind }] of a line; `names` are the ACLs the file defines.
export function tokenize(line, names) {
  const out = [];
  const push = (text, kind = '') => out.push({ text, kind });
  let directive = null;
  let at = 0;
  // Like Squid, a word starting with '#' begins a comment.
  for (const [text, space, comment, string] of line.matchAll(/(\s+)|(#.*$)|("(?:\\.|[^"\\])*"?)|[^\s"]+/g)) {
    if (space) { push(text); continue; }
    if (comment) { push(text, 'comment'); continue; }
    const index = at++;
    if (string) push(text, 'string');
    else if (index === 0) { directive = text; push(text, 'keyword'); }
    else if (directive === 'acl' && index <= 2) push(text, index === 1 ? 'name' : 'type');
    else if (/_access$/.test(directive) && index === 1 && (text === 'allow' || text === 'deny')) push(text, text);
    else if (/_access$/.test(directive) && text.startsWith('!')) {
      push('!', 'operator');
      push(text.slice(1), 'name');
    } else push(text, /_access$/.test(directive) && index > 1 ? 'name' : kindOf(text, names));
  }
  return out;
}
