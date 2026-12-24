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
  maxGapSeconds: number; expiresAt: string; autoRestart: boolean;
}
interface Stats { publishedAt: number; rows: number; authors: number }
interface Snapshot {
  day?: string; intervalSeconds?: number;
  status: string; mode: Mode; updatedAt: number; running: boolean; stale: boolean; deliveryEnabled: boolean;
  readStalled: boolean; suspended: boolean; pauseRequested: boolean; stopRequested: boolean;
  lastReadAt: number | null; articleStats?: Stats; unmatchedImages?: number; newComments?: number;
  observed?: { publishedAt: number; comments: { total: number; authorMarkers: number; folded: number } | null };
}
export interface Overview {
  setupPreview?: { title: string; publishedAt: number; checkedAt: number; rows: number; authors: number } | null;
  day: string; account: string; trading: boolean | null; current: Snapshot | null;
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
  'multiple-candidates': '最新日期有多篇文章，目前不能确认哪篇最新。未启动监听。',
  'navigation-in-progress': '微信窗口正在操作中，请稍后重试。',
  'desktop-process-failed': '微信采集程序未完成检查。请核对安装文件和微信窗口后重试。',
  'setup-comments-incomplete': '已找到文章，但还没能完整读取留言。请保留窗口，等加载完成后重试。',
  'setup-check-needed': '文章检查结果已过期，请重新检查微信。',
  'setup-test-needed': '请先在手机上核对机器人测试图并确认收到。',
  'calendar-unknown': '交易日历没有覆盖今天，暂不能启动自动监听。',
  'binding-unavailable': '请核对机器人配置和绑定状态，不要同时发起两次绑定。',
  'confirm-first': '请先确认这次操作。',
  'unauthorized': lite ? '连接已失效，请刷新页面。' : '连接已失效，请从启动器重新打开控制台。',
  'busy': '有操作正在执行，请稍候。',
  'already-running': '已有监听在运行。', 'launch-failed': '启动失败，请检查运行环境与配置。',
  'invalid-settings': '请检查时间和间隔。准备时间应早于 09:15，检查间隔为 10–45 秒。',
  'recipient-needed': '请先绑定收件人。', 'expired': '请先在系统设置中指定未来的推送截止时间。',
  'desktop-unconfigured': '请登录微信并打开一篇公众号文章，再检测环境。',
  'ocr-missing': '未找到本机 OCR，无法核对原图。请检查安装文件后重新检测。',
  'binding-invalid': '本机无法读取原绑定，请检查当前 Windows 用户和机器人配置。',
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
  'not-held': '该记录不可补发，请检查最新状态。', 'stop-pending': '仍在停止中，请等待当前操作结束。',
};
export async function request(path: string, body?: object, signal?: AbortSignal) {
  const response = await fetch('/api/' + path, {
    method: body ? 'POST' : 'GET', signal,
    headers: { Authorization: `Bearer ${key}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok) {
    const info = await response.json().catch(() => ({}));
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
