import { spawn } from 'node:child_process';
import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as wait } from 'node:timers/promises';
import { control, events, previousEvents, status, withManualSender, type Mode } from './control.ts';
import { packageRoot, runtimeDirectory } from './paths.ts';
import { publicSettings, configureLocal, settings } from './settings.ts';
import { inspectArticle, navigationExitCodes, windowsWechat } from './desktop.ts';
import { isBound, isConfigured, qqDirectory, readIdentity } from './qq-store.ts';
import { Journal } from './journal.ts';
import { privateDelivery, recipientBinding } from './qq-client.ts';
import { intactScreenshot, account, sameArticle, readableRows } from './wechat.ts';
import { calendarWarning, tradingDay } from './calendar.ts';

const databaseFile = join(runtimeDirectory, 'monitor.sqlite');
const monitorCli = join(packageRoot, 'src', 'cli.ts');
const botCli = join(packageRoot, 'src', 'qq-setup.ts');
const localDate = () => new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
const processOptions = { cwd: packageRoot, windowsHide: true, shell: false };
let pending = '';
let pairing: { phrase: string; expiresAt: number } | null = null;
let bindingProcess: ReturnType<typeof spawn> | undefined;
let lastBotCheck: { time: number; ok: boolean } | null = null;
let setupPreview: { title: string; publishedAt: number; checkedAt: number; rows: number; authors: number } | null = null;
let pairingInterrupted = false;

function verifiedPreview() {
  if (!setupPreview || Date.now() - setupPreview.checkedAt > 30 * 60_000) return null;
  return new Date(setupPreview.checkedAt + 28_800_000).toISOString().slice(0,10) === localDate() ? setupPreview : null;
}

async function checkFirstArticle() {
  setupPreview = null;
  const config = publicSettings();
  if (!config.ocr) throw new Error('ocr-missing');
  const signal = AbortSignal.timeout(50_000);
  const report = await inspectArticle('prepare', signal, config.configured ? settings().desktop : undefined);
  if (status()?.running) throw new Error('already-running');
  configureLocal({});
  const local = settings();
  const page = await windowsWechat(local.desktop, local.tesseract, signal).readPage(report.article);
  if (page.status !== 'complete' || !sameArticle(report.article, page.article) || !readableRows(page, 0)) {
    throw new Error('setup-comments-incomplete');
  }
  setupPreview = {
    title: report.title.replace(/\p{C}/gu, '').slice(0, 180), publishedAt: report.article.publishedAt, checkedAt: Date.now(),
    rows: page.rows.length, authors: page.rows.filter(row => row.author).length,
  };
  return '已核对公众号、最新文章和留言列表，未启动监听。';
}

export function history(day: string) {
  if (!/^\d{4}-\d\d-\d\d$/.test(day)) throw new Error('invalid-date');
  const empty = { day, rows: [], session: null };
  if (!existsSync(databaseFile)) return empty;
  const db = new DatabaseSync(databaseFile, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout = 1000');
    const tables = db.prepare(`SELECT name FROM sqlite_schema WHERE type='table' AND name IN ('sessions','comments')`).all();
    if (tables.length !== 2) return empty;
    const session = db.prepare(`SELECT published_at AS publishedAt, last_read_at AS lastReadAt,
      row_count AS total FROM sessions WHERE day = ?`).get(day) ?? null;
    const rows = db.prepare(`SELECT task, discovered_at AS discoveredAt, captured_at AS capturedAt,
      uploaded_at AS uploadedAt, attempted_at AS attemptedAt, result_at AS resultAt, phone_at AS phoneAt,
      minimum_age_ms AS minimumAge, state, hold, png IS NOT NULL AS hasImage
      FROM comments WHERE day = ? ORDER BY task DESC`).all(day);
    return { day, session, rows };
  } finally { db.close(); }
}

export function image(task: number) {
  if (!Number.isSafeInteger(task) || task < 1 || !existsSync(databaseFile)) throw new Error('no-image');
  const db = new DatabaseSync(databaseFile, { readOnly: true });
  try {
    const row = db.prepare('SELECT png FROM comments WHERE task=?').get(task);
    if (!(row?.png instanceof Uint8Array) || !intactScreenshot(row.png)) throw new Error('no-image');
    return row.png;
  } finally { db.close(); }
}

