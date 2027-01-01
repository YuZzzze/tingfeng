import { createHash } from 'node:crypto';
import { crc32 } from 'node:zlib';

export const account = '柚子小风';

export interface Article {
  account: string;
  id: string;
  publishedAt: number;
}

export interface ArticleList {
  complete: boolean;
  articles: readonly Article[];
  loginRequired?: boolean;
  detail?: string;
}

export interface CommentRow {
  occurrenceId: string;
  author: boolean;
  body: string;
  minimumAgeMs?: number;
  maximumAgeMs?: number;
}

export type Page =
  | { status: 'unreadable' | 'login-required' | 'wrong-article' | 'refresh-unconfirmed' | 'partial' | 'navigation-in-progress' }
  | { status: 'crashed'; article: Article }
  | {
      status: 'complete';
      article: Article;
      rows: readonly CommentRow[];
      emptyConfirmed: boolean;
    };

export interface RowCapture {
  article: Article;
  occurrenceId: string;
  originalPng: Uint8Array;
  hasAvatar: boolean;
  hasAuthorBadge: boolean;
  hasTime: boolean;
  completeSingleRow: boolean;
  ocrBody: string;
}

export interface WeChat {
  listArticles(accountName: string): Promise<ArticleList>;
  readPage(target: Article): Promise<Page>;
  captureRow(target: Article, occurrenceId: string, operationSignal?: AbortSignal): Promise<RowCapture | null>;
  refreshCrashedTab?(target: Article): Promise<void>;
}

export function articleSelection(list: ArticleList, now: number):
    { article: Article } | { detail: 'list-incomplete' | 'list-format-unconfirmed' | 'no-candidates' | 'multiple-candidates' } {
  if (list.complete !== true) return { detail: 'list-incomplete' };
  if (!Array.isArray(list.articles)) return { detail: 'list-format-unconfirmed' };
  const candidates = new Map<string, Article>();
  for (const article of list.articles) {
    if (article?.account !== account || typeof article.id !== 'string' || !article.id.trim()) {
      return { detail: 'list-format-unconfirmed' };
    }
    if (!Number.isSafeInteger(article.publishedAt) || article.publishedAt <= 0 || article.publishedAt > now) {
      return { detail: 'list-format-unconfirmed' };
    }
    const previous = candidates.get(article.id);
    if (previous && previous.publishedAt !== article.publishedAt) return { detail: 'list-format-unconfirmed' };
    candidates.set(article.id, article);
  }
  const [latest, runnerUp] = [...candidates.values()].sort((first, second) => second.publishedAt - first.publishedAt);
  if (!latest) return { detail: 'no-candidates' };
  if (latest.publishedAt === runnerUp?.publishedAt) return { detail: 'multiple-candidates' };
  return { article: latest };
}

export function latestArticle(list: ArticleList, now: number): Article | null {
  const selection = articleSelection(list, now);
  return 'article' in selection ? selection.article : null;
}

export function sameArticle(target: Article, actual: Article): boolean {
  return actual.account === account && target.account === account &&
    target.id === actual.id && target.publishedAt === actual.publishedAt;
}

export function readableRows(page: Extract<Page, { status: 'complete' }>, previousCount: number): boolean {
  if (page.rows.length === 0) return page.emptyConfirmed === true && previousCount === 0;
  const ids = new Set<string>();
  for (const row of page.rows) {
    if (typeof row.author !== 'boolean' || !row.occurrenceId.trim() || ids.has(row.occurrenceId)) return false;
    if (row.author && !row.body.trim()) return false;
    if (row.minimumAgeMs !== undefined && (!Number.isSafeInteger(row.minimumAgeMs) || row.minimumAgeMs < 0)) {
      return false;
    }
    if (row.maximumAgeMs !== undefined &&
        (!Number.isSafeInteger(row.maximumAgeMs) || row.maximumAgeMs < (row.minimumAgeMs ?? 0))) return false;
    ids.add(row.occurrenceId);
  }
  return true;
}

export function bodyDigest(body: string): string {
  const normalized = body.normalize('NFC').replace(/\s+/gu, '');
  return createHash('sha256').update(normalized).digest('hex');
}

const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex');

export function intactScreenshot(bytes: Uint8Array): boolean {
  const png = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (!png.subarray(0, 8).equals(pngSignature)) return false;
  let offset = pngSignature.length;
  let hasPixels = false;
  while (offset + 12 <= png.length) {
    const length = png.readUInt32BE(offset);
    const end = offset + 8 + length;
    if (end + 4 > png.length || crc32(png.subarray(offset + 4, end)) !== png.readUInt32BE(end)) return false;
    const kind = png.toString('latin1', offset + 4, offset + 8);
    if (offset === pngSignature.length) {
      if (kind !== 'IHDR' || length !== 13) return false;
      const width = png.readUInt32BE(offset + 8);
      const height = png.readUInt32BE(offset + 12);
      if (!width || !height || width > 4096 || height > 4096) return false;
    } else if (kind === 'IHDR') return false;
    if (kind === 'IDAT' && length > 0) hasPixels = true;
    if (kind === 'IEND') return hasPixels && length === 0 && end + 4 === png.length;
    offset = end + 4;
  }
  return false;
}

export function matchesCapture(target: Article, occurrenceId: string, digest: string, capture: RowCapture): boolean {
  return sameArticle(target, capture.article) && capture.occurrenceId === occurrenceId &&
    capture.hasAvatar === true && capture.hasAuthorBadge === true && capture.hasTime === true &&
    capture.completeSingleRow === true && intactScreenshot(capture.originalPng) &&
    bodyDigest(capture.ocrBody) === digest;
}
