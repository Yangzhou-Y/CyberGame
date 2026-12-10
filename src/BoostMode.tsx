import { useCallback, useEffect, useRef, useState } from 'react';
import * as Alert from '@radix-ui/react-alert-dialog';
import { listen } from '@tauri-apps/api/event';
import { LoaderCircle, TriangleAlert, Zap } from 'lucide-react';
import { api, bytes, message, type BoostPlan, type BoostResult } from './api';

type Phase = 'loading' | 'ready' | 'running' | 'done' | 'error';

export function BoostMode() {
  const [open, setOpen] = useState(false);
  const [phase, setPhase] = useState<Phase>('loading');
  const [plan, setPlan] = useState<BoostPlan>();
  const [picked, setPicked] = useState(new Set<number>());
  const [power, setPower] = useState(true);
  const [progress, setProgress] = useState({current: 0, total: 0});
  const [result, setResult] = useState<BoostResult>();
  const [error, setError] = useState('');
  const token = useRef(0);

  useEffect(() => {
    const subscription = listen<{current: number; total: number}>('optimization-progress', event => setProgress(event.payload));
    return () => { void subscription.then(unlisten => unlisten?.()).catch(() => undefined); };
  }, []);

  const scan = useCallback(async () => {
    const current = ++token.current;
    setPhase('loading');
    setError('');
    setPlan(undefined);
    setResult(undefined);
    setPower(true);
    try {
      const next = await api('boost_preview');
      if (current !== token.current) return;
      setPlan(next);
      setPicked(new Set(next.processes.map(process => process.pid)));
      setPhase('ready');
    } catch (reason) {
      if (current !== token.current) return;
      setError(message(reason));
      setPhase('error');
    }
  }, []);

  const run = useCallback(async () => {
    if (!plan) return;
    const current = token.current;
    setPhase('running');
    setError('');
    setProgress({current: 0, total: picked.size});
    try {
      const next = await api('boost_run', {batch: plan.batch, pids: [...picked], power, confirmed: true});
      if (current !== token.current) return;
      setResult(next);
      setPhase('done');
    } catch (reason) {
      if (current !== token.current) return;
      setError(message(reason));
      setPhase('error');
    }
  }, [plan, picked, power]);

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
      <Alert.Description className="boost-desc">结束空闲后台程序，并把 Windows 电源计划切到高性能。</Alert.Description>
      <div className="boost-body">
        {phase === 'loading' && <div className="notice" role="status"><LoaderCircle size={16} className="spin"/>正在扫描空闲后台程序与电源计划…</div>}
        {phase === 'error' && <div className="notice error" role="alert"><TriangleAlert size={16}/><span>{error}</span></div>}
        {phase === 'ready' && plan && <>
          <div className="boost-metrics">
            <div className="boost-metric"><span>空闲后台程序</span><strong>{plan.processes.length}</strong><small>已选 {picked.size} 个</small></div>
            <div className="boost-metric"><span>当前电源计划</span><strong>{plan.power.name ?? '未知'}</strong><small>切换到高性能（处理器 100%）</small></div>
          </div>
          <label className="boost-toggle"><input type="checkbox" checked={power} onChange={event => setPower(event.target.checked)}/><span>切换到高性能电源计划，并请求 100% 处理器状态</span></label>
          {plan.processes.length > 0
            ? <ul className="boost-list">{plan.processes.map(process => <li key={process.pid}><label className="boost-pick"><input type="checkbox" checked={picked.has(process.pid)} onChange={() => toggle(process.pid)}/><span>{process.name}</span></label><small>{bytes(process.memory)}</small></li>)}</ul>
            : <p className="boost-hint">没有可结束的空闲后台程序。</p>}
          <p className="boost-hint boost-warn">Boost 会立即结束勾选的程序，未保存的数据可能丢失；电源计划可在总览恢复。</p>
          <p className="boost-hint">只处理 Program Files 中无窗口且空闲的程序，系统、安全、输入法、浏览器与本应用不会被结束。</p>
        </>}
        {phase === 'running' && <>
          <div className="boost-progress"><i style={{width: `${percent}%`}}/></div>
          <p className="boost-hint">{progress.current} / {progress.total || '…'}</p>
        </>}
        {phase === 'done' && result && <>
          <div className="boost-metrics">
            <div className="boost-metric"><span>已结束进程</span><strong>{result.ended}</strong><small>{result.failed ? `${result.failed} 个失败` : '全部完成'}</small></div>
            <div className="boost-metric"><span>电源计划</span><strong>{result.power.applied ? '高性能' : '未切换'}</strong><small>{result.power.applied ? '处理器状态 100%' : result.power.requested ? (result.power.error ?? '可稍后重试') : '未勾选'}</small></div>
          </div>
          {result.power.applied && <p className="boost-hint">可在总览的提示条恢复原电源计划。</p>}
        </>}
      </div>
      <div className="row end">
        {phase === 'ready' && <><Alert.Cancel className="button">取消</Alert.Cancel><button className="button primary" disabled={nothing} onClick={() => void run()}>启动 Boost</button></>}
        {phase === 'done' && <Alert.Cancel className="button primary">完成</Alert.Cancel>}
        {(phase === 'loading' || phase === 'running' || phase === 'error') && <Alert.Cancel className="button">关闭</Alert.Cancel>}
      </div>
    </Alert.Content></Alert.Portal>
  </Alert.Root>;
}
