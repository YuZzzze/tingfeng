import { useState } from 'react';
import { Alert, Button, TextField } from '@mui/material';
import { Check, ChevronRight, FileCheck2, MessageCircle, Monitor, Play, ScanLine, Send, Smartphone } from 'lucide-react';
import { beijingExpiry, type Action, type Overview } from './api';

type SetupProps = { data: Overview; run: Action; now: number };

export function CredentialsForm({ run }: { run: Action }) {
  const [appId, setAppId] = useState('');
  const [secret, setSecret] = useState('');
  return <form className="fields" autoComplete="off" onSubmit={event=>{
    event.preventDefault();
    run('bot-configure', {appId:appId.trim(), appSecret:secret.trim()});
    setSecret('');
  }}>
    <TextField required label="AppID" value={appId} onChange={event=>setAppId(event.target.value)}
      slotProps={{htmlInput:{inputMode:'numeric',pattern:'[0-9]+'}}}/>
    <TextField required type="password" label="AppSecret" autoComplete="new-password" value={secret}
      onChange={event=>setSecret(event.target.value)}/>
    <Button disabled={!appId.trim() || !secret.trim()} type="submit" variant="contained">验证并加密保存</Button>
  </form>;
}

export function BindAccount({data, now, run}: SetupProps) {
  const {bot} = data;
  if (bot.pairing) {
    const seconds = Math.max(0, Math.ceil((bot.pairing.expiresAt-now)/1000));
    return <div className="pairing">
      <p>用接收图片的 QQ 打开机器人私聊，发送以下整条口令。不要发到群里或转发给他人。</p>
      <code>{bot.pairing.phrase}</code>
      <p>正在等待私聊 · 剩余 {Math.floor(seconds/60)} 分 {seconds%60} 秒</p>
      <Button onClick={()=>run('bot-cancel')}>取消绑定</Button>
    </div>;
  }
  return <>
    {bot.pairingInterrupted && <Alert severity="warning">等待已结束，未完成绑定。请检查机器人能否接收私聊，再生成新口令。</Alert>}
    <p>首次绑定需要用收图的 QQ 私聊机器人一次，以确定接收人。绑定后无需每次发消息。</p>
    <Button disabled={!bot.configured} variant="contained" onClick={()=>run('bot-bind')}>生成绑定口令</Button>
  </>;
}

export function SampleCheck({data, run}: Pick<SetupProps,'data'|'run'>) {
  const {bot} = data;
  if (!bot.bound || bot.sample==='received') return null;
  if (!bot.sample) return <Button startIcon={<Send/>} onClick={()=>run('bot-test',{confirm:true},
    '向刚才绑定的 QQ 私聊发送一张测试图？图片不含微信内容，不会启动监听。')}>试发一张图片</Button>;
  if (bot.sample==='accepted' || bot.sample==='unknown') return <div className="sample-check">
    <p>{bot.sample==='accepted'?'QQ 已受理，尚未确认手机收图。':'QQ 未返回确定的结果，请先核对手机。'}请在机器人私聊中找蓝框测试图，检查文字和边框是否完整。</p>
    <Button variant="contained" startIcon={<Smartphone/>} onClick={()=>run('bot-confirm-sample',{confirm:true},
      '确认已在接收图片的手机 QQ 中看到完整测试图？只记录确认，不重复发图。')}>我已收到测试图</Button>
    <p>没收到？请检查私聊对象和主动消息权限。不要确认或重复发送，可以先用本地采集。</p>
  </div>;
  return <Alert severity="warning">测试图尚未确认送达。请检查机器人权限和网络；已有试发记录，不会自动重发。可先使用本地采集。</Alert>;
}

