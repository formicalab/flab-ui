// The table of what flab.redact hides and what it leaves alone. Run by tests/execution/run.mjs; prints the failed rows as a
// JSON array (empty when every row passes).
'use strict';

import { secret_option, secret_word, redact_text, redact_tokens } from 'flab.redact';

// [option name, config, is a secret]
const OPTIONS = [
	[ 'password', null, true ], [ 'param_token', null, true ], [ 'sae_password', null, true ], [ 'username', null, false ],
	[ 'key', 'wireless', true ], [ 'key1', 'wireless', true ], [ 'identity', 'wireless', true ], [ 'r0kh', 'wireless', true ],
	[ 'wps_pin', 'wireless', true ], [ 'priv_key_pwd', 'wireless', true ], [ 'priv_key', 'wireless', false ], [ 'ppsk', 'wireless', false ],
	[ 'wpa_psk_file', 'wireless', false ], [ 'r1_key_holder', 'wireless', false ], [ 'encryption', 'wireless', false ],
	[ 'private_key', 'network', true ], [ 'preshared_key', 'network', true ], [ 'pincode', 'network', true ], [ 'psk', 'network', true ],
	[ 'proto', 'network', false ],
	[ 'private_key', 'wireguard', true ], [ 'preshared_key', 'wireguard', true ], [ 'public_key', 'wireguard', false ],
	[ 'private_key', 'record', true ], [ 'auth_key', 'record', true ], [ 'wpa_psk_file', 'record', false ], [ 'r1_key_holder', 'record', false ],
];
// [Asterisk name, is a secret]
const WORDS = [ [ 'password', true ], [ 'VM_PIN', true ], [ 'auth_pass', true ], [ 'pinging', false ], [ 'callerid', false ], [ null, false ] ];
// [function, input, output]
const LINES = [
	[ redact_text, 'psk=abc123 up', 'psk=<redacted> up' ],
	[ redact_text, 'password: "two words" ok', 'password: <redacted> ok' ],
	[ redact_text, 'private key = xyz', 'private key = <redacted>' ],
	[ redact_text, 'link up on lan1', 'link up on lan1' ],
	[ redact_tokens, 'Authorization: Bearer abc', 'Authorization=<redacted>' ],
	[ redact_tokens, 'using token abc now', 'using token=<redacted> now' ],
];

let failed = [];
for (let row in OPTIONS)
	if (secret_option(row[0], row[1]) != row[2])
		push(failed, { option: row[0], config: row[1], expected: row[2] });
for (let row in WORDS)
	if (secret_word(row[0]) != row[1])
		push(failed, { word: row[0], expected: row[1] });
for (let row in LINES) {
	let got = row[0](row[1]);
	if (got != row[2])
		push(failed, { line: row[1], expected: row[2], got });
}
print(sprintf('%J', failed), '\n');
