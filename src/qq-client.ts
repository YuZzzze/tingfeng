import { createHash } from 'node:crypto';
import type { PrivateDelivery } from './qq.ts';

export interface DeliverySettings {
  recipientBinding: string;
  expiresAt: string;
  maxGapMs: number;
}

export interface BotCredentials {
  appId: string;
  appSecret: string;
}

export interface BotIdentity extends BotCredentials {
  userOpenid: string;
}

export async function getBotToken(credentials: BotCredentials, signal: AbortSignal) {
  const { appId, appSecret } = credentials;
  if (typeof appId !== 'string' || !/^\d+$/.test(appId) || typeof appSecret !== 'string' || !appSecret.trim()) {
    throw new Error('qq-credentials-missing');
  }
  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(12_000)]);
  requestSignal.throwIfAborted();
  const response = await fetch('https://api.bot.qq.com/app/getAppAccessToken', {
    method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ appId, clientSecret: appSecret }),
    signal: requestSignal,
  });
  const data = await response.json() as Record<string, unknown>;
  requestSignal.throwIfAborted();
  const lifetime = Number(data?.expires_in) * 1000;
  if (!response.ok || typeof data?.access_token !== 'string' || !data.access_token.trim() ||
      !Number.isSafeInteger(lifetime) || lifetime <= 0) {
    const code = typeof data?.code === 'number' ? data.code : response.status;
    throw new Error(`qq-token-unavailable:${code}`);
  }
  return { token: data.access_token, lifetime };
}

export function recipientBinding(appId: string, recipient: string): string {
  return createHash('sha256').update(`${appId}:${recipient}`).digest('hex');
}

export function privateDelivery(settings: DeliverySettings, signal: AbortSignal,
                                paused: () => boolean, identity?: BotIdentity): PrivateDelivery & { verify(): Promise<void> } {
  const appId = identity ? identity.appId : process.env.WCC_QQ_APP_ID;
  const clientSecret = identity ? identity.appSecret : process.env.WCC_QQ_APP_SECRET;
  const recipient = identity ? identity.userOpenid : process.env.WCC_QQ_OPEN_ID;
  if (!appId || !/^\d+$/.test(appId) || !clientSecret?.trim() || !recipient ||
      !/^[A-Za-z0-9_-]{12,128}$/.test(recipient)) {
    throw new Error('qq-credentials-missing');
  }
  const binding = recipientBinding(appId, recipient);
  const deadline = Date.parse(settings.expiresAt);
  if (settings.recipientBinding !== binding || !Number.isFinite(deadline) || deadline <= Date.now() ||
      !/(Z|[+-]\d\d:\d\d)$/.test(settings.expiresAt) ||
      !Number.isSafeInteger(settings.maxGapMs) || settings.maxGapMs <= 0) {
    throw new Error('qq-authorization-missing');
  }

  const route = `/v2/users/${recipient}`;
  let token = '';
  let refreshAt = 0;
  const authorized = () => !signal.aborted && !paused() && Date.now() < deadline;

  function requestSignal(timeoutMs: number, operationSignal?: AbortSignal) {
    const timeout = AbortSignal.timeout(Math.max(0, Math.min(timeoutMs, deadline - Date.now())));
    return AbortSignal.any(operationSignal ? [signal, operationSignal, timeout] : [signal, timeout]);
  }

  function checkCurrent(request: AbortSignal, stillCurrent?: () => boolean) {
    request.throwIfAborted();
    if (!authorized() || stillCurrent?.() === false) throw new Error('qq-paused');
  }

  async function post(path: string, body: object, bearer: string, operationSignal?: AbortSignal, stillCurrent?: () => boolean) {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (bearer) headers.Authorization = `QQBot ${bearer}`;
    const payload = JSON.stringify(body);
    const request = requestSignal(10_000, operationSignal);
    checkCurrent(request, stillCurrent);
    const response = await fetch(`https://api.bot.qq.com${path}`, {
      method: 'POST', headers, body: payload, redirect: 'error', signal: request,
    });
    if (response.status === 401) refreshAt = 0;
    const data = await response.json() as Record<string, unknown>;
    request.throwIfAborted();
    if (!data || typeof data !== 'object') throw new Error('qq-invalid-response');
    return { data, status: response.status, ok: response.ok && (data.code === undefined || data.code === 0) };
  }

  async function accessToken(operationSignal?: AbortSignal, stillCurrent?: () => boolean): Promise<string> {
    const request = requestSignal(12_000, operationSignal);
    checkCurrent(request, stillCurrent);
    const now = Date.now();
    if (now < refreshAt) return token;
    const result = await getBotToken({ appId: appId!, appSecret: clientSecret! }, request);
    const lifetime = result.lifetime;
    token = result.token;
    refreshAt = now + lifetime - Math.min(60_000, lifetime / 3);
    return token;
  }

  return {
    maxGapMs: settings.maxGapMs,
    async verify() { await accessToken(); },
    authorizedForBoundRecipient: authorized,
    async uploadImage(png, { signal: operationSignal, stillCurrent }) {
      if (png.length >= 5 * 1024 * 1024 || !Buffer.from(png.subarray(0, 8)).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) {
        throw new Error('qq-image-not-supported');
      }
      const { ok, data } = await post(`${route}/files`, {
        file_type: 1, srv_send_msg: false, file_data: Buffer.from(png).toString('base64'),
      }, await accessToken(operationSignal, stillCurrent), operationSignal, stillCurrent);
      if (!ok || typeof data.file_info !== 'string' || !data.file_info.trim()) throw new Error('qq-upload-failed');
      return { file_info: data.file_info };
    },
    async postMessage(message, stillCurrent, operationSignal) {
      const bearer = await accessToken(operationSignal, stillCurrent);
      if (!stillCurrent()) return 'unknown';
      const { ok, status, data } = await post(`${route}/messages`, {
        media: { file_info: message.media.file_info }, msg_type: 7, msg_seq: 1,
      }, bearer, operationSignal, stillCurrent);
      if (status >= 400 && status < 500 && status !== 408) return 'rejected';
      return ok && typeof data.id === 'string' && data.id.trim() ? 'accepted' : 'unknown';
    },
  };
}
