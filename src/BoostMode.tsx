import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RuleDetails, useRiskConsent } from './OptimizationRules';
import * as Alert from '@radix-ui/react-alert-dialog';
import { listen } from '@tauri-apps/api/event';
import { LoaderCircle, TriangleAlert, Zap } from 'lucide-react';
import { api, bytes, message, type BoostPlan, type BoostResult } from './api';

type Phase = 'loading' | 'ready' | 'running' | 'done' | 'error';

export function BoostMode({active,refresh}:{active:boolean;refresh:()=>void}) {
  const [open, setOpen] = useState(false);
  const [phase, setPhase] = useState<Phase>('loading');
  const [plan, setPlan] = useState<BoostPlan>();
  const [picked, setPicked] = useState(new Set<number>());
  const [power, setPower] = useState(false);
  const [progress, setProgress] = useState({current: 0, total: 0});
  const [result, setResult] = useState<BoostResult>();
  const [error, setError] = useState('');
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
    setPower(false);
    try {
      const next = await api('boost_preview');
      if (current !== token.current) return;
      setPlan(next);
      setPicked(new Set());
      setPhase('ready');
    } catch (reason) {
      if (current !== token.current) return;
      setError(message(reason));
      setPhase('error');
    }
  }, []);

  const selection = useMemo(() => ({files:[], pids:[...picked]}), [picked]);
  const {blocked, approval, control} = useRiskConsent(selection);
  const run = useCallback(async () => {
    if (!plan || blocked) return;
    const current = token.current;
    setPhase('running');
    setError('');
    setProgress({current: 0, total: picked.size});
    try {
      const next = await api('boost_run', {batch: plan.batch, pids: [...picked], power, confirmed: true, high_risk:approval});
      if (current !== token.current) return;
      setResult(next);
      setPhase('done');
    } catch (reason) {
      if (current !== token.current) return;
      setError(message(reason));
      setPhase('error');
    }
    finally { refresh(); }
  }, [refresh, plan, picked, power, blocked, approval]);

  const toggle = (pid: number) => setPicked(current => {
    const next = new Set(current);
    if (next.has(pid)) next.delete(pid); else next.add(pid);
    return next;
  });

  const nothing = !!plan && picked.size === 0 && !power;
  const percent = progress.total ? Math.min(100, Math.round(progress.current / progress.total * 100)) : 0;

  return <Alert.Root open={open} onOpenChange={next => { if (!next && phase === 'running') return; setOpen(next); if (next) void scan(); }}>
    <Alert.Trigger asChild><button className="button secondary"><Zap size={16}/> Boost 模式</button></Alert.Trigger>
    <Alert.Portal><Alert.Overlay className="overlay"/><Alert.Content className="dialog boost-dialog">
      <Alert.Title>Boost 模式</Alert.Title>
      <Alert.Description className="boost-desc">可单独选择结束后台程序或切换到临时高性能计划。</Alert.Description>
      <div className="boost-body">
        {phase === 'loading' && <div className="notice" role="status"><LoaderCircle size={16} className="spin"/>正在扫描空闲后台程序与电源计划…</div>}
        {phase === 'error' && <div className="notice error" role="alert"><TriangleAlert size={16}/><span>{error}</span></div>}
        {phase === 'ready' && plan && <>
          <div className="boost-metrics">
            <div className="boost-metric"><span>空闲后台程序</span><strong>{plan.processes.length}</strong><small>已选 {picked.size} 个</small></div>
            <div className="boost-metric"><span>当前电源计划</span><strong>{plan.power.name ?? '未知'}</strong><small>可选临时高性能计划</small></div>
          </div>
          <label className="boost-toggle"><input type="checkbox" disabled={active || !plan.power.id} checked={power} onChange={event => setPower(event.target.checked)}/><span>{active ? '请先在总览恢复上次的 Boost 计划' : '使用独立高性能计划，接通电源时最低处理器状态 100%，可能增加功耗和温度'}</span></label>
          {plan.processes.length > 0
            ? <ul className="boost-list">{plan.processes.map(process => <li key={process.pid}><label className="boost-pick"><input type="checkbox" checked={picked.has(process.pid)} onChange={() => toggle(process.pid)}/><span title={process.path}>{process.name} · PID {process.pid}</span></label><small>{bytes(process.memory)}</small></li>)}</ul>
            : <p className="boost-hint">没有可结束的空闲后台程序。</p>}
          <p className="boost-hint boost-warn">{picked.size ? <>将立即结束 {picked.size} 个进程，未保存的数据可能丢失。</> : '未选择要结束的进程。'}{power && '临时电源计划可在总览恢复。'}</p>
          <p className="boost-hint">仅列出 Program Files 中无可见窗口的空闲候选，请按名称、路径和 PID 核对。</p>
          <RuleDetails catalog={plan.rules} ids={[
            ...(picked.size ? ['process.stop'] : []), ...(power ? ['power.boost'] : []),
          ]}/>
          {control}
        </>}
        {phase === 'running' && <>
          <div className="boost-progress"><i style={{width: `${percent}%`}}/></div>
          <p className="boost-hint">{progress.current} / {progress.total || '…'}</p>
        </>}
        {phase === 'done' && result && <>
          <div className="boost-metrics">
            <div className="boost-metric"><span>已结束进程</span><strong>{result.ended}</strong><small>{result.failed ? `${result.failed} 个失败` : '全部完成'}</small></div>
            <div className="boost-metric"><span>电源计划</span><strong>{result.power.applied ? '高性能' : '未切换'}</strong><small>{result.power.applied ? '接电时最低处理器状态 100%' : result.power.requested ? (result.power.error ?? '可稍后重试') : '未勾选'}</small></div>
          </div>
          {result.power.applied && <p className="boost-hint">可在总览的提示条恢复原电源计划。</p>}
        </>}
      </div>
      <div className="row end">
        {phase === 'ready' && <><Alert.Cancel className="button">取消</Alert.Cancel><button className="button primary" disabled={nothing || blocked} onClick={() => void run()}>启动 Boost</button></>}
        {phase === 'done' && <Alert.Cancel className="button primary">完成</Alert.Cancel>}
        {(phase === 'loading' || phase === 'error') && <Alert.Cancel className="button">关闭</Alert.Cancel>}
      </div>
    </Alert.Content></Alert.Portal>
  </Alert.Root>;
}
