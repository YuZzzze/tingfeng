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
const webPort = 16888;
const command = process.argv[2];
const desktop = command === 'link' || command === 'desktop-daemon' ||
  (command === 'open' && existsSync(join(packageRoot, 'client', 'TingFeng.exe')));
const token = randomBytes(32).toString('hex');
const accessTag = (key: string) => `<meta name="tingfeng-access" content="${key}">`;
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

async function handle(request: IncomingMessage, response: ServerResponse, shutdown: () => void) {
  const headers = request.headers;
  response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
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
    if (!desktop && route === '/') {
      const html = readFileSync(file, 'utf8');
      return response.end(html.replace('</head>', `${accessTag(token)}</head>`));
    }
    return response.end(readFileSync(file));
  }
  if (headers.authorization !== `Bearer ${token}`) return json({ error: 'unauthorized' }, 401);
  lastAccess = Date.now();
  if (!desktop && request.method === 'POST' && route === '/api/exit') {
    if ((await bodyOf(request)).confirm !== true) return json({ error: 'confirm-first' }, 409);
    const { pending, bot } = overview();
    if (pending || bot.pairing) return json({ error: 'busy' }, 409);
    response.once('finish', shutdown);
    return json({ result: '控制台已退出，监听状态未改变。' });
  }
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
  try { lock.exec('BEGIN EXCLUSIVE'); } catch {
    lock.close();
    console.error('该数据目录已有控制台，切换版本前请先退出原控制台。');
    process.exitCode = 1;
    return;
  }
  const server = createServer((req, res) => {
    handle(req, res, shutdown).catch(() => { if (!res.headersSent) res.writeHead(400); res.end(); });
  });
  server.once('error', (error: NodeJS.ErrnoException) => {
    if (desktop || !['EADDRINUSE', 'EACCES'].includes(error.code ?? '')) throw error;
    console.error(portError);
    process.exitCode = 2;
    shutdown();
  });
  server.listen(desktop ? 0 : webPort, host, () => {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('port-unavailable');
    origin = `http://${host}:${address.port}`;
    writeFileSync(endpointFile, JSON.stringify({ port: address.port, token, pid: process.pid, desktop }), { mode: 0o600 });
    console.log(desktop ? `${origin}/#${token}` : `${origin}/`);
  });
  const timer = setInterval(() => {
    update();
    if (desktop && connections.size === 0 && Date.now() - lastAccess > 120_000) shutdown();
  }, 2500);
  const heartbeat = setInterval(() => { for (const client of connections) client.write(': alive\n\n'); }, 12000);
  function shutdown() {
    clearInterval(timer);
    clearInterval(heartbeat);
    for (const client of connections) client.end();
    if (origin && existsSync(endpointFile)) unlinkSync(endpointFile);
    server.close(() => lock.close());
  }
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

const portError = `听风无法使用本机端口 ${webPort}。请先退出另一个控制台或检查端口占用。`;

async function currentAddress() {
  const record = JSON.parse(readFileSync(endpointFile, 'utf8'));
  if (record.desktop !== desktop || !Number.isInteger(record.port) || !/^[a-f0-9]{64}$/.test(record.token) ||
      !Number.isSafeInteger(record.pid)) return;
  process.kill(record.pid, 0);
  const base = `http://${host}:${record.port}/`;
  const options = { redirect: 'error' as const, signal: AbortSignal.timeout(1200) };
  if (desktop) {
    const reply = await fetch(`${base}api/status`, { ...options, headers: { Authorization: `Bearer ${record.token}` } });
    if (reply.ok) return `${base}#${record.token}`;
  } else if (record.port === webPort) {
    // 即使旧记录的 PID 被复用，也不能把占用固定端口的其他程序当作控制台。
    const reply = await fetch(base, options);
    if (reply.ok && (await reply.text()).includes(accessTag(record.token))) return base;
  }
}

async function link() {
  let server;
  for (let attempt = 0; attempt < 60; attempt++) {
    const address = await currentAddress().catch(() => undefined);
    if (address) {
      if (command === 'open') {
        const explorer = join(process.env.SystemRoot!, 'explorer.exe');
        spawn(explorer, [address], { windowsHide: true, stdio: 'ignore' }).unref();
      } else console.log(address);
      return;
    }
    if (server?.exitCode === 2) throw new Error(portError);
    if (!server) {
      server = spawn(process.execPath, [join(packageRoot, 'src', 'panel.ts'), desktop ? 'desktop-daemon' : 'daemon'], {
        detached: true, windowsHide: true, stdio: 'ignore', cwd: packageRoot,
      });
      server.unref();
    } else if (server.exitCode !== null && attempt >= 5) break;
    await wait(150);
  }
  throw new Error('无法启动本机控制台。请先退出其他版本的控制台，并检查安装目录。');
}

if (command === 'link' || command === 'open') await link();
else serve();
