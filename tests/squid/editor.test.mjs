import assert from 'node:assert/strict';
import test from 'node:test';
import { tokenize } from '../../www/js/pages/squid/highlight.js';
import { diagnostics } from '../../www/js/pages/squid/lint.js';

test('highlighting keeps the text and tells rules, ACLs and addresses apart', () => {
  const line = 'http_access deny CONNECT !SSL_ports  # why';
  const tokens = tokenize(line, new Set(['CONNECT', 'SSL_ports']));
  assert.equal(tokens.map(k => k.text).join(''), line);
  assert.deepEqual(tokens.filter(k => k.kind).map(k => [k.text, k.kind]), [['http_access', 'keyword'], ['deny', 'deny'],
    ['CONNECT', 'name'], ['!', 'operator'], ['SSL_ports', 'name'], ['# why', 'comment']]);
  assert.deepEqual(tokenize('acl a src 10.0.0.0/8 fd00::/8', new Set()).filter(k => k.kind).map(k => k.kind), ['keyword', 'name', 'type', 'address', 'address']);
});

test('squid -k parse output becomes messages with line numbers', () => {
  const bungled = `2026/12/28 18:00:00| ERROR: configuration failure: invalid ACL type 'srcc'
    exception location: Acl.cc(65) Make
    configuration context: /var/run/flab-squid-lint.conf(53) acl
2026/12/28 18:00:00| FATAL: Bungled /var/run/flab-squid-lint.conf line 53: acl x srcc 1.2.3.4`;
  assert.deepEqual(diagnostics({ ok: false, output: bungled }), [{ level: 'error', message: "invalid ACL type 'srcc'", line: 53 }]);
  const permit = `2026/12/28 18:00:00| aclParseAccessLine: /x line 7: http_access permit all
2026/12/28 18:00:00| aclParseAccessLine: expecting 'allow' or 'deny', got 'permit'.`;
  assert.deepEqual(diagnostics({ ok: true, output: permit }), [{ level: 'warning', message: "expecting 'allow' or 'deny', got 'permit'.", line: 7 }]);
  assert.deepEqual(diagnostics({ ok: true, output: '2026/12/28 18:00:00| Requiring client certificates.' }), []);
  assert.equal(diagnostics({ ok: false, output: 'boom' })[0].message, 'boom');
});
