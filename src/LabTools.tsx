import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, PointerEvent as ReactPointerEvent, WheelEvent as ReactWheelEvent } from 'react';
import { createPortal } from 'react-dom';
import { Keyboard, Maximize, MousePointer2, Play, RotateCcw, X } from 'lucide-react';

/* ========================================================================== *
 *  Hardware Lab overlays — screen / refresh, keyboard, mouse and GPU stress
 *  All tests run entirely inside the CyberGame window. Nothing is installed,
 *  uploaded or left running after an overlay closes.
 * ========================================================================== */

function useCloseRef(onClose: () => void) {
  const ref = useRef(onClose);
  ref.current = onClose;
  return ref;
}

// These tests are portals outside #root. Keep the covered app out of the
// tab order until the test ends, even when a slide requests fullscreen.
function useLabFocus(testKeyboard = false) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    const app = document.getElementById('root');
    if (!dialog || !app) return;
    const opener = document.activeElement;
    const wasInert = app.inert;
    app.inert = true;
    dialog.focus({preventScroll:true});
    const cycle = (event: KeyboardEvent) => {
      // Tab is one of the physical keys being checked in the keyboard test.
      if (testKeyboard || event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey) return;
      const buttons = Array.from(dialog.querySelectorAll<HTMLButtonElement>('button:enabled'));
      if (!buttons.length) return;
      const current = buttons.findIndex(button => button === document.activeElement);
      const index = current < 0 ? (event.shiftKey ? buttons.length - 1 : 0)
        : (current + (event.shiftKey ? -1 : 1) + buttons.length) % buttons.length;
      event.preventDefault();
      buttons[index].focus();
    };
    window.addEventListener('keydown', cycle, true);
    return () => {
      window.removeEventListener('keydown', cycle, true);
      app.inert = wasInert;
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({preventScroll:true});
    };
  }, [testKeyboard]);
  return ref;
}

async function toggleFullscreen(root: HTMLElement | null) {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else if (root) await root.requestFullscreen();
  } catch {
    // The overlay already fills the app window; fullscreen is an enhancement.
  }
}

async function leaveFullscreen() {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
  } catch {
    // Ignore: the window may already have left fullscreen.
  }
}

/* ---------------------------- screen / pixels ----------------------------- */

type ScreenSlide = { name: string; hint: string; style: CSSProperties };

const SCREEN_SLIDES: ScreenSlide[] = [
  { name: '纯黑', hint: '坏点、亮点、背光漏光与边缘泛白', style: { background: '#000000' } },
  { name: '纯白', hint: '暗点、灰尘、污渍与色温一致性', style: { background: '#FFFFFF' } },
  { name: '红色', hint: '红色子像素是否缺失或偏色', style: { background: '#FF0000' } },
  { name: '绿色', hint: '绿色子像素是否缺失或偏色', style: { background: '#00FF00' } },
  { name: '蓝色', hint: '蓝色子像素是否缺失或偏色', style: { background: '#0000FF' } },
  { name: '中灰', hint: '对比度、暗角与亮度均匀性', style: { background: '#808080' } },
  { name: '灰阶渐变', hint: '检查色带、断层与灰阶过渡', style: { background: 'linear-gradient(90deg,#000 0%,#fff 100%)' } },
  { name: '彩色渐变', hint: '检查色阶、色偏和渐变断层', style: { background: 'linear-gradient(90deg,#ff0000,#ffff00,#00ff00,#00ffff,#0000ff,#ff00ff,#ff0000)' } },
  { name: '棋盘格', hint: '锐度、摩尔纹与像素响应', style: { background: 'repeating-conic-gradient(#fff 0% 25%,#000 0% 50%) 0 0 / 36px 36px' } },
  { name: '1px 网格', hint: '细线是否完整、是否存在缩放模糊', style: { background: 'linear-gradient(#fff 1px,transparent 1px) 0 0 / 24px 24px,linear-gradient(90deg,#fff 1px,transparent 1px) 0 0 / 24px 24px,#080a10' } },
];

