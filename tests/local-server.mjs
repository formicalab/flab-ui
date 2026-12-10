// Minimal zero-dependency local HTTP server for running mocked browser tests offline against www/.
// Serves `wwwDir` under `/flab/` with correct MIME types and rejects path traversal.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

export function readLocalModules(wwwDir) {
  const modDir = path.join(path.resolve(wwwDir), 'modules');
  const modules = fs.readdirSync(modDir)
    .filter(f => f.endsWith('.json'))
    .sort()
    .map(f => {
      const value = JSON.parse(fs.readFileSync(path.join(modDir, f), 'utf8'));
      return { id: f.slice(0, -5), entries: value.entries ?? [] };
    });
  return { modules, languages: [] };
}

export async function startStaticServer(wwwDir) {
  const root = path.resolve(wwwDir);
  const server = http.createServer((req, res) => {
    const rawPath = (req.url ?? '/').split('?')[0];
    if (!rawPath.startsWith('/flab/')) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    const rel = rawPath.slice('/flab/'.length) || 'index.html';
    const full = path.resolve(root, rel);
    if (!full.startsWith(root + path.sep) && full !== root) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }
    let target = full;
    try {
      if (fs.statSync(target).isDirectory()) target = path.join(target, 'index.html');
      const data = fs.readFileSync(target);
      res.writeHead(200, { 'Content-Type': MIME[path.extname(target)] ?? 'application/octet-stream' });
      res.end(data);
    } catch {
      res.writeHead(404);
      res.end('Not found');
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}/flab/`,
    close: () => new Promise(resolve => server.close(resolve)),
  };
}
