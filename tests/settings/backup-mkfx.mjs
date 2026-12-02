// Writes the crafted restore archives of the flab.system test (see backup-cases.mjs) as <output dir>/<id>.tar.gz, and cases.json (the
// ids) for backup-harness.uc. The tar files are written by hand so that links, devices and odd names can be made on any host.
// Usage: node backup-mkfx.mjs <output dir>
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { ARCHIVES } from './backup-cases.mjs';

const out = process.argv[2];

// One ustar header block (names are short enough not to need the prefix field).
function header({ name, type, link = '', data = '' }) {
  const block = Buffer.alloc(512);
  const put = (text, at, length) => block.write(text, at, length, 'latin1');
  const octal = (value, length) => value.toString(8).padStart(length - 1, '0') + '\0';
  if (Buffer.byteLength(name) > 100) throw new Error(`name too long: ${name}`);
  put(name, 0, 100);
  put(octal(type === '5' ? 0o755 : 0o644, 8), 100, 8);
  put(octal(0, 8), 108, 8);
  put(octal(0, 8), 116, 8);
  put(octal(type === '0' ? Buffer.byteLength(data) : 0, 12), 124, 12);
  put(octal(1700000000, 12), 136, 12);
  put('        ', 148, 8);
  put(type, 156, 1);
  put(link, 157, 100);
  put('ustar\0' + '00', 257, 8);
  put(octal([...block.subarray(0, 512)].reduce((sum, b) => sum + b, 0), 7) + ' ', 148, 8);
  return block;
}

function tar(entries) {
  const parts = [];
  for (const entry of entries) {
    parts.push(header(entry));
    if (entry.type === '0' && entry.data) {
      const body = Buffer.from(entry.data);
      parts.push(body, Buffer.alloc((512 - body.length % 512) % 512));
    }
  }
  parts.push(Buffer.alloc(1024));
  return Buffer.concat(parts);
}

fs.mkdirSync(out, { recursive: true });
for (const archive of ARCHIVES)
  fs.writeFileSync(path.join(out, `${archive.id}.tar.gz`), archive.raw ? Buffer.from(archive.raw) : zlib.gzipSync(tar(archive.entries)));
fs.writeFileSync(path.join(out, 'cases.json'), JSON.stringify(ARCHIVES.map(a => a.id)));