export function ScreenTestOverlay({ mode, refreshHz, onClose }: { mode: 'pixels' | 'motion'; refreshHz?: number | null; onClose: () => void }) {
  return createPortal(mode === 'motion'
    ? <RefreshMotionTest refreshHz={refreshHz} onClose={onClose} />
    : <PixelTest onClose={onClose} />, document.body);
}

function PixelTest({ onClose }: { onClose: () => void }) {
  const [index, setIndex] = useState(0);
  const rootRef = useLabFocus();
  const closeRef = useCloseRef(onClose);
  const close = () => { void leaveFullscreen(); closeRef.current(); };
  const next = () => setIndex(current => (current + 1) % SCREEN_SLIDES.length);
  const previous = () => setIndex(current => (current - 1 + SCREEN_SLIDES.length) % SCREEN_SLIDES.length);

  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); void leaveFullscreen(); closeRef.current(); }
      else if (event.key === 'ArrowRight' || ((event.key === ' ' || event.key === 'Enter') && !(event.target instanceof HTMLButtonElement))) {
        event.preventDefault();
        setIndex(current => (current + 1) % SCREEN_SLIDES.length);
      }
      else if (event.key === 'ArrowLeft') { event.preventDefault(); setIndex(current => (current - 1 + SCREEN_SLIDES.length) % SCREEN_SLIDES.length); }
    };
    window.addEventListener('keydown', keys, true);
    return () => window.removeEventListener('keydown', keys, true);
  }, []);

  const slide = SCREEN_SLIDES[index];
  return <div className="lab-screen-overlay" ref={rootRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label={`屏幕巡检：${slide.name}`}>
    <div className="lab-screen-stage" style={slide.style} onClick={next} title="点击切换到下一项"/>
    <div className="lab-screen-hud">
      <div className="lab-screen-title"><b>{slide.name}</b><span>{slide.hint}</span></div>
      <div className="lab-screen-actions">
        <span className="lab-screen-step">{index + 1} / {SCREEN_SLIDES.length}</span>
        <button className="lab-btn" onClick={previous}>上一步</button>
        <button className="lab-btn" onClick={next}>下一步 →</button>
        <button className="lab-btn" onClick={() => void toggleFullscreen(rootRef.current)}><Maximize/>全屏</button>
        <button className="lab-btn" onClick={close}><X/>退出 <kbd>Esc</kbd></button>
      </div>
    </div>
  </div>;
}

