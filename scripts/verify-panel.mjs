import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const root = join(import.meta.dirname, '..');
assert.ok(existsSync(join(root, 'panel/dist/index.html')), '请先构建 panel/dist');
const temp = mkdtempSync(join(tmpdir(), 'tingfeng-panel-'));
const options = name => ({ cwd: root, windowsHide: true, timeout: 8000,
  env: { ...process.env, WCC_HOME: join(temp, name) } });

async function check(mode, verify) {
  const child = spawn(process.execPath, ['src/panel.ts', mode], options(mode));
  const closed = once(child, 'close');
  let error = '';
  child.stderr.on('data', chunk => { error += chunk; });
  try {
    for await (const line of createInterface({ input: child.stdout })) {
      await verify(line, closed);
      return;
    }
    await closed;
    assert.fail(error.includes('16888') ? '端口 16888 正在使用，未访问已有服务。' : `${mode} 启动失败`);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await closed;
  }
}

async function send(base, path, headers = {}, body) {
  const req = request(new URL(path, base), {
    method: body ? 'POST' : 'GET', headers: body ? { ...headers, 'Content-Type': 'application/json' } : headers,
    signal: AbortSignal.timeout(2000),
  });
  const response = once(req, 'response');
  req.end(body && JSON.stringify(body));
  const [res] = await response;
  let text = '';
  res.setEncoding('utf8');
  for await (const chunk of res) text += chunk;
  return { status: res.statusCode, headers: res.headers, text };
}

try {
  await check('daemon', async (base, closed) => {
    assert.ok(base === 'http://127.0.0.1:16888/', '入口必须固定且不携带凭据');
    const page = await send(base, '/');
    assert.equal(page.status, 200);
    assert.match(page.headers['cache-control'], /no-store/);
    const token = page.text.match(/<meta name="tingfeng-access" content="([a-f0-9]{64})"/)?.[1];
    assert.ok(token, '缺少本机页面凭据');
    const auth = { Authorization: `Bearer ${token}` };
    const origin = new URL(base).origin;
    assert.equal((await send(base, '/api/status')).status, 401);
    assert.equal((await send(base, '/api/status', { ...auth, Origin: origin, 'Sec-Fetch-Site': 'same-origin' })).status, 200);
    for (const bad of [{ Host: 'other.invalid' }, { Origin: 'https://other.invalid' },
      { 'Sec-Fetch-Site': 'same-site' }, { 'Sec-Fetch-Site': 'cross-site' }]) {
      assert.equal((await send(base, '/', bad)).status, 403);
      assert.equal((await send(base, '/api/exit', { ...auth, ...bad }, { confirm: true })).status, 403);
    }
    const conflict = spawnSync(process.execPath, ['src/panel.ts', 'daemon'], { ...options('conflict'), encoding: 'utf8' });
    assert.ok(conflict.status > 0 && conflict.stderr.includes('16888'), '端口冲突必须明确报错，不能换端口');
    assert.equal((await send(base, '/api/exit', { Origin: origin }, { confirm: true })).status, 401);
    assert.equal((await send(base, '/api/exit', auth, {})).status, 409);
    const events = await fetch(`${base}api/events`, { headers: auth, signal: AbortSignal.timeout(2500) });
    assert.equal(events.status, 200);
    assert.equal((await send(base, '/api/exit', { ...auth, Origin: origin }, { confirm: true })).status, 200);
    assert.ok((await events.text()).startsWith('data: '), '退出时应完整结束实时状态流');
    assert.equal((await closed)[0], 0);
  });
  await check('desktop-daemon', async link => {
    assert.ok(/^http:\/\/127\.0\.0\.1:\d+\/#\w{64}$/.test(link), '标准版链接格式错误');
    const { origin, hash } = new URL(link);
    assert.notEqual(origin, 'http://127.0.0.1:16888');
    const page = await send(origin, '/');
    assert.equal(page.status, 200);
    assert.ok(!page.text.includes('tingfeng-access'), '标准版不能下发免登录凭据');
    const auth = { Authorization: `Bearer ${hash.slice(1)}` };
    assert.equal((await send(origin, '/api/status', auth)).status, 200);
    assert.equal((await send(origin, '/api/exit', auth, { confirm: true })).status, 404);
    const existing = spawnSync(process.execPath, ['src/panel.ts', 'link'], { ...options('desktop-daemon'), encoding: 'utf8' });
    assert.ok(existing.status === 0 && existing.stdout.trim() === link, '标准版应复用当前控制台');
  });
  console.log('轻量版固定入口、访问保护、端口冲突和标准版隔离通过。');
} finally {
  rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
}
