import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mock } from 'node:test';
import { calendarWarning, tradingDay } from '../src/calendar.ts';

// Independent weekday closures from SSE notice 4229. All Saturdays and Sundays stay closed.
const closedWeekdays = new Set([
  '01-01', '02-05', '02-08', '02-09', '02-10', '02-11', '02-12', '04-05',
  '05-03', '05-04', '05-05', '06-09', '09-15', '10-01', '10-04', '10-05', '10-06', '10-07',
]);
let opened = 0;
for (let index = 0; index < 365; index++) {
  const date = new Date(Date.UTC(2027, 0, index + 1));
  const day = date.toISOString().slice(0, 10);
  const weekday = (5 + index) % 7;
  assert.equal(date.getUTCDay(), weekday, day);
  const expected = weekday > 0 && weekday < 6 && !closedWeekdays.has(day.slice(5));
  assert.equal(tradingDay(day), expected, day);
  if (expected) opened++;
}
assert.equal(opened, 243);
for (const day of ['01-04', '02-15', '04-06', '05-06', '06-10', '09-16', '10-08']) {
  assert.equal(tradingDay('2027-' + day), true, day);
}
for (const day of ['01-31', '02-14', '05-08', '09-26', '10-09']) {
  assert.equal(tradingDay('2027-' + day), false, day);
}
for (const day of ['2027-02-29', '2027-13-01', '2028-01-03', '2027-1-4', '']) {
  assert.equal(tradingDay(day), undefined);
  assert.equal(calendarWarning(day), null);
}
assert.equal(calendarWarning('2026-12-31'), null);
assert.equal(calendarWarning('2027-11-30'), null);
assert.equal(calendarWarning('2027-12-01'), '2027-12-31');
assert.equal(calendarWarning('2027-12-31'), '2027-12-31');

const home = mkdtempSync(join(tmpdir(), 'tingfeng-calendar-'));
process.env.WCC_HOME = home;
try {
  const { overview } = await import('../src/manager.ts');
  const now = mock.method(Date, 'now', () => Date.parse('2027-11-30T15:59:59Z'));
  assert.equal(overview().calendarExpiresSoon, null);
  now.mock.mockImplementation(() => Date.parse('2027-11-30T16:00:00Z'));
  assert.equal(overview().calendarExpiresSoon, '2027-12-31');
  assert.equal(overview().trading, true);
  now.mock.mockImplementation(() => Date.parse('2027-12-31T16:00:00Z'));
  assert.equal(overview().trading, null);
  assert.equal(overview().calendarExpiresSoon, null);
} finally {
  mock.restoreAll();
  rmSync(home, { recursive: true, force: true });
}
console.log('交易日历通过，2027 全年 365 天、243 个交易日、北京时间剩余 30 天提醒及未覆盖年份。');