function RefreshMotionTest({ refreshHz, onClose }: { refreshHz?: number | null; onClose: () => void }) {
  const rootRef = useLabFocus();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const closeRef = useCloseRef(onClose);
  const [stats, setStats] = useState({ fps: 0, frameMs: 0, frames: 0, elapsedMs: 0 });
  const close = () => { void leaveFullscreen(); closeRef.current(); };

  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); void leaveFullscreen(); closeRef.current(); }
    };
    window.addEventListener('keydown', keys, true);
    return () => window.removeEventListener('keydown', keys, true);
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const context = canvas.getContext('2d');
    if (!context) return;
    let raf = 0;
    let disposed = false;
    const start = performance.now();
    let report = start;
    let framesInWindow = 0;
    let totalFrames = 0;
    let lastFrame = start;
    let frameMs = 0;

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const width = Math.max(1, Math.round(canvas.clientWidth * dpr));
      const height = Math.max(1, Math.round(canvas.clientHeight * dpr));
      if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
      return { width: canvas.clientWidth, height: canvas.clientHeight, dpr };
    };

    const draw = (now: number) => {
      if (disposed) return;
      const { width, height, dpr } = resize();
      context.setTransform(dpr, 0, 0, dpr, 0, 0);
      context.fillStyle = '#000';
      context.fillRect(0, 0, width, height);
      // A white saucer moves at a constant speed. Stutters and frame pacing
      // show up against the fixed tick marks; FPS is measured separately.
      const travel = width + 180;
      const x = (((now - start) * 0.52) % travel) - 90;
      const y = height * 0.46;
      context.fillStyle = '#232833';
      context.fillRect(0, y + 56, width, 1);
      for (let tick = 0; tick < width; tick += 96) context.fillRect(tick, y + 51, 1, 11);
      context.save();
      context.shadowColor = 'rgba(100,190,255,.85)';
      context.shadowBlur = 28;
      context.fillStyle = '#F5FBFF';
      context.beginPath();
      context.ellipse(x, y, 50, 19, 0, 0, Math.PI * 2);
      context.fill();
      context.restore();
      context.fillStyle = '#B9DCFF';
      context.beginPath();
      context.arc(x, y - 7, 22, Math.PI, 0);
      context.fill();
      context.fillStyle = '#0A84FF';
      context.fillRect(x - 31, y + 3, 62, 5);
      context.fillStyle = '#03060C';
      context.fillRect(x - 27, y + 11, 54, 3);
      context.fillStyle = 'rgba(255,255,255,.34)';
      context.font = '11px "Segoe UI",sans-serif';
      context.fillText('CYBERGAME · FRAME PACING TEST', 16, height - 58);

      const delta = Math.max(0.01, now - lastFrame);
      lastFrame = now;
      frameMs = frameMs === 0 ? delta : frameMs * 0.9 + delta * 0.1;
      framesInWindow += 1;
      totalFrames += 1;
      if (now - report >= 500) {
        const elapsed = now - start;
        setStats({ fps: framesInWindow * 1000 / (now - report), frameMs, frames: totalFrames, elapsedMs: elapsed });
        framesInWindow = 0;
        report = now;
      }
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => { disposed = true; cancelAnimationFrame(raf); };
  }, []);

  return <div className="lab-screen-overlay lab-screen-motion" ref={rootRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label="刷新率与运动测试">
    <canvas ref={canvasRef} aria-label="水平运动的白色飞碟"/>
    <div className="lab-screen-hud">
      <div className="lab-screen-title"><b>刷新率 / 运动测试</b><span>观察白色飞碟是否顺滑、有无撕裂或停顿。测得的是当前 WebView2 的呈现帧率，窗口后台或被限速时会下降。</span></div>
      <div className="lab-screen-actions">
        <span className="lab-screen-step">实测 <b>{stats.fps.toFixed(1)}</b> FPS</span>
        <span className="lab-screen-step">帧间隔 <b>{stats.frameMs.toFixed(1)}</b> ms</span>
        <span className="lab-screen-step">{refreshHz ? `适配器报告 ${refreshHz} Hz` : '当前屏幕'}</span>
        <button className="lab-btn" onClick={() => void toggleFullscreen(rootRef.current)}><Maximize/>全屏</button>
        <button className="lab-btn" onClick={close}><X/>退出 <kbd>Esc</kbd></button>
      </div>
    </div>
  </div>;
}

/* ------------------------------- keyboard -------------------------------- */

type KbKey = { code: string; label: string; w?: number };

