const { app, BrowserWindow, dialog, Menu, Tray, Notification, nativeImage, shell } = require('electron');
const { execFile } = require('node:child_process');
const { join, resolve } = require('node:path');
const run = require('node:util').promisify(execFile);
const root = app.isPackaged ? resolve(process.resourcesPath, '../..') : resolve(__dirname, '..');
const node = app.isPackaged ? join(root, 'tools', 'node.exe') : 'node.exe';
const assets = app.isPackaged ? join(root, 'assets') : join(root, 'runtime', 'build-tools', 'assets');
const hidden = process.argv.includes('--hidden');
let panel;
let tray;
let address;
let quitting = false;
let previousHealth;
let previousMenu;
let polling = false;

function icon(name) {
  return nativeImage.createFromPath(join(assets, `${name}.png`));
}

async function connect() {
  const { stdout } = await run(node, [join(root, 'src', 'panel.ts'), 'link'], {
    cwd: root, timeout: 18000, windowsHide: true,
  });
  const value = stdout.trim();
  if (!/^http:\/\/127\.0\.0\.1:\d{1,5}\/#\w{64}$/.test(value)) throw new Error('invalid-local-address');
  address = new URL(value);
}

async function api(action) {
  const response = await fetch(address.origin + (action ? `/api/actions/${action}` : '/api/status'), {
    method: action ? 'POST' : 'GET', signal: AbortSignal.timeout(action ? 15000 : 4500), redirect: 'error',
    headers: { Authorization: `Bearer ${address.hash.slice(1)}`, 'Content-Type': 'application/json' },
    body: action ? '{}' : undefined,
  });
  if (!response.ok) throw new Error('local-request-failed');
  return response.json();
}

function show() {
  if (!panel) return;
  if (panel.isMinimized()) panel.restore();
  panel.show();
  panel.focus();
}

function menu(current) {
  const running = !!current?.running && !current?.stale;
  const suspended = !!current?.suspended;
  const key = JSON.stringify([running, suspended, current?.deliveryEnabled, app.getLoginItemSettings().openAtLogin]);
  if (previousMenu === key) return;
  previousMenu = key;
  function action(name) {
    return async () => {
      try { await api(name); await poll(); }
      catch { dialog.showErrorBox('听风', '操作未完成，请打开控制台检查运行状态。'); }
    };
  }
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '打开控制台', click: show },
    { label: '在浏览器中打开', click: () => shell.openExternal(address.href) },
    { type: 'separator' },
    { label: '立即检查', enabled: running && !suspended, click: action('check') },
    { label: '暂停监听', enabled: running && !suspended, click: action('pause') },
    { label: '暂停推送', enabled: !!current?.deliveryEnabled, click: action('pause-delivery') },
    { label: '停止监听', enabled: running, click: action('stop') },
    { type: 'separator' },
    { label: '登录 Windows 后启动控制台', type: 'checkbox', checked: app.getLoginItemSettings().openAtLogin,
      click: item => app.setLoginItemSettings({ openAtLogin: item.checked, args: ['--hidden'] }) },
    { label: '退出控制台（保留监听）', click: () => app.quit() },
  ]));
}

async function poll() {
  if (polling || quitting) return;
  polling = true;
  try {
    const { current } = await api();
    const error = current?.running && (current.stale || current.readStalled);
    const idle = ['non-trading-day', 'outside-hours'].includes(current?.status);
    const state = !current?.running ? 'stopped' : error ? 'alert' : current.suspended || idle ? 'idle' : 'active';
    const label = { stopped: '未启动', alert: '采集异常', idle: '暂停或待机', active: '运行中' }[state];
    if (previousHealth !== state) {
      tray.setImage(icon(state));
      tray.setToolTip(`听风 · ${label}`);
      if (error && Notification.isSupported() && !hidden) {
        new Notification({ title: '听风 · 采集异常', body: '监听没有按时完整读取留言，请检查微信和控制台。' }).show();
      }
      previousHealth = state;
    }
    menu(current);
  } catch {
    tray.setImage(icon('alert'));
    tray.setToolTip('听风 · 控制台连接中断');
    previousHealth = null;
    try { await connect(); await panel.loadURL(address.href); } catch { }
  } finally { polling = false; }
}

async function init() {
  await connect();
  app.setAppUserModelId('TingFeng.WechatMonitor');
  Menu.setApplicationMenu(null);
  panel = new BrowserWindow({
    width: 1320, height: 900, minWidth: 780, minHeight: 600, show: false, title: '听风 · 公众号监听助手',
    backgroundColor: '#f5f6fb', icon: icon('active'),
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, devTools: !app.isPackaged },
  });
  panel.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  panel.webContents.on('will-navigate', event => event.preventDefault());
  panel.webContents.session.setPermissionRequestHandler((_contents, _permission, reply) => reply(false));
  panel.webContents.session.on('will-download', event => event.preventDefault());
  panel.on('close', event => { if (!quitting) { event.preventDefault(); panel.hide(); } });
  tray = new Tray(icon('active'));
  tray.on('click', show);
  menu(null);
  await panel.loadURL(address.href);
  if (!hidden) show();
  await poll();
  setInterval(poll, 6000);
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', show);
  app.on('before-quit', () => { quitting = true; });
  app.whenReady().then(init).catch(() => {
    if (!hidden) dialog.showErrorBox('听风', '无法连接本机控制台。请检查安装目录和运行日志。');
    app.exit(1);
  });
}
