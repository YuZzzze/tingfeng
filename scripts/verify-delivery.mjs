import assert from 'node:assert/strict';
import { randomInt, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { mock } from 'node:test';
import { crc32, deflateSync } from 'node:zlib';

const home = mkdtempSync(join(tmpdir(), 'tingfeng-delivery-'));
const previousHome = process.env.WCC_HOME;
process.env.WCC_HOME = home;
const { account, intactScreenshot } = await import('../src/wechat.ts');
const { Journal } = await import('../src/journal.ts');
const { runMonitor, runObserver } = await import('../src/monitor.ts');
const { privateDelivery, recipientBinding } = await import('../src/qq-client.ts');
const identity = { appId: String(randomInt(100_000, 1_000_000)), appSecret: randomUUID(), userOpenid: randomUUID() };
const token = { access_token: randomUUID(), expires_in: 3600 };
function chunk(kind, data) {
  const chunk = Buffer.alloc(data.length + 12);
  chunk.writeUInt32BE(data.length);
  chunk.write(kind, 4, 'ascii');
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  return chunk;
}
const header = Buffer.alloc(13);
header.writeUInt32BE(1);
header.writeUInt32BE(1, 4);
header[8] = 8;
const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
  chunk('IDAT', deflateSync(Buffer.from([0, 255]))), chunk('IEND', Buffer.alloc(0))]);
assert.ok(intactScreenshot(png), 'synthetic PNG fixture');
let scenario = 0;

function waitForAbort(signal, observed, operation) {
  return new Promise((_, reject) => {
    const watchdog = setTimeout(() => reject(new Error(`Uncancelled ${operation}`)), 5000);
    const cancel = () => {
      clearTimeout(watchdog);
      observed.push(operation);
      reject(signal.reason);
    };
    if (signal.aborted) cancel();
    else signal.addEventListener('abort', cancel, { once: true });
  });
}

