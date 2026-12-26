import { useContext, useEffect, useRef, useState } from 'react';
import {
  Activity, BatteryCharging, CircleAlert, CircuitBoard, Gauge, Keyboard, LoaderCircle, MemoryStick,
  Microscope, Monitor, MousePointer2, RefreshCw, ShieldAlert, Square, TriangleAlert,
} from 'lucide-react';
import { api, bytes, message, percent, stamp, type CpuBenchmark, type HardwareProfile, type MemoryProbe, type Overview, type StressStatus } from './api';
import './HardwareLab.css';
import { Confirm, Panel, Status, Table, WindowActivity, useQuery } from './ui';
import { cpuStatus, useCpuSensors } from './Sensors';
import { GpuStressOverlay, KeyboardTestOverlay, MouseTestOverlay, ScreenTestOverlay } from './LabTools';

const TABS = [
  { id: 'profile', label: '硬件档案', icon: CircuitBoard },
  { id: 'bench', label: '性能快测', icon: Gauge },
  { id: 'stress', label: '烤机压测', icon: Activity },
  { id: 'display', label: '屏幕测试', icon: Monitor },
  { id: 'input', label: '外设测试', icon: Keyboard },
] as const;

type LabTab = typeof TABS[number]['id'];
const MEMORY_SIZES = [64, 128, 256];
const ARCH_LABELS: Record<string, string> = { '0': 'x86', '5': 'ARM', '9': 'x64', '12': 'ARM64' };

const orDash = (value: string | number | null | undefined) => value == null || value === '' ? '—' : String(value);
const joinParts = (...parts: (string | null | undefined)[]) => parts.filter(Boolean).join(' · ') || '—';
const cacheText = (kb: number | null | undefined) => kb == null ? '—' : kb >= 1024 ? `${(kb / 1024).toFixed(1)} MiB` : `${kb} KiB`;
const isVirtualAdapter = (name: string | null | undefined) => !!name && /virtual|remote|gameviewer|parsec|spacedesk|moonlight|sunshine/i.test(name);

function physicalGpu(profile?: HardwareProfile) {
  if (!profile) return undefined;
  return profile.gpus.find(gpu => gpu.name && !isVirtualAdapter(gpu.name)) ?? profile.gpus[0];
}

// Share only an in-flight inventory read across rapid navigation and Strict Mode remounts.
let inventory: Promise<HardwareProfile> | undefined;
function loadProfile() {
  inventory ??= api('hardware_profile').finally(() => { inventory = undefined; });
  return inventory;
}

export function HardwareLab({ overview, openHardware, openSystemTools }: {
  overview?: Overview; openHardware?: () => void; openSystemTools?: () => void;
}) {
  const windowActive = useContext(WindowActivity);
  const [tab, setTab] = useState<LabTab>('profile');
  const {data:profile, busy:profileBusy, error:profileError, run:reload} = useQuery(loadProfile);

  return <>
    <Panel
      title="硬件实验台"
      detail="查看设备规格，按需测试性能、屏幕和外设。所有测试都在本机运行。"
      action={openHardware || openSystemTools ? <div className="row">
        {openHardware && <button className="button secondary" onClick={openHardware}>硬件监控</button>}
        {openSystemTools && <button className="button secondary" onClick={openSystemTools}>系统工具箱</button>}
      </div> : undefined}
    >
      <div className="lab-tabs" role="tablist" aria-label="硬件实验台分类" onKeyDown={event => {
        const index = TABS.findIndex(item => item.id === tab);
        const next = {ArrowLeft:(index + TABS.length - 1) % TABS.length, ArrowRight:(index + 1) % TABS.length,
          Home:0, End:TABS.length - 1}[event.key];
        if (next === undefined) return;
        event.preventDefault();
        setTab(TABS[next].id);
        event.currentTarget.querySelectorAll("button")[next].focus();
      }}>
        {TABS.map(({ id, label, icon: Icon }) => <button key={id} role="tab" tabIndex={tab === id ? 0 : -1} aria-selected={tab === id} className={`lab-tab${tab === id ? ' active' : ''}`} onClick={() => setTab(id)}>
          <Icon/>{label}
        </button>)}
      </div>
    </Panel>

    {tab === 'profile' && <ProfileTab profile={profile} busy={profileBusy} error={profileError} reload={() => void reload()} overview={overview}/>}
    {tab === 'bench' && <BenchTab/>}
    {tab === 'stress' && windowActive && <StressTab overview={overview} profile={profile}/>}
    {tab === 'display' && <DisplayTab profile={profile}/>}
    {tab === 'input' && <PeripheralTab/>}

  </>;
}

