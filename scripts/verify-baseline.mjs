import { deepStrictEqual } from 'node:assert/strict';
import { openingDisposition } from '../src/journal.ts';

const day = '2027-01-04';
const open = Date.parse(`${day}T09:15:00+08:00`);
const assert = (name, actual, expected) => deepStrictEqual(actual, expected, name);

assert('before open', openingDisposition(true, false, open - 60_000, day, 0),
  { baseline: true, hold: null, previousReadAt: null });
assert('already watching', openingDisposition(false, true, open + 60_000, day, 0),
  { baseline: false, hold: null, previousReadAt: null });
assert('late but posted before open', openingDisposition(false, false, open + 30 * 60_000, day, 40 * 60_000),
  { baseline: true, hold: null, previousReadAt: null });
assert('late and posted after open', openingDisposition(false, false, open + 30 * 60_000, day, 10 * 60_000, 11 * 60_000),
  { baseline: false, hold: null, previousReadAt: open + 20 * 60_000 });
assert('late without a time', openingDisposition(false, false, open + 30 * 60_000, day, undefined),
  { baseline: false, hold: 'time-unknown', previousReadAt: null });

for (const [minimum, maximum] of [[0, 60_000], [0, undefined], [NaN, 1000], [5000, 1000]]) {
  assert('cannot exclude pre-open', openingDisposition(false, false, open + 5000, day, minimum, maximum),
    { baseline: false, hold: 'time-unknown', previousReadAt: null });
}
assert('known start at open', openingDisposition(false, false, open + 5000, day, 0, 5000),
  { baseline: false, hold: null, previousReadAt: open + 5000 });
assert('already watching, missing time', openingDisposition(false, true, open + 5000, day),
  { baseline: false, hold: 'time-unknown', previousReadAt: null });
assert('prior session cannot make a pre-open comment new', openingDisposition(false, true, open + 3000, day, 4000),
  { baseline: true, hold: null, previousReadAt: null });

console.log('首次读取通过，含盘前、迟到、开盘边界与未知时间。');
