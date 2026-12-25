/**
 * Serves dist/ on this computer the way nginx does in the agentic_ui image: same address rules,
 * same 404, and the same security headers, read from the file nginx includes. `astro preview`
 * sends no policy, so a page the policy breaks would look fine there.
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = Number(process.env.PORT ?? 8090);
const DIST = fileURLToPath(new URL('../dist/', import.meta.url));
const HEADERS_FILE = new URL('../../agentic_ui/security-headers.conf', import.meta.url);

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.xml': 'text/xml; charset=utf-8',
  '.js': 'application/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

const security = Object.fromEntries(
  [...fs.readFileSync(HEADERS_FILE, 'utf8').matchAll(/^add_header\s+(\S+)\s+"([^"]*)"/gm)].map(
    ([, name, value]) => [name, value]
  )
);
if (!security['Content-Security-Policy']) throw new Error('No policy in security-headers.conf');

const isFile = (file) => fs.statSync(file, { throwIfNoEntry: false })?.isFile();

http
  .createServer((request, response) => {
    const address = decodeURI(new URL(request.url, 'http://localhost').pathname);
    const send = (status, file) => {
      response.writeHead(status, {
        ...security,
        'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream',
        'Cache-Control': 'no-cache',
      });
      fs.createReadStream(file).pipe(response);
    };
    if (address !== '/docs' && !address.startsWith('/docs/')) {
      response.writeHead(200, { 'Content-Type': 'text/plain' });
      return response.end('The app answers here.');
    }
    const name = path.join(DIST, address.slice('/docs'.length));
    const inside = name.startsWith(path.join(DIST));
    const file = inside && [name, path.join(name, 'index.html')].find(isFile);
    return file ? send(200, file) : send(404, path.join(DIST, '404.html'));
  })
  .listen(PORT, '127.0.0.1', () => console.log(`http://localhost:${PORT}/docs`));
