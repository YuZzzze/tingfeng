import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { basename, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { packaged, runtimeDirectory, toolPath } from './paths.ts';
import { account, bodyDigest, intactScreenshot, latestArticle, sameArticle, type Article, type ArticleList,
         type CommentRow, type Page, type WeChat } from './wechat.ts';

export interface DesktopProfile {
  userSid: string;
  executable: string;
  windowClass: string;
  controls: Record<string, string>;
}

type ReadResult = Exclude<Page, { status: 'complete' }> | {
  status: 'complete';
  article: Article;
  rows: (CommentRow & { timeText: string })[];
  emptyConfirmed: boolean;
};

interface Pixels {
  status: 'captured';
  article: Article;
  occurrenceId: string;
  originalPng: string;
  bodyPng: string;
  body: string;
  ocrBody?: string;
}

const helper = fileURLToPath(new URL('../desktop/bin/Release/net10.0-windows/WechatDesktop.exe', import.meta.url));
// Only these public outcomes cross the CLI boundary. Never forward helper output or stderr.
export const navigationExitCodes = new Map([
  ['wechat-not-responding', 10], ['desktop-timeout', 11], ['search-unconfirmed', 12],
  ['input-changed', 13], ['navigation-in-progress', 14], ['activation-failed', 15],
  ['wechat-main-not-unique', 16], ['search-not-found', 17], ['no-search-panel', 18],
  ['search-focus-missing', 19], ['unverified-search-panel', 20], ['results-not-visible', 21],
  ['account-section-not-unique', 22], ['account-not-unique', 23], ['search-still-open', 24],
  ['standalone-not-confirmed', 25], ['point-unavailable', 26], ['input-failed', 27],
  ['result-changed', 28], ['unexpected-window-size', 29], ['ocr-failed', 30],
  ['sidebar-not-verified', 31], ['region-obscured', 32],
]);

function checkNavigation(result: { status: string; reason?: string }) {
  const reason = result.reason ?? result.status;
  if (navigationExitCodes.has(reason)) throw new Error(reason);
  if (reason === 'ocr-timeout') throw new Error('desktop-timeout');
  if (reason === 'row-unavailable') throw new Error('account-not-unique');
  if (reason === 'window-changed') throw new Error('input-changed');
  if (['ocr-unconfigured', 'ocr-start-failed'].includes(reason)) throw new Error('ocr-failed');
  if (['restore-button-not-unique', 'sidebar-changed'].includes(reason)) throw new Error('sidebar-not-verified');
}
const catalogRoles = [
  'openCatalog', 'catalog', 'catalogAccount', 'catalogReady', 'catalogCount', 'articlePrefix',
  'itemId', 'itemTime', 'account', 'articleId', 'publishedAt',
];
const readingRoles = [
  'login', 'article', 'openComments', 'comments',
  'commentCount', 'commentPrefix', 'empty', 'avatar', 'authorBadge', 'time', 'body', 'crash',
  'activeTab', 'tabArticleId', 'reload',
];

function execute(binary: string, args: string[], input: Uint8Array, signal: AbortSignal): Promise<string> {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ['SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'ProgramFiles', 'LOCALAPPDATA']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  if (binary === helper) {
    env.WCC_RUNTIME_DIR = runtimeDirectory;
    if (!packaged && process.env.DOTNET_ROOT) env.DOTNET_ROOT = process.env.DOTNET_ROOT;
    else if (existsSync(toolPath('dotnet', 'dotnet.exe'))) env.DOTNET_ROOT = toolPath('dotnet');
  }
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const child = execFile(binary, args, {
      windowsHide: true, shell: false, env, signal, timeout: 20_000, maxBuffer: 24 * 1024 * 1024, encoding: 'utf8',
    }, (error, stdout) => {
      if (error && (error.killed || signal.reason?.name === 'TimeoutError')) reject(new Error('desktop-timeout'));
      else if (error) reject(new Error('desktop-process-failed'));
      else resolve(stdout);
    });
    child.stdin?.on('error', () => reject(new Error('desktop-pipe-failed')));
    child.stdin?.end(input);
  });
}