export default function Setup({data, now, run, skip}: SetupProps & { skip: () => void }) {
  const {config, bot, setupPreview: preview} = data;
  const [send, setSend] = useState(true);
  const [until, setUntil] = useState(beijingExpiry(config.expiresAt));
  const [recheck, setRecheck] = useState(false);
  const steps = [
    {label:'检查微信', done:!!preview && !recheck},
    ...(send ? [{label:'接入机器人',done:bot.configured}, {label:'手机收图',done:bot.bound && bot.sample==='received'}] : []),
    {label:'启动监听',done:false},
  ];
  const step = steps.findIndex(item=>!item.done);
  const last = step===steps.length-1;
  const expiresAt = until ? until+':00+08:00' : '';
  const valid = Date.parse(expiresAt)>now;
  const clock = new Date(now + 28_800_000).toISOString().slice(11,16);
  const standby = data.trading===false || clock<config.prepareAt || clock>='15:00';
  const displayTime = (value:number) => new Date(value).toLocaleString('zh-CN',{
    timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false,
  });

  return <section className="card onboarding" aria-label="首次接入向导">
    <div className="setup-top"><h2>首次使用</h2><Button variant="text" onClick={skip}>先看总览<ChevronRight size={16}/></Button></div>
    <div className="setup-modes" role="group" aria-label="选择用途">
      <button aria-pressed={send} onClick={()=>setSend(true)}><Send/><span>推送到手机 QQ<small>采集作者原图，并通过自己的机器人发送</small></span></button>
      <button aria-pressed={!send} disabled={!!bot.pairing} onClick={()=>setSend(false)}><Monitor/><span>仅本地采集<small>原图保存在电脑上，不需要 QQ 机器人</small></span></button>
    </div>
    <ol className="setup-steps">{steps.map((item,index)=><li key={item.label} aria-current={index===step?'step':undefined}
      className={index<step?'complete':''}><i>{index<step?<Check size={15}/>:index+1}</i>{item.label}</li>)}</ol>
    <div className="setup-body" aria-live="polite">
      {preview && !recheck && <div className="setup-proof">
        <FileCheck2 size={21}/><div><strong>{data.account} · {preview.title}</strong>
          <small>{displayTime(preview.publishedAt)} 发布 · 留言 {preview.rows} 条，作者 {preview.authors} 条 · {displayTime(preview.checkedAt)} 核对</small>
        </div><Button variant="text" disabled={!!bot.pairing} onClick={()=>setRecheck(true)}>重新检查</Button>
      </div>}
      {step===0 ? <>
        <h3><MessageCircle/>连接电脑微信</h3>
        <p>请先登录这台电脑上的微信。听风会自动找到「{data.account}」的最新文章，核对发布时间并读取留言。无需自己搜索，也不用先启动后台。</p>
        <p>检查会短暂操作微信窗口。请不要同时使用鼠标键盘，也不要与其他监听程序一起运行。此步不保存留言、不发图。</p>
        {!config.ocr && <Alert severity="error">缺少文字识别程序，请重新安装软件。</Alert>}
        <Button variant="contained" disabled={!config.ocr} startIcon={<ScanLine/>} onClick={()=>{
          setRecheck(false);
          run('setup-check',{confirm:true});
        }}>检查微信并打开最新文章</Button>
      </> : last ? <>
        <h3><Play/>确认监听计划</h3>
        <p>北京时间交易日 {config.prepareAt} 准备，09:15–15:00 每 {config.intervalSeconds} 秒检查。盘前留言不推送。盘中首次读全时，确认在开盘后发布且仍在时限内的作者留言可立即推送。</p>
        {send ? <>
          <p>手机已确认收到测试图。只向已绑定的 QQ 发送核验通过的新增作者原图，超过 {config.maxGapSeconds} 秒暂扣。</p>
          <TextField label="推送截止时间 · 北京时间" type="datetime-local" required value={until}
            slotProps={{inputLabel:{shrink:true}}} error={!!until && !valid} helperText={until && !valid?'请选择未来时间。':'到期停止自动推送，可在系统设置中修改。'}
            onChange={event=>setUntil(event.target.value)}/>
        </> : <p>本次只在这台电脑保存通过核验的原图，不向 QQ 发送消息。</p>}
        {data.trading===null ? <Alert severity="error">交易日历未覆盖今天，暂时无法启动。</Alert>
          : standby && <Alert severity="info">当前不在监听时段，启动后会待机，到交易日准备时间再检查。</Alert>}
        <p>启动后可关闭控制台。请保持 Windows 桌面解锁、微信在线，勿遮挡文章截图区域。重启电脑后需重新启动监听。</p>
        <Button variant="contained" startIcon={<Play/>} disabled={data.trading===null || (send&&!valid) || !!bot.pairing}
          onClick={()=>run('setup-start',{mode:send?'send':'capture',expiresAt,checkedAt:preview?.checkedAt,confirm:true},send
            ? `确认启动监听并向已绑定 QQ 自动推送至北京时间 ${until.replace('T',' ')}？请确保没有其他发送实例。`
            : '确认启动本地采集？会操作微信并在本机保存作者留言原图，不会推送。')}>
          {send?'启动监听并推送':'启动本地采集'}
        </Button>
      </> : !bot.configured ? <>
        <h3><Send/>连接你的 QQ 机器人</h3>
        <p>需要已在 QQ 开放平台创建、可接收私聊和主动发图的机器人。在应用管理中找到 AppID 和 AppSecret，直接填在本机。不是 QQ 号或登录密码。</p>
        <CredentialsForm run={run}/>
        <p>凭证验证后由当前 Windows 用户加密保存。还没有机器人？可切换到上方的「仅本地采集」。</p>
      </> : <>
        <h3><Smartphone/>{bot.bound?'验证手机能否收图':'绑定接收图片的 QQ'}</h3>
        {bot.bound ? <><p>接收账号已绑定。正式推送前先测试手机收图，不会发送真实留言。</p><SampleCheck data={data} run={run}/></>
          : <BindAccount data={data} now={now} run={run}/>}
      </>}
    </div>
  </section>;
}
