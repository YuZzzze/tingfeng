import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const home = mkdtempSync(join(tmpdir(), 'tingfeng-journal-'));
process.env.WCC_HOME = home;
const { Journal } = await import('../src/journal.ts');
const { account } = await import('../src/wechat.ts');
const day = '2027-01-04';
const open = Date.parse(day + 'T09:15:00+08:00');
const article = { account, id: 'article', publishedAt: open - 86400000 };
const row = (occurrenceId, minimumAgeMs = 0) => ({
  occurrenceId, body: occurrenceId, author: true, minimumAgeMs, maximumAgeMs: minimumAgeMs,
});
const gap = 60_000;
const journal = new Journal();
const file = join(home, 'runtime', 'monitor.sqlite');
const db = new DatabaseSync(file);
const get = name => db.prepare('SELECT * FROM comments WHERE occurrence=?').get(name);
const state = (name, expected, hold = null) => {
  const item = get(name);
  assert.deepEqual([item.state, item.hold], [expected, hold], name);
  return item.task;
};

try {
  const old = row('old');
  assert.equal(journal.observe(day, article, [old], open - 1000, true, true), 0);
  state('old', 'baseline');
  const batch = ['accepted', 'unknown', 'rejected', 'interrupted', 'failed', 'delayed', 'ready', 'capture'];
  const rows = [old, ...batch.map(id => row(id)), { ...row('missing'), minimumAgeMs: undefined },
    { ...row('reader'), author: false }, row('preopen', gap), { ...row('overlap'), maximumAgeMs: 60_000 }];
  assert.equal(journal.observe(day, article, rows, open, false, true), batch.length + 2);
  state('preopen', 'baseline');
  state('overlap', 'capture', 'time-unknown');
  assert.equal(journal.observe(day, article, rows, open + 1, false, true), 0);
  state('missing', 'capture', 'time-unknown');
  assert.equal(get('reader'), undefined);
  assert.throws(() => journal.observe(day, article, [row('discard'), { ...old, body: 'changed' }],
    open + 2, false, true), /comment-identity-conflict/);
  assert.equal(get('discard'), undefined);
  assert.equal(journal.session(day).lastReadAt, open + 1);
  assert.throws(() => journal.observe(day, { ...article, id: 'wrong' }, rows, open + 3, false, true),
    /Conflicting observation/);
  journal.observe(day, article, [row('disabled')], open + 4, false, false);
  state('disabled', 'capture', 'disabled');
  const png = Buffer.from('isolated-journal-fixture');
  for (const id of batch.slice(0, -1)) {
    const task = state(id, 'capture');
    journal.markCaptureAttempt(task);
    journal.saveImage(task, png, open + 5);
    assert.equal(state(id, 'ready'), task);
  }
  assert.equal(journal.nextImage(day, open + 5, gap).task, get('accepted').task);
  for (const id of ['accepted', 'unknown', 'rejected', 'interrupted']) {
    const task = get(id).task;
    assert.equal(journal.beginSubmission(day, task, open + 5, gap), false, 'upload is required');
    journal.recordUpload(task, open + 6, null);
    assert.equal(journal.beginSubmission(day, task, open + 7, gap), true);
    state(id, 'unknown');
    assert.equal(journal.recordPhoneReceipt(task, open + 8), false);
    const other = new Journal();
    try {
      assert.equal(other.beginSubmission(day, task, open + 8, gap), false);
      if (id !== 'interrupted') {
        journal.recordResult(task, id, open + 9);
        other.recordResult(task, 'rejected', open + 10);
        state(id, id);
      }
      assert.equal(other.beginSubmission(day, task, open + 11, gap), false);
    } finally { other.close(); }
  }
  assert.equal(journal.recordPhoneReceipt(get('rejected').task, open + 12), false);
  assert.equal(journal.recordPhoneReceipt(get('accepted').task, open + 12), true);
  assert.equal(journal.recordPhoneReceipt(get('accepted').task, open + 13), false);
  assert.equal(journal.recordPhoneReceipt(get('unknown').task, open + 12), true);
  journal.recordUpload(get('failed').task, open + 13, 'upload-failed');
  state('failed', 'ready', 'upload-failed');
  const delayed = get('delayed').task;
  journal.recordUpload(delayed, open + 14, null);
  db.prepare("UPDATE comments SET previous_read_at=? WHERE occurrence='delayed'").run(open - 10_000);
  assert.equal(journal.nextImage(day, open + 49_999, gap).task, delayed);
  assert.equal(journal.beginSubmission(day, delayed, open + 50_000, gap), false);
  state('delayed', 'ready', 'delayed');
  journal.holdPreviousRun();
  state('ready', 'ready', 'previous-run');
  state('capture', 'capture', 'previous-run');
  state('interrupted', 'unknown');
  state('failed', 'ready', 'upload-failed');
  assert.equal(journal.nextImage(day, open + 51_000, gap), undefined);
  assert.equal(journal.observe(day, article, rows, open + 52_000, false, true), 0);

  const later = '2027-01-05';
  const readAt = open + 86_400_000 + 30 * 60_000;
  journal.observe(later, { ...article, id: 'later' }, [
    row('historical', 40 * 60_000), { ...row('recent'), maximumAgeMs: 60_000 },
    { ...row('late', 90_000), maximumAgeMs: 120_000 }, { ...row('uncertain'), minimumAgeMs: undefined },
  ], readAt, false, true);
  journal.holdDelayed(later, readAt, gap);
  state('historical', 'baseline');
  state('recent', 'capture');
  state('late', 'capture', 'delayed');
  state('uncertain', 'capture', 'time-unknown');
  console.log('SQLite 账本通过，含占位竞争、回执、冲突回滚、迟到建档、超时和重启不重发。');
} finally {
  db.close();
  journal.close();
  rmSync(home, { recursive: true, force: true, maxRetries: 3 });
}
