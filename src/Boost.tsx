import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ProtectedTargets, RuleDetails, useRiskConsent } from './OptimizationRules';
import * as Alert from '@radix-ui/react-alert-dialog';
import { listen } from '@tauri-apps/api/event';
import { LoaderCircle, Sparkles, TriangleAlert } from 'lucide-react';
import { api, bytes, message, type OneClickPlan, type OptimizationResult } from './api';

type Phase = 'loading' | 'ready' | 'running' | 'done' | 'error';
type Mode = 'suppress' | 'end';

export function Boost({refresh}:{refresh:()=>void}) {
  const [page,setPage] = useState(0);
  const pageSize = 50;
  const [files,setFiles] = useState(new Set<number>());
  const [open, setOpen] = useState(false);
  const [phase, setPhase] = useState<Phase>('loading');
  const [plan, setPlan] = useState<OneClickPlan>();
  const [error, setError] = useState('');
  const [progress, setProgress] = useState({current: 0, total: 0});
  const [result, setResult] = useState<OptimizationResult>();
  const [picked, setPicked] = useState(new Set<number>());
  const [mode, setMode] = useState<Mode>('suppress');
  const [runMode, setRunMode] = useState<Mode>('suppress');
  const selection = useMemo(() => ({
    files:[...files], pids:mode === 'end' ? [...picked] : [],
  }), [files, picked, mode]);
  const {blocked, approval, control} = useRiskConsent(selection);
  const token = useRef(0);

  useEffect(() => {
    const subscription = listen<{batch:number;current: number; total: number}>('optimization-progress', event => { if(event.payload.batch===plan?.batch) setProgress(event.payload); });
    return () => { void subscription.then(unlisten => unlisten?.()).catch(() => undefined); };
  }, [plan?.batch]);

  const scan = useCallback(async () => {
    const current = ++token.current;
    setPhase('loading');
    setError('');
    setPlan(undefined);
    setResult(undefined);
    setMode('suppress'); setFiles(new Set()); setPage(0);
    try {
      const next = await api('one_click_preview');
      if (current !== token.current) return;
      setPlan(next);
      setPicked(new Set(next.processes.filter(process => process.recommended).map(process => process.pid)));
      setPhase('ready');
    } catch (reason) {
      if (current !== token.current) return;
      setError(message(reason));
      setPhase('error');
    }
  }, []);

  const run = useCallback(async () => {
    if (!plan || blocked) return;
    const current = token.current;
    setRunMode(mode);
    setPhase('running');
    setError('');
    setProgress({current: 0, total: files.size + picked.size});
    try {
      const next = await api('one_click_run', {batch: plan.batch, pids: [...picked], files:[...files], mode, confirmed: true, high_risk:approval});
      if (current !== token.current) return;
      setResult(next);
      setPhase('done');
    } catch (reason) {
      if (current !== token.current) return;
      setError(message(reason));
      setPhase('error');
    }
    finally { refresh(); }
  }, [refresh, plan, picked, files, mode, blocked, approval]);

  const toggle = (pid: number) => setPicked(current => {
    const next = new Set(current);
    if (next.has(pid)) next.delete(pid); else next.add(pid);
    return next;
  });

  const deleted = result?.results.filter(entry => entry.item.category !== '后台进程整理' && entry.outcome.status === '成功').length ?? 0;
  const processResults = result?.results.filter(entry => entry.item.category === '后台进程整理' && entry.outcome.status === '成功') ?? [];
  const suppressed = processResults.filter(entry => entry.item.reversible).length;
  const ended = processResults.filter(entry => !entry.item.reversible).length;
  const failed = result?.results.filter(entry => entry.outcome.status !== '成功' || entry.outcome.audit_error).length ?? 0;
  const idle = !!plan && files.size === 0 && picked.size === 0;
  const percent = progress.total ? Math.min(100, Math.round(progress.current / progress.total * 100)) : 0;

  return <Alert.Root open={open} onOpenChange={next => { if (!next && phase === 'running') return; setOpen(next); if (next) void scan(); }}>
    <Alert.Trigger asChild><button className="button primary"><Sparkles size={16}/> 一键优化</button></Alert.Trigger>
    <Alert.Portal><Alert.Overlay className="overlay"/><Alert.Content className="dialog boost-dialog">
      <Alert.Title>一键优化</Alert.Title>
      <Alert.Description className="boost-desc">先预览，再清理可回收文件并整理空闲后台程序。</Alert.Description>
      <div className="boost-body">
        {phase === 'loading' && <div className="notice" role="status"><LoaderCircle size={16} className="spin"/>正在扫描可清理的文件和空闲后台进程…</div>}
        {phase === 'error' && <div className="notice error" role="alert"><TriangleAlert size={16}/><span>{error}</span></div>}
        {phase === 'ready' && plan && <>
          <div className="boost-metrics">
            <div className="boost-metric"><span>可清理文件</span><strong>{plan.files.count}</strong><small>{bytes(plan.files.bytes)}</small></div>
            <div className="boost-metric"><span>可整理进程</span><strong>{plan.processes.length}</strong><small>已选 {picked.size} 个</small></div>
          </div>
          {plan.files.count > 0 && <details>
            <summary>永久删除文件（已选 {files.size} / {plan.files.count}，不可恢复）</summary>
            <label className="boost-toggle"><input type="checkbox" checked={files.size===plan.files.count} onChange={e=>setFiles(new Set(e.target.checked ? plan.files.items.map(f=>f.id) : []))}/>选择全部文件</label>
            <ul className="boost-list">{plan.files.items.slice(page * pageSize,(page+1) * pageSize).map(f=><li key={f.id}><label className="boost-pick"><input type="checkbox" checked={files.has(f.id)} onChange={()=>setFiles(current=>{
              const next=new Set(current);
              if(next.has(f.id)) next.delete(f.id); else next.add(f.id);
              return next;
            })}/><span>{f.path} · {bytes(f.size)}</span></label></li>)}</ul>
            {plan.files.count > pageSize && <div className="row">
              <button type="button" className="button" disabled={!page} onClick={()=>setPage(page-1)}>上一页</button>
              <span>{page+1} / {Math.ceil(plan.files.count/pageSize)}</span>
              <button type="button" className="button" disabled={(page+1)*pageSize>=plan.files.count} onClick={()=>setPage(page+1)}>下一页</button>
            </div>}
          </details>}
          <div className="boost-mode" role="group" aria-label="后台进程处理方式">
            <button type="button" aria-pressed={mode === 'suppress'} className={mode === 'suppress' ? 'active' : ''} onClick={() => setMode('suppress')}>压制 · 可恢复</button>
            <button type="button" aria-pressed={mode === 'end'} className={mode === 'end' ? 'active' : ''} onClick={() => {if(mode!=='end') setPicked(new Set()); setMode('end');}}>结束 · 立即释放</button>
          </div>
          {plan.processes.length > 0
            ? <ul className="boost-list">{plan.processes.map(process => <li key={process.pid}><label className="boost-pick"><input type="checkbox" checked={picked.has(process.pid)} onChange={() => toggle(process.pid)}/><span title={process.path}>{process.name} · PID {process.pid}</span>{process.recommended && <em className="boost-tag">推荐</em>}</label><small>{bytes(process.memory)}</small></li>)}</ul>
            : <p className="boost-hint">没有需要整理的后台进程。</p>}
          <p className="boost-hint">默认推荐压制更新器与助手。切换到结束模式后请重新勾选。</p>
          <p className="boost-hint">仅列出 Program Files 中无可见窗口的空闲候选，请核对 PID 和路径。</p>
          <p className="boost-hint boost-warn">将永久删除 {files.size} 个文件，{mode==='end' ? '结束' : '压制'} {picked.size} 个进程。</p>
          {mode === 'suppress'
            ? <p className="boost-hint">压制只降低到空闲优先级并尝试启用效率模式，不关闭程序；完成后可在总览一键恢复。</p>
            : <p className="boost-hint">结束进程可能丢失未保存的数据，需手动重新打开程序。</p>}
          {plan.notes.filter(note => !note.includes('拒绝访问')).map(note => <p className="boost-hint" key={note}>{note}</p>)}
          {plan.notes.some(note => note.includes('拒绝访问')) && <p className="boost-hint">部分系统缓存目录需要管理员权限，已自动跳过。</p>}
          <ProtectedTargets groups={plan.blocked}/>
          <RuleDetails catalog={plan.rules} ids={[
            ...plan.blocked.map(group => group.rule_id),
            ...plan.files.items.filter(item => files.has(item.id)).map(item => item.rule_id),
            ...(picked.size ? [mode === 'end' ? 'process.stop' : 'process.suppress'] : []),
          ]}/>
          {control}
          {idle && <p className="boost-hint">{plan.files.count || plan.processes.length ? '尚未选择要执行的项目。' : '没有可执行的项目。'}</p>}
        </>}
        {phase === 'running' && <>
          <div className="boost-progress"><i style={{width: `${percent}%`}}/></div>
          <p className="boost-hint">{progress.current} / {progress.total || '…'}</p>
        </>}
        {phase === 'done' && result && <>
          <div className="boost-metrics">
            <div className="boost-metric"><span>释放空间</span><strong>{bytes(result.removed)}</strong><small>{deleted} 个文件已删除</small></div>
            <div className="boost-metric">
              <span>{runMode === 'suppress' ? '已压制进程' : '结束后台进程'}</span>
              <strong>{runMode === 'suppress' ? suppressed : ended}</strong>
              <small>{failed ? `${failed} 个跳过、失败或记录异常` : runMode === 'suppress' ? '可在总览恢复' : '全部完成'}</small>
            </div>
          </div>
          {result.cancelled > 0 && <p className="boost-hint">已取消 {result.cancelled} 项，其余结果见优化历史。</p>}
          <p className="boost-hint">请在优化历史中查看各项结果。</p>
          {runMode === 'suppress' && suppressed > 0 && <p className="boost-hint">已压制的进程仍在运行，可在总览的提示条一键恢复。</p>}
        </>}
      </div>
      <div className="row end">
        {phase === 'ready' && <><Alert.Cancel className="button">取消</Alert.Cancel><button className="button primary" disabled={idle || blocked} onClick={() => void run()}>{files.size || (mode==='end' && picked.size) ? '确认执行所选操作' : '开始优化'}</button></>}
        {phase === 'running' && plan && <button className="button" onClick={()=>void api('optimize_cancel',{batch:plan.batch}).catch(reason=>setError(message(reason)))}>取消剩余优化</button>}
        {phase === 'running' && error && <span role="alert">{error}</span>}
        {phase === 'done' && <Alert.Cancel className="button primary">完成</Alert.Cancel>}
        {(phase === 'loading' || phase === 'error') && <Alert.Cancel className="button">关闭</Alert.Cancel>}
      </div>
    </Alert.Content></Alert.Portal>
  </Alert.Root>;
}
