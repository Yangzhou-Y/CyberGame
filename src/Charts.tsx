import { MotionEnabled, ThemeSkin } from './ui';
import { useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import { init, use, type ECharts } from 'echarts/core';
import { LineChart } from 'echarts/charts';
import { GridComponent, LegendComponent, TooltipComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import { bytes, percent, stamp, type History } from './api';
import { withSamplingGaps, type TrendPoint } from './trend-points';

use([LineChart, GridComponent, LegendComponent, TooltipComponent, CanvasRenderer]);

const fallbacks: Record<string, string> = {
  '--chart-text': '#5F5649',
  '--chart-grid': 'rgba(23,20,49,.14)',
  '--chart-cpu': '#EF4F82',
  '--chart-memory': '#149BD6',
  '--chart-process': '#7656E8',
  '--chart-gpu': '#EA8428',
  '--chart-gpu-temp': '#D0416B',
  '--chart-cpu-temp': '#9D6500',
  '--chart-area': '0.12',
  '--chart-font': '"Noto Sans SC", "Segoe UI", sans-serif',
  '--chart-num-font': '"Bahnschrift", "Segoe UI", sans-serif',
  '--chart-tip-bg': '#FFFDF7',
  '--chart-tip-border': '#171431',
  '--chart-tip-text': '#171431',
  '--chart-tip-radius': '10px',
  '--chart-tip-shadow': '3px 3px 0 rgba(23,20,49,.22)',
  '--chart-tip-border-width': '2',
  '--chart-symbol-border': '#FFFDF7',
};

function palette() {
  const styles = getComputedStyle(document.documentElement);
  const value = (name: string) => styles.getPropertyValue(name).trim() || fallbacks[name];
  const number = (name: string, fallback: number) => {
    const parsed = Number(value(name));
    return Number.isFinite(parsed) ? parsed : fallback;
  };
  return {
    text: value('--chart-text'), grid: value('--chart-grid'),
    cpu: value('--chart-cpu'), memory: value('--chart-memory'),
    process: value('--chart-process'), gpu: value('--chart-gpu'),
    gpuTemp: value('--chart-gpu-temp'), cpuTemp: value('--chart-cpu-temp'),
    tooltipBg: value('--chart-tip-bg'), tooltipBorder: value('--chart-tip-border'), tooltipText: value('--chart-tip-text'),
    area: number('--chart-area', 0.12), font: value('--chart-font'), numFont: value('--chart-num-font'),
    tipRadius: value('--chart-tip-radius'), tipShadow: value('--chart-tip-shadow'),
    tipBorderWidth: number('--chart-tip-border-width', 2), symbolBorder: value('--chart-symbol-border'),
  };
}

function tooltipStyle(colors: ReturnType<typeof palette>) {
  return {
    backgroundColor: colors.tooltipBg,
    borderColor: colors.tooltipBorder,
    borderWidth: colors.tipBorderWidth,
    padding: [8, 10],
    confine: true,
    textStyle: { color: colors.tooltipText, fontSize: 11, fontFamily: colors.font },
    extraCssText: `border-radius:${colors.tipRadius};box-shadow:${colors.tipShadow};`,
  };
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
  const skin = useContext(ThemeSkin);
  const painted = useRef<ECharts | null>(null);
  useEffect(() => {
    const colors = palette();
    const font = colors.numFont;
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
      animation: animateEntrance, animationDuration: 420, animationDurationUpdate: 0, animationEasing: 'cubicOut', animationEasingUpdate: 'cubicOut',
      textStyle: {color: colors.text, fontFamily: colors.font},
      grid: {top: gameSensors ? 54 : 14, bottom: 28, left: 42, right: temperature ? 52 : 16},
      legend: gameSensors ? {top: 0, bottom: 'auto', itemGap: 14, itemWidth: 16, itemHeight: 8, icon: 'roundRect', textStyle: {color: colors.text, fontSize: 10.5, fontFamily: colors.font}} : undefined,
      tooltip: {trigger: 'axis', ...tooltipStyle(colors), valueFormatter: (value: unknown) => typeof value === 'number' ? percent(value) : 'N/A'},
      xAxis: {type: 'time', min: Math.min(first, start - (gameSensors ? 10_000 : 60_000)), max: start,
        axisLabel: {color: colors.text, fontFamily: font, fontSize: 9, formatter: time, hideOverlap: true, margin: 10},
        axisLine: {show: false}, axisTick: {show: false}, splitLine: {show: false}},
      yAxis: [
        {type: 'value', min: 0, max: 100, interval: 25,
          axisLabel: {color: colors.text, fontFamily: font, fontSize: 9, formatter: '{value}%'},
          splitLine: {lineStyle: {color: colors.grid, type: 'dashed'}}},
        ...(temperature ? [{type: 'value', scale:true, axisLabel:{color:colors.text, fontFamily:font, fontSize:9, formatter:'{value} °C'}, splitLine:{show:false}}] : []),
      ],
      series: [
        {name: gameSensors ? '整机 CPU' : 'CPU', type: 'line', connectNulls: false, showSymbol: false, symbol: 'circle', symbolSize: 6,
          lineStyle: {width: 3, cap: 'round', join: 'round'}, itemStyle: {color: colors.cpu}, areaStyle: {opacity: colors.area, color: colors.cpu},
          emphasis: {disabled: true}, data: seriesPoints.map(p => [p.at, p.cpu])},
        {name: gameSensors ? '整机内存' : '内存', type: 'line', connectNulls: false, showSymbol: false, symbol: 'circle', symbolSize: 6,
          lineStyle: {width: 3, cap: 'round', join: 'round'}, itemStyle: {color: colors.memory}, areaStyle: {opacity: colors.area * .55, color: colors.memory},
          emphasis: {disabled: true}, data: seriesPoints.map(p => [p.at, p.memory])},
        ...(processCpu ? [{name:'进程 CPU', type:'line', connectNulls:false, showSymbol:true, symbol:'circle', symbolSize:5, color:colors.process, lineStyle:{width:2}, data:seriesPoints.map(p=>[p.at,p.process_cpu ?? null])}] : []),
        ...(gpu ? [{name:'GPU 引擎', type:'line', connectNulls:false, showSymbol:true, symbol:'circle', symbolSize:5, color:colors.gpu, lineStyle:{width:2}, data:seriesPoints.map(p => [p.at,p.gpu_load ?? null])}] : []),
        ...(gpuTemperature ? [{name:'GPU 温度', type:'line', connectNulls:false, yAxisIndex:1, showSymbol:true, symbol:'circle', symbolSize:5, color:colors.gpuTemp, lineStyle:{width:2}, tooltip:{valueFormatter:degrees}, data:seriesPoints.map(p => [p.at,p.gpu_temperature ?? null])}] : []),
        ...(cpuTemperature ? [{name:'CPU 温度', type:'line', connectNulls:false, yAxisIndex:1, showSymbol:true, symbol:'circle', symbolSize:5, color:colors.cpuTemp, lineStyle:{width:2}, tooltip:{valueFormatter:degrees}, data:seriesPoints.map(p => [p.at,p.cpu_sensor?.hottest?.celsius ?? null])}] : []),
      ],
    }, {notMerge:gameSensors});
  }, [chart, points, seriesPoints, light, gameSensors, motion, skin]);
  return <>
    <div ref={node} style={{height}} aria-label={gameSensors ? '游戏会话硬件时间序列' : 'CPU 和内存使用率时间序列'}
      aria-describedby={interrupted ? gapNotice : undefined} role="img"/>
    {interrupted && <p className="muted" id={gapNotice}>曲线空白处无可显示的采样。</p>}
    {gameSensors && <WorkingSetHistory points={points} series={seriesPoints}/>}
  </>;
}

