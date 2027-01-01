import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { localAppDirectory, runtimeDirectory } from './paths.ts';

export const snapshot = join(runtimeDirectory, 'state.json');
export const events = join(runtimeDirectory, 'events.jsonl');
export const previousEvents = join(runtimeDirectory, 'events.1.jsonl');
const maxEventBytes = 5 * 1024 * 1024;
export const stop = join(runtimeDirectory, 'stop.flag');
export const pause = join(runtimeDirectory, 'pause.flag');
export const suspend = join(runtimeDirectory, 'suspend.flag');
export const wake = join(runtimeDirectory, 'wake.flag');
export type Mode = 'observe' | 'capture' | 'send';
export type Command = 'stop' | 'pause-delivery' | 'resume-delivery' | 'pause' | 'resume' | 'check';

export function lockInstance(mode: Mode | 'manual') {
  const locks: DatabaseSync[] = [];
  function acquire(directory: string, file: string) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(join(directory, file));
    locks.push(db);
    db.exec('BEGIN EXCLUSIVE');
  }
  const close = () => { for (const db of locks) db.close(); };
  try {
    if (mode !== 'manual') acquire(runtimeDirectory, 'instance.sqlite');
    // Source and installed builds have separate runtime directories under the same Windows user.
    if (mode === 'send' || mode === 'manual') acquire(localAppDirectory(), 'sender.sqlite');
    return { close };
  } catch (error) {
    close();
    if ((error as { errcode?: number }).errcode === 5) throw new Error('instance-locked');
    throw error;
  }
}

export async function withManualSender<Result>(send: () => Promise<Result>): Promise<Result> {
  const lock = lockInstance('manual');
  try { return await send(); }
  finally { lock.close(); }
}

// The monitor owns the exclusive instance lock while appending events.
export function appendEvent(record: object) {
  const line = JSON.stringify(record) + '\n';
  const length = Buffer.byteLength(line);
  if (length > maxEventBytes) throw new Error('event-too-large');
  const size = statSync(events, { throwIfNoEntry: false })?.size ?? 0;
  if (size && size + length > maxEventBytes) renameSync(events, previousEvents);
  appendFileSync(events, line, { mode: 0o600 });
}

export function flagged(path: string, instance: string): boolean {
  try {
    return readFileSync(path, 'utf8') === instance;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ENOENT';
  }
}

export function status() {
  if (!existsSync(snapshot)) return null;
  const { instance, boundRecipient: _privateBinding, ...state } = JSON.parse(readFileSync(snapshot, 'utf8'));
  const now = Date.now();
  let stale = state.running && now - state.updatedAt > 60_000;
  if (state.running && !stale && Number.isSafeInteger(state.pid) && state.pid > 0) {
    try { process.kill(state.pid, 0); }
    catch (error) { stale = (error as NodeJS.ErrnoException).code === 'ESRCH'; }
  }
  const readAgeSeconds = state.lastReadAt ? Math.floor((now - state.lastReadAt) / 1000) : null;
  const suspended = flagged(suspend, instance);
  const pauseRequested = flagged(pause, instance);
  const stopRequested = flagged(stop, instance);
  const readStalled = state.running && !suspended && !['outside-hours', 'non-trading-day', 'calendar-unknown', 'starting'].includes(state.status) &&
    (readAgeSeconds === null || readAgeSeconds >= 60);
  return { ...state, stale, readStalled, readAgeSeconds, suspended, stopRequested, pauseRequested,
    deliveryEnabled: !!state.deliveryEnabled && !stale && !pauseRequested && !stopRequested && !suspended };
}

export function control(action: Command, expectedRecipient?: string) {
  if (!existsSync(snapshot)) return '没有正在运行的实例。';
  const { instance, running, mode, boundRecipient } = JSON.parse(readFileSync(snapshot, 'utf8'));
  if (!running || typeof instance !== 'string') return '没有正在运行的实例。';
  // The running sender keeps its startup identity even if settings were edited while paused.
  if (mode === 'send' && (action === 'resume' || action === 'resume-delivery') &&
      expectedRecipient !== undefined && (!expectedRecipient || boundRecipient !== expectedRecipient)) {
    throw new Error('recipient-mismatch');
  }
  const mark = (path: string, value: string) => writeFileSync(path, value, { mode: 0o600 });
  if (action === 'stop') { mark(stop, instance); return '已请求停止监听。'; }
  if (action === 'pause-delivery') { mark(pause, instance); return '已暂停推送。'; }
  if (action === 'resume-delivery') {
    if (mode !== 'send') throw new Error('qq-authorization-missing');
    mark(pause, '');
  }
  if (action === 'pause') { mark(suspend, instance); mark(wake, instance); return '已请求暂停监听。'; }
  if (action === 'resume') mark(suspend, '');
  mark(wake, instance);
  return action === 'check' ? '已请求立即检查，盘外不会发送。' : '已请求恢复。';
}