/* ------------------------------ hardware profile -------------------------- */

function ProfileTab({ profile, busy, error, reload, overview }: {
  profile?: HardwareProfile; busy: boolean; error: string; reload: () => void; overview?: Overview;
}) {
  const modules = profile?.memory.modules ?? [];
  const firstModule = modules.find(module => module.configured_mhz || module.speed_mhz);
  const battery = profile?.battery;
  const batteryHealth = battery?.designed_mwh && battery.full_mwh ? battery.full_mwh / battery.designed_mwh * 100 : null;
  const memoryTotal = profile?.memory.total_bytes ?? overview?.sample?.total ?? null;
  return <>
    <Panel
      title="硬件档案"
      detail={profile ? `读取于 ${stamp(profile.generated_at)} · Windows CIM 只读快照，不显示设备序列号` : '读取 Windows 报告的设备规格'}
      action={<button className="button secondary" disabled={busy} onClick={reload}><RefreshCw size={14} className={busy ? 'spin' : ''}/>{busy ? '读取中…' : profile ? '重新读取' : '读取档案'}</button>}
    >
      {error && <Status error={error}/>}
      {!error && busy && <div className="notice" role="status"><LoaderCircle size={16} className="spin"/>正在通过 Windows CIM 读取处理器、内存、显卡、显示器与电池信息，通常需要 2–4 秒…</div>}
      {!error && !busy && !profile && <Status empty="点击右上角「读取档案」开始。"/>}
      {profile && <div className="lab-chips">
        <span className="pill">内存模块 {modules.length}</span>
        <span className="pill">显示适配器 {profile.gpus.length}</span>
        <span className="pill">显示器 {profile.monitors.length}</span>
        {battery?.present && <span className="pill">已检测到电池</span>}
      </div>}
      {profile && !!profile.errors.length && <p className="lab-tip"><CircleAlert/>部分可选 CIM 项未能读取：{profile.errors.join('、')}。其余硬件档案仍然有效。</p>}
    </Panel>

    {profile && <>
      <div className="split">
        <Panel title="系统与主板" detail="制造商、主板、固件与操作系统">
          <dl className="facts">
            <dt>电脑型号</dt><dd>{joinParts(profile.system.manufacturer, profile.system.model)}</dd>
            <dt>主板</dt><dd>{joinParts(profile.board.manufacturer, profile.board.product, profile.board.version)}</dd>
            <dt>BIOS</dt><dd>{joinParts(profile.bios.manufacturer, profile.bios.version)}</dd>
            <dt>BIOS 日期</dt><dd>{orDash(profile.bios.date)}</dd>
            <dt>Windows</dt><dd>{orDash(profile.os.caption)}</dd>
            <dt>版本 / 构建</dt><dd>{joinParts(profile.os.version, profile.os.build ? `Build ${profile.os.build}` : null, profile.os.architecture)}</dd>
          </dl>
        </Panel>
        <Panel title="处理器" detail="型号、核心与缓存">
          <dl className="facts">
            <dt>型号</dt><dd>{orDash(profile.cpu.name)}</dd>
            <dt>制造商</dt><dd>{orDash(profile.cpu.manufacturer)}</dd>
            <dt>接口</dt><dd>{orDash(profile.cpu.socket)}</dd>
            <dt>物理核心 / 逻辑线程</dt><dd>{`${orDash(profile.cpu.cores)} / ${orDash(profile.cpu.logical)}`}</dd>
            <dt>最大时钟</dt><dd>{profile.cpu.max_mhz ? `${profile.cpu.max_mhz} MHz` : '—'}</dd>
            <dt>缓存 L2 / L3</dt><dd>{`${cacheText(profile.cpu.l2_kb)} / ${cacheText(profile.cpu.l3_kb)}`}</dd>
            <dt>指令集架构</dt><dd>{ARCH_LABELS[profile.cpu.architecture ?? ''] ?? orDash(profile.cpu.architecture)}</dd>
          </dl>
        </Panel>
      </div>

      <Panel title="内存模块" detail="插槽、厂商、容量和速率来自 Windows 报告。">
        <div className="lab-summary">
          <b>{bytes(memoryTotal)}</b>
          <span>{modules.length || '—'} 条已插 / {orDash(profile.memory.slots)} 个插槽{firstModule?.memory_type ? ` · ${firstModule.memory_type}` : ''}{firstModule?.configured_mhz || firstModule?.speed_mhz ? ` · ${firstModule.configured_mhz ?? firstModule.speed_mhz} MT/s` : ''}</span>
        </div>
        {modules.length ? <Table head={['插槽', '厂商', '型号', '容量', '标称', '当前配置', '类型']}>
          {modules.map((module, index) => <tr key={`${module.locator ?? 'slot'}-${index}`}>
            <td>{orDash(module.locator)}<small>{module.bank ? module.bank : '内存插槽'}</small></td>
            <td>{orDash(module.manufacturer)}</td>
            <td>{orDash(module.part_number)}</td>
            <td>{bytes(module.capacity_bytes)}</td>
            <td>{module.speed_mhz ? `${module.speed_mhz} MT/s` : '—'}</td>
            <td>{module.configured_mhz ? `${module.configured_mhz} MT/s` : '—'}</td>
            <td>{orDash(joinParts(module.memory_type, module.form_factor).replace('—', ''))}</td>
          </tr>)}
        </Table> : <Status empty="Windows 未返回可读取的内存条 SPD 信息（部分主板/虚拟机会隐藏模块明细）。总量仍可参考上方与硬件监控。"/>}
      </Panel>

      <Panel title="显卡与显示适配器" detail="型号与驱动信息。显存占用、GPU 温度、时钟和实时负载请到「硬件监控」查看。">
        {profile.gpus.length ? <div className="lab-card-grid">{profile.gpus.map((gpu, index) => {
          const mode = gpu.current_width && gpu.current_height ? `${gpu.current_width} × ${gpu.current_height}${gpu.current_refresh ? ` @ ${gpu.current_refresh} Hz` : ''}` : '—';
          return <div className="lab-card" key={`${gpu.name ?? 'gpu'}-${index}`}>
            <div className="lab-card-head"><h3>{orDash(gpu.name)}</h3>{isVirtualAdapter(gpu.name) && <span className="pill">虚拟/远程显示</span>}</div>
            <dl className="facts">
              <dt>驱动版本</dt><dd>{orDash(gpu.driver_version)}</dd>
              <dt>驱动日期</dt><dd>{orDash(gpu.driver_date)}</dd>
              <dt>当前显示模式</dt><dd>{mode}</dd>
              <dt>视频处理器</dt><dd>{orDash(gpu.video_processor)}</dd>
            </dl>
          </div>;
        })}</div> : <Status empty="Windows 未返回视频控制器信息。"/>}
      </Panel>

      <div className="split">
        <Panel title="显示器" detail="EDID 报告的品牌、型号与生产周；不含序列号。">
          {profile.monitors.length ? <div className="lab-card-grid">{profile.monitors.map((monitor, index) => <div className="lab-card" key={`${monitor.name ?? 'monitor'}-${index}`}>
            <div className="lab-card-head"><h3>{joinParts(monitor.manufacturer, monitor.name)}</h3></div>
            <dl className="facts">
              <dt>生产时间</dt><dd>{monitor.year ? `${monitor.year} 年${monitor.week ? ` 第 ${monitor.week} 周` : ''}` : '—'}</dd>
            </dl>
          </div>)}</div> : <Status empty="Windows 未返回显示器 EDID 信息（部分虚拟显示器或远程会话不提供）。"/>}
        </Panel>
        <Panel title="电池损耗" detail="根据满充容量与设计容量估算电池健康度。">
          {battery?.present ? <>
            <div className="lab-summary">
              <b>{batteryHealth != null ? `${batteryHealth.toFixed(1)}%` : '—'}</b>
              <span>满充容量 / 设计容量{batteryHealth != null ? ` · 损耗 ${Math.max(0, 100 - batteryHealth).toFixed(1)}%` : ''}</span>
            </div>
            <dl className="facts">
              <dt>电池名称</dt><dd>{orDash(battery.name)}</dd>
              <dt>设计容量</dt><dd>{battery.designed_mwh ? `${(battery.designed_mwh / 1000).toFixed(1)} Wh` : '—'}</dd>
              <dt>满充容量</dt><dd>{battery.full_mwh ? `${(battery.full_mwh / 1000).toFixed(1)} Wh` : '—'}</dd>
              <dt>当前电量</dt><dd>{battery.charge_percent != null ? `${battery.charge_percent}%` : '—'}</dd>
              <dt>循环次数</dt><dd>{orDash(battery.cycle_count)}</dd>
            </dl>
            <p className="lab-tip"><BatteryCharging/>健康度 = 满充容量 ÷ 设计容量。部分电池固件不开放循环次数或满充容量，会显示为「—」。</p>
          </> : <Status empty={profile.errors.includes('Battery') ? 'Windows 无法读取电池信息，无法判断设备是否有电池。' : 'Windows 未报告电池。'}/>}
        </Panel>
      </div>
      <p className="lab-tip"><Microscope/>这里只显示读取时的设备信息。实时负载、温度和磁盘健康请到「硬件监控」查看。</p>
    </>}
  </>;
}