const KB_ROWS: KbKey[][] = [
  [
    { code: 'Escape', label: 'Esc' }, { code: 'F1', label: 'F1' }, { code: 'F2', label: 'F2' }, { code: 'F3', label: 'F3' }, { code: 'F4', label: 'F4' },
    { code: 'F5', label: 'F5' }, { code: 'F6', label: 'F6' }, { code: 'F7', label: 'F7' }, { code: 'F8', label: 'F8' },
    { code: 'F9', label: 'F9' }, { code: 'F10', label: 'F10' }, { code: 'F11', label: 'F11' }, { code: 'F12', label: 'F12' },
  ],
  [
    { code: 'Backquote', label: '` ~' }, { code: 'Digit1', label: '1' }, { code: 'Digit2', label: '2' }, { code: 'Digit3', label: '3' },
    { code: 'Digit4', label: '4' }, { code: 'Digit5', label: '5' }, { code: 'Digit6', label: '6' }, { code: 'Digit7', label: '7' },
    { code: 'Digit8', label: '8' }, { code: 'Digit9', label: '9' }, { code: 'Digit0', label: '0' }, { code: 'Minus', label: '- _' },
    { code: 'Equal', label: '= +' }, { code: 'Backspace', label: 'Backspace', w: 1.9 },
  ],
  [
    { code: 'Tab', label: 'Tab', w: 1.5 }, { code: 'KeyQ', label: 'Q' }, { code: 'KeyW', label: 'W' }, { code: 'KeyE', label: 'E' }, { code: 'KeyR', label: 'R' },
    { code: 'KeyT', label: 'T' }, { code: 'KeyY', label: 'Y' }, { code: 'KeyU', label: 'U' }, { code: 'KeyI', label: 'I' }, { code: 'KeyO', label: 'O' },
    { code: 'KeyP', label: 'P' }, { code: 'BracketLeft', label: '[ {' }, { code: 'BracketRight', label: '] }' }, { code: 'Backslash', label: '\\ |', w: 1.4 },
  ],
  [
    { code: 'CapsLock', label: 'Caps', w: 1.75 }, { code: 'KeyA', label: 'A' }, { code: 'KeyS', label: 'S' }, { code: 'KeyD', label: 'D' }, { code: 'KeyF', label: 'F' },
    { code: 'KeyG', label: 'G' }, { code: 'KeyH', label: 'H' }, { code: 'KeyJ', label: 'J' }, { code: 'KeyK', label: 'K' }, { code: 'KeyL', label: 'L' },
    { code: 'Semicolon', label: '; :' }, { code: 'Quote', label: "' \"" }, { code: 'Enter', label: 'Enter', w: 2.1 },
  ],
  [
    { code: 'ShiftLeft', label: 'Shift', w: 2.3 }, { code: 'KeyZ', label: 'Z' }, { code: 'KeyX', label: 'X' }, { code: 'KeyC', label: 'C' }, { code: 'KeyV', label: 'V' },
    { code: 'KeyB', label: 'B' }, { code: 'KeyN', label: 'N' }, { code: 'KeyM', label: 'M' }, { code: 'Comma', label: ', <' }, { code: 'Period', label: '. >' },
    { code: 'Slash', label: '/ ?' }, { code: 'ShiftRight', label: 'Shift', w: 2.5 },
  ],
  [
    { code: 'ControlLeft', label: 'Ctrl', w: 1.4 }, { code: 'MetaLeft', label: 'Win', w: 1.2 }, { code: 'AltLeft', label: 'Alt', w: 1.2 },
    { code: 'Space', label: 'Space', w: 5.6 }, { code: 'AltRight', label: 'Alt', w: 1.2 }, { code: 'MetaRight', label: 'Win', w: 1.2 },
    { code: 'ContextMenu', label: 'Menu', w: 1.2 }, { code: 'ControlRight', label: 'Ctrl', w: 1.4 },
  ],
  [
    { code: 'PrintScreen', label: 'PrtScn' }, { code: 'ScrollLock', label: 'Scroll Lock' }, { code: 'Pause', label: 'Pause' },
    { code: 'Insert', label: 'Insert' }, { code: 'Home', label: 'Home' }, { code: 'PageUp', label: 'Page Up' },
    { code: 'Delete', label: 'Delete' }, { code: 'End', label: 'End' }, { code: 'PageDown', label: 'Page Down' },
  ],
  [
    { code: 'ArrowUp', label: '↑' }, { code: 'ArrowLeft', label: '←' }, { code: 'ArrowDown', label: '↓' }, { code: 'ArrowRight', label: '→' },
  ],
];

