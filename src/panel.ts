import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { existsSync, mkdirSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { history, image, manage, overview } from './manager.ts';
import { packageRoot, runtimeDirectory } from './paths.ts';

const dist = join(packageRoot, 'panel', 'dist');
const endpointFile = join(runtimeDirectory, 'panel.local.json');
const host = '127.0.0.1';
const token = randomBytes(32).toString('hex');
const connections = new Set<ServerResponse>();
let origin = '';
let lastAccess = Date.now();
let lastSnapshot = '';

async function bodyOf(request: IncomingMessage) {
  if (request.headers['content-type'] !== 'application/json') throw new Error('invalid-body');
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 8192) throw new Error('invalid-body');
    chunks.push(chunk);
  }
  const data = JSON.parse(Buffer.concat(chunks).toString());
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('invalid-body');
  return data;
}

function update() {
  if (!connections.size) return;
  try {
    const next = JSON.stringify(overview());
    if (lastSnapshot !== next) {
      for (const response of connections) response.write(`data: ${next}\n\n`);
      lastSnapshot = next;
    }
  } catch {
    for (const response of connections) response.end();
  }
}

async function handle(request: IncomingMessage, response: ServerResponse) {
  const headers = request.headers;
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('Content-Security-Policy', "default-src 'self'; connect-src 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'none'");
  const json = (data: unknown, code = 200) => {
    response.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify(data));
  };
  if (`http://${headers.host}` !== origin || (headers.origin && headers.origin !== origin) ||
      (headers['sec-fetch-site'] && !['none', 'same-origin'].includes(headers['sec-fetch-site']))) return json({}, 403);
  const url = new URL(request.url || '/', origin);
  const route = url.pathname;
  if (request.method === 'GET' && (route === '/' || /^\/assets\/[\w.-]+\.(js|css)$/.test(route))) {
    const file = join(dist, route === '/' ? 'index.html' : route.slice(1));
    if (!existsSync(file)) return json({}, 404);
    const type = file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html';
    response.writeHead(200, { 'Content-Type': `${type}; charset=utf-8` });
    return response.end(readFileSync(file));
  }
  if (headers.authorization !== `Bearer ${token}`) return json({ error: 'unauthorized' }, 401);
  lastAccess = Date.now();
  if (request.method === 'GET') {
    if (route === '/api/status') return json(overview());
    if (route === '/api/history') return json(history(url.searchParams.get('day') ?? ''));
    if (/^\/api\/images\/\d+$/.test(route)) {
      const png = image(Number(route.split('/').pop()));
      response.writeHead(200, { 'Content-Type': 'image/png' });
      return response.end(png);
    }
    if (route === '/api/events') {
      const snapshot = JSON.stringify(overview());
      response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Connection': 'keep-alive' });
      response.write(`data: ${snapshot}\n\n`);
      connections.add(response);
      response.once('close', () => { connections.delete(response); lastAccess = Date.now(); });
      return;
    }
  }
  if (request.method === 'POST' && /^\/api\/actions\/[a-z-]+$/.test(route)) {
    try {
      const result = await manage(route.slice('/api/actions/'.length), await bodyOf(request));
      json({ result });
    } catch (error) {
      const code = error instanceof Error && /^[a-z-]{2,40}$/.test(error.message) ? error.message : 'operation-failed';
      json({ error: code }, 409);
    } finally { update(); }
    return;
  }
  json({}, 404);
}

function serve() {
  if (!existsSync(join(dist, 'index.html'))) throw new Error('panel-not-built');
  mkdirSync(runtimeDirectory, { recursive: true, mode: 0o700 });
  const lock = new DatabaseSync(join(runtimeDirectory, 'panel.sqlite'));
  try { lock.exec('BEGIN EXCLUSIVE'); } catch { lock.close(); return; }
  const server = createServer((req, res) => {
    handle(req, res).catch(() => { if (!res.headersSent) res.writeHead(400); res.end(); });
  });
  server.listen(0, host, () => {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('port-unavailable');
    origin = `http://${host}:${address.port}`;
    writeFileSync(endpointFile, JSON.stringify({ port: address.port, token, pid: process.pid }), { mode: 0o600 });
    if (process.argv[2] !== 'daemon') console.log(`${origin}/#${token}`);
  });
  const timer = setInterval(() => {
    update();
    if (process.argv[2] === 'daemon' && connections.size === 0 && Date.now() - lastAccess > 120_000) shutdown();
  }, 2500);
  const heartbeat = setInterval(() => { for (const client of connections) client.write(': alive\n\n'); }, 12000);
  function shutdown() {
    clearInterval(timer);
    clearInterval(heartbeat);
    server.close();
    server.closeAllConnections();
    if (existsSync(endpointFile)) unlinkSync(endpointFile);
    lock.close();
  }
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

async function link() {
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      const record = JSON.parse(readFileSync(endpointFile, 'utf8'));
      if (Number.isInteger(record.port) && /^[a-f0-9]{64}$/.test(record.token) && Number.isSafeInteger(record.pid)) {
        process.kill(record.pid, 0);
        const base = `http://${host}:${record.port}`;
        const reply = await fetch(`${base}/api/status`, { headers: { Authorization: `Bearer ${record.token}` },
          redirect: 'error', signal: AbortSignal.timeout(1200) });
        if (reply.ok) {
          const address = `${base}/#${record.token}`;
          if (process.argv[2] === 'open') {
            const explorer = join(process.env.SystemRoot!, 'explorer.exe');
            spawn(explorer, [address], { windowsHide: true, stdio: 'ignore' }).unref();
          } else console.log(address);
          return;
        }
      }
    } catch { }
    if (attempt === 0 || attempt === 25) {
      const server = spawn(process.execPath, [join(packageRoot, 'src', 'panel.ts'), 'daemon'], {
        detached: true, windowsHide: true, stdio: 'ignore', cwd: packageRoot,
      });
      server.unref();
    }
    await wait(150);
  }
  throw new Error('panel-unavailable');
}

if (process.argv[2] === 'link' || process.argv[2] === 'open') await link();
else serve();
