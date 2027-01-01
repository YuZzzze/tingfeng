import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { configFile, toolPath } from './paths.ts';
import type { DesktopProfile } from './desktop.ts';
import type { DeliverySettings } from './qq-client.ts';
import { heartbeatEndpoint, type HeartbeatSettings } from './heartbeat.ts';
import { sealHeartbeatKey } from './qq-store.ts';

interface Settings {
  prepareAt: string;
  desktop: DesktopProfile;
  tesseract?: string;
  delivery?: DeliverySettings;
  intervalSeconds?: number;
  autoRestart?: boolean;
  pruneConfirmedImages?: boolean;
  heartbeat?: HeartbeatSettings;
}

export function settings(): Settings {
  return JSON.parse(readFileSync(configFile, 'utf8').replace(/^\uFEFF/, ''));
}

export function publicSettings() {
  const current = existsSync(configFile) ? settings() : undefined;
  const endpoint = heartbeatEndpoint(current?.heartbeat?.endpoint);
  return {
    configured: !!current?.desktop?.executable && existsSync(current.desktop.executable),
    ocr: existsSync(current?.tesseract || toolPath('ocr', 'tesseract.exe')),
    prepareAt: current?.prepareAt ?? '09:10', intervalSeconds: current?.intervalSeconds ?? 15,
    maxGapSeconds: current?.delivery ? current.delivery.maxGapMs / 1000 : 60,
    expiresAt: current?.delivery?.expiresAt ?? '', autoRestart: current?.autoRestart ?? false,
    pruneConfirmedImages: current?.pruneConfirmedImages === true,
    heartbeatEnabled: current?.heartbeat?.enabled === true,
    heartbeatEndpoint: endpoint ?? '',
    heartbeatKeySet: !!endpoint && typeof current?.heartbeat?.encryptedKey === 'string' && !!current.heartbeat.encryptedKey,
  };
}

function detectDesktop(): DesktopProfile {
  const shell = join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = `
    [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
    $session = [Diagnostics.Process]::GetCurrentProcess().SessionId
    $paths = @(Get-Process -Name WeChatAppEx -ErrorAction SilentlyContinue | Where-Object SessionId -eq $session | Select-Object -ExpandProperty Path -Unique)
    if($paths.Count -ne 1 -or !$paths[0]){exit 1}
    @{userSid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value; executable=$paths[0]; windowClass='Chrome_WidgetWin_0'; controls=@{}} | ConvertTo-Json -Compress`;
  try {
    return JSON.parse(execFileSync(shell, ['-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true, encoding: 'utf8', timeout: 8000, stdio: ['ignore','pipe','ignore'],
    }));
  } catch { throw new Error('desktop-unconfigured'); }
}

type SettingsInput = Partial<Omit<ReturnType<typeof publicSettings>, 'heartbeatKeySet'>> & { heartbeatKey?: string };

function updateHeartbeat(input: SettingsInput, prior?: HeartbeatSettings): HeartbeatSettings | undefined {
  const { heartbeatEnabled, heartbeatEndpoint: address, heartbeatKey } = input;
  if (heartbeatEnabled === undefined && address === undefined && heartbeatKey === undefined) return prior;
  const enabled = heartbeatEnabled ?? (prior?.enabled === true);
  const previous = heartbeatEndpoint(prior?.endpoint);
  const endpoint = address === undefined ? previous : heartbeatEndpoint(address);
  if ((heartbeatEnabled !== undefined && typeof heartbeatEnabled !== 'boolean') ||
      (address !== undefined && address !== '' && !endpoint) ||
      (heartbeatKey !== undefined && (typeof heartbeatKey !== 'string' ||
        (heartbeatKey !== '' && !/^[A-Za-z0-9_-]{32,128}$/.test(heartbeatKey)))) ||
      (!endpoint && (enabled || heartbeatKey))) {
    throw new Error('invalid-heartbeat');
  }
  if (!endpoint) return undefined;
  // A quick off/on between two control checks must still retire the old sender.
  const revision = enabled === prior?.enabled ? prior.revision : randomUUID();
  const storedKey = endpoint === previous && typeof prior?.encryptedKey === 'string' && prior.encryptedKey
    ? prior.encryptedKey : undefined;
  if (!heartbeatKey) {
    if (!storedKey && (enabled || endpoint !== previous)) throw new Error('heartbeat-key-required');
    return { enabled, endpoint, encryptedKey: storedKey, revision };
  }
  try {
    return { enabled, endpoint, encryptedKey: sealHeartbeatKey(endpoint, heartbeatKey), revision };
  } catch {
    throw new Error('heartbeat-storage-failed');
  }
}

export function configureLocal(input: SettingsInput, detect = true) {
  const prior = existsSync(configFile) ? settings() : undefined;
  const saved = publicSettings();
  const { prepareAt, intervalSeconds, maxGapSeconds, expiresAt, autoRestart, pruneConfirmedImages } = { ...saved, ...input };
  if (typeof prepareAt !== 'string' || !/^(0[0-8]:[0-5]\d|09:0\d|09:1[0-4])$/.test(prepareAt) ||
      !Number.isInteger(intervalSeconds) || intervalSeconds < 10 || intervalSeconds > 45 || typeof autoRestart !== 'boolean' ||
      typeof pruneConfirmedImages !== 'boolean') {
    throw new Error('invalid-settings');
  }
  let delivery = prior?.delivery;
  if (maxGapSeconds !== saved.maxGapSeconds || expiresAt !== saved.expiresAt) {
    if (!Number.isInteger(maxGapSeconds) || maxGapSeconds < 15 || maxGapSeconds > 3600 ||
        typeof expiresAt !== 'string' || (expiresAt && expiresAt !== saved.expiresAt &&
        (!/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d)?\+08:00$/.test(expiresAt) || !Number.isFinite(Date.parse(expiresAt))))) {
      throw new Error('invalid-settings');
    }
    const recipientBinding = delivery ? delivery.recipientBinding : 'paired';
    delivery = expiresAt ? { recipientBinding, expiresAt, maxGapMs: maxGapSeconds * 1000 } : undefined;
  }
  const desktop = detect ? detectDesktop() : prior?.desktop;
  if (!desktop) throw new Error('desktop-unconfigured');
  const heartbeat = updateHeartbeat(input, prior?.heartbeat);
  const config = { ...prior, desktop, intervalSeconds, prepareAt, autoRestart, pruneConfirmedImages, heartbeat, delivery };
  const temp = `${configFile}.${process.pid}.tmp`;
  try {
    mkdirSync(dirname(configFile), { recursive: true });
    writeFileSync(temp, JSON.stringify(config, null, 2), { mode: 0o600 });
    renameSync(temp, configFile);
  } catch (error) {
    if (input.heartbeatKey) throw new Error('heartbeat-storage-failed');
    throw error;
  }
}
