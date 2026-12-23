// What counts as a secret, for every rpcd plugin. Imported as: import { secret_option } from 'flab.redact';
//
// Three kinds of input need a rule:
//   - UCI option names   secret_option(name, config): a common rule, plus what only one config treats as secret
//   - Asterisk names     secret_word(name): options of its .conf files and dialplan variables
//   - free text          redact_text(s) for log lines, redact_tokens(s) for messages that also write "token abc"
// Formats with their own syntax (BIRD's configuration, dialplan calls, SIP headers) stay in their plugin and use REDACTED.
// This is best effort: a secret without a telltale name cannot be recognized. tests/execution/redact.uc holds the table of
// names and lines these rules are checked against.

'use strict';

// What a hidden value reads as.
export const REDACTED = '<redacted>';

// Option names that hold a secret in any config. Private keys are not here: wireless `priv_key` is the path of a key file.
const COMMON = /^[a-z0-9_]*(passw|passphrase|pwd|secret|token|apikey|api_key)[a-z0-9_]*$/i;

// What one config treats as secret besides COMMON.
const EXTRA = {
	// WEP keys, EAP identity, the WPS PIN and the 802.11r key-holder lists.
	wireless: /^(key[1-4]?|identity|r0kh|r1kh|wps_pin)$/i,
	// PPPoE and modem credentials, SIM PINs, WireGuard, pre-shared, 802.1x and WPA keys.
	network: /^(pin|pincode|[a-z0-9_]*(psk|key|credential)[a-z0-9_]*)$/i,
	// Public keys identify peers and are shown.
	wireguard: /(private_key|preshared_key|psk)/i,
	// Anything a recorded fixture must not keep.
	record: /^(key[1-4]?|r0kh|r1kh|[a-z0-9_]*(psk|private_?key|preshared_?key|auth_?key|priv_?key)[a-z0-9_]*)$/i,
};

// Names that only mention a key or PSK without holding one (`wpa_psk_file`, `r1_key_holder`, `ft_psk_generate_local`).
const NOT_SECRET = /(_file|_holder|generate_local)$/i;

// Words that mark an Asterisk option or dialplan variable as secret when they are a whole `_`-separated part of its name.
const WORD = /(^|_)(pin|pass|passwd|password|passcode|secret|token|apikey|credential|cred)(_|$)/;

// "name = value" pairs in free text whose name suggests a secret. A quoted value is blanked as a whole (it may hold spaces).
const PAIR = /((pass(word|wd|phrase)?|psk|secret|private[_ -]?key|preshared[_ -]?key|token|key)["']?[ ]*[=:][ ]*)("[^"]*"|'[^']*'|[^ ]+)/gi;
// The same names followed by a space or a separator, as in "Bearer abc" or "token abc".
const LOOSE = /(token|secret|key|authorization|bearer)[=: ]+(bearer[ ]+)?[^ \t"',}]+/gi;

// Whether the UCI option `name` holds a secret in `config` ('wireless', 'network', 'wireguard', 'record', or null for none
// in particular). The 'record' rules keep the names of NOT_SECRET.
export function secret_option(name, config) {
	if (config == 'record' && match(name, NOT_SECRET))
		return false;
	return match(name, COMMON) != null || (config in EXTRA && match(name, EXTRA[config]) != null);
};

// Whether an Asterisk option or variable name marks its value as secret.
export function secret_word(name) {
	return match(lc(name ?? ''), WORD) != null;
};

// `s` with the values of secret-looking "name = value" pairs blanked.
export function redact_text(s) {
	return replace(s, PAIR, `$1${REDACTED}`);
};

// redact_text(), then also the word after a secret-looking name without "=" or ":".
export function redact_tokens(s) {
	return replace(redact_text(s), LOOSE, `$1=${REDACTED}`);
};
