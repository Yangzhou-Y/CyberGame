import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import * as Alert from '@radix-ui/react-alert-dialog';
import { AlertCircle, LoaderCircle, Sparkles } from 'lucide-react';
import { message } from './api';
import type { Skin } from './themes';

export const MotionEnabled = createContext(false);
export const WindowActivity = createContext(true);
export const ThemeSkin = createContext<Skin>('manga');

export function useQuery<T>(load: () => Promise<T>, auto = true, interval = 0, nextDelay?: (value: T | undefined, interval: number) => number) {
  const windowActive = useContext(WindowActivity);
  const shouldPoll = auto && (windowActive || !interval);
  const [data, setData] = useState<T>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const run = useCallback(async () => {
    setBusy(true);
    setError('');
    try { const next = await load(); setData(next); return next; }
    catch (error) { setError(message(error)); return undefined; }
    finally { setBusy(false); }
  }, [load]);
  useEffect(() => {
    if (!shouldPoll) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      const value = await run();
      if (active && interval) timer = setTimeout(tick, nextDelay?.(value, interval) ?? interval);
    };
    void tick();
    return () => { active = false; clearTimeout(timer); };
  }, [shouldPoll, interval, nextDelay, run]);
  return { data, error, busy, run, setData, setError };
}

export function Panel({title, detail, action, children, className = ''}: {title: string; detail?: string; action?: ReactNode; children: ReactNode; className?: string}) {
  return <section className={`panel ${className}`}><div className="panel-title"><div><h2><Sparkles size={15} className="panel-star" aria-hidden="true"/><span>{title}</span></h2>{detail && <p>{detail}</p>}</div>{action}</div>{children}</section>;
}

export function Status({error, busy, empty}: {error?: string; busy?: boolean; empty?: string}) {
  if (error) return <div className="notice error" role="alert"><AlertCircle size={16}/><span>{error}</span></div>;
  if (busy) return <div className="notice" role="status"><LoaderCircle size={16} className="spin"/>正在读取 Windows 数据…</div>;
  if (empty) return <div className="empty">{empty}</div>;
  return null;
}

export function Confirm({trigger, title, description, run, disabled}: {trigger: string; title: string; description: string; run: () => void; disabled?: boolean}) {
  return <Alert.Root><Alert.Trigger asChild><button className="button" disabled={disabled}>{trigger}</button></Alert.Trigger>
    <Alert.Portal><Alert.Overlay className="overlay"/><Alert.Content className="dialog">
      <Alert.Title>{title}</Alert.Title><Alert.Description>{description}</Alert.Description>
      <div className="row end"><Alert.Cancel className="button">取消</Alert.Cancel><Alert.Action className="button primary" onClick={run}>确认执行</Alert.Action></div>
    </Alert.Content></Alert.Portal>
  </Alert.Root>;
}

export function Table({head, children}: {head: string[]; children: ReactNode}) {
  return <div className="table-wrap"><table><thead><tr>{head.map((cell, index) => <th key={index}>{cell}</th>)}</tr></thead><tbody>{children}</tbody></table></div>;
}

export function downloadText(text: string, name: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], {type}));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