/* --------------------------------- quiet tests ---------------------------- */

function BenchTab() {
  const [benchmark, setBenchmark] = useState<CpuBenchmark>();
  const [benchBusy, setBenchBusy] = useState(false);
  const [benchError, setBenchError] = useState('');
  const [memory, setMemory] = useState<MemoryProbe>();
  const [memoryBusy, setMemoryBusy] = useState(false);
  const [memoryError, setMemoryError] = useState('');
  const [memorySize, setMemorySize] = useState(128);

  const runBenchmark = async () => {
    setBenchBusy(true); setBenchError('');
    try { setBenchmark(await api('cpu_benchmark')); }
    catch (error) { setBenchError(message(error)); }
    finally { setBenchBusy(false); }
  };
  const runMemory = async () => {
    setMemoryBusy(true); setMemoryError('');
    try { setMemory(await api('memory_probe', { size_mb: memorySize })); }
    catch (error) { setMemoryError(message(error)); }
    finally { setMemoryBusy(false); }
  };

  return <div className="split">
    <Panel title="CPU 微基准" detail="比较单线程与多线程的整数运算速度。">
      <p className="muted">每个线程执行相同次数的整数运算，结果以每秒百万次迭代（Mops/s）表示，适合在同一台电脑上前后对比。</p>
      <div className="row lab-actions">
        <button className="button primary" disabled={benchBusy || memoryBusy} onClick={() => void runBenchmark()}>
          {benchBusy ? <LoaderCircle size={14} className="spin"/> : <Gauge size={14}/>} {benchBusy ? '正在测量…' : '运行 CPU 微基准'}
        </button>
        <span className="muted">短时占用 CPU，约 1–3 秒，不写文件。</span>
      </div>
      <Status error={benchError}/>
      {benchmark && <>
        <div className="lab-metrics">
          <div className="lab-metric"><span>单核</span><b>{benchmark.single_mops.toFixed(1)}</b><small>Mops/s · {benchmark.single_ms.toFixed(0)} ms</small></div>
          <div className="lab-metric"><span>全部逻辑线程</span><b>{benchmark.multi_mops.toFixed(1)}</b><small>Mops/s · {benchmark.multi_ms.toFixed(0)} ms</small></div>
          <div className="lab-metric"><span>多核加速比</span><b>×{benchmark.scaling.toFixed(2)}</b><small>{benchmark.threads} 线程 · 每线程 {(benchmark.iterations / 1_000_000).toFixed(0)} M 次迭代</small></div>
        </div>
        <p className="lab-tip"><CircleAlert/>加速比越接近线程数越理想；后台程序、节能模式、虚拟化或温度墙都会降低结果。这是合成负载，不等同于 Cinebench / CPU-Z 的官方分数。</p>
      </>}
    </Panel>

    <Panel title="内存快速自检与带宽" detail="校验写入与回读结果，测量顺序拷贝带宽。">
      <div className="lab-control">
        <span>测试容量</span>
        <div className="lab-segmented" role="group" aria-label="内存测试容量">
          {MEMORY_SIZES.map(size => <button key={size} className={memorySize === size ? 'active' : ''} disabled={benchBusy || memoryBusy} aria-pressed={memorySize === size} onClick={() => setMemorySize(size)}>{size} MiB</button>)}
        </div>
      </div>
      <p className="muted">依次写入并回读 <code>0x55</code>、<code>0xAA</code>、<code>0xFFFF0000</code> 和与地址相关的四种模式，统计不一致数量；随后用独立 64 MiB 源/目的缓冲区做三次顺序拷贝，取最快一次计算带宽。</p>
      <div className="row lab-actions">
        <button className="button primary" disabled={benchBusy || memoryBusy} onClick={() => void runMemory()}>
          {memoryBusy ? <LoaderCircle size={14} className="spin"/> : <MemoryStick size={14}/>} {memoryBusy ? '正在校验内存…' : '开始内存快检'}
        </button>
        <span className="muted">约 0.5–2 秒，仅进程内临时内存，退出立即释放。</span>
      </div>
      <Status error={memoryError}/>
      {memory && <>
        <div className="lab-metrics">
          <div className="lab-metric"><span>校验结果</span><b className={memory.passed ? 'lab-ok' : 'lab-bad'}>{memory.passed ? '通过' : '异常'}</b><small>{memory.errors} 个不一致 · {memory.passes} 轮模式</small></div>
          <div className="lab-metric"><span>自检耗时</span><b>{memory.test_ms.toFixed(0)}</b><small>ms · 覆盖 {memory.size_mb} MiB</small></div>
          <div className="lab-metric"><span>顺序拷贝带宽</span><b>{memory.bandwidth_gbs.toFixed(1)}</b><small>GB/s（读写合计）· 64 MiB 取最快</small></div>
        </div>
        <p className="lab-tip"><TriangleAlert/>短时校验只能发现部分读写错误。拷贝带宽会受缓存和后台负载影响，结果仅供本机对比。</p>
      </>}
    </Panel>
  </div>;
}

