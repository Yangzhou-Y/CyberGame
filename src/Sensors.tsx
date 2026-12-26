import { api, stamp } from './api';
import { parseNvidia } from './graphics';
import { Panel, Status, Table, useQuery } from './ui';

// Timestamp completion per provider. A slower CIM query or a later manual
// refresh must not move the displayed time of a previous sensor reading.
export async function loadGpuSensors() {
  const readings = await api('gpu_sensors');
  return { readings, at: Date.now() };
}
export async function loadNvidiaSensors() {
  const readings = parseNvidia(await api('tool',{tool:'nvidia',confirmed:false}));
  return { readings, at: Date.now() };
}
const loadCpuSensors = () => api('cpu_sensors');
export const useCpuSensors = () => useQuery(loadCpuSensors, false);
export const cpuStatus = {
  missing: '未检测到可用接口。请确认 LibreHardwareMonitor 或 Open Hardware Monitor 正在运行并提供 WMI 数据。',
  empty: '监控程序没有返回有效的 CPU 温度。',
  denied: '当前账户无权读取 CPU 温度传感器。',
  error: '传感器查询失败，请检查本机 WMI 服务和监控程序。',
  ok: '',
};

export function CpuTemperature({query, close}: {
  query: ReturnType<typeof useCpuSensors>;
  close?: () => void;
}) {
  const snapshot = query.busy || query.error ? undefined : query.data;
  return <Panel title="CPU 温度" detail={snapshot?.provider ? snapshot.provider + ' · 读取于 ' + stamp(snapshot.at) : '按需读取本机监控程序提供的传感器快照。'}
      action={<button className="button secondary" disabled={query.busy} onClick={() => close ? close() : void query.run()}>{close ? '收起温度' : '读取 CPU 温度'}</button>}>
      <Status error={query.error} busy={query.busy} empty={snapshot && cpuStatus[snapshot.status]}/>
      {!!snapshot?.readings.length && <Table head={['处理器','传感器','温度']}>
        {snapshot.readings.map((reading,i) => <tr key={i}><td>{reading.cpu}</td><td>{reading.name}</td><td>{reading.celsius.toFixed(1)} °C</td></tr>)}
      </Table>}
    </Panel>;
}

export function WindowsGpuTable({readings}: {readings?: Awaited<ReturnType<typeof loadGpuSensors>>['readings']}) {
  if (!readings?.length) return null;
  return <Table head={['型号','GPU 温度','显存时钟']}>
        {readings.map(sensor => <tr key={`${sensor.luid}:${sensor.physical_index}`}><td>{sensor.name || 'GPU'}<small>物理适配器 {sensor.physical_index + 1}</small></td>
          <td>{sensor.temperature_c == null ? '不可用' : `${sensor.temperature_c.toFixed(1)} °C`}</td>
          <td>{sensor.memory_clock_mhz == null ? '不可用' : `${sensor.memory_clock_mhz.toFixed(1)} MHz`}</td></tr>)}
      </Table>;
}