export function KeyboardTestOverlay({ onClose }: { onClose: () => void }) {
  const closeRef = useCloseRef(onClose);
  const rootRef = useLabFocus(true);
  const [down, setDown] = useState<Set<string>>(() => new Set());
  const [seen, setSeen] = useState<Set<string>>(() => new Set());
  const [last, setLast] = useState('');

  useEffect(() => {
    const onDown = (event: KeyboardEvent) => {
      if (event.shiftKey && event.key === 'Escape') { event.preventDefault(); closeRef.current(); return; }
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      setDown(current => { if (current.has(event.code)) return current; const next = new Set(current); next.add(event.code); return next; });
      setSeen(current => { if (current.has(event.code)) return current; const next = new Set(current); next.add(event.code); return next; });
      setLast(event.code);
    };
    const onUp = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      setDown(current => { if (!current.has(event.code)) return current; const next = new Set(current); next.delete(event.code); return next; });
    };
    const clearDown = () => setDown(new Set());
    window.addEventListener('keydown', onDown, true);
    window.addEventListener('keyup', onUp, true);
    window.addEventListener('blur', clearDown);
    return () => {
      window.removeEventListener('keydown', onDown, true);
      window.removeEventListener('keyup', onUp, true);
      window.removeEventListener('blur', clearDown);
    };
  }, [closeRef]);

  return createPortal(<div className="lab-overlay" role="dialog" aria-modal="true" aria-label="键盘测试">
    <div className="lab-modal lab-kb-modal" ref={rootRef} tabIndex={-1}>
      <div className="lab-modal-head">
        <div><h2><Keyboard/>键盘测试</h2><p>按 Shift + Esc 退出。亮起表示 CyberGame 收到了该键位，松开后熄灭。已点亮的键位会累计在左侧计数里。</p></div>
        <button className="lab-close" onClick={onClose} aria-label="退出键盘测试"><X/></button>
      </div>
      <div className="lab-kb-status">
        <span className="lab-chip">已测试 <b>{seen.size}</b> 个键位</span>
        <span className="lab-chip">当前按住 <b>{down.size}</b></span>
        <span className="lab-chip">最近响应 <b>{last || '等待按键…'}</b></span>
        <button className="lab-btn" onClick={() => { setDown(new Set()); setSeen(new Set()); setLast(''); }}><RotateCcw/>重置</button>
      </div>
      <div className="lab-kb-board" aria-label="虚拟键盘">
        {KB_ROWS.map((row, rowIndex) => <div className={`lab-kb-row${rowIndex === KB_ROWS.length - 1 ? ' lab-kb-arrows' : ''}`} key={rowIndex}>
          {row.map(key => <span key={key.code} className={`lab-kb-key${down.has(key.code) ? ' is-down' : ''}${seen.has(key.code) ? ' is-seen' : ''}`} style={{ '--w': key.w ?? 1 } as CSSProperties} data-key-code={key.code} title={key.code}>
            {key.label}
          </span>)}
        </div>)}
      </div>
      <p className="lab-tip">测试只捕获 CyberGame 窗口内的按键；按 Shift + Esc 退出。Win 键、Alt+Tab 等系统级组合可能仍会被 Windows 接管；虚拟小键盘和部分媒体键可能未上报，因此不在上述键位图中。</p>
    </div>
  </div>, document.body);
}

/* --------------------------------- mouse --------------------------------- */

type MouseButtonName = 'left' | 'right' | 'middle';

