import { mkdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { runtimeDirectory } from './paths.ts';
import { bodyDigest, type Article, type CommentRow } from './wechat.ts';

export interface Session extends Article {
  lastReadAt: number;
  rowCount: number;
}

export type Submission = 'accepted' | 'rejected' | 'unknown';

interface CaptureTask {
  task: number;
  occurrenceId: string;
  digest: string;
}

interface ImageTask {
  task: number;
  png: Uint8Array;
  validUntil: number;
}

export class Journal {
  private readonly database: DatabaseSync;

  constructor() {
    mkdirSync(runtimeDirectory, { recursive: true, mode: 0o700 });
    this.database = new DatabaseSync(join(runtimeDirectory, 'monitor.sqlite'));
    this.database.exec(`
      CREATE TABLE IF NOT EXISTS sessions (
        day TEXT PRIMARY KEY, account TEXT NOT NULL, article TEXT NOT NULL,
        published_at INTEGER NOT NULL, last_read_at INTEGER NOT NULL, row_count INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS comments (
        task INTEGER PRIMARY KEY, day TEXT NOT NULL REFERENCES sessions(day),
        article TEXT NOT NULL, occurrence TEXT NOT NULL, digest TEXT NOT NULL,
        discovered_at INTEGER NOT NULL, previous_read_at INTEGER, minimum_age_ms INTEGER,
        state TEXT NOT NULL CHECK (state IN ('baseline','capture','ready','unknown','rejected','accepted')),
        hold TEXT CHECK (hold IN ('disabled','delayed','time-unknown','previous-run','upload-failed')),
        capture_attempt_at INTEGER, png BLOB, captured_at INTEGER, uploaded_at INTEGER,
        attempted_at INTEGER, result_at INTEGER, phone_at INTEGER,
        UNIQUE(article, occurrence)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS daily_work ON comments(day, state, hold);
    `);
  }

  holdPreviousRun(): void {
    this.database.exec(`
      UPDATE comments SET hold = 'previous-run' WHERE state IN ('capture','ready') AND hold IS NULL;
    `);
  }

  session(day: string): Session | undefined {
    return this.database.prepare(`
      SELECT account, article AS id, published_at AS publishedAt,
             last_read_at AS lastReadAt, row_count AS rowCount
      FROM sessions WHERE day = ?
    `).get(day) as Session | undefined;
  }

  observe(day: string, article: Article, rows: readonly CommentRow[], readAt: number,
          beforeOpen: boolean, deliveryEnabled: boolean): number {
    this.database.exec('BEGIN IMMEDIATE');
    try {
      const previous = this.session(day);
      if (previous && (previous.id !== article.id || previous.account !== article.account ||
          previous.publishedAt !== article.publishedAt || readAt < previous.lastReadAt)) {
        throw new Error('Conflicting observation');
      }
      this.database.prepare(`
        INSERT INTO sessions(day, account, article, published_at, last_read_at, row_count)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(day) DO UPDATE SET last_read_at = excluded.last_read_at, row_count = excluded.row_count
      `).run(day, article.account, article.id, article.publishedAt, readAt, rows.length);
      const insert = this.database.prepare(`
        INSERT INTO comments(day, article, occurrence, digest, discovered_at, previous_read_at, minimum_age_ms, state, hold)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(article, occurrence) DO NOTHING
      `);
      const baseline = beforeOpen || !previous;
      const known = this.database.prepare('SELECT digest FROM comments WHERE article = ? AND occurrence = ?');
      let added = 0;
      for (const row of rows) {
        const existing = known.get(article.id, row.occurrenceId);
        if (existing) {
          if (!row.author || existing.digest !== bodyDigest(row.body)) throw new Error('comment-identity-conflict');
          continue;
        }
        if (!row.author) continue;
        let hold: string | null = null;
        if (!baseline && !deliveryEnabled) hold = 'disabled';
        else if (!baseline && row.minimumAgeMs === undefined) hold = 'time-unknown';
        const result = insert.run(day, article.id, row.occurrenceId, bodyDigest(row.body), readAt,
          previous?.lastReadAt ?? null, row.minimumAgeMs ?? null, baseline ? 'baseline' : 'capture', hold);
        if (!baseline) added += Number(result.changes);
      }
      this.database.exec('COMMIT');
      return added;
    } catch (error) {
      this.database.exec('ROLLBACK');
      throw error;
    }
  }

  pendingCaptures(day: string, maxGapMs?: number): CaptureTask[] {
    if (maxGapMs !== undefined) this.holdDelayed(day, Date.now(), maxGapMs);
    return this.database.prepare(`
      SELECT task, occurrence AS occurrenceId, digest FROM comments
      WHERE day = ? AND state = 'capture' AND (hold IS NULL OR hold = 'disabled')
      ORDER BY hold NULLS FIRST, capture_attempt_at NULLS FIRST, task LIMIT 4
    `).all(day) as unknown as CaptureTask[];
  }

  markCaptureAttempt(task: number): void {
    this.database.prepare(`
      UPDATE comments SET capture_attempt_at = ? WHERE task = ? AND state = 'capture'
    `).run(Date.now(), task);
  }

  saveImage(task: number, png: Uint8Array, capturedAt: number): void {
    this.database.prepare(`
      UPDATE comments SET state = 'ready', png = ?, captured_at = ? WHERE task = ? AND state = 'capture'
    `).run(png, capturedAt, task);
  }

  private holdDelayed(day: string, now: number, maxGapMs: number): void {
    if (!Number.isSafeInteger(maxGapMs) || maxGapMs <= 0) throw new Error('Missing delay policy');
    this.database.prepare(`
      UPDATE comments SET hold = 'delayed' WHERE day = ? AND state IN ('capture','ready') AND hold IS NULL
        AND (previous_read_at IS NULL OR previous_read_at < ? OR discovered_at > ?
             OR discovered_at - minimum_age_ms < ?)
    `).run(day, now - maxGapMs, now, now - maxGapMs);
  }

  nextImage(day: string, now: number, maxGapMs: number): ImageTask | undefined {
    this.holdDelayed(day, now, maxGapMs);
    return this.database.prepare(`
      SELECT task, png, MIN(previous_read_at, discovered_at - COALESCE(minimum_age_ms, 0)) + ? AS validUntil
      FROM comments WHERE day = ? AND state = 'ready' AND hold IS NULL
      ORDER BY task LIMIT 1
    `).get(maxGapMs, day) as ImageTask | undefined;
  }

  recordUpload(task: number, now: number, hold: 'disabled' | 'upload-failed' | null): void {
    this.database.prepare(`
      UPDATE comments SET uploaded_at = ?, hold = ? WHERE task = ? AND state = 'ready' AND hold IS NULL
    `).run(hold === 'upload-failed' ? null : now, hold, task);
  }

  beginSubmission(day: string, task: number, now: number, maxGapMs: number): boolean {
    this.holdDelayed(day, now, maxGapMs);
    const result = this.database.prepare(`
      UPDATE comments SET state = 'unknown', attempted_at = ?
      WHERE day = ? AND task = ? AND state = 'ready' AND hold IS NULL AND uploaded_at IS NOT NULL
    `).run(now, day, task);
    return result.changes === 1;
  }

  recordResult(task: number, result: Submission, now: number): void {
    this.database.prepare(`
      UPDATE comments SET state = ?, result_at = ? WHERE task = ? AND state = 'unknown' AND result_at IS NULL
    `).run(result, now, task);
  }

  recordPhoneReceipt(task: number, receivedAt: number): boolean {
    const result = this.database.prepare(`
      UPDATE comments SET phone_at = ? WHERE task = ? AND state IN ('unknown','accepted')
        AND phone_at IS NULL AND attempted_at <= ? AND result_at IS NOT NULL
    `).run(receivedAt, task, receivedAt);
    return result.changes === 1;
  }

  summary(day: string) {
    return this.database.prepare(`
      SELECT state, hold, phone_at IS NOT NULL AS phoneConfirmed, COUNT(*) AS total
      FROM comments WHERE day = ? AND state <> 'baseline' GROUP BY state, hold, phoneConfirmed
    `).all(day);
  }

  close(): void {
    this.database.close();
  }
}