/* --------------------------------- stress -------------------------------- */

function StressTab({ overview, profile }: { overview?: Overview; profile?: HardwareProfile }) {
  const [duration, setDuration] = useState(15);
  const [load, setLoad] = useState<'all' | 'single'>('single');
  const [stress, setStress] = useState<StressStatus>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [gpuDuration, setGpuDuration] = useState(15);
  const [gpuOpen, setGpuOpen] = useState(false);
  const tempQuery = useCpuSensors();
  const running = stress?.running === true;
  const gpu = physicalGpu(profile);
  const activeRun = useRef<number | null>(null);
  const mounted = useRef(false);

  useEffect(() => {
    const id = stress?.started_at;
    if (!running || id == null) return;
    let cancelled = false;
    let timer: number;
    const poll = async () => {
      try {
        const next = await api('stress_status');
        if (cancelled || activeRun.current !== id) return;
        setError('');
        if (next.started_at !== id || !next.running) {
          activeRun.current = null;
          setStress(next.started_at === id ? next : undefined);
          return;
        }
        setStress(next);
      } catch (pollError) {
        if (cancelled || activeRun.current !== id) return;
        setError(message(pollError));
      }
      timer = window.setTimeout(poll, 500);
    };
    timer = window.setTimeout(poll, 500);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [running, stress?.started_at]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (activeRun.current !== null) void api('stress_stop', {started_at:activeRun.current}).catch(() => undefined);
    };
  }, []);

  const startStress = async () => {
    setBusy(true); setError('');
    try {
      const run = await api('stress_start', { duration_secs:duration, workers:load === 'single' ? 1 : undefined, confirmed:true });
      if (!mounted.current) {
        await api('stress_stop', {started_at:run.started_at});
        return;
      }
      activeRun.current = run.started_at;
      setStress(run);
    }
    catch (startError) { setError(message(startError)); }
    finally { setBusy(false); }
  };
  const stopStress = async () => {
    if (!stress || busy) return;
    setBusy(true);
    try {
      const next = await api('stress_stop', {started_at:stress.started_at});
      if (activeRun.current !== stress.started_at) return;
      activeRun.current = null;
      setError('');
      setStress(next.started_at === stress.started_at ? next : undefined);
    }
    catch (stopError) { setError(message(stopError)); }
    finally { setBusy(false); }
  };

  const progress = stress?.duration_ms ? Math.min(100, stress.elapsed_ms / stress.duration_ms * 100) : 0;
  const hottest = tempQuery.data?.status === 'ok' && tempQuery.data.readings.length
    ? tempQuery.data.readings.reduce((highest, reading) => reading.celsius > highest.celsius ? reading : highest)
    : null;
  const temperatureLine = tempQuery.busy
    ? '正在读取 CPU 温度传感器…'
    : hottest ? `CPU 温度 ${hottest.celsius} °C（${hottest.name || hottest.cpu}）`
      : tempQuery.data ? cpuStatus[tempQuery.data.status]
        : '尚未读取 CPU 温度（按需读取，不影响压测）';
  const threads = stress?.logical_cpus ?? overview?.sample?.threads;
  const workerCount = load === 'all' ? threads && Math.min(threads, 64) : 1;

  return <div className="split">
    <Panel title="CPU 烤机" detail="限时施加 CPU 负载，观察散热和频率变化。">
      <div className="lab-control">
        <span>时长</span>
        <div className="lab-segmented" role="group" aria-label="压测时长">
          {[15, 30, 60, 120].map(seconds => <button key={seconds} className={duration === seconds ? 'active' : ''} disabled={busy || running} aria-pressed={duration === seconds} onClick={() => setDuration(seconds)}>{seconds} 秒</button>)}
        </div>
      </div>
      <div className="lab-control">
        <span>负载</span>
        <div className="lab-segmented" role="group" aria-label="压测负载">
          <button className={load === 'all' ? 'active' : ''} disabled={busy || running} aria-pressed={load === 'all'} onClick={() => setLoad('all')}>全部逻辑线程</button>
          <button className={load === 'single' ? 'active' : ''} disabled={busy || running} aria-pressed={load === 'single'} onClick={() => setLoad('single')}>单线程</button>
        </div>
      </div>
      <p className="lab-tip"><TriangleAlert/>压测会让 CPU 持续高负载并显著升温、增加功耗。请保持散热正常并接好电源；笔记本或散热较弱的机器建议从 15–30 秒开始。达到时长会自动停止，也可随时手动停止；切换标签、离开此页或最小化窗口会停止测试。</p>
      <div className="row lab-actions">
        {running
          ? <button className="button primary" disabled={busy} onClick={() => void stopStress()}><Square size={13}/>停止压测</button>
          : <Confirm trigger="开始 CPU 压测" title="开始 CPU 压测" description={`将使用${load === 'all' ? `全部约 ${workerCount ?? '?'} 个逻辑线程` : ' 1 个线程'}持续纯整数负载 ${duration} 秒。期间 CPU 温度与功耗会上升，可随时点击「停止压测」。`} disabled={busy || running} run={() => void startStress()}/>}
        <button className="button secondary" disabled={tempQuery.busy} onClick={() => void tempQuery.run()}>
          {tempQuery.busy ? <LoaderCircle size={14} className="spin"/> : <Activity size={14}/>} 读取 CPU 温度
        </button>
      </div>
      {error && <Status error={error}/>}
      {stress && stress.duration_ms > 0 && <div className="lab-progress-wrap">
        <div className="lab-progress" role="progressbar" aria-valuemin={0} aria-valuemax={Math.round(stress.duration_ms / 1000)} aria-valuenow={Math.round(stress.elapsed_ms / 1000)}><i style={{ width: `${progress}%` }}/></div>
        <div className="lab-progress-meta"><span>{stress.running ? `正在压测 · ${stress.workers} 个线程` : stress.stop_requested ? '压测已停止' : '压测完成'}</span><b>{Math.round(stress.elapsed_ms / 1000)} / {Math.round(stress.duration_ms / 1000)} 秒</b></div>
      </div>}
      <div className="lab-metrics">
        <div className="lab-metric"><span>实时 CPU 使用率</span><b>{percent(overview?.sample?.cpu)}</b><small>来自 CyberGame 实时监控</small></div>
        <div className="lab-metric"><span>当前频率</span><b>{overview?.sample?.mhz ? `${overview.sample.mhz} MHz` : '—'}</b><small>系统采样</small></div>
        <div className="lab-metric"><span>压测线程</span><b>{orDash(stress?.running ? stress.workers : workerCount)}</b><small>逻辑处理器 {orDash(overview?.sample?.threads ?? threads)}</small></div>
      </div>
      <p className="lab-tip"><Activity/><span>{temperatureLine}。如出现蓝屏、死机、异味或温度持续逼近 CPU 上限，请立即停止并检查散热；中心处理器温度读数依赖 LibreHardwareMonitor / Open Hardware Monitor 提供 WMI 传感器。</span></p>
    </Panel>

    <Panel title="显卡 WebGL 压测" detail="用 WebView2 渲染场景并统计平均帧率。实际运行的显卡由系统决定。">
      <div className="lab-control">
        <span>时长</span>
        <div className="lab-segmented" role="group" aria-label="显卡压测时长">
          {[15, 30, 60].map(seconds => <button key={seconds} className={gpuDuration === seconds ? 'active' : ''} aria-pressed={gpuDuration === seconds} onClick={() => setGpuDuration(seconds)}>{seconds} 秒</button>)}
        </div>
      </div>
      <p className="muted">观察渲染过程中是否掉帧或花屏。到达设定时长会自动结束，退出画面可提前停止。</p>
      <div className="row lab-actions">
        <Confirm trigger="打开显卡压测" title="开始显卡压测" description={"将连续渲染 " + gpuDuration + " 秒，功耗与温度可能上升。按 Esc 可提前停止。"} disabled={busy || running} run={() => setGpuOpen(true)}/>
        <span className="muted">{gpu?.name ? `${gpu.name}${gpu.current_refresh ? ` · 适配器报告 ${gpu.current_refresh} Hz` : ''}` : '读取硬件档案后显示显卡型号'}</span>
      </div>
      <p className="lab-tip"><ShieldAlert/>渲染负载会增加功耗和温度。请确保散热正常，建议先试 15 秒。短测结果无法验证长期稳定性。</p>
      <div className="lab-metrics">
        <div className="lab-metric"><span>退出测试</span><b>Esc</b><small>退出渲染画面即停止负载</small></div>
        <div className="lab-metric"><span>监控联动</span><b>{percent(overview?.sample?.cpu)}</b><small>压测期间仍可看实时 CPU 使用率 / 频率</small></div>
      </div>
      {gpuOpen && <GpuStressOverlay durationSecs={gpuDuration} onClose={() => setGpuOpen(false)}/>}
    </Panel>
  </div>;
}

