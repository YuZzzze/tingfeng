import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const home = mkdtempSync(join(tmpdir(), 'tingfeng-heartbeat-'));
process.env.WCC_HOME = home;
const path = join(home, 'config.local.json');
const key = randomBytes(32).toString('base64url');
const endpoint = 'https://receiver.example.invalid/heartbeat';
const replacement = 'https://replacement.example.invalid/heartbeat';
const day = '2027-01-04';
const originalNow = Date.now;
const originalFetch = globalThis.fetch;
const requests = [];
let now = Date.parse(day + 'T09:14:59+08:00');
let monotonic = 1;
Date.now = () => now;
Object.defineProperty(performance, 'now', { configurable: true, value: () => monotonic });

let respond = () => new Response(null, { status: 204 });
globalThis.fetch = async (url, options) => {
  requests.push({ url, ...options });
  return respond(options);
};

function move(to) {
  const target = typeof to === 'number' ? now + to : Date.parse(to);
  monotonic += Math.max(1, target - now);
  now = target;
}

async function until(check) {
  const deadline = originalNow() + 10_000;
  while (!check()) {
    assert.ok(originalNow() < deadline, '没有收到预期的心跳结果');
    await delay(25);
  }
}

function awaitAbort({ signal }) {
  return new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
}

try {
  const { configureLocal, publicSettings, settings } = await import('../src/settings.ts');
  const { manage, overview } = await import('../src/manager.ts');
  const { openHeartbeatKey } = await import('../src/qq-store.ts');
  const { createHeartbeat } = await import('../src/heartbeat.ts');
  const { runObserver } = await import('../src/monitor.ts');
  const current = () => settings().heartbeat;
  const set = body => manage('settings', body);
  const input = { heartbeatEnabled: true, heartbeatEndpoint: endpoint };

  const legacy = { recipientBinding: 'b'.repeat(64), maxGapMs: 60_000, expiresAt: '2027-05-06T00:00:00Z' };
  writeFileSync(path, JSON.stringify({ desktop: { executable: process.execPath }, delivery: legacy }));
  await set({ heartbeatEnabled: false, maxGapSeconds: 60, expiresAt: legacy.expiresAt });
  assert.deepEqual(settings().delivery, legacy);
  await set({ expiresAt: '2027-05-06T15:00:00+08:00' });
  assert.equal(settings().delivery.recipientBinding, legacy.recipientBinding);
  await assert.rejects(set({ expiresAt: 'not-a-date' }), /invalid-settings/);
  assert.equal(publicSettings().heartbeatEnabled, false);
  assert.equal(publicSettings().heartbeatEndpoint, '');
  assert.equal(publicSettings().heartbeatKeySet, false);
  assert.equal(createHeartbeat(current(), current, 15_000, () => false), undefined);
  await assert.rejects(set({ ...input, heartbeatKeySet: true }), /^Error: heartbeat-key-required$/);
  for (const address of [
    'http://receiver.example.invalid/heartbeat', 'https://@receiver.example.invalid/heartbeat',
    'https://user:password@receiver.example.invalid/heartbeat', endpoint + '?', endpoint + '#',
    endpoint + '/', endpoint.replace('/heartbeat', '/Heartbeat'), endpoint.replace('/heartbeat', '/x/../heartbeat'),
  ]) {
    await assert.rejects(set({ ...input, heartbeatEndpoint: address, heartbeatKey: key }), /invalid-heartbeat/);
  }
  await assert.rejects(set({ ...input, heartbeatEnabled: 'true', heartbeatKey: key }), /invalid-heartbeat/);
  for (const heartbeatKey of [key.slice(0, 31), key + '\n', 'a'.repeat(129), key + ':']) {
    await assert.rejects(set({ ...input, heartbeatKey }), /invalid-heartbeat/);
  }
  const initial = readFileSync(path, 'utf8');
  const systemRoot = process.env.SystemRoot;
  try {
    process.env.SystemRoot = home;
    await assert.rejects(set({ ...input, heartbeatKey: key }), /heartbeat-storage-failed/);
    assert.equal(readFileSync(path, 'utf8'), initial);
  } finally {
    process.env.SystemRoot = systemRoot;
  }

  const result = await set({ ...input, heartbeatKey: key });
  const { encryptedKey } = current();
  assert.ok(encryptedKey);
  assert.ok(!readFileSync(path, 'utf8').includes(key));
  const status = overview();
  assert.equal(status.config.heartbeatEnabled, true);
  assert.equal(status.config.heartbeatEndpoint, endpoint);
  assert.equal(status.config.heartbeatKeySet, true);
  for (const secret of [key, encryptedKey]) assert.ok(!JSON.stringify({ result, status }).includes(secret));
  await assert.rejects(openHeartbeatKey(replacement, encryptedKey, new AbortController().signal), /heartbeat-storage-failed/);
  await set({ ...input, heartbeatKey: '' });
  assert.equal(current().encryptedKey, encryptedKey);
  await assert.rejects(set({ ...input, heartbeatEndpoint: replacement }), /heartbeat-key-required/);
  assert.equal(current().endpoint, endpoint);
  configureLocal({ autoRestart: true }, false);
  assert.equal(current().encryptedKey, encryptedKey);

  let paused = false;
  const sender = createHeartbeat(current(), current, 45_000, () => paused);
  sender.recordPoll(day, 'prepared');
  sender.tick();
  assert.equal(requests.length, 0);
  move(1_000);
  sender.tick();
  await until(() => sender.state === 'ok');
  assert.equal(requests.length, 1, '开盘可沿用同日仍新鲜的盘前准备进展');
  const { url, method, headers, redirect, body } = requests[0];
  assert.equal(url, endpoint);
  assert.equal(method, 'POST');
  assert.equal(headers.Authorization, 'Bearer ' + key);
  assert.equal(redirect, 'error');
  assert.equal(body, undefined);

  move(15_000);
  respond = () => new Response(null, { status: 302 });
  sender.tick();
  await until(() => sender.state === 'failed');
  assert.equal(requests.length, 2);

  move(15_000);
  respond = () => new Response(null, { status: 204 });
  sender.tick();
  await until(() => sender.state === 'ok');
  assert.equal(requests.length, 3);

  move(15_000);
  respond = awaitAbort;
  sender.tick();
  assert.equal(requests.length, 4);
  move(15_000);
  sender.recordPoll(day, 'observing');
  sender.tick();
  assert.equal(requests.length, 4, '请求未结束时不得并发发送');
  await until(() => sender.state === 'failed');
  assert.equal(requests[3].signal.reason.name, 'TimeoutError');
  move(50_001);
  sender.tick();
  assert.equal(requests.length, 4, '真实轮询进展过期后不得继续心跳');

  sender.recordPoll(day, 'observing');
  paused = true;
  sender.tick();
  paused = false;
  sender.tick();
  assert.equal(requests.length, 4, '暂停后须有新的轮询进展');
  assert.equal(sender.state, undefined);
  sender.recordPoll(day, 'unreadable');
  sender.tick();
  assert.equal(requests.length, 5);
  await set({ heartbeatEnabled: false });
  sender.tick();
  assert.ok(requests[4].signal.aborted);
  assert.equal(current().encryptedKey, encryptedKey);
  assert.equal(createHeartbeat(current(), current, 15_000, () => false), undefined);
  await set(input);
  move(15_000);
  sender.recordPoll(day, 'observing');
  sender.tick();
  assert.equal(requests.length, 5, '重新开启须重启监听');

  const stale = createHeartbeat(current(), current, 15_000, () => false);
  await set({ heartbeatEnabled: false });
  await set(input);
  stale.recordPoll(day, 'monitoring');
  stale.tick();
  assert.equal(current().encryptedKey, encryptedKey);
  let pauseChecks = 0;
  const interrupted = createHeartbeat(current(), current, 15_000, () => ++pauseChecks > 1);
  interrupted.recordPoll(day, 'poll-failed');
  interrupted.tick();
  await until(() => pauseChecks === 2);
  assert.equal(requests.length, 5, '解密期间暂停或快速开关后不得继续发送');
  interrupted.stop();

  const restarted = createHeartbeat(current(), current, 15_000, () => false);
  move(day + 'T15:00:00+08:00');
  restarted.recordPoll(day, 'monitoring');
  restarted.tick();
  move('2027-01-09T10:00:00+08:00');
  restarted.recordPoll('2027-01-09', 'monitoring');
  restarted.tick();
  assert.equal(requests.length, 5);
  move('2027-01-11T09:15:00+08:00');
  restarted.recordPoll('2027-01-11', 'monitoring');
  restarted.tick();
  await until(() => requests.length === 6);
  restarted.stop();
  assert.ok(requests[5].signal.aborted);
  assert.equal(restarted.state, undefined);

  const tampered = { ...current(), endpoint: replacement };
  const mismatched = createHeartbeat(tampered, () => tampered, 15_000, () => false);
  mismatched.recordPoll('2027-01-11', 'observing');
  mismatched.tick();
  await until(() => mismatched.state === 'failed');
  assert.equal(requests.length, 6, '不得向改写后的接收地址发送密钥');
  move('2027-01-12T09:14:59+08:00');
  const controller = new AbortController();
  const reads = [];
  await runObserver({
    tradingDay: () => true,
    read: async () => {
      reads.push(now);
      if (reads.length === 2) move(18_000);
      return { article: {}, comments: { total: 1, loaded: 1, folded: 0 }, authorDigest: 'ok' };
    },
    report: event => { if (event.status === 'observing') controller.abort(); },
    schedule: {
      intervalMs: 45_000, alignOpen: true, suspended: () => false,
      waitForNext: async delay => { assert.ok(reads.length <= 2); move(delay); },
    },
  }, controller.signal);
  assert.equal(reads[1] - reads[0], 1000, '观察模式应在开盘时启动首轮读取');
  console.log('失联提醒检查通过，覆盖设置与脱敏、DPAPI 地址绑定、请求约定、超时、暂停、停用和交易时段。');
} finally {
  Date.now = originalNow;
  delete performance.now;
  globalThis.fetch = originalFetch;
  rmSync(home, { recursive: true, force: true, maxRetries: 3 });
}