function workingSet(point: TrendPoint) {
  const value = point.working_set;
  return value != null && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function WorkingSetHistory({points, series}: {points:TrendPoint[]; series:TrendPoint[]}) {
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
      <WorkingSetChart series={series}/>
      {summary.count < points.length && <small>缺失的读数不参与峰值计算，曲线在此处断开。</small>}
    </>}
  </details>;
}

function WorkingSetChart({series}: {series:TrendPoint[]}) {
  const {node,chart} = useChart();
  const skin = useContext(ThemeSkin);
  useEffect(() => {
    const colors = palette();
    const color = colors.memory;
    const end = series[series.length-1].at;
    chart.current?.setOption({
      animation:false, textStyle:{color:colors.text,fontFamily:colors.font},
      grid:{top:16,bottom:28,left:80,right:20},
      tooltip:{trigger:'axis',...tooltipStyle(colors),valueFormatter:(value:unknown)=>typeof value==='number' && Number.isFinite(value) ? bytes(value) : 'N/A'},
      xAxis:{type:'time',min:Math.min(series[0].at,end-10_000),max:end,
        axisLabel:{color:colors.text,fontFamily:colors.numFont,fontSize:9,hideOverlap:true,formatter:(v:number)=>new Date(v).toLocaleTimeString('zh-CN',{hour12:false})}},
      yAxis:{type:'value',min:0,minInterval:1,splitNumber:4,axisLabel:{color:colors.text,fontFamily:colors.numFont,fontSize:9,formatter:bytes},
        splitLine:{lineStyle:{color:colors.grid,type:'dashed'}}},
      series:[{name:'进程内存工作集',type:'line',connectNulls:false,itemStyle:{color},lineStyle:{color,width:2},areaStyle:{opacity:colors.area*.55,color},symbolSize:4,
        data:series.map(point=>[point.at,workingSet(point)])}],
    });
  },[series,chart,skin]);
  return <div ref={node} style={{height:184}} role="img" aria-label="进程内存工作集时间序列"/>;
}

