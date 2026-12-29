// Unit tests for the shared editor's pure side (www/js/core/filedraft.js) and the highlighters and check parsers of the
// files it shows.
import assert from 'node:assert/strict';
import test from 'node:test';
import { changeCount, checkProblems, diffLines, fileChange, rememberCheck } from '../../www/js/core/filedraft.js';
import { highlightUnbound, unboundFindings } from '../../www/js/pages/dns/files.js';
import { highlightNft, nftFindings } from '../../www/js/pages/firewall/custom.js';
import { highlightCron, highlightShell, shellDiagnostics } from '../../www/js/pages/settings/highlight.js';
import { birdFindings, sessionsDown } from '../../www/js/pages/routing/bgp/editor.js';
import { extraProblems } from '../../www/js/pages/settings/extras-model.js';

test('diffLines numbers both sides and ignores line endings', () => {
  const ops = diffLines('a\r\nb\nc\n', 'a\nB\nc\nd');
  assert.deepEqual(ops.map(o => `${o.op}${o.text}:${o.a ?? ''}/${o.b ?? ''}`), [' a:1/1', '-b:2/', '+B:/2', ' c:3/3', '+d:/4']);
  assert.deepEqual(changeCount('a\r\n', 'a\n'), { added: 0, removed: 0 });
  assert.equal(fileChange('k', 'f', 'x\n', 'x\r\n'), null);
  assert.deepEqual(fileChange('k', 'f', 'x\n', 'y\n').diff, { title: 'f', before: 'x\n', after: 'y\n' });
});

test('only the errors of a check of the edited text block Save', () => {
  rememberCheck('t', 'new\n', [{ line: 1, level: 'error', message: 'bad' }, { line: null, level: 'warning', message: 'meh' }]);
  assert.deepEqual(checkProblems('t', 'k', 'f', 'old', 'new\n'), [{ key: 'k', text: 'f, line 1: bad' }]);
  assert.deepEqual(checkProblems('t', 'k', 'f', 'new\n', 'new\n'), [], 'unchanged');
  assert.deepEqual(checkProblems('t', 'k', 'f', 'old', 'other'), [], 'not checked');
});

test('the Unbound and nftables highlighters keep the text and name the parts', () => {
  const unbound = 'server:\n  private-address: fd00::/8 # "x"\n  local-data: "a. IN A 1.2.3.4"\n  hide-identity: yes';
  const u = highlightUnbound(unbound);
  assert.equal(u.map(l => l.map(x => x.text).join('')).join('\n'), unbound);
  const kind = (lines, line, text) => lines[line - 1].find(x => x.text === text)?.kind;
  assert.deepEqual([kind(u, 1, 'server:'), kind(u, 2, 'private-address:'), kind(u, 2, 'fd00::/8'), kind(u, 2, '# "x"'), kind(u, 3, '"a. IN A 1.2.3.4"'), kind(u, 4, 'yes')],
    ['type', 'keyword', 'address', 'comment', 'string', 'constant']);
  const nft = 'chain x {\n  ip saddr @lan tcp dport 22 accept # ssh\n  drop\n}';
  const n = highlightNft(nft);
  assert.equal(n.map(l => l.map(x => x.text).join('')).join('\n'), nft);
  assert.deepEqual([kind(n, 1, 'chain'), kind(n, 2, '@lan'), kind(n, 2, '22'), kind(n, 2, 'accept'), kind(n, 2, '# ssh'), kind(n, 3, 'drop')],
    ['keyword', 'variable', 'number', 'allow', 'comment', 'deny']);
  // A lone '@' or '$', as while typing one, is plain text (it used to stall the highlighter).
  assert.equal(highlightNft('ip saddr @\n$')[0].map(x => x.text).join(''), 'ip saddr @');
});

