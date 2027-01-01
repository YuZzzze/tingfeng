import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bindRecipient } from './qq-bind.ts';
import { withManualSender } from './control.ts';
import { captureSample } from './desktop.ts';
import { configFile, packaged, packageRoot } from './paths.ts';
import { getBotToken, privateDelivery, recipientBinding, type BotIdentity } from './qq-client.ts';
import { isBound, isConfigured, qqDirectory, readCredentials, readIdentity, saveCredentials } from './qq-store.ts';

const attempt = join(qqDirectory(), 'image-test.json');
const controller = new AbortController();
const signal = controller.signal;

function emit(state: string, extra: object = {}) {
  process.stdout.write(JSON.stringify({ state, ...extra }) + '\n');
}

function client(identity: BotIdentity) {
  return privateDelivery({
    recipientBinding: recipientBinding(identity.appId, identity.userOpenid),
    expiresAt: new Date(Date.now() + 60_000).toISOString(), maxGapMs: 60_000,
  }, signal, () => false, identity);
}

async function configure() {
  if (isBound() || isConfigured()) return showStatus();
  if (process.stdin.isTTY) throw new Error('pipe-required');
  const { appId, appSecret } = JSON.parse(readFileSync(0, 'utf8').trim());
  const credentials = { appId, appSecret };
  await getBotToken(credentials, signal);
  try {
    saveCredentials(credentials);
    const stored = readCredentials();
    if (stored.appId !== appId || stored.appSecret !== appSecret) throw new Error('storage-mismatch');
  } catch {
    emit('storage-failed', { authenticated: true });
    process.exitCode = 1;
    return;
  }
  emit('authenticated');
}

function showStatus() {
  if (!isBound()) {
    if (!isConfigured()) return emit('unbound');
    readCredentials();
    return emit('recipient-needed');
  }
  readIdentity();
  if (!existsSync(attempt)) return emit('bound');
  const { state, startedAt, finishedAt, receivedAt } = JSON.parse(readFileSync(attempt, 'utf8'));
  emit(state, { startedAt, finishedAt, receivedAt });
}

function samplePng() {
  const assets = packaged ? join(packageRoot, 'assets') : join(packageRoot, 'runtime', 'build-tools', 'assets');
  const template = join(assets, 'qq-test.png');
  if (packaged || existsSync(template)) return readFileSync(template);
  const script = fileURLToPath(new URL('../ops/New-QQSample.ps1', import.meta.url));
  const windowsShell = join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const { SystemRoot, WINDIR, TEMP, TMP, ProgramFiles, LOCALAPPDATA } = process.env;
  const modernShell = ProgramFiles && join(ProgramFiles, 'PowerShell', '7', 'pwsh.exe');
  const shell = process.env.WCC_PWSH_PATH || (modernShell && existsSync(modernShell) ? modernShell : windowsShell);
  return execFileSync(shell, ['-NoProfile', '-NonInteractive', '-File', script], {
    windowsHide: true, timeout: 15_000, stdio: ['ignore', 'pipe', 'ignore'],
    env: { SystemRoot, WINDIR, TEMP, TMP, ProgramFiles, LOCALAPPDATA },
  });
}

async function testImage(confirmed?: BotIdentity, original?: Buffer) {
  if (!isBound() || existsSync(attempt)) return showStatus();
  const identity = readIdentity();
  if (confirmed && (confirmed.appId !== identity.appId || confirmed.userOpenid !== identity.userOpenid)) {
    throw new Error('binding-invalid');
  }
  const bot = client(identity);
  await bot.verify();
  const png = original ?? samplePng();
  const startedAt = Date.now();
  writeFileSync(attempt, JSON.stringify({ state: 'uploading', startedAt }), { flag: 'wx', mode: 0o600 });
  let state = 'upload-failed';
  try {
    const media = await bot.uploadImage(png, { file_type: 1, srv_send_msg: false });
    state = 'unknown';
    writeFileSync(attempt, JSON.stringify({ state, startedAt }));
    state = await bot.postMessage({ msg_type: 7, media }, () => bot.authorizedForBoundRecipient());
  } catch {
    if (state !== 'upload-failed') state = 'unknown';
  }
  writeFileSync(attempt, JSON.stringify({ state, startedAt, finishedAt: Date.now() }));
  showStatus();
}

function acknowledgeImage() {
  const proof = JSON.parse(readFileSync(attempt, 'utf8'));
  if (!['accepted', 'unknown'].includes(proof.state) || !proof.finishedAt) throw new Error('no-attempt');
  writeFileSync(attempt, JSON.stringify({ ...proof, state: 'received', platformResult: proof.state, receivedAt: Date.now() }));
  showStatus();
}

process.stdout.on('error', () => controller.abort());
process.once('SIGTERM', () => controller.abort());
process.once('SIGINT', () => controller.abort());
try {
  const [action, ...extra] = process.argv.slice(2);
  const articleTest = action === 'bind-article' || action === 'send-article';
  if (extra.length !== (articleTest ? 1 : 0)) throw new Error('invalid-arguments');
  switch (action) {
    case 'status': showStatus(); break;
    case 'configure': await configure(); break;
    case 'bind-article':
    case 'send-article': {
      if (!isConfigured() || isBound() !== (action === 'send-article') || existsSync(attempt)) { showStatus(); break; }
      const bound = action === 'send-article' ? readIdentity() : undefined;
      const config = existsSync(configFile) ? JSON.parse(readFileSync(configFile, 'utf8').replace(/^\uFEFF/, '')) : undefined;
      const png = await captureSample(extra[0], signal, config?.desktop, config?.tesseract);
      try {
        const confirmed = bound ?? await bindRecipient(signal, (phrase, expiresAt) => emit('waiting', { phrase, expiresAt }), 'bind-article');
        if (confirmed) await withManualSender(() => testImage(confirmed, png));
        else showStatus();
      } finally {
        png.fill(0);
      }
      break;
    }
    case 'bind':
    case 'bind-test': {
      if (!isConfigured() || isBound()) { showStatus(); break; }
      const confirmed = await bindRecipient(signal, (phrase, expiresAt) => emit('waiting', { phrase, expiresAt }), action);
      if (confirmed && action === 'bind-test') await withManualSender(() => testImage(confirmed));
      else showStatus();
      break;
    }
    case 'verify': await getBotToken(readCredentials(), signal); emit('authenticated'); break;
    case 'send-sample': await withManualSender(() => testImage()); break;
    case 'confirm-receipt': acknowledgeImage(); break;
    default: throw new Error('invalid-arguments');
  }
} catch (error) {
  const category = error instanceof Error ? error.message : '';
  const safe = /^(qq-token-unavailable:-?\d+|qq-credentials-missing|storage-failed|no-attempt|recipient-needed|binding-(in-progress|expired|cancelled|invalid)|gateway-(http:\d+|closed:\d+|unavailable|untrusted|timeout|protocol|interrupted|heartbeat))$/.test(category);
  emit(safe || category === 'instance-locked' ? category : 'setup-failed');
  process.exitCode = category === 'instance-locked' ? 2 : 1;
}
