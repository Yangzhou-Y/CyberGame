import { useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { Check, LoaderCircle } from 'lucide-react';
import { api, message, type Report, type ScanProgress } from './api';

const steps = [
  ['health', '系统健康', '读取最近 24 小时内的检查结果'],
  ['power', '电源方案', '读取 Windows 当前电源方案'],
  ['temporary', '临时文件', '只读检查临时目录'],
  ['startup', '启动项', '核对启用状态、执行目标和重复命令'],
  ['performance', '资源负载', '读取容量并分析连续采样记录'],
  ['saving', '保存报告', '正在写入本地历史记录'],
] as const;

type Progress = {
  id: number;
  stage: typeof steps[number][0];
  scan: ScanProgress | null;
};
type State =
  | {kind:'idle' | 'cancelled'}
  | {kind:'running'; progress?: Progress; stopping?: boolean; cancelError?: string}
  | {kind:'failed'; error:string}
  | {kind:'done'; report:Report};

// The app owns the request across page changes. Only the active request may
// update the view, including late events or a response to the cancel button.
export function useDiagnosticRun() {
  const [state, setState] = useState<State>({kind:'idle'});
  const active = useRef<symbol | null>(null);
  const start = async (readUpdate = false) => {
    if (active.current) return;
    const token = Symbol();
    active.current = token;
    setState({kind:'running'});
    let stopListening: (() => void) | undefined;
    try {
      if (readUpdate) await api('tool', {tool:'update_state',confirmed:false});
      stopListening = await listen<Progress>('diagnostic-progress', ({payload}) => {
        if (active.current !== token) return;
        setState(previous => previous.kind === 'running' && !previous.stopping
          ? {...previous,progress:payload} : previous);
      });
      const report = await api('diagnostics');
      setState(report ? {kind:'done',report} : {kind:'cancelled'});
    } catch (error) {
      setState({kind:'failed',error:message(error)});
    } finally {
      active.current = null;
      stopListening?.();
    }
  };
  const cancel = async () => {
    if (state.kind !== 'running' || !state.progress || state.stopping || state.progress.stage === 'saving') return;
    const token = active.current;
    setState({...state,stopping:true,cancelError:undefined});
    try {
      const accepted = await api('cancel_diagnosis',{id:state.progress.id});
      if (!accepted && active.current === token) {
        setState({...state,progress:{...state.progress,stage:'saving',scan:null}});
      }
    } catch (error) {
      if (active.current === token) setState({...state,cancelError:message(error)});
    }
  };
  return {state, busy:state.kind === 'running', start, cancel};
}

export type DiagnosticRun = ReturnType<typeof useDiagnosticRun>;

export function DiagnosticProgress({run}: {run:DiagnosticRun}) {
  const {state} = run;
  if (state.kind !== 'running') return null;
  const {progress, stopping, cancelError} = state;
  const current = steps.findIndex(step => step[0] === progress?.stage);
  const scan = progress?.scan;
  return <div className="diagnostic-progress" aria-label="诊断进度">
    <div className="row between">
      <div role="status">
        <strong><LoaderCircle size={16} className="spin"/>
          {stopping ? '正在取消诊断' : current < 0 ? '正在准备诊断' : steps[current][2]}
        </strong>
        {scan && <small>已检查 {scan.entries_checked} 项，发现 {scan.candidates} 个候选文件。仅统计，不会删除。</small>}
      </div>
      <button className="button secondary" onClick={() => void run.cancel()}
        disabled={!progress || stopping || progress.stage === 'saving'}>取消诊断</button>
    </div>
    <ol aria-label="检测步骤">{steps.map(([key,label],index) =>
      <li key={key} aria-current={index === current ? 'step' : undefined} className={index < current ? 'complete' : undefined}>
        {index < current ? <Check size={14} aria-label="已完成"/> : <span>{index+1}</span>}{label}
      </li>)}</ol>
    {cancelError && <div className="notice error" role="alert">{cancelError}</div>}
  </div>;
}
