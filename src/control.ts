import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runtimeDirectory } from './paths.ts';

export const snapshot = join(runtimeDirectory, 'state.json');
export const events = join(runtimeDirectory, 'events.jsonl');
export const stop = join(runtimeDirectory, 'stop.flag');
export const pause = join(runtimeDirectory, 'pause.flag');
export const suspend = join(runtimeDirectory, 'suspend.flag');
export const wake = join(runtimeDirectory, 'wake.flag');
export type Mode = 'observe' | 'capture' | 'send';
export type Command = 'stop' | 'pause-delivery' | 'resume-delivery' | 'pause' | 'resume' | 'check';

export function flagged(path: string, instance: string): boolean {
  try {
    return readFileSync(path, 'utf8') === instance;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ENOENT';
  }
}

export function status() {
  if (!existsSync(snapshot)) return null;
  const { instance, ...state } = JSON.parse(readFileSync(snapshot, 'utf8'));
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

export function control(action: Command) {
  if (!existsSync(snapshot)) return '没有正在运行的实例。';
  const { instance, running, mode } = JSON.parse(readFileSync(snapshot, 'utf8'));
  if (!running || typeof instance !== 'string') return '没有正在运行的实例。';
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
