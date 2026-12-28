// Test harness for the methods that act on the hardware (cable_test of flab.network, scan of flab.radio): makes the calls listed in the
// file named by FLAB_CASES ({ id, args, method (default cable_test) }) against the first object of the plugin named by FLAB_PLUGIN and
// prints the results as one JSON object keyed by call id. It only runs with FLAB_FIXTURES set (see rpcd/lib/flab/util.uc): the plugin
// then runs no command, so no cable is ever tested, no link ever drops and no radio leaves its channel. Without fixtures the harness
// stops, because the call would act on the real router.
import { readfile } from 'fs';
if (!getenv('FLAB_FIXTURES')) {
	warn('refusing to act on a real router\n');
	exit(2);
}
let plugin = values(loadfile(getenv('FLAB_PLUGIN'))())[0];
let cases = json(readfile(getenv('FLAB_CASES')));
let out = {};
// Make every call and keep its result.
for (let c in cases)
	out[c.id] = plugin[c.method ?? 'cable_test'].call({ args: c.args });
print(sprintf('%J', out), '\n');