async function runCase({ rows = 2, polls = 1, intervalMs = 15_000, maxGapMs = 60_000, pollGapMs = 1000, adjustRead, readStatus,
                         onCapture, onRequest, untilExpires = 3600_000, start = '10:00:00', captureOnly = false,
                         pruneConfirmedImages, baselineFirst = false, simulateFirstDeadline = false }) {
  const day = new Date(Date.UTC(2026, 10, 2 * ++scenario)).toISOString().slice(0, 10);
  let now = Date.parse(`${day}T${start}+08:00`);
  const article = { account, id: `fixture-${day}`, publishedAt: now - 86_400_000 };
  const comments = Array.from({ length: rows }, (_, index) => ({
    occurrenceId: `row-${index}`, author: true, body: `fixture ${index}`, minimumAgeMs: 0, maximumAgeMs: 60_000,
  }));
  const controller = new AbortController();
  const calls = [];
  const reads = [];
  const reports = [];
  const prunes = [];
  const cancellations = [];
  const failures = [];
  let currentPoll = 0;
  let capturing;
  let paused = false;
  let suspended = false;
  let trading = true;
  const controls = {
    pause: () => { paused = true; },
    suspend: () => { suspended = true; },
    close: () => { now = Date.parse(`${day}T15:00:00+08:00`); },
    expire: () => { now += untilExpires; },
    cancel: () => controller.abort(),
    disallowTrading: () => { trading = false; },
  };
  const readRows = () => {
    const db = new DatabaseSync(join(home, 'runtime', 'monitor.sqlite'), { readOnly: true });
    try {
      return db.prepare(`SELECT occurrence, state, hold, uploaded_at, attempted_at, result_at
        FROM comments WHERE day = ? ORDER BY task`).all(day);
    } finally {
      db.close();
    }
  };
  mock.method(Date, 'now', () => now);
  const prune = Journal.prototype.pruneConfirmedImages;
  mock.method(Journal.prototype, 'pruneConfirmedImages', function (at) {
    prunes.push(at);
    return prune.call(this, at);
  });
  mock.method(globalThis, 'fetch', async (input, init) => {
    const url = new URL(input);
    const parts = url.pathname.split('/');
    const operation = parts.at(-1);
    const payload = JSON.parse(init.body);
    const row = operation === 'messages' ? payload.media.file_info : capturing;
    try {
      assert.equal(url.origin, 'https://api.bot.qq.com');
      assert.equal(init.method, 'POST');
      assert.equal(init.signal.aborted, false);
      if (operation === 'getAppAccessToken') {
        assert.deepEqual(payload, { appId: identity.appId, clientSecret: identity.appSecret });
      } else {
        assert.deepEqual(parts.slice(0, -1), ['', 'v2', 'users', identity.userOpenid]);
        assert.equal(init.headers.Authorization, `QQBot ${token.access_token}`);
        assert.ok(row);
        if (operation === 'files') {
          assert.deepEqual(payload, { file_type: 1, srv_send_msg: false, file_data: png.toString('base64') });
        } else {
          assert.equal(operation, 'messages');
          assert.equal(payload.msg_type, 7);
          const record = readRows().find(record => record.occurrence === row);
          assert.ok(record.uploaded_at);
          assert.equal(record.state, 'unknown');
          assert.equal(record.attempted_at, now);
          assert.equal(record.result_at, null);
        }
      }
    } catch (error) {
      failures.push(error);
      throw error;
    }
    calls.push({ operation, row, currentPoll, at: performance.now() });
    const response = await onRequest?.({ operation, row, controls, signal: init.signal, cancellations });
    if (response) return response;
    if (operation === 'getAppAccessToken') return Response.json(token);
    if (operation === 'files') return Response.json({ file_info: row });
    return Response.json({ id: 'fake-accepted' });
  });

  try {
    let firstDeadline;
    if (simulateFirstDeadline) {
      const startedAt = now;
      mock.method(performance, 'now', () => now - startedAt);
      mock.timers.enable({ apis: ['setTimeout'] });
      syncBuiltinESMExports(); // Update the production modules' named timer imports.
      mock.method(AbortSignal, 'timeout', delay => {
        const timeout = new AbortController();
        setTimeout(() => timeout.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError')), delay);
        return timeout.signal;
      });
      // Let the immediate fixtures reach the second upload's throttle wait before advancing the clock.
      firstDeadline = new Promise(resolve => setImmediate(resolve)).then(() => {
        now += intervalMs;
        mock.timers.tick(intervalMs);
      });
    }
    const delivery = captureOnly ? undefined : privateDelivery({
      maxGapMs,
      expiresAt: new Date(now + untilExpires).toISOString(),
      recipientBinding: recipientBinding(identity.appId, identity.userOpenid),
    }, controller.signal, () => paused, identity);
    const monitor = runMonitor({
      prepareMinute: 550,
      tradingDay: () => trading,
      delivery,
      mayPrune: () => pruneConfirmedImages === true,
      wechat: {
        async listArticles() { return { complete: true, articles: [article] }; },
        async readPage() {
          reads.push(currentPoll);
          now += adjustRead?.(currentPoll) ?? 0;
          const visible = baselineFirst && currentPoll === 0
            ? [{ occurrenceId: 'reader', author: false, body: 'reader' }] : comments;
          return { status: readStatus?.(currentPoll) ?? 'complete', article, rows: visible, emptyConfirmed: rows === 0 };
        },
        async captureRow(_, occurrenceId, signal) {
          capturing = occurrenceId;
          calls.push({ operation: 'capture', row: occurrenceId, currentPoll });
          await onCapture?.({ occurrenceId, signal, cancellations });
          return {
            article, occurrenceId, originalPng: png, hasAvatar: true, hasTime: true, hasAuthorBadge: true,
            completeSingleRow: true, ocrBody: comments.find(row => row.occurrenceId === occurrenceId).body,
          };
        },
      },
      schedule: {
        intervalMs,
        suspended: () => suspended,
        async waitForNext(delay) {
          if (++currentPoll >= polls) controller.abort();
          else now += pollGapMs ?? delay;
        },
      },
      report: report => reports.push(report),
    }, controller.signal);
    await Promise.all([monitor, firstDeadline]);
    if (failures.length) throw failures[0];
    return { calls, reads, reports, records: readRows(), cancellations, prunes };
  } finally {
    mock.restoreAll();
    if (simulateFirstDeadline) {
      mock.timers.reset();
      syncBuiltinESMExports();
    }
  }
}

const uploads = result => result.calls.filter(call => call.operation === 'files');
const messages = result => result.calls.filter(call => call.operation === 'messages');

try {
  const burst = await runCase({ rows: 6, polls: 2 });
  assert.equal(burst.reports[0].status, 'late-baseline');
  assert.equal(burst.reports[0].newComments, 6);
  assert.deepEqual(messages(burst).map(call => call.currentPoll), [0, 0, 0, 0, 1, 1]);
  assert.deepEqual(burst.calls.slice(0, 5).map(call => call.operation),
    ['capture', 'getAppAccessToken', 'files', 'messages', 'capture']);
  const firstBurst = uploads(burst).filter(call => call.currentPoll === 0);
  assert.ok(firstBurst.slice(1).every((call, index) => call.at - firstBurst[index].at >= 240));
  assert.ok(burst.records.every(row => row.state === 'accepted' && row.result_at !== null));

  for (const first of ['rejected', 'unknown', 'error', 'upload-failed']) {
    const trial = await runCase({
      polls: 2,
      onRequest({ operation, row }) {
        if (row !== 'row-0') return;
        if (operation === 'files' && first === 'upload-failed') return Response.json({}, { status: 500 });
        if (operation !== 'messages') return;
        if (first === 'error') throw new Error('simulated transport error');
        if (first === 'rejected') return Response.json({ code: 123 }, { status: 403 });
        return Response.json({});
      },
    });
    assert.deepEqual(uploads(trial).map(call => [call.row, call.currentPoll]), [['row-0', 0], ['row-1', 1]], first);
    const expected = first === 'upload-failed' ? ['ready', 'upload-failed'] : [first === 'error' ? 'unknown' : first, null];
    assert.deepEqual([trial.records[0].state, trial.records[0].hold], expected, first);
    assert.equal(trial.records[1].state, 'accepted', first);
  }

  for (const gate of ['pause', 'suspend', 'close', 'expire', 'cancel', 'disallowTrading']) {
    const trial = await runCase({
      untilExpires: gate === 'expire' ? 5000 : 3600_000,
      ...(gate === 'close' ? { start: '14:59:59.500' } : {}),
      onRequest({ operation, controls }) { if (operation === 'files') controls[gate](); },
    });
    assert.equal(uploads(trial).length, 1, gate);
    assert.equal(messages(trial).length, 0, gate);
    assert.equal(trial.records[0].attempted_at, null, gate);
  }

  const tokenPause = await runCase({
    onRequest({ operation, controls }) { if (operation === 'getAppAccessToken') controls.pause(); },
  });
  assert.equal(uploads(tokenPause).length, 0);
  assert.equal(messages(tokenPause).length, 0);

  for (const slow of ['getAppAccessToken', 'files', 'messages']) {
    const trial = await runCase({
      intervalMs: 1000,
      async onRequest({ operation, signal, cancellations }) {
        if (operation === slow) return { ok: true, status: 200, json: () => waitForAbort(signal, cancellations, slow) };
      },
    });
    assert.deepEqual(trial.cancellations, [slow], slow);
    assert.equal(messages(trial).length, Number(slow === 'messages'), slow);
    assert.equal(trial.records[0].state, slow === 'messages' ? 'unknown' : 'ready', slow);
    assert.equal(trial.records[1].state, 'capture', slow);
  }

  const slowCapture = await runCase({
    intervalMs: 1000,
    async onCapture({ occurrenceId, signal, cancellations }) {
      if (occurrenceId === 'row-1') await waitForAbort(signal, cancellations, 'capture');
    },
  });
  assert.deepEqual(slowCapture.cancellations, ['capture']);
  assert.deepEqual(messages(slowCapture).map(call => call.row), ['row-0']);

  const throttled = await runCase({ intervalMs: 200, simulateFirstDeadline: true });
  assert.deepEqual(uploads(throttled).map(call => call.row), ['row-0']);
  assert.deepEqual(messages(throttled).map(call => call.row), ['row-0']);
  assert.equal(throttled.records[1].attempted_at, null);

  const readyContinuation = await runCase({ polls: 3, intervalMs: 200, simulateFirstDeadline: true });
  assert.deepEqual(messages(readyContinuation).map(call => [call.row, call.currentPoll]), [['row-0', 0], ['row-1', 1]]);
  assert.deepEqual(readyContinuation.calls.filter(call => call.operation === 'capture').map(call => call.currentPoll), [0, 0]);
  assert.deepEqual(readyContinuation.reads, [0, 2]);

  const slowReading = { intervalMs: 10_000, adjustRead: () => 10_500 };
  const longInterval = await runCase({
    intervalMs: 45_000, pollGapMs: null, polls: 2, adjustRead: () => 15_500, baselineFirst: true,
  });
  assert.deepEqual(longInterval.reads, [0, 1]);
  assert.deepEqual(messages(longInterval).map(call => call.currentPoll), [1, 1]);
  const slowRead = await runCase({ ...slowReading, rows: 9, polls: 6 });
  assert.deepEqual(slowRead.reads, [0, 2, 4]);
  assert.deepEqual(messages(slowRead).map(call => call.currentPoll), [1, 1, 1, 1, 3, 3, 3, 3, 5]);
  for (const resumed of [1, 3, 5]) {
    assert.equal(slowRead.reports[resumed].lastReadAt, slowRead.reports[resumed - 1].lastReadAt);
    assert.equal(slowRead.reports[resumed].newComments, undefined);
    assert.equal(slowRead.reports[resumed].detail, 'delivery-continued');
  }

  const expired = await runCase({ ...slowReading, polls: 2, pollGapMs: 60_000 });
  assert.deepEqual(expired.reads, [0, 1]);
  assert.deepEqual(expired.calls, []);
  assert.ok(expired.reports[0].lastReadAt < expired.reports[1].lastReadAt);
  assert.ok(expired.records.every(row => row.state === 'capture' && row.hold === 'delayed'));

  const empty = await runCase({ ...slowReading, rows: 0, polls: 2 });
  assert.deepEqual(empty.reads, [0, 1]);
  assert.deepEqual(empty.calls, []);

  const failedRead = await runCase({ ...slowReading, rows: 6, polls: 4, readStatus: tick => tick === 2 ? 'partial' : 'complete' });
  assert.deepEqual(failedRead.reads, [0, 2, 3]);
  assert.deepEqual(messages(failedRead).map(call => call.currentPoll), [1, 1, 1, 1]);
  assert.equal(failedRead.reports[2].status, 'partial');
  assert.equal(failedRead.reports[2].lastReadAt, failedRead.reports[1].lastReadAt);

  const nextDay = await runCase({ ...slowReading, polls: 2, pollGapMs: 86_400_000 });
  assert.deepEqual(nextDay.reads, [0, 1]);
  assert.deepEqual(nextDay.calls, []);

  const captureOnly = await runCase({ ...slowReading, polls: 2, captureOnly: true });
  assert.deepEqual(captureOnly.reads, [0, 1]);
  assert.deepEqual(captureOnly.calls.map(call => call.operation), ['capture', 'capture']);

  const closed = await runCase({ polls: 2, start: '15:00:00', pruneConfirmedImages: true });
  assert.deepEqual(closed.calls, []);
  assert.deepEqual(closed.reports.map(({ status, detail }) => [status, detail]),
    [['outside-hours', undefined], ['outside-hours', undefined]]);
  assert.equal(closed.prunes.length, 1);
  const pruneDisabled = await runCase({ polls: 2, start: '15:00:00' });
  assert.deepEqual(pruneDisabled.prunes, []);

  const observerStart = Date.parse('2026-12-28T10:00:00+08:00');
  const article = { account, id: 'observe-fixture', publishedAt: observerStart - 3600_000 };
  const stats = { total: 2, loaded: 2, folded: 0, replies: 0, copies: 2, authorMarkers: 1 };
  const snapshots = [
    { comments: stats, authorDigest: 'initial' },
    { comments: stats, authorDigest: '  ' },
    { comments: { ...stats, total: 0, loaded: 0, authorMarkers: 0 }, authorDigest: 'empty' },
    { comments: stats, authorDigest: 'initial' },
  ];
  const controller = new AbortController();
  const observations = [];
  let check = 0;
  mock.method(Date, 'now', () => observerStart + check * 1000);
  await runObserver({
    tradingDay: () => true,
    async read() { return { status: 'verified', article, title: 'Fixture', ...snapshots[check] }; },
    schedule: {
      intervalMs: 15_000,
      suspended: () => false,
      async waitForNext() { if (++check >= snapshots.length) controller.abort(); },
    },
    report: report => observations.push(report),
  }, controller.signal);
  assert.deepEqual(observations.map(report => report.status), ['observing', 'unreadable', 'unreadable', 'observing']);
  assert.deepEqual(observations.map(report => report.lastReadAt), [observerStart, observerStart, observerStart, observerStart + 3000]);
  assert.equal(observations.at(-1).observed.authorChanges, 0);

  console.log('Delivery integration passed (isolated SQLite and synthetic WeChat and QQ boundaries).');
} finally {
  mock.restoreAll();
  if (previousHome === undefined) delete process.env.WCC_HOME;
  else process.env.WCC_HOME = previousHome;
  rmSync(home, { recursive: true, force: true, maxRetries: 3 });
}
