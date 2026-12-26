import { Fragment, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { ProtectedTargets, RuleDetails, useRiskConsent } from './OptimizationRules';
import { listen } from '@tauri-apps/api/event';
import * as Alert from '@radix-ui/react-alert-dialog';
import { Download, ExternalLink, RefreshCw, Search, ShieldCheck, SquareActivity } from 'lucide-react';
import { api, bytes, fileStamp, matches, message, percent, rate, stamp, unit, type CleanupGroup, type CleanupMode, type CleanResult, type GamePoint, type GameProfile, type History as HistoryRecords, type OptimizationItem, type OptimizationPlan, type OptimizationResult, type Overview, type Process as RunningProcess, type RecycleResult, type Report, type ScanProgress, type Settings, type Signature, type Software as InstalledSoftware, type Temperature, type Tool } from './api';
import { Confirm, downloadText, Panel, Status, Table, WindowActivity, useQuery } from './ui';
import { CpuTemperature, WindowsGpuTable, useCpuSensors, loadGpuSensors, loadNvidiaSensors, cpuStatus } from './Sensors';
import { ThemePicker } from './ThemePicker';
import { About } from './About';
import type { GameRetentionPreview, NetworkCheck, OperationRecord, Recommendation, RecommendationPage, RetentionApproval, ServiceReading } from './api';
import { ScoreTrend, Trend } from './Dashboard';
import { parseGpu } from './graphics';
import { DiagnosticProgress, type DiagnosticRun } from './DiagnosticRun';

const loadStartup = () => api('startup');
const loadLoginStartup = () => api('login_startup');
const loadTrayReady = () => api('tray_ready');
const loadScheduledStartup = () => api('scheduled_startup');
const loadProcesses = () => api('processes');
const loadGameProcesses = () => api('game_processes');
const cleanupGroups: Record<CleanupGroup, string> = {
  temporary:'临时文件',app_cache:'应用缓存',browser_cache:'浏览器缓存',logs:'旧应用日志',installer:'安装器残留',
};
const cleanupTypes: Record<CleanupGroup, string> = {
  temporary:'.tmp',app_cache:'缓存数据',browser_cache:'缓存数据',logs:'.log',installer:'临时插件 .dll',
};
const loadSoftware = () => api('software');
const loadGameState = () => api('game_state');
const loadRecovery = () => api('recovery_overview');

function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState('');
  const run = async (operation: () => Promise<unknown>) => {
    setBusy(true); setError(''); setResult('');
    try { const value = await operation(); setResult(typeof value === 'string' ? value : '操作完成'); return true; }
    catch (error) { setError(message(error)); return false; }
    finally { setBusy(false); }
  };
  return {busy, error, result, run};
}

function SearchBox({value, onChange, label}: {value: string; onChange: (value: string) => void; label: string}) {
  return <label className="search"><Search size={16}/><input value={value} onChange={e => onChange(e.target.value)} placeholder={label} aria-label={label}/></label>;
}

type OpenRecommendation = (destination: RecommendationPage) => void;

export function Diagnostics({run, open}: {run: DiagnosticRun; open: OpenRecommendation}) {
  const {state,busy} = run;
  return <>
    <Panel title="系统性能诊断" detail="持续负载需要至少 30 秒连续样本。系统健康结果采用最近 24 小时的检测。" action={<div className="row">
      <button className="button secondary" disabled={busy} onClick={() => void run.start(true)}>读取本地更新状态</button>
      <button className="button primary" disabled={busy} onClick={() => void run.start()}><SquareActivity size={16}/> 开始检测</button></div>}>
      <DiagnosticProgress run={run}/>
      {state.kind === 'idle' && <Status empty="运行检测以生成本地诊断报告。"/>}
      {state.kind === 'failed' && <Status error={state.error}/>}
      {state.kind === 'cancelled' && <div className="notice" role="status">诊断已取消，本次未保存报告。</div>}
      {state.kind === 'done' && <ReportView report={state.report} open={open}/>}
    </Panel>
  </>;
}

const recommendationPages = new Set<RecommendationPage>(['processes','memory_processes','hardware','startup','toolbox','cleaner']);

function RecommendationLink({item, open}: {item: Recommendation; open: OpenRecommendation}) {
  const destination = item.destination;
  if (!destination || !recommendationPages.has(destination)) return <>{item.action}</>;
  return <button className="text-button" onClick={()=>open(destination)}>{item.action}</button>;
}

function byteChange(value: number | null) {
  if (value == null) return 'N/A';
  return (value < 0 ? '−' : value > 0 ? '+' : '') + bytes(Math.abs(value));
}

function ReportView({report, open, change}: {report: Report; open: OpenRecommendation; change?: HistoryRecords['diagnostics'][number]['change']}) {
  const capacity = report.capacity;
  return <>
    <div className="score-summary"><ShieldCheck size={30}/><strong>{report.score ?? 'N/A'}</strong><span>有效维度权重 {report.coverage}%<small>CyberGame 本地维护评分，满分 100，不代表 Windows 官方评分或硬件性能。</small></span></div>
    {capacity && <div className="diagnostic-capacity" aria-label="检测时的容量">
      <span>读取于 {stamp(capacity.at)}</span>
      <span>可用内存 <b>{bytes(capacity.physical && capacity.physical.total - capacity.physical.used)}</b></span>
      <span>内存提交 <b>{capacity.commit ? `${bytes(capacity.commit.used)} / ${bytes(capacity.commit.total)}` : 'N/A'}</b></span>
      <span>系统盘可用 <b>{bytes(capacity.disk && capacity.disk.total - capacity.disk.used)}</b></span>
    </div>}
    {change && <div className="diagnostic-capacity" aria-label="诊断容量变化">
      <span>与 {stamp(change.previous_at)} 的读数相比</span>
      <span>可用内存 <b>{byteChange(change.available_memory)}</b></span>
      <span>内存提交 <b>{byteChange(change.commit_used)}</b></span>
      <span>系统盘可用 <b>{byteChange(change.available_disk)}</b></span>
    </div>}
    <details className="score-method">
      <summary>评分计算和操作风险</summary>
      <p>各项得分乘以对应权重后相加，再除以有效权重之和，四舍五入到整数。未知项不参与计算。所有项目均未知时不显示总分。</p>
      <p>诊断只读取系统状态并保存本地报告，无需撤销。点击建议可查看相关页面，实际修改前请核对该操作的风险和恢复方式。</p>
    </details>
    <Table head={['维度', '状态', '得分 / 权重', '检测依据', '建议操作']}>{report.findings.map(item =>
      <tr key={item.name}><td>{item.name}</td><td><span className={`pill ${item.score != null && item.score < 75 ? 'warn' : ''}`}>{item.status}</span></td>
        <td>{item.score ?? 'N/A'} / {item.weight}%</td><td>{item.evidence}</td><td><RecommendationLink item={item} open={open}/><small>{item.risk}</small></td></tr>)}</Table>
    {!!report.observations?.length && <><h3>检测证据</h3>
      <Table head={['项目','状态','证据','建议']}>{report.observations.map((item,i)=>
        <tr key={i}><td>{item.name}</td><td>{item.status}</td><td>{item.evidence}</td><td><RecommendationLink item={item} open={open}/></td></tr>)}</Table></>}
  </>;
}

export function Cleaner({openRecovery}: {openRecovery: () => void}) {
  const [scope, setScope] = useState<CleanupGroup | ''>('');
  const [group, setGroup] = useState<CleanupGroup | ''>('');
  const [page, setPage] = useState(0);
  const loadScan = useCallback(() => api('scan',{group:scope || undefined}),[scope]);
  const query = useQuery(loadScan, false);
  const [selected, setSelected] = useState(new Set<number>());
  const [sort, setSort] = useState<'size' | 'time'>('size');
  const [result, setResult] = useState<CleanResult>();
  const [progress, setProgress] = useState<{current: number; total: number}>();
  const [scanProgress, setScanProgress] = useState<ScanProgress>();
  const action = useAction();
  const all = query.data?.files ?? [];
  const files = all.filter(file => !group || file.group === group).sort((a,b) => sort === 'size' ? b.size - a.size : b.modified - a.modified);
  const visibleSize = files.reduce((total, file) => total + file.size, 0);
  const size = all.filter(f => selected.has(f.id)).reduce((sum, f) => sum + f.size, 0);
  const allVisibleSelected = files.length > 0 && files.every(file => selected.has(file.id));
  const pages = Math.ceil(files.length / 60);
  useEffect(() => {
    const subscription = listen<{current: number; total: number}>('cleanup-progress', event => setProgress(event.payload));
    return () => { void subscription.then(unlisten => unlisten()).catch(() => {}); };
  }, []);
  useEffect(() => {
    const subscription = listen<ScanProgress>('cleanup-scan-progress', event => setScanProgress(event.payload))
      .catch(() => undefined);
    return () => { void subscription.then(unlisten => unlisten?.()); };
  }, []);
  const scan = async () => {
    setSelected(new Set()); setResult(undefined); setProgress(undefined); setScanProgress(undefined); setGroup(''); setPage(0);
    query.setData(undefined);
    await query.run();
  };
  const clean = async (mode: CleanupMode) => {
    if (query.data?.batch == null) return;
    const outcome = await api('clean', {batch: query.data.batch, ids: [...selected], confirmed: true, mode});
    setResult(outcome); setSelected(new Set()); query.setData(undefined);
  };
  return <><Panel title="垃圾清理" detail="临时文件和缓存保留至少 48 小时，已知日志和安装器残留保留至少 7 天。" action={<div className="row">
    <button className="button secondary" onClick={openRecovery}>打开恢复中心</button>
    <select aria-label="扫描范围" disabled={query.busy || action.busy} value={scope} onChange={e => setScope(e.target.value as CleanupGroup | '')}>
      <option value="">全部支持的来源</option>{Object.entries(cleanupGroups).map(([value,label]) => <option key={value} value={value}>{label}</option>)}
    </select><button className="button primary" onClick={() => void scan()} disabled={query.busy || action.busy}><Search size={16}/>扫描文件</button></div>}>
    <Status error={query.error || action.error}/>
    {query.busy && <div className="notice">
      <span role="status">{scanProgress
        ? `已处理 ${scanProgress.roots_done} / ${scanProgress.roots_total} 个目录 · 检查 ${scanProgress.entries_checked} 项 · 找到 ${scanProgress.candidates} 项`
        : '正在识别扫描目录…'}</span>
      <button className="button" disabled={!scanProgress} onClick={() => void api('cancel_scan').catch(e => query.setError(message(e)))}>取消扫描</button>
    </div>}
    {query.data?.batch === null && <div className="notice" role="status">扫描已取消。</div>}
    {query.data?.progress && <div className="notice" role="status">已检查 {query.data.progress.entries_checked} 项，找到 {query.data.progress.candidates} 个候选文件。</div>}
    {action.busy && <div className="notice" role="status">已处理 {progress?.current ?? 0} / {selected.size} <button className="button" onClick={() => void api('cancel_clean').catch(e => query.setError(message(e)))}>取消剩余操作</button></div>}
    {result && <><div className="notice" role="status">
      {result.results.filter(item => item.status === '成功').length - result.isolated} 项已删除 · {result.isolated} 项已隔离 · {bytes(result.removed)} 删除文件大小 · {result.results.filter(item => item.status === '失败').length} 项失败 · {result.skipped} 项跳过
    </div>
      <Table head={['文件', '结果', '详情']}>{result.results.map(item => <tr key={item.path}><td>{item.path}</td><td>{item.status}</td><td>{item.message}</td></tr>)}</Table></>}
    {query.data?.notes.map(note => <div className="notice warn" key={note}>{note}</div>)}
    {!!all.length && <><div className="toolbar">
      <select aria-label="筛选分类" disabled={action.busy} value={group} onChange={e => {setGroup(e.target.value as CleanupGroup | '');setPage(0);}}>
        <option value="">全部结果</option>{Object.entries(cleanupGroups).map(([value,label]) => <option key={value} value={value}>{label}</option>)}
      </select>
      <button className="button secondary" onClick={() => {
        const next = new Set(selected);
        for (const file of files) if (allVisibleSelected) next.delete(file.id); else next.add(file.id);
        setSelected(next);
      }} disabled={action.busy || !files.length}>{allVisibleSelected ? '取消当前分类全选' : '选择当前分类全部'}</button>
      <select aria-label="清理排序" value={sort} onChange={e => {setSort(e.target.value as 'size' | 'time');setPage(0);}}><option value="size">按大小排序</option><option value="time">按修改时间排序</option></select>
      <span>当前分类 {files.length} 项 · {bytes(visibleSize)}</span>
      <span>已选 {selected.size} 项 · 预计可清理 {bytes(size)}</span>
      <Confirm trigger="隔离所选文件" title="将文件移到隔离区" description={`所选 ${selected.size} 个文件共 ${bytes(size)}。仅支持同卷移动，隔离后保留数据，可从恢复中心还原。`} disabled={!selected.size || action.busy || query.busy} run={() => void action.run(() => clean('quarantine'))}/>
      <Confirm trigger="删除所选文件" title="永久删除所选文件" description={`所选 ${selected.size} 个文件共 ${bytes(size)}。选择包含其他分类时也会提交，删除后无法通过 CyberGame 恢复。`} disabled={!selected.size || action.busy || query.busy} run={() => void action.run(() => clean('delete'))}/>
    </div><Table head={['选择','文件名称 / 类型','路径','分类 / 来源','文件大小','修改时间','风险']}>{files.slice(page*60,(page+1)*60).map(f => <tr key={f.id}>
      <td><input aria-label={`选择 ${f.path}`} type="checkbox" disabled={action.busy} checked={selected.has(f.id)} onChange={e => {const next = new Set(selected); if(e.target.checked) next.add(f.id); else next.delete(f.id); setSelected(next);}}/></td>
      <td>{f.path.split(/[\\/]/).at(-1)}<small>{cleanupTypes[f.group]}</small></td>
      <td title={f.path} className="path">{f.path}</td><td>{cleanupGroups[f.group]}<small>{f.source}</small></td>
      <td>{bytes(f.size)}</td><td>{fileStamp(f.modified)}</td><td>永久删除不可恢复</td></tr>)}</Table>
      {pages > 1 && <div className="toolbar"><button className="button secondary" disabled={page === 0} onClick={() => setPage(page-1)}>上一页</button>
        <span>{page+1} / {pages}</span><button className="button secondary" disabled={page+1 >= pages} onClick={() => setPage(page+1)}>下一页</button></div>}</>}
    {!query.busy && !query.error && !files.length && !result && query.data?.batch !== null && <Status empty={query.data ? '当前范围未找到符合条件的文件。' : '开始扫描以预览可清理文件。'}/>}
  </Panel><RecycleBin/></>;
}