function readEvents(path: string) {
  let file: number;
  try {
    file = openSync(path, 'r');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  let text: string;
  try {
    const size = fstatSync(file).size;
    const buffer = Buffer.alloc(Math.min(size, 128 * 1024));
    const length = readSync(file, buffer, 0, buffer.length, size - buffer.length);
    text = buffer.toString('utf8', 0, length);
  } finally { closeSync(file); }
  return text.trim().split('\n').slice(-200).reverse().flatMap(line => {
    try {
      const { updatedAt, status, detail, mode, newComments, unmatchedImages, deliveryEnabled, lastReadAt, articleStats } = JSON.parse(line);
      return [{ updatedAt, status, detail, mode, newComments, unmatchedImages, deliveryEnabled, lastReadAt, articleStats }];
    } catch { return []; }
  });
}

function sampleStatus() {
  const attempt = join(qqDirectory(), 'image-test.json');
  if (!existsSync(attempt)) return null;
  try {
    const { state } = JSON.parse(readFileSync(attempt, 'utf8'));
    return ['accepted', 'received', 'rejected', 'upload-failed', 'uploading'].includes(state) ? state : 'unknown';
  } catch { return 'unknown'; }
}

export function overview() {
  const current = status();
  const day = localDate();
  const logs = readEvents(events);
  if (logs.length < 200) logs.push(...readEvents(previousEvents).slice(0, 200 - logs.length));
  const today = history(day);
  const lastStats = logs.find(entry => entry.articleStats && entry.lastReadAt &&
    new Date(entry.lastReadAt + 28800000).toISOString().slice(0, 10) === day)?.articleStats;
  return { account, day, trading: tradingDay(day) ?? null, calendarExpiresSoon: calendarWarning(day),
    current, today, logs, lastStats, setupPreview: verifiedPreview(),
    config: publicSettings(), bot: { configured: isConfigured(), bound: isBound(), lastBotCheck, pairing, pairingInterrupted, sample: sampleStatus() }, pending };
}

function panelIdentity() {
  const identity = readIdentity();
  const delivery = settings().delivery;
  const binding = recipientBinding(identity.appId, identity.userOpenid);
  if (delivery && delivery.recipientBinding !== 'paired' && delivery.recipientBinding !== binding) {
    throw new Error('recipient-mismatch');
  }
  return { identity, binding };
}

function checkLaunch(mode: Mode, requestedExpiry?: string) {
  const config = publicSettings();
  if (mode !== 'observe' && !config.configured) throw new Error('desktop-unconfigured');
  if (mode !== 'observe' && !config.ocr) throw new Error('ocr-missing');
  if (mode === 'send') {
    if (!isConfigured() || !isBound()) throw new Error('recipient-needed');
    const until = Date.parse(requestedExpiry ?? config.expiresAt);
    if (!Number.isFinite(until) || until <= Date.now()) throw new Error('expired');
    panelIdentity();
  }
}

async function launch(mode: Mode) {
  const current = status();
  if (current?.running && !current.stale) throw new Error('already-running');
  const processStart = Date.now();
  const child = spawn(process.execPath, [join(packageRoot, 'src', 'service.ts'), mode], {
    ...processOptions, detached: true, stdio: 'ignore',
  });
  let failed = false;
  child.on('error', () => { failed = true; });
  child.unref();
  for (let retry = 0; retry < 60 && !failed; retry++) {
    await wait(180);
    const next = status();
    if (next?.running && next.mode === mode && next.updatedAt >= processStart) return '监听已启动';
    if (child.exitCode !== null) break;
  }
  throw new Error('launch-failed');
}

async function halt() {
  const current = status();
  if (!current?.running) return;
  control('stop');
  for (let retry = 0; retry < 70; retry++) {
    await wait(160);
    if (!status()?.running) return;
  }
  throw new Error('stop-pending');
}

function command(file: string, args: string[], input?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [file, ...args], { ...processOptions, timeout: 40_000 });
    let output = '';
    child.stdout.setEncoding('utf8').on('data', part => { output += part; });
    child.stderr.resume();
    child.stdin.on('error', () => {}).end(input);
    child.on('error', () => reject(new Error('operation-failed')));
    child.on('close', code => {
      if (code === 0) return resolve(output.trim());
      if (file === botCli) return reject(new Error(code === 2 ? 'instance-locked' : 'bot-failed'));
      if (args[0] === 'prepare' || args[0] === 'open-catalog') {
        if (child.killed) return reject(new Error('desktop-timeout'));
        for (const [reason, exitCode] of navigationExitCodes) {
          if (code === exitCode) return reject(new Error(reason));
        }
      }
      reject(new Error('article-unavailable'));
    });
  });
}

