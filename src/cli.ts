import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { configFile, runtimeDirectory as runtime } from './paths.ts';
import { tradingDay } from './calendar.ts';
import { inspectArticle, openCatalog, previewCandidate, windowsWechat } from './desktop.ts';
import { settings, configureLocal } from './settings.ts';
import { status, control, events, flagged, pause, snapshot, stop, suspend, wake, type Command } from './control.ts';
import { runMonitor, runObserver, type MonitorOptions } from './monitor.ts';
import { privateDelivery, recipientBinding, type DeliverySettings } from './qq-client.ts';
import { readIdentity } from './qq-store.ts';


function monitorSettings(send: boolean, signal: AbortSignal, paused: () => boolean) {
  const config = settings();
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(config.prepareAt)) throw new Error('invalid-time');
  const [hour, minute] = config.prepareAt.split(':').map(Number);
  const prepareMinute = hour * 60 + minute;
  if (prepareMinute >= 555) throw new Error('invalid-time');
  const wechat = windowsWechat(config.desktop, config.tesseract, signal);
  if (send && !config.delivery) throw new Error('qq-authorization-missing');
  let delivery: MonitorOptions['delivery'];
  if (send && config.delivery) {
    if (config.delivery.recipientBinding === 'paired') {
      const identity = readIdentity();
      const binding = recipientBinding(identity.appId, identity.userOpenid);
      delivery = privateDelivery({ ...config.delivery, recipientBinding: binding }, signal, paused, identity);
    } else {
      delivery = privateDelivery(config.delivery, signal, paused);
    }
  }
  return { prepareMinute, wechat, delivery };
}

async function start(mode: 'observe' | 'capture' | 'send') {
  const instance = randomUUID();
  const controller = new AbortController();
  const stopRequested = () => flagged(stop, instance);
  const suspended = () => flagged(suspend, instance);
  const paused = () => flagged(pause, instance) || suspended() || stopRequested();
  const intervalSeconds = existsSync(configFile) ? settings().intervalSeconds ?? 15 : 15;
  if (!Number.isInteger(intervalSeconds) || intervalSeconds < 10 || intervalSeconds > 45) throw new Error('invalid-time');
  const monitor = mode === 'observe' ? undefined : monitorSettings(mode === 'send', controller.signal, paused);
  const delivery = monitor?.delivery;
  mkdirSync(runtime, { recursive: true, mode: 0o700 });
  const lock = new DatabaseSync(join(runtime, 'instance.sqlite'));
  try {
    lock.exec('BEGIN EXCLUSIVE');
  } catch {
    lock.close();
    throw new Error('instance-locked');
  }

  let latest: Parameters<MonitorOptions['report']>[0] | undefined;
  let prior = '';
  function publish(running: boolean, status: string) {
    const enabled = !!delivery && running && delivery.authorizedForBoundRecipient();
    const record = { ...latest, mode, status, running, pid: process.pid, intervalSeconds, deliveryEnabled: enabled, updatedAt: Date.now() };
    const temporary = join(runtime, 'state.tmp');
    writeFileSync(temporary, JSON.stringify({ instance, ...record }), { mode: 0o600 });
    renameSync(temporary, snapshot);
    const signature = JSON.stringify([record.day, status, enabled, record.queue, record.unmatchedImages, record.observed, record.articleStats]);
    if (signature !== prior) {
      appendFileSync(events, JSON.stringify(record) + '\n', { mode: 0o600 });
      prior = signature;
    }
  }

  let interrupt: (() => void) | undefined;
  const abort = () => { controller.abort(); interrupt?.(); };
  const schedule = {
    intervalMs: intervalSeconds * 1000, suspended,
    waitForNext(delay: number) {
      return new Promise<void>(resolve => {
        if (controller.signal.aborted) return resolve();
        const timer = setTimeout(() => { interrupt = undefined; resolve(); }, delay);
        interrupt = () => { clearTimeout(timer); interrupt = undefined; resolve(); };
      });
    },
  };
  process.once('SIGINT', abort);
  process.once('SIGTERM', abort);
  const stopping = setInterval(() => {
    if (stopRequested()) abort();
    else if (interrupt && flagged(wake, instance)) {
      writeFileSync(wake, '');
      interrupt();
    }
  }, 500);
  try {
    publish(true, 'starting');
    const report: MonitorOptions['report'] = event => {
      latest = event;
      publish(true, event.status);
    };
    if (monitor) {
      await runMonitor({ ...monitor, tradingDay, report, schedule }, controller.signal);
    } else {
      const config = existsSync(configFile) ? settings() : undefined;
      const read = () => inspectArticle('article-status', controller.signal, config?.desktop, config?.tesseract);
      await runObserver({ tradingDay, report, read, schedule }, controller.signal);
    }
    publish(false, 'stopped');
  } catch (error) {
    publish(false, 'failed');
    throw error;
  } finally {
    clearInterval(stopping);
    process.off('SIGINT', abort);
    process.off('SIGTERM', abort);
    lock.close();
  }
}

