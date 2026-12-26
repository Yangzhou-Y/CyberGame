import { lazy, Suspense, useState, type ComponentProps, type CSSProperties, type ReactNode } from 'react';
import { Activity, ArrowDown, ArrowUp, Cpu, HardDrive, MemoryStick, Network, Pause, Play, ScanLine } from 'lucide-react';
import { api, bytes, message, percent, rate, stamp, unit, type Overview, type Process, type RecommendationPage } from './api';
import { Boost } from './Boost';
import { BoostMode } from './BoostMode';
import { parseGpu } from './graphics';
import { CpuTemperature, WindowsGpuTable, useCpuSensors, loadGpuSensors, loadNvidiaSensors } from './Sensors';
import type { TrendPoint } from './trend-points';
import { Panel, Status, Table, useQuery } from './ui';

const TrendChart = lazy(() => import('./Charts').then(module => ({default:module.Trend})));
const ScoreChart = lazy(() => import('./Charts').then(module => ({default:module.ScoreTrend})));
const loadActivity = () => api('dashboard_activity');
const loadPower = () => api('power_scheme');

async function loadGraphics() {
  const [windows,nvidia,wddm] = await Promise.allSettled([
    api('tool',{tool:'gpu',confirmed:false}).then(value => ({data:parseGpu(value), at:Date.now()})),
    loadNvidiaSensors(),
    loadGpuSensors(),
  ]);
  return {
    windows: windows.status==='fulfilled' ? windows.value : undefined,
    wddm: wddm.status==='fulfilled' ? wddm.value : undefined,
    wddmError: wddm.status==='rejected' ? message(wddm.reason) : '',
    sensors: nvidia.status==='fulfilled' ? nvidia.value : undefined,
    windowsError: windows.status==='rejected' ? message(windows.reason) : '',
    sensorError: nvidia.status==='rejected' ? message(nvidia.reason) : '',
  };
}

export function Trend(props: ComponentProps<typeof TrendChart>) {
  return <Suspense fallback={<div style={{height:props.height ?? 248}}/>}><TrendChart {...props}/></Suspense>;
}

export function ScoreTrend(props: ComponentProps<typeof ScoreChart>) {
  return <Suspense fallback={<div style={{height:212}}/>}><ScoreChart {...props}/></Suspense>;
}

function Metric({icon: Icon, label, value, note, ratio, tone = '', children}: {icon: typeof Cpu; label: string; value: string; note: string; ratio?: number; tone?: string; children?: ReactNode}) {
  const fill = Math.max(0, Math.min(100, ratio ?? 0)) / 100;
  const dial = ratio == null ? undefined : {'--needle': `${fill * 156 - 78}deg`} as CSSProperties;
  return <article className={`metric ${tone}`} style={dial}><div className="metric-name"><Icon size={16}/>{label}</div>
    <strong key={value === 'N/A' ? 'pending' : 'ready'}>{value}</strong><div className="meter"><span key={ratio == null ? 'pending' : 'ready'} style={{transform: `scaleX(${fill})`}}/></div><p>{note}</p>
    {children}
  </article>;
}

function uptime(seconds: number) {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor(seconds / 3600) % 24;
  return `${days ? `${days} 天 ` : ''}${hours} 小时 ${Math.floor(seconds / 60) % 60} 分钟`;
}

function networkRate(adapters: NonNullable<Overview['sample']>['adapters'], field: 'down' | 'up') {
  if (!adapters.length || adapters.some(adapter=>adapter[field] == null)) return null;
  return adapters.reduce((sum,adapter)=>sum+(adapter[field] ?? 0),0);
}