function bind() {
  if (bindingProcess || isBound() || !isConfigured()) throw new Error('binding-unavailable');
  pairingInterrupted = false;
  return new Promise<string>((resolve, reject) => {
    const child = spawn(process.execPath, [botCli, 'bind'], { ...processOptions, timeout: 940_000 });
    bindingProcess = child;
    child.stderr.resume();
    let output = '';
    child.stdout.setEncoding('utf8').on('data', part => {
      output += part;
      if (!output.includes('\n')) return;
      try {
        const event = JSON.parse(output.split('\n')[0]);
        if (event.state === 'waiting') {
          pairing = { phrase: event.phrase, expiresAt: event.expiresAt };
          resolve('请用收件 QQ 私聊机器人发送一次性口令');
        }
      } catch { child.kill(); }
    });
    const finish = () => {
      if (bindingProcess !== child) return;
      pairingInterrupted = !child.killed && !isBound();
      pairing = null;
      bindingProcess = undefined;
      reject(new Error('bot-failed'));
    };
    child.once('error', finish);
    child.once('close', finish);
  });
}

async function submitHeld(task: number) {
  const { identity, binding } = panelIdentity();
  const png = image(task);
  const settings = publicSettings();
  const bot = privateDelivery({ recipientBinding: binding,
    expiresAt: settings.expiresAt, maxGapMs: settings.maxGapSeconds * 1000 }, AbortSignal.timeout(35_000), () => false, identity);
  const db = new DatabaseSync(databaseFile);
  try {
    const claimed = db.prepare(`UPDATE comments SET state='unknown', attempted_at=?
      WHERE task=? AND state='ready' AND hold IS NOT NULL AND attempted_at IS NULL`).run(Date.now(), task);
    if (!claimed.changes) throw new Error('not-held');
    const media = await bot.uploadImage(png, { file_type: 1, srv_send_msg: false }).catch(() => {
      db.prepare(`UPDATE comments SET state='ready', hold='upload-failed', attempted_at=NULL
        WHERE task=? AND state='unknown' AND result_at IS NULL AND phone_at IS NULL`).run(task);
      throw new Error('upload-failed');
    });
    const result = await bot.postMessage({ media, msg_type: 7 }, () => bot.authorizedForBoundRecipient()).catch(() => 'unknown');
    db.prepare('UPDATE comments SET state=?, result_at=? WHERE task=?').run(result, Date.now(), task);
    if (result !== 'accepted') throw new Error(result === 'rejected' ? 'post-rejected' : 'post-unknown');
    return '平台已受理，尚未确认实收';
  } finally { db.close(); }
}

