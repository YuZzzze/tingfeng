import { timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { tradingWindow } from './calendar.ts';

const host = '127.0.0.1';
const beijingOffset = 8 * 60 * 60_000;
const graceMs = 60_000;
const timeoutMs = 5_000;

function receiverConfig(env: NodeJS.ProcessEnv) {
  const token = env.HEARTBEAT_RECEIVER_TOKEN ?? '';
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(token)) throw new Error('HEARTBEAT_RECEIVER_TOKEN 无效或未配置。');

  const webhook = URL.parse(env.HEARTBEAT_RECEIVER_WEBHOOK ?? '');
  if (webhook?.protocol !== 'https:' || webhook.username || webhook.password || webhook.hash) {
    throw new Error('HEARTBEAT_RECEIVER_WEBHOOK 需要配置独立 HTTPS Webhook。');
  }

  const portText = env.HEARTBEAT_RECEIVER_PORT ?? '8788';
  const port = Number(portText);
  if (!/^\d{1,5}$/.test(portText) || port < 1 || port > 65535) {
    throw new Error('HEARTBEAT_RECEIVER_PORT 需要为 1–65535 的端口。');
  }
  return { auth: Buffer.from(`Bearer ${token}`), webhook, port };
}

export function createHeartbeatReceiver(env: NodeJS.ProcessEnv = process.env) {
  const { auth, webhook, port } = receiverConfig(env);
  let startedAt = 0;
  let day = '';
  let lastSeen = 0;
  let offline = false;
  let checked: NodeJS.Timeout | undefined;
  let notifications = Promise.resolve();

  function notify(event: 'lost' | 'recovered', at: number, eventDay: string) {
    notifications = notifications.then(async () => {
      const now = Date.now();
      const window = tradingWindow(now);
      if (!server.listening || window?.day !== eventDay) return;
      const response = await fetch(webhook, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          event,
          at: new Date(at + beijingOffset).toISOString().replace('Z', '+08:00'),
          message: event === 'lost' ? '听风心跳失联。' : '听风心跳已恢复。',
        }),
        redirect: 'error',
        signal: AbortSignal.timeout(Math.min(timeoutMs, window.closesAt - now)),
      });
      void response.body?.cancel().catch(() => {});
      if (!response.ok) throw new Error('webhook-response');
    }).catch(() => {
      console.error(`心跳接收端 Webhook 通知失败（${event}）。`);
    });
  }

  function check(at: number, received: boolean) {
    const window = tradingWindow(at);
    if (!window) return;
    if (day !== window.day) {
      day = window.day;
      lastSeen = Math.max(startedAt, window.opensAt);
      offline = false;
    }
    if (!offline && at - lastSeen >= graceMs) {
      offline = true;
      notify('lost', at, day);
    }
    if (received) {
      lastSeen = at;
      if (offline) {
        offline = false;
        notify('recovered', at, day);
      }
    }
  }

  const server = createServer({
    headersTimeout: timeoutMs,
    requestTimeout: timeoutMs,
    connectionsCheckingInterval: 1_000,
    maxHeaderSize: 4_096,
  }, (request, response) => {
    let status = 204;
    if (request.url !== '/heartbeat') {
      status = 404;
    } else if (request.method !== 'POST') {
      status = 405;
      response.setHeader('Allow', 'POST');
    } else {
      const authorization = request.headersDistinct.authorization ?? [];
      const supplied = Buffer.from(authorization[0] ?? '');
      const length = request.headers['content-length'];
      if (authorization.length !== 1 || supplied.length !== auth.length || !timingSafeEqual(supplied, auth)) {
        status = 401;
      } else if (request.headers['transfer-encoding'] !== undefined || (length !== undefined && length !== '0')) {
        status = 400;
      } else {
        check(Date.now(), true);
      }
    }
    response.writeHead(status, { Connection: 'close', 'Cache-Control': 'no-store' }).end();
  });
  server.on('checkContinue', (_request, response) => {
    response.writeHead(417, { Connection: 'close' }).end();
  });
  server.setTimeout(timeoutMs, socket => socket.destroy());
  server.on('listening', () => {
    startedAt = Date.now();
    checked = setInterval(() => check(Date.now(), false), 1_000);
  });
  server.on('close', () => clearInterval(checked));
  return { server, port };
}

if (import.meta.main) {
  try {
    const { server, port } = createHeartbeatReceiver();
    server.once('error', () => {
      console.error('心跳接收端无法监听本机端口。');
      process.exitCode = 1;
    });
    server.listen(port, host, () => console.log(`心跳接收端已监听 ${host}:${port}。`));
  } catch (error) {
    console.error(error instanceof Error ? error.message : '心跳接收端启动失败。');
    process.exitCode = 1;
  }
}
