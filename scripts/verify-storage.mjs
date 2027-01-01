import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const home = mkdtempSync(join(tmpdir(), 'tingfeng-storage-'));
process.env.WCC_HOME = home;
const { appendEvent, events, previousEvents } = await import('../src/control.ts');
const { overview, history } = await import('../src/manager.ts');
const { configureLocal, publicSettings } = await import('../src/settings.ts');
const { Journal } = await import('../src/journal.ts');
const runtime = join(home, 'runtime');
mkdirSync(runtime);
const journal = new Journal();
const db = new DatabaseSync(join(runtime, 'monitor.sqlite'));

try {
  assert.equal(publicSettings().pruneConfirmedImages, false);
  writeFileSync(join(home, 'config.local.json'), JSON.stringify({ desktop: {} }));
  assert.throws(() => configureLocal({ pruneConfirmedImages: 'true' }, false), /invalid-settings/);
  configureLocal({ pruneConfirmedImages: true }, false);
  assert.equal(publicSettings().pruneConfirmedImages, true);
  configureLocal({ pruneConfirmedImages: false }, false);
  assert.equal(publicSettings().pruneConfirmedImages, false);
  const cap = 5 * 1024 * 1024;
  const line = { status: 'monitoring', updatedAt: 2, detail: '已读' };
  const bytes = Buffer.byteLength(JSON.stringify(line) + '\n');
  assert.throws(() => appendEvent({ status: 'x'.repeat(cap) }), /event-too-large/);
  writeFileSync(events, Buffer.alloc(cap - bytes, 32));
  appendEvent(line);
  assert.equal(statSync(events).size, cap);
  assert(!existsSync(previousEvents));
  appendEvent({ status: 'paused', updatedAt: 3 });
  assert.equal(statSync(previousEvents).size, cap);
  assert.deepEqual(overview().logs.map(event => event.status), ['paused', 'monitoring']);
  writeFileSync(events, Buffer.alloc(cap, 32));
  appendEvent(line);
  assert.equal(statSync(previousEvents).size, cap);
  assert.deepEqual(JSON.parse(readFileSync(events, 'utf8')), line);
  assert.deepEqual(overview().logs.map(event => event.updatedAt), [2]);

  const old = '2026-06-01';
  const now = Date.parse('2027-01-04T15:00:00+08:00');
  const then = Date.parse(old + 'T10:00:00+08:00');
  const cutoff = now - 90 * 86_400_000;
  const session = db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?)');
  session.run(old, 'offline', old, then, then, 1);
  const add = db.prepare(`INSERT INTO comments
    (day, article, occurrence, digest, discovered_at, state, hold, png, captured_at, uploaded_at, attempted_at, result_at, phone_at)
    VALUES (?, ?, ?, 'digest', ?, ?, ?, X'010203', ?, ?, ?, ?, ?)`);
  function fixture(id, state, phone, hold = null, day = old) {
    add.run(day, day, id, then, state, hold, then + 1, then + 2, then + 3, then + 4, phone);
  }
  fixture('old-received', 'accepted', then + 5);
  fixture('unconfirmed', 'accepted', null);
  fixture('recent-receipt', 'accepted', cutoff + 1);
  fixture('on-cutoff', 'accepted', cutoff);
  fixture('unknown', 'unknown', then + 5);
  fixture('held', 'accepted', then + 5, 'disabled');
  for (const state of ['ready', 'capture', 'rejected', 'baseline']) fixture(state, state, null);
  assert.equal(journal.pruneConfirmedImages(now), 0, 'retain most recent sessions');
  for (let i = 1; i <= 20; i++) {
    const day = new Date(then + i * 86_400_000).toISOString().slice(0, 10);
    session.run(day, 'offline', day, then, then, 1);
  }
  fixture('recent-session', 'accepted', then + 5, null, '2026-06-21');
  const before = db.prepare('SELECT * FROM comments ORDER BY task').all();
  assert.equal(journal.pruneConfirmedImages(now), 1);
  assert.equal(journal.pruneConfirmedImages(now), 0);
  before[0].png = null;
  assert.deepEqual(db.prepare('SELECT * FROM comments ORDER BY task').all(), before);
  assert.equal(history(old).rows.find(row => row.task === before[0].task).hasImage, 0);
  console.log('存储检查通过，含日志跨卷读取、90 天与最近 20 个建档日保护、实收条件和元数据不变。');
} finally {
  db.close();
  journal.close();
  rmSync(home, { recursive: true, force: true, maxRetries: 3 });
}
