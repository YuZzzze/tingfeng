import { setTimeout as wait } from 'node:timers/promises';
import { Journal } from './journal.ts';
import type { ArticleReport } from './desktop.ts';
import { submitNext, type PrivateDelivery } from './qq.ts';
import { account, latestArticle, matchesCapture, readableRows, sameArticle, type WeChat } from './wechat.ts';

const openMinute = 9 * 60 + 15;
const closeMinute = 15 * 60;
const pollMs = 15_000;

interface Observation {
  status: 'outside-hours' | 'calendar-unknown' | 'non-trading-day' | 'article-unknown' |
    'wrong-article' | 'login-required' | 'unreadable' | 'crashed' | 'refresh-requested' |
    'prepared' | 'late-baseline' | 'monitoring' | 'interrupted' | 'comment-identity-conflict' | 'poll-failed' |
    'observing' | 'partial' | 'refresh-unconfirmed' | 'navigation-in-progress' | 'paused';
  detail?: string;
  newComments?: number;
  unmatchedImages?: number;
  articleStats?: { publishedAt: number; rows: number; authors: number };
  observed?: { publishedAt: number; comments: ArticleReport['comments']; authorChanges: number };
}

export interface MonitorOptions {
  schedule?: ScheduleOptions;
  prepareMinute: number;
  tradingDay(beijingDate: string): boolean | undefined;
  wechat: WeChat;
  delivery?: PrivateDelivery;
  report(event: Observation & {
    day: string;
    lastReadAt: number | null;
    queue: ReturnType<Journal['summary']>;
  }): void;
}

function beijingTime() {
  const local = new Date(Date.now() + 8 * 60 * 60_000);
  return {
    day: local.toISOString().slice(0, 10),
    minute: local.getUTCHours() * 60 + local.getUTCMinutes(),
  };
}

function mayDeliver(delivery: PrivateDelivery | undefined): boolean {
  return !!delivery && Number.isSafeInteger(delivery.maxGapMs) && delivery.maxGapMs > 0 &&
    delivery.authorizedForBoundRecipient() === true;
}

interface ScheduleOptions {
  intervalMs: number;
  suspended(): boolean;
  waitForNext(delay: number): Promise<void>;
}

async function schedule(signal: AbortSignal, options: ScheduleOptions | undefined, tick: (day: string, minute: number) => Promise<void>) {
  while (!signal.aborted) {
    const start = Date.now();
    const { day, minute } = beijingTime();
    await tick(day, minute);
    const remaining = Math.max(1000, start + (options?.intervalMs ?? pollMs) - Date.now());
    if (options) await options.waitForNext(remaining);
    else await wait(remaining, undefined, { signal }).catch(error => {
      if (!signal.aborted) throw error;
    });
  }
}

export interface ObserverOptions extends Pick<MonitorOptions, 'tradingDay' | 'report' | 'schedule'> {
  read(): Promise<ArticleReport>;
}

export async function runObserver(options: ObserverOptions, signal: AbortSignal): Promise<void> {
  let first = true;
  let activeDay: string | undefined;
  let target: ArticleReport['article'] | undefined;
  let digest: string | undefined;
  let lastReadAt: number | null = null;
  let observed: Observation['observed'];
  await schedule(signal, options.schedule, async (day, minute) => {
    if (options.schedule?.suspended()) {
      options.report({ day, status: 'paused', lastReadAt, observed, queue: [] });
      return;
    }
    const trading = options.tradingDay(day);
    const active = trading === true && minute >= openMinute && minute < closeMinute;
    let status: Observation['status'] = trading === undefined ? 'calendar-unknown' : trading ? 'outside-hours' : 'non-trading-day';
    if (active && activeDay !== day) {
      activeDay = day;
      target = undefined;
      observed = undefined;
      digest = undefined;
      lastReadAt = null;
    }
    if (first || active) {
      first = false;
      try {
        const { article, comments, authorDigest } = await options.read();
        if (target && !sameArticle(target, article)) {
          status = 'wrong-article';
        } else if (!comments || !authorDigest) {
          status = 'unreadable';
        } else {
          target = article;
          const partial = comments.folded > 0 || comments.total !== comments.loaded;
          const changed = !partial && digest !== undefined && digest !== authorDigest;
          observed = { publishedAt: article.publishedAt, comments, authorChanges: (observed?.authorChanges ?? 0) + Number(changed) };
          if (!partial) {
            lastReadAt = Date.now();
            digest = authorDigest;
          }
          if (partial) status = 'partial';
          else if (active) status = 'observing';
        }
      } catch (error) {
        status = error instanceof Error && error.message === 'article-not-confirmed' ? 'article-unknown' : 'poll-failed';
      }
    }
    if (!signal.aborted) options.report({ status, day, lastReadAt, observed, queue: [] });
  });
}

