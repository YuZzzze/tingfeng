import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { mock } from 'node:test';

// Exercise the actual desktop adapter, scheduler and SQLite journal. Replace only
// the desktop process boundary. Never start WeChat or configure a delivery channel.
const home = fs.mkdtempSync(join(tmpdir(), 'tingfeng-collector-'));
process.env.WCC_HOME = home;
const { account } = await import('../src/wechat.ts');
const day = '2026-12-28';
const start = Date.parse('2026-12-28T09:10:00+08:00');
const target = { account, id: 'latest', publishedAt: start - 12 * 3600_000 };
const old = { ...target, id: 'old', publishedAt: start - 4 * 86400_000 };
const list = { complete: true, articles: [old, target] };
const complete = (article, rows, emptyConfirmed = false) => ({ status: 'complete', article, rows, emptyConfirmed });
const row = { author: true, occurrenceId: 'baseline', body: 'baseline', timeText: '昨天 22:00' };
const rows = [row, ...Array.from({ length: 10 }, (_, i) =>
  ({ author: false, occurrenceId: `reader-${i}`, body: '', timeText: '昨天 22:01' }))];
const baseline = complete(target, rows);
const stalled = { status: 'refresh-unconfirmed' };
const partial = { status: 'partial' };
const denied = reason => ({ status: 'unreadable', reason });
const polls = [
  { at: 0, list: denied('existing-profile-not-ready'), status: 'article-unknown' },
  { at: 15, list: denied('profile-refresh-unconfirmed'), status: 'article-unknown' },
  { at: 30, list: { complete: true, articles: [target, { ...target, id: 'tie' }] },
    status: 'article-unknown', detail: 'multiple-candidates' },
  { at: 45, list, page: stalled, status: stalled.status },
  { at: 60, list, page: stalled, recover: true, status: stalled.status },
  { at: 75, list, page: stalled, status: stalled.status },
  { at: 150, list, page: partial, recover: true, status: partial.status },
  { at: 165, list, page: denied('blank-page'), status: 'unreadable' },
  { at: 180, list, page: complete(target, []), status: 'unreadable' },
  { at: 195, list, page: baseline, status: 'prepared', last: 195 },
  { at: 300, page: complete(old, [row]), status: 'wrong-article', last: 195 },
  { at: 315, page: stalled, status: stalled.status, last: 195 },
  { at: 330, page: partial, recover: true, status: partial.status, last: 195 },
  { at: 345, page: complete(target, [], true), status: 'unreadable', last: 195 },
  { at: 360, page: complete(target, []), status: 'unreadable', last: 195 },
  { at: 375, page: baseline, status: 'monitoring', last: 375 },
];
let index = 0;
let readFinishedAfter = 0;
let probe;
const controller = new AbortController();
const requests = [];
const reports = [];
const sessions = [];
const failures = [];
const exists = fs.existsSync;
mock.method(fs, 'existsSync', path =>
  ['WechatDesktop.exe', 'WeChatAppEx.exe', 'tesseract.exe'].includes(basename(path)) || exists(path));
mock.method(childProcess, 'execFile', (file, args, options, callback) => ({
  stdin: {
    on() {},
    end(input) {
      try {
        assert.equal(basename(file), 'WechatDesktop.exe');
        assert.equal(options.env.WCC_RUNTIME_DIR, join(home, 'runtime'));
        const request = JSON.parse(input);
        if (probe) {
          probe(request, options.signal, callback);
          return;
        }
        const poll = polls[index];
        requests.push([index, request.operation]);
        assert.equal(request.account, account);
        if (request.operation === 'list') {
          assert.ok(poll.list);
          callback(null, JSON.stringify(poll.list));
          return;
        }
        assert.equal(request.operation, 'read');
        assert.partialDeepStrictEqual(request.target, target);
        assert.equal(request.recover, poll.recover ?? false);
        assert.equal(request.allowOpen, Boolean(poll.list));
        callback(null, JSON.stringify(poll.page));
      } catch (error) {
        failures.push(error);
        callback(error);
      }
    },
  },
}));
syncBuiltinESMExports();

