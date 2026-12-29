// Colors for /etc/rc.local and the crontab, and the shell's syntax errors. Pure.

const SHELL_WORDS = new Set(['if', 'then', 'else', 'elif', 'fi', 'for', 'while', 'until', 'do', 'done', 'case', 'esac', 'in', 'function',
  'return', 'exit', 'break', 'continue', 'export', 'local', 'set', 'unset', 'cd', 'echo', 'sleep', 'test', 'true', 'false']);

// Strings (also unterminated ones), comments, variables, words, operators and blanks; joined they are the line.
const SHELL = /(\s+)|((?<![^\s;|&()])#.*$)|("(?:\\.|[^"\\])*"?|'[^']*'?)|(\$\{[^}]*\}?|\$\w+|\$[#?$!@*0-9-])|(\d+(?![\w./-]))|([;|&<>()]+)|([^\s;|&<>()"'$]+|\$)/g;

const shellLine = line => [...line.matchAll(SHELL)].map(([text, space, comment, string, variable, number, operator, word]) => ({
  text,
  kind: space ? '' : comment ? 'comment' : string ? 'string' : variable ? 'variable' : number ? 'number' : operator ? 'operator'
    : word && SHELL_WORDS.has(word) ? 'keyword' : '',
}));

export const highlightShell = text => String(text).split('\n').map(shellLine);

const SCHEDULE = /^(\s*)(@\w+|(?:\S+\s+){4}\S+)(\s*)(.*)$/;

function cronLine(line) {
  const trimmed = line.trim();
  if (trimmed.startsWith('#')) return [{ text: line, kind: 'comment' }];
  const m = SCHEDULE.exec(line);
  if (!m) return [{ text: line, kind: '' }];
  return [{ text: m[1], kind: '' }, { text: m[2], kind: 'number' }, { text: m[3], kind: '' }, ...shellLine(m[4])].filter(k => k.text);
}

export const highlightCron = text => String(text).split('\n').map(cronLine);

// `sh -n` prints "file: line N: message"; a script it accepts prints nothing.
export function shellDiagnostics({ ok, output }) {
  const items = String(output ?? '').split('\n').filter(l => l.trim()).map(l => {
    const m = /line (\d+): (.*)$/.exec(l);
    return { line: m ? Number(m[1]) : null, level: 'error', message: m ? m[2] : l };
  });
  return ok ? [] : items.length ? items : [{ line: null, level: 'error', message: 'sh -n failed' }];
}
