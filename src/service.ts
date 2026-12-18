import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { packageRoot } from './paths.ts';
import { status } from './control.ts';
import { publicSettings } from './settings.ts';

const mode = process.argv[2];
if (!['capture', 'send', 'observe'].includes(mode)) throw new Error('invalid-mode');
const args = [join(packageRoot, 'src', 'cli.ts'), 'start'];
if (mode !== 'capture') args.push(`--${mode}`);
for (let retry = 0; retry < 4; retry++) {
  const child = spawn(process.execPath, args, { windowsHide: true, stdio: 'ignore', cwd: packageRoot });
  const code = await new Promise<number | null>(resolve => {
    child.once('error', () => resolve(1));
    child.once('exit', resolve);
  });
  process.exitCode = code ?? 1;
  if (code === 0 || retry === 3 || !publicSettings().autoRestart) break;
  const last = status();
  if (!last || last.pid !== child.pid || last.stopRequested || last.suspended || last.pauseRequested) break;
  await wait(3000 * (retry + 1));
  const next = status();
  if (!next || next.pid !== child.pid || next.stopRequested || next.suspended || next.pauseRequested) break;
}
