import assert from 'node:assert/strict';
import childProcess, { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { mock } from 'node:test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = mkdtempSync(join(tmpdir(), 'tingfeng-instance-'));
process.env.LOCALAPPDATA = join(home, 'profile');
process.env.WCC_HOME = join(home, 'source');
const { lockInstance, withManualSender, snapshot, status, pause, suspend } = await import('../src/control.ts');
const { manage } = await import('../src/manager.ts');
const script = `
  import { lockInstance } from './src/control.ts';
  try {
    const lock = lockInstance(process.argv[1]);
    lock.close();
  } catch (error) {
    if (error.message !== 'instance-locked') throw error;
    process.exitCode = 10;
  }`;

function attempt(directory, mode, busy) {
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script, mode], {
    cwd: join(import.meta.dirname, '..'), windowsHide: true, encoding: 'utf8', timeout: 5000,
    env: { ...process.env, WCC_HOME: join(home, directory) },
  });
  assert.equal(child.status, busy ? 10 : 0, `${directory}/${mode}: ${child.error ?? child.stderr}`);
}

try {
  const first = lockInstance('send');
  try {
    for (const mode of ['observe', 'capture', 'send']) attempt('source', mode, true);
    attempt('installed', 'send', true);
    attempt('installed', 'manual', true);
    await assert.rejects(manage('send-held', { task: 1, confirm: true }), /instance-locked/);
    attempt('installed', 'capture', false);
  } finally { first.close(); }
  await assert.rejects(withManualSender(async () => {
    attempt('installed', 'send', true);
    attempt('installed', 'manual', true);
    throw new Error('fixture failed');
  }), /fixture failed/);
  attempt('installed', 'send', false);
  attempt('source', 'send', false);
  console.log('SQLite 互斥通过，同目录跨进程独占、同用户跨目录自动推送互斥及释放后重启。');

  // The panel must not start a CLI sender for a different, previously authorized account.
  const { saveCredentials, saveIdentity } = await import('../src/qq-store.ts');
  const { recipientBinding } = await import('../src/qq-client.ts');
  const { configFile } = await import('../src/paths.ts');
  const identity = { appId: '123456', appSecret: randomBytes(16).toString('hex'), userOpenid: randomBytes(16).toString('hex') };
  saveCredentials(identity);
  saveIdentity(identity);
  const config = {
    desktop: { executable: process.execPath }, tesseract: process.execPath,
    delivery: { recipientBinding: recipientBinding(identity.appId, 'other-fixture'),
      expiresAt: new Date(Date.now() + 3600_000).toISOString(), maxGapMs: 60_000 },
  };
  writeFileSync(configFile, JSON.stringify(config));
  mock.method(childProcess, 'spawn', () => assert.fail('不得启动真实发送进程'));
  syncBuiltinESMExports();
  await manage('settings', { heartbeatEnabled: false });
  for (const action of ['start', 'restart', 'resume-delivery', 'send-held']) {
    await assert.rejects(manage(action, { mode: 'send', confirm: true, task: 1 }), /recipient-mismatch/, action);
  }
  config.delivery.recipientBinding = recipientBinding(identity.appId, identity.userOpenid);
  writeFileSync(configFile, JSON.stringify(config));
  assert.equal(await manage('resume-delivery', { confirm: true }), '没有正在运行的实例。');
  const running = { mode: 'send', instance: 'fixture', updatedAt: Date.now(), running: true };
  writeFileSync(pause, running.instance);
  writeFileSync(suspend, running.instance);
  const original = config.delivery.recipientBinding;
  config.delivery.recipientBinding = 'paired';
  writeFileSync(configFile, JSON.stringify(config));
  for (const boundRecipient of [undefined, recipientBinding(identity.appId, 'other-fixture')]) {
    writeFileSync(snapshot, JSON.stringify({ ...running, boundRecipient }));
    assert.ok(!('boundRecipient' in status()));
    await assert.rejects(manage('resume', {}), /recipient-mismatch/);
    await assert.rejects(manage('resume-delivery', { confirm: true }), /recipient-mismatch/);
    assert.equal(readFileSync(pause, 'utf8'), running.instance);
    assert.equal(readFileSync(suspend, 'utf8'), running.instance);
  }
  writeFileSync(snapshot, JSON.stringify({ ...running, boundRecipient: original }));
  await manage('resume-delivery', { confirm: true });
  assert.equal(readFileSync(pause, 'utf8'), '');
  console.log('面板发送身份核对通过，旧摘要与本地绑定不符时拒绝启动、重启、恢复和补发。');
} finally {
  mock.restoreAll();
  syncBuiltinESMExports();
  rmSync(home, { recursive: true, force: true, maxRetries: 3 });
}