export function MouseTestOverlay({ onClose }: { onClose: () => void }) {
  const rootRef = useLabFocus();
  const padRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const closeRef = useCloseRef(onClose);
  const lastPoint = useRef<{ x: number; y: number } | null>(null);
  const lastClickAt = useRef<Record<MouseButtonName, number>>({ left: 0, right: 0, middle: 0 });
  const [down, setDown] = useState<Record<MouseButtonName, boolean>>({ left: false, right: false, middle: false });
  const [counts, setCounts] = useState<Record<MouseButtonName, number>>({ left: 0, right: 0, middle: 0 });
  const [interval, setIntervalMs] = useState<number | null>(null);
  const [doubles, setDoubles] = useState(0);
  const [wheel, setWheel] = useState({ up: 0, down: 0, total: 0 });
  const [pointer, setPointerState] = useState({ x: 0, y: 0, type: '', moved: 0 });
  const movedRef = useRef(0);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); closeRef.current(); }
    };
    const onUp = () => setDown({ left: false, right: false, middle: false });
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('pointerup', onUp, true);
    window.addEventListener('blur', onUp);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('pointerup', onUp, true);
      window.removeEventListener('blur', onUp);
    };
  }, []);

  useEffect(() => {
    const pad = padRef.current;
    const canvas = canvasRef.current;
    if (!pad || !canvas) return;
    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const width = Math.max(1, Math.round(pad.clientWidth * dpr));
      const height = Math.max(1, Math.round(pad.clientHeight * dpr));
      if (canvas.width !== width || canvas.height !== height) {
        const snapshot = document.createElement('canvas');
        snapshot.width = canvas.width; snapshot.height = canvas.height;
        const snapshotContext = snapshot.getContext('2d');
        if (snapshotContext && canvas.width > 1 && canvas.height > 1) snapshotContext.drawImage(canvas, 0, 0);
        canvas.width = width; canvas.height = height;
        const context = canvas.getContext('2d');
        if (context && snapshot.width > 1 && snapshot.height > 1) context.drawImage(snapshot, 0, 0, width, height);
      }
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(pad);
    return () => observer.disconnect();
  }, []);

  const localPoint = (event: ReactPointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: Math.max(0, Math.min(rect.width, event.clientX - rect.left)), y: Math.max(0, Math.min(rect.height, event.clientY - rect.top)) };
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const point = localPoint(event);
    const previous = lastPoint.current;
    const canvas = canvasRef.current;
    const pad = padRef.current;
    if (canvas && pad && previous) {
      const context = canvas.getContext('2d');
      if (context) {
        const dpr = canvas.width / Math.max(1, pad.clientWidth);
        context.setTransform(dpr, 0, 0, dpr, 0, 0);
        context.beginPath();
        context.moveTo(previous.x, previous.y);
        context.lineTo(point.x, point.y);
        context.lineCap = 'round';
        context.lineWidth = 2;
        context.strokeStyle = down.left ? 'rgba(255,214,10,.9)' : down.right ? 'rgba(255,120,170,.9)' : 'rgba(100,210,255,.75)';
        context.stroke();
      }
    }
    lastPoint.current = point;
    movedRef.current += 1;
    setPointerState({ x: Math.round(point.x), y: Math.round(point.y), type: event.pointerType || 'mouse', moved: movedRef.current });
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* synthetic pointer */ }
    const button: MouseButtonName | null = event.button === 0 ? 'left' : event.button === 1 ? 'middle' : event.button === 2 ? 'right' : null;
    if (!button) return;
    const now = performance.now();
    const previous = lastClickAt.current[button];
    if (button === 'left' && previous > 0) setIntervalMs(Math.round(now - previous));
    lastClickAt.current[button] = now;
    setDown(current => ({ ...current, [button]: true }));
    setCounts(current => ({ ...current, [button]: current[button] + 1 }));
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    try { event.currentTarget.releasePointerCapture(event.pointerId); } catch { /* synthetic pointer */ }
    setDown(current => ({ ...current, left: false, right: false, middle: false }));
  };

  const onWheel = (event: ReactWheelEvent<HTMLDivElement>) => {
    setWheel(current => ({ up: current.up + (event.deltaY < 0 ? 1 : 0), down: current.down + (event.deltaY > 0 ? 1 : 0), total: current.total + 1 }));
  };

  const reset = () => {
    setDown({ left: false, right: false, middle: false });
    setCounts({ left: 0, right: 0, middle: 0 });
    setIntervalMs(null);
    lastClickAt.current = { left: 0, right: 0, middle: 0 };
    setDoubles(0);
    setWheel({ up: 0, down: 0, total: 0 });
    lastPoint.current = null;
    movedRef.current = 0;
    setPointerState({ x: 0, y: 0, type: '', moved: 0 });
    const canvas = canvasRef.current;
    if (canvas) {
      const context = canvas.getContext('2d');
      if (context) { context.save(); context.setTransform(1, 0, 0, 1, 0, 0); context.clearRect(0, 0, canvas.width, canvas.height); context.restore(); }
    }
  };

  const totalClicks = counts.left + counts.right + counts.middle;
  const empty = totalClicks === 0 && wheel.total === 0 && pointer.moved === 0;
  return createPortal(<div className="lab-overlay" role="dialog" aria-modal="true" aria-label="鼠标测试">
    <div className="lab-modal lab-mouse-modal" ref={rootRef} tabIndex={-1}>
      <div className="lab-modal-head">
        <div><h2><MousePointer2/>鼠标测试</h2><p>在下方黑色测试区内移动鼠标（绘制轨迹）、点击左/中/右键，并上下滚动滚轮。只捕获 CyberGame 窗口内的指针事件。</p></div>
        <button className="lab-close" onClick={onClose} aria-label="退出鼠标测试"><X/></button>
      </div>
      <div className="lab-mouse-status">
        <span className={`lab-chip${down.left ? ' is-hot' : ''}`}>左键 <b>{counts.left}</b></span>
        <span className={`lab-chip${down.middle ? ' is-hot' : ''}`}>中键 <b>{counts.middle}</b></span>
        <span className={`lab-chip${down.right ? ' is-hot' : ''}`}>右键 <b>{counts.right}</b></span>
        <span className="lab-chip">滚轮 <b>↑ {wheel.up} / ↓ {wheel.down}</b></span>
        <span className="lab-chip">双击 <b>{doubles}</b></span>
        <span className="lab-chip">最近左键间隔 <b>{interval == null ? '—' : `${interval} ms`}</b></span>
        <span className="lab-chip">指针 <b>{pointer.x} , {pointer.y}</b></span>
        <button className="lab-btn" onClick={reset}><RotateCcw/>重置</button>
      </div>
      <div className="lab-mouse-pad" ref={padRef} onPointerMove={onPointerMove} onPointerDown={onPointerDown} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
        onWheel={onWheel} onDoubleClick={() => setDoubles(current => current + 1)} onContextMenu={event => event.preventDefault()}>
        <canvas ref={canvasRef}/>
        {empty && <div className="lab-mouse-hint"><MousePointer2/><b>在这里移动鼠标开始测试</b><span>移动画轨迹 · 左/中/右键计数 · 滚轮上下 · 双击测试</span></div>}
      </div>
      <p className="lab-tip">轨迹颜色随按下的鼠标键变化。最近左键间隔 &lt; 500 ms 表示两次点击靠得很近，可能是双击、连点或抖动；本测试无法测量系统级鼠标回报率（Hz）。</p>
    </div>
  </div>, document.body);
}