/* --------------------------------- display -------------------------------- */

function DisplayTab({ profile }: { profile?: HardwareProfile }) {
  const [screenMode, setScreenMode] = useState<'pixels' | 'motion' | null>(null);
  const gpu = physicalGpu(profile);
  const refreshHz = gpu?.current_refresh ?? null;
  return <>
    <div className="split">
      <Panel title="屏幕参数" detail="当前窗口与 Windows 报告的显示模式。">
        <div className="lab-metrics">
          <div className="lab-metric"><span>当前窗口（CSS px）</span><b>{window.innerWidth} × {window.innerHeight}</b><small>设备像素比 {window.devicePixelRatio}×</small></div>
          <div className="lab-metric"><span>屏幕分辨率（CSS px）</span><b>{screen.width} × {screen.height}</b><small>{screen.colorDepth}-bit 色深</small></div>
          <div className="lab-metric"><span>适配器报告刷新率</span><b>{refreshHz ? `${refreshHz} Hz` : '—'}</b><small>{gpu?.name ?? '请先读取硬件档案'}</small></div>
        </div>
        {profile?.gpus.length ? <Table head={['适配器', '适配器报告当前模式', '驱动']}>
          {profile.gpus.map((item, index) => <tr key={`${item.name ?? 'gpu'}-${index}`}>
            <td>{orDash(item.name)}{isVirtualAdapter(item.name) && <small>虚拟 / 远程显示适配器</small>}</td>
            <td>{item.current_width && item.current_height ? `${item.current_width} × ${item.current_height}${item.current_refresh ? ` @ ${item.current_refresh} Hz` : ''}` : '—'}</td>
            <td>{orDash(item.driver_version)}</td>
          </tr>)}
        </Table> : <p className="lab-tip"><CircleAlert/>硬件档案尚未读取；仍可直接做坏点与刷新率测试。读取档案后会在这里显示每块适配器报告的分辨率与刷新率。</p>}
        <p className="lab-tip"><Monitor/>WMI 对多显示器、虚拟显示适配器或部分 NVIDIA 驱动的当前刷新率可能报告不准确（以显示设置里的数值为准）；判断真实观感请用下方运动测试观察帧间隔与飞碟移动的平滑度。</p>
      </Panel>

      <Panel title="坏点 / 色彩 / 渐变巡检" detail="10 张全窗口测试图，逐项翻页。">
        <ul className="lab-check-list">
          <li><b>纯黑 / 纯白</b><span>坏点、亮点、背光漏光、灰尘污渍</span></li>
          <li><b>红 / 绿 / 蓝</b><span>子像素缺失与偏色</span></li>
          <li><b>中灰 + 灰阶渐变</b><span>对比度、暗角、色带断层</span></li>
          <li><b>彩色渐变</b><span>色阶过渡与色彩断层</span></li>
          <li><b>棋盘格 + 1px 网格</b><span>锐度、摩尔纹、缩放模糊</span></li>
          <li><b>操作</b><span>点击或空格 / → 下一张，← 上一张，Esc 退出；可点「全屏」</span></li>
        </ul>
        <div className="row lab-actions">
          <button className="button primary" onClick={() => setScreenMode('pixels')}><Monitor size={14}/>开始屏幕巡检</button>
        </div>
        <p className="lab-tip"><CircleAlert/>覆盖层会占满整个应用窗口；「全屏」使用 WebView2 的全屏 API，若系统或窗口策略不允许则仍在应用窗口内测试，不影响检测。检测坏点时请把窗口移到目标显示器并保持正面视线。</p>
      </Panel>

      <Panel title="刷新率 / 运动测试" detail="观察水平运动的飞碟，查看帧率与平均帧间隔。">
        <p className="muted">运动块以恒定像素速度左右往返，画面下方有等距刻度帮助观察卡顿和撕裂。测试会连续运行直到你退出（Esc）。</p>
        <div className="lab-metrics">
          <div className="lab-metric"><span>适配器报告</span><b>{refreshHz ? `${refreshHz} Hz` : '—'}</b><small>{gpu?.name ?? '读取硬件档案后显示'}</small></div>
          <div className="lab-metric"><span>测量对象</span><b>呈现帧率</b><small>当前 WebView2 的 requestAnimationFrame 节拍</small></div>
        </div>
        <div className="row lab-actions">
          <button className="button primary" onClick={() => setScreenMode('motion')}><RefreshCw size={14}/>开始运动测试</button>
        </div>
        <p className="lab-tip"><ShieldAlert/>保持 CyberGame 在前台且不要最小化，否则 WebView2/Windows 可能把呈现帧率限制到 60 Hz 或更低。测得的 FPS 接近屏幕刷新率且帧间隔稳定，说明渲染节奏正常；如帧率减半，检查是否开启了省电模式、垂直同步或窗口被其他程序遮挡。</p>
      </Panel>
    </div>
    {screenMode && <ScreenTestOverlay mode={screenMode} refreshHz={refreshHz} onClose={() => setScreenMode(null)}/>}
  </>;
}

