import { MotionEnabled } from './ui';
import { ActiveSkin, type Skin } from './themes';
import { useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import { init, use, type ECharts } from 'echarts/core';
import { LineChart } from 'echarts/charts';
import { GridComponent, LegendComponent, TooltipComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import { bytes, percent, stamp, type History } from './api';
import { withSamplingGaps, type TrendPoint } from './trend-points';

use([LineChart, GridComponent, LegendComponent, TooltipComponent, CanvasRenderer]);

function readPalette(skin: Skin, light: boolean) {
  if (skin !== 'glass') {
    const style = getComputedStyle(document.documentElement);
    const ink = (name: string) => style.getPropertyValue('--' + name).trim();
    return {text:ink('sub'), cpu:ink('blue'), memory:ink('plot-memory'), grid:ink('line'),
      gpu:ink('pink'), temp:ink('warn'), hot:ink('danger'), process:ink('plot-process')};
  }
  return light
    ? {text:'#67536e',cpu:'#7546aa',memory:'#207768',grid:'#e8dcef',gpu:'#a14070',temp:'#a26420',hot:'#b2382e',process:'#305ba3'}
    : {text:'#bfb0cb',cpu:'#c8a4f4',memory:'#8ad4c1',grid:'#44334f',gpu:'#efa5cf',temp:'#efba82',hot:'#ff9389',process:'#88baff'};
}

// App applies the root CSS in a layout effect. Read it in the chart effect
// afterwards, including on live system mode changes, then reuse it across samples.
function usePaletteReader(light: boolean) {
  const skin = useContext(ActiveSkin);
  return useMemo(() => {
    let palette: ReturnType<typeof readPalette> | undefined;
    return () => palette ??= readPalette(skin, light);
  }, [skin, light]);
}

function useChart() {
  const node = useRef<HTMLDivElement>(null);
  const chart = useRef<ECharts | null>(null);
  useEffect(() => {
    if (!node.current) return;
    const element = node.current;
    const instance = init(element);
    chart.current = instance;
    // The initial ResizeObserver notification also fires at unchanged size.
    // Calling ECharts.resize then would finish the first animation immediately.
    let width = element.clientWidth;
    let height = element.clientHeight;
    let scale = window.devicePixelRatio;
    const observer = new ResizeObserver(() => {
      if (element.clientWidth === width && element.clientHeight === height && scale === window.devicePixelRatio) return;
      width = element.clientWidth;
      height = element.clientHeight;
      scale = window.devicePixelRatio;
      instance.resize();
    });
    observer.observe(element);
    return () => { observer.disconnect(); instance.dispose(); chart.current = null; };
  }, []);
  return {node,chart};
}

export function Trend({points, light, maxGapMs, height = 248, gameSensors = false}: {
  points: TrendPoint[]; light: boolean; maxGapMs: number; height?: number; gameSensors?: boolean;
}) {
  const {node,chart} = useChart();
  const seriesPoints = useMemo(() => withSamplingGaps(points,maxGapMs),[points,maxGapMs]);
  const gapNotice = useId();
  const interrupted = seriesPoints.length > points.length;
  const motion = useContext(MotionEnabled);
  const painted = useRef<ECharts | null>(null);
  const getPalette = usePaletteReader(light);
  useEffect(() => {
    const palette = getPalette();
    const {text, cpu, memory} = palette;
    const time = (value: number) => new Date(value).toLocaleTimeString('zh-CN', {hour12: false});
    const start = points.at(-1)?.at ?? Date.now();
    const first = points[0]?.at ?? start;
    const gpu = gameSensors && points.some(point => point.gpu_load != null);
    const processCpu = gameSensors && points.some(point => point.process_cpu != null);
    const gpuTemperature = gameSensors && points.some(point => point.gpu_temperature != null);
    const cpuTemperature = gameSensors && points.some(point => point.cpu_sensor?.hottest != null);
    const temperature = gpuTemperature || cpuTemperature;
    const degrees = (value: unknown) => typeof value === 'number' ? `${value} °C` : 'N/A';
    // Only animate the chart entrance. Live samples must not restart
    // interpolation, including game sensor updates with notMerge enabled.
    const animateEntrance = motion && painted.current !== chart.current;
    painted.current = chart.current;
    chart.current?.setOption({
      animation: animateEntrance, animationDuration: 420, animationDurationUpdate: 0, animationEasing: 'cubicOut', animationEasingUpdate: 'cubicOut', textStyle: {color: text, fontFamily: 'Segoe UI Variable, Segoe UI'},
      grid: {top: gameSensors ? 50 : 14, bottom: 28, left: 47, right: temperature ? 55 : 20},
      legend: gameSensors ? {top:0, bottom:'auto', itemWidth:16, itemHeight:9, textStyle:{color:text,fontSize:11}} : undefined,
      tooltip: {trigger: 'axis', formatter: undefined, valueFormatter: (value: unknown) => typeof value === 'number' ? percent(value) : 'N/A'},
      xAxis: {type: 'time', min: Math.min(first, start - (gameSensors ? 10_000 : 60_000)), max: start, axisLabel: {color: text, formatter: time, hideOverlap: true}, axisLine: {show: false}, axisTick: {show: false}},
      yAxis: [
        {type: 'value', min: 0, max: 100, interval: 25, axisLabel: {color: text, formatter: '{value}%'}, splitLine: {lineStyle: {color: palette.grid, type: 'dashed'}}},
        ...(temperature ? [{type: 'value', scale:true, axisLabel:{color:text, formatter:'{value} °C'}, splitLine:{show:false}}] : []),
      ],
      series: [
        {name: gameSensors ? '整机 CPU' : 'CPU', type: 'line', connectNulls: false, showSymbol: false, lineStyle: {width: 2}, color: cpu, areaStyle: {opacity: .08}, data: seriesPoints.map(p => [p.at, p.cpu])},
        {name: gameSensors ? '整机内存' : '内存', type: 'line', connectNulls: false, showSymbol: false, lineStyle: {width: 2}, color: memory, data: seriesPoints.map(p => [p.at, p.memory])},
        ...(processCpu ? [{name:'进程 CPU', type:'line', connectNulls:false, showSymbol:true, symbolSize:4, color:palette.process, data:seriesPoints.map(p=>[p.at,p.process_cpu ?? null])}] : []),
        ...(gpu ? [{name:'GPU 引擎', type:'line', connectNulls:false, showSymbol:true, symbolSize:4, color:palette.gpu, data:seriesPoints.map(p => [p.at,p.gpu_load ?? null])}] : []),
        ...(gpuTemperature ? [{name:'GPU 温度', type:'line', connectNulls:false, yAxisIndex:1, showSymbol:true, symbolSize:4, color:palette.temp, tooltip:{valueFormatter:degrees}, data:seriesPoints.map(p => [p.at,p.gpu_temperature ?? null])}] : []),
        ...(cpuTemperature ? [{name:'CPU 温度', type:'line', connectNulls:false, yAxisIndex:1, showSymbol:true, symbolSize:4, color:palette.hot, tooltip:{valueFormatter:degrees}, data:seriesPoints.map(p => [p.at,p.cpu_sensor?.hottest?.celsius ?? null])}] : []),
      ],
    }, {notMerge:gameSensors});
  }, [chart, points, seriesPoints, getPalette, gameSensors, motion]);
  return <>
    <div ref={node} style={{height}} aria-label={gameSensors ? '游戏会话硬件时间序列' : 'CPU 和内存使用率时间序列'}
      aria-describedby={interrupted ? gapNotice : undefined} role="img"/>
    {interrupted && <p className="muted" id={gapNotice}>曲线空白处无可显示的采样。</p>}
    {gameSensors && <WorkingSetHistory points={points} series={seriesPoints} light={light}/>}
  </>;
}

function workingSet(point: TrendPoint) {
  const value = point.working_set;
  return value != null && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function WorkingSetHistory({points, series, light}: {points:TrendPoint[]; series:TrendPoint[]; light:boolean}) {
  const [open,setOpen] = useState(false);
  const summary = useMemo(() => {
    let peak = -1, at = 0, count = 0;
    for (const point of points) {
      const value = workingSet(point);
      if (value == null) continue;
      count++;
      if (value > peak) { peak = value; at = point.at; }
    }
    return {peak,at,count};
  },[points]);
  if (!summary.count) return <p className="muted">本页暂无进程内存工作集读数。</p>;
  return <details className="working-set" onToggle={event=>setOpen(event.currentTarget.open)}>
    <summary>进程内存工作集 <strong>本页峰值 {bytes(summary.peak)}</strong></summary>
    {open && <>
      <div className="row between muted"><span>首次达到峰值 · {stamp(summary.at)}</span>
        <span>有效读数 {summary.count} / {points.length}</span></div>
      <WorkingSetChart series={series} light={light}/>
      {summary.count < points.length && <small>缺失的读数不参与峰值计算，曲线在此处断开。</small>}
    </>}
  </details>;
}

function WorkingSetChart({series,light}: {series:TrendPoint[]; light:boolean}) {
  const {node,chart} = useChart();
  const getPalette = usePaletteReader(light);
  useEffect(() => {
    const palette = getPalette();
    const {memory:color,text} = palette;
    const end = series[series.length-1].at;
    chart.current?.setOption({
      animation:false, textStyle:{color:text},
      grid:{top:16,bottom:28,left:80,right:20},
      tooltip:{trigger:'axis',valueFormatter:(value:unknown)=>typeof value==='number' && Number.isFinite(value) ? bytes(value) : 'N/A'},
      xAxis:{type:'time',min:Math.min(series[0].at,end-10_000),max:end,
        axisLabel:{color:text,hideOverlap:true,formatter:(v:number)=>new Date(v).toLocaleTimeString('zh-CN',{hour12:false})}},
      yAxis:{type:'value',min:0,minInterval:1,splitNumber:4,axisLabel:{color:text,formatter:bytes},
        splitLine:{lineStyle:{color:palette.grid,type:'dashed'}}},
      series:[{name:'进程内存工作集',type:'line',connectNulls:false,color,symbolSize:4,areaStyle:{opacity:.08},
        data:series.map(point=>[point.at,workingSet(point)])}],
    });
  },[series,getPalette,chart]);
  return <div ref={node} style={{height:184}} role="img" aria-label="进程内存工作集时间序列"/>;
}

export function ScoreTrend({records,light}: {records: History['diagnostics']; light: boolean}) {
  const {node,chart} = useChart();
  const motion = useContext(MotionEnabled);
  const getPalette = usePaletteReader(light);
  useEffect(() => {
    const palette = getPalette();
    const {cpu:color,text} = palette;
    chart.current?.setOption({
      animation: motion, animationDuration: 420, animationDurationUpdate: 140, animationEasing: 'cubicOut', animationEasingUpdate: 'cubicOut',
      textStyle:{color:text},
      grid:{top:12, bottom:42, left:48, right:26},
      tooltip:{trigger:'axis', valueFormatter:(value:unknown) => typeof value === 'number' ? `${value} / 100` : '未知'},
      xAxis:{type:'time', axisLabel:{color:text, hideOverlap:true}},
      yAxis:{type:'value', min:0, max:100, interval:25, axisLabel:{color:text},
        splitLine:{lineStyle:{color:palette.grid,type:'dashed'}}},
      series:[{name:'规则评分', type:'line', color, symbolSize:6, connectNulls:false,
        data:[...records].reverse().map(({at,report})=>[at,report.score])}],
    });
  },[chart,records,getPalette,motion]);
  return <div ref={node} style={{height:212}} role="img" aria-label="本页诊断规则评分时间序列"/>;
}
