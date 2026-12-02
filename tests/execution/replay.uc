// Run by tests/execution/run.mjs with FLAB_FIXTURES set: replays a recorded command (flab.exec's fixture seam) and prints its result.
import { command_result } from 'flab.exec';
if (!getenv('FLAB_FIXTURES'))
	die('Fixtures are required.');
print(sprintf('%J\n', command_result('synthetic command')));