const [action, ...flags] = process.argv.slice(2);
if ((action === 'candidate' || action === 'start') && flags[0] === '--isolated-desktop') flags.shift();
try {
  if (action === 'open-catalog' && flags.length === 0) {
    const config = existsSync(configFile) ? settings() : undefined;
    const path = await openCatalog(AbortSignal.timeout(22_000), config?.desktop, config?.tesseract);
    const outcome = { reused: '已复用独立窗口', detached: '已从侧栏转为独立窗口', opened: '已打开独立窗口' };
    console.log(`${outcome[path]}，已核对「柚子小风」主页和“文章”标签。`);
  } else if (((action === 'prepare' || action === 'article-status') && flags.length === 0) ||
             (action === 'sample-article' && flags.length === 1)) {
    const config = existsSync(configFile) ? settings() : undefined;
    const result = await inspectArticle(action, AbortSignal.timeout(22_000), config?.desktop, config?.tesseract, flags[0]);
    const { article, title, comments } = result;
    const published = new Date(article.publishedAt).toLocaleString('zh-CN', {
      timeZone: 'Asia/Shanghai', dateStyle: 'medium', timeStyle: 'short', hour12: false,
    });
    const scope = { prepare: '已核对列表和详情', 'sample-article': '历史样本（不更新已读）', 'article-status': '当前文章（未重新选文）' }[action];
    console.log(`${scope}：${article.account}《${title.replace(/\p{C}/gu, '')}》，北京时间 ${published}。`);
    if (comments) {
      console.log(`留言 ${comments.total} 条，已加载 ${comments.loaded} 条，折叠 ${comments.folded} 条；核对了 ${comments.copies} 份列表。`);
      console.log(`已加载的留言中，${comments.authorMarkers} 条同时匹配公众号名称和作者标记。`);
    } else {
      console.log('留言列表暂不可核实，不能判为无新增。');
    }
  } else if (action === 'candidate' && flags.length === 0) {
    const candidate = await previewCandidate(settings().desktop, AbortSignal.timeout(25_000));
    if (candidate) {
      const published = new Date(candidate.publishedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
      console.log(`候选：${candidate.account}，北京时间 ${published}，文章标识 ${candidate.id}`);
    } else {
      console.error('无法确认唯一的最新文章。没有打开文章。');
      process.exitCode = 1;
    }
  } else if (action === 'start' && flags.length === 1 && flags[0] === '--observe') {
    await start('observe');
  } else if (action === 'start' && (flags.length === 0 || (flags.length === 1 && flags[0] === '--send'))) {
    await start(flags[0] === '--send' ? 'send' : 'capture');
  } else if (action === 'status' && flags.length === 0) {
    const current = status();
    console.log(current ? JSON.stringify(current, null, 2) : '尚无本项目的运行记录。');
  } else if (action === 'init' && flags.length === 0) {
    configureLocal({});
    console.log('已核对微信桌面环境，未开启发送。');
  } else if (['stop', 'pause', 'resume', 'pause-delivery', 'resume-delivery', 'check'].includes(action) && flags.length === 0) {
    console.log(control(action as Command));
  } else {
    console.error('命令：init | status | open-catalog | candidate | prepare | article-status | sample-article YYYY-MM-DD | start [--observe | --send] | check | pause | resume | pause-delivery | resume-delivery | stop');
    process.exitCode = 2;
  }
} catch (error) {
  const messages: Record<string, string> = {
    'invalid-time': '请指定北京时间 09:15 前的准备时刻。',
    'instance-locked': '运行目录已锁定，不重复启动。',
    'desktop-unconfigured': '请检查本机微信窗口配置、控件映射、采集程序和 OCR。',
    'catalog-not-confirmed': '未能核实「柚子小风」独立主页，未进入文章。',
    'navigation-in-progress': '项目正在操作微信窗口，本次不重复打开。',
    'multiple-candidates': '同一天有多篇候选，尚不能确认最新一篇，未进入文章。',
    'invalid-sample-day': '请用 YYYY-MM-DD 指定北京时间今天以前的日期。',
    'article-not-confirmed': '未能核对唯一目标文章、发布时间和文章标识。未更新已读记录。',
    'recipient-needed': '当前运行环境尚未绑定 QQ 私聊收件人。',
    'binding-invalid': '收件人记录与当前机器人不匹配或不能解密。',
    'storage-failed': '当前 Windows 用户无法读取机器人凭证。',
    'qq-credentials-missing': '未提供独立的机器人凭证或接收方。',
    'qq-authorization-missing': '投递目标、授权期限或延迟上限不符合要求。',
  };
  const reason = error instanceof Error ? error.message : '';
  console.error(Object.hasOwn(messages, reason) ? messages[reason] : '操作失败，请检查本地配置、运行目录与程序依赖。');
  process.exitCode = 1;
}
