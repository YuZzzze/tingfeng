import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { request } from 'node:http';
import { connect } from 'node:net';
import { mock } from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createHeartbeatReceiver } from '../src/heartbeat-receiver.ts';

const token = 'h'.repeat(32);
const authorization = `Bearer ${token}`;
const webhook = 'https://independent.invalid/private-hook';
const env = { HEARTBEAT_RECEIVER_TOKEN: token, HEARTBEAT_RECEIVER_WEBHOOK: webhook };
for (const invalid of [
  {},
  { ...env, HEARTBEAT_RECEIVER_TOKEN: token + '\n' },
  { ...env, HEARTBEAT_RECEIVER_WEBHOOK: 'http://independent.invalid/hook' },
  { ...env, HEARTBEAT_RECEIVER_WEBHOOK: 'https://user:secret@independent.invalid/' },
  { ...env, HEARTBEAT_RECEIVER_PORT: '65536' },
]) assert.throws(() => createHeartbeatReceiver(invalid), /HEARTBEAT_RECEIVER_/);

const unconfigured = spawnSync(process.execPath, [
  fileURLToPath(new URL('../src/heartbeat-receiver.ts', import.meta.url)),
], {
  env: { ...process.env, NODE_OPTIONS: '', HEARTBEAT_RECEIVER_TOKEN: '', HEARTBEAT_RECEIVER_WEBHOOK: '' },
  encoding: 'utf8',
  timeout: 5_000,
  windowsHide: true,
});
assert.equal(unconfigured.status, 1);
assert.match(unconfigured.stderr, /HEARTBEAT_RECEIVER_TOKEN/);
assert.equal(unconfigured.stdout, '');

const notifications = [];
const diagnostics = [];
let clock;
let webhookReply = () => new Response(null, { status: 204 });
mock.method(Date, 'now', () => clock);
mock.method(console, 'error', message => diagnostics.push(message));
mock.method(globalThis, 'fetch', async (url, options) => {
  assert.equal(url.href, webhook);
  assert.equal(options.method, 'POST');
  assert.deepEqual(options.headers, { 'Content-Type': 'application/json' });
  assert.equal(options.redirect, 'error');
  assert.ok(options.signal instanceof AbortSignal);
  notifications.push(JSON.parse(options.body));
  return webhookReply(options.signal);
});
mock.timers.enable({ apis: ['setInterval'] });

function time(beijing) {
  clock = Date.parse(`${beijing}+08:00`);
}

async function tick(beijing) {
  time(beijing);
  mock.timers.tick(1_000);
  await flush();
}

function post(port, options = {}, body) {
  return new Promise((resolve, reject) => {
    const outgoing = request({
      host: '127.0.0.1', port, path: '/heartbeat', method: 'POST',
      headers: { Authorization: authorization, 'Content-Length': 0 },
      ...options,
    }, response => {
      response.resume();
      response.on('end', () => resolve(response.statusCode));
      response.on('error', reject);
    });
    outgoing.on('error', reject);
    outgoing.end(body);
  });
}

