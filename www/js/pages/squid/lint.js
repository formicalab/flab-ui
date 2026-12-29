// What `squid -k parse` printed, as [{ line, level: 'error' | 'warning', message }] with line numbers of the checked text
// (null when squid names none). Pure.

const STAMP = /^\d{4}\/\d\d\/\d\d \d\d:\d\d:\d\d(\.\d+)?[^|]*\| ?/;

export function diagnostics({ ok, output }) {
  const items = [];
  let access = null;
  const add = (level, message, line = null) => items.push({ level, message, line });
  const locate = line => {
    const last = items.at(-1);
    if (last && last.line == null) last.line = line;
  };
  const lines = String(output ?? '').split('\n').map(l => l.replace(STAMP, '').trimEnd());
  for (const text of lines) {
    let m;
    if ((m = /^(ERROR|WARNING): (.*)$/.exec(text))) {
      add(m[1] === 'ERROR' ? 'error' : 'warning', m[2].replace(/^configuration failure: /, ''));
    } else if ((m = /(?:directive location|configuration context): \S*?\((\d+)\)/.exec(text))) locate(Number(m[1]));
    else if ((m = /^FATAL: Bungled \S+ line (\d+):/.exec(text))) {
      const line = Number(m[1]);
      locate(line);
      if (!items.some(x => x.line === line)) add('error', 'Squid cannot read this line.', line);
    } else if ((m = /^aclParseAccessLine: \S+ line (\d+):/.exec(text))) access = Number(m[1]);
    else if (access != null && (m = /^aclParseAccessLine: (.*)$/.exec(text))) {
      add('warning', m[1], access);
      access = null;
    } else if ((m = /^FATAL: (.*)$/.exec(text)) && !items.length) add('error', m[1]);
  }
  if (!ok && !items.some(x => x.level === 'error')) add('error', lines.findLast(l => l.trim()) ?? 'squid -k parse failed');
  const seen = new Set();
  return items.filter(x => {
    const key = `${x.line} ${x.message}`;
    return seen.has(key) ? false : seen.add(key);
  });
}
