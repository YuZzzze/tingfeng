import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';

export const packageRoot = fileURLToPath(new URL('../', import.meta.url));
export const packaged = existsSync(join(packageRoot, 'tools', 'node.exe'));
const home = process.env.WCC_HOME ?? (packaged ? join(localAppDirectory(), 'app') : undefined);
if (home !== undefined && (!home.trim() || !isAbsolute(home))) throw new Error('WCC_HOME must be an absolute path');

export const runtimeDirectory = join(home ?? packageRoot, 'runtime');
export const configFile = join(home ?? packageRoot, 'config.local.json');

export function localAppDirectory(): string {
  const base = process.env.LOCALAPPDATA;
  if (!base || !isAbsolute(base)) throw new Error('windows-profile-required');
  return join(base, 'WechatCommentCloud');
}

export function toolPath(...parts: string[]): string {
  return join(packaged ? packageRoot : localAppDirectory(), 'tools', ...parts);
}

export function privateDirectory(): string {
  return resolve(home ?? localAppDirectory(), 'private');
}