const recoveryLabels = {
  active:'隔离记录待处理', restored:'已恢复到原路径', purged:'隔离文件已永久清除', failed:'隔离记录失败',
};

function OperationDetail({entry}: {entry: OperationRecord}) {
  return <>{entry.detail}
    {entry.rule_id && <small>规则 {entry.rule_id} · {entry.risk}</small>}
    {entry.backup_source && <small>当时的备份来源 · {{registry:'当前用户注册表',shortcut:'启动快捷方式',unknown:'未知'}[entry.backup_source]}</small>}
    {entry.before_bytes != null && <small>扫描时 {bytes(entry.before_bytes)}</small>}
    {entry.file_effect === 'removed' && <small>已永久删除 · 不可恢复</small>}
    {entry.recovery && <small>恢复记录 #{entry.recovery.id} · {entry.recovery.state ? recoveryLabels[entry.recovery.state] : '状态未知'}</small>}
    {entry.shortcut_move && <>
      <small className="path" title={entry.shortcut_move.from}>移动前 {entry.shortcut_move.from}</small>
      <small className="path" title={entry.shortcut_move.to}>移动后 {entry.shortcut_move.to}</small>
    </>}
  </>;
}

export function Recovery({openHistory}: {openHistory: () => void}) {
  const query = useQuery(loadRecovery);
  const action = useAction();
  const current = query.data;
  const busy = query.busy || action.busy;
  const perform = async (operation: () => Promise<string>) => {
    await action.run(operation);
    await query.run();
  };
  const pending = current?.pending;
  const restorePower = async () => {
    const restored = await api('boost_restore');
    return restored.scheme === current?.boost_original
      ? '已恢复原电源计划并清理 Boost 临时计划。'
      : '已清理 Boost 临时计划，保留了后来选择的电源计划。';
  };
  const restoreProcesses = async () => {
    const {restored, failed, remaining} = await api('restore_suppressed');
    if (failed) throw new Error(`已恢复 ${restored} 个进程，${failed} 个未恢复，${remaining} 个可重试。请查看下方操作记录。`);
    return `已恢复 ${restored} 个后台进程的设置。`;
  };
  return <>
    <Panel title="恢复中心" action={<button className="button secondary" disabled={busy} onClick={() => void query.run()}><RefreshCw size={16}/>刷新恢复状态</button>}>
      <Status error={query.error || action.error} busy={busy}/>
      {action.result && <div className="notice" role="status">{action.result}</div>}
      {pending ? <div className="toolbar">
        <span>{pending.count} 个文件等待确认清理。</span>
        <button className="button secondary" disabled={busy} onClick={() => void perform(() => api('discard_cleanup_preview',{batch:pending.batch}))}>放弃待确认清理</button>
      </div> : current && <p className="muted" role="status">没有待确认的清理扫描。</p>}
    </Panel>
    {current && <Panel title="临时电源与进程设置">
      <Status error={current.boost_error ?? undefined}/>
      {current.boost_original && <div className="toolbar">
        <span>Boost 原电源计划 · {current.boost_original}</span>
        <Confirm trigger="恢复 Boost 电源计划" title="清理 Boost 临时计划"
          description="若仍在使用临时计划，将恢复原电源计划。若已手动切换，将保留你后来选择的计划。"
          disabled={busy || !!current.boost_error} run={() => void perform(restorePower)}/>
      </div>}
      <Status error={current.suppression_error ?? undefined}/>
      {current.suppressed.length > 0 && <>
        <div className="toolbar">
          <span>待恢复的后台进程 · {current.suppressed.length} 个</span>
          <Confirm trigger="恢复后台进程设置" title="恢复已压制的后台进程"
            description={`将核验以下 ${current.suppressed.length} 个进程的身份，恢复原优先级和可用的效率模式设置。已退出或被替换的进程会跳过。`}
            disabled={busy || !!current.suppression_error} run={() => void perform(restoreProcesses)}/>
        </div>
        <Table head={['进程名称','PID']}>{current.suppressed.map(p =>
          <tr key={p.pid}><td>{p.name}</td><td>{p.pid}</td></tr>)}</Table>
      </>}
      {!current.boost_error && !current.suppression_error && !current.boost_original && !current.suppressed.length &&
        <Status empty="没有待恢复的临时设置。"/>}
    </Panel>}
    <Panel title="已禁用启动快捷方式" detail="恢复会校验目标位置并保留同名现有快捷方式。">
      {current?.shortcuts.length ? <Table head={['名称','操作']}>{current.shortcuts.map(name => <tr key={name}><td>{name}</td>
        <td><Confirm trigger="恢复快捷方式" title="恢复启动快捷方式" description={`${name} 将返回当前用户启动文件夹。`}
          disabled={busy} run={() => void perform(() => api('shortcut',{name,restore:true,confirmed:true}))}/></td></tr>)}</Table>
        : current && <Status empty="没有待恢复的启动快捷方式。"/>}
    </Panel>
    <Panel title="已禁用注册表启动项" detail="恢复会保留同名现有项。Windows 继续管理原有的登录启用状态。">
      <Status error={current?.registry_error ?? undefined}/>
      {current?.startup_registry.length ? <Table head={['名称','原始登录命令','操作']}>{current.startup_registry.map(entry =>
        <tr key={entry.name}><td>{entry.name}</td><td>{entry.target}</td>
          <td><Confirm trigger="恢复注册表启动项" title="恢复当前用户启动登记"
            description={`${entry.name} 的原始登录命令将写回当前用户的启动登记。`}
            disabled={busy} run={() => void perform(() => api('startup_run',{
              name:entry.name,revision:entry.revision,restore:true,confirmed:true,
            }))}/></td></tr>)}</Table> : current && !current.registry_error && <Status empty="没有待恢复的注册表启动项。"/>}
    </Panel>
    <Panel title="文件隔离与恢复" detail="隔离文件仍占用磁盘空间。恢复不会覆盖原路径已有文件。">
      {current?.files.length ? <Table head={['原路径','大小','隔离时间','状态','操作']}>{current.files.map(entry => <tr key={entry.id}>
        <td className="path" title={entry.original}>{entry.original}</td><td>{bytes(entry.size)}</td><td>{stamp(entry.at)}</td>
        <td>{entry.available ? '可操作' : '隔离文件缺失或身份待核对'}</td>
        <td><div className="row">
          <Confirm trigger="恢复原路径" title="是否恢复隔离文件" description={entry.original} disabled={!entry.available || busy}
            run={() => void perform(() => api('quarantine_manage',{id:entry.id,purge:false,confirmed:true}))}/>
          <Confirm trigger="永久清除" title="是否永久清除隔离文件" description={`${entry.original} 清除后无法恢复。`} disabled={!entry.available || busy}
            run={() => void perform(() => api('quarantine_manage',{id:entry.id,purge:true,confirmed:true}))}/>
        </div></td>
      </tr>)}</Table> : current && <Status empty="隔离区暂无文件。"/>}
    </Panel>
    <Panel title="最近的恢复相关操作" detail="最多显示 50 条电源、后台进程、启动项和文件隔离记录。"
      action={<button className="button secondary" onClick={openHistory}>查看完整操作历史</button>}>
      {current?.operations.length ? <Table head={['时间','操作','目标','结果']}>{current.operations.map(entry => <tr key={entry.id}>
        <td>{stamp(entry.at)}</td><td>{entry.action}</td><td className="path" title={entry.target}>{entry.target}</td>
        <td>{entry.status}<div><OperationDetail entry={entry}/></div></td>
      </tr>)}</Table> : current && <Status empty="没有恢复相关操作。"/>}
    </Panel>
  </>;
}

const loadRecycleSummary = () => api('recycle_summary');
const loadRecycleItems = () => api('recycle_scan');

function RecycleBin() {
  const summary = useQuery(loadRecycleSummary,false);
  const items = useQuery(loadRecycleItems,false);
  const explorer = useAction();
  const action = useAction();
  const [selected,setSelected] = useState<number[]>([]);
  const [results,setResults] = useState<RecycleResult>();
  const scan = () => {setSelected([]); void summary.run(); void items.run();};
  const size = selected.reduce((total,id)=>total + (items.data?.items[id]?.bytes ?? 0),0);
  const deleteSelected = async () => {
    if (!items.data || !selected.length) return;
    setResults(undefined);
    const request = {batch:items.data.batch,ids:selected,confirmed:true};
    await action.run(async () => setResults(await api('recycle_delete',request)));
    scan();
  };
  return <Panel title="Windows 回收站" detail="预览最多 100 项并选择要永久删除的文件。恢复可从 Windows 回收站进行。"
    action={<div className="row">
      <button className="button secondary" disabled={summary.busy || items.busy || action.busy} onClick={scan}>扫描回收站</button>
      <button className="button secondary" disabled={explorer.busy} onClick={() => void explorer.run(() => api('open_recycle_bin'))}>打开 Windows 回收站</button>
    </div>}>
    <Status error={summary.error || items.error || explorer.error || action.error} busy={summary.busy || items.busy || explorer.busy || action.busy}/>
    {summary.data && <div className="notice" role="status">共 {summary.data.count} 项 · {bytes(summary.data.bytes)}</div>}
    {explorer.result && <div className="notice" role="status">{explorer.result}</div>}
    {items.data?.limited && <p className="muted">预览最多 100 个项目，按已知删除时间由近到远排列。</p>}
    {!!items.data?.items.length && <>
      <div className="toolbar">
        <span>已选 {selected.length} 项 · {bytes(size)}</span>
        <button className="button secondary" disabled={items.busy || action.busy || !items.data.items.some(item=>item.can_delete)}
          onClick={()=>setSelected(items.data!.items.flatMap((item,id)=>item.can_delete ? [id] : []))}>全选可删除文件</button>
        <Confirm trigger="永久删除所选文件" title="永久删除回收站文件" description={`选中的 ${selected.length} 个文件将永久删除，预计释放文件占用 ${bytes(size)}。此操作无法撤销。`}
          disabled={!selected.length || items.busy || action.busy} run={()=>void deleteSelected()}/>
      </div>
      <Table head={['选择','名称','原目录','大小','删除时间']}>{items.data.items.map((item,i) => <tr key={i}>
        <td><input type="checkbox" aria-label={`选择 ${item.name}`} checked={selected.includes(i)}
          disabled={!item.can_delete || items.busy || action.busy}
          onChange={event=>setSelected(current=>event.target.checked ? [...current,i] : current.filter(id=>id!==i))}/>{!item.can_delete && <small>仅预览</small>}</td>
        <td>{item.name}</td><td className="path" title={item.original ?? undefined}>{item.original ?? '—'}</td>
        <td>{bytes(item.bytes)}</td><td>{item.deleted == null ? '—' : stamp(item.deleted)}</td></tr>)}</Table>
    </>}
    {items.data?.items.length === 0 && <Status empty="Windows 未返回回收站项目。"/>}
    {results && <ul aria-label="回收站清理结果">{results.map((item,i)=><li key={i}>{item.name} · {item.deleted ? '已删除' : '未确认删除'} · {item.detail}</li>)}</ul>}
  </Panel>;
}

function FileSignature({signature}: {signature: Signature | null}) {
  return <span title={signature?.code ?? undefined}>{signature?.publisher ?? '未知发布者'}<small>
    {signature ? {valid:'本地验证通过',not_found:'未找到本地签名',unverified:'本地验证未通过'}[signature.status] : '尚无签名证据'}
    {signature?.source === 'catalog' && ' · 系统目录签名'}
    {signature?.source === 'embedded' && ' · 文件内签名'}
  </small></span>;
}

const taskEnabled = (enabled: boolean | null) => enabled == null ? '未知' : enabled ? '已启用' : '已禁用';
const taskStates: Record<string, string> = {Ready:'就绪', Running:'运行中', Queued:'已排队', Disabled:'已禁用', Unknown:'未知'};

export function Startup({openRecovery}: {openRecovery: () => void}) {
  const query = useQuery(loadStartup);
  const [activation, setActivation] = useState('');
  const action = useAction();
  const task = useQuery(loadScheduledStartup, false);
  const taskConsole = useAction();
  const explorer = useAction();
  const checks = useAction();
  const inspect = async () => {
    await checks.run(async () => {query.setData(await api('startup_inspect'));});
  };
  const disable = async (name: string) => {
    if (await action.run(() => api('shortcut', {name, restore:false, confirmed:true}))) await query.run();
  };
  const disableRun = async (name: string, revision: string) => {
    if (await action.run(() => api('startup_run', {name, revision, restore:false, confirmed:true}))) await query.run();
  };
  return <>
    <Panel title="登录启动项" detail="显示本机 Windows 记录的启用状态。签名核验使用本机信任库。"
      action={<div className="row"><button className="button secondary" onClick={() => void query.run()} disabled={query.busy || checks.busy}><RefreshCw size={16}/>刷新</button>
        <button className="button secondary" onClick={() => void inspect()} disabled={checks.busy || query.busy || action.busy}>检查目标和发布者</button>
        <button className="button secondary" onClick={openRecovery}>打开恢复中心</button></div>}>
      <Status error={query.error || action.error || checks.error} busy={query.busy || checks.busy}/>
      <Status error={explorer.error}/>
      {action.result && <div className="notice" role="status">{action.result}</div>}
      {explorer.result && <div className="notice" role="status">{explorer.result}</div>}
      {query.data && <div className="toolbar">
        <select aria-label="启动项启用状态" value={activation} onChange={event=>setActivation(event.target.value)}>
          <option value="">全部状态</option>
          <option value="Windows 记录为启用">Windows 记录为启用</option>
          <option value="Windows 记录为禁用">Windows 记录为禁用</option>
          <option value="Windows 状态未知">Windows 状态未知</option>
        </select>
      </div>}
      {query.data && <Table head={['名称','来源与状态','路径','发布者 / 签名','操作']}>{query.data.entries.filter(item=>!activation || item.activation===activation).map(item => <tr key={`${item.source} ${item.name}`}>
        <td>{item.name}</td><td>{item.source}<small>{item.activation}</small></td>
        <td><details><summary>{item.exists == null ? '路径未验证' : item.exists ? '路径存在' : '路径失效'}</summary>
          <div>{item.executable ?? '未解析执行目标'}</div>{item.target!==item.executable && <small>{item.target}</small>}
          {item.exists === true && item.executable && <button className="button secondary" disabled={explorer.busy || checks.busy || action.busy || query.busy}
            onClick={() => {
              const {name, source, executable} = item;
              if (executable) void explorer.run(() => api('open_startup_location',{name,source,executable}));
            }}>打开目标目录</button>}
        </details></td>
        <td><FileSignature signature={item.signature}/>{item.exists === false && <small>建议核对失效项目</small>}</td>
        <td>{item.local_shortcut ? <Confirm trigger="禁用" title="禁用启动快捷方式" description={`移动 ${item.name} 到 CyberGame 的备份目录。可从恢复中心还原。`} run={() => void disable(item.name)} disabled={action.busy || checks.busy}/>
          : item.registry_revision ? <Confirm trigger="禁用" title="禁用当前用户注册表启动项"
            description={`备份 ${item.name} 的原始命令并从登录启动登记移除。可从恢复中心还原。`}
            run={() => void disableRun(item.name,item.registry_revision!)} disabled={action.busy || checks.busy}/>
          : '只读'}</td></tr>)}</Table>}
    </Panel>
    <Panel title="启动与登录计划任务" detail="显示 Windows 任务计划程序中当前账户可读取的任务和本地签名证据。" action={<div className="row">
      <button className="button secondary" disabled={task.busy} onClick={() => void task.run()}>检查计划任务</button>
      <Confirm trigger="打开 Windows 任务计划程序" title="打开 Windows 任务计划程序" description="Windows 将为任务计划程序控制台单独请求管理员授权。" disabled={taskConsole.busy}
        run={() => void taskConsole.run(() => api('open_task_scheduler',{confirmed:true}))}/>
    </div>}>
      <Status error={task.error} busy={task.busy} empty={task.data?.tasks.length === 0 ? 'Windows 未返回可读取的启动或登录任务。' : undefined}/>
      <Status error={taskConsole.error} busy={taskConsole.busy}/>
      {taskConsole.result && <div className="notice" role="status">{taskConsole.result}</div>}
      {task.data?.incomplete && <div className="notice">部分计划任务或文件夹无法读取。当前结果仅包含可读任务。</div>}
      {!!task.data?.tasks.length && <Table head={['任务','启用状态','触发器','动作与发布者']}>{task.data.tasks.map(item => <tr key={item.path + item.name}>
        <td>{item.name}<small className="path">{item.path}</small></td>
        <td>{taskEnabled(item.enabled)}<small>{taskStates[item.state] ?? item.state}</small></td>
        <td>{item.triggers.map((trigger, index) => <div key={index}>{trigger.kind === 'boot' ? '开机启动' : '用户登录'}<small>{taskEnabled(trigger.enabled)}</small></div>)}</td>
        <td>{item.actions.length ? item.actions.map((entry, index) => <details key={index}>
          <summary>{entry.kind === 'exec' ? entry.exists == null ? '执行目标待核对' : entry.exists ? '路径存在' : '路径失效' : entry.kind === 'com_handler' ? 'COM 处理程序' : entry.kind}</summary>
          {entry.kind === 'exec' && <>
            <div className="path">{entry.executable ?? entry.execute ?? '未知目标'}</div>
            {entry.executable && entry.execute && entry.executable !== entry.execute && <small className="path">配置目标 {entry.execute}</small>}
            {entry.working_directory && <small className="path">工作目录 {entry.working_directory}</small>}
            <FileSignature signature={entry.signature}/>
            {entry.exists === false && <small>建议核对失效项目</small>}
          </>}
          {entry.class_id && <small>{entry.class_id}</small>}
        </details>) : 'Windows 未返回动作'}</td>
      </tr>)}</Table>}
    </Panel>
  </>;
}

export function Processes({paused, initialSort}: {paused: boolean; initialSort: 'cpu' | 'memory'}) {
  const query = useQuery(loadProcesses, true, paused ? 0 : 2000);
  const action = useAction();
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<'cpu' | 'memory' | 'read' | 'written' | 'pid'>(initialSort);
  const [pathFilter, setPathFilter] = useState('');
  const [found, setFound] = useState<string>();
  const identity = ({pid,started}:RunningProcess) => `${pid}:${started}`;
  const items = (query.data ?? []).filter(p => matches(search,p.name,p.pid,p.path) && (!pathFilter || !!p.path === (pathFilter === 'visible')))
    .sort((a,b) => (b[sort] ?? -1) - (a[sort] ?? -1));
  const details = query.data?.find(p => identity(p) === found);
  return <Panel title="运行中的进程" detail="CPU 按整机逻辑线程归一化，磁盘读写量为采样间隔差值。" action={<button className="button secondary" disabled={query.busy} onClick={() => void query.run()}><RefreshCw size={16}/>刷新</button>}>
    <div className="toolbar">
      <SearchBox label="搜索进程名称、PID 或路径" value={search} onChange={setSearch}/>
      <select value={pathFilter} aria-label="进程路径筛选" onChange={e=>setPathFilter(e.target.value)}>
        <option value="">所有路径状态</option><option value="visible">仅路径可读</option><option value="hidden">仅路径不可用</option>
      </select>
      <select value={sort} aria-label="进程排序" onChange={e => setSort(e.target.value as typeof sort)}>
        <option value="cpu">按 CPU 排序</option><option value="memory">按内存排序</option><option value="read">按磁盘读取排序</option>
        <option value="written">按磁盘写入排序</option><option value="pid">按 PID 排序</option>
      </select><span>{items.length} 个进程</span>
    </div>
    <Status error={query.error || action.error} busy={(!query.data && query.busy) || action.busy} empty={query.data && !items.length ? '没有匹配的进程。' : undefined}/>
    {action.result && <div className="notice" role="status">{action.result}</div>}
    {!!items.length && <Table head={['进程','PID','CPU','内存','磁盘读取','磁盘写入']}>{items.map(p => {
      const id = identity(p);
      return <Fragment key={id}><tr>
        <td><button className="table-link" aria-expanded={found === id} onClick={() => setFound(found === id ? undefined : id)} title={p.path ?? p.name}>{p.name}</button></td>
        <td>{p.pid}</td><td>{percent(p.cpu)}</td><td>{bytes(p.memory)}</td><td>{bytes(p.read)}</td><td>{bytes(p.written)}</td></tr>
        {details && found === id && <tr><td colSpan={6}><ProcessDetailsView process={details} paused={paused} ending={action.busy} end={() => void action.run(async () => {
          const result = await api('end_process',{pid:details.pid,started:details.started,confirmed:true});
          setFound(undefined);
          await query.run();
          return result;
        })}/></td></tr>}
      </Fragment>;
    })}</Table>}
  </Panel>;
}

function ProcessDetailsView({process,paused,ending,end}: {process:RunningProcess; paused:boolean; ending:boolean; end:()=>void}) {
  const {pid,started,name} = process;
  const load = useCallback(()=>api('process_details',{pid,started}),[pid,started]);
  const queryable = started > 0 && pid > 4;
  const query = useQuery(load,queryable);
  const loadNetwork = useCallback(()=>api('process_network',{pid,started}),[pid,started]);
  const network = useQuery(loadNetwork,queryable,paused ? 0 : 3000);
  const sockets = network.error ? undefined : network.data;
  const families = [['IPv4',sockets?.tcp_v4,sockets?.udp_v4],['IPv6',sockets?.tcp_v6,sockets?.udp_v6]] as const;
  const explorer = useAction();
  const path = query.data?.path ?? process.path;
  return <section aria-label={`${name} 进程详情`}>
    <dl className="facts"><dt>创建时间</dt><dd>{started > 0 ? stamp(started*1000) : '未知'}</dd>
      <dt>文件路径</dt><dd>{path ?? 'Windows 未提供路径'}</dd>
      <dt>用户账户</dt><dd>{query.data?.account ?? '未知'}</dd>
      <dt>文件发布者</dt><dd><FileSignature signature={query.data?.signature ?? null}/></dd>
      {families.map(([family,tcp,udp])=><Fragment key={family}>
        <dt>{family} 网络活动</dt>
        <dd aria-label={`${family} 网络活动`}>TCP 已建立 {tcp?.established ?? '未知'} · 侦听 {tcp?.listening ?? '未知'} · UDP 端点 {udp ?? '未知'}</dd>
      </Fragment>)}
    </dl>
    <div className="row">
      <button className="button secondary" disabled={!query.data?.path || explorer.busy}
        onClick={()=>void explorer.run(()=>api('open_process_location',{pid,started}))}>打开文件目录</button>
      <Confirm trigger="结束进程" title="强制结束用户应用"
        description={`${name}（PID ${pid}）可能有未保存的数据。可结束当前用户目录中、由当前用户拥有的非关键进程。`}
        disabled={!path || pid <= 4 || !started || ending} run={end}/>
    </div>
    <Status error={query.error || network.error || explorer.error} busy={query.busy || (!network.data && network.busy) || explorer.busy}/>
    {explorer.result && <div className="notice" role="status">{explorer.result}</div>}
  </section>;
}

const installerLabels: Record<InstalledSoftware['installer'], string> = {
  msi: 'Windows Installer (MSI)',
  other: '其他卸载登记',
  unknown: '未提供卸载类型',
};

function registrationDate(value: string) {
  const parts = /^(\d{4})(\d{2})(\d{2})$/.exec(value.trim());
  if (!parts || parts[1] === '0000') return '';
  const date = `${parts[1]}-${parts[2]}-${parts[3]}`;
  const timestamp = Date.parse(`${date}T00:00:00Z`);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().startsWith(date) ? date : '';
}

export function Software() {
  const query = useQuery(loadSoftware);
  const action = useAction();
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState('name');
  const [source, setSource] = useState('');
  const [installer, setInstaller] = useState<InstalledSoftware['installer'] | ''>('');
  const [selected, setSelected] = useState<InstalledSoftware>();
  const sources = [...new Set(query.data?.map(app => app.source))];
  const apps = (query.data ?? []).map((app,index) => ({app,index}))
    .filter(({app}) => (!source || app.source === source) && (!installer || app.installer === installer)
      && matches(search, app.name, app.publisher, app.version))
    .map(row => ({...row, registered: registrationDate(row.app.date)}));
  if (sort === 'size') apps.sort((a,b) => (b.app.bytes ?? -1) - (a.app.bytes ?? -1));
  if (sort === 'date') apps.sort((a,b) => b.registered.localeCompare(a.registered));
  const uninstall = async (app: InstalledSoftware) => {
    if (!app.msi_product) return;
    const product = app.msi_product;
    const succeeded = await action.run(() => api('uninstall_msi', {product, source:app.source, registry_source:app.registry_source, name:app.name, version:app.version, confirmed:true}));
    if (succeeded) {
      setSelected(undefined);
      await query.run();
    }
  };
  return <Panel title="已安装软件" detail="支持通过原始 Windows Installer 卸载 MSI 软件，也可前往 Windows 设置管理应用。" action={<button className="button secondary" disabled={action.busy} onClick={() => void action.run(() => api('tool',{tool:'apps',confirmed:false}))}><ExternalLink size={16}/>Windows 已安装的应用</button>}>
    <div className="toolbar">
      <SearchBox label="搜索软件或发布者" value={search} onChange={setSearch}/>
      <select value={source} onChange={e => setSource(e.target.value)} aria-label="软件安装范围">
        <option value="">所有安装范围</option>{sources.map(value => <option key={value}>{value}</option>)}
      </select>
      <select value={installer} onChange={e => setInstaller(e.target.value as typeof installer)} aria-label="软件安装类型">
        <option value="">所有安装类型</option>
        {Object.entries(installerLabels).map(([value,label]) => <option key={value} value={value}>{label}</option>)}
      </select>
      <select value={sort} onChange={e => setSort(e.target.value)} aria-label="软件排序">
        <option value="name">按名称排序</option><option value="size">按大小排序</option><option value="date">按登记日期排序</option>
      </select>
      <span>{apps.length} 项</span>
    </div>
    <Status error={query.error || action.error} busy={query.busy} empty={query.data && !apps.length ? '没有匹配的软件。' : undefined}/>
    {action.busy && !query.busy && <div className="notice" role="status">正在等待 Windows 操作完成…</div>}
    {action.result && <div className="notice" role="status">{action.result}</div>}
    {!!apps.length && <Table head={['名称','版本','发布者','登记日期','记录大小','详情']}>{apps.map(({app:a,index,registered}) => {
      const expanded = selected === a;
      return <Fragment key={index}>
        <tr><td>{a.name}<small>{a.source}</small></td><td>{a.version || 'N/A'}</td><td>{a.publisher || 'N/A'}</td><td>{registered || '—'}</td><td>{bytes(a.bytes)}</td>
          <td><button className="button secondary" aria-expanded={expanded} onClick={() => setSelected(expanded ? undefined : a)}>{expanded ? '收起详情' : '查看详情'}</button></td></tr>
        {expanded && <tr><td colSpan={6}><SoftwareDetails app={a} registered={registered} busy={action.busy} uninstall={() => void uninstall(a)}/></td></tr>}
      </Fragment>;
    })}</Table>}
  </Panel>;
}

function SoftwareDetails({app, registered, busy, uninstall}: {app: InstalledSoftware; registered: string; busy: boolean; uninstall: () => void}) {
  const action = useAction();
  const {msi_product:product, source, registry_source, name, version} = app;
  const verifyUninstall = useCallback(() => product
    ? api('verify_msi_uninstall',{product,source,registry_source,name,version})
    : Promise.resolve(false), [product,source,registry_source,name,version]);
  const eligibility = useQuery(verifyUninstall, !!product);
  return <section aria-label={`${app.name} 安装详情`}>
    <dl className="facts"><dt>安装范围</dt><dd>{app.source}</dd><dt>安装类型</dt><dd>{installerLabels[app.installer]}</dd>
      <dt>卸载登记位置</dt><dd aria-label="卸载登记位置">{registry_source === '当前用户' ? 'HKCU' : 'HKLM'} · {registry_source}</dd>
      <dt>安装位置</dt><dd>{app.location || 'Windows 未提供'}</dd><dt>安装登记日期</dt><dd>{registered || '无有效记录'}</dd></dl>
    <div className="row"><button className="button secondary" disabled={!app.location.trim() || action.busy}
      onClick={() => void action.run(() => api('open_install_location',{location:app.location}))}><ExternalLink size={16}/>打开安装目录</button>
    {product && <Confirm trigger="启动 MSI 卸载" title="确认卸载软件" disabled={busy || !eligibility.data}
      description={`将启动 Windows Installer 卸载「${app.name}」${app.version ? ` ${app.version}` : ''}（${app.source}）。卸载可能移除软件配置，部分软件需要手动重启。此操作无法在 CyberGame 内撤销。`}
      run={uninstall}/>}</div>
    <Status error={eligibility.error} busy={eligibility.busy}/>
    <Status error={action.error} busy={action.busy}/>
    {action.result && <div className="notice" role="status">{action.result}</div>}
  </section>;
}

export function Hardware({overview, openLab}: {overview?: Overview; openLab: () => void}) {
  const gpu = useAction();
  const sensors = useQuery(loadGpuSensors, false);
  const cpu = useCpuSensors();
  const nvidia = useQuery(loadNvidiaSensors, false);
  const storage = useAction();
  const s = overview?.sample;
  const readings = gpu.result ? parseGpu(gpu.result) : undefined;
  const windowsSnapshot = !sensors.busy && !sensors.error ? sensors.data : undefined;
  const nvidiaSnapshot = !nvidia.busy && !nvidia.error ? nvidia.data : undefined;
  const nvidiaSensors = nvidiaSnapshot?.readings;
  const physicalDisks = storage.result ? parseStorage(storage.result) : undefined;
  return <>
    <div className="split"><Panel title="处理器与内存" detail="Windows 系统计数器" action={<button className="button" onClick={openLab}>硬件实验台</button>}>
      <dl className="facts"><dt>CPU</dt><dd>{s?.cpu_name ?? 'N/A'}</dd><dt>逻辑线程 / 物理核心</dt><dd>{s?.threads ?? 'N/A'} / {s?.cores ?? 'N/A'}</dd>
        <dt>频率</dt><dd>{s?.mhz ? `${s.mhz} MHz` : 'N/A'}</dd><dt>使用率</dt><dd>{percent(s?.cpu)}</dd>
        <dt>内存总量 / 可用</dt><dd>{bytes(s?.total)} / {bytes(s?.available)}</dd>
        <dt>提交量 / 提交上限</dt><dd>{bytes(s?.commit)} / {bytes(s?.commit_limit)}</dd></dl>
    </Panel><Panel title="图形处理器" detail="型号与驱动提供方为 Windows CIM。" action={<button className="button secondary" disabled={gpu.busy} onClick={() => void gpu.run(() => api('tool',{tool:'gpu',confirmed:false}))}>读取 GPU</button>}>
      <Status error={gpu.error} busy={gpu.busy}/>
      {readings?.controllers.map((controller, i) => <div className="notice" key={i}><strong>{controller.Name}</strong><span>驱动 {controller.DriverVersion || 'N/A'}</span></div>)}
      <dl className="facts"><dt>最繁忙引擎</dt><dd title={readings?.peak?.Name}>{percent(readings?.peak?.Load)}</dd></dl>
      {!!readings?.memory?.length && <Table head={['适配器计数器','专用显存','共享显存']}>{readings.memory.map(adapter =>
        <tr key={adapter.Name}><td className="path" title={adapter.Name}>{adapter.Name}</td><td>{bytes(adapter.DedicatedUsage)}</td><td>{bytes(adapter.SharedUsage)}</td></tr>)}</Table>}
      {readings && !readings.memory?.length && <Status empty="Windows 未返回 GPU 显存性能计数器。"/>}
    </Panel></div>
    <CpuTemperature query={cpu}/>
    <Panel title="Windows GPU 传感器" detail={windowsSnapshot ? `Windows 显示驱动 · 读取于 ${stamp(windowsSnapshot.at)}` : '由显示驱动提供主温度和显存时钟。'}
      action={<div className="row">
        <button className="button secondary" disabled={sensors.busy} onClick={() => void sensors.run()}>读取 Windows GPU 传感器</button>
        <button className="button secondary" disabled={sensors.busy || nvidia.busy}
          onClick={() => { void sensors.run(); void nvidia.run(); }}>同时读取 Windows 和 NVIDIA</button>
      </div>}>
      <Status error={sensors.error} busy={sensors.busy}
        empty={windowsSnapshot?.readings.length === 0 ? 'Windows 未返回可读取的硬件 GPU。' : undefined}/>
      <WindowsGpuTable readings={windowsSnapshot?.readings}/>
    </Panel>
    <Panel title="NVIDIA 传感器" detail={nvidiaSnapshot ? `NVIDIA 显示驱动 · 读取于 ${stamp(nvidiaSnapshot.at)}` : '由当前安装的 NVIDIA 驱动按需读取。'}
      action={<button className="button secondary" disabled={nvidia.busy} onClick={() => void nvidia.run()}>读取传感器</button>}>
      <Status error={nvidia.error} busy={nvidia.busy}
        empty={nvidiaSnapshot && !nvidiaSensors?.length ? '驱动未返回可解析的传感器读数。' : undefined}/>
      {!!nvidiaSensors?.length && <Table head={['型号','GPU 温度','图形时钟','GPU 使用率','显存 已用 / 总量']}>
        {nvidiaSensors.map((sensor,i) => <tr key={i}><td>{sensor.name}</td><td>{unit(sensor.temperature,'°C')}</td><td>{unit(sensor.clock,'MHz')}</td><td>{percent(sensor.usage)}</td>
          <td>{unit(sensor.used,'MiB')} / {unit(sensor.total,'MiB')}</td></tr>)}
      </Table>}
    </Panel>
    <Panel title="磁盘卷" detail="容量由 Windows 卷接口提供。PDH 以 100% 减空闲率计算逻辑卷活动时间。">
      <Table head={['卷','名称','类型','容量','已用','可用','活动','读取','写入']}>{s?.volumes.map(v => <tr key={v.mount}><td>{v.mount}</td><td>{v.name || 'N/A'}</td><td>{v.kind === 'Unknown(-1)' ? 'N/A' : v.kind}</td><td>{bytes(v.total)}</td><td>{bytes(v.total-v.free)}</td><td>{bytes(v.free)}</td><td>{percent(v.io.active_percent)}</td><td>{rate(v.io.read_per_second)}</td><td>{rate(v.io.write_per_second)}</td></tr>)}</Table>
    </Panel>
    <Panel title="物理磁盘健康与可靠性" detail="设备状态与已关联盘符来自 Windows Storage。支持的 NVMe 设备也显示驱动返回的 SMART 日志。"
      action={<button className="button secondary" disabled={storage.busy} onClick={() => void storage.run(() => api('tool',{tool:'storage',confirmed:false}))}>读取磁盘健康</button>}>
      <Status error={storage.error} busy={storage.busy}
        empty={storage.result && !physicalDisks?.length ? 'Windows 未返回可显示的物理磁盘。' : undefined}/>
      {!!physicalDisks?.length && <Table head={['物理磁盘','类型 / 总线','容量','关联卷已用','设备健康','温度','磨损','工作小时','无法纠正的读 / 写错误','可靠性状态']}>
        {physicalDisks.map((disk, i) => <tr key={i}><td>{disk.name || 'N/A'}<small>{disk.id}</small></td><td>{disk.media || 'N/A'}<small>{disk.bus}</small></td>
          <td>{bytes(disk.size)}</td><td>{disk.volumes?.length ? disk.volumes.map(volume=><div key={volume.drive}>{volume.drive}: {bytes(volume.size-volume.free)} / {bytes(volume.size)}</div>)
            : <small>{disk.volume_error || (disk.volumes ? '无可读取的盘符卷' : '无法关联卷')}</small>}</td>
          <td>{disk.health || 'N/A'}</td><td>{unit(disk.reliability?.Temperature ?? disk.nvme?.temperature_c,'°C')}</td><td>{percent(disk.reliability?.Wear)}</td>
          <td>{disk.reliability?.PowerOnHours ?? disk.nvme?.power_on_hours ?? 'N/A'}</td><td>{disk.reliability?.ReadErrorsUncorrected ?? 'N/A'} / {disk.reliability?.WriteErrorsUncorrected ?? 'N/A'}</td>
          <td>{disk.nvme && <div>NVMe SMART · 警告位 0x{disk.nvme.critical_warning.toString(16).toUpperCase().padStart(2,'0')}
            <small>已用寿命 {disk.nvme.percentage_used}% · 媒体错误 {disk.nvme.media_errors}</small></div>}
            {disk.nvme_error && <small>NVMe 日志不可读 · {disk.nvme_error}</small>}
            <small>{disk.error || (disk.reliability ? '已读取 Windows Storage 计数器' : 'Windows Storage 未提供计数器')}</small></td></tr>)}
      </Table>}
    </Panel>
    <Panel title="网络接口" detail="流量累计值由适配器计数器提供。">
      <Table head={['适配器','IP 地址','下载 / 上传','累计接收 / 发送']}>{s?.adapters.map(adapter => <tr key={adapter.name}><td>{adapter.name}</td><td>{adapter.addresses.join(', ') || 'N/A'}</td>
        <td>{bytes(adapter.down)} / {bytes(adapter.up)} 每秒</td><td>{bytes(adapter.rx)} / {bytes(adapter.tx)}</td></tr>)}</Table>
    </Panel>
  </>;
}

type PhysicalDisk = {
  id: string; name: string; media: string; health: string; size: number | null; error: string | null;
  bus: string; volumes: {drive:string; size:number; free:number}[] | null; volume_error: string | null;
  nvme?: {temperature_c:number|null; percentage_used:number; power_on_hours:string; media_errors:string; critical_warning:number};
  nvme_error?: string;
  reliability: {Temperature: number | null; Wear: number | null; PowerOnHours: number | null; ReadErrorsUncorrected: number | null; WriteErrorsUncorrected: number | null} | null;
};

function parseStorage(value: string): PhysicalDisk[] | undefined {
  try {
    const disks: unknown = JSON.parse(value);
    return Array.isArray(disks) ? disks as PhysicalDisk[] : undefined;
  } catch { return undefined; }
}

type ToolboxTool = Tool | 'system_info' | 'service_status' | 'network_diagnostics';
const tools: {id: ToolboxTool; title: string; description: string; admin?: boolean}[] = [
  {id:'sfc', title:'SFC 系统文件检查', description:'sfc /verifyonly 检查受保护文件完整性。', admin:true},
  {id:'dism', title:'DISM 映像状态', description:'CheckHealth 读取组件存储的已知损坏状态。', admin:true},
  {id:'disk', title:'磁盘检查', description:'运行只读 CHKDSK 检查 Windows 所在卷。', admin:true},
  {id:'network', title:'网络配置', description:'查看本机接口、地址、DHCP 与 DNS。'},
  {id:'network_diagnostics', title:'网络连通性诊断', description:'检查本机 IPv4、IPv6 回环和默认 IPv4 网关。'},
  {id:'dns', title:'清空 DNS 缓存', description:'清除本机 DNS 解析器缓存。后续连接会重新查询 DNS。', admin:true},
  {id:'system_info', title:'系统信息', description:'查看 Windows 版本、处理器拓扑和物理内存。'},
  {id:'service_status', title:'Windows 服务诊断', description:'查询事件日志、任务计划、更新、DNS、安装服务和搜索的状态与启动类型。'},
  {id:'power', title:'当前电源计划', description:'查询 Windows 的活动电源方案。'},
  {id:'update_state', title:'Windows 更新状态', description:'查看本机记录的待装更新与重启状态。'},
  {id:'update', title:'打开 Windows 更新', description:'在 Windows 设置中管理更新。'},
  {id:'adapters', title:'网络适配器', description:'查看适配器名称、MAC 地址及连接信息。'},
];
const loadMaintenanceAccess = () => api('maintenance_access');
const serviceStates = ['未知','已停止','正在启动','正在停止','正在运行','正在继续','正在暂停','已暂停'];
const serviceStartupTypes = ['引导启动','系统启动','自动','手动','已禁用'];
const networkLabels: Record<NetworkCheck['kind'], string> = {
  loopback_ipv4:'IPv4 本机回环', loopback_ipv6:'IPv6 本机回环', gateway_ipv4:'默认 IPv4 网关',
};
const networkStatuses: Record<NetworkCheck['status'], string> = {
  reply:'收到回应', timeout:'等待回应超时', error:'Windows 返回错误', no_gateway:'此路由没有可测试的网关',
  local_connection:'已建立本机 TCP 连接', local_connection_error:'本机 TCP 检查失败',
};

export function Toolbox() {
  const action = useAction();
  const access = useQuery(loadMaintenanceAccess);
  const [active, setActive] = useState('');
  const [external, setExternal] = useState(false);
  const [live, setLive] = useState({stdout:'', stderr:''});
  const [services, setServices] = useState<ServiceReading[]>();
  const [connectivity, setConnectivity] = useState<NetworkCheck[]>();
  const run = (id: ToolboxTool, title: string, requestAdmin = false) => {
    setActive(title);
    setExternal(requestAdmin);
    setLive({stdout:'',stderr:''});
    setServices(undefined);
    setConnectivity(undefined);
    void action.run(async () => {
      if (id === 'service_status') {
        setServices(await api('service_status'));
        return '';
      }
      if (id === 'network_diagnostics') {
        setConnectivity(await api('network_diagnostics'));
        return '';
      }
      if (id === 'system_info') {
        const info = await api('system_info');
        return [
          `计算机  ${info.computer ?? '未知'}`, `Windows  ${info.windows ?? '未知'}`,
          `处理器  ${info.cpu ?? '未知'}`, `物理核心  ${info.cores ?? '未知'}`,
          `逻辑处理器  ${info.threads || '未知'}`, `物理内存  ${bytes(info.memory_bytes)}`,
        ].join('\n');
      }
      if (requestAdmin) return api('run_elevated',{tool:id,confirmed:true});
      if (id === 'update_state') {
        const output = JSON.parse(await api('tool',{tool:id,confirmed:false})) as {reboot_required:boolean|null;cached_pending:number|null};
        return [
          `等待重启  ${output.reboot_required == null ? '未知' : output.reboot_required ? '是' : '否'}`,
          `本地缓存的待装更新  ${output.cached_pending ?? '未知'}`,
        ].join('\n');
      }
      const stream = crypto.getRandomValues(new Uint32Array(4)).join('-');
      const unsubscribe = await listen<{id:string;pipe:'stdout'|'stderr';text:string}>('tool-output', ({payload}) => {
        if (payload.id === stream) setLive(previous=>({...previous,[payload.pipe]:payload.text}));
      }).catch(()=>undefined);
      try {
        return await api('tool',{tool:id,confirmed:id==='dns',stream:unsubscribe ? stream : undefined});
      } finally {
        unsubscribe?.();
      }
    });
  };
  return <>
    <Status busy={access.busy} error={access.error}/>
    <div className="tool-grid">{tools.map(tool => <Panel key={tool.id} title={tool.title} detail={tool.description}>
      <div className="row between"><span className="pill">{tool.admin ? access.data === true ? '管理员令牌可用' : '需要管理员令牌' : '读取 / 打开'}</span>
        {tool.admin && access.data === false ? <Confirm trigger="申请管理员权限" title={tool.title} description={`${tool.description} ${tool.id === 'dns' ? '' : '检查可能耗时。'}Windows 将单独请求管理员授权，并在独立控制台显示输出。`} run={()=>run(tool.id,tool.title,true)} disabled={action.busy}/>
          : tool.admin ? <Confirm trigger={tool.id === 'dns' ? '清除缓存' : '运行检查'} title={tool.title} description={tool.id === 'dns' ? tool.description : `${tool.description} 检查可能耗时。`} disabled={action.busy || access.data !== true} run={()=>run(tool.id,tool.title)}/>
          : <button className="button secondary" disabled={action.busy} onClick={() => run(tool.id,tool.title)}>运行</button>}</div>
    </Panel>)}</div>
    {active && <Panel title={active} detail={external ? 'Windows 独立控制台显示实时输出，操作结束后在此显示退出状态。' : undefined}><Status error={action.error} busy={action.busy}/>
      {action.busy && (live.stdout || live.stderr) && <pre aria-label="工具实时输出">{live.stdout}{live.stderr && `\n${live.stderr}`}</pre>}
      {action.result && <pre>{action.result}</pre>}
      {services && <Table head={['服务','当前状态','启动类型']}>{services.map(service=><tr key={service.name}>
        <td>{service.label}<small>{service.name}</small></td>
        <td>{service.state == null ? '未知' : serviceStates[service.state] ?? '未知'}{service.state_error && <small>{service.state_error}</small>}</td>
        <td>{service.start_type == null ? '未知' : serviceStartupTypes[service.start_type] ?? '未知'}{service.config_error && <small>{service.config_error}</small>}</td>
      </tr>)}</Table>}
      {connectivity && <>
        <p className="muted">检测范围限于本机和默认 IPv4 网关。网关可能屏蔽 ICMP 回应。</p>
        <Table head={['检查','目标地址','结果','耗时']}>{connectivity.map(check=><tr key={check.kind}>
          <td>{networkLabels[check.kind]}</td><td>{check.target ?? '未取得'}</td>
          <td>{networkStatuses[check.status]}{'icmp_code' in check && <small>ICMP 受限 · Windows {check.icmp_code}</small>}
            {'code' in check && check.code != null && <small>Windows 状态码 {check.code}</small>}</td>
          <td>{check.status === 'reply' ? `ICMP 往返 ${check.round_trip_ms} ms`
            : check.status === 'local_connection' ? `TCP ${check.elapsed_ms} ms` : '—'}</td>
        </tr>)}</Table>
      </>}
    </Panel>}
  </>;
}

function useHistorySection<K extends keyof HistoryRecords>(section: K) {
  const [cursors, setCursors] = useState<(number | undefined)[]>([undefined]);
  const before = cursors.at(-1);
  const load = useCallback(async () => {
    const page = await api('history_page',{section,before});
    return { ...page, before, items:page.items as HistoryRecords[K] };
  },[section,before]);
  const query = useQuery(load);
  const page = query.data?.before === before ? query.data : undefined;
  return {
    page, pageNumber:cursors.length, busy:query.busy, error:query.error, reload:()=>void query.run(),
    previous:()=>setCursors(current=>current.length>1 ? current.slice(0,-1) : current),
    next:()=>{ const cursor = page?.next; if (cursor != null) setCursors(current=>[...current,cursor]); },
  };
}

function HistoryControls({title, page, busy, ready, hasNext, reload, previous, next}: {
  title:string; page:number; busy:boolean; ready:boolean; hasNext:boolean;
  reload:()=>void; previous:()=>void; next:()=>void;
}) {
  return <div className="row">
    <button className="button secondary" disabled={busy || page===1} aria-label={`${title}上一页`} onClick={previous}>上一页</button>
    <span className="muted">第 {page} 页</span>
    <button className="button secondary" disabled={busy || !ready || !hasNext} aria-label={`${title}下一页`} onClick={next}>下一页</button>
    <button className="button secondary" disabled={busy} aria-label={`刷新${title}`} onClick={reload}><RefreshCw size={15}/>刷新</button>
  </div>;
}

export function History({light, open, initialReport}: {light: boolean; open: OpenRecommendation; initialReport?: number}) {
  const performance = useHistorySection('performance');
  const diagnostics = useHistorySection('diagnostics');
  const operations = useHistorySection('operations');
  const fullExport = useAction();
  const [expandedReport, setExpandedReport] = useState(initialReport);
  const records = diagnostics.page?.items;
  const selectedRow = useRef<HTMLTableRowElement>(null);
  useEffect(() => {
    if (initialReport != null && initialReport === expandedReport) selectedRow.current?.scrollIntoView({block:'start'});
  }, [initialReport,expandedReport,records]);
  const controls = (title:string, source:Pick<typeof performance, 'pageNumber'|'busy'|'previous'|'next'|'reload'> & {page?:{next:number|null}}) =>
    <HistoryControls title={title} page={source.pageNumber} busy={source.busy} ready={!!source.page} hasNext={source.page?.next != null}
      reload={source.reload} previous={source.previous} next={source.next}/>;
  const exportData = () => {
    if (!performance.page || !diagnostics.page || !operations.page) return;
    const snapshot = {performance:performance.page.items, diagnostics:diagnostics.page.items, operations:operations.page.items};
    downloadText(JSON.stringify(snapshot,null,2),'cybergame-history.json','application/json');
  };
  return <>
    <Panel title="性能历史" detail="每 10 秒记录一组 CPU 与内存采样。" action={controls('性能历史',performance)}>
      <Status error={performance.error} busy={performance.busy} empty={performance.page && !performance.page.items.length ? '暂无历史采样。' : undefined}/>
      {!!performance.page?.items.length && <Trend points={[...performance.page.items].reverse()} light={light} maxGapMs={20_000}/>}
      <div className="row">
        <button className="button secondary" disabled={!performance.page || !diagnostics.page || !operations.page} onClick={exportData}><Download size={15}/>导出当前页 JSON</button>
        <button className="button secondary" disabled={fullExport.busy} onClick={()=>void fullExport.run(()=>api('export_history'))}><Download size={15}/>导出全部历史 JSON</button>
      </div>
      <Status error={fullExport.error}/>
      {fullExport.busy && <div className="notice" role="status">正在导出历史记录和游戏会话…</div>}
      {fullExport.result && <div className="notice" role="status">已导出到 <code aria-label="完整历史文件路径">{fullExport.result}</code></div>}
    </Panel>
    <Panel title="诊断记录" detail="评分趋势与报告对应当前页。未知评分在图上留空。" action={controls('诊断记录',diagnostics)}>
      <Status error={diagnostics.error} busy={diagnostics.busy} empty={records?.length === 0 ? '暂无诊断报告。' : undefined}/>
      {!!records?.length && <>
        {records.some(({report})=>report.score != null) && <ScoreTrend records={records} light={light}/>}
        <Table head={['时间','规则评分','有效权重','详情']}>{records.map(item => {
          const expanded = item.at === expandedReport;
          return <Fragment key={item.at}>
            <tr ref={item.at === initialReport ? selectedRow : undefined}><td>{stamp(item.at)}</td><td>{item.report.score ?? '未知'}</td><td>{item.report.coverage}%</td>
              <td><button className="button secondary" aria-expanded={expanded}
                onClick={()=>setExpandedReport(expanded ? undefined : item.at)}>{expanded ? '收起报告' : '查看报告'}</button></td></tr>
            {expanded && <tr><td colSpan={4}><ReportView report={item.report} open={open} change={item.change}/></td></tr>}
          </Fragment>;
        })}</Table>
      </>}
    </Panel>
    <Panel title="操作记录" action={controls('操作记录',operations)}>
      <Status error={operations.error} busy={operations.busy} empty={operations.page && !operations.page.items.length ? '暂无系统修改记录。' : undefined}/>
      {!!operations.page?.items.length && <Table head={['时间','操作','对象','状态','详情']}>{operations.page.items.map(item => <tr key={item.id}><td>{stamp(item.at)}</td><td>{item.action}</td><td className="path" title={item.target}>{item.target}</td><td>{item.status}</td><td><OperationDetail entry={item}/></td></tr>)}</Table>}
    </Panel>
  </>;
}

export function Gaming({light, recordingEnabled, openSettings}: {light: boolean; recordingEnabled: boolean; openSettings: () => void}) {
  const game = useQuery(loadGameState);
  const processes = useQuery(loadGameProcesses,game.data?.active === null);
  const action = useAction();
  const [pid, setPid] = useState('');
  const [search, setSearch] = useState('');
  const [view, setView] = useState<number>();
  const active = game.data?.active;
  const [pages, setPages] = useState<number[]>([]);
  const before = pages.at(-1);
  const viewed = view ?? active;
  const identity = (process: {pid:number; started:number}) => `${process.pid}:${process.started}`;
  const steam = processes.data?.steam;
  const epic = processes.data?.epic;
  const steamCandidates = new Map(steam?.matches.map(match => [identity(match),match.title]));
  const epicCandidates = new Map(epic?.matches.map(match => [identity(match),match.title]));
  const running = processes.data?.processes ?? [];
  const steamDetected = running.filter(process => steamCandidates.has(identity(process)));
  const epicDetected = running.filter(process => !steamCandidates.has(identity(process)) && epicCandidates.has(identity(process)));
  const manual = running.filter(p => !steamCandidates.has(identity(p)) && !epicCandidates.has(identity(p)));
  const accepts = (p: RunningProcess, query: string) => {
    const term = query.trim();
    if (!term) return true;
    if (/^\d+$/.test(term)) return String(p.pid) === term;
    return matches(term, p.name, p.path, steamCandidates.get(identity(p)), epicCandidates.get(identity(p)));
  };
  const filter = (p: RunningProcess) => accepts(p,search);
  const steamOptions = steamDetected.filter(filter);
  const epicOptions = epicDetected.filter(filter);
  const manualOptions = manual.filter(filter);
  const count = steamOptions.length + epicOptions.length + manualOptions.length;
  const selected = running.find(process => identity(process) === pid && filter(process));
  const changeSearch = (value: string) => {
    setSearch(value);
    // A hidden selection must not become recordable again when a filter is cleared.
    if (!selected || !accepts(selected,value)) setPid('');
  };
  const refresh = game.run;
  const windowActive = useContext(WindowActivity);
  useEffect(() => {
    if (!active || !windowActive) return;
    let watching = true;
    const update = async () => {
      const updated = await refresh();
      if (watching && updated?.active === null) setView(current => current ?? active);
    };
    void update();
    const timer = setInterval(() => void update(), 3000);
    return () => { watching = false; clearInterval(timer); };
  }, [active, refresh, windowActive]);
  const run = async () => {
    if (!active && !selected) return;
    if (await action.run(() => active ? api('game_stop') : api('game_start',{pid:selected!.pid, started:selected!.started}))) {
      const updated = await refresh();
      setView(updated?.active ?? active ?? undefined);
    }
  };
  return <>
    <Panel title="游戏会话记录" detail="记录进程 CPU 和工作集、整机 CPU 和内存、最繁忙的 GPU 引擎及可用的 CPU 和 GPU 温度。CPU 温度依赖本机监控程序提供的 WMI 数据。暂不支持 FPS。">
      <Status error={game.error || action.error || (!active && processes.error) || ''} busy={(!game.data && game.busy) || (!active && processes.busy)}/>
      {!active && processes.data?.low_integrity && <div className="notice warn" role="status" aria-label="进程读取受限">
        CyberGame 正在以低完整性权限运行。Windows 可能隐藏部分进程，游戏匹配和手动列表仅包含当前可见的进程。
      </div>}
      {!active && <div className="toolbar game-filter">
        <SearchBox value={search} onChange={changeSearch} label="搜索游戏名、进程名、PID 或路径"/>
        <span role="status" aria-label="进程筛选结果">{processes.data && (count ? `显示 ${count} / ${running.length} 个进程` : '没有匹配的进程')}</span>
        {search && <button className="table-link" onClick={()=>changeSearch('')}>清空搜索</button>}
      </div>}
      <div className="toolbar game-picker">
        {active && game.data ? <div className="recording-target" aria-label="录制进程">
          <strong>{game.data.catalog_game?.title ?? game.data.active_name}</strong>
          {game.data.catalog_game && <span>{game.data.catalog_game.platform} · {game.data.active_name}</span>}
          <span>PID {game.data.active_pid} · {game.data.recording_since != null && stamp(game.data.recording_since)} 开始</span>
        </div> : <>
        <select value={selected ? pid : ''} disabled={!count || processes.busy || action.busy} aria-label="游戏进程" onChange={e => setPid(e.target.value)}><option value="">选择游戏进程</option>
        {!!steamOptions.length && <optgroup label="Steam 安装目录匹配">{steamOptions.map(p => <option key={identity(p)} value={identity(p)}>{steamCandidates.get(identity(p))} · {p.name} · {p.pid}</option>)}</optgroup>}
        {!!epicOptions.length && <optgroup label="Epic 清单匹配">{epicOptions.map(p => <option key={identity(p)} value={identity(p)}>{epicCandidates.get(identity(p))} · {p.name} · {p.pid}</option>)}</optgroup>}
        {!!manualOptions.length && <optgroup label="手动选择进程">{manualOptions.map(p => <option key={identity(p)} value={identity(p)}>{p.name} · {p.pid}</option>)}</optgroup>}
      </select>
        <button className="button secondary" disabled={processes.busy || !game.data} onClick={() => void processes.run()}>刷新进程</button>
        </>}
        <button className="button primary" disabled={!game.data || action.busy || (!active && (!selected || !recordingEnabled || processes.busy || !!processes.error))} onClick={() => void run()}>{active ? '结束记录' : '开始记录'}</button></div>
      {!active && selected && <div className="recording-target" aria-label="待录制进程">
        <strong>{selected.name} · PID {selected.pid}</strong>
        <span className="muted">{selected.path || 'Windows 未提供可执行文件路径'}</span>
      </div>}
      {!active && steam && <p className="muted">{steam.catalog_read ? `已读取 ${steam.installations} 项 Steam 安装记录，匹配 ${steamDetected.length} 个运行进程。` : 'Steam 安装目录不可读取。'}</p>}
      {!active && epic && <p className="muted">{epic.catalog_read ? `已读取 ${epic.installations} 项 Epic 安装记录，匹配 ${epicDetected.length} 个运行进程。` : 'Epic 安装清单不可读取。'} 可手动选择任意可见进程。</p>}
      {!active && !recordingEnabled && <div className="notice">游戏会话记录已关闭。<button className="table-link" onClick={openSettings}>前往设置</button></div>}
      {active && game.data && <div className={game.data.pending ? 'notice warn' : 'notice'} role="status" aria-label="会话写入状态">
        {game.data.paused
          ? <>会话 #{active} 已暂停监控。<button className="table-link" onClick={openSettings}>前往设置</button></>
          : game.data.pending >= game.data.buffer_limit
          ? <>会话 #{active} 已暂停新增采样。缓存已满，{game.data.pending} 条记录等待写入。恢复写入后将继续采样。</>
          : <>正在记录会话 #{active}{game.data.pending > 0 && <> · {game.data.pending} / {game.data.buffer_limit} 条样本等待写入</>}</>}
        {game.data.pending > 0 && <p>采样时会自动重试。退出程序会丢失仍未写入的样本。</p>}
      </div>}
      {active && game.data?.latest && <p className="muted" aria-label="最近保存的进程采样">
        {stamp(game.data.latest.at)} 已保存 · 进程 CPU {percent(game.data.latest.process_cpu)} · 工作集 {bytes(game.data.latest.working_set)}
      </p>}
    </Panel>
    {selected && !active && <GameProfileEditor key={identity(selected)} pid={selected.pid} started={selected.started}/>}
    {game.data?.profile && game.data.active_pid != null && !game.data.paused && <GameHints profile={game.data.profile} pid={game.data.active_pid} point={game.data.pending ? undefined : game.data.latest ?? undefined}/>}
    <Panel title="会话历史">
      <GameHistoryPage key={before ?? 'latest'} before={before} active={active} viewed={viewed} onSelect={setView}
        previous={pages.length ? () => { setView(undefined); setPages(current => current.slice(0,-1)); } : undefined}
        next={cursor => { setView(undefined); setPages(current => [...current,cursor]); }}/>
      {viewed != null && <GameSessionChart key={viewed} id={viewed} light={light} live={viewed === active}/>}
    </Panel>
  </>;
}

function GameHistoryPage({before, active, viewed, onSelect, previous, next}: {
  before?: number; active?: number | null; viewed?: number | null; onSelect: (id:number) => void;
  previous?: () => void; next: (cursor:number) => void;
}) {
  const load = useCallback(() => api('game_catalog',{before}), [before]);
  const query = useQuery(load,true,active != null ? 3000 : 0);
  const cursor = query.data?.next;
  return <>
    <Status error={query.error} busy={query.busy && !query.data} empty={query.data?.sessions.length === 0 ? '暂无会话。' : undefined}/>
    {!!query.data?.sessions.length && <Table head={['游戏 / 进程','开始','结束','采样数']}>{query.data.sessions.map(item => <tr key={item.id}>
      <td><button className="table-link" aria-pressed={viewed === item.id} onClick={() => onSelect(item.id)}>{item.catalog_game?.title ?? item.process}</button>
        {item.catalog_game && <small title={`${item.catalog_game.platform} · ${item.catalog_game.app_id}`}>{item.catalog_game.platform} · {item.process}</small>}
      </td>
      <td>{stamp(item.started)}</td><td>{item.ended ? stamp(item.ended) : item.id === active ? '记录中' : '记录中断'}</td>
      <td>{item.sample_count}</td></tr>)}</Table>}
    {(previous || cursor != null) && <div className="row">
      <button className="button secondary" aria-label="会话历史上一页" disabled={!previous} onClick={previous}>上一页</button>
      <button className="button secondary" aria-label="会话历史下一页" disabled={cursor == null} onClick={()=>cursor != null && next(cursor)}>下一页</button>
    </div>}
  </>;
}

function GameSessionChart({id, light, live}: {id:number; light:boolean; live:boolean}) {
  const [pages, setPages] = useState<number[]>([]);
  const before = pages.at(-1);
  return <GameSampleChart key={before ?? 'latest'} id={id} light={light} live={live && before == null} before={before}
    previous={pages.length ? ()=>setPages(current=>current.slice(0,-1)) : undefined}
    next={cursor=>setPages(current=>[...current,cursor])}/>;
}

function GameSampleChart({id, light, live, before, previous, next}: {
  id:number; light:boolean; live:boolean; before?:number; previous?:()=>void; next:(cursor:number)=>void;
}) {
  const load = useCallback(() => api('game_sample_page',{id,before}), [id,before]);
  const query = useQuery(load,true,live ? 3000 : 0);
  const samples = query.data?.samples ?? [];
  const cursor = query.data?.next;
  const latest = samples.at(-1);
  const sensor = latest?.cpu_sensor;
  const hottest = sensor?.hottest;
  return <>
    <Status error={query.error} busy={query.busy && !query.data} empty={query.data?.samples.length === 0 ? '该会话暂无采样。' : undefined}/>
    {(previous || cursor != null) && <div className="row">
      <button className="button secondary" disabled={!previous} onClick={previous}>较新采样</button>
      <button className="button secondary" disabled={cursor == null} onClick={()=>cursor != null && next(cursor)}>较早采样</button>
    </div>}
    {latest && <>
      <Trend points={samples} light={light} maxGapMs={22_000} gameSensors/>
      {latest.working_set !== undefined && <p className="muted">所选进程 · CPU {percent(latest.process_cpu)} · 内存工作集 {bytes(latest.working_set)}</p>}
      <p className="muted">{before == null ? '最近一条记录' : '本页最后一条记录'} · GPU 引擎 {latest.gpu_load == null ? '不可用' : percent(latest.gpu_load)} · GPU 温度 {latest.gpu_temperature == null ? '不可用' : `${latest.gpu_temperature} °C · ${latest.temperature_device ?? 'GPU'}`}
        {latest.sensor_at != null && <> · 传感器读取时间 {stamp(latest.sensor_at)}</>}</p>
      {latest.cpu_sensor !== undefined && <p className="muted" aria-label="会话 CPU 温度">
        CPU 温度 {hottest
          ? <>{hottest.celsius.toFixed(1)} °C · {hottest.cpu} · {hottest.name} · {hottest.provider}</>
          : sensor ? cpuStatus[sensor.status] : '本次采样暂无有效读数'}
        {sensor && <> · 查询时间 {stamp(sensor.at)}</>}
      </p>}
    </>}
  </>;
}

function GameProfileEditor({pid, started}: {pid:number; started:number}) {
  const load = useCallback(() => api('game_profile',{pid,started}), [pid,started]);
  const query = useQuery(load);
  const action = useAction();
  const [draft, setDraft] = useState<GameProfile>();
  const profile = draft ?? query.data;
  const save = () => {
    if (!draft) return;
    void action.run(async () => {
      query.setData(await api('save_game_profile',{pid,started,profile:draft}));
      setDraft(undefined);
      return '游戏配置已保存';
    });
  };
  return <Panel title="游戏配置" detail="按可执行文件保存。设置从下一次会话开始生效。">
    <Status error={query.error || action.error} busy={query.busy || action.busy} empty={query.data === null ? 'Windows 未提供可执行文件路径，当前进程使用默认配置。' : undefined}/>
    {profile && <div className="settings-list">
      <label><span>游戏采样频率</span><select aria-label="游戏采样频率" value={profile.interval} disabled={action.busy} onChange={event=>setDraft({...profile,interval:Number(event.target.value)})}>{[2,5,10].map(seconds=><option key={seconds} value={seconds}>{seconds} 秒</option>)}</select></label>
      <label><span>资源通知<small>CPU 或内存达到 90%，或驱动报告的 GPU 温度达到 85 °C 时，在当前会话提示。</small></span><input type="checkbox" checked={profile.notifications} disabled={action.busy} onChange={event=>setDraft({...profile,notifications:event.target.checked})}/></label>
      <label><span>后台程序提示<small>显示其他占用至少 5% 整机 CPU 的进程。</small></span><input type="checkbox" checked={profile.background_hint} disabled={action.busy} onChange={event=>setDraft({...profile,background_hint:event.target.checked})}/></label>
      <label><span>电源模式提示<small>显示 Windows 当前活动电源计划。</small></span><input type="checkbox" checked={profile.power_hint} disabled={action.busy} onChange={event=>setDraft({...profile,power_hint:event.target.checked})}/></label>
      <button className="button secondary" disabled={!draft || action.busy} onClick={save}>保存游戏配置</button>
    </div>}
    {action.result && !draft && <div className="notice" role="status">{action.result}</div>}
  </Panel>;
}

const loadGamePower = () => api('tool',{tool:'power',confirmed:false});

function GameHints({profile, pid, point}: {profile:GameProfile; pid:number; point?:GamePoint}) {
  const processes = useQuery(loadProcesses,profile.background_hint,5000);
  const power = useQuery(loadGamePower,profile.power_hint);
  const busy = processes.data?.filter(process=>process.pid !== pid && process.cpu != null && process.cpu >= 5).slice(0,4);
  const alerts = profile.notifications && point ? [
    point.cpu != null && point.cpu >= 90 && `CPU ${percent(point.cpu)}`,
    point.memory != null && point.memory >= 90 && `内存 ${percent(point.memory)}`,
    point.gpu_temperature != null && point.gpu_temperature >= 85 && `GPU ${point.gpu_temperature} °C`,
  ].filter(Boolean) : [];
  return <Panel title="当前游戏配置" detail={`每 ${profile.interval} 秒记录一次 CPU 和内存。GPU 读取约每 10 秒一次。`}>
    {profile.notifications && <div role="status" className={alerts.length ? 'notice' : 'muted'}>{alerts.length ? `资源提醒 · ${alerts.join(' · ')}` : point ? '资源通知已启用，当前读数未触发阈值。' : '正在等待资源读数。'}</div>}
    {profile.background_hint && <><p className="muted">其他高占用进程</p><Status busy={processes.busy && !processes.data} error={processes.error} empty={busy?.length === 0 ? '当前没有达到提示阈值的进程。' : undefined}/>{!!busy?.length && <ul>{busy.map(process=><li key={process.pid}>{process.name} · {percent(process.cpu)}</li>)}</ul>}</>}
    {profile.power_hint && <><p className="muted">Windows 当前电源计划</p><Status busy={power.busy} error={power.error}/>{power.data && <pre>{power.data.trim()}</pre>}</>}
  </Panel>;
}

export function Optimization({go}: {go: (page: 'cleaner' | 'startup' | 'processes' | 'toolbox' | 'history' | 'recovery') => void}) {
  const [plan, setPlan] = useState<OptimizationPlan>();
  const [result, setResult] = useState<OptimizationResult>();
  const [selected, setSelected] = useState(new Set<number>());
  const [step, setStep] = useState<'list'|'review'>('list');
  const [mode, setMode] = useState<CleanupMode>('quarantine');
  const selection = useMemo(() => ({
    files: step === 'review' && mode === 'delete' && plan
      ? plan.items.filter(item => selected.has(item.id) && plan.rules[item.rule_id].level === 'HIGH').map(item => item.id)
      : [],
    pids: [],
  }), [step, mode, plan, selected]);
  const {blocked, approval, control} = useRiskConsent(selection);
  const [work, setWork] = useState<'preview'|'execute'>();
  const [error, setError] = useState('');
  const [page, setPage] = useState(0);
  const [progress, setProgress] = useState<{batch: number; current: number; total: number; target: string | null}>();
  const [cancellation, setCancellation] = useState<'requesting'|'requested'>();
  useEffect(() => {
    const subscription = listen<typeof progress>('optimization-progress', event => setProgress(event.payload));
    return () => { void subscription.then(cleanup => cleanup()).catch(() => {}); };
  }, []);
  const preview = async () => {
    setError(''); setWork('preview'); setPlan(undefined); setResult(undefined); setPage(0);
    try { setPlan(await api('optimize_preview')); setSelected(new Set()); setStep('list'); }
    catch (failure) { setError(message(failure)); }
    finally { setWork(undefined); }
  };
  const execute = async () => {
    if (!plan || step !== 'review' || !selected.size || blocked) return;
    setError(''); setProgress(undefined); setCancellation(undefined); setWork('execute');
    try {
      setResult(await api('optimize_run',{batch:plan.batch,ids:[...selected],confirmed:true,mode,high_risk:approval}));
      setPlan(undefined);
      setStep('list');
      setPage(0);
    } catch (failure) {
      setError(message(failure));
      setStep('list');
    } finally { setWork(undefined); }
  };
  const cancel = async (batch: number) => {
    setCancellation('requesting');
    try {
      setCancellation(await api('optimize_cancel',{batch}) ? 'requested' : undefined);
    } catch (failure) {
      setError(message(failure)); setCancellation(undefined);
    }
  };
  const checked = plan?.items.filter(item => selected.has(item.id)) ?? [];
  const change = (item: OptimizationItem, enabled: boolean) => {
    const next = new Set(selected);
    if (enabled) next.add(item.id); else next.delete(item.id);
    setSelected(next);
  };
  const rows = step === 'review' ? checked : plan?.items ?? [];
  const isolate = (item:OptimizationItem) => mode === 'quarantine' && item.rule_id.startsWith('cleanup.');
  const perPage = 40;
  const pages = Math.max(1, Math.ceil((result?.results.length ?? rows.length) / perPage));
  const count = (status: string) => result?.results.filter(entry => entry.outcome.status === status).length ?? 0;
  const current = progress?.batch === plan?.batch ? progress : undefined;
  return <>
    <Panel title={step === 'review' ? '确认优化项目' : '智能优化中心'} detail="检查本机后选择单项或多项操作，逐项保存结果。"
      action={<div className="row">
        <button className="button secondary" onClick={() => go('history')}>操作日志</button>
        <button className="button secondary" onClick={() => go('recovery')}>打开恢复中心</button>
        <button className="button primary" disabled={!!work} onClick={() => void preview()}>检查可执行项目</button>
      </div>}>
      <Status error={error} busy={work === 'preview'}/>
      {work === 'execute' && <div className="notice">
        <span role="status">{cancellation === 'requested' ? '已请求取消，正在结束当前项目' : '执行中'} · {current?.current ?? 0} / {selected.size}{current?.target ? ` · ${current.target}` : ''}</span>
        <button className="button secondary" disabled={!!cancellation || !current?.target} onClick={()=>current && void cancel(current.batch)}>取消剩余优化</button>
      </div>}
      {!plan && !result && !work && !error && <Status empty="运行检查以获取本机可执行项目。"/>}
      {plan?.notes.map((note,i) => <div className="notice" key={i}>{note}</div>)}
      {plan && <>
        {step === 'list' && <ProtectedTargets groups={plan.blocked}/>}
        <RuleDetails catalog={plan.rules} ids={[
          ...rows.map(item => isolate(item) ? 'cleanup.isolate' : item.rule_id),
          ...(step === 'list' ? plan.blocked.map(group => group.rule_id) : []),
        ]}/>
        {!work && control}
        <div className="toolbar">
          {step === 'list' ? <>
            <select aria-label="批量清理处理方式" value={mode} onChange={event => setMode(event.target.value as CleanupMode)}><option value="delete">永久删除文件</option><option value="quarantine">隔离清理文件</option></select>
            <button className="button secondary" onClick={() => setSelected(new Set(plan.items.filter(item => item.safe).map(item => item.id)))}>选择全部安全检查</button>
            <button className="button secondary" disabled={!selected.size} onClick={() => setSelected(new Set())}>清空选择</button>
            <button className="button primary" disabled={!selected.size || !!work} onClick={() => {setStep('review');setPage(0);}}>查看确认清单</button>
          </> : <>
            <button className="button secondary" disabled={!!work} onClick={() => {setStep('list');setPage(0);}}>返回修改</button>
            <Confirm trigger="执行所选优化" title="执行当前确认清单"
              description={`将执行 ${checked.length} 个项目。${selection.files.length ? `其中 ${selection.files.length} 个文件将被永久删除，无法还原。` : checked.some(isolate) ? '选中的清理文件会被隔离，可在恢复中心还原。' : ''}`}
              run={() => void execute()} disabled={!!work || blocked}/>
          </>}
          <span>已选择 {checked.length} 项 · {mode === 'quarantine' ? '同卷隔离保留文件数据' : `预计删除文件大小 ${bytes(checked.reduce((sum,item) => sum+item.bytes,0))}`}</span>
        </div>
        <Table head={[...(step === 'list' ? ['选择'] : []),'项目','发现 / 目标','预期效果','风险 / 恢复']}>
          {rows.slice(page*perPage,(page+1)*perPage).map(item => <tr key={item.id}>
            {step === 'list' && <td><input type="checkbox" aria-label={`选择优化 ${item.target}`} checked={selected.has(item.id)}
              onChange={event => change(item,event.target.checked)}/></td>}
            <td>{isolate(item) ? '隔离清理文件' : item.name}<small>{item.category} · 可执行</small></td><td className="path" title={item.target}>{item.target}</td>
            <td>{isolate(item) ? '同卷移动到隔离区' : item.effect}{item.bytes > 0 && <small>{bytes(item.bytes)}</small>}</td>
            <td>{isolate(item) ? '需确认' : item.risk}<small>{item.safe ? '无需恢复' : item.reversible || isolate(item) ? '可恢复' : '永久变更'}</small></td>
          </tr>)}
        </Table>
      </>}
      {result && <>
        <div className="notice" role="status">优化结果 · 成功 {count('成功')} · 失败 {count('失败')} · 跳过 {count('跳过')}{result.cancelled > 0 ? ` · 已取消 ${result.cancelled} 项` : ''} · 隔离 {result.isolated} · 已删除文件逻辑大小 {bytes(result.removed)}</div>
        <Table head={['项目','状态','修改','结果']}>{result.results.slice(page*perPage,(page+1)*perPage).map(({item,outcome}) =>
          <tr key={item.id}><td>{item.name}<small>{item.target}</small></td><td>{outcome.status}</td><td>{outcome.changed ? '已修改' : '无'}</td>
            <td>{outcome.detail}{outcome.audit_error && <small>审计结果写入失败 · {outcome.audit_error}</small>}</td></tr>)}</Table>
      </>}
      {pages > 1 && <div className="toolbar"><button className="button secondary" disabled={page === 0} onClick={() => setPage(page-1)}>上一页</button>
        <span>{page+1} / {pages}</span><button className="button secondary" disabled={page+1 >= pages} onClick={() => setPage(page+1)}>下一页</button></div>}
    </Panel>
    <Panel title="分类与原始列表">
      <div className="tool-grid">{([
        ['磁盘空间','单独审阅和清理临时文件。','cleaner'],
        ['启动项','查看当前启动来源和备份项。','startup'],
        ['后台进程','查看运行中的进程及资源占用。','processes'],
        ['系统与电源','运行按需检查并查看原始输出。','toolbox'],
      ] as const).map(([title, detail, target]) => <div className="tool-card" key={title}><h3>{title}</h3><p>{detail}</p><button className="button secondary" onClick={() => go(target)}>查看详情 →</button></div>)}
      <div className="tool-card"><h3>应用与浏览器缓存</h3><p>查看已识别的 VS Code、Edge、Chrome 和 Firefox 缓存。</p><button className="button secondary" onClick={() => go('cleaner')}>查看详情 →</button></div></div>
    </Panel>
  </>;
}

const loadGameRetention = () => api('game_retention');
const retentionLabel = (days: number) => days ? days + ' 天' : '永久';

function GameRetention() {
  const policy = useQuery(loadGameRetention);
  const action = useAction();
  const [preview, setPreview] = useState<GameRetentionPreview>();
  const review = preview?.review;
  const select = useRef<HTMLSelectElement>(null);
  const change = (days: number) => void action.run(async () => {
    setPreview(await api('preview_game_retention', {days}));
    return '';
  });
  const cancel = () => {
    if (preview) {
      // Invalidate the one-use backend preview on both Escape and Cancel.
      void api('set_game_retention', {batch:preview.batch, confirmed:false}).catch(() => {});
      setPreview(undefined);
    }
  };
  const apply = () => {
    if (!preview) return;
    setPreview(undefined);
    void action.run(async () => {
      const days = await api('set_game_retention', {batch:preview.batch, confirmed:true});
      policy.setData(days);
      const {sessions, samples} = preview.review;
      return sessions ? `已清除 ${sessions} 次会话、${samples} 条采样。` : '游戏记录保留期已更新。';
    }).then(saved => { if (!saved) void policy.run(); });
  };
  return <>
    <label>
      <span>游戏记录保留期<small>按录制结束时间计算。正在录制或中断的会话始终保留。</small></span>
      <select ref={select} aria-label="游戏记录保留期" disabled={policy.data == null || policy.busy || action.busy}
        value={review?.days ?? policy.data ?? ''} onChange={e => change(Number(e.target.value))}>
        {policy.data == null && <option value="">读取中</option>}
        {[0,30,90,365].map(days => <option key={days} value={days}>{retentionLabel(days)}</option>)}
      </select>
    </label>
    <Status error={action.error || policy.error}/>
    {policy.error && <button className="button secondary" onClick={() => void policy.run()}>重新读取保留期</button>}
    {action.result && <small role="status">{action.result}</small>}
    <Alert.Root open={!!preview} onOpenChange={open => { if (!open) cancel(); }}>
      {review && <Alert.Portal><Alert.Overlay className="overlay"/><Alert.Content className="dialog"
        onCloseAutoFocus={event => { event.preventDefault(); select.current?.focus(); }}>
        <Alert.Title>更改游戏记录保留期</Alert.Title>
        <Alert.Description asChild>
          <div>
            <p>保留期从「{retentionLabel(review.previous)}」改为「{retentionLabel(review.days)}」。
              {review.days ? '启动时和运行期间每小时，应用会自动清除已过期的完整会话。' : '将停止自动清理，之前清除的记录无法恢复。'}</p>
            {review.sessions > 0
              ? <p>将永久清除 <strong>{review.sessions} 次会话、{review.samples} 条采样</strong>，这些会话均在 {stamp(review.cutoff)} 前结束。如需备份，请先取消并到「优化历史」导出。</p>
              : <p>本次不会清除任何记录。</p>}
          </div>
        </Alert.Description>
        <div className="row end"><Alert.Cancel className="button">取消</Alert.Cancel>
          <button className="button primary" onClick={apply}>{review.sessions ? '确认并永久清除' : '确认更改'}</button>
        </div>
      </Alert.Content></Alert.Portal>}
    </Alert.Root>
  </>;
}

export function Preferences({value, save, busy, error, version, temperature}: {value?: Settings; save: (settings: Settings, approval?: RetentionApproval) => void; busy: boolean; error: string; version?: string; temperature?: Temperature}) {
  const login = useQuery(loadLoginStartup);
  const tray = useQuery(loadTrayReady);
  const changeLogin = useAction();
  const [auditDraft, setAuditDraft] = useState<number>();
  const [pendingDays, setPendingDays] = useState<number>();
  const auditDays = auditDraft ?? value?.audit_retention ?? 0;
  const auditChanged = value != null && auditDays !== value.audit_retention;
  const shortensAudit = auditChanged && auditDays !== 0 && (value.audit_retention === 0 || auditDays < value.audit_retention);
  const setLogin = (enabled: boolean) => void changeLogin.run(async () => {
    login.setData(await api('set_login_startup', {enabled}));
  });
  return <><Panel title="常规"><Status error={error} busy={!value && busy}/>
    <Status error={login.error || changeLogin.error} busy={login.busy || changeLogin.busy}/>
    {tray.data === false && <div className="notice">Windows 通知区域当前不可用。最小化将保留在任务栏，关闭窗口将退出应用。</div>}
    <div className="settings-list">
      {login.data && <label>
        <span>开机启动<small>{login.data === 'other' ? 'Windows 登记的路径与当前程序不同' : '在当前 Windows 用户登录时启动，由系统启动应用设置控制'}</small></span>
        <input type="checkbox" checked={login.data !== 'off'} disabled={changeLogin.busy} onChange={e => setLogin(e.target.checked)}/>
      </label>}
      {login.data === 'other' && <button className="button secondary" disabled={changeLogin.busy} onClick={() => setLogin(true)}>登记当前程序</button>}
      {value && <>
        <label><span>后台运行<small>窗口隐藏或最小化时继续监控和记录</small></span><input type="checkbox" checked={value.background} disabled={busy} onChange={e => save({...value, background:e.target.checked})}/></label>
        <label><span>最小化到托盘<small>通过任务栏通知区域重新打开</small></span><input type="checkbox" checked={value.minimize_to_tray} disabled={busy} onChange={e => save({...value, minimize_to_tray:e.target.checked})}/></label>
        <label><span>关闭按钮行为</span><select aria-label="关闭按钮行为" disabled={busy} value={value.close_to_tray ? 'tray' : 'exit'} onChange={e => save({...value, close_to_tray:e.target.value === 'tray'})}>
          <option value="exit">退出应用</option><option value="tray">隐藏到托盘</option>
        </select></label>
      </>}
    </div>
  </Panel><Panel title="外观与监控" detail="设置保存在本机 SQLite 数据库。">
    {value && <div className="settings-list">
      <ThemePicker value={value} save={save} busy={busy}/>
      <label><span>刷新频率<small>采样 CPU、内存与网络</small></span><select aria-label="刷新频率" disabled={busy} value={value.interval} onChange={e => save({...value, interval:Number(e.target.value)})}>{[500,1000,2000,5000].map(ms => <option key={ms} value={ms}>{ms < 1000 ? '500 毫秒' : `${ms/1000} 秒`}</option>)}</select></label>
      <label><span>性能历史保留期<small>缩短时需确认。之后每次写入都会清理过期样本。</small></span>
        <select aria-label="历史保存" disabled={busy} value={value.retention} onChange={e => {
          const retention = Number(e.target.value);
          if (retention < value.retention) setPendingDays(retention);
          else save({...value, retention});
        }}>{[...new Set([7,14,30,60,90,value.retention])].sort((a,b)=>a-b).map(d => <option key={d} value={d}>{d} 天</option>)}</select>
      </label>
      <Alert.Root open={pendingDays !== undefined} onOpenChange={open => { if (!open) setPendingDays(undefined); }}>
        <Alert.Portal><Alert.Overlay className="overlay"/><Alert.Content className="dialog">
          <Alert.Title>缩短性能历史保留期</Alert.Title>
          <Alert.Description>从 {value.retention} 天改为 {pendingDays} 天后，将立即永久清除超过 {pendingDays} 天的 CPU 和内存样本。游戏会话、诊断报告和操作日志不受影响。需要备份时，请先取消并在优化历史中导出。</Alert.Description>
          <div className="row end"><Alert.Cancel className="button">取消</Alert.Cancel>
            <Alert.Action className="button primary" disabled={busy || pendingDays == null} onClick={() => {
              if (pendingDays != null) save({...value,retention:pendingDays},{confirmed_performance_retention:[value.retention,pendingDays]});
            }}>确认缩短</Alert.Action>
          </div>
        </Alert.Content></Alert.Portal>
      </Alert.Root>
      <label><span>界面动画</span><input type="checkbox" checked={value.animations} disabled={busy} onChange={e => save({...value, animations:e.target.checked})}/></label>
      <label><span>暂停实时监控</span><input type="checkbox" checked={value.paused} disabled={busy} onChange={e => save({...value, paused:e.target.checked})}/></label>
      <label><span>记录游戏会话<small>关闭时结束正在记录的会话，并保存已采集的数据</small></span><input type="checkbox" checked={value.record_games} disabled={busy} onChange={e => save({...value, record_games:e.target.checked})}/></label>
      <GameRetention/>
    </div>}
  </Panel><Panel title="通知" detail="提醒显示在应用右上角的通知菜单。">
    {value && <div className="settings-list">
      <label><span>低磁盘空间提醒<small>剩余空间低于 10%</small></span><input type="checkbox" checked={value.notify_disk} disabled={busy} onChange={e => save({...value,notify_disk:e.target.checked})}/></label>
      <label><span>高资源占用提醒<small>CPU 或物理内存连续 10 秒达到 90%</small></span><input type="checkbox" checked={value.notify_resources} disabled={busy} onChange={e => save({...value,notify_resources:e.target.checked})}/></label>
      <label><span>GPU 高温提醒<small>驱动报告的 GPU 温度达到 85 °C。{value.notify_temperature && (temperature ? ` 当前 ${temperature.degrees} °C · ${temperature.device}` : ' 当前没有可用温度读数。')}</small></span><input type="checkbox" checked={value.notify_temperature} disabled={busy} onChange={e => save({...value,notify_temperature:e.target.checked})}/></label>
    </div>}
  </Panel><Panel title="安全">
    <p className="muted">应用使用当前 Windows 令牌。工具箱可单独为本次检查申请管理员权限。高风险操作在执行前要求确认。</p>
    {value && <div className="settings-list">
      <label><span>操作日志保留期<small>只清除过期且已有结果的审计日志。待核对记录和恢复数据继续保留。</small></span>
        <select aria-label="操作日志保留期" disabled={busy} value={auditDays} onChange={e=>setAuditDraft(Number(e.target.value))}>
          <option value={0}>永久</option>{[30,90,365].map(days=><option key={days} value={days}>{days} 天</option>)}
        </select>
      </label>
      {shortensAudit
        ? <Confirm trigger="应用保留期" title="缩短操作日志保留期" description={`已结束且超过 ${auditDays} 天的审计记录将永久清除。待核对记录可继续查看。`} disabled={busy} run={()=>save({...value,audit_retention:auditDays},{confirmed_audit_retention:true})}/>
        : <button className="button secondary" disabled={busy || !auditChanged} onClick={()=>save({...value,audit_retention:auditDays})}>应用保留期</button>}
    </div>}
  </Panel><About version={version}/></>;
}