export function Dashboard({refresh, overview, points, procs, paused, light, toggle, diagnosing, diagnose, processPage, openHistory, openReport, openRecommendation}: {
  refresh: () => void; overview?: Overview; points: TrendPoint[]; procs?: Process[]; paused: boolean; light: boolean;
  toggle: () => void; diagnosing: boolean; diagnose: () => void; processPage: () => void;
  openHistory: () => void; openReport: (at:number) => void; openRecommendation: (page:RecommendationPage) => void;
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
  const power = useQuery(loadPower,true,30000);
  const cpu = useCpuSensors();
  const showTemperature = !!(cpu.busy || cpu.data || cpu.error);
  const activity = useQuery(loadActivity,true,15000);
  const health = activity.data?.diagnosis?.report.findings.find(item=>item.name==='系统健康');
  return <>
    <div className="hero">
      <div className="hero-copy"><h1>设备总览</h1>
        <p>{overview?.host.name ?? '正在连接 Windows'}{overview?.host.os ? ` · ${overview.host.os}` : ''}</p>
        {s && <p className="hero-uptime">已运行 {uptime(s.uptime)}</p>}
        <p className="hero-uptime" title={power.error || power.data?.id} aria-label="当前电源方案">电源方案 {power.data?.name ?? (power.data ? '名称不可用' : power.error ? '不可用' : '读取中')}</p>
        <p className="hero-uptime" aria-label="上次诊断系统健康">{health ? `上次诊断 · 系统健康 ${health.status}` : '系统健康待检测'}</p>
        <div className="row hero-actions">
          <Boost refresh={refresh}/>
          <BoostMode active={!!overview?.boost?.active} refresh={() => { refresh(); void power.run(); }}/>
          <button className="button secondary" onClick={diagnose}><ScanLine size={16}/> {diagnosing ? '查看诊断进度' : '运行诊断'}</button>
          <button className="button secondary" onClick={toggle} aria-label={paused ? '继续监控' : '暂停监控'}>{paused ? <Play size={16}/> : <Pause size={16}/>} {paused ? '继续监控' : '暂停监控'}</button>
        </div>
      </div>
    </div>
    {suppressed && suppressed.count > 0 && <div className="notice boost-active" role="status">
      <span>已压制 {suppressed.count} 个后台进程（空闲优先级）：{suppressed.names.slice(0, 4).join('、')}{suppressed.names.length > 4 ? '…' : ''}{restoreError && <><br/><em className="boost-warn">{restoreError}</em></>}</span>
      <button className="button" disabled={restoring} onClick={() => void restore()}>{restoring ? '恢复中…' : '恢复全部'}</button>
    </div>}
    {overview?.boost?.active && <div className="notice boost-active" role="status">
      <span>Boost 有待恢复的临时电源计划{boostError && <><br/><em className="boost-warn">{boostError}</em></>}</span>
      <button className="button" disabled={boostRestoring} onClick={() => void restoreBoost()}>{boostRestoring ? '恢复中…' : '恢复原电源计划'}</button>
    </div>}
    <div className="metric-grid">
      <Metric icon={Cpu} label="CPU 使用率" value={percent(s?.cpu)} ratio={s?.cpu ?? undefined} note={s ? `${s.cores ?? 'N/A'} 核心 / ${s.threads} 线程 · ${unit(s.mhz,'MHz')}` : '等待采样'}>
        <button className="text-button sensor-read" aria-expanded={showTemperature} disabled={cpu.busy} onClick={() => void cpu.run()}>
          {cpu.busy ? '读取中…' : showTemperature ? '刷新 CPU 温度' : '读取 CPU 温度'}
        </button>
      </Metric>
      <Metric icon={MemoryStick} label="内存使用率" value={percent(memory)} ratio={memory ?? undefined} note={s ? `${bytes(s.used)} / ${bytes(s.total)} · 可用 ${bytes(s.available)}` : '等待采样'} tone="mint"/>
      <Metric icon={HardDrive} label={`系统盘${root ? ` ${root}` : ''} 已用`} value={percent(disk)} ratio={disk ?? undefined}
        note={volume ? `${bytes(volume.free)} 可用 · 活动 ${percent(volume.io.active_percent)}` : s ? '系统盘采样不可用' : '等待采样'} tone="violet"/>
      <Metric icon={Network} label="网络下载" value={rate(down)} note={s ? `上传 ${rate(up)} · ${adapters.length} 个网卡` : '等待采样'} tone="amber"/>
    </div>
    {showTemperature && <CpuTemperature query={cpu} close={() => {cpu.setData(undefined); cpu.setError('');}}/>}
    {s?.commit != null && <p className="muted" aria-label="内存提交量">内存提交 {bytes(s.commit)} / {bytes(s.commit_limit)}</p>}
    {volume && <div className="notice" aria-label="系统盘详情">系统盘 {root} · 已用 {bytes(volume.total-volume.free)} / 总容量 {bytes(volume.total)} · 可用 {bytes(volume.free)} · 读取 {rate(volume.io.read_per_second)} · 写入 {rate(volume.io.write_per_second)}</div>}
    <DashboardGraphics/>
    <div className="dashboard-grid">
      <Panel title="性能趋势" detail="本次打开后的实时使用率" action={<div className="chart-legend"><span>CPU</span><span>内存</span></div>}>
        <Trend points={points} light={light} maxGapMs={2500}/>
      </Panel>
      <Panel title="资源占用" detail="当前 CPU 占用较高的进程" action={<button className="text-button" onClick={processPage}>查看全部 →</button>}>
        {procs?.length ? <div className="process-stack">{procs.slice(0, 5).map(p => <div key={p.pid} className="process-row">
          <span className="tile-icon"><Activity size={14}/></span><div><strong title={p.name}>{p.name}</strong><small>PID {p.pid} · {bytes(p.memory)}</small></div><b>{percent(p.cpu)}</b>
        </div>)}</div> : <Status empty="等待进程采样"/>}
      </Panel>
    </div>
    <DashboardActivity activity={activity} openHistory={openHistory} openReport={openReport} openRecommendation={openRecommendation}/>
    <Panel title="网络适配器" detail={s ? `采样于 ${stamp(s.at)}` : undefined}>
      {!adapters.length && <Status empty="暂无网卡数据"/>}
      <div className="adapter-grid">{adapters.map(adapter => <div className="adapter" key={adapter.name}><Network size={17}/><span title={adapter.name}>{adapter.name}</span>
        <small><ArrowDown size={13}/>下载 {rate(adapter.down)}<ArrowUp size={13}/>上传 {rate(adapter.up)}</small>
        <small aria-label="累计流量">累计接收 {bytes(adapter.rx)} · 累计发送 {bytes(adapter.tx)}</small></div>)}</div>
    </Panel>
  </>;
}

function DashboardGraphics() {
  const query = useQuery(loadGraphics,false);
  const result = query.busy || query.error ? undefined : query.data;
  const windows = result?.windows?.data;
  const dedicated = windows?.memory?.length ? windows.memory.reduce((sum,item)=>sum+item.DedicatedUsage,0) : null;
  return <Panel title="GPU" detail={result?.windows ? `读取于 ${stamp(result.windows.at)} · Windows 显卡信息` : undefined}
    action={<button className="button secondary" disabled={query.busy} onClick={()=>void query.run()}>读取 GPU 数据</button>}>
    <Status busy={query.busy} error={query.error || result?.windowsError} empty={result && !windows ? 'Windows 未返回显卡数据。' : undefined}/>
    {windows && <dl className="facts"><dt>Windows 显卡型号</dt><dd>{windows.controllers.map(item=>item.Name).join(' · ') || 'N/A'}</dd>
      <dt>Windows 最繁忙引擎</dt><dd>{percent(windows.peak?.Load)}</dd><dt>Windows 专用显存计数器合计</dt><dd>{bytes(dedicated)}</dd></dl>}
    {result && <div aria-label="Windows GPU 传感器">
      <p className="muted">Windows 显示驱动 · WDDM{result.wddm && ` · 读取于 ${stamp(result.wddm.at)}`}</p>
      <Status error={result.wddmError} empty={!result.wddm?.readings.length ? 'Windows 未返回可读取的硬件 GPU。' : undefined}/>
      <WindowsGpuTable readings={result.wddm?.readings}/>
    </div>}
    {result && <div aria-label="NVIDIA 传感器">
      {result.sensors && <p className="muted">NVIDIA 显示驱动 · 读取于 {stamp(result.sensors.at)}</p>}
      {result.sensors?.readings.length ? <Table head={['NVIDIA 显卡','使用率','显存 已用 / 总量','温度','图形时钟']}>{result.sensors.readings.map((sensor,index)=><tr key={index}>
      <td>{sensor.name}</td><td>{percent(sensor.usage)}</td><td>{unit(sensor.used,'MiB')} / {unit(sensor.total,'MiB')}</td>
      <td>{unit(sensor.temperature,'°C')}</td><td>{unit(sensor.clock,'MHz')}</td>
    </tr>)}</Table> : <p className="muted">{result.sensorError || '当前没有可用的 NVIDIA 传感器读数。'}</p>}</div>}
  </Panel>;
}

function DashboardActivity({activity, openHistory, openReport, openRecommendation}: {
  activity: {data?: Awaited<ReturnType<typeof loadActivity>>; error: string; busy: boolean};
  openHistory: () => void; openReport: (at:number) => void; openRecommendation: (page:RecommendationPage) => void;
}) {
  const latest = activity.data?.diagnosis;
  const operations = activity.data?.operations;
  const suggestions = latest ? [
    ...(latest.report.observations ?? []).filter(item=>['严重','警告','建议优化'].includes(item.status)),
    ...latest.report.findings.filter(item=>item.score != null && item.score < 100),
    ...latest.report.findings.filter(item=>item.score == null),
  ].filter((item,index,list)=>list.findIndex(candidate=>candidate.action === item.action) === index).slice(0,3) : [];
  return <div className="dashboard-grid">
    <Panel title="最近诊断" detail={latest ? stamp(latest.at) : undefined}
      action={latest && <button className="text-button" onClick={()=>openReport(latest.at)}>查看诊断报告 →</button>}>
      <Status error={activity.error} busy={activity.busy && !activity.data} empty={activity.data && !latest ? '暂无诊断记录。' : undefined}/>
      {latest && <>
        <div className="row dashboard-diagnosis" aria-label="最近诊断评分"><strong key={latest.report.score ?? 'unknown'}>{latest.report.score ?? '未知'}</strong><span>有效维度权重 {latest.report.coverage}%</span></div>
        <h3>优化建议</h3>
        {suggestions.length ? <ul className="dashboard-activity-list">{suggestions.map(({name, status, action, destination})=><li key={action}>
          <span>{name}<small>{status}</small></span>
          {destination ? <button className="table-link" onClick={()=>openRecommendation(destination)}>{action}</button> : <span>{action}</span>}
        </li>)}</ul> : <p className="muted">此报告暂无优化建议。</p>}
      </>}
    </Panel>
    <Panel title="最近操作" action={<button className="text-button" onClick={openHistory}>打开优化历史 →</button>}>
      <Status error={activity.error} busy={activity.busy && !activity.data} empty={operations?.length === 0 ? '暂无操作记录。' : undefined}/>
      {!!operations?.length && <ul className="dashboard-activity-list">{operations.map(item=><li key={item.id}>
        <span><strong>{item.action}</strong><small className="path" title={item.target}>{item.target}</small><small>{stamp(item.at)}</small></span>
        <span className={item.status==='失败' ? 'pill warn' : 'pill'}>{item.status}</span>
      </li>)}</ul>}
    </Panel>
  </div>;
}
