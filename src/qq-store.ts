import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BotCredentials, BotIdentity } from './qq-client.ts';
import { privateDirectory } from './paths.ts';

export function qqDirectory(): string {
  if (process.platform !== 'win32') throw new Error('windows-profile-required');
  return join(privateDirectory(), 'qq');
}

function bindingFile() {
  return join(qqDirectory(), 'binding.dpapi');
}

export function isBound(): boolean {
  return existsSync(bindingFile());
}

export function isConfigured(): boolean {
  return existsSync(join(qqDirectory(), 'application.dpapi'));
}

export function saveCredentials(credentials: BotCredentials): void {
  const file = join(qqDirectory(), 'application.dpapi');
  const encrypted = protect(Buffer.from(JSON.stringify(credentials)), 'Protect');
  mkdirSync(qqDirectory(), { recursive: true, mode: 0o700 });
  writeFileSync(file, encrypted, { flag: 'wx', mode: 0o600 });
}

export function readCredentials(): BotCredentials {
  let data: Buffer | undefined;
  try {
    const encrypted = readFileSync(join(qqDirectory(), 'application.dpapi'));
    data = protect(encrypted, 'Unprotect');
    const { appId, appSecret } = JSON.parse(data.toString('utf8'));
    if (typeof appId !== 'string' || !/^\d+$/.test(appId) || typeof appSecret !== 'string' || !appSecret.trim()) {
      throw new Error('invalid-store');
    }
    return { appId, appSecret };
  } catch {
    throw new Error('storage-failed');
  } finally {
    data?.fill(0);
  }
}

function protectionCommand(method: 'Protect' | 'Unprotect', purpose: 'qq' | 'heartbeat') {
  const shell = join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = `
    $ErrorActionPreference = 'Stop'
    Add-Type -AssemblyName System.Security
    $data = [Convert]::FromBase64String([Console]::In.ReadToEnd())
    $context = [Text.Encoding]::UTF8.GetBytes('WechatCommentCloud:${purpose}:v1')
    $result = [Security.Cryptography.ProtectedData]::${method}($data, $context, 'CurrentUser')
    [Console]::Out.Write([Convert]::ToBase64String($result))`;
  return { shell, args: ['-NoProfile', '-NonInteractive', '-Command', script] };
}

function protect(input: Buffer, method: 'Protect' | 'Unprotect', purpose: 'qq' | 'heartbeat' = 'qq'): Buffer {
  const { shell, args } = protectionCommand(method, purpose);
  const output = execFileSync(shell, args, {
    input: input.toString('base64'), windowsHide: true, timeout: 15_000, encoding: 'ascii',
    stdio: ['pipe', 'pipe', 'ignore'], maxBuffer: 65536,
  });
  if (!output.trim()) throw new Error('credential-storage-failed');
  return Buffer.from(output.trim(), 'base64');
}

export function sealHeartbeatKey(endpoint: string, key: string): string {
  const data = Buffer.from(JSON.stringify({ endpoint, key }));
  try {
    return protect(data, 'Protect', 'heartbeat').toString('base64');
  } finally {
    data.fill(0);
  }
}

export async function openHeartbeatKey(endpoint: string, encrypted: string, signal: AbortSignal): Promise<string> {
  let data: Buffer | undefined;
  try {
    const { shell, args } = protectionCommand('Unprotect', 'heartbeat');
    const output = await new Promise<string>((resolve, reject) => {
      const child = execFile(shell, args, {
        windowsHide: true, timeout: 15_000, encoding: 'ascii', maxBuffer: 65536, signal,
      }, (error, stdout) => error ? reject(error) : resolve(stdout));
      child.stdin?.on('error', () => {});
      child.stdin?.end(encrypted);
    });
    data = Buffer.from(output.trim(), 'base64');
    const saved = JSON.parse(data.toString('utf8'));
    if (saved.endpoint !== endpoint || typeof saved.key !== 'string' || !/^[A-Za-z0-9_-]{32,128}$/.test(saved.key)) {
      throw new Error('invalid-store');
    }
    return saved.key;
  } catch {
    throw new Error('heartbeat-storage-failed');
  } finally {
    data?.fill(0);
  }
}

export function saveIdentity(identity: BotIdentity): void {
  const { appId, userOpenid } = identity;
  if (appId !== readCredentials().appId || !/^[A-Za-z0-9_-]{12,128}$/.test(userOpenid)) {
    throw new Error('binding-invalid');
  }
  const encrypted = protect(Buffer.from(JSON.stringify({ appId, userOpenid })), 'Protect');
  mkdirSync(qqDirectory(), { recursive: true, mode: 0o700 });
  writeFileSync(bindingFile(), encrypted, { flag: 'wx', mode: 0o600 });
}

export function readIdentity(): BotIdentity {
  if (!isBound()) throw new Error('recipient-needed');
  const credentials = readCredentials();
  let data: Buffer | undefined;
  try {
    data = protect(readFileSync(bindingFile()), 'Unprotect');
    const { appId, userOpenid } = JSON.parse(data.toString('utf8'));
    if (appId !== credentials.appId || typeof userOpenid !== 'string' || !/^[A-Za-z0-9_-]{12,128}$/.test(userOpenid)) {
      throw new Error('binding-invalid');
    }
    return { ...credentials, userOpenid };
  } catch {
    throw new Error('binding-invalid');
  } finally {
    data?.fill(0);
  }
}
