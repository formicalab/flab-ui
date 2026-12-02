// Test harness: loads the flab.system plugin named by FLAB_PLUGIN and runs backup_inspect on every archive of the folder FLAB_ARCHIVES
// (<id>.tar.gz, ids listed in cases.json), as the page does after an upload: the archive is copied to a private backup directory below
// /tmp/flab-backup with a random-looking id, inspected, and the directory is removed again. These are real runs of tar and gzip, no
// fixtures. When the inspection refuses an archive, backup_restore is called as well and must refuse it too. When the inspection accepts
// it, backup_restore is NOT called (it would reboot the router). Prints one JSON object keyed by archive id:
// { inspect, restore } (restore only for a refused archive).
import { mkdir, readfile, writefile, rmdir, lsdir } from 'fs';
import { command_result } from 'flab.util';

let plugin = loadfile(getenv('FLAB_PLUGIN'))()['flab.system'];
let dir = getenv('FLAB_ARCHIVES');
let ids = json(readfile(`${dir}/cases.json`));
const ROOT = '/tmp/flab-backup';
let made_root = mkdir(ROOT, 0700);
let out = {};
for (let i, id in ids) {
	// Twelve hex digits, so the plugin accepts it as a backup id; the prefix keeps the directory apart from a real backup.
	let key = sprintf('f1ab%08x', i);
	let work = `${ROOT}/${key}`;
	let data = readfile(`${dir}/${id}.tar.gz`);
	mkdir(work, 0700);
	writefile(`${work}/restore.tar.gz`, data);
	writefile(`${work}/size`, '' + length(data));
	let result = { inspect: plugin.backup_inspect.call({ args: { id: key } }) };
	if (!result.inspect.ok)
		result.restore = plugin.backup_restore.call({ args: { id: key } });
	command_result(`rm -rf ${work}`);
	out[id] = result;
}
if (made_root && length(lsdir(ROOT)) == 0)
	rmdir(ROOT);
print(sprintf('%J', out), '\n');