try {
  const { windowsWechat } = await import('../src/desktop.ts');
  const { runMonitor } = await import('../src/monitor.ts');
  mock.method(Date, 'now', () => start + (polls[index] ?? polls.at(-1)).at * 1000 + readFinishedAfter);
  const profile = { windowClass: 'Chrome_WidgetWin_0', executable: join(home, 'WeChatAppEx.exe'),
    userSid: 'S-1-test', controls: {} };
  await runMonitor({
    prepareMinute: 550,
    tradingDay: () => true,
    wechat: windowsWechat(profile, join(home, 'tesseract.exe'), controller.signal),
    schedule: {
      intervalMs: 15_000,
      suspended: () => false,
      waitForNext: async () => {
        if (++index === polls.length) controller.abort();
      },
    },
    report: event => {
      reports.push(event);
      const ledger = new DatabaseSync(join(home, 'runtime', 'monitor.sqlite'), { readOnly: true });
      try {
        const session = ledger.prepare('SELECT article, last_read_at, row_count FROM sessions WHERE day = ?').get(day);
        sessions.push(session ? [session.article, session.last_read_at, session.row_count] : null);
      } finally {
        ledger.close();
      }
    },
  }, controller.signal);
  if (failures.length) throw failures[0];
  assert.deepEqual(requests, polls.flatMap((poll, i) => [
    ...(poll.list ? [[i, 'list']] : []), ...(poll.page ? [[i, 'read']] : []),
  ]));
  assert.deepEqual(reports.map(event => event.status), polls.map(poll => poll.status));
  assert.deepEqual(reports.slice(0, 3).map(event => event.detail), polls.slice(0, 3).map(poll => poll.detail ?? poll.list.reason));
  assert.deepEqual(reports.map(event => event.lastReadAt), polls.map(poll => poll.last ? start + poll.last * 1000 : null));
  assert.deepEqual(sessions, polls.map(poll => poll.last ? [target.id, start + poll.last * 1000, 11] : null));
  assert.equal(reports.at(-1).newComments, 0);
  assert.deepEqual(reports.at(-1).queue, []);

  const owner = new AbortController();
  const wechat = windowsWechat(profile, join(home, 'tesseract.exe'), owner.signal);
  const labels = ['刚刚', '2分钟前', '09:16', '未知'];
  probe = (request, signal, callback) => {
    assert.equal(request.operation, 'read');
    readFinishedAfter = 8000;
    callback(null, JSON.stringify(complete(target, labels.map((timeText, i) =>
      ({ ...row, occurrenceId: `time-${i}`, timeText })))));
  };
  const page = await wechat.readPage(target);
  assert.equal(page.status, 'complete');
  assert.deepEqual(page.rows.map(({ minimumAgeMs, maximumAgeMs }) => [minimumAgeMs, maximumAgeMs]),
    [[0, 68_000], [120_000, 188_000], [0, 23_000], [undefined, undefined]]);

  const canceled = new AbortController();
  const budgetExpired = new Error('budget-expired');
  let captureRequests = 0;
  probe = (request, signal, callback) => {
    assert.equal(request.operation, 'capture');
    captureRequests++;
    canceled.abort(budgetExpired);
    assert.equal(signal.reason, budgetExpired);
    callback(null, JSON.stringify(denied('capture-stopped')));
  };
  await assert.rejects(wechat.captureRow(target, row.occurrenceId, canceled.signal), budgetExpired);
  await assert.rejects(wechat.captureRow(target, row.occurrenceId, canceled.signal), budgetExpired);
  assert.equal(captureRequests, 1);
  console.log('采集集成检查通过，含选文失败、限频恢复、错文、空白和 11→0→11 的账本保护。');
} finally {
  mock.restoreAll();
  syncBuiltinESMExports();
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 });
}