/* ------------------------------ GPU stress ------------------------------- */

const GPU_VERTEX = 'attribute vec2 p;void main(){gl_Position=vec4(p,0.0,1.0);}';
const GPU_FRAGMENT = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform float t;
uniform vec2 res;
float field(vec2 p){
  float a=0.0;
  for(int i=0;i<22;i++){
    float fi=float(i);
    float s=sin(t*0.17+fi*0.37), c=cos(t*0.13+fi*0.29);
    p=mat2(c,-s,s,c)*p*1.075+vec2(sin(t*0.31+fi)*0.085,cos(t*0.23+fi)*0.085);
    a+=sin(length(p)*3.2+t+fi*0.21)/(length(p)+0.34);
  }
  return a;
}
void main(){
  vec2 uv=(gl_FragCoord.xy*2.0-res)/min(res.x,res.y);
  float a=field(uv);
  vec3 color=0.5+0.5*cos(vec3(a*1.25,t*0.18,uv.x+uv.y)+vec3(0.0,2.1,4.2));
  color*=0.72+0.28*sin(length(uv)*4.0-t);
  gl_FragColor=vec4(color,1.0);
}`;

function compileShader(gl: WebGLRenderingContext, type: number, source: string) {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

export function GpuStressOverlay({ durationSecs, onClose }: { durationSecs: number; onClose: () => void }) {
  const rootRef = useLabFocus();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const closeRef = useCloseRef(onClose);
  const [runKey, setRunKey] = useState(0);
  const [stats, setStats] = useState({ fps: 0, frames: 0, elapsedMs: 0, finished: false });
  const [error, setError] = useState('');

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); closeRef.current(); }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    setError('');
    setStats({ fps: 0, frames: 0, elapsedMs: 0, finished: false });
    const gl = canvas.getContext('webgl', { antialias: false, powerPreference: 'high-performance' });
    if (!gl) { setError('当前 WebView2 环境没有可用的 WebGL，无法运行显卡渲染压测。请确认硬件加速已开启后重试。'); return; }
    const vertex = compileShader(gl, gl.VERTEX_SHADER, GPU_VERTEX);
    const fragment = compileShader(gl, gl.FRAGMENT_SHADER, GPU_FRAGMENT);
    if (!vertex || !fragment) { setError('显卡压测着色器编译失败，当前驱动或 WebGL 实现可能不兼容。'); return; }
    const program = gl.createProgram();
    if (!program) { setError('无法创建 WebGL 着色器程序。'); return; }
    gl.attachShader(program, vertex); gl.attachShader(program, fragment); gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) { setError('WebGL 着色器程序链接失败。'); return; }
    gl.useProgram(program);
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const position = gl.getAttribLocation(program, 'p');
    gl.enableVertexAttribArray(position);
    gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
    const timeUniform = gl.getUniformLocation(program, 't');
    const resolutionUniform = gl.getUniformLocation(program, 'res');

    let disposed = false;
    let raf = 0;
    let start = performance.now();
    let lastReport = start;
    let totalFrames = 0;
    const durationMs = Math.max(5, durationSecs) * 1000;

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.35);
      const width = Math.max(1, Math.round(canvas.clientWidth * dpr));
      const height = Math.max(1, Math.round(canvas.clientHeight * dpr));
      if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; gl.viewport(0, 0, width, height); }
    };
    const onLost = (event: Event) => { event.preventDefault(); setError('WebGL 上下文丢失（显卡驱动重置或资源不足）。请退出后重试。'); disposed = true; cancelAnimationFrame(raf); };
    canvas.addEventListener('webglcontextlost', onLost);

    const draw = (now: number) => {
      if (disposed) return;
      resize();
      totalFrames += 1;
      const elapsed = now - start;
      gl.uniform1f(timeUniform, elapsed / 1000);
      gl.uniform2f(resolutionUniform, gl.drawingBufferWidth, gl.drawingBufferHeight);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      if (now - lastReport >= 500 || elapsed >= durationMs) {
        setStats({
          fps: totalFrames * 1000 / Math.max(1, elapsed),
          frames: totalFrames,
          elapsedMs: Math.min(elapsed, durationMs),
          finished: elapsed >= durationMs,
        });
        lastReport = now;
      }
      if (elapsed >= durationMs) { disposed = true; return; }
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      canvas.removeEventListener('webglcontextlost', onLost);
      gl.deleteBuffer(buffer); gl.deleteProgram(program); gl.deleteShader(vertex); gl.deleteShader(fragment);
      if (!canvas.isConnected) gl.getExtension('WEBGL_lose_context')?.loseContext();
    };
  }, [durationSecs, runKey]);

  const elapsed = stats.elapsedMs / 1000;
  return createPortal(<div className="lab-gpu-overlay" ref={rootRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label="显卡 WebGL 压力测试">
    <canvas key={runKey} className="lab-gpu-canvas" ref={canvasRef} aria-label="GPU 着色器负载画面"/>
    <div className="lab-gpu-hud">
      <div className="lab-screen-title"><b>显卡 WebGL 压力测试</b><span>{error ? '渲染中断' : stats.finished ? '压测完成' : '持续渲染中'}</span></div>
      <div className="lab-gpu-stats">
        <span className="lab-gpu-stat">平均 FPS <b>{stats.fps.toFixed(1)}</b></span>
        <span className="lab-gpu-stat">已运行 <b>{elapsed.toFixed(1)}</b> / {durationSecs} s</span>
        <span className="lab-gpu-stat">帧数 <b>{stats.frames}</b></span>
        <button className="lab-btn" onClick={() => setRunKey(current => current + 1)}><Play/>重新开始</button>
        <button className="lab-btn" onClick={() => closeRef.current()}><X/>退出 <kbd>Esc</kbd></button>
      </div>
    </div>
    {error && <div className="lab-gpu-error" role="alert">{error}</div>}
  </div>, document.body);
}