test('unbound-checkconf output: line errors of this file, others named, unused file warned', () => {
  const output = "/etc/unbound/unbound_srv.conf:72: error: unknown keyword 'bogus'\n/etc/unbound/unbound_ext.conf:3: error: stray ':'\nread /etc/x failed: 2 errors in configuration file\n";
  assert.deepEqual(unboundFindings({ ok: false, output }, '/etc/unbound/unbound_srv.conf'), [
    { line: 72, level: 'error', message: "unknown keyword 'bogus'" },
    { line: null, level: 'error', message: "/etc/unbound/unbound_ext.conf:3: stray ':'" },
  ]);
  assert.deepEqual(unboundFindings({ ok: true, output: 'unbound-checkconf: no errors\n', unused: ['unbound_ext.conf'] }, '/etc/unbound/unbound_ext.conf').map(x => x.level), ['warning']);
  assert.equal(unboundFindings({ ok: false, output: 'something broke' }, '/etc/unbound/unbound_srv.conf')[0].message, 'something broke');
});

test('a crontab line being typed is no error until the idle check has seen it', () => {
  const base = { tasks: { crontab: '', rc_local: 'exit 0\n' } }, draft = { tasks: { crontab: '1', rc_local: 'exit 0\n' } };
  assert.deepEqual(extraProblems(base, draft).errors, []);
  rememberCheck('crontab', '1', [{ line: 1, level: 'error', message: 'bad' }]);
  assert.deepEqual(extraProblems(base, draft).errors.map(e => e.key), ['tasks.crontab']);
});

test('fw4 check output: the line of this file, others named', () => {
  const output = 'In file included from /dev/stdin:5:2-30:\n/etc/nftables.d/10-x.nft:3:7-12: Error: syntax error, unexpected string\n  tcp dportz 22 accept\n';
  assert.deepEqual(nftFindings({ ok: false, output }, '/etc/nftables.d/10-x.nft'), [{ line: 3, level: 'error', message: 'syntax error, unexpected string' }]);
  assert.deepEqual(nftFindings({ ok: false, output }, '/etc/nftables.d/20-y.nft'), [{ line: null, level: 'error', message: '/etc/nftables.d/10-x.nft:3: syntax error, unexpected string' }]);
  assert.deepEqual(nftFindings({ ok: true, output: 'Ruleset passes nftables check.\n' }, '/etc/nftables.d/10-x.nft'), []);
});

test('BIRD check output and the sessions a new configuration lost', () => {
  const output = 'Reading configuration from /etc/bird.conf\n/etc/bird.conf:173:1 syntax error, unexpected CF_SYM_UNDEFINED';
  assert.deepEqual(birdFindings({ ok: false, output }), [{ line: 173, level: 'error', message: 'syntax error, unexpected CF_SYM_UNDEFINED' }]);
  assert.deepEqual(birdFindings({ ok: false, output: 'Unable to connect to server control socket' })[0].line, null);
  const after = { daemon: { running: true }, peers: [{ name: 'a', state: 'Established' }, { name: 'b', state: 'Connect' }] };
  assert.deepEqual(sessionsDown(['a', 'b', 'removed'], after), ['b'], 'a removed session is not missing');
  assert.deepEqual(sessionsDown(['a'], { daemon: { running: false }, peers: [] }), ['a']);
});

test('rc.local and crontab highlighting keeps the text; sh -n errors name their line', () => {
  const script = '#!/bin/sh\nif [ "$1" = "a # b" ]; then echo $X; fi # done\n';
  const lines = highlightShell(script);
  assert.equal(lines.map(l => l.map(x => x.text).join('')).join('\n'), script);
  assert.deepEqual(lines[1].filter(x => ['string', 'comment', 'variable'].includes(x.kind)).map(x => x.text), ['"$1"', '"a # b"', '$X', '# done']);
  const cron = highlightCron('*/5 * * * * /usr/bin/x\n@reboot y\n# c');
  assert.deepEqual(cron.map(l => `${l[0].kind}:${l[0].text}`), ['number:*/5 * * * *', 'number:@reboot', 'comment:# c']);
  assert.deepEqual(shellDiagnostics({ ok: false, output: '/tmp/x: line 3: syntax error: unexpected "fi"\n' }), [{ line: 3, level: 'error', message: 'syntax error: unexpected "fi"' }]);
  assert.deepEqual(shellDiagnostics({ ok: true, output: '' }), []);
});