/* --------------------------------- input ---------------------------------- */

function PeripheralTab() {
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [mouseOpen, setMouseOpen] = useState(false);
  return <>
    <div className="split">
      <Panel title="键盘测试" detail="逐键点亮，检查按键是否触发、是否连击或失灵。">
        <p className="muted">打开后覆盖层会显示完整主键盘区、功能键 F1–F12、导航区与方向键。按下一个键，它会在虚拟键盘上亮起并计入「已测试」；松开即熄灭，可点重置重新开始。</p>
        <div className="row lab-actions"><button className="button primary" onClick={() => setKeyboardOpen(true)}><Keyboard size={14}/>开始键盘测试</button></div>
        <p className="lab-tip"><TriangleAlert/>测试仅捕获 CyberGame 窗口中的按键：按 Shift + Esc 退出。Win、Alt+Tab、Ctrl+Alt+Del 等系统级组合仍可能被 Windows 接管；部分多媒体键与虚拟小键盘可能无法被 WebView2 上报。</p>
      </Panel>
      <Panel title="鼠标测试" detail="画轨迹、统计左中右键、滚轮与左键间隔。">
        <p className="muted">在黑色测试窗格内移动鼠标查看轨迹；点左键、中键、右键计数并高亮；滚动滚轮统计上下格数；双击会单独计数。左键会显示最近两次按下间隔，帮助发现异常连点或抖动。</p>
        <div className="row lab-actions"><button className="button primary" onClick={() => setMouseOpen(true)}><MousePointer2 size={14}/>开始鼠标测试</button></div>
        <p className="lab-tip"><TriangleAlert/>只在 CyberGame 窗口的测试区内有效，不能测量系统全局鼠标回报率（Hz）或驱动级 DPI；这些需要原版 MouseTester / 专用回报率工具。指针移动轨迹和按键计数不会写入磁盘或上传。</p>
      </Panel>
    </div>
    {keyboardOpen && <KeyboardTestOverlay onClose={() => setKeyboardOpen(false)}/>}
    {mouseOpen && <MouseTestOverlay onClose={() => setMouseOpen(false)}/>}
  </>;
}