function minimumAge(text: string): number | undefined {
  const label = text.trim();
  if (label === '刚刚') return 0;
  const clock = /^(?:(\d{4}-\d{2}-\d{2}|昨天|今天)\s*)?([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/.exec(label);
  if (clock) {
    const now = Date.now();
    const beijing = new Date(now + 8 * 3_600_000 - (clock[1] === '昨天' ? 86_400_000 : 0));
    const date = clock[1]?.includes('-') ? clock[1] : beijing.toISOString().slice(0, 10);
    const instant = Date.parse(`${date}T${clock[2]}:${clock[3]}:${clock[4] ?? '00'}+08:00`);
    if (!Number.isFinite(instant) || instant > now) return undefined;
    return Math.max(0, now - instant - (clock[4] ? 999 : 59_999));
  }
  const match = /^(\d+)\s*(秒|分钟|小时|天)前$/.exec(label);
  if (!match) return undefined;
  const units: Record<string, number> = { '秒': 1000, '分钟': 60_000, '小时': 3_600_000, '天': 86_400_000 };
  return Number(match[1]) * units[match[2]];
}

function requireProfile(profile: DesktopProfile, required: string[]) {
  if (process.platform !== 'win32' || !profile?.userSid?.startsWith('S-1-') || !profile.windowClass?.trim() ||
      !isAbsolute(profile.executable) || !existsSync(helper) || !existsSync(profile.executable) ||
      required.some(role => typeof profile.controls?.[role] !== 'string' || !profile.controls[role].trim())) {
    throw new Error('desktop-unconfigured');
  }
}

export async function openCatalog(signal: AbortSignal, profile?: DesktopProfile, configuredOcr?: string) {
  const tesseract = configuredOcr || toolPath('ocr', 'tesseract.exe');
  const input = Buffer.from(JSON.stringify({ profile, account, operation: 'open-catalog', tesseract }));
  const result = JSON.parse(await execute(helper, [], input, signal));
  checkNavigation(result);
  if (result.status !== 'standalone' || !['reused', 'detached', 'opened'].includes(result.path)) {
    throw new Error('catalog-not-confirmed');
  }
  return result.path as 'reused' | 'detached' | 'opened';
}

export interface ArticleReport {
  status: string;
  article: Article;
  title: string;
  authorDigest: string | null;
  comments: { total: number; loaded: number; replies: number; folded: number; copies: number; authorMarkers: number } | null;
}

function beijingDay(timestamp: number): string {
  return new Date(timestamp + 8 * 3600_000).toISOString().slice(0, 10);
}

type Inspection = 'prepare' | 'article-status' | 'sample-article' | 'sample-capture';

export async function inspectArticle(operation: Inspection, signal: AbortSignal,
                                     profile?: DesktopProfile, configuredOcr?: string, sampleDay?: string): Promise<ArticleReport> {
  if (operation.startsWith('sample-')) {
    if (!sampleDay || !/^\d{4}-\d{2}-\d{2}$/.test(sampleDay) || sampleDay >= beijingDay(Date.now()) ||
        !Number.isFinite(Date.parse(sampleDay)) || beijingDay(Date.parse(sampleDay)) !== sampleDay) {
      throw new Error('invalid-sample-day');
    }
  } else if (sampleDay !== undefined) throw new Error('invalid-sample-day');
  const tesseract = configuredOcr || toolPath('ocr', 'tesseract.exe');
  const input = Buffer.from(JSON.stringify({ profile, account, operation, tesseract, sampleDay }));
  const result = JSON.parse(await execute(helper, [], input, signal)) as ArticleReport;
  if (operation === 'prepare') checkNavigation(result);
  if (result.status === 'multiple-candidates' || result.status === 'navigation-in-progress') throw new Error(result.status);
  if (result.status !== 'verified' || !result.article || !/^[0-9a-f]{64}$/.test(result.article.id) ||
      !latestArticle({ complete: true, articles: [result.article] }, Date.now()) || !result.title?.trim() ||
      (sampleDay && beijingDay(result.article.publishedAt) !== sampleDay)) {
    throw new Error('article-not-confirmed');
  }
  return result;
}

export async function captureSample(sampleDay: string, signal: AbortSignal, profile?: DesktopProfile, configuredOcr?: string) {
  const report = await inspectArticle('sample-capture', signal, profile, configuredOcr, sampleDay);
  if (!('originalPng' in report) || typeof report.originalPng !== 'string') throw new Error('sample-not-verified');
  const png = Buffer.from(report.originalPng, 'base64');
  if (!intactScreenshot(png) || png.length >= 5 * 1024 * 1024) throw new Error('sample-not-verified');
  return png;
}

export async function previewCandidate(profile: DesktopProfile, signal: AbortSignal): Promise<Article | null> {
  requireProfile(profile, ['login', 'catalog', 'catalogAccount', 'catalogReady', 'catalogCount', 'articlePrefix', 'itemId', 'itemTime']);
  const input = Buffer.from(JSON.stringify({ profile, account, operation: 'candidate', allowOpen: false }));
  const list = JSON.parse(await execute(helper, [], input, signal)) as ArticleList;
  return latestArticle(list, Date.now());
}

export function windowsWechat(profile: DesktopProfile, configuredOcr: string | undefined, signal: AbortSignal): WeChat {
  const standalone = profile?.windowClass === 'Chrome_WidgetWin_0' && basename(profile.executable).toLowerCase() === 'wechatappex.exe';
  requireProfile(profile, standalone ? [] : [...catalogRoles, ...readingRoles]);
  const tesseract = configuredOcr || toolPath('ocr', 'tesseract.exe');
  if (!isAbsolute(tesseract) || basename(tesseract).toLowerCase() !== 'tesseract.exe' || !existsSync(tesseract)) {
    throw new Error('desktop-unconfigured');
  }

  async function request<Result>(operation: string, target?: Article, occurrenceId?: string, allowOpen = false, recover = false) {
    const payload = JSON.stringify({ profile, account, operation, target, occurrenceId, allowOpen, tesseract, recover });
    return JSON.parse(await execute(helper, [], Buffer.from(payload), signal)) as Result;
  }

  let candidate: Article | null = null;
  let stalled: Article | null = null;
  let retryAfter = 0;
  return {
    async listArticles(name) {
      candidate = null;
      if (name !== account) return { complete: false, articles: [] };
      const list = await request<ArticleList & { status?: string; reason?: string }>('list');
      if (list.status === 'login-required') return { complete: false, articles: [], loginRequired: true };
      if (list.complete !== true) {
        const detail = typeof list.reason === 'string' ? list.reason : list.status;
        return { complete: false, articles: [], detail };
      }
      candidate = latestArticle(list, Date.now());
      // Before the first complete read the monitor lists again every poll.
      // Keep recovery and its cooldown for the same verified article.
      if (candidate && stalled && !sameArticle(candidate, stalled)) stalled = null;
      return list;
    },
    async readPage(target) {
      const allowOpen = candidate !== null && sameArticle(target, candidate);
      candidate = null;
      const recover = standalone && stalled !== null && sameArticle(target, stalled) && Date.now() >= retryAfter;
      if (recover) retryAfter = Date.now() + 90_000;
      const page = await request<ReadResult>('read', target, undefined, allowOpen, recover);
      if (page.status === 'refresh-unconfirmed') stalled = target;
      if (page.status === 'complete' || page.status === 'partial' ||
          page.status === 'wrong-article' || page.status === 'crashed') stalled = null;
      if (page.status !== 'complete') return page;
      const rows = page.rows.map(({ timeText, ...row }) => ({ ...row, minimumAgeMs: minimumAge(timeText) }));
      return { ...page, rows };
    },
    async captureRow(target, occurrenceId) {
      const pixels = await request<Pixels | { status: 'unreadable' }>('capture', target, occurrenceId);
      if (pixels.status !== 'captured' || !sameArticle(target, pixels.article) || pixels.occurrenceId !== occurrenceId) {
        return null;
      }
      const ocrBody = standalone ? pixels.ocrBody : await execute(tesseract, ['stdin', 'stdout', '-l', 'chi_sim+eng', '--psm', '6'],
        Buffer.from(pixels.bodyPng, 'base64'), signal);
      if (!ocrBody?.trim() || bodyDigest(ocrBody) !== bodyDigest(pixels.body)) return null;
      return {
        article: pixels.article, occurrenceId, originalPng: Buffer.from(pixels.originalPng, 'base64'),
        hasAvatar: true, hasAuthorBadge: true, hasTime: true, completeSingleRow: true, ocrBody,
      };
    },
    async refreshCrashedTab(target) {
      const result = await request<ReadResult>('refresh', target);
      if (result.status !== 'crashed' || !sameArticle(target, result.article)) throw new Error('refresh-refused');
    },
  };
}
