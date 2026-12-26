import { useEffect, useLayoutEffect, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import {
  Activity, Bell, Boxes, Brush, CircleHelp, Cpu, FlaskConical, Gamepad2, Gauge, History as HistoryIcon, LayoutDashboard,
  Copy, ListStart, Minus, RotateCcw, Settings2, SlidersHorizontal, Square, Wrench, X,
} from 'lucide-react';
import wordmark from './assets/cybergame-wordmark.png';
import { api, message, percent, stamp, type RecommendationPage, type RetentionApproval, type Settings } from './api';
import { HardwareLab } from './HardwareLab';
import { Dashboard } from './Dashboard';
import { useDiagnosticRun } from './DiagnosticRun';
import { Cleaner, Diagnostics, Gaming, Hardware, History, Optimization, Preferences, Processes, Recovery, Software, Startup, Toolbox } from './Pages';
import { MotionEnabled, Status, WindowActivity, useQuery } from './ui';
import type { TrendPoint } from './trend-points';
import { ActiveSkin, activeTheme } from './themes';
import './App.css';
import './themes/retro.css';

const navigation = [
  {id:'dashboard', label:'总览', icon:LayoutDashboard, group:'工作台'},
  {id:'diagnostics', label:'性能诊断', icon:Gauge, group:'工作台'},
  {id:'optimization', label:'智能优化', icon:SlidersHorizontal, group:'工作台'},
  {id:'cleaner', label:'垃圾清理', icon:Brush, group:'系统管理'},
  {id:'startup', label:'启动项管理', icon:ListStart, group:'系统管理'},
  {id:'processes', label:'进程管理', icon:Activity, group:'系统管理'},
  {id:'hardware', label:'硬件监控', icon:Cpu, group:'系统管理'},
  {id:'software', label:'软件管理', icon:Boxes, group:'系统管理'},
  {id:'gaming', label:'游戏优化', icon:Gamepad2, group:'工具与记录'},
  {id:'toolbox', label:'系统工具箱', icon:Wrench, group:'工具与记录'},
  {id:'history', label:'优化历史', icon:HistoryIcon, group:'工具与记录'},
  {id:'recovery', label:'恢复中心', icon:RotateCcw, group:'工具与记录'},
  {id:'settings', label:'设置', icon:Settings2, group:'工具与记录'},
] as const;
type Page = typeof navigation[number]['id'] | 'lab';
const groups = [...new Set(navigation.map(item => item.group))];
const loadOverview = () => api('overview');
const overviewDelay = (overview: Awaited<ReturnType<typeof loadOverview>> | undefined, interval: number) =>
  overview && (overview.warmingUp || overview.sample?.cpu == null) ? Math.min(250, interval) : interval;
const loadSettings = () => api('settings');
const loadProcesses = () => api('processes');

function WindowControls() {
  const [maximized, setMaximized] = useState(false);
  const [error, setError] = useState('');
  const appWindow = getCurrentWindow();
  useEffect(() => {
    const current = getCurrentWindow();
    let disposed = false;
    const sync = async () => {
      const value = await current.isMaximized();
      if (!disposed) setMaximized(value);
    };
    const onResize = () => void sync().catch(e => setError(message(e)));
    const subscription = current.onResized(onResize);
    void subscription.then(onResize).catch(e => setError(message(e)));
    return () => {
      disposed = true;
      void subscription.then(stop => stop()).catch(() => undefined);
    };
  }, []);
  function run(action: Promise<void>) {
    setError('');
    void action.catch(e => setError(message(e)));
  }
  const resize = maximized ? '还原' : '最大化';
  return <div className="titlebar-actions">
    <button onClick={() => run(appWindow.minimize())} title="最小化" aria-label="最小化"><Minus size={15}/></button>
    <button onClick={() => run(appWindow.toggleMaximize())} title={resize} aria-label={resize}>{maximized ? <Copy size={13}/> : <Square size={13}/>}</button>
    <button className="titlebar-close" onClick={() => run(appWindow.close())} title="关闭窗口" aria-label="关闭窗口"><X size={16}/></button>
    {error && <div className="notifications" role="alert">窗口操作失败，{error}</div>}
  </div>;
}

export default function App() {
  const [page, setPage] = useState<Page>('dashboard');
  const [processSort, setProcessSort] = useState<'cpu' | 'memory'>('cpu');
  const [points, setPoints] = useState<TrendPoint[]>([]);
  const diagnosis = useDiagnosticRun();
  const [selectedReport, setSelectedReport] = useState<number>();
  const [notifications, setNotifications] = useState(false);
  const [clock, setClock] = useState(Date.now());
  const [windowActive, setWindowActive] = useState(true);
  const [reducedMotion, setReducedMotion] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
  const [systemLight, setSystemLight] = useState(() => matchMedia('(prefers-color-scheme: light)').matches);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const settings = useQuery(loadSettings);
  const settingsData = settings.data;
  const waitingForSettings = !settingsData && !settings.error;
  const motion = settingsData?.animations === true && !reducedMotion;
  const interval = settingsData?.interval ?? 1000;
  const paused = settingsData?.paused ?? false;
  const skin = settingsData?.appearance.skin ?? 'glass';
  const theme = settingsData && activeTheme(settingsData);
  const light = theme === 'light' || (theme === 'system' && systemLight);
  const overview = useQuery(loadOverview, windowActive, paused ? 0 : interval, overviewDelay);
  const procs = useQuery(loadProcesses, windowActive && page === 'dashboard', paused ? 0 : 4000);
  const sample = overview.data?.sample;
  const section = page === 'lab' ? 'hardware' : page;
  const activeNav = page === 'lab' ? {label:'硬件实验台', icon:FlaskConical} : navigation.find(item => item.id === page)!;
  const version = overview.data?.host.version;
  const notices = overview.data?.notices;
  const diskWarn = settingsData?.notify_disk ? notices?.disk ?? [] : [];
  const resource = !paused && settingsData?.notify_resources && sample && Date.now() - sample.at <= 8000 ? notices : undefined;
  const reading = notices?.temperature;
  const temperature = !paused && settingsData?.notify_temperature && reading && Date.now() - reading.at <= 15000 ? reading : undefined;
  const thermalWarn = temperature && temperature.degrees >= 85 ? temperature : undefined;
  const warning = overview.error || overview.data?.storageWarning;
  const count = diskWarn.length + Number(!!warning) + Number(!!thermalWarn) + Number(resource?.cpu != null) + Number(resource?.memory != null);

  useEffect(() => {
    const media = matchMedia('(prefers-color-scheme: light)');
    const change = (event: MediaQueryListEvent) => setSystemLight(event.matches);
    media.addEventListener('change', change);
    return () => media.removeEventListener('change', change);
  }, []);
  useEffect(() => {
    const media = matchMedia('(prefers-reduced-motion: reduce)');
    const change = () => setReducedMotion(media.matches);
    media.addEventListener('change', change);
    change();
    return () => media.removeEventListener('change', change);
  }, []);
  useLayoutEffect(() => {
    if (waitingForSettings) return;
    if (skin === 'glass') delete document.documentElement.dataset.skin;
    else document.documentElement.dataset.skin = skin;
    document.documentElement.dataset.theme = light ? 'light' : 'dark';
    document.documentElement.dataset.animations = String(motion);
  }, [waitingForSettings, light, motion, skin]);
  useEffect(() => {
    if (!sample) return;
    setPoints(prev => {
      const last = prev.at(-1);
      // Resuming can return the frozen sample several times before the next tick.
      if (last?.at === sample.at) {
        return paused && !last.gapAfter ? [...prev.slice(0, -1), {...last, gapAfter:true}] : prev;
      }
      return [
        ...prev.filter(point => point.at >= sample.at - 120_000).slice(-240),
        {at:sample.at, cpu:sample.cpu, memory:sample.total ? 100 * sample.used / sample.total : null,
          maxGapMs:interval * 2.5, gapAfter:paused, period:sample.sampling_period,
          gap_before:last !== undefined && last.period !== sample.sampling_period},
      ];
    });
  }, [sample, interval, paused]);
  useEffect(() => {
    let disposed = false;
    let revision = 0;
    const subscription = listen<boolean>('monitor-window-active', ({payload}) => {
      revision++;
      if (!disposed) setWindowActive(payload);
    });
    void subscription.then(async () => {
      if (disposed) return;
      const before = revision;
      const active = await api('window_active');
      if (!disposed && before === revision) setWindowActive(active);
    }).catch(() => {});
    return () => {
      disposed = true;
      void subscription.then(unlisten => unlisten()).catch(() => {});
    };
  }, []);
  useEffect(() => {
    if (!windowActive) return;
    setClock(Date.now());
    const timer = setInterval(() => setClock(Date.now()), 5000);
    return () => clearInterval(timer);
  }, [windowActive]);

  const go = (target: Page, autostart = false, sort: 'cpu' | 'memory' = 'cpu') => {
    if (target === 'processes') setProcessSort(sort);
    if (target === 'diagnostics' && autostart && !diagnosis.busy) void diagnosis.start();
    setSelectedReport(undefined);
    setPage(target);
    setNotifications(false);
  };
  const openRecommendation = (destination: RecommendationPage) => {
    if (destination === 'memory_processes') go('processes', false, 'memory');
    else go(destination);
  };
  const save = async (value: Settings, approval?: RetentionApproval) => {
    setSaving(true); setSaveError('');
    try { settings.setData(await api('save_settings', {value,...approval})); }
    catch (error) { setSaveError(message(error)); }
    finally { setSaving(false); }
  };
  const toggle = () => { if (settingsData && !saving) void save({...settingsData, paused:!paused}); };

  // Keep the native background until the dashboard can render with its saved theme.
  if (waitingForSettings) return null;

  const content = {
    dashboard: <Dashboard refresh={overview.run} overview={overview.data} procs={procs.data} points={points} light={light} paused={paused} toggle={toggle} diagnosing={diagnosis.busy} diagnose={() => go('diagnostics',true)} processPage={() => go('processes')}
      openHistory={() => go('history')} openReport={at => { go('history'); setSelectedReport(at); }} openRecommendation={openRecommendation}/>,
    diagnostics: <Diagnostics run={diagnosis} open={openRecommendation}/>,
    optimization: <Optimization go={go}/>,
    cleaner: <Cleaner openRecovery={() => go('recovery')}/>,
    startup: <Startup openRecovery={() => go('recovery')}/>,
    processes: <Processes paused={paused} initialSort={processSort}/>,
    hardware: <Hardware overview={overview.data} openLab={() => go('lab')}/>,
    lab: <HardwareLab overview={overview.data} openHardware={() => go('hardware')} openSystemTools={() => go('toolbox')}/>,
    software: <Software/>,
    gaming: <Gaming light={light} recordingEnabled={settingsData?.record_games === true} openSettings={() => go('settings')}/>,
    toolbox: <Toolbox/>,
    history: <History light={light} open={openRecommendation} initialReport={selectedReport}/>,
    recovery: <Recovery openHistory={() => go('history')}/>,
    settings: <Preferences value={settingsData} save={(value,confirmed) => void save(value,confirmed)} busy={settings.busy || saving} error={settings.error || saveError} version={version} temperature={temperature}/>,
  };

  return <div className="shell">
    <aside className="sidebar">
      <button className="brand" aria-label="CyberGame 总览" onClick={() => go('dashboard')}>
        <img className="brand-wordmark" src={wordmark} alt="CyberGame"/>
      </button>
      <nav aria-label="主导航">{groups.map(group => <div className="nav-group" key={group}>
        <div className="nav-label">{group}</div>
        {navigation.filter(item => item.group === group).map(({id, label, icon:Icon}) =>
          <button className={section === id ? 'nav-item active' : 'nav-item'} onClick={() => go(id)} key={id} title={label} aria-label={label} aria-current={section === id ? 'page' : undefined}><Icon size={17}/><span>{label}</span></button>)}
      </div>)}</nav>
      <div className="sidebar-footer"><CircleHelp size={16}/><div>Windows 本地工具<small>版本 {version ?? '读取中'}</small></div></div>
    </aside>
    <main className="main">
      <header className="topbar" data-tauri-drag-region><div className="breadcrumb"><activeNav.icon size={18}/><span>{activeNav.label}</span></div>
        <div className="row top-actions">
          <span className={`live ${paused ? 'paused' : ''}`}><i/>{warning ? '采样提示' : paused ? '监控已暂停' : sample ? '实时监控' : '采样准备中'}</span>
          <button className="icon-button" title="通知" aria-label="通知" aria-expanded={notifications} onClick={() => setNotifications(p => !p)}><Bell size={18}/>{count > 0 && <i/>}</button>
          <button className="icon-button" title="打开设置" aria-label="打开设置" onClick={() => go('settings')}><Settings2 size={18}/></button>
          {isTauri() && <WindowControls/>}
        </div>
        {notifications && <section className="notifications"><div className="row between"><b>本机通知</b><button className="icon-button" aria-label="关闭通知" onClick={() => setNotifications(false)}><X size={16}/></button></div>
          {!count && <p>暂无通知</p>}{warning && <Status error={warning}/>}
          {diskWarn.map(disk => <p key={disk}>{disk} 的剩余空间低于 10%。</p>)}
          {resource?.cpu != null && <p>CPU 已持续高占用，当前 {percent(resource.cpu)}。</p>}
          {resource?.memory != null && <p>内存已持续高占用，当前 {percent(resource.memory)}。</p>}
          {thermalWarn && <p>{thermalWarn.device} GPU 当前 {thermalWarn.degrees} °C，达到提醒阈值。</p>}</section>}
      </header>
      <WindowActivity.Provider value={windowActive}>
        <div className="workspace" key={page}>
          {page !== 'settings' && <Status error={warning || saveError}/>}
          <ActiveSkin.Provider value={skin}>
            <MotionEnabled.Provider value={motion}>{content[page]}</MotionEnabled.Provider>
          </ActiveSkin.Provider>
        </div>
      </WindowActivity.Provider>
      <footer className="footer"><span><i/> 本机 · {paused ? '暂停采样' : '监控服务'}</span><span>{sample ? `最近采样 ${stamp(sample.at).split(' ').at(-1)}` : '等待首个样本'}</span><time>{stamp(clock)}</time></footer>
    </main>
  </div>;
}