async function perform(action: string, body: Record<string, unknown>) {
  const current = status();
  const mode = body.mode;
  switch (action) {
    case 'setup-check':
      if (current?.running) throw new Error('already-running');
      if (body.confirm !== true) throw new Error('confirm-first');
      return checkFirstArticle();
    case 'setup-start': {
      if (current?.running) throw new Error('already-running');
      if (body.confirm !== true) throw new Error('confirm-first');
      if (mode !== 'send' && mode !== 'capture') throw new Error('invalid-mode');
      const preview = verifiedPreview();
      if (!preview || preview.checkedAt !== body.checkedAt) throw new Error('setup-check-needed');
      if (tradingDay(localDate()) === undefined) throw new Error('calendar-unknown');
      if (mode === 'send') {
        if (!isBound() || sampleStatus() !== 'received') throw new Error('setup-test-needed');
        if (typeof body.expiresAt !== 'string' || !(Date.parse(body.expiresAt) > Date.now())) throw new Error('expired');
        checkLaunch(mode, body.expiresAt);
        configureLocal({ expiresAt: body.expiresAt }, false);
      } else checkLaunch(mode);
      const result = await launch(mode);
      setupPreview = null;
      return result;
    }
    case 'start':
    case 'restart':
      if (mode !== 'send' && mode !== 'observe' && mode !== 'capture') throw new Error('invalid-mode');
      if (mode === 'send' && body.confirm !== true) throw new Error('confirm-first');
      checkLaunch(mode);
      if (action === 'restart') await halt();
      return launch(mode);
    case 'stop': await halt(); return '监听已停止';
    case 'resume-delivery':
      if (body.confirm !== true) throw new Error('confirm-first');
      if (!(Date.parse(publicSettings().expiresAt) > Date.now())) throw new Error('expired');
      return control(action, panelIdentity().binding);
    case 'resume':
      return control(action, current?.mode === 'send' ? panelIdentity().binding : '');
    case 'pause': case 'pause-delivery': case 'check': return control(action);
    case 'settings': case 'detect':
      if (current?.running && action === 'detect') throw new Error('stop-first');
      if (action === 'detect') setupPreview = null;
      configureLocal(action === 'detect' ? {} : body, action === 'detect' || !publicSettings().configured);
      return current?.running ? '设置已保存，重启监听后生效' : '设置已保存';
    case 'article-status': return command(monitorCli, [action]);
    case 'open-catalog': case 'prepare':
      if (current?.running && !current.suspended) throw new Error('pause-first');
      return command(monitorCli, [action]);
    case 'bot-configure':
      if (isConfigured()) throw new Error('already-configured');
      await command(botCli, ['configure'], JSON.stringify({ appId: body.appId, appSecret: body.appSecret }));
      lastBotCheck = {time: Date.now(), ok: true};
      return '鉴权成功，已加密保存';
    case 'bot-verify':
      try { await command(botCli, ['verify']); lastBotCheck = { time: Date.now(), ok: true }; return 'QQ 鉴权成功'; }
      catch (error) { lastBotCheck = { time: Date.now(), ok: false }; throw error; }
    case 'bot-bind': return bind();
    case 'bot-cancel': bindingProcess?.kill(); return '已取消等待';
    case 'bot-test': {
      if (body.confirm !== true || !isBound()) throw new Error('confirm-first');
      if (sampleStatus()) throw new Error('sample-exists');
      const result = JSON.parse(await command(botCli, ['send-sample']));
      if (result.state !== 'accepted') throw new Error('sample-check');
      return 'QQ 已受理测试图，请在手机上核对。';
    }
    case 'bot-confirm-sample':
      if (body.confirm !== true) throw new Error('confirm-first');
      if (!isBound() || !['accepted','unknown'].includes(sampleStatus())) throw new Error('sample-check');
      await command(botCli, ['confirm-receipt']);
      return '已记录测试图收图确认，尚未开启自动推送。';
    case 'confirm-receipt': {
      if (body.confirm !== true || !Number.isSafeInteger(body.task)) throw new Error('confirm-first');
      const task = Number(body.task);
      image(task);
      const journal = new Journal();
      try {
        if (!journal.recordPhoneReceipt(task, Date.now())) throw new Error('receipt-not-eligible');
        return '已记录你在手机上确认收图的时间。';
      } finally { journal.close(); }
    }
    case 'send-held':
      if (body.confirm !== true || !Number.isSafeInteger(body.task)) throw new Error('confirm-first');
      return withManualSender(() => submitHeld(Number(body.task)));
    default: throw new Error('unknown-action');
  }
}

export async function manage(action: string, body: Record<string, unknown>) {
  if (pending) throw new Error('busy');
  pending = action;
  try { return await perform(action, body); }
  finally { pending = ''; }
}
