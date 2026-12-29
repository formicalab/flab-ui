// Syntax highlighting of a BIRD configuration file: splits it into lines of tokens with a kind (for the color). It never
// changes the text: the tokens of a line, joined, are the line. It knows BIRD's lexical grammar, not the whole language:
// an unknown word is plain. Pure functions.

// Words that are part of BIRD's configuration and filter language.
const KEYWORDS = new Set(`accept action address aggregate all allow and as authentication ao autogenerate bfd bgp bgp_community bgp_ext_community
bgp_large_community bgp_local_pref bgp_med bgp_next_hop bgp_origin bgp_path blackhole bool case channel check cluster community connect
debug default define deterministic device dest direct disable disabled drop ec enable enabled error events export fail filter filtered
filters first for from function gateway graceful hold if ignore igp import in include interface interfaces internal int ip ip4 ip6 ipv4
ipv6 keep keepalive key keys kernel lc learn limit link local log long lived lladdr masquerade match max maximum med merge metric
minimum mode mrt multihop multipath neighbor net next none of off on onlink open ospf pair passive password path paths persist pipe
preference prefix print printn prohibit protocol proto quad radv receive reconfigure recursive refresh reject restart return rip babel
roa roa4 roa6 route router routes rpki scan secondary secret self send set source static stats string strict strub syslog table tables
template then time timeformat timer trace type unicast unreachable update via vpn4 vpn6 weight where yes no true false id states
interfaces packets flowspec flow4 flow6 mpls evpn aspa l3vpn bmp perf`.split(/\s+/));

// The lexical tokens, tried in this order at each position.
const LEXEMES = [
  ['comment', /#[^\n]*/y],
  ['comment', /\/\*[\s\S]*?(?:\*\/|$)/y],
  ['string', /"(?:\\.|[^"\\\n])*"?/y],
  ['address', /(?:[0-9a-fA-F]{0,4}:){2,7}[0-9a-fA-F]{0,4}(?:\/\d{1,3})?(?:\{\d+,\d+\}|[+-](?![\w]))?/y],
  ['address', /\d{1,3}(?:\.\d{1,3}){3}(?:\/\d{1,2})?(?:\{\d+,\d+\}|[+-](?![\w]))?/y],
  ['number', /0x[0-9a-fA-F]+|\d+\b/y],
  ['word', /[A-Za-z_][A-Za-z0-9_]*/y],
  ['space', /[ \t\r]+/y],
  ['newline', /\n/y],
  ['operator', /!~|!=|<=|>=|&&|\|\||->|\.\.|[~=<>!+\-*/]/y],
  ['punct', /[^]/y],
];

// Splits `text` into [{ kind, text }] tokens, blanks and newlines included, so that joined they give the text back. The first LEXEMES pattern that
// matches at a position wins, so their order matters.
function lex(text) {
  const out = [];
  for (let i = 0; i < text.length;) {
    for (const [kind, re] of LEXEMES) {
      re.lastIndex = i;
      const m = re.exec(text);
      if (m && m[0]) { out.push({ kind, text: m[0] }); i += m[0].length; break; }
    }
  }
  return out;
}

// { lines: [[{ text, kind }]], defines: Map name -> line number }. Kinds: comment, string, address, number, keyword,
// name (a block being defined), constant (a use of a name the file defines), operator, or '' for plain text.
export function highlight(text) {
  const tokens = lex(text);
  const code = tokens.filter(x => x.kind !== 'space' && x.kind !== 'newline' && x.kind !== 'comment');
  const defines = new Set(), filters = new Set(), templates = new Set(), functions = new Set();
  // First pass: the names the file defines at the top level, so a later (or earlier) use can be colored as one.
  let depth = 0;
  for (let i = 0; i < code.length; i++) {
    const x = code[i];
    if (x.text === '{') depth++;
    else if (x.text === '}') depth--;
    if (depth || x.kind !== 'word') continue;
    if (x.text === 'define' && code[i + 1]) defines.add(code[i + 1].text);
    if (x.text === 'filter' && code[i + 1]) filters.add(code[i + 1].text);
    if (x.text === 'function' && code[i + 1]) functions.add(code[i + 1].text);
    if (x.text === 'template' && code[i + 2]) templates.add(code[i + 2].text);
  }
  depth = 0;
  const marked = new Map();
  code.forEach((x, i) => {
    if (x.text === '{') depth++;
    else if (x.text === '}') depth--;
    if (x.kind !== 'word') return;
    if (depth === 0 && x.text === 'protocol') {
      const name = code[i + 2];
      if (name?.kind === 'word' && name.text !== 'from') marked.set(name, 'name');
    } else if (depth === 0 && (x.text === 'template' || x.text === 'filter' || x.text === 'function' || x.text === 'define')) {
      const name = code[i + (x.text === 'template' ? 2 : 1)];
      if (name?.kind === 'word') marked.set(name, 'name');
    } else if (x.text === 'from' && templates.has(code[i + 1]?.text)) {
      marked.set(code[i + 1], 'constant');
    } else if (depth > 0 && x.text === 'filter' && filters.has(code[i + 1]?.text)) {
      marked.set(code[i + 1], 'constant');
    }
  });
  const lines = [[]];
  const definedAt = new Map();
  let previous = null;
  for (const x of tokens) {
    if (x.kind === 'newline') { lines.push([]); continue; }
    let kind = x.kind === 'space' || x.kind === 'punct' ? '' : x.kind;
    if (marked.has(x)) kind = marked.get(x);
    else if (x.kind === 'word') kind = defines.has(x.text) || functions.has(x.text) ? 'constant' : KEYWORDS.has(x.text) ? 'keyword' : '';
    if (previous === 'define' && x.kind === 'word') definedAt.set(x.text, lines.length);
    if (x.kind !== 'space' && x.kind !== 'comment') previous = x.text;
    // A token that spans lines (a block comment) is split at its line breaks.
    x.text.split('\n').forEach((part, i) => {
      if (i) lines.push([]);
      if (part) lines.at(-1).push({ text: part, kind });
    });
  }
  return { lines, defines: definedAt };
}