async function withReceiver(started, exercise) {
  notifications.length = 0;
  diagnostics.length = 0;
  time(started);
  const { server, port: configuredPort } = createHeartbeatReceiver(env);
  assert.equal(configuredPort, 8788);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { address, port } = server.address();
  assert.equal(address, '127.0.0.1');
  try {
    await exercise(port);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

const events = () => notifications.map(notification => notification.event);

try {
  await withReceiver('2027-01-01T09:15:00', async port => {
    await tick('2027-01-01T12:00:00'); // Exchange holiday.
    await tick('2027-01-02T12:00:00'); // Weekend.
    await tick('2027-01-04T09:14:59');
    assert.equal(await post(port), 204);
    await tick('2027-01-04T09:15:59.999');
    assert.deepEqual(events(), []);
    assert.equal(await post(port, { path: '/heartbeat?data=unexpected' }), 404);
    assert.equal(await post(port, { method: 'GET' }), 405);
    assert.equal(await post(port, { headers: {} }), 401);
    assert.equal(await post(port, { headers: { Authorization: `Bearer ${'x'.repeat(32)}` } }), 401);
    assert.equal(await post(port, { headers: { Authorization: [authorization, authorization] } }), 401);
    assert.equal(await post(port, { headers: { Authorization: authorization, 'Content-Length': 1 } }, 'x'), 400);
    assert.equal(await post(port, { headers: { Authorization: authorization, 'Transfer-Encoding': 'chunked' } }), 400);

    await tick('2027-01-04T09:16:00');
    assert.deepEqual(notifications, [{ event: 'lost', at: '2027-01-04T09:16:00.000+08:00', message: '听风心跳失联。' }]);
    await tick('2027-01-04T09:40:00');
    assert.deepEqual(events(), ['lost']);
    assert.equal(await post(port, { headers: { Authorization: authorization, 'X-Heartbeat-At': '2000-01-01' } }), 204);
    assert.equal(await post(port), 204);
    assert.deepEqual(notifications[1], { event: 'recovered', at: '2027-01-04T09:40:00.000+08:00', message: '听风心跳已恢复。' });

    await tick('2027-01-04T12:00:00'); // Continuous monitoring through lunch.
    assert.deepEqual(events(), ['lost', 'recovered', 'lost']);
    await tick('2027-01-04T15:00:00');
    assert.equal(await post(port), 204);
    await tick('2027-01-05T09:15:59.999');
    assert.equal(await post(port), 204);
    await tick('2027-01-05T09:16:59.998');
    assert.deepEqual(events(), ['lost', 'recovered', 'lost']);
    await tick('2027-01-05T09:16:59.999');
    assert.deepEqual(events(), ['lost', 'recovered', 'lost', 'lost']);
    await tick('2028-01-03T12:00:00'); // Unknown calendar year.
    assert.deepEqual(events(), ['lost', 'recovered', 'lost', 'lost']);
  });

  await withReceiver('2027-01-04T14:59:30', async () => {
    await tick('2027-01-04T15:00:30'); // Process resumes after close.
    assert.deepEqual(events(), []);
  });

  await withReceiver('2027-01-04T10:00:00', async port => {
    const partial = connect(port, '127.0.0.1');
    try {
      await once(partial, 'connect');
      partial.write(`POST /heartbeat HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: ${authorization}\r\n`);
      await tick('2027-01-04T10:00:59.999');
      assert.deepEqual(events(), []);
      await tick('2027-01-04T10:01:00');
      assert.deepEqual(events(), ['lost']); // Incomplete headers never count as a receipt.
      partial.write('\r\n');
      assert.match((await once(partial, 'data'))[0].toString(), /^HTTP\/1.1 204 /);
      assert.deepEqual(events(), ['lost', 'recovered']);
    } finally {
      partial.destroy();
    }
  });

  await withReceiver('2027-01-04T14:58:58', async port => {
    let abort;
    webhookReply = signal => {
      abort = once(signal, 'abort');
      return abort.then(() => { throw new Error(webhook); });
    };
    await tick('2027-01-04T14:59:58');
    assert.deepEqual(events(), ['lost']);
    time('2027-01-04T14:59:59');
    assert.equal(await post(port), 204);
    assert.deepEqual(events(), ['lost']); // Recovery is queued behind the one loss attempt.
    await tick('2027-01-04T15:00:00');
    const keepAlive = setTimeout(() => {}, 6_000);
    try {
      await abort;
      await flush();
    } finally {
      clearTimeout(keepAlive);
    }
    assert.deepEqual(events(), ['lost']); // Expired recovery is not sent after close.
    assert.deepEqual(diagnostics, ['心跳接收端 Webhook 通知失败（lost）。']);
    await tick('2027-01-04T15:01:00');
    assert.deepEqual(events(), ['lost']);
  });
} finally {
  mock.timers.reset();
  mock.restoreAll();
}

console.log('心跳接收端验证通过，覆盖回环鉴权、北京交易时段、60 秒缺报和恢复、慢请求及 Webhook 超时。');
