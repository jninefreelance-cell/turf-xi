import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), 'dist');
const PORT = Number(process.env.PORT || 3000);
const HOST = '0.0.0.0';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

async function readIfExists(path) {
  try {
    return await readFile(path);
  } catch {
    return null;
  }
}

function cacheControl(pathname) {
  if (pathname === '/' || pathname === '/index.html' || pathname === '/sw.js') {
    return 'no-store';
  }
  if (pathname.startsWith('/assets/')) return 'public, max-age=31536000, immutable';
  return 'public, max-age=86400';
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const pathname = decodeURIComponent(url.pathname);

  if (pathname === '/healthz') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok', app: 'turf-xi' }));
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { allow: 'GET, HEAD' });
    res.end('Method Not Allowed');
    return;
  }

  const relative = pathname.replace(/^\/+/, '').replace(/\.\./g, '');
  let body = relative ? await readIfExists(join(ROOT, relative)) : null;
  let servedPath = pathname;

  if (!body) {
    // Single page application fallback: every unknown route renders the app shell.
    body = await readIfExists(join(ROOT, 'index.html'));
    servedPath = '/index.html';
  }

  if (!body) {
    res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Build output missing. Run "npm run build" first.');
    return;
  }

  const type = MIME[extname(servedPath).toLowerCase()] || 'application/octet-stream';
  res.writeHead(200, {
    'content-type': type,
    'cache-control': cacheControl(servedPath),
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'same-origin',
  });
  res.end(req.method === 'HEAD' ? undefined : body);
});

server.listen(PORT, HOST, () => {
  console.log(`TURF XI serving ${ROOT} on http://${HOST}:${PORT}`);
});
