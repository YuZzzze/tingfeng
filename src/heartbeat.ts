import { tradingWindow } from './calendar.ts';
import { openHeartbeatKey } from './qq-store.ts';

export interface HeartbeatSettings {
  enabled: boolean;
  endpoint: string;
  encryptedKey?: string;
  revision?: string;
}

export function heartbeatEndpoint(value: unknown): string | undefined {
  if (typeof value !== 'string') return;
  const address = value.trim();
  if (!/^https:\/\/[^/@\\?#\s]+\/heartbeat$/i.test(address) || /[\u0000-\u001f\u007f]/.test(address)) return;
  const url = URL.parse(address);
  if (url?.pathname === '/heartbeat') return url.href;
}

export function createHeartbeat(
  config: HeartbeatSettings | undefined,
  current: () => HeartbeatSettings | undefined,
  intervalMs: number,
  suspended: () => boolean,
) {
  if (config?.enabled !== true) return;
  const { endpoint: storedEndpoint, encryptedKey, revision } = config;
  const endpoint = heartbeatEndpoint(storedEndpoint);
  let key: string | undefined;
  let progress: { day: string; at: number } | undefined;
  let inFlight: AbortController | undefined;
  let nextSendAt = 0;
  let state: 'ok' | 'failed' | undefined;
  let stopped = false;

  function pause() {
    progress = undefined;
    state = undefined;
    inFlight?.abort();
  }

  function stop() {
    stopped = true;
    key = undefined;
    pause();
  }

  function configured(): boolean {
    try {
      const saved = current();
      if (saved?.enabled !== true || saved.endpoint !== storedEndpoint || saved.encryptedKey !== encryptedKey ||
          saved.revision !== revision) stop();
      return !stopped;
    } catch {
      // A failed read must not authorize a request.
      pause();
      return false;
    }
  }

  function fresh(day: string) {
    return progress?.day === day && performance.now() - progress.at <= intervalMs + 5_000;
  }

  async function send(controller: AbortController) {
    try {
      if (!endpoint || typeof encryptedKey !== 'string' || !encryptedKey) throw new Error('invalid-heartbeat');
      const credential = key ?? await openHeartbeatKey(endpoint, encryptedKey, controller.signal);
      const now = Date.now();
      const window = tradingWindow(now);
      if (controller.signal.aborted || !window || !fresh(window.day) || !configured()) return;
      if (suspended()) return pause();
      key = credential;
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(Math.min(5_000, window.closesAt - now))]);
      const response = await fetch(endpoint, {
        method: 'POST', headers: { Authorization: 'Bearer ' + credential }, redirect: 'error', signal,
      });
      void response.body?.cancel().catch(() => {});
      if (!controller.signal.aborted) state = response.status === 204 && !signal.aborted ? 'ok' : 'failed';
    } catch {
      if (!controller.signal.aborted) state = 'failed';
    } finally {
      inFlight = undefined;
    }
  }

  return {
    recordPoll(day: string, status: string) {
      if (stopped || ['paused', 'outside-hours', 'non-trading-day', 'calendar-unknown'].includes(status)) return;
      // A fresh pre-open read can bridge the first poll. Only tick() may send during market hours.
      progress = { day, at: performance.now() };
    },
    tick() {
      if (stopped || !configured()) return;
      if (suspended()) return pause();
      const window = tradingWindow(Date.now());
      if (!window) {
        state = undefined;
        inFlight?.abort();
        return;
      }
      if (!fresh(window.day)) {
        inFlight?.abort();
        return;
      }
      const now = performance.now();
      if (inFlight || now < nextSendAt) return;
      nextSendAt = now + 15_000;
      inFlight = new AbortController();
      void send(inFlight);
    },
    stop,
    get state() { return state; },
  };
}
