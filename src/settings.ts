import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { configFile, toolPath } from './paths.ts';
import type { DesktopProfile } from './desktop.ts';
import type { DeliverySettings } from './qq-client.ts';

interface Settings {
  prepareAt: string;
  desktop: DesktopProfile;
  tesseract?: string;
  delivery?: DeliverySettings;
  intervalSeconds?: number;
  autoRestart?: boolean;
}

export function settings(): Settings {
  return JSON.parse(readFileSync(configFile, 'utf8').replace(/^\uFEFF/, ''));
}

export function publicSettings() {
  const current = existsSync(configFile) ? settings() : undefined;
  return {
    configured: !!current?.desktop?.executable && existsSync(current.desktop.executable),
    ocr: existsSync(current?.tesseract || toolPath('ocr', 'tesseract.exe')),
    prepareAt: current?.prepareAt ?? '09:10', intervalSeconds: current?.intervalSeconds ?? 15,
    maxGapSeconds: current?.delivery ? current.delivery.maxGapMs / 1000 : 60,
    expiresAt: current?.delivery?.expiresAt ?? '', autoRestart: current?.autoRestart ?? false,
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

export function configureLocal(input: Partial<ReturnType<typeof publicSettings>>, detect = true) {
  const prior = existsSync(configFile) ? settings() : undefined;
  const { prepareAt, intervalSeconds, maxGapSeconds, expiresAt, autoRestart } = { ...publicSettings(), ...input };
  if (typeof prepareAt !== 'string' || !/^(0[0-8]:[0-5]\d|09:0\d|09:1[0-4])$/.test(prepareAt) ||
      !Number.isInteger(intervalSeconds) || intervalSeconds < 10 || intervalSeconds > 45 || typeof autoRestart !== 'boolean' ||
      !Number.isInteger(maxGapSeconds) || maxGapSeconds < 15 || maxGapSeconds > 3600 || typeof expiresAt !== 'string' ||
      (expiresAt && (!/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d)?\+08:00$/.test(expiresAt) || !Number.isFinite(Date.parse(expiresAt))))) {
    throw new Error('invalid-settings');
  }
  const desktop = detect ? detectDesktop() : prior?.desktop;
  if (!desktop) throw new Error('desktop-unconfigured');
  const config = { ...prior, desktop, intervalSeconds, prepareAt, autoRestart,
    delivery: expiresAt ? { recipientBinding: 'paired', expiresAt, maxGapMs: maxGapSeconds * 1000 } : undefined };
  mkdirSync(dirname(configFile), { recursive: true });
  const temp = `${configFile}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(config, null, 2), { mode: 0o600 });
  renameSync(temp, configFile);
}
