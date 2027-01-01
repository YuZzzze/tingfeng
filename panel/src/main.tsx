import { useEffect, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { Alert, Button, CircularProgress, CssBaseline, Dialog, DialogActions, DialogContent,
  DialogTitle, FormControlLabel, IconButton, Menu as ActionMenu, MenuItem, Snackbar, Switch, TextField, ThemeProvider, createTheme } from '@mui/material';
import { Activity, ArrowRight, Bell, BellOff, Bot, ChevronRight, Clock3, FileText, History as HistoryIcon,
  Image as ImageIcon, Inbox, LayoutDashboard, ListFilter, Menu, MessageCircle, MessagesSquare, Monitor, Pause,
  Play, Radio, RefreshCw, RotateCw, ScanLine, Send, Settings2, ShieldCheck, Square, UserRound, Ellipsis, CalendarDays,
  ImageOff, Smartphone, CircleAlert, ChevronLeft, SlidersHorizontal, LogOut } from 'lucide-react';
import { beijingExpiry, eventDetail, lite, request, subscribe, type Action, type Config, type History, type Mode, type Overview, type RecordItem } from './api';
import Setup, { BindAccount, CredentialsForm, SampleCheck } from './Setup';
import './style.css';

const theme = createTheme({
  palette: { primary: { main: '#4455d9' }, success: { main: '#4455d9' }, error: { main: '#bd354d' },
    background: { default: '#f5f6fb' }, text: { primary: '#192440', secondary: '#606d86' } },
  typography: { fontFamily: 'Inter, "Segoe UI", "Microsoft YaHei UI", sans-serif', button: { fontWeight: 600, textTransform: 'none' } },
  shape: { borderRadius: 9 },
  components: {
    MuiButton: { defaultProps: { disableElevation: true, variant: 'outlined' }, styleOverrides: { root: { minHeight: 36, fontSize: 13, whiteSpace: 'nowrap' } } },
    MuiTextField: { defaultProps: { size: 'small', fullWidth: true } },
    MuiDialog: { styleOverrides: { paper: { borderRadius: 16 } } },
    MuiAlert: { styleOverrides: { root: { '&.MuiAlert-colorSuccess': { color: '#303f9c', backgroundColor: '#eef1ff' } } } },
  },
});
const pages = [
  { title: '运行总览', icon: LayoutDashboard }, { title: '留言记录', icon: MessagesSquare },
  { title: '微信管理', icon: MessageCircle }, { title: 'QQ 机器人', icon: Bot },
  { title: '运行日志', icon: HistoryIcon }, { title: '系统设置', icon: Settings2 },
];
const modes = { observe: '只读观察', capture: '本地采集', send: '采集并推送' };
const statusNames: Record<string, string> = {
  'outside-hours': '盘外待机', 'calendar-unknown': '交易日历未覆盖', 'non-trading-day': '休市待机',
  'article-unknown': '未确认目标文章', 'wrong-article': '当前页面与目标文章不符', 'login-required': '微信需要登录',
  unreadable: '留言区暂不可读', crashed: '文章页面崩溃', 'refresh-requested': '崩溃页已请求重新加载', prepared: '盘前就绪',
  'late-baseline': '已建立初始记录', monitoring: '监听中', observing: '只读观察中', interrupted: '监听中断',
  'comment-identity-conflict': '留言标识冲突', 'poll-failed': '本轮检查失败', partial: '留言未加载完整',
  'navigation-in-progress': '窗口正在操作中', 'refresh-unconfirmed': '未确认刷新成功', paused: '已暂停',
  starting: '正在启动', stopped: '已停止', failed: '启动或运行失败',
};
const holds: Record<string, string> = { delayed: '超过时限', disabled: '推送未开启', 'upload-failed': '上传失败',
  'time-unknown': '留言时间未知', 'previous-run': '上次运行遗留' };
const labels: Record<string, string> = { baseline: '已有留言', accepted: 'QQ 已受理', rejected: 'QQ 已拒绝', unknown: '结果未知',
  capture: '待截图', ready: '待推送', held: '暂扣未发', received: '手机已收' };
const time = (value?: number | null, date = false) => value ? new Date(value).toLocaleString('zh-CN', {
  timeZone: 'Asia/Shanghai', ...(date ? { month: '2-digit', day: '2-digit' } : {}), hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
}) : '—';
const duration = (seconds: number) => seconds < 60 ? `${seconds} 秒` : `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
const stateOf = (row: RecordItem) => row.phoneAt ? 'received' : row.hold && ['capture', 'ready'].includes(row.state) ? 'held' : row.state;
const toneOf = (label: string) => ['received', 'accepted', 'monitoring', 'observing', 'prepared', 'late-baseline'].includes(label) ? 'indigo'
  : ['held','capture','ready','partial','refresh-unconfirmed','refresh-requested','starting','paused'].includes(label) ? 'amber'
  : ['stopped','baseline','outside-hours','non-trading-day','navigation-in-progress'].includes(label) ? 'gray' : 'red';
type Shared = { data: Overview; run: Action; go: (index: number, filter?: string) => void; now: number };

function pushStatus({current, bot, config}: Overview, now: number) {
  if (!bot.bound) return '未绑定 QQ';
  if (!current?.running) return '未启动';
  if (current.stale) return '状态未知';
  if (current.mode !== 'send') return '当前模式不推送';
  if (current.pauseRequested || current.suspended) return '已暂停';
  if (current.deliveryEnabled) return '已开启';
  if (!(Date.parse(config.expiresAt) > now)) return '推送授权已失效';
  return '未开启';
}

function PushControl({data, run, go, now}: Shared) {
  const { current, config, bot } = data;
  if (!bot.bound) return <Button variant="text" onClick={()=>go(3)}>去绑定</Button>;
  if (!current?.running || current.stale || current.stopRequested) return null;
  if (!(Date.parse(config.expiresAt) > now) && !current.deliveryEnabled)
    return <Button variant="text" onClick={()=>go(5)}>设置期限</Button>;
  if (current.suspended) return null;
  if (current.mode !== 'send') {
    if (!config.configured || !config.ocr) return <Button variant="text" onClick={()=>go(2)}>检查微信</Button>;
    return <Button variant="text" onClick={()=>run('restart',{mode:'send',confirm:true},
      '确认切换到「采集并推送」？将重启当前监听，并向已绑定的 QQ 推送核验通过的新增作者留言原图。')}>开启推送</Button>;
  }
  if (current.pauseRequested) return <Button variant="text" startIcon={<Bell/>}
    onClick={()=>run('resume-delivery',{confirm:true},'恢复向已绑定的 QQ 自动推送新留言？')}>恢复推送</Button>;
  if (!current.deliveryEnabled) return <Button variant="text" onClick={()=>go(5)}>检查设置</Button>;
  return <Button variant="text" startIcon={<BellOff/>} onClick={()=>run('pause-delivery')}>暂停推送</Button>;
}

function Badge({ text, tone = 'gray' }: { text: string; tone?: string }) {
  return <span className={`badge ${tone}`}><i />{text}</span>;
}
function Card({ title, more, children, className = '' }: { title?: string; more?: ReactNode; children: ReactNode; className?: string }) {
  return <section className={'card ' + className}>{title && <div className="card-head"><h2>{title}</h2>{more}</div>}{children}</section>;
}
function Empty({ children }: { children: ReactNode }) {
  return <div className="empty"><Inbox size={30} strokeWidth={1.4} /><span>{children}</span></div>;
}
function Pair({ label, children }: { label: string; children: ReactNode }) {
  return <div className="pair"><span>{label}</span><strong>{children}</strong></div>;
}
function health(data: Overview) {
  const current = data.current;
  if (current?.status === 'failed') return { text: '监听异常退出', tone: 'red', note: '请检查微信和推送配置，再启动监听。' };
  if (!current?.running) return { text: '未启动', tone: 'gray', note: data.config.configured ? '监听已停止，可选择运行模式后启动。' : '请先检查微信环境，再选择运行模式。' };
  if (current.stale) return { text: '进程失联', tone: 'red', note: '监听进程已退出或长时间没有响应，请查看日志后重新启动。' };
  if (current.stopRequested) return { text: '正在停止', tone: 'amber', note: '等待当前任务退出。' };
  if (current.suspended) return { text: '监听已暂停', tone: 'amber', note: '暂停期间不读取文章，也不提交新消息。' };
  const label = statusNames[current.status] || current.status;
  if (current.status === 'article-unknown' && eventDetail(current.detail)) {
    return { text: label, tone: 'red', note: eventDetail(current.detail) };
  }
  if (current.status === 'calendar-unknown') return { text:label, tone:'red', note:'当前日期未收录在交易日历中，已暂停采集和推送。' };
  if (current.status === 'comment-identity-conflict') return { text:label, tone:'red', note:'本轮未更新已读记录，避免重复发图。请查看日志。' };
  if (current.status === 'refresh-requested') return { text:'正在恢复文章', tone:'amber', note:'已请求重新加载，等待读回原文章和完整留言。' };
  if (current.status === 'crashed') return { text:'微信文章崩溃', tone:'red', note:'正在等待重试。请保留原文章窗口，不要重复开页。' };
  const problem = current.readStalled || toneOf(current.status) === 'red';
  const normal = ['monitoring','observing','prepared','late-baseline'].includes(current.status);
  const note = problem ? (normal ? '完整读数已过期' : label) + '，请检查微信窗口。'
    : `${modes[current.mode]} · 交易日 09:15–15:00 · 每 ${current.intervalSeconds ?? data.config.intervalSeconds} 秒检查`;
  return { text: problem ? '采集异常' : label, tone: problem ? 'red' : toneOf(current.status), note };
}
function Controls({ data, run, go, checking }: Shared & { checking: boolean }) {
  const current = data.current;
  const [mode, setMode] = useState<Mode>(current?.mode ?? 'observe');
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  useEffect(()=>{if (current?.mode) setMode(current.mode);},[current?.mode]);
  const active = current?.running && !current.stale;
  const setupPage = (selected: Mode) => {
    if (selected === 'observe') return null;
    if (!data.config.configured || !data.config.ocr) return 2;
    if (selected === 'send' && (!data.bot.configured || !data.bot.bound)) return 3;
    if (selected === 'send' && !(Date.parse(data.config.expiresAt) > Date.now())) return 5;
    return null;
  };
  function start(selected: Mode) {
    setAnchor(null);
    const page = setupPage(selected);
    if (page !== null) return go(page);
    const description = selected === 'send' ? '会向已绑定的 QQ 主动推送核验通过的新留言原图。'
      : selected === 'capture' ? '仅保存核验过的原图，不发 QQ。' : '只观察已打开的文章，不截图、不发 QQ。';
    run(active ? 'restart' : 'start', { mode: selected, confirm: true }, active || selected === 'send'
      ? `确认以「${modes[selected]}」${active ? '重启' : '启动'}监听？${description}` : undefined);
  }
  if (!active) return <div className="actions">
    <TextField select value={mode} label="运行模式" onChange={event => setMode(event.target.value as Mode)} sx={{ width: 148 }}>
      {Object.entries(modes).map(([key, value]) => <MenuItem key={key} value={key}>{value}</MenuItem>)}
    </TextField>
    <Button variant="contained" startIcon={<Play />} onClick={() => start(mode)}>{setupPage(mode)===null?'启动监听':'完成配置'}</Button>
  </div>;
  if (current.stopRequested) return <CircularProgress size={22}/>;
  const canCheck = !current.suspended && !['non-trading-day','calendar-unknown','outside-hours'].includes(current.status);
  return <div className="actions">
    {canCheck && <Button variant="contained" disabled={checking} startIcon={checking?<CircularProgress size={15}/>:<RefreshCw/>} onClick={()=>run('check')}>{checking?'检查中…':'立即检查'}</Button>}
    <Button variant={current.suspended?'contained':'outlined'} startIcon={current.suspended ? <Play /> : <Pause />} onClick={() => {
      const receiverActive = data.config.heartbeatEnabled || current.heartbeat;
      const confirmation = current.suspended
        ? current.mode === 'send' ? '恢复监听及原推送配置？' : undefined
        : receiverActive ? '暂停监听会停止发送心跳。请先停止独立接收端，以免误报。确认暂停？' : undefined;
      run(current.suspended ? 'resume' : 'pause', {}, confirmation);
    }}>{current.suspended ? '恢复监听' : '暂停监听'}</Button>
    <Button className="more" aria-label="更多监听操作" aria-haspopup="menu" aria-expanded={!!anchor} onClick={event=>setAnchor(event.currentTarget)}><Ellipsis/></Button>
    <ActionMenu anchorEl={anchor} open={!!anchor} onClose={()=>setAnchor(null)} slotProps={{paper:{className:'operation-menu'}}}>
      <MenuItem onClick={()=>start(current.mode)}><RotateCw size={16}/>重启监听</MenuItem>
      {(Object.keys(modes) as Mode[]).filter(item=>item!==current.mode).map(item=><MenuItem key={item} onClick={()=>start(item)}>
        <SlidersHorizontal size={16}/>{setupPage(item)===null?'切换到':'配置'}{modes[item]}</MenuItem>)}
      <MenuItem sx={{color:'error.main'}} onClick={()=>{
        setAnchor(null);
        const receiverReminder = data.config.heartbeatEnabled || current.heartbeat
          ? '请先停止独立接收端，以免误报。' : '';
        run('stop', {}, receiverReminder + '停止采集与推送，保留所有记录。确认停止？');
      }}><Square size={16}/>停止监听</MenuItem>
    </ActionMenu>
  </div>;
}

function Records({ rows, open, empty }: { rows: RecordItem[]; open: (row: RecordItem) => void; empty?: string }) {
  if (!rows.length) return <Empty>{empty || '没有符合条件的作者留言'}</Empty>;
  return <div className="records"><div className="record labels"><span>发现时间</span><span>原始截图</span><span>推送进度</span><span>结果 / 原因</span><span /></div>
    {rows.map(row => <button className="record" key={row.task} onClick={() => open(row)}>
      <span className="numeric">{time(row.discoveredAt)}</span>
      {row.hasImage ? <span className="image-label"><ImageIcon size={15}/>查看原图</span>
        : <span className="image-label missing"><ImageOff size={15}/>{row.state==='baseline'?'不采集':row.phoneAt?'原图已清理':'暂无原图'}</span>}
      <span><Badge text={labels[stateOf(row)]} tone={toneOf(stateOf(row))}/></span>
      <span className="numeric">{stateOf(row)==='held' ? holds[row.hold!] : time(row.phoneAt || row.resultAt)}</span><ChevronRight size={16}/>
    </button>)}
  </div>;
}
function Detail({ row, close, run, data }: { row: RecordItem; close: () => void; run: Action; data: Overview }) {
  const [url, setUrl] = useState('');
  const [failure, setFailure] = useState(false);
  useEffect(() => {
    if (!row.hasImage) return;
    const stop = new AbortController();
    let objectUrl = '';
    request(`images/${row.task}`, undefined, stop.signal).then(response => response.blob()).then(blob => {
      if (!stop.signal.aborted) { objectUrl = URL.createObjectURL(blob); setUrl(objectUrl); }
    }).catch(() => setFailure(true));
    return () => { stop.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [row.task,row.hasImage]);
  const held = stateOf(row)==='held';
  const resend = held && row.state === 'ready' && !!row.hasImage && !row.attemptedAt;
  const canSend = data.bot.bound && Date.parse(data.config.expiresAt)>Date.now();
  const receipt = !row.phoneAt && row.attemptedAt && row.resultAt && ['accepted','unknown'].includes(row.state);
  return <Dialog open onClose={close} fullWidth maxWidth="sm"><DialogTitle>作者留言详情</DialogTitle><DialogContent>
    {url && !failure ? <img className="preview" src={url} onError={()=>setFailure(true)} alt="微信单条留言原始截图"/>
      : <Empty>{failure ? '无法读取原图' : row.hasImage ? '读取原图中' : row.state==='baseline' ? '监听开始前已存在，不截图、不推送'
        : row.phoneAt ? '已确认手机实收，历史原图已清理。' : '未取得通过校验的原图'}</Empty>}
    <Pair label="状态">{labels[stateOf(row)]}</Pair>
    {held && <Pair label="暂扣原因">{holds[row.hold!]}</Pair>}
    <Pair label="发现时间">{time(row.discoveredAt, true)}</Pair><Pair label="截图核验">{time(row.capturedAt, true)}</Pair>
    {!!row.attemptedAt && <><Pair label="QQ 提交">{time(row.attemptedAt,true)}</Pair>
      <Pair label="平台结果">{labels[row.state]} · {time(row.resultAt, true)}</Pair>
      <Pair label="手机收图确认">{row.phoneAt ? time(row.phoneAt,true) : '未确认'}</Pair></>}
    {held && !resend && <p className="hint">没有可补发的核验原图，系统不会补发这条留言。</p>}
    {resend && !canSend && <p className="hint">补发前请先绑定 QQ，并在系统设置中指定有效的推送期限。</p>}
    {row.state==='unknown' && !row.phoneAt && <p className="hint">无法确认平台是否受理。请先核对手机，系统不会自动重发。</p>}
  </DialogContent><DialogActions><Button onClick={close}>关闭</Button>
    {!!receipt && <Button variant="contained" disabled={!url || failure} startIcon={<Smartphone/>} onClick={()=>{
      close(); run('confirm-receipt',{task:row.task,confirm:true},'已在手机 QQ 上看到这张原图？确认后只记录核对时间，不会再次发送。');
    }}>我已在手机收到</Button>}
    {resend && <Button disabled={!url || failure || !canSend} onClick={()=>{
      close(); run('send-held', { task: row.task, confirm: true }, `这是 ${time(row.discoveredAt, true)} 发现的历史留言，可能已过时。确认只向绑定 QQ 补发这一张原图？`);
    }}>手动补发</Button>}</DialogActions></Dialog>;
}
function Logs({ data, small = false }: { data: Overview; small?: boolean }) {
  const [filter, setFilter] = useState('all');
  const rows = data.logs.filter(item => filter === 'all' || item.detail?.endsWith('-failed') || ['red','amber'].includes(toneOf(item.status)));
  return <>{!small && <div className="filters"><ListFilter size={18}/><TextField select sx={{ width: 160 }} value={filter} onChange={event => setFilter(event.target.value)}>
    <MenuItem value="all">全部状态变化</MenuItem><MenuItem value="error">异常与提醒</MenuItem></TextField></div>}
    {!rows.length ? <Empty>暂无运行事件</Empty> : <div className="timeline">{rows.slice(0, small ? 5 : 200).map((item, index) =>
      <div className="event" key={item.updatedAt + ':' + index}><i className={'dot ' + toneOf(item.status)}/>
        <div><strong>{statusNames[item.status] || item.status}</strong>
          {eventDetail(item.detail) && <span>{eventDetail(item.detail)}</span>}
          <span>{item.newComments ? `新增 ${item.newComments} 条作者留言` : modes[item.mode] || '监听'}{item.unmatchedImages ? ` · ${item.unmatchedImages} 张待核验` : ''}</span></div>
        <time>{time(item.updatedAt, !small)}</time></div>)}</div>}
  </>;
}

function Archive({ data, open, initialFilter, revision }: {
  data: Overview; open: (item: RecordItem) => void; initialFilter: string; revision: number;
}) {
  const [date, setDate] = useState('');
  const day = date || data.day;
  const [filter, setFilter] = useState(initialFilter);
  const [past, setPast] = useState<History | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    if (day === data.day || !day) return;
    const controller = new AbortController();
    setPast(null); setError(false);
    request(`history?day=${day}`, undefined, controller.signal).then(reply => reply.json()).then(value=>{
      if (!controller.signal.aborted) setPast(value);
    }).catch(()=>{ if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [day,data.day,revision]);
  const selected = day === data.day ? data.today : past?.day === day ? past : null;
  const rows = (selected?.rows || []).filter(row => {
    if (filter === 'accepted') return row.state === 'accepted';
    if (filter === 'issues') return ['rejected','unknown'].includes(stateOf(row));
    return filter === 'all' || stateOf(row) === filter;
  });
  function shift(offset: number) {
    const next = new Date(Date.parse(day) + offset*86_400_000).toISOString().slice(0,10);
    setDate(next===data.day ? '' : next);
  }
  return <Card title="作者留言" more={<small>{rows.length} 条记录</small>}>
    <div className="filters">
      <div className="dates"><IconButton aria-label="前一天" onClick={()=>shift(-1)}><ChevronLeft size={18}/></IconButton>
        <TextField type="date" label="发现日期" value={day} sx={{width:174}} slotProps={{htmlInput:{max:data.day}}}
          onChange={event=>setDate(event.target.value>=data.day ? '' : event.target.value)}/>
        <IconButton aria-label="后一天" disabled={day>=data.day} onClick={()=>shift(1)}><ChevronRight size={18}/></IconButton>
        <Button variant="text" size="small" onClick={()=>setDate('')}>今天</Button></div>
      <TextField select label="推送状态" value={filter} onChange={event=>setFilter(event.target.value)} sx={{width:152}}>
        <MenuItem value="all">全部状态</MenuItem><MenuItem value="issues">需核对</MenuItem>
        {Object.entries(labels).map(([key,label])=><MenuItem value={key} key={key}>{label}</MenuItem>)}
      </TextField>{filter!=='all' && <Button variant="text" onClick={()=>setFilter('all')}>清除筛选</Button>}
    </div>
    {error && day !== data.day ? <Alert severity="error">无法读取当天数据。</Alert> : !selected ? <CircularProgress/> :
      <Records rows={rows} open={open} empty={!selected.session ? '这一天没有采集记录' : undefined}/>}
  </Card>;
}

function Wechat({ data, run, go }: Shared) {
  const current = data.current;
  const switching = current?.running && !current.suspended;
  return <div className="two-col">
    <Card title="微信环境" more={<MessageCircle size={20}/>}>
      <Pair label="采集程序">Windows 桌面</Pair>
      <Pair label="微信窗口配置">{data.config.configured?'已配置':'待检测'}</Pair>
      <Pair label="本地 OCR">{data.config.ocr?'可用':'未找到'}</Pair>
      <p>{!data.config.configured ? '登录 Windows 微信并打开一篇公众号文章，再检测本机环境。不会保存微信登录信息。'
        : current?.running ? '已保存本机环境。如需更换微信安装路径，先停止监听再重新检测。' : '配置只记录微信路径和本机用户，实际能否读取请检查当前文章。'}</p>
      <div className="actions"><Button variant="contained" startIcon={<ScanLine/>} disabled={!!current?.running} onClick={()=>run('detect')}>检测并配置</Button>
        {current?.running && <Button onClick={()=>go(0)}>返回监听控制</Button>}</div>
    </Card>
    <Card title="目标公众号" more={<FileText size={20}/>}>
      <Pair label="公众号">{data.account}</Pair><Pair label="文章发布时间">{time(data.today.session?.publishedAt || current?.observed?.publishedAt,true)}</Pair>
      <Pair label="最近完整读取">{time(current?.lastReadAt,true)}</Pair>
      <p>{switching ? '检查当前文章不会切换页面。要打开主页或重新选文，请先暂停监听。'
        : '重新选文会检查最新文章，不会更换今天已锁定的监听目标或清空已读记录。'}</p>
      <div className="actions"><Button onClick={()=>run('article-status')}>检查当前文章</Button>
        <Button disabled={!!switching} onClick={()=>run('open-catalog')}>打开主页</Button>
        <Button disabled={!!switching} onClick={()=>run('prepare',{},'将操作微信窗口并核对最新文章。继续？')}>重新选文</Button></div>
    </Card></div>;
}

function Robot(props: Shared) {
  const { data, run, now, go } = props;
  const { bot, config } = data;
  const testLabels: Record<string,string> = { ...labels, uploading:'上传结果未确认', 'upload-failed':'上传未成功' };
  return <div className="two-col"><Card title="QQ 官方机器人" more={<Bot size={21}/>}>
    <Pair label="应用凭证">{bot.configured?'已加密保存':'尚未配置'}</Pair>
    <Pair label="本次鉴权">{bot.lastBotCheck ? `${bot.lastBotCheck.ok?'通过':'失败'} · ${time(bot.lastBotCheck.time)}`:'未检查'}</Pair>
    {!bot.configured ? <CredentialsForm run={run}/>
      : <>{bot.sample && <Pair label="首次试发结果">{testLabels[bot.sample] || '未确认'}</Pair>}
        <div className="actions"><Button onClick={()=>run('bot-verify')} startIcon={<ShieldCheck/>}>检查鉴权</Button>
          <SampleCheck data={data} run={run}/></div></>}
    <p>{bot.sample ? '首次试发与日常推送分开记录。查看实际投递结果，请打开留言记录。' : '密钥仅由当前 Windows 用户加密保存，面板不会显示已保存的密钥。'}</p>
  </Card><Card title="接收与推送" more={<Badge text={bot.bound?'已绑定':'未绑定'} tone={bot.bound?'indigo':'gray'}/>}>
    <Pair label="接收方式">QQ 私聊</Pair><Pair label="自动推送">{pushStatus(data,now)}</Pair>
    <Pair label="推送截止 · 北京时间">{beijingExpiry(config.expiresAt).replace('T',' ') || '未设置'}</Pair>
    {!bot.bound ? <BindAccount {...props}/>
      : <><p>QQ 受理不代表手机收到。可在留言详情中核对原图并确认收图。</p><div className="actions"><Button onClick={()=>go(5)}>推送设置</Button><Button onClick={()=>go(1)}>留言记录</Button><PushControl {...props}/></div></>}
  </Card></div>;
}

function Settings({ data, run, go }: Shared) {
  const [draft, setDraft] = useState<Config>(data.config);
  const [heartbeatKey, setHeartbeatKey] = useState('');
  const [heartbeatEndpointError, setHeartbeatEndpointError] = useState(false);
  const update = (patch: Partial<Config>) => setDraft(previous=>({...previous,...patch}));
  const heartbeatAddress = (draft.heartbeatEndpoint ?? '').trim();
  const heartbeatUrl = !/[\u0000-\u001f\u007f]/.test(heartbeatAddress)
    && /^https:\/\/[^/@\\?#\s]+\/heartbeat$/i.test(heartbeatAddress) && URL.canParse(heartbeatAddress)
    ? new URL(heartbeatAddress) : null;
  const heartbeatEndpoint = heartbeatUrl?.pathname === '/heartbeat' ? heartbeatUrl.href : '';
  const keyRequired = !data.config.heartbeatKeySet || heartbeatEndpoint !== data.config.heartbeatEndpoint;
  return <div className="two-col"><Card title="监听计划" more={<Clock3 size={19}/>}>
    <form className="fields" autoComplete="off" onSubmit={event=>{
      event.preventDefault();
      if (draft.heartbeatEnabled && !heartbeatEndpoint) {
        setHeartbeatEndpointError(true);
        return;
      }
      const enableCleanup = draft.pruneConfirmedImages && !data.config.pruneConfirmedImages;
      const { configured: _configured, ocr: _ocr, heartbeatKeySet: _heartbeatKeySet, ...settings } = draft;
      run('settings', {
        ...settings,
        heartbeatEnabled: draft.heartbeatEnabled ?? false,
        heartbeatEndpoint: draft.heartbeatEnabled ? heartbeatEndpoint : data.config.heartbeatEndpoint ?? '',
        ...(draft.heartbeatEnabled && heartbeatKey ? { heartbeatKey } : {}),
      }, enableCleanup ? '确认开启盘后清理？请先备份需要保留的原图。删除后无法从听风恢复。' : undefined);
      setHeartbeatKey('');
    }}>
      <TextField type="time" required label="盘前准备时间 · 北京时间" slotProps={{htmlInput:{max:'09:14'}}} value={draft.prepareAt} onChange={event=>update({prepareAt:event.target.value})} helperText="需早于 09:15。"/>
      <TextField type="number" label="检查间隔（秒）" required slotProps={{htmlInput:{min:10,max:45}}} value={draft.intervalSeconds || ''} onChange={event=>update({intervalSeconds:Number(event.target.value)})} helperText="10–45 秒；仅交易日 09:15–15:00 推送。"/>
      <TextField type="number" label="允许延迟（秒）" required slotProps={{htmlInput:{min:15,max:3600}}} value={draft.maxGapSeconds || ''} onChange={event=>update({maxGapSeconds:Number(event.target.value)})} helperText="15–3600 秒；超出时限的留言暂扣，不自动补发。"/>
      {draft.maxGapSeconds>0 && draft.maxGapSeconds<=draft.intervalSeconds && <Alert severity="warning">允许延迟不大于检查间隔，采集和上传耗时可能导致新留言被暂扣。</Alert>}
      <TextField type="datetime-local" label="推送截止 · 北京时间" slotProps={{inputLabel:{shrink:true}}} value={beijingExpiry(draft.expiresAt)} onChange={event=>update({expiresAt:event.target.value?event.target.value+':00+08:00':''})} helperText="留空时不允许开启自动推送。"/>
      <FormControlLabel control={<Switch checked={draft.autoRestart} onChange={event=>update({autoRestart:event.target.checked})}/>} label="监听进程异常退出后自动重启（最多 3 次）"/>
      <FormControlLabel control={<Switch checked={draft.pruneConfirmedImages} onChange={event=>update({pruneConfirmedImages:event.target.checked})}/>}
        label="盘后清理已确认手机实收超过 90 天的原图"/>
      {draft.pruneConfirmedImages && <p className="hint">保留最近 20 个建档日的原图和全部记录。清理后无法恢复原图。</p>}
      <FormControlLabel control={<Switch checked={draft.heartbeatEnabled ?? false} onChange={event=>{
        update({heartbeatEnabled:event.target.checked});
        setHeartbeatEndpointError(false);
        if (!event.target.checked) setHeartbeatKey('');
      }}/>} label="开启失联提醒"/>
      {draft.heartbeatEnabled && <>
        <TextField type="url" label="失联提醒接收地址" required value={draft.heartbeatEndpoint ?? ''} error={heartbeatEndpointError}
          onChange={event=>{update({heartbeatEndpoint:event.target.value});setHeartbeatEndpointError(false);}}
          helperText={heartbeatEndpointError ? '请输入 HTTPS 地址，路径须为 /heartbeat，且不能带用户信息、查询参数或片段。'
            : '填写专用 HTTPS 地址，路径固定为 /heartbeat。'}/>
        <TextField type="password" label="失联提醒密钥" autoComplete="new-password" required={keyRequired} value={heartbeatKey}
          slotProps={{htmlInput:{pattern:'[A-Za-z0-9_\\-]{32,128}'}}}
          onChange={event=>setHeartbeatKey(event.target.value)}
          helperText={keyRequired ? '首次配置或更换地址时填写。32–128 位英文字母、数字、下划线或连字符。'
            : '留空沿用已保存的密钥。更换时使用 32–128 位英文字母、数字、下划线或连字符。'}/>
      </>}
      {(draft.heartbeatEnabled || data.config.heartbeatEnabled || data.current?.heartbeat) &&
        <Alert severity="info">
          {draft.heartbeatEnabled && '请在另一台机器启动独立接收端。保存后重启监听生效。'}
          关闭失联提醒会立即停止心跳。关闭、暂停监听或计划停机前，请先停止独立接收端，以免误报。
        </Alert>}
      {data.current?.running && <Alert severity="info">保存后需重启监听才生效。如需立即停止发图，请在总览暂停推送。</Alert>}
      <div className="actions">
        <Button type="submit" variant="contained">保存设置</Button>
        <Button type="button" onClick={()=>{setDraft(data.config);setHeartbeatKey('');setHeartbeatEndpointError(false);}}>取消</Button>
      </div>
    </form>
  </Card><Card title="本机运行" more={<Monitor size={20}/>}>
    <Pair label="交易日历">{data.trading===null?'未覆盖当前年份':data.trading?'今日交易':'今日休市'}</Pair>
    <Pair label="数据存储">本机 SQLite</Pair><Pair label="管理接口">仅本机可访问</Pair>
    <p>关闭面板不会停止监听。需要应用新设置时，在总览选择「更多监听操作 → 重启监听」。自动重启只处理进程异常退出。</p>
    <Button onClick={()=>go(0)}>前往运行总览</Button>
  </Card></div>;
}

function App() {
  const [page,setPage] = useState(0);
  const [initialFilter,setInitialFilter] = useState('all');
  const [revision,setRevision] = useState(0);
  const [articleReport,setArticleReport] = useState('');
  const [checkAfter,setCheckAfter] = useState(0);
  const [connectionError,setConnectionError] = useState('');
  const [expanded,setExpanded]=useState(false);
  const [data,setData]=useState<Overview>();
  const [connected,setConnected]=useState(false);
  const [now,setNow]=useState(Date.now());
  const [notice,setNotice]=useState<{error:boolean;text:string}>();
  const [active,setActive]=useState<RecordItem>();
  const [confirm,setConfirm]=useState<{text:string;execute:()=>void}>();
  const [busy,setBusy]=useState(false);
  const [exited,setExited]=useState(false);
  useEffect(()=>{
    if (exited) return;
    const stop=new AbortController();
    const clock=setInterval(()=>setNow(Date.now()),1000);
    async function connect(){
      while (!stop.signal.aborted) {
        try { await subscribe(stop.signal,value=>{setConnected(true);setConnectionError('');setData(value);}); }
        catch (error) {
          if (!stop.signal.aborted) setConnectionError(error instanceof Error && error.message.includes('连接已失效') ? error.message : '无法连接本机控制台，正在重试。');
        }
        if (stop.signal.aborted) return;
        setConnected(false);
        await new Promise(resolve=>setTimeout(resolve,3000));
      }
    }
    connect();
    return ()=>{stop.abort();clearInterval(clock);};
  },[exited]);
  useEffect(()=>{
    if (!checkAfter) return;
    const current=data?.current;
    if (current && current.updatedAt>checkAfter) {
      const read = !!current.lastReadAt && current.lastReadAt>checkAfter;
      const text = read ? `已完整读取留言 · ${time(current.lastReadAt)}` : `检查结果：${statusNames[current.status] || current.status}`;
      setNotice({error:!read,text});
      setCheckAfter(0);
    } else if (now-checkAfter>45_000) {
      setNotice({error:true,text:'尚未收到检查结果，请查看运行日志。'});
      setCheckAfter(0);
    }
  },[data?.current,checkAfter,now]);
  const go=(index:number,filter='all')=>{setInitialFilter(filter);setPage(index);setExpanded(false);window.scrollTo(0,0);};
  const run:Action=async(name,body={},confirmation)=>{
    if (busy || !connected) return;
    if (confirmation) { setConfirm({text:confirmation,execute:()=>run(name,body)});return; }
    setBusy(true);
    const startedAt=Date.now();
    try {
      const response=await request(name==='exit'?'exit':`actions/${name}`,body);
      const {result}=await response.json();
      if (name==='exit') { setExited(true); return; }
      if (['article-status','prepare','open-catalog'].includes(name)) setArticleReport(result);
      else if (name==='check') setCheckAfter(startedAt);
      else setNotice({error:false,text:result});
      const latest=await request('status').then(reply=>reply.json()).catch(()=>null);
      if (latest) setData(latest);
    }catch(error){
      const text=error instanceof Error?error.message:'操作失败';
      if (name==='prepare'||name==='open-catalog') {
        // WeChat can stay in front longer than the notification timeout.
        setArticleReport(text);
      } else setNotice({error:true,text});
    }
    finally{
      if (name==='confirm-receipt'||name==='send-held') setRevision(value=>value+1);
      setBusy(false);
    }
  };
  if (exited) return <div className="empty exited" role="status">
    <Monitor size={32}/><h1>控制台已退出</h1>
    <p>后台监听不受影响。要再次打开控制台，请双击「听风轻量版」快捷方式。</p>
  </div>;
  const props=data?{data,go,run,now}:null;
  return <div className="layout">
    {expanded && <div className="shade" onClick={()=>setExpanded(false)}/>}
    <aside className={expanded?'expanded':''}>
      <div className="brand"><div className="brand-icon"><Radio size={24}/></div><div><b>听风</b><span>公众号监听助手</span></div></div>
      <nav>
        {pages.map(({title,icon:Icon},index)=><button aria-current={page===index?'page':undefined} className={page===index?'chosen':''} key={title} onClick={()=>go(index)}><Icon size={18}/>{title}</button>)}
        {lite && <button className="exit" disabled={busy || !connected || !!data?.pending} onClick={()=>run('exit',{confirm:true},
          '退出本机控制台？后台监听不受影响。退出后需要双击快捷方式重新打开。如果想稍后从收藏夹访问，直接关闭网页即可。')}><LogOut size={18}/>退出控制台</button>}
      </nav>
      <div className="sidebar-footer"><Monitor size={17}/><div>本机控制台<small>Windows · v0.1.7</small></div></div>
    </aside>
    <main><header><div><IconButton className="menu" aria-label="菜单" onClick={()=>setExpanded(true)}><Menu/></IconButton><h1>{pages[page].title}</h1></div>
      <div className="clock"><Badge tone={connected?'indigo':'red'} text={connected?'控制台已连接':'正在重连'}/><time><CalendarDays size={15}/>北京时间 {time(now,true)}</time></div></header>
      {(!connected && data) && <Alert severity="error">管理连接中断，以下是上次读数。请重新打开控制台。</Alert>}
      {(busy || !!data?.pending) && <div className="progress" role="status"><CircularProgress size={18}/> {data?.pending==='setup-check'?'正在核对微信文章和留言…':'正在执行…'}</div>}
      <div className="content" inert={busy || !connected || !!data?.pending}>
        {!props ? <div className="empty"><Activity/>{connectionError || '正在连接本机管理程序…'}</div> :
          page===0?<Home {...props} open={setActive} checking={!!checkAfter}/>:page===1?<Archive data={props.data} open={setActive} initialFilter={initialFilter} revision={revision}/>:page===2?<Wechat {...props}/>:
          page===3?<Robot {...props}/>:page===4?<Card title="最近 200 次状态变化"><Logs data={props.data}/></Card>:<Settings {...props}/>}
      </div>
    </main>
    {active && data && <Detail data={data} row={data.today.rows.find(row=>row.task===active.task) ?? active} close={()=>setActive(undefined)} run={run}/>}
    <Dialog open={!!articleReport} onClose={()=>setArticleReport('')} maxWidth="sm"><DialogTitle>微信检查结果</DialogTitle>
      <DialogContent sx={{whiteSpace:'pre-line',lineHeight:2}}>{articleReport}</DialogContent>
      <DialogActions><Button onClick={()=>setArticleReport('')}>关闭</Button></DialogActions></Dialog>
    <Dialog open={!!confirm} onClose={()=>setConfirm(undefined)} maxWidth="xs"><DialogTitle>确认操作</DialogTitle><DialogContent>{confirm?.text}</DialogContent>
      <DialogActions><Button onClick={()=>setConfirm(undefined)}>取消</Button><Button variant="contained" disabled={busy || !connected || !!data?.pending} onClick={()=>{setConfirm(undefined);confirm?.execute();}}>确认</Button></DialogActions></Dialog>
    <Snackbar open={!!notice} onClose={()=>setNotice(undefined)} autoHideDuration={6800} anchorOrigin={{vertical:'bottom',horizontal:'center'}}>
      <Alert severity={notice?.error?'error':'success'} onClose={()=>setNotice(undefined)} sx={{whiteSpace:'pre-line'}}>{notice?.text}</Alert>
    </Snackbar>
  </div>;
}

function Home(props: Shared & { open: (row: RecordItem) => void; checking: boolean }) {
  const { data, now, go, open, checking } = props;
  const { current, today, lastStats, config, bot } = data;
  const [showSetup,setShowSetup] = useState(!current);
  const firstUse = !current?.running && !today.session;
  useEffect(()=>{if (current?.running) setShowSetup(false);},[current?.running]);
  if (firstUse && showSetup) return <Setup {...props} skip={()=>setShowSetup(false)}/>;
  const signal = health(data);
  const sameDay = current?.day === data.day;
  const observing = current?.mode==='observe' && current.running;
  const verified = sameDay ? current.articleStats || lastStats : lastStats;
  const observed = sameDay && observing ? current.observed : undefined;
  const lastRead = sameDay ? current.lastReadAt : today.session?.lastReadAt;
  const publish = observing ? observed?.publishedAt : today.session?.publishedAt;
  const held = today.rows.filter(row => stateOf(row) === 'held');
  const accepted = today.rows.filter(row => row.state==='accepted');
  const received = accepted.filter(row => row.phoneAt).length;
  const issues = today.rows.filter(row => ['unknown','rejected'].includes(stateOf(row))).length;
  const values = [
    { label: '文章留言', value: observing ? observed?.comments?.total : today.session?.total,
      icon: MessagesSquare, variant: 'blue', note: observing ? '当前观察读数' : '最近完整读数', action: ()=>go(2) },
    { label: '作者留言', value: observing ? observed?.comments?.authorMarkers : verified?.authors,
      icon: UserRound, variant: 'violet', note: '含作者回复', action: ()=>go(1) },
    { label: 'QQ 已受理', value: accepted.length, icon: Send, variant: 'indigo',
      note: `${received} 条已确认收图`, action: ()=>go(1,'accepted') },
    { label: '暂扣未发', value: held.length, icon: Clock3, variant: held.length ? 'amber' : 'gray',
      note: held.length ? '查看暂扣原因' : '暂无暂扣留言', action: ()=>go(1,'held') },
  ];
  const wizard = [
    { label: '检查微信环境', done: config.configured && config.ocr, page: 2 },
    { label: '配置 QQ 机器人', done: bot.configured, page: 3 },
    { label: '绑定接收账号', done: bot.bound, page: 3 },
    { label: '设置推送期限', done: Date.parse(config.expiresAt) > now, page: 5 },
  ];
  const missing = wizard.find(step=>!step.done);
  const age = lastRead ? Math.max(0,Math.floor((now-lastRead)/1000)) : null;
  const ageVisible = current?.running && !current.suspended && !['outside-hours','non-trading-day'].includes(current.status);
  const alert = signal.tone==='red';
  return <>
    <Card className={'hero ' + signal.tone}>
      <div className="hero-top">
        <div className="signal-title"><div className="pulse">{alert?<CircleAlert size={26}/>:<Radio size={26}/>}</div>
          <div><h2>{signal.text}</h2><p>{signal.note}</p></div>
        </div>
        <Controls {...props} checking={checking}/>
      </div>
      <div className="hero-facts">
        <div><span>当前公众号</span><strong>{data.account}</strong></div>
        <div><span>文章发布时间</span><strong>{time(publish, true)}</strong></div>
        <div><span>最近完整读取</span><strong>{time(lastRead)} {age!==null && ageVisible && <small>· {duration(age)}前</small>}</strong></div>
        <div><span>QQ 自动推送</span><div className="push-line"><strong>{pushStatus(data,now)}</strong><PushControl {...props}/></div></div>
      </div>
    </Card>
    {alert && ['采集异常','微信文章崩溃'].includes(signal.text) && <Alert severity="error" action={<Button variant="text" color="inherit" onClick={()=>go(2)}>检查微信</Button>}>
      采集异常期间可能漏掉新留言。请确认已登录微信，并保留原文章窗口。
    </Alert>}
    {current?.heartbeat === 'failed' && <Alert severity="warning" action={<Button variant="text" color="inherit" onClick={()=>go(5)}>检查设置</Button>}>
      向失联提醒接收端发送心跳失败。请检查接收端是否正在运行，以及接收地址、密钥和网络连接。
    </Alert>}
    {current?.logWriteFailed && <Alert severity="warning">运行日志写入失败，请检查磁盘空间和日志目录权限。</Alert>}
    {data.calendarExpiresSoon && <Alert severity="warning">
      交易日历覆盖至 {data.calendarExpiresSoon}。请在到期前更新听风，避免跨年后暂停自动监听。
    </Alert>}
    {!!issues && <Alert severity="warning" action={<Button variant="text" color="inherit" onClick={()=>go(1,'issues')}>核对记录</Button>}>
      今天有 {issues} 条留言被 QQ 拒绝或提交结果未知，系统不会自动重发。
    </Alert>}
    {firstUse && <Card title="首次接入" more={<Button variant="text" endIcon={<ArrowRight/>} onClick={()=>setShowSetup(true)}>继续接入</Button>}>
      <small>检查微信、绑定 QQ、试收图片，最后由你确认启动。仅本地采集可跳过 QQ。</small>
    </Card>}
    {missing && !firstUse && current?.mode==='send' && <Alert severity="warning" action={<Button variant="text" color="inherit" onClick={()=>go(missing.page)}>{missing.label}</Button>}>
      {missing.page===5?'推送期限已过或尚未设置。修改后请重启监听。':'自动推送的配置不完整，请检查。'}
    </Alert>}
    <div className="metrics">{values.map(item => <button className="card stat" onClick={item.action} key={item.label}>
      <div><span>{item.label}</span><i className={item.variant}><item.icon size={18}/></i></div>
      <strong>{item.value ?? '—'}</strong><small>{item.note}<ArrowRight size={14}/></small>
    </button>)}</div>
    <div className="dashboard"><Card title="最近作者留言" more={<Button variant="text" endIcon={<ArrowRight/>} onClick={()=>go(1)}>全部记录</Button>}>
      <Records rows={today.rows.slice(0,6)} open={open} empty={observing?'只读观察不保存留言和截图':!today.session?'今天还没有完整的采集记录':'今天还没有发现作者留言'}/></Card>
      <Card title="运行动态" more={<Button variant="text" endIcon={<ArrowRight/>} onClick={()=>go(4)}>全部日志</Button>}><Logs data={data} small/></Card></div>
  </>;
}

createRoot(document.getElementById('root')!).render(<ThemeProvider theme={theme}><CssBaseline/><App/></ThemeProvider>);
