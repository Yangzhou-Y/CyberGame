import { lazy, Suspense, useState, type ComponentProps, type ReactNode } from 'react';
import {
  Activity, Clock3, Cpu, HardDrive, History as HistoryIcon, MemoryStick, Monitor, Network,
  Pause, Play, Power, ScanLine, ShieldCheck, Sparkles, Star, TrendingUp,
} from 'lucide-react';
import { api, bytes, message, percent, rate, stamp, unit, type Overview, type Process } from './api';
import { Boost } from './Boost';
import { BoostMode } from './BoostMode';
import { parseGpu, parseNvidia } from './graphics';
import { CpuTemperature, WindowsGpuTable, useCpuSensors, loadGpuSensors } from './Sensors';
import type { TrendPoint } from './trend-points';
import { Panel, Status, Table, useQuery } from './ui';

const TrendChart = lazy(() => import('./Charts').then(module => ({default:module.Trend})));
const ScoreChart = lazy(() => import('./Charts').then(module => ({default:module.ScoreTrend})));
const loadActivity = () => api('dashboard_activity');
const loadPower = () => api('power_scheme');

async function loadGraphics() {
  const [windows,nvidia,wddm] = await Promise.allSettled([
    api('tool',{tool:'gpu',confirmed:false}), api('tool',{tool:'nvidia',confirmed:false}),
    loadGpuSensors(),
  ]);
  return {
    windows: windows.status==='fulfilled' ? parseGpu(windows.value) : undefined,
    wddm: wddm.status==='fulfilled' ? wddm.value : [],
    wddmError: wddm.status==='rejected' ? message(wddm.reason) : '',
    sensors: nvidia.status==='fulfilled' ? parseNvidia(nvidia.value) : [],
    windowsError: windows.status==='rejected' ? message(windows.reason) : '',
    sensorError: nvidia.status==='rejected' ? message(nvidia.reason) : '',
    at: Date.now(),
  };
}

export function Trend(props: ComponentProps<typeof TrendChart>) {
  return <Suspense fallback={<div style={{height:props.height ?? 248}}/>}><TrendChart {...props}/></Suspense>;
}

export function ScoreTrend(props: ComponentProps<typeof ScoreChart>) {
  return <Suspense fallback={<div style={{height:212}}/>}><ScoreChart {...props}/></Suspense>;
}

type Tone = 'yellow' | 'sky' | 'pink' | 'mint';

function Metric({index, icon:Icon, label, value, unit:unitLabel, ratio, tone, side, note, action, noteTitle}: {
  index: string; icon: typeof Cpu; label: string; value: string; unit?: string; ratio?: number | null;
  tone: Tone; side?: string; note: ReactNode; action?: ReactNode; noteTitle?: string;
}) {
  const fill = Math.max(0, Math.min(100, ratio ?? 0)) / 100;
  return <article className={`metric tone-${tone}`}>
    <div className="metric-head">
      <div className="metric-name"><span className="metric-icon"><Icon size={15}/></span>{label}</div>
      <span className="metric-no">{index}</span>
    </div>
    <div className="metric-val"><strong>{value}</strong>{unitLabel && <small>{unitLabel}</small>}{side && <span className="side">{side}</span>}</div>
    <div className="metric-track"><i style={{width:`${fill * 100}%`}}/></div>
    <div className="metric-note"><span className="metric-note-text" title={noteTitle}>{note}</span>{action}</div>
  </article>;
}

function uptime(seconds: number) {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor(seconds / 3600) % 24;
  return `${days ? `${days} 天 ` : ''}${hours} 小时 ${Math.floor(seconds / 60) % 60} 分钟`;
}

function uptimeShort(seconds: number) {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor(seconds / 3600) % 24;
  const minutes = Math.floor(seconds / 60) % 60;
  return `${days ? `${days} 天 ` : ''}${hours} 小时 ${minutes} 分钟`;
}

function networkRate(adapters: NonNullable<Overview['sample']>['adapters'], field: 'down' | 'up') {
  if (!adapters.length || adapters.some(adapter=>adapter[field] == null)) return null;
  return adapters.reduce((sum,adapter)=>sum+(adapter[field] ?? 0),0);
}

function splitRate(value: number | null | undefined): [string, string] {
  if (value == null) return ['N/A', ''];
  const text = rate(value);
  const cut = text.lastIndexOf(' ');
  return [text.slice(0, cut), text.slice(cut + 1)];
}

