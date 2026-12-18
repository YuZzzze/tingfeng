import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { getBotToken } from './qq-client.ts';
import { isBound, qqDirectory, readCredentials, readIdentity, saveIdentity } from './qq-store.ts';

const bindWindowMs = 15 * 60_000;

interface GatewayEvent {
  op: number;
  s?: number;
  t?: string;
  d?: {
    heartbeat_interval?: number;
    author?: { user_openid?: string };
    content?: string;
  };
}

async function gatewayUrl(token: string, signal: AbortSignal): Promise<URL> {
  const response = await fetch('https://api.bot.qq.com/gateway', {
    headers: { Authorization: `QQBot ${token}` }, redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
  });
  if (!response.ok) throw new Error(`gateway-http:${response.status}`);
  const data = await response.json() as { url?: string };
  if (!data?.url) throw new Error('gateway-unavailable');
  const endpoint = new URL(data.url);
  if (endpoint.protocol !== 'wss:' || endpoint.username || endpoint.password || endpoint.port ||
      !endpoint.hostname.endsWith('.sgroup.qq.com')) throw new Error('gateway-untrusted');
  return endpoint;
}

function receiveBinding(endpoint: URL, token: string, signal: AbortSignal, phrase: string,
                        onReady: (phrase: string, expiresAt: number) => void): Promise<string> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(endpoint);
    let deadline = 0;
    let lastSequence: number | null = null;
    let heartbeat: NodeJS.Timeout | undefined;
    let waitingForAck = false;
    let ended = false;
    let timeout = setTimeout(() => finish('gateway-timeout'), 20_000);
    const cancel = () => finish('binding-cancelled');

    function finish(reason: string, recipient?: string) {
      if (ended) return;
      ended = true;
      clearTimeout(timeout);
      clearInterval(heartbeat);
      signal.removeEventListener('abort', cancel);
      socket.close();
      if (recipient) resolve(recipient);
      else reject(new Error(reason));
    }

    function beat() {
      if (waitingForAck || socket.readyState !== WebSocket.OPEN) return finish('gateway-heartbeat');
      waitingForAck = true;
      socket.send(JSON.stringify({ op: 1, d: lastSequence }));
    }

    signal.addEventListener('abort', cancel, { once: true });
    socket.onclose = event => finish(`gateway-closed:${event.code}`);
    socket.onerror = () => finish('gateway-unavailable');
    socket.onmessage = event => {
      if (ended || typeof event.data !== 'string') return;
      try {
        const frame = JSON.parse(event.data) as GatewayEvent;
        if (typeof frame.s === 'number') lastSequence = frame.s;
        if (frame.op === 10) {
          const interval = Number(frame.d?.heartbeat_interval);
          if (heartbeat || !Number.isSafeInteger(interval) || interval < 1000 || interval > 180_000) {
            return finish('gateway-protocol');
          }
          socket.send(JSON.stringify({ op: 2, d: { token: `QQBot ${token}`, intents: 1 << 25, shard: [0, 1] } }));
          heartbeat = setInterval(beat, interval);
        } else if (frame.op === 11) {
          waitingForAck = false;
        } else if (frame.op === 7 || frame.op === 9) {
          finish('gateway-interrupted');
        } else if (frame.op === 0 && frame.t === 'READY' && heartbeat && !deadline) {
          clearTimeout(timeout);
          deadline = Date.now() + bindWindowMs;
          timeout = setTimeout(() => finish('binding-expired'), bindWindowMs);
          onReady(phrase, deadline);
        } else if (frame.op === 0 && frame.t === 'C2C_MESSAGE_CREATE' && Date.now() < deadline &&
                   typeof frame.d?.content === 'string' && frame.d.content.trim() === phrase) {
          const sender = frame.d.author?.user_openid;
          if (typeof sender === 'string' && /^[A-Za-z0-9_-]{12,128}$/.test(sender)) finish('', sender);
        }
      } catch {
        finish('gateway-protocol');
      }
    };
  });
}

export async function bindRecipient(signal: AbortSignal, onReady: (phrase: string, expiresAt: number) => void,
                                    action: 'bind' | 'bind-test' | 'bind-article' = 'bind') {
  const credentials = readCredentials();
  const lock = new DatabaseSync(join(qqDirectory(), 'pairing.sqlite'));
  try {
    try {
      lock.exec('BEGIN EXCLUSIVE');
    } catch {
      throw new Error('binding-in-progress');
    }
    if (isBound()) return;
    const { token } = await getBotToken(credentials, signal);
    const endpoint = await gatewayUrl(token, signal);
    const intent = { bind: '绑定', 'bind-test': '绑定并试发', 'bind-article': '绑定并收图' }[action];
    const phrase = `${intent} ${randomBytes(6).toString('hex')}`;
    const userOpenid = await receiveBinding(endpoint, token, signal, phrase, onReady);
    signal.throwIfAborted();
    saveIdentity({ ...credentials, userOpenid });
    const identity = readIdentity();
    if (identity.userOpenid !== userOpenid || identity.appId !== credentials.appId) throw new Error('binding-invalid');
    return identity;
  } finally {
    lock.close();
  }
}
