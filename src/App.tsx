import { useEffect, useLayoutEffect, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import {
  Activity, Bell, Boxes, Brush, Check, Copy, Cpu, FlaskConical, Gamepad2, Gauge, History as HistoryIcon, LayoutDashboard,
  ListStart, Minus, Palette, RotateCcw, Settings2, SlidersHorizontal, Sparkles, Square, Wrench, X,
} from 'lucide-react';
import wordmark from './assets/cybergame-wordmark.png';
import { api, message, percent, stamp, type RecommendationPage, type RetentionApproval, type Settings } from './api';
import { Dashboard } from './Dashboard';
import { Cleaner, Diagnostics, Gaming, Hardware, History, Optimization, Preferences, Processes, Recovery, Software, Startup, Toolbox } from './Pages';
import { HardwareLab } from './HardwareLab';
import { MotionEnabled, Status, ThemeSkin, WindowActivity, useQuery } from './ui';
import type { TrendPoint } from './trend-points';
import { isSkin, skins, type Skin } from './themes';
import './App.css';
import './themes.css';
import './themes-aurora.css';
import './themes-cobalt.css';
import './brands.css';
import './themes-glass-ios.css';

const navigation = [
  {id:'dashboard', label:'总览', en:'OVERVIEW', icon:LayoutDashboard, group:'工作台'},
  {id:'diagnostics', label:'性能诊断', en:'DIAGNOSTICS', icon:Gauge, group:'工作台'},
  {id:'optimization', label:'智能优化', en:'OPTIMIZE', icon:SlidersHorizontal, group:'工作台'},
  {id:'cleaner', label:'垃圾清理', en:'CLEANER', icon:Brush, group:'系统管理'},
  {id:'startup', label:'启动项管理', en:'STARTUP', icon:ListStart, group:'系统管理'},
  {id:'processes', label:'进程管理', en:'PROCESSES', icon:Activity, group:'系统管理'},
  {id:'hardware', label:'硬件监控', en:'HARDWARE', icon:Cpu, group:'系统管理'},
  {id:'software', label:'软件管理', en:'SOFTWARE', icon:Boxes, group:'系统管理'},
  {id:'gaming', label:'游戏优化', en:'GAMING', icon:Gamepad2, group:'工具与记录'},
  {id:'lab', label:'硬件实验台', en:'HARDWARE LAB', icon:FlaskConical, group:'工具与记录'},
  {id:'toolbox', label:'系统工具箱', en:'TOOLBOX', icon:Wrench, group:'工具与记录'},
  {id:'history', label:'优化历史', en:'HISTORY', icon:HistoryIcon, group:'工具与记录'},
  {id:'recovery', label:'恢复中心', en:'RECOVERY', icon:RotateCcw, group:'工具与记录'},
  {id:'settings', label:'设置', en:'SETTINGS', icon:Settings2, group:'工具与记录'},
] as const;
type Page = typeof navigation[number]['id'];
const groups = [...new Set(navigation.map(item => item.group))];
const groupEnglish: Record<string, string> = { '工作台':'WORKSPACE', '系统管理':'SYSTEM', '工具与记录':'TOOLS' };
const loadOverview = () => api('overview');
const overviewDelay = (overview: Awaited<ReturnType<typeof loadOverview>> | undefined, interval: number) =>
  overview && (overview.warmingUp || overview.sample?.cpu == null) ? Math.min(250, interval) : interval;
const loadSettings = () => api('settings');
const loadProcesses = () => api('processes');
const storedSkinKey = 'cybergame.skin';
const loadStoredSkin = (): Skin => {
  try {
    const value = localStorage.getItem(storedSkinKey);
    return isSkin(value) ? value : 'manga';
  } catch { return 'manga'; }
};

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
  const [diagnose, setDiagnose] = useState(false);
  const [selectedReport, setSelectedReport] = useState<number>();
  const [notifications, setNotifications] = useState(false);
  const [themeMenu, setThemeMenu] = useState(false);
  const [clock, setClock] = useState(Date.now());
  const [windowActive, setWindowActive] = useState(true);
  const [reducedMotion, setReducedMotion] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
  const [systemLight, setSystemLight] = useState(() => matchMedia('(prefers-color-scheme: light)').matches);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const settings = useQuery(loadSettings);
  const settingsData = settings.data;
  const waitingForSettings = !settingsData && !settings.error;
  const skin: Skin = isSkin(settingsData?.skin) ? settingsData.skin : loadStoredSkin();
  const activeSkin = skins.find(item => item.id === skin) ?? skins[0];
  const motion = settingsData?.animations === true && !reducedMotion;
  const interval = settingsData?.interval ?? 1000;
  const paused = settingsData?.paused ?? false;
  const light = settingsData?.theme === 'light' || (settingsData?.theme === 'system' && systemLight);
  const overview = useQuery(loadOverview, windowActive, paused ? 0 : interval, overviewDelay);
  const procs = useQuery(loadProcesses, windowActive && page === 'dashboard', paused ? 0 : 4000);
  const sample = overview.data?.sample;
  const activeNav = navigation.find(item => item.id === page)!;
  const version = overview.data?.host.version;
  const notices = overview.data?.notices;
  const diskWarn = settingsData?.notify_disk ? notices?.disk ?? [] : [];
  const resource = !paused && settingsData?.notify_resources && sample && Date.now() - sample.at <= 8000 ? notices : undefined;
  const reading = notices?.temperature;
  const temperature = !paused && settingsData?.notify_temperature && reading && Date.now() - reading.at <= 15000 ? reading : undefined;
  const thermalWarn = temperature && temperature.degrees >= 85 ? temperature : undefined;
  const warning = overview.error || overview.data?.storageWarning;
  const count = diskWarn.length + Number(!!warning) + Number(!!thermalWarn) + Number(resource?.cpu != null) + Number(resource?.memory != null);
  const clockParts = stamp(clock).split(' ');
  const clockDate = clockParts[0] ?? '';
  const clockTime = (clockParts[1] ?? '').slice(0, 5);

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
    const root = document.documentElement;
    root.dataset.theme = light ? 'light' : 'dark';
    root.dataset.skin = skin;
    root.dataset.animations = String(motion);
    try { localStorage.setItem(storedSkinKey, skin); } catch { /* 界面仍可正常切换 */ }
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
    setDiagnose(autostart);
    setSelectedReport(undefined);
    setPage(target);
    setNotifications(false);
    setThemeMenu(false);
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
  const setSkin = (next: Skin) => {
    setThemeMenu(false);
    if (settingsData && !saving && settingsData.skin !== next) void save({...settingsData, skin: next});
  };
  const setThemeMode = (theme: Settings['theme']) => {
    if (settingsData && !saving && settingsData.theme !== theme) void save({...settingsData, theme});
  };

  // Keep the native background until the dashboard can render with its saved theme.
  if (waitingForSettings) return null;

  const content = {
    dashboard: <Dashboard refresh={overview.run} overview={overview.data} procs={procs.data} points={points} light={light} paused={paused} toggle={toggle} diagnose={() => go('diagnostics',true)} processPage={() => go('processes')}
      openHistory={() => go('history')} openReport={at => { go('history'); setSelectedReport(at); }}/>,
    diagnostics: <Diagnostics autostart={diagnose} open={openRecommendation}/>,
    optimization: <Optimization go={go}/>,
    cleaner: <Cleaner openRecovery={() => go('recovery')}/>,
    startup: <Startup openRecovery={() => go('recovery')}/>,
    processes: <Processes paused={paused} initialSort={processSort}/>,
    hardware: <Hardware overview={overview.data}/>,
    software: <Software/>,
    gaming: <Gaming light={light} recordingEnabled={settingsData?.record_games === true} openSettings={() => go('settings')}/>,
    lab: <HardwareLab overview={overview.data} openHardware={() => go('hardware')} openSystemTools={() => go('toolbox')}/>,
    toolbox: <Toolbox/>,
    history: <History light={light} open={openRecommendation} initialReport={selectedReport}/>,
    recovery: <Recovery openHistory={() => go('history')}/>,
    settings: <Preferences value={settingsData} save={(value,confirmed) => void save(value,confirmed)} busy={settings.busy || saving} error={settings.error || saveError} version={version} temperature={temperature}/>,
  };
  const statusText = warning ? '采样提示' : paused ? '监控已暂停' : sample ? '实时监控中' : '采样准备中';

  return <div className="shell">
    <aside className="sidebar">
      <button className="brand" aria-label="CyberGame 总览" onClick={() => go('dashboard')}>
        <span className="brand-name" aria-hidden="true"><span className="brand-word brand-word-cyber">Cyber</span><span className="brand-word brand-word-game">Game</span></span>
        <img className="brand-wordmark" src={wordmark} alt="CyberGame"/>
      </button>
      <div className="brand-sub" aria-hidden="true"><Sparkles size={11}/>LOCAL PERFORMANCE CLUB<i/>EST. 2026</div>
      <nav aria-label="主导航">{groups.map(group => <div className="nav-group" key={group}>
        <div className="nav-label"><Sparkles size={10} aria-hidden="true"/><span>{group}</span><small>{groupEnglish[group] ?? ''}</small></div>
        {navigation.filter(item => item.group === group).map(({id, en, label, icon:Icon}) =>
          <button className={page === id ? 'nav-item active' : 'nav-item'} onClick={() => go(id)} key={id} title={`${label} · ${en}`} aria-label={label} aria-current={page === id ? 'page' : undefined}><Icon size={16}/><span>{label}</span></button>)}
      </div>)}</nav>
      <div className="sidebar-footer">
        <div className="side-label">Windows 本地工具<small>NO CLOUD · JUST LOCAL</small></div>
        <div className="version-sticker"><span>VER.</span>{version ?? '0.2.3'}</div>
      </div>
    </aside>
    <main className="main">
      <header className="topbar" data-tauri-drag-region>
        <div className="breadcrumb">
          <span className="crumb-tag"><activeNav.icon size={15}/><span>{activeNav.label}</span></span>
          <span className="crumb-path"><b>{activeNav.group}</b><i/><span>{activeNav.en}</span><i/><span>LOCAL / {(overview.data?.host.name ?? 'SYSTEM').toUpperCase()}</span></span>
        </div>
        <div className="top-actions">
          <span className={`live ${paused ? 'paused' : ''}`}><i/>{statusText}</span>
          <span className="top-clock"><span className="top-date">{clockDate}</span><strong>{clockTime}</strong></span>
          <button className="icon-button theme-button" title={`切换主题 · 当前：${activeSkin.name}`} aria-label="切换主题" aria-expanded={themeMenu} onClick={() => { setNotifications(false); setThemeMenu(p => !p); }}><Palette size={16}/></button>
          <button className="icon-button" title="通知" aria-label="通知" aria-expanded={notifications} onClick={() => { setThemeMenu(false); setNotifications(p => !p); }}><Bell size={16}/>{count > 0 && <i className="badge-dot"/>}</button>
          <button className="icon-button" title="打开设置" aria-label="打开设置" onClick={() => go('settings')}><Settings2 size={16}/></button>
          {isTauri() && <WindowControls/>}
        </div>
        {notifications && <section className="notifications" aria-label="本机通知">
          <div className="notif-head"><b><Bell size={15}/> 本机通知</b><button className="notif-close" aria-label="关闭通知" onClick={() => setNotifications(false)}><X size={16}/></button></div>
          {!count && <p className="notif-empty">暂无通知，系统正在平稳运行。</p>}
          {warning && <Status error={warning}/>}
          {diskWarn.map(disk => <p key={disk}>{disk} 的剩余空间低于 10%。</p>)}
          {resource?.cpu != null && <p>CPU 已持续高占用，当前 {percent(resource.cpu)}。</p>}
          {resource?.memory != null && <p>内存已持续高占用，当前 {percent(resource.memory)}。</p>}
          {thermalWarn && <p>{thermalWarn.device} GPU 当前 {thermalWarn.degrees} °C，达到提醒阈值。</p>}
        </section>}
        {themeMenu && <section className="theme-menu" aria-label="快速切换主题">
          <div className="notif-head"><b><Palette size={15}/> 快速换肤 · {activeSkin.name}</b><button type="button" className="notif-close" aria-label="关闭主题菜单" onClick={() => setThemeMenu(false)}><X size={16}/></button></div>
          <div className="theme-menu-list" role="radiogroup" aria-label="界面主题">
            {skins.map(item => <button key={item.id} type="button" role="radio" aria-checked={skin === item.id} disabled={!settingsData || saving} className={`theme-menu-item${skin === item.id ? ' active' : ''}`} onClick={() => setSkin(item.id)}>
              <span className={`theme-dot theme-dot-${item.id}`} aria-hidden="true"/>
              <span className="theme-menu-copy"><b>{item.name}</b><small>{item.tagline}</small></span>
              {skin === item.id && <Check size={15} aria-hidden="true"/>}
            </button>)}
          </div>
          <div className="theme-menu-foot"><span>明暗模式</span>
            <div className="theme-mode-switch" role="group" aria-label="明暗模式">
              {(['light', 'dark', 'system'] as const).map(mode => <button key={mode} type="button" disabled={!settingsData || saving} aria-pressed={(settingsData?.theme ?? 'light') === mode} className={(settingsData?.theme ?? 'light') === mode ? 'active' : ''} onClick={() => setThemeMode(mode)}>{mode === 'light' ? '浅色' : mode === 'dark' ? '深色' : '自动'}</button>)}
            </div>
          </div>
          {saveError && <p className="theme-menu-error" role="alert">{saveError}</p>}
        </section>}
      </header>
      <WindowActivity.Provider value={windowActive}>
        <div className={`workspace workspace-${page}`} key={page}>
          {page !== 'settings' && <Status error={warning || saveError}/>}
          <MotionEnabled.Provider value={motion}><ThemeSkin.Provider value={skin}>{content[page]}</ThemeSkin.Provider></MotionEnabled.Provider>
        </div>
      </WindowActivity.Provider>
      <footer className="footer">
        <span className="footer-live"><i/>本机 · {paused ? '暂停采样' : '监控服务'}</span>
        <span>{sample ? `最近采样 ${stamp(sample.at).split(' ').at(-1)}` : '等待首个样本'}</span>
        <time>{stamp(clock)}</time>
      </footer>
    </main>
  </div>;
}