function pointTime(value: number) {
  return new Date(value).toLocaleTimeString('zh-CN', {hour12:false});
}

function shortStamp(value: number) {
  return stamp(value).slice(5, 16);
}

function shortTarget(target: string) {
  const part = target.split(/[·]/).at(-1)?.trim() ?? target;
  return part.length > 0 ? part : target;
}

export function Dashboard({refresh, overview, points, procs, paused, light, toggle, diagnose, processPage, openHistory, openReport}: {
  refresh: () => void; overview?: Overview; points: TrendPoint[]; procs?: Process[]; paused: boolean; light: boolean;
  toggle: () => void; diagnose: () => void; processPage: () => void;
  openHistory: () => void; openReport: (at:number) => void;
}) {
  const s = overview?.sample;
  const suppressed = overview?.suppressed;
  const [restoring, setRestoring] = useState(false);
  const [restoreError, setRestoreError] = useState('');
  const [boostRestoring, setBoostRestoring] = useState(false);
  const [boostError, setBoostError] = useState('');
  const restoreBoost = async () => {
    setBoostRestoring(true);
    setBoostError('');
    try {
      await api('boost_restore');
    } catch (reason) {
      setBoostError(message(reason));
    } finally {
      refresh(); void power.run(); setBoostRestoring(false);
    }
  };
  const restore = async () => {
    setRestoring(true);
    setRestoreError('');
    try {
      const outcome = await api('restore_suppressed');
      if (outcome.failed || outcome.remaining) {
        setRestoreError(`已恢复 ${outcome.restored} 个，仍有 ${outcome.remaining} 个需要手动处理`);
      }
    } catch (reason) {
      setRestoreError(message(reason));
    } finally {
      refresh(); setRestoring(false);
    }
  };
  const memory = s?.total ? 100 * s.used / s.total : null;
  const root = overview?.host.system_drive;
  const volume = root ? s?.volumes.find(v => v.mount.toUpperCase() === `${root}\\`) : undefined;
  const disk = volume?.total ? 100 * (volume.total - volume.free) / volume.total : null;
  const adapters = s?.adapters ?? [];
  const down = networkRate(adapters,'down');
  const up = networkRate(adapters,'up');
  const [downValue, downUnit] = splitRate(down);
  const power = useQuery(loadPower,true,30000);
  const cpu = useCpuSensors();
  const showTemperature = !!(cpu.busy || cpu.data || cpu.error);
  const activity = useQuery(loadActivity,true,15000);
  const gpu = useQuery(loadGraphics,false);
  const gpuResult = gpu.busy || gpu.error ? undefined : gpu.data;
  const gpuWindows = gpuResult?.windows;
  const gpuDedicated = gpuWindows?.memory?.length ? gpuWindows.memory.reduce((sum,item)=>sum+item.DedicatedUsage,0) : null;
  const health = activity.data?.diagnosis?.report.findings.find(item=>item.name==='系统健康');
  const latest = activity.data?.diagnosis;
  const operations = activity.data?.operations;
  const latestOperation = operations?.[0];
  const adapter = adapters[0];
  const suggestions = latest ? [
    ...(latest.report.observations ?? []).filter(item=>['严重','警告','建议优化'].includes(item.status)),
    ...latest.report.findings.filter(item=>item.score != null && item.score < 100),
    ...latest.report.findings.filter(item=>item.score == null),
  ].filter((item,index,list)=>list.findIndex(candidate=>candidate.action === item.action) === index).slice(0,3) : [];
  const firstSuggestion = suggestions[0];

  const powerLabel = power.data?.name ?? (power.data ? '名称不可用' : power.error ? '不可用' : '读取中');
  const healthLabel = health?.status ?? '待检测';
  const heroBadge = overview?.storageWarning ? '有提醒待查看' : paused ? '监控已暂停' : s ? '系统在线 · 采样正常' : '正在准备采样';
  const visibleProcs = procs?.slice(0,5) ?? [];
  const maxCpu = Math.max(2, ...visibleProcs.map(item => item.cpu ?? 0));
  const cpuNote = s ? `${s.cores ?? 'N/A'} 核心 / ${s.threads ?? 'N/A'} 线程 · ${unit(s.mhz,'MHz')}` : '等待采样';
  const memoryNote = s ? `${bytes(s.used)} / ${bytes(s.total)} · 提交 ${bytes(s.commit)} / ${bytes(s.commit_limit)}` : '等待采样';
  const diskNote = volume ? `可用 ${bytes(volume.free)} · 读 ${rate(volume.io.read_per_second)} · 写 ${rate(volume.io.write_per_second)}` : s ? '系统盘采样不可用' : '等待采样';
  const networkNote = adapter ? `${adapter.name} · ${adapters.length} 个网卡` : s ? '暂无网卡数据' : '等待采样';

  return <div className="dashboard">
    <section className="hero" aria-labelledby="overview-title">
      <div className="hero-copy">
        <div className="hero-head">
          <div className="hero-kicker"><span className="hero-tag"><Star size={10} aria-hidden="true"/>LOCAL HERO</span><span>CYBERGAME <Star size={10} aria-hidden="true"/> 你的本地性能搭子</span></div>
          <div className="hero-title-row">
            <h1 id="overview-title">设备<mark>总览</mark></h1>
            <span className="speech">{paused ? '先歇一会儿～' : '今天也很能打！'}</span>
          </div>
          <div className="hero-meta">
            <span className="meta-pill" title={`${overview?.host.name ?? '正在连接'} · ${overview?.host.os ?? 'Windows'}`}><Monitor size={12}/><b>{overview?.host.name ?? '正在连接'}</b> · {overview?.host.os ?? 'Windows'}</span>
            {s && <span className="meta-pill" title={`已运行 ${uptime(s.uptime)}`}><Clock3 size={12}/>已运行 <b>{uptimeShort(s.uptime)}</b></span>}
            <span className="meta-pill" title={power.error || power.data?.id} aria-label="当前电源方案"><Power size={12}/>电源方案 <b>{powerLabel}</b></span>
            <span className="meta-pill" title={health?.evidence}><ShieldCheck size={12}/>系统健康 <b>{healthLabel}</b></span>
          </div>
        </div>
        <div className="hero-actions">
          <Boost refresh={refresh}/>
          <BoostMode active={!!overview?.boost?.active} refresh={() => { refresh(); void power.run(); }}/>
          <button type="button" className="button secondary" onClick={diagnose}><ScanLine size={15}/>运行诊断</button>
          <button type="button" className="button secondary" onClick={toggle} aria-label={paused ? '继续监控' : '暂停监控'}>{paused ? <Play size={15}/> : <Pause size={15}/>} {paused ? '继续监控' : '暂停监控'}</button>
        </div>
      </div>
      <div className="hero-visual" role="img" aria-label="CyberGame 角色插画">
        <span className="hero-badge"><Activity size={13}/>{heroBadge}</span>
        <span className="hero-star" aria-hidden="true"><Sparkles size={18}/></span>
      </div>
    </section>

    {suppressed && suppressed.count > 0 && <div className="notice boost-active" role="status">
      <span>已压制 {suppressed.count} 个后台进程（空闲优先级）：{suppressed.names.slice(0, 4).join('、')}{suppressed.names.length > 4 ? '…' : ''}{restoreError && <><br/><em className="boost-warn">{restoreError}</em></>}</span>
      <button type="button" className="button secondary" disabled={restoring} onClick={() => void restore()}>{restoring ? '恢复中…' : '恢复全部'}</button>
    </div>}
    {overview?.boost?.active && <div className="notice boost-active" role="status">
      <span>Boost 有待恢复的临时电源计划{boostError && <><br/><em className="boost-warn">{boostError}</em></>}</span>
      <button type="button" className="button secondary" disabled={boostRestoring} onClick={() => void restoreBoost()}>{boostRestoring ? '恢复中…' : '恢复原电源计划'}</button>
    </div>}

    <section className="metrics" aria-label="实时资源指标">
      <Metric index="01" icon={Cpu} label="CPU 使用率" value={s?.cpu == null ? '—' : s.cpu.toFixed(1)} unit={s?.cpu == null ? undefined : '%'} ratio={s?.cpu} tone="yellow"
        side={s ? '负载正常' : '等待采样'} note={cpuNote} noteTitle={cpuNote}
        action={<button type="button" className="metric-link sensor-read" aria-expanded={showTemperature} disabled={cpu.busy} onClick={() => void cpu.run()}>{cpu.busy ? '读取中…' : showTemperature ? '刷新温度 →' : '读取温度 →'}</button>}/>
      <Metric index="02" icon={MemoryStick} label="内存使用率" value={memory == null ? '—' : memory.toFixed(1)} unit={memory == null ? undefined : '%'} ratio={memory} tone="sky"
        side={s ? `可用 ${bytes(s.available)}` : '等待采样'} note={memoryNote} noteTitle={memoryNote}/>
      <Metric index="03" icon={HardDrive} label={`系统盘${root ? ` ${root}` : ''} 已用`} value={disk == null ? '—' : disk.toFixed(1)} unit={disk == null ? undefined : '%'} ratio={disk} tone="pink"
        side={volume ? `活动 ${percent(volume.io.active_percent)}` : '等待采样'} note={diskNote} noteTitle={volume ? `已用 ${bytes(volume.total - volume.free)} / 总容量 ${bytes(volume.total)} · ${diskNote}` : diskNote}/>
      <Metric index="04" icon={Network} label="网络下载" value={downValue} unit={downUnit || undefined} ratio={down == null ? null : Math.min(100, (down / 1024) * 100)} tone="mint"
        side={s ? `上传 ${rate(up)}` : '等待采样'} note={networkNote} noteTitle={adapters.map(item => `${item.name} · 下载 ${rate(item.down)} · 上传 ${rate(item.up)} · 累计接收 ${bytes(item.rx)}`).join('\n') || networkNote}/>
    </section>

    {showTemperature && <CpuTemperature query={cpu} close={() => {cpu.setData(undefined); cpu.setError('');}}/>}

    <section className="bento" aria-label="遥测与进程">
      <article className="panel chart-panel">
        <div className="panel-head">
          <div><div className="panel-kicker"><span className="pill">01</span>LIVE TELEMETRY / 实时遥测</div><h2 className="board-title">性能趋势</h2></div>
          <div className="legend"><span className="legend-item legend-cpu"><i/>CPU {percent(s?.cpu)}</span><span className="legend-item legend-memory"><i/>内存 {percent(memory)}</span></div>
        </div>
        <div className="chart-wrap"><Trend points={points} light={light} maxGapMs={2500}/></div>
        <div className="chart-foot"><span><i/>每秒采样 · 本次打开后</span><span>{points.length > 1 ? `${pointTime(points[0].at)} — ${pointTime(points.at(-1)!.at)}` : '等待采样'}</span></div>
      </article>

      <article className="panel proc-panel">
        <div className="panel-head">
          <div><div className="panel-kicker"><span className="pill pill-sky">02</span>PROCESS LOAD / 进程</div><h2 className="board-title">资源占用</h2></div>
          <button type="button" className="view-pill" onClick={processPage}>查看全部 →</button>
        </div>
        {visibleProcs.length ? <div className="proc-list">{visibleProcs.map((proc, index) =>
          <div className="proc-row" key={proc.pid}>
            <span className={`proc-rank rank-${index + 1}`}>{index + 1}</span>
            <div className="proc-main">
              <div className="proc-top"><span className="proc-name" title={proc.name}>{proc.name}</span><span className="proc-cpu">{percent(proc.cpu)}</span></div>
              <div className="proc-bar"><i style={{width:`${Math.max(6, Math.min(100, ((proc.cpu ?? 0) / maxCpu) * 100))}%`}}/></div>
              <div className="proc-meta">PID {proc.pid} · {bytes(proc.memory)}</div>
            </div>
          </div>
        )}</div> : <div className="empty proc-empty">{procs ? '暂无运行中的进程。' : '等待进程采样…'}</div>}
        <div className="gpu-row">
          <span className="gpu-label"><b>GPU</b> 遥测 · {gpuResult ? '已读取' : gpu.busy ? '读取中…' : '尚未读取'}</span>
          <button type="button" className="gpu-btn" disabled={gpu.busy} onClick={() => void gpu.run()}><TrendingUp size={12}/>{gpu.busy ? '读取中…' : '读取 GPU 数据'}</button>
        </div>
      </article>
    </section>

    <section className="bottom" aria-label="最近动态">
      <button type="button" className="mini mini-diagnosis" onClick={() => latest ? openReport(latest.at) : diagnose()} title="查看最近诊断报告">
        <span className="mini-icon"><ShieldCheck size={17}/></span>
        <span className="mini-body">
          <span className="mini-label"><i className="dot"/>最近诊断<span>{latest ? shortStamp(latest.at) : activity.busy ? '读取中…' : '等待记录'}</span></span>
          {latest ? <>
            <span className="mini-main"><b>{latest.report.score ?? '—'}</b>分 <em>·</em> 有效维度 {latest.report.coverage}%</span>
            <span className="mini-sub">{firstSuggestion ? `${firstSuggestion.name} · ${firstSuggestion.action}` : '本报告暂无优化建议'}</span>
          </> : <>
            <span className="mini-main">还没有诊断记录</span>
            <span className="mini-sub">{activity.error || '点击开始检测，生成第一份本地报告'}</span>
          </>}
        </span>
      </button>

      <button type="button" className="mini mini-ops" onClick={openHistory} title="打开优化历史">
        <span className="mini-icon"><HistoryIcon size={17}/></span>
        <span className="mini-body">
          <span className="mini-label"><i className="dot"/>最近操作<span>{latestOperation ? stamp(latestOperation.at).slice(5) : '优化历史'}</span></span>
          {latestOperation ? <>
            <span className="mini-main" title={`${latestOperation.action} · ${latestOperation.target}`}>{latestOperation.action} · {shortTarget(latestOperation.target)}</span>
            <span className="mini-sub"><b className={latestOperation.status === '成功' ? 'mini-ok' : 'mini-warn'}>{latestOperation.status}</b> · 已记录至优化历史</span>
          </> : <>
            <span className="mini-main">暂无操作记录</span>
            <span className="mini-sub">{activity.busy && !activity.data ? '正在读取最近操作…' : '完成优化后会在这里留下摘要'}</span>
          </>}
        </span>
      </button>

      <div className="mini mini-network" title={adapters.map(item => `${item.name} · 下载 ${rate(item.down)} · 上传 ${rate(item.up)} · 累计接收 ${bytes(item.rx)} · 累计发送 ${bytes(item.tx)}`).join('\n')}>
        <span className="mini-icon"><Network size={17}/></span>
        <span className="mini-body">
          <span className="mini-label"><i className="dot"/>网络适配器<span>{s ? `采样 ${stamp(s.at).slice(11)}` : '等待采样'}</span></span>
          {adapter ? <>
            <span className="mini-main">{adapter.name} <em>·</em> <b>{splitRate(adapter.down)[0]}</b>{splitRate(adapter.down)[1]} 下载</span>
            <span className="mini-sub">上传 {rate(adapter.up)} · 累计接收 {bytes(adapter.rx)}</span>
          </> : <>
            <span className="mini-main">{s ? '暂无网卡数据' : '等待网络采样'}</span>
            <span className="mini-sub">本机网络适配器状态会显示在这里</span>
          </>}
        </span>
      </div>
    </section>

    {(gpu.busy || gpu.error || gpuResult) && <Panel className="gpu-panel" title="GPU 遥测" detail={gpuResult ? `读取于 ${stamp(gpuResult.at)}` : 'Windows 显示驱动与 NVIDIA 传感器'}>
      <Status busy={gpu.busy} error={gpu.error || gpuResult?.windowsError} empty={gpuResult && !gpuWindows ? 'Windows 未返回显卡数据。' : undefined}/>
      {gpuWindows && <dl className="facts"><dt>Windows 显卡型号</dt><dd>{gpuWindows.controllers.map(item=>item.Name).join(' · ') || 'N/A'}</dd>
        <dt>Windows 最繁忙引擎</dt><dd>{percent(gpuWindows.peak?.Load)}</dd><dt>Windows 专用显存计数器合计</dt><dd>{bytes(gpuDedicated)}</dd></dl>}
      {gpuResult && <div aria-label="Windows GPU 传感器">
        <p className="muted">Windows 显示驱动 · WDDM</p>
        <Status error={gpuResult.wddmError} empty={!gpuResult.wddm.length ? 'Windows 未返回可读取的硬件 GPU。' : undefined}/>
        <WindowsGpuTable readings={gpuResult.wddm}/>
      </div>}
      {gpuResult && <div aria-label="NVIDIA 传感器">{gpuResult.sensors.length ? <Table head={['NVIDIA 显卡','使用率','显存 已用 / 总量','温度','图形时钟']}>{gpuResult.sensors.map((sensor,index)=><tr key={index}>
        <td>{sensor.name}</td><td>{percent(sensor.usage)}</td><td>{unit(sensor.used,'MiB')} / {unit(sensor.total,'MiB')}</td>
        <td>{unit(sensor.temperature,'°C')}</td><td>{unit(sensor.clock,'MHz')}</td>
      </tr>)}</Table> : <p className="muted">{gpuResult.sensorError || '当前没有可用的 NVIDIA 传感器读数。'}</p>}</div>}
    </Panel>}
  </div>;
}
