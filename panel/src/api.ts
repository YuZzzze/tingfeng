import { selectionMessages } from '../../src/navigation';

export function beijingExpiry(value: string) {
  const at = Date.parse(value);
  return Number.isFinite(at) ? new Date(at + 8 * 3600_000).toISOString().slice(0, 16) : '';
}

export type Mode = 'observe' | 'capture' | 'send';
export type Action = (name: string, data?: object, confirmation?: string) => Promise<void>;
export interface RecordItem {
  task: number;
  state: string;
  hold: string | null;
  discoveredAt: number;
  capturedAt: number | null;
  uploadedAt: number | null;
  attemptedAt: number | null;
  resultAt: number | null;
  phoneAt: number | null;
  hasImage: number;
  minimumAge: number | null;
}
export interface History {
  day: string;
  session: { publishedAt: number; lastReadAt: number; total: number } | null;
  rows: RecordItem[];
}
export interface Config {
  configured: boolean; ocr: boolean; prepareAt: string; intervalSeconds: number;
  maxGapSeconds: number; expiresAt: string; autoRestart: boolean; pruneConfirmedImages: boolean;
  heartbeatEnabled: boolean; heartbeatEndpoint: string; heartbeatKeySet: boolean;
}
interface Stats { publishedAt: number; rows: number; authors: number }
interface Snapshot {
  day?: string; intervalSeconds?: number; detail?: string; logWriteFailed?: boolean;
  heartbeat?: 'ok' | 'failed';
  status: string; mode: Mode; updatedAt: number; running: boolean; stale: boolean; deliveryEnabled: boolean;
  readStalled: boolean; suspended: boolean; pauseRequested: boolean; stopRequested: boolean;
  lastReadAt: number | null; articleStats?: Stats; unmatchedImages?: number; newComments?: number;
  observed?: { publishedAt: number; comments: { total: number; authorMarkers: number; folded: number } | null };
}
export interface Overview {
  setupPreview?: { title: string; publishedAt: number; checkedAt: number; rows: number; authors: number } | null;
  day: string; account: string; trading: boolean | null; current: Snapshot | null;
  calendarExpiresSoon: string | null;
  config: Config; lastStats?: Stats; today: History; logs: Snapshot[]; pending: string;
  bot: { configured: boolean; bound: boolean; sample?: string | null; lastBotCheck: { time: number; ok: boolean } | null;
    pairingInterrupted?: boolean; pairing: { phrase: string; expiresAt: number } | null };
}
const access = document.querySelector<HTMLMetaElement>('meta[name="tingfeng-access"]');
export const lite = access !== null;
const key = access?.content ?? (location.hash.slice(1) || sessionStorage.getItem('panel-access') || '');
access?.remove();
if (location.hash || (lite && location.search)) {
  if (!lite) sessionStorage.setItem('panel-access', key);
  history.replaceState(null, '', location.pathname);
}
const messages: Record<string, string> = {
  'article-not-confirmed': '未能核对最新文章。请确认微信已登录、主窗口可用，再重试。',
  ...selectionMessages,
  'navigation-in-progress': '已有任务正在操作微信，本次未重复打开。请等待当前操作结束。',
  'desktop-process-failed': '微信采集程序未完成检查。请核对安装文件和微信窗口后重试。',
  'setup-comments-incomplete': '已找到文章，但还没能完整读取留言。请保留窗口，等加载完成后重试。',
  'setup-check-needed': '文章检查结果已过期，请重新检查微信。',
  'setup-test-needed': '请先在手机上核对机器人测试图并确认收到。',
  'calendar-unknown': '交易日历没有覆盖今天，暂不能启动自动监听。',
  'binding-unavailable': '请核对机器人配置和绑定状态，不要同时发起两次绑定。',
  'confirm-first': '请先确认这次操作。',
  'unauthorized': lite ? '连接已失效，请刷新页面。' : '连接已失效，请从启动器重新打开控制台。',
  'busy': '有操作正在执行，请稍候。',
  'instance-locked': '推送通道已被占用。请等当前发送结束，或停止自动推送监听后再试。',
  'already-running': '已有监听在运行。', 'launch-failed': '启动失败，请检查运行环境与配置。',
  'invalid-settings': '请检查时间和间隔。准备时间应早于 09:15，检查间隔为 10–45 秒。',
  'invalid-heartbeat': '请检查失联提醒接收地址和密钥。地址须使用 HTTPS，路径为 /heartbeat，并且不能带用户信息、查询参数或片段。密钥仅允许 32–128 位英文字母、数字、下划线或连字符。',
  'heartbeat-key-required': '请填写失联提醒密钥。首次启用或更换接收地址时需要重新填写。',
  'heartbeat-storage-failed': '无法保存失联提醒密钥。请检查当前 Windows 用户及本机存储权限后重试。',
  'recipient-needed': '请先绑定收件人。', 'expired': '请先在系统设置中指定未来的推送截止时间。',
  'desktop-unconfigured': '请登录微信并打开一篇公众号文章，再检测环境。',
  'ocr-missing': '未找到本机 OCR，无法核对原图。请检查安装文件后重新检测。',
  'binding-invalid': '本机无法读取原绑定，请检查当前 Windows 用户和机器人配置。',
  'recipient-mismatch': '无法确认推送目标与本机 QQ 绑定一致。请先核对机器人和收件账号，旧版监听需停止后重新启动。',
  'receipt-not-eligible': '记录已更新或不符合确认条件，请重新查看留言。',
  'no-image': '未找到可核验的原图。',
  'upload-failed': '图片上传失败，未提交私聊消息。可以稍后手动重试。',
  'post-rejected': 'QQ 拒绝了这次提交，请检查机器人权限。',
  'post-unknown': '无法确认 QQ 是否已受理，请先核对手机，不要重复发送。',
  'sample-exists': '已有试发记录，本次没有再次发送。',
  'sample-check': '未确认测试图发送成功，请查看试发记录并核对手机。',
  'qq-authorization-missing': '请在系统设置中检查推送截止时间。',
  'stop-first': '请先停止监听。', 'pause-first': '请先暂停监听，避免切换正在读取的文章。',
  'article-unavailable': '未能确认唯一目标文章，请检查微信窗口。', 'bot-failed': 'QQ 操作未完成，请检查凭证和网络。',
  'wechat-not-responding': '微信窗口未及时响应，本次操作已停止。请先确认微信搜索框能展开和收起，勿连续重试。',
  'desktop-timeout': '桌面助手处理超时，本次操作已停止。请先检查微信是否响应，勿连续重试。',
  'search-unconfirmed': '微信搜索框或结果没有按预期变化，本次操作已停止。请先确认搜索框能正常展开和收起，再手动打开「柚子小风」主页。',
  'input-changed': '检测到输入、焦点或窗口变化，本次操作已停止。请先完成手头操作。',
  'activation-failed': '微信未切到前台，本次操作已停止。请手动打开「柚子小风」主页，再回到听风选文。',
  'wechat-main-not-unique': '未找到唯一的微信主窗口，未开始搜索。',
  'unexpected-window-size': '微信窗口过小或显示比例不支持，未开始搜索。请放大微信窗口。',
  'search-not-found': '未识别到微信左上角的搜索框，未点击或输入。请确认搜索框可见且没有其他搜索词。',
  'no-search-panel': '微信搜索下拉框未展开，未输入账号。请确认在微信主窗口按 Ctrl+F 能打开搜索。',
  'search-focus-missing': '搜索下拉框已展开，但未确认输入焦点，未输入账号。',
  'unverified-search-panel': '无法确认当前搜索框为空且已聚焦，未输入账号。请先收起已有的下拉框。',
  'results-not-visible': '已输入「柚子小风」，但未看到搜索结果，未点击结果。',
  'account-section-not-unique': '未识别到唯一的「公众号」分组，未点击搜索结果。不要点收藏或网络搜索结果。',
  'account-not-unique': '未核实「公众号」分组首行的完整名称，未点击结果。请只在该分组内确认「柚子小风」，不要点收藏或网络搜索结果。',
  'search-still-open': '点击公众号后搜索下拉框仍未收起，已停止。若微信无响应，请勿连续重试。',
  'standalone-not-confirmed': '未确认「柚子小风」主页已在独立窗口打开，未继续选文。',
  'sidebar-not-verified': '未核实微信侧栏中的公众号主页或恢复按钮，已停止。',
  'point-unavailable': '搜索目标位置已变化或被遮挡，已取消点击。',
  'input-failed': '微信搜索快捷键或账号输入未完成，已停止。',
  'result-changed': '搜索期间检测到输入或结果变化，已停止。',
  'region-obscured': '需要识别的微信区域被其他窗口遮挡，已停止。',
  'ocr-failed': '无法识别微信窗口文字，请检查本机 OCR。',
  'not-held': '该记录不可补发，请检查最新状态。', 'stop-pending': '仍在停止中，请等待当前操作结束。',
};
export function eventDetail(code?: string) {
  if (!code) return '';
  if (code === 'image-prune-failed') return '历史原图清理失败，请检查本机存储。';
  if (code === 'delivery-hold-failed') return '无法登记超时暂扣，请检查本机账本。';
  if (code === 'delivery-continued') return '继续处理上次完整读取的留言。';
  return Object.hasOwn(messages, code) ? messages[code] : '';
}
export async function request(path: string, body?: object, signal?: AbortSignal) {
  const response = await fetch('/api/' + path, {
    method: body ? 'POST' : 'GET', signal,
    headers: { Authorization: `Bearer ${key}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok) {
    const info = await response.json().catch(() => ({}));
    if (info.error === 'article-unavailable' && (path === 'actions/prepare' || path === 'actions/open-catalog')) {
      const target = path === 'actions/prepare' ? '最新文章' : '公众号主页';
      throw new Error(`未能核实${target}。\n\n若微信无响应，请停止操作，勿连续重试。若微信响应正常且停在搜索结果，请在「公众号」分组下点开「柚子小风」，确认主页打开后回到听风重试。不要点收藏或网络搜索结果。`);
    }
    throw new Error(messages[info.error] || '操作未完成，请检查状态后再试。');
  }
  return response;
}
export async function subscribe(signal: AbortSignal, receive: (value: Overview) => void) {
  const stream = await request('events', undefined, signal);
  const reader = stream.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  while (!signal.aborted) {
    const chunk = await reader.read();
    if (chunk.done) break;
    buffer += chunk.value;
    const blocks = buffer.split('\n\n');
    buffer = blocks.pop() || '';
    for (const block of blocks) if (block.startsWith('data: ')) receive(JSON.parse(block.slice(6)));
  }
}