export async function runMonitor(options: MonitorOptions, signal: AbortSignal): Promise<void> {
  const { prepareMinute, wechat, delivery } = options;
  if (!Number.isInteger(prepareMinute) || prepareMinute < 0 || prepareMinute >= openMinute) {
    throw new Error('Specify the Beijing preparation minute before 09:15');
  }
  if (signal.aborted) return;
  const journal = new Journal();
  const retryDelays = [30_000, 90_000, 300_000];
  let recovery: { day: string; attempts: number; retryAt: number } | undefined;

  async function poll(day: string, minute: number): Promise<Observation> {
    if (options.schedule?.suspended()) return { status: 'paused' };
    if (minute < prepareMinute || minute >= closeMinute) return { status: 'outside-hours' };
    const trading = options.tradingDay(day);
    if (trading !== true) return { status: trading === false ? 'non-trading-day' : 'calendar-unknown' };

    const previous = journal.session(day);
    const list = previous ? null : await wechat.listArticles(account);
    if (list?.loginRequired) return { status: 'login-required' };
    const target = list ? latestArticle(list, Date.now()) : previous;
    if (!target) return { status: 'article-unknown', ...(list?.detail ? { detail: list.detail } : {}) };
    if (signal.aborted) return { status: 'interrupted' };
    const page = await wechat.readPage(target);
    const readAt = Date.now();
    const current = beijingTime();
    if (signal.aborted || current.day !== day || current.minute >= closeMinute) return { status: 'interrupted' };
    if (page.status !== 'complete' && page.status !== 'crashed') return { status: page.status };
    if (!sameArticle(target, page.article)) return { status: 'wrong-article' };
    if (page.status === 'crashed') {
      if (!previous || !wechat.refreshCrashedTab || options.schedule?.suspended()) return { status: 'crashed' };
      if (recovery?.day !== day) recovery = { day, attempts: 0, retryAt: 0 };
      if (readAt < recovery.retryAt) return { status: 'crashed' };
      recovery.retryAt = readAt + retryDelays[Math.min(recovery.attempts, retryDelays.length - 1)];
      recovery.attempts++;
      try {
        await wechat.refreshCrashedTab(target);
        return { status: 'refresh-requested' };
      } catch {
        return { status: signal.aborted ? 'interrupted' : 'crashed' };
      }
    }
    if (!readableRows(page, previous?.rowCount ?? 0)) return { status: 'unreadable' };
    recovery = undefined;

    const beforeOpen = current.minute < openMinute;
    const articleStats = { publishedAt: target.publishedAt, rows: page.rows.length, authors: page.rows.filter(row => row.author).length };
    const newComments = journal.observe(day, target, page.rows, readAt, beforeOpen, mayDeliver(delivery));
    if (beforeOpen) return { status: 'prepared', articleStats };
    if (!previous) return { status: 'late-baseline', articleStats };

    let unmatchedImages = 0;
    for (const task of journal.pendingCaptures(day, delivery?.maxGapMs)) {
      const now = beijingTime();
      if (signal.aborted || now.day !== day || now.minute < openMinute || now.minute >= closeMinute) {
        return { status: 'interrupted' };
      }
      if (Date.now() - readAt >= pollMs) break;
      journal.markCaptureAttempt(task.task);
      const capture = await wechat.captureRow(target, task.occurrenceId).catch(() => null);
      if (!capture || !matchesCapture(target, task.occurrenceId, task.digest, capture)) {
        unmatchedImages++;
        continue;
      }
      journal.saveImage(task.task, capture.originalPng, Date.now());
    }
    if (delivery) {
      await submitNext(journal, day, delivery, () => {
        const now = beijingTime();
        return !signal.aborted && now.day === day && now.minute >= openMinute && now.minute < closeMinute &&
          mayDeliver(delivery);
      });
    }
    return { status: 'monitoring', newComments, unmatchedImages, articleStats };
  }

  try {
    journal.holdPreviousRun();
    await schedule(signal, options.schedule, async (day, minute) => {
      let observation: Observation;
      try {
        observation = await poll(day, minute);
      } catch (error) {
        const conflict = error instanceof Error && error.message === 'comment-identity-conflict';
        observation = { status: conflict ? 'comment-identity-conflict' : 'poll-failed' };
      }
      options.report({
        ...observation, day, lastReadAt: journal.session(day)?.lastReadAt ?? null, queue: journal.summary(day),
      });
    });
  } finally {
    journal.close();
  }
}