export function ScoreTrend({records,light}: {records: History['diagnostics']; light: boolean}) {
  const {node,chart} = useChart();
  const motion = useContext(MotionEnabled);
  const skin = useContext(ThemeSkin);
  useEffect(() => {
    const colors = palette();
    const font = colors.numFont;
    chart.current?.setOption({
      animation: motion, animationDuration: 420, animationDurationUpdate: 140, animationEasing: 'cubicOut', animationEasingUpdate: 'cubicOut',
      textStyle:{color:colors.text, fontFamily:colors.font},
      grid:{top:14, bottom:42, left:42, right:22},
      tooltip:{trigger:'axis', ...tooltipStyle(colors), valueFormatter:(value:unknown) => typeof value === 'number' ? `${value} / 100` : '未知'},
      xAxis:{type:'time', axisLabel:{color:colors.text, fontFamily:font, fontSize:9, hideOverlap:true}, axisLine:{show:false}, axisTick:{show:false}},
      yAxis:{type:'value', min:0, max:100, interval:25, axisLabel:{color:colors.text, fontFamily:font, fontSize:9},
        splitLine:{lineStyle:{color:colors.grid,type:'dashed'}}},
      series:[{name:'规则评分', type:'line', color:colors.cpu, symbol:'circle', symbolSize:7, connectNulls:false,
        lineStyle:{width:3, cap:'round'}, itemStyle:{color:colors.cpu, borderColor:colors.symbolBorder, borderWidth:2},
        areaStyle:{opacity:colors.area * .55, color:colors.cpu},
        data:[...records].reverse().map(({at,report})=>[at,report.score])}],
    });
  },[chart,records,light,motion,skin]);
  return <div ref={node} style={{height:212}} role="img" aria-label="本页诊断规则评分时间序列"/>;
}
