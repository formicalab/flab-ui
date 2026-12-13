// Test harness: runs the flab.ipsec plugin against saved fixtures (FLAB_FIXTURES) and prints JSON.
// run.ps1 rewrites the loadfile path below to the plugin copy it uploaded and starts ucode with -L so
// that 'flab.util' and 'flab.vici' resolve to the repository copies instead of the deployed ones.
// Load the plugin module, call its rpcd "status" method (or "actions" validation probes) and print JSON for assert.mjs.
const m = loadfile('/tmp/flab.ipsec.uc')();
if (ARGV[0] == 'actions') {
	let act = m['flab.ipsec'].action.call;
	print(sprintf('%J', {
		bad_action: act({ args: { action: 'reload', target: 'Azure_1' } }),
		bad_target: act({ args: { action: 'rekey_ike', target: '-bad;id' } }),
		newline_target: act({ args: { action: 'rekey_ike', target: "Azure_1\nid" } }),
		unknown_ike: act({ args: { action: 'terminate', target: 'NoSuchConn' } }),
		unknown_child: act({ args: { action: 'rekey_child', target: 'NoSuchChild' } }),
		rekey_ike_ok: act({ args: { action: 'rekey_ike', target: ARGV[1] } }),
		rekey_child_ok: act({ args: { action: 'rekey_child', target: ARGV[2] } }),
	}), '\n');
} else {
	print(sprintf('%J', m['flab.ipsec'].status.call()), '\n');
}
