import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, renameSync, statSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createConnection } from 'node:net';
import { freemem, totalmem } from 'node:os';
import { statfsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const [port, fixturePath, shortcutPath, processPid, screenshot, memoryBytes, scope, networkFixture] = process.argv.slice(2);
if (!port) throw new Error('Usage: node scripts/verify-windows.mjs <port> [temp-file startup-shortcut pid screenshot physical-memory-bytes]');
const defaultWaitMs = Number(process.env.CYBERGAME_TEST_UI_TIMEOUT_MS ?? 7500);
assert.ok(Number.isSafeInteger(defaultWaitMs) && defaultWaitMs > 0, 'CYBERGAME_TEST_UI_TIMEOUT_MS must be a positive integer');
let target;
let lastProbe = 'no response';
const webViewDeadline = Date.now() + Math.max(24_000, defaultWaitMs);
while (Date.now() < webViewDeadline && !target) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/list`,{signal:AbortSignal.timeout(1500)});
    assert.ok(response.ok, `HTTP ${response.status}`);
    const tabs = await response.json();
    target = tabs.find(tab => tab.type === 'page' && tab.url.includes('tauri'));
    lastProbe = `${tabs.length} target(s) with types: ${tabs.map(tab=>tab.type).join(', ')}`;
  } catch (error) {
    lastProbe = error.cause?.code ?? error.message;
  }
  if (!target) await delay(300);
}
assert.ok(target, `CyberGame WebView2 should expose a local test target (last probe: ${lastProbe})`);

const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve, { once:true });
  ws.addEventListener('error', reject, { once:true });
});
let nextId = 0;
const pending = new Map();
function disconnect(reason) {
  for (const {method,reject} of pending.values()) {
    reject(new Error(`WebView2 disconnected during ${method}: ${reason}`));
  }
  pending.clear();
}
ws.addEventListener('close',event => disconnect(`close code ${event.code}`));
ws.addEventListener('error',() => disconnect('socket error'));
ws.addEventListener('message', ({data}) => {
  const envelope = JSON.parse(data);
  const action = pending.get(envelope.id);
  if (!action) return;
  pending.delete(envelope.id);
  if (envelope.error) action.reject(new Error(envelope.error.message));
  else action.resolve(envelope.result);
});
function rpc(method, params = {}) {
  const id = ++nextId;
  return new Promise((resolve, reject) => {
    if (ws.readyState !== WebSocket.OPEN) throw new Error(`WebView2 is not connected for ${method}`);
    ws.send(JSON.stringify({id,method,params}));
    pending.set(id, {method,resolve,reject});
  });
}
async function evaluate(expression) {
  const result = await rpc('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
  return result.result.value;
}
async function request(type, parameters = {}) {
  return evaluate(`window.__TAURI_INTERNALS__.invoke('nexus', ${JSON.stringify({request:{type,...parameters}})})`);
}
async function data(type, parameters = {}) {
  const output = await request(type, parameters);
  assert.equal(output.success, true, JSON.stringify(output.error));
  return output.data;
}
async function waitFor(expression, timeoutMs = defaultWaitMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    let ready = false;
    try { ready = await evaluate(`Boolean(${expression})`); }
    catch (error) {
      if (!/context.*(destroyed|not found)|cannot find context|navigat/i.test(error.message)) throw error;
    }
    if (ready) return;
    await delay(250);
  }
  // WebView2 can still report "visible" while native minimization suspends UI queries.
  const describe = promise => Promise.race([promise.catch(() => null), delay(1500, null, {ref:false})]);
  const [visibility, active] = await Promise.all([
    describe(evaluate('document.visibilityState')),
    describe(data('window_active')),
  ]);
  throw new Error(`Browser condition timed out: ${expression} (visibility=${visibility}, window_active=${active})`);
}
const labels = ['总览','性能诊断','智能优化','垃圾清理','启动项管理','进程管理','硬件监控','软件管理','游戏优化','系统工具箱','优化历史','恢复中心','设置'];
const clickNav = label => evaluate(`document.querySelector('nav').querySelector('[aria-label="${label}"]').click()`);
const button = label => evaluate(`[...document.querySelectorAll('.workspace button')].find(button => button.textContent === ${JSON.stringify(label)}).click()`);

async function verifyStartupSampling() {
  const settings = await data('settings');
  if (scope === 'sampling-settings') {
    await data('save_settings',{value:{...settings,interval:5000,paused:false}});
    return;
  }
  assert.equal(settings.interval,5000);
  const started = Number(fixturePath);
  const cpuValue = "[...document.querySelectorAll('.metric')].find(metric => metric.innerText.includes('CPU 使用率'))?.querySelector('strong')?.innerText";
  await waitFor(cpuValue + "?.includes('%')", 12_000);
  const renderedAfter = Date.now() - started;
  const reading = (await data('overview')).sample;
  assert.ok(reading.cpu !== null && reading.cpu >= 0 && reading.cpu <= 100);
  assert.ok(renderedAfter < 4500,`The first CPU value appeared after ${renderedAfter} ms with a 5000 ms refresh setting`);
  assert.ok(reading.at - started < 4500,`The native CPU measurement took ${reading.at - started} ms to publish`);
  console.log(`PASS initial native CPU measurement after ${reading.at - started} ms and dashboard CPU value by ${renderedAfter} ms (5000 ms regular refresh)`);
  let next = reading;
  const deadline = Date.now() + 7500;
  while (next.at === reading.at && Date.now() < deadline) {
    await delay(250);
    next = (await data('overview')).sample;
  }
  assert.ok(next.at - reading.at >= 4900, 'Regular samples must follow the saved 5000 ms cadence');
  console.log(`PASS the next regular native CPU measurement followed after ${next.at - reading.at} ms`);
  await verifySamplingWakeup(settings,next);
}

async function verifySamplingWakeup(settings, initial) {
  const native = desktopProbe();
  const config = {...settings,background:false};
  const resumed = async (before, start) => {
    let sample;
    do {
      await delay(50);
      sample = (await data('overview')).sample;
    } while ((sample.at <= before.at || sample.cpu === null) && Date.now()-start < 3000);
    assert.ok(sample.at > before.at && sample.cpu !== null && sample.at-start < 3000,
      'Resume should rebuild CPU counters before the next regular five-second tick');
    assert.equal(sample.sampling_period,before.sampling_period+1);
    return sample;
  };
  await data('save_settings',{value:config});
  native('minimize');
  const deadline = Date.now()+1500;
  while (await data('window_active') && Date.now()<deadline) await delay(50);
  assert.equal(await data('window_active'),false,'Native minimize should suspend dashboard updates promptly');
  assert.match(native('state'),/^minimized /);
  const frozen = await data('overview');
  assert.equal(frozen.sample.at,initial.at);
  assert.equal(frozen.warmingUp,true);
  const start = Date.now();
  native('restore');
  const restored = await resumed(initial,start);
  assert.equal(await data('window_active'),true);
  await waitFor(`document.querySelector('[aria-label="CPU 和内存使用率时间序列"][aria-describedby]') && document.querySelector('.workspace').textContent.includes('曲线空白处无可显示的采样')`,3500);
  console.log(`PASS foreground-only minimize, restore and dashboard gap (CPU within ${restored.at-start} ms including native command)`);
  await data('save_settings',{value:{...config,paused:true}});
  const manual = Date.now();
  await data('save_settings',{value:config});
  const active = await resumed(restored,manual);
  console.log(`PASS immediate pause and resume refreshed CPU in ${active.at-manual} ms`);
  await data('save_settings',{value:settings});
  native('minimize');
  try {
    assert.match(native('state'),/^minimized /);
    assert.equal(await data('window_active'),false);
    const background = await data('overview');
    assert.equal(background.warmingUp,false);
    assert.equal(background.sample.sampling_period,active.sampling_period);
    assert.ok(background.sample.at===active.at || background.sample.at-active.at>=4900,
      'Keeping background sampling enabled should preserve the regular cadence');
  } finally {
    native('restore');
  }
  console.log('PASS background-enabled minimize preserved the sampling period and cadence');
}

function hasDashboardSensors(version) {
  const [major,minor,patch] = version.split('.').map(Number);
  return major > 0 || minor > 1 || (minor === 1 && patch >= 83);
}

async function verifyDashboardSensors(readings, timed) {
  const panel = "[...document.querySelectorAll('.workspace section')].find(s=>s.querySelector('h2')?.textContent==='CPU 温度')";
  await waitFor("document.querySelector('.metric .sensor-read')");
  assert.equal(await evaluate(`Boolean(${panel})`),false);
  const cpu = await data('cpu_sensors');
  for (const label of ['读取 CPU 温度','刷新 CPU 温度']) {
    await button(label);
    await waitFor("document.querySelector('.sensor-read')?.getAttribute('aria-expanded')==='true' && !document.querySelector('.sensor-read').disabled",Math.max(defaultWaitMs,20000));
    const text = await evaluate(`(${panel}).innerText`);
    if (cpu.status === 'ok') {
      assert.ok(text.includes(cpu.provider) && text.includes('读取于') && text.includes('°C'),text);
    } else {
      const messages = {missing:'未检测到可用接口',empty:'没有返回有效',error:'查询失败',denied:'无权读取'};
      assert.ok(text.includes(messages[cpu.status]) && !text.includes('°C'),text);
    }
  }
  await button('收起温度');
  await waitFor(`!(${panel}) && document.querySelector('.sensor-read')?.getAttribute('aria-expanded')==='false'`);
  await button('读取 GPU 数据');
  const group = "document.querySelector('[aria-label=\"Windows GPU 传感器\"]')";
  await waitFor(group,Math.max(defaultWaitMs,30000));
  if (timed) {
    const wddm = await evaluate(`${group}.querySelector('p')?.innerText`);
    if (readings.length) assert.match(wddm,/WDDM · 读取于/);
    const nvidia = "document.querySelector('[aria-label=\"NVIDIA 传感器\"]')";
    if (await evaluate(`!!${nvidia}?.querySelector('tr')`)) {
      assert.match(await evaluate(`${nvidia}.querySelector('p')?.innerText`),/NVIDIA 显示驱动 · 读取于/);
    }
  }
  const rows = await evaluate(`[...${group}.querySelectorAll('tbody tr')].map(r=>[...r.cells].map(c=>c.textContent))`);
  assert.equal(rows.length,readings.length);
  if (!rows.length) assert.ok(await evaluate(`${group}.innerText.includes('Windows 未返回可读取的硬件 GPU')`));
  readings.forEach((reading,i)=>{
    const [model,temp,clock] = rows[i];
    assert.equal(model,(reading.name || 'GPU')+'物理适配器 '+(reading.physical_index+1));
    assert.match(temp,reading.temperature_c==null ? /^不可用$/ : /^\d+\.\d °C$/);
    assert.match(clock,reading.memory_clock_mhz==null ? /^不可用$/ : /^\d+\.\d MHz$/);
    console.log('Dashboard WDDM',model,temp,clock);
  });
  console.log('PASS dashboard CPU read, refresh and collapse, and Windows GPU adapters',cpu.status,rows.length);
}

async function verifyGpuSensors() {
  const readings = await data('gpu_sensors');
  const keys = readings.map(reading => reading.luid + ':' + reading.physical_index);
  assert.equal(new Set(keys).size,keys.length,'Each physical adapter must be identified once');
  assert.ok(readings.every(reading => reading.temperature_c === null || (reading.temperature_c > 0 && reading.temperature_c <= 150)));
  assert.ok(readings.every(reading => reading.memory_clock_mhz === null || reading.memory_clock_mhz > 0));
  await waitFor("document.querySelector('nav')?.querySelector('[aria-label=硬件监控]')");
  const version=(await data('overview')).host.version;
  const [major,minor,patch]=version.split('.').map(Number);
  const timed = major > 0 || minor > 1 || (minor === 1 && patch >= 107);
  if (hasDashboardSensors(version)) await verifyDashboardSensors(readings,timed);
  await clickNav('硬件监控');
  const cpu = await data('cpu_sensors');
  assert.ok(['missing','denied','empty','error','ok'].includes(cpu.status));
  assert.equal(cpu.status==='ok',cpu.readings.length>0);
  assert.ok(cpu.readings.every(r=>r.name && r.cpu && r.celsius>0 && r.celsius<=150));
  await button('读取 CPU 温度');
  const cpuPanel = "[...document.querySelectorAll('.workspace section')].find(s=>s.querySelector('h2')?.textContent==='CPU 温度')";
  await waitFor(cpuPanel + "?.querySelector('tbody tr,.empty')",Math.max(defaultWaitMs,20000));
  if (cpu.status==='ok') {
    assert.ok(await evaluate(cpuPanel + "?.innerText.includes('°C')"));
  } else {
    assert.equal(await evaluate(cpuPanel + "?.querySelectorAll('tbody tr').length"),0);
    assert.ok(await evaluate(cpuPanel + "?.querySelector('.empty')?.innerText.length>0"));
  }
  console.log('PASS CPU temperature panel',cpu.status,cpu.readings.length);
  await button('读取 Windows GPU 传感器');
  const panel = "[...document.querySelectorAll('.workspace section')].find(section => section.querySelector('h2')?.textContent === 'Windows GPU 传感器')";
  await waitFor(readings.length ? panel + "?.querySelector('tbody tr')" : panel + "?.innerText.includes('Windows 未返回可读取的硬件 GPU。')");
  const rows = await evaluate(panel + "?.querySelectorAll('tbody tr').length");
  assert.equal(rows,readings.length);
  if (timed) {
    const nv = "[...document.querySelectorAll('.workspace section')].find(s=>s.querySelector('h2')?.textContent==='NVIDIA 传感器')";
    const sourceStamp = section => `(${section}).querySelector('.panel-title p').textContent`;
    const winStamp = sourceStamp(panel);
    const nvStamp = sourceStamp(nv);
    assert.match(await evaluate(winStamp),/Windows 显示驱动 · 读取于/);
    assert.doesNotMatch(await evaluate(nvStamp),/读取于/);
    await button('同时读取 Windows 和 NVIDIA');
    await waitFor(`!${panel}.querySelector('button:disabled') && ${winStamp}.includes('读取于') && (${nvStamp}.includes('读取于') || ${nv}.querySelector('[role=alert]'))`,Math.max(defaultWaitMs,30000));
    assert.equal(await evaluate(panel+".querySelectorAll('tbody tr').length"),readings.length);
    if (await evaluate(nv+".querySelector('tbody tr') != null")) {
      assert.match(await evaluate(nvStamp),/NVIDIA 显示驱动 · 读取于/);
      const oldWin = await evaluate(winStamp);
      const oldNv = await evaluate(nvStamp);
      if (screenshot && screenshot !== '-') {
        await evaluate(`(${panel}).scrollIntoView({block:'center',behavior:'instant'})`);
        await delay(200);
        const frame=await rpc('Page.captureScreenshot',{format:'png'});
        writeFileSync(screenshot,Buffer.from(frame.data,'base64'));
      }
      await delay(1100);
      await button('读取传感器');
      await waitFor(`${nvStamp}.includes('读取于') && ${nvStamp}!==${JSON.stringify(oldNv)}`,Math.max(defaultWaitMs,30000));
      assert.equal(await evaluate(winStamp),oldWin);
      const updatedNv=await evaluate(nvStamp);
      await button('读取 Windows GPU 传感器');
      await waitFor(`${winStamp}.includes('读取于') && ${winStamp}!==${JSON.stringify(oldWin)}`);
      assert.equal(await evaluate(nvStamp),updatedNv);
      console.log('PASS both providers refreshed together, independent refresh retained the other display time');
    } else {
      assert.notEqual(process.env.CYBERGAME_TEST_REQUIRE_GPU,'1','Missing NVIDIA table');
      console.log('PASS Windows result independent of missing NVIDIA sensor data');
    }
  }
  if (!readings.some(reading => reading.temperature_c !== null)) {
    assert.ok(!readings.length || await evaluate(panel + "?.innerText.includes('不可用')"));
    assert.notEqual(process.env.CYBERGAME_TEST_REQUIRE_GPU,'1','This host must return a hardware temperature');
    console.log('PASS missing Windows GPU sensor readings are explicitly unavailable');
    return;
  }
  assert.ok(await evaluate(panel + "?.innerText.includes('°C')"));
  // The initial inventory predates all the UI and CPU probes above. Compare
  // fresh samples from the two sources before doing any further UI work.
  const started = performance.now();
  const nvidia = await request('tool',{tool:'nvidia',confirmed:false});
  let independentlyMatched = 0;
  if (nvidia.success) {
    const paired = await data('gpu_sensors');
    const elapsed = Math.round(performance.now()-started);
    assert.deepEqual(paired.map(r=>r.luid+':'+r.physical_index).sort(), [...keys].sort(), 'Physical adapter set changed');
    const driverDevices = new Map();
    for (const line of nvidia.data.split(/\r?\n/)) {
      const fields = line.split(',').map(field => field.trim());
      if (fields.length < 6 || !/^\d+$/.test(fields.at(-5))) continue;
      const name = fields.slice(0,-5).join(', ').replace(/^"|"$/g,'');
      const key = name.toLowerCase();
      if (!driverDevices.has(key)) driverDevices.set(key,[]);
      driverDevices.get(key).push(Number(fields.at(-5)));
    }
    for (const [name,driver] of driverDevices) {
      const devices=paired.filter(r=>r.name.toLowerCase()===name);
      if (process.env.CYBERGAME_TEST_REQUIRE_GPU === '1') {
        assert.equal(devices.length,driver.length,'Windows must not report indirect aliases as additional NVIDIA GPUs');
      }
      const windows=devices.flatMap(r=>r.temperature_c === null ? [] : [r.temperature_c]);
      if (!windows.length) continue;
      // The driver query returns names only. For duplicate models compare
      // the sets, without assigning measurements to an arbitrary first GPU.
      assert.equal(windows.length,driver.length,`Cannot pair all readings for ${name}`);
      windows.sort((a,b)=>a-b);
      driver.sort((a,b)=>a-b);
      for (const [i,temp] of windows.entries()) {
        const detail=`${name} Windows ${temp} °C, NVIDIA ${driver[i]} °C, pair collected in ${elapsed} ms`;
        assert.ok(Math.abs(temp-driver[i]) <= 8,`Temperature difference exceeds 8 °C: ${detail}`);
        independentlyMatched++;
        console.log('PASS',detail);
      }
    }
  }
  if (process.env.CYBERGAME_TEST_REQUIRE_GPU === '1') assert.ok(independentlyMatched,'Expected a live GPU reading checked against the NVIDIA driver');
  console.log('PASS hardware page displayed identified Windows GPU readings');
}

async function verifyCacheProcessVisibility() {
  const {low_integrity: low} = await data('game_processes');
  assert.equal(typeof low,'boolean');
  const local = process.env.LOCALAPPDATA;
  const expected = [
    ['Google Chrome',join(local,'Google','Chrome','User Data','Default'),'f_000001'],
    ['Brave',join(local,'BraveSoftware','Brave-Browser','User Data','Default'),'f_000002'],
    ['Vivaldi',join(local,'Vivaldi','User Data','Profile 1'),'0123456789abcdef_0'],
  ];
  const entries = expected.map(([source,root,name]) => ({source,path:join(root,'Cache','Cache_Data',name)}));
  const protectedPaths = expected.flatMap(([,root]) => [join(root,'Network','Cookies'),join(root,'Login Data'),join(root,'Cache','Cache_Data','index')]);
  const contents = 'disposable browser fixture';
  const age = new Date(Date.now()-3*86400000);
  for (const path of [...entries.map(entry=>entry.path),...protectedPaths]) {
    mkdirSync(dirname(path),{recursive:true});
    writeFileSync(path,contents,{flag:'wx'});
    utimesSync(path,age,age);
  }
  const scan = () => data('scan',{group:'browser_cache'});
  const operate = async (entry,mode='delete') => {
    const batch = await scan();
    const candidate = batch.files.find(file=>file.path===entry.path && file.source===entry.source);
    assert.ok(candidate,`Expected ${entry.source} standalone cache entry`);
    return (await data('clean',{batch:batch.batch,ids:[candidate.id],confirmed:true,mode})).results[0];
  };
  if (low) {
    const blocked = await operate(entries[0]);
    assert.equal(blocked.status,'跳过','Cannot delete a cache when the app cannot verify its owning process');
    assert.match(blocked.message,/令牌限制了进程读取/);
    const batch = await scan();
    assert.ok(batch.notes.some(note=>note.includes('仅供预览')));
    for (const entry of entries.slice(1)) assert.equal((await operate(entry,'quarantine')).status,'跳过');
    assert.ok(entries.every(entry=>readFileSync(entry.path,'utf8')===contents));
  } else {
    const executable = join(local,'brave.exe');
    copyFileSync(join(process.env.SystemRoot,'System32','ping.exe'),executable);
    const child = spawn(executable,['-t','127.0.0.1'],{windowsHide:true,stdio:'ignore'});
    await once(child,'spawn');
    try {
      const blocked = await operate(entries[1]);
      assert.equal(blocked.status,'跳过');
      assert.match(blocked.message,/Brave 正在运行/);
      assert.equal(readFileSync(entries[1].path,'utf8'),contents);
    } finally {
      const exited = once(child,'exit');
      child.kill();
      await exited;
    }
    for (const entry of entries.slice(1)) {
      assert.equal((await operate(entry)).status,'成功');
      assert.equal(existsSync(entry.path),false);
    }
  }
  assert.ok(protectedPaths.every(path=>readFileSync(path,'utf8')===contents));
  const audit = (await data('history')).operations;
  assert.ok(audit.some(item=>item.action==='删除浏览器缓存' && item.status==='跳过'));
  console.log(low ? 'PASS low-integrity cache delete and quarantine skipped with original bytes and audit intact' :
    'PASS Brave and Vivaldi standalone cache files cleaned after process check; protected files and skip audit verified');
}

function readWindowsTraffic() {
  // Use a separate process and .NET's IP interface statistics for a reference
  // reading. Base64 avoids the OEM encoding of localized adapter names.
  const script = [
    '$rows = foreach ($nic in [Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()) {',
    '  $s = $nic.GetIPStatistics()',
    '  [pscustomobject]@{name=$nic.Name;loopback=($nic.NetworkInterfaceType -eq "Loopback");rx=$s.BytesReceived;tx=$s.BytesSent}',
    '}',
    '[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject @($rows) -Compress)))',
  ].join('\n');
  const output = execFileSync(join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
    ['-NoProfile','-NonInteractive','-Command',script], {windowsHide:true,timeout:Math.max(20000,defaultWaitMs)});
  const rows = JSON.parse(Buffer.from(output.toString().trim(),'base64').toString('utf8'));
  return new Map(rows.map(row=>[row.name,row]));
}

async function verifySamplingMotion() {
  initialSettings = await data('settings');
  assert.equal(initialSettings.paused,false);
  const before = readWindowsTraffic();
  const samples = [];
  const start = Date.now();
  while (Date.now()-start < 30000) {
    const sample = (await data('overview')).sample;
    if (sample?.at > start && sample.at !== samples.at(-1)?.at) samples.push(sample);
    if (samples.length >= 11 && samples.at(-1).at-samples[0].at >= 11000) break;
    await delay(100);
  }
  const after = readWindowsTraffic();
  assert.ok(samples.length >= 11 && samples.at(-1).at-samples[0].at >= 11000);
  let totals = 0, rates = 0, nonzero = 0;
  for (const [i,sample] of samples.entries()) {
    assert.equal(sample.total,sample.used+sample.available);
    const previous = samples[i-1];
    for (const adapter of sample.adapters) {
      const lower = before.get(adapter.name), upper = after.get(adapter.name);
      if (!lower || !upper) continue;
      const last = previous?.adapters.find(a=>a.name===adapter.name);
      for (const [counter,rate] of [['rx','down'],['tx','up']]) {
        assert.ok(lower[counter]<=adapter[counter] && adapter[counter]<=upper[counter],
          JSON.stringify({counter,lower:lower[counter],actual:adapter[counter],upper:upper[counter]}));
        totals++;
        if (!last) continue;
        const delta = adapter[counter]-last[counter];
        const seconds = (sample.at-previous.at)/1000;
        const expected = delta/seconds;
        assert.ok(Number.isFinite(adapter[rate]) && Math.abs(adapter[rate]-expected) <= 2 + expected*.025,
          JSON.stringify({delta,seconds,expected,actual:adapter[rate]}));
        rates++;
        if (delta>0) nonzero++;
      }
    }
  }
  assert.ok(totals>=samples.length*2 && rates>0);
  console.log('PASS Windows network totals and delta rates across address refresh', {samples:samples.length,totals,rates,nonzero});
  const emulate = value=>rpc('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value}]});
  const [major,minor,patch] = (await data('overview')).host.version.split('.').map(Number);
  const heroOnly = major>0 || minor>1 || (minor===1 && patch>=93);
  const checkPanels = async () => {
    if (!heroOnly) return;
    const containers = await evaluate(`[...document.querySelectorAll('.workspace, .workspace > :not(.hero,.notice)')]
      .map(node => [node.className, getComputedStyle(node).animationName])`);
    assert.ok(containers.length>1 && containers.every(([,name])=>name==='none'),JSON.stringify(containers));
  };
  const check = async enabled=>{
    await waitFor("document.documentElement?.dataset.animations === '"+enabled+"' && document.querySelector('.metric strong')");
    await checkPanels();
    const observed = await evaluate("['.hero','.metric strong','.meter span','.button'].map(selector=>{const style=getComputedStyle(document.querySelector(selector));return [style.animationName,style.transitionDuration]})");
    if (enabled) {
      assert.equal(observed[0][0],'panel-in');
      assert.equal(observed[1][0],'value-in');
      assert.equal(observed[2][0],'meter-in');
      assert.equal(observed[2][1],'0s');
    } else {
      assert.ok(observed.every(([name,time])=>name==='none' && time==='0s'),JSON.stringify(observed));
    }
    await waitFor("document.querySelector('[aria-label=\"CPU 和内存使用率时间序列\"] canvas')?.width>0");
  };
  try {
    const stable = await evaluate('('+ (async function(){
      const nodes = [...document.querySelectorAll('.metric strong,.metric .meter span')];
      const at = document.querySelector('.footer span:nth-child(2)').textContent;
      await new Promise(resolve=>setTimeout(resolve,2200));
      return nodes.length===8 && nodes.every(node=>node.isConnected && !node.getAnimations().length)
        && document.querySelector('.footer span:nth-child(2)').textContent !== at;
    }).toString()+')()');
    assert.ok(stable,'Regular samples must update without remounting or animating live metric nodes');
    await evaluate("document.querySelector('[aria-label=暂停监控]').click()");
    await waitFor("document.querySelector('[aria-label=继续监控]')");
    // Keep samples fixed. A changing canvas now measures chart paint, not
    // incoming values, surrounding CSS transforms or the wall clock.
    const chartFrames = async () => {
      await clickNav('设置');
      await waitFor("document.querySelector('[aria-label=主题]')");
      await checkPanels();
      return evaluate('('+ (async function(){
        document.querySelector('nav [aria-label=总览]').click();
        const images = new Set();
        const start = performance.now();
        let first;
        while(performance.now()-start<5000){
          await new Promise(resolve=>requestAnimationFrame(resolve));
          const canvas=document.querySelector('[aria-label="CPU 和内存使用率时间序列"] canvas');
          if (!canvas?.width) continue;
          first ??= performance.now();
          if(performance.now()-first>60) images.add(canvas.toDataURL());
          if(performance.now()-first>600) break;
        }
        return images.size;
      }).toString()+')()');
    };
    await emulate('no-preference');
    await check(true);
    const animated=await chartFrames();
    const chartWidth = "document.querySelector('[aria-label=\"CPU 和内存使用率时间序列\"] canvas')?.width";
    const initialWidth = await evaluate(chartWidth);
    try {
      const width = await evaluate('innerWidth') > 980 ? 800 : 1200;
      await rpc('Emulation.setDeviceMetricsOverride',{width,height:720,deviceScaleFactor:1,mobile:false});
      await waitFor(chartWidth+" > 0 && "+chartWidth+" !== "+initialWidth);
    } finally {
      await rpc('Emulation.clearDeviceMetricsOverride');
    }
    await waitFor(chartWidth+" === "+initialWidth);
    await emulate('reduce');
    await check(false);
    const reduced=await chartFrames();
    console.log('CHART distinct painted frames with fixed samples', {animated,reduced});
    assert.ok(animated>1 && reduced===1);
    await emulate('no-preference');
    await check(true);
    await clickNav('设置');
    const control = "[...document.querySelectorAll('label')].find(l=>l.textContent.includes('界面动画'))?.querySelector('input')";
    await waitFor('('+control+')?.checked');
    await evaluate('('+control+').click()');
    await waitFor("document.documentElement?.dataset.animations==='false'");
    assert.equal((await data('settings')).animations,false);
    await clickNav('总览');
    await check(false);
    assert.equal(await chartFrames(),1);
    await evaluate('location.reload()').catch(()=>{});
    await check(false);
    console.log('PASS live OS reduced motion, restored animations, settings opt-out, chart rendering and persisted restart preference');
  } finally {
    await rpc('Emulation.setEmulatedMedia',{features:[]});
  }
}

async function verifyOpaqueSurface(selector) {
  const surface = await evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    const {backgroundColor} = getComputedStyle(el);
    const {left,right,top,bottom} = el.getBoundingClientRect();
    return {backgroundColor,withinWindow:left>=0 && right<=innerWidth && top>=0 && bottom<=innerHeight};
  })()`);
  assert.match(surface.backgroundColor,/^rgb\(/,`${selector} must cover underlying text`);
  assert.ok(surface.withinWindow,`${selector} exceeds the viewport`);
}

async function verifyDashboardDialogs() {
  // Only preview. Never click the primary action, even if a candidate is recommended.
  for (const name of ['一键优化','Boost 模式']) {
    await evaluate(`[...document.querySelectorAll('.hero-actions button')].find(b=>b.textContent.trim()===${JSON.stringify(name)}).click()`);
    await waitFor("document.querySelector('.boost-dialog .boost-warn')",30000);
    await verifyOpaqueSurface('.boost-dialog');
    if (name === '一键优化') {
      assert.equal(await evaluate("document.querySelectorAll('.boost-dialog details input:checked').length"),0);
      await evaluate("document.querySelector('.boost-mode button:last-child').click()");
      await waitFor("document.querySelector('.boost-mode button:last-child').getAttribute('aria-pressed')==='true'");
    }
    const checks = await evaluate(`(async () => {
      const dialog = document.querySelector('.boost-dialog');
      const cancel = dialog.querySelector(':scope > .row.end button:first-child');
      const warning = [...dialog.querySelectorAll('.boost-hint,.boost-toggle span')]
        .find(p=>p.textContent.includes(${JSON.stringify(name === '一键优化' ? '丢失未保存的数据' : '可能增加功耗和温度')}));
      const reachable = async element => {
        element.scrollIntoView({block:'center',behavior:'instant'});
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        const {left,right,top,bottom,width,height}=element.getBoundingClientRect();
        return width>0 && height>0 && left>=0 && right<=innerWidth && top>=0 && bottom<=innerHeight &&
          element.contains(document.elementFromPoint(left+width/2,top+height/2));
      };
      return {
        warning:await reachable(warning),cancel:await reachable(cancel),label:cancel.textContent.trim(),
        overflow:dialog.scrollWidth-dialog.clientWidth,checked:dialog.querySelectorAll('input:checked').length,
        disabled:dialog.querySelector(':scope > .row.end .primary').disabled
      };
    })()`);
    assert.deepEqual(checks,{warning:true,cancel:true,label:'取消',overflow:0,checked:0,disabled:true},name);
    await evaluate("document.querySelector('.boost-dialog > .row.end button:first-child').click()");
    await waitFor("!document.querySelector('.boost-dialog')");
  }
}

// Compare the actual chart with the applied CSS while Windows changes mode.
// Reading the page background alone misses a chart that retained its old palette.
function chartUsesCurrentGrid() {
  const canvas = document.querySelector('[aria-label="CPU 和内存使用率时间序列"] canvas');
  if (!canvas?.width || !canvas.height) return false;
  const grid = getComputedStyle(document.documentElement).getPropertyValue('--line').trim();
  const pen = document.createElement('canvas').getContext('2d');
  pen.fillStyle = grid;
  pen.fillRect(0,0,1,1);
  const [r,g,b] = pen.getImageData(0,0,1,1).data;
  const pixels = canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
  let matches = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i+3] > 110 && Math.abs(pixels[i]-r) <= 2 && Math.abs(pixels[i+1]-g) <= 2 &&
        Math.abs(pixels[i+2]-b) <= 2 && ++matches >= 24) return true;
  }
  return false;
}

// Only send keys to this test instance's WebView. Never inject system input.
async function verifyLabKeyboard(skin) {
  const modal = 'body > [role="dialog"][aria-modal="true"]';
  const dialog = `document.querySelector('${modal}')`;
  const key = async (name, shift = false) => {
    const code = {Tab:9, Enter:13, Escape:27, ArrowRight:39}[name];
    const args = {key:name,code:name,windowsVirtualKeyCode:code,modifiers:shift ? 8 : 0};
    // Enter's character event activates a native HTML button.
    const press = name === 'Enter' ? {type:'keyDown',text:'\r',unmodifiedText:'\r'} : {type:'rawKeyDown'};
    await rpc('Input.dispatchKeyEvent',{...press,...args});
    await rpc('Input.dispatchKeyEvent',{type:'keyUp', ...args});
  };
  for (const [tab, trigger] of [['屏幕测试','开始屏幕巡检'],['屏幕测试','开始运动测试'],
    ['外设测试','开始鼠标测试'],['外设测试','开始键盘测试']]) {
    await button(tab);
    const opener = `[...document.querySelectorAll('.workspace button')].find(b=>b.textContent==='${trigger}')`;
    await waitFor(opener);
    await evaluate(`(${opener}).focus(); (${opener}).click()`);
    await waitFor(`${dialog}?.contains(document.activeElement)`);
    if (trigger === '开始键盘测试') {
      await key('Escape');
      assert.ok(await evaluate(`${dialog}?.contains(document.activeElement)`),'Esc alone tests the keyboard');
      await key('Escape',true);
    } else {
      await key('Tab',true);
      const last = `[...${dialog}.querySelectorAll('button:enabled')].at(-1)`;
      assert.ok(await evaluate(`document.activeElement === ${last}`),`${skin} ${trigger}: Shift+Tab must stay inside the test`);
      await key('Tab');
      assert.ok(await evaluate(`document.activeElement === ${dialog}.querySelector('button:enabled')`),`${trigger}: wrap to first control`);
      if (trigger === '开始屏幕巡检') {
        await key('ArrowRight');
        await waitFor("document.querySelector('.lab-screen-step')?.textContent.startsWith('2 /')");
        await key('Tab',true);
        assert.ok(await evaluate(`document.activeElement === ${last}`),'Exit button must be focused before pressing Enter');
        await key('Enter');
      } else await key('Escape');
    }
    await waitFor(`!${dialog} && document.activeElement === (${opener})`);
  }
  console.log('PASS lab focus containment, Enter and Escape, focus return',skin);
}

async function verifyRetroThemes(settings) {
  const scheme = value => rpc('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value}]});
  const wordmarks = new Set();
  for (const [skin,first,next] of [['expo','light','dark'],['night','dark','light']]) {
    await scheme(first);
    await data('save_settings',{value:{...settings,theme:next,appearance:{...settings.appearance,skin,[skin]:'system'}}});
    const start = await evaluate('performance.timeOrigin');
    await rpc('Page.reload');
    await waitFor(`performance.timeOrigin !== ${start} && window.__themeTrace?.first`);
    const trace = await evaluate('window.__themeTrace');
    assert.equal(trace.skin,skin);
    assert.deepEqual(trace.seen,[first]);
    assert.equal(trace.first,first);
    const art = await evaluate(`(async () => {
      const hero = getComputedStyle(document.querySelector('.hero'),'::before').backgroundImage;
      const mark = getComputedStyle(document.querySelector('.brand-wordmark')).content;
      const image = async value => {
        const img = new Image();
        img.src = value.split('url("')[1]?.split('")')[0] || '';
        await img.decode();
        return {src:img.src,width:img.naturalWidth,height:img.naturalHeight};
      };
      return {poster:await image(hero),wordmark:await image(mark)};
    })()`);
    await verifyBundledAsset(`src/themes/${skin}.png`,art.poster.src);
    assert.ok(art.wordmark.height > 0 && art.wordmark.width > art.wordmark.height * 2);
    assert.ok(!wordmarks.has(art.wordmark.src),'The two retro themes need distinct wordmarks');
    wordmarks.add(art.wordmark.src);
    console.log('PASS bundled artwork and decoded wordmark',skin);
    const chart = `(${chartUsesCurrentGrid.toString()})()`;
    await waitFor(chart);
    const before = await evaluate("getComputedStyle(document.documentElement).getPropertyValue('--line')");
    const origin = await evaluate('performance.timeOrigin');
    await scheme(next);
    await waitFor(`document.documentElement.dataset.theme === '${next}' && ${chart}`);
    assert.equal(await evaluate('performance.timeOrigin'),origin);
    assert.equal(await evaluate('document.documentElement.dataset.skin'),skin);
    assert.notEqual(await evaluate("getComputedStyle(document.documentElement).getPropertyValue('--line')"),before);
    console.log('PASS first dashboard and live system palette without reload',skin,first,next);

    try {
      await rpc('Emulation.setDeviceMetricsOverride',{width:760,height:540,deviceScaleFactor:1,mobile:false});
      await clickNav('硬件监控');
      await waitFor("[...document.querySelectorAll('.workspace button')].some(b=>b.textContent==='硬件实验台')");
      await button('硬件实验台');
      await waitFor("document.querySelectorAll('.lab-tabs [role=tab]').length===5");
      for (const label of ['硬件档案','性能快测','烤机压测','屏幕测试','外设测试']) {
        await button(label);
        await waitFor(`document.querySelector('.lab-tabs [aria-selected=true]')?.textContent==='${label}'`);
        const fits = await evaluate(`(async () => {
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const page = document.querySelector('.workspace');
          return document.documentElement.scrollWidth <= innerWidth + 1 && page.scrollWidth <= page.clientWidth + 1 &&
            [...page.querySelectorAll('.lab-tab')].every(tab => {
              const box = tab.getBoundingClientRect();
              return box.width > 0 && box.left >= 0 && box.right <= innerWidth + 1;
            });
        })()`);
        assert.ok(fits,`${skin} ${label} overflow at 760×540`);
      }
      console.log('PASS five compact hardware lab tabs',skin);
      await verifyLabKeyboard(skin);
    } finally {
      await rpc('Emulation.clearDeviceMetricsOverride');
    }
  }
}

async function verifyStartupThemes() {
  await rpc('Page.enable');
  const probe = await rpc('Page.addScriptToEvaluateOnNewDocument',{source:`(() => {
    const trace = window.__themeTrace = {seen:[]};
    const observer = new MutationObserver(() => {
      const theme = document.documentElement?.dataset.theme;
      if (theme && trace.seen.at(-1)!==theme) trace.seen.push(theme);
      if (document.querySelector('.hero h1')) {
        trace.first = theme ?? 'unset';
        trace.skin = document.documentElement.dataset.skin ?? 'glass';
        trace.background = getComputedStyle(document.body).backgroundColor;
        observer.disconnect();
      }
    });
    observer.observe(document,{subtree:true,childList:true,attributes:true,attributeFilter:['data-theme']});
  })()`});
  const previous = await data('settings');
  try {
    for (const [theme,scheme,expected] of [['dark','light','dark'],['light','dark','light'],['system','dark','dark'],['system','light','light']]) {
      await rpc('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:scheme}]});
      await data('save_settings',{value:{...previous,theme}});
      const start = await evaluate('performance.timeOrigin');
      await rpc('Page.reload');
      await waitFor(`performance.timeOrigin !== ${start} && window.__themeTrace?.first && document.documentElement.dataset.theme === '${expected}'`);
      const trace = await evaluate('window.__themeTrace');
      console.log('First dashboard render',theme,scheme,trace);
      assert.deepEqual(trace.seen,[expected]);
      assert.equal(trace.first,expected);
      assert.equal(trace.background,expected==='dark'?'rgb(26, 19, 35)':'rgb(246, 240, 252)');
    }
    if (previous.appearance) await verifyRetroThemes(previous);
  } finally {
    await rpc('Page.removeScriptToEvaluateOnNewDocument',{identifier:probe.identifier});
    await rpc('Emulation.setEmulatedMedia',{features:[]});
    await data('save_settings',{value:previous});
    await rpc('Page.disable');
  }
}

async function verifyWindowLayouts() {
  initialSettings = await data('settings');
  const [major,minor,patch] = (await data('overview')).host.version.split('.').map(Number);
  if (major>0 || minor>1 || (minor===1 && patch>=95)) {
    assert.equal(initialSettings.theme,'dark');
    await waitFor("document.querySelector('.hero h1') && document.documentElement.dataset.theme === 'dark'");
    await verifyHeroBackground('dark');
    console.log('PASS fresh profile starts with the original dark dashboard artwork');
  }
  if (major>0 || minor>1 || (minor===1 && patch>=94)) await verifyStartupThemes();
  const windows = [
    {width:760,height:540,deviceScaleFactor:1},
    {width:900,height:650,deviceScaleFactor:1.5},
    {width:902,height:650,deviceScaleFactor:1.5},
    {width:1280,height:800,deviceScaleFactor:1},
  ];
  try {
    const skins = initialSettings.appearance ? ['glass','expo','night'] : ['glass'];
    for (const skin of skins) for (const theme of ['light','dark']) {
      const value = skin === 'glass' ? {...initialSettings,theme} :
        {...initialSettings,appearance:{...initialSettings.appearance,skin,[skin]:theme}};
      await data('save_settings',{value});
      const start = await evaluate('performance.timeOrigin');
      await rpc('Page.reload');
      await waitFor(`performance.timeOrigin !== ${start} && document.querySelector('.hero h1') &&
        (document.documentElement.dataset.skin ?? 'glass') === '${skin}' && document.documentElement.dataset.theme === '${theme}'`);
      for (const window of windows) {
        await rpc('Emulation.setDeviceMetricsOverride',{...window,mobile:false});
        if (window.width === 760) {
          await clickNav('游戏优化');
          await waitFor("document.querySelector('select[aria-label=游戏进程]')");
          await evaluate("document.querySelector('button[aria-label=通知]').click()");
          await waitFor("document.querySelector('.notifications')");
          await verifyOpaqueSurface('.notifications');
          await evaluate("document.querySelector('button[aria-label=关闭通知]').click()");
          await waitFor("!document.querySelector('.notifications')");
          await clickNav('总览');
          await waitFor("document.querySelector('.hero-actions .primary')");
          await verifyDashboardDialogs();
          console.log(`PASS ${skin} ${theme} compact notification and confirmation surfaces cover underlying content`);
          console.log(`PASS ${skin} ${theme} compact one-click and Boost warnings, safe defaults and cancellation`);
        }
        for (const label of labels) {
          await clickNav(label);
          await waitFor(`document.querySelector('nav [aria-current="page"]')?.getAttribute('aria-label') === ${JSON.stringify(label)} && document.querySelector('.workspace h2,.workspace h1')`);
          const layout = await evaluate(`(async () => {
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            const workspace = document.querySelector('.workspace');
            const bounds = Object.fromEntries(['.sidebar','.topbar','.workspace','.footer'].map(selector => {
              const {left,right,top,bottom} = document.querySelector(selector).getBoundingClientRect();
              return [selector,{left,right,top,bottom}];
            }));
            return {width:innerWidth,height:innerHeight,dpr:devicePixelRatio,bounds,
              documentOverflow:document.documentElement.scrollWidth-innerWidth,
              workspaceOverflow:workspace.scrollWidth-workspace.clientWidth};
          })()`);
          const context = `${skin} ${theme} ${window.width}×${window.height} ${label}: ${JSON.stringify(layout)}`;
          assert.ok(Math.abs(layout.width-window.width) <= 1 && Math.abs(layout.height-window.height) <= 1,context);
          assert.ok(Math.abs(layout.dpr-window.deviceScaleFactor) < 0.001,context);
          assert.ok(layout.documentOverflow <= 1 && layout.workspaceOverflow <= 1,context);
          const expectedSidebarWidth = window.width <= 900 ? 61 : window.width <= 1050 ? 178 : 220;
          assert.ok(Math.abs(layout.bounds['.sidebar'].right-expectedSidebarWidth) <= 1,context);
          for (const {left,right,top,bottom} of Object.values(layout.bounds)) {
            assert.ok(left >= -1 && right <= window.width+1 && right > left &&
              top >= -1 && bottom <= window.height+1 && bottom > top,context);
          }
        }
        console.log(`PASS ${labels.length} ${skin} ${theme} pages at ${window.width}×${window.height}, device scale ${window.deviceScaleFactor}`);
      }
    }
  } finally {
    await rpc('Emulation.clearDeviceMetricsOverride');
    await data('save_settings',{value:initialSettings});
  }
}

async function verifyCleanupPermissions() {
  const temp = dirname(fixturePath);
  assert.equal(temp,join(process.env.LOCALAPPDATA,'Temp'));
  const denied = fixturePath.replace(/\.tmp$/i,'-denied.tmp');
  const allowed = fixturePath.replace(/\.tmp$/i,'-allowed.tmp');
  assert.equal(new Set([fixturePath,denied,allowed]).size,3);
  const old = new Date(Date.now()-3*86400000);
  const content = 'permission cleanup fixture';
  const files = [];
  let permissionsRestored = true;

  function setDeleteDenied(deny) {
    if (deny) permissionsRestored = false;
    execFileSync('pwsh',['-NoProfile','-NonInteractive','-Command',`
      $ErrorActionPreference = 'Stop'
      $path = $env:CYBERGAME_ACL_FIXTURE
      $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
      $targets = @(
        @{path = $path; right = 'Delete'},
        @{path = (Split-Path -Parent $path); right = 'DeleteSubdirectoriesAndFiles'}
      )
      foreach ($target in $targets) {
        if (!(Test-Path -LiteralPath $target.path)) { continue }
        $acl = Get-Acl -LiteralPath $target.path
        $rule = [Security.AccessControl.FileSystemAccessRule]::new($sid,$target.right,'Deny')
        if (${deny ? '$true' : '$false'}) { $acl.AddAccessRule($rule) }
        else { $acl.RemoveAccessRuleSpecific($rule) }
        Set-Acl -LiteralPath $target.path -AclObject $acl
      }
    `],{env:{...process.env,CYBERGAME_ACL_FIXTURE:denied},encoding:'utf8',timeout:15000,windowsHide:true});
    permissionsRestored = !deny;
  }

  async function scanAndSelect(paths) {
    await evaluate("document.querySelector('.workspace .primary').click()");
    for (const path of paths) {
      const selector = JSON.stringify(`input[aria-label=${JSON.stringify('选择 '+path)}]`);
      await waitFor(`document.querySelector(${selector})`);
      await evaluate(`document.querySelector(${selector}).click()`);
    }
  }

  async function confirm() {
    await button('删除所选文件');
    await waitFor("document.querySelector('[role=alertdialog] .primary')");
    assert.equal(readFileSync(denied,'utf8'),content);
    await evaluate("document.querySelector('[role=alertdialog] .primary').click()");
  }

  const resultRow = `[...document.querySelectorAll('.workspace tbody tr')].find(row=>row.cells[0]?.textContent===${JSON.stringify(denied)})`;
  try {
    for (const path of [denied,allowed]) {
      writeFileSync(path,content,{flag:'wx'});
      files.push(path);
      utimesSync(path,old,old);
    }
    await clickNav('垃圾清理');
    await scanAndSelect([denied,allowed]);
    setDeleteDenied(true);
    await confirm();
    await waitFor(resultRow);
    assert.equal(await evaluate(`(${resultRow}).cells[1].textContent`),'失败');
    assert.match(await evaluate(`(${resultRow}).cells[2].textContent`),/os error 5/);
    const summary = await evaluate("document.querySelector('.workspace .notice[role=status]')?.textContent ?? ''");
    assert.match(summary,/1 项已删除.*1 项失败.*0 项跳过/s);
    assert.equal(readFileSync(denied,'utf8'),content);
    assert.equal(existsSync(allowed),false);
    const audit = (await data('history')).operations;
    assert.ok(audit.some(entry=>entry.target===denied && entry.status==='失败' && !entry.file_effect));
    assert.ok(audit.some(entry=>entry.target===allowed && entry.status==='成功' && entry.file_effect==='removed'));
    setDeleteDenied(false);
    await scanAndSelect([denied]);
    await confirm();
    await waitFor(`(${resultRow})?.cells[1]?.textContent === '成功'`);
    assert.equal(existsSync(denied),false);
    console.log('PASS NTFS access denial after scan, mixed cleanup summary and audit, and reviewed retry after permissions were restored');
  } finally {
    if (!permissionsRestored) setDeleteDenied(false);
    for (const path of files.filter(existsSync)) unlinkSync(path);
  }
}

async function verifyRegistryStartup() {
  const name = `CyberGame QA ${process.pid}-${Date.now()}`;
  const original = '"%SystemRoot%\\System32\\notepad.exe"';
  const replacement = '"%SystemRoot%\\System32\\cmd.exe" /c exit';
  function registry(action) {
    return JSON.parse(execFileSync('pwsh',['-NoProfile','-NonInteractive','-Command',`
      $ErrorActionPreference = 'Stop'
      [Console]::OutputEncoding = [Text.UTF8Encoding]::new()
      $hive = [Microsoft.Win32.Registry]::CurrentUser
      $name = $env:CYBERGAME_TEST_RUN_NAME
      $run = $hive.CreateSubKey('Software\\Microsoft\\Windows\\CurrentVersion\\Run')
      $backup = $null
      try {
        $backup = $hive.OpenSubKey('Software\\CyberGame\\DisabledStartup', $true)
        switch ($env:CYBERGAME_TEST_RUN_ACTION) {
          'original' { $run.SetValue($name,$env:CYBERGAME_TEST_RUN_ORIGINAL,'ExpandString') }
          'replacement' { $run.SetValue($name,$env:CYBERGAME_TEST_RUN_REPLACEMENT,'String') }
          'remove' { $run.DeleteValue($name,$false) }
          'cleanup' { $run.DeleteValue($name,$false); if ($backup) { $backup.DeleteValue($name,$false) } }
        }
        function Entry($key) {
          if (!$key -or $key.GetValueNames() -notcontains $name) { return $null }
          @{type=$key.GetValueKind($name).ToString();value=$key.GetValue($name,$null,'DoNotExpandEnvironmentNames')}
        }
        foreach ($key in @($run, $backup)) {
          if ($key -and ($key.GetValueNames() -match '^CyberGame[.]Transaction[.][a-f0-9]{32}$')) {
            throw 'A transaction marker persisted in the Windows registry.'
          }
        }
        @{run=(Entry $run);backup=(Entry $backup)} | ConvertTo-Json -Compress
      } finally {
        if ($backup) { $backup.Dispose() }
        $run.Dispose()
      }
    `],{encoding:'utf8',timeout:15000,windowsHide:true,env:{...process.env,
      CYBERGAME_TEST_RUN_NAME:name,CYBERGAME_TEST_RUN_ACTION:action,
      CYBERGAME_TEST_RUN_ORIGINAL:original,CYBERGAME_TEST_RUN_REPLACEMENT:replacement,
    }}));
  }
  const lookup = `[...document.querySelectorAll('.workspace tbody tr')].find(row=>row.cells[0]?.textContent===${JSON.stringify(name)})`;
  async function confirm(label) {
    await waitFor(`(${lookup})?.querySelector('button:not([disabled])')`);
    await evaluate(`[...(${lookup}).querySelectorAll('button')].find(button=>button.textContent===${JSON.stringify(label)}).click()`);
    await waitFor("document.querySelector('[role=alertdialog] .primary')");
    await evaluate("document.querySelector('[role=alertdialog] .primary').click()");
  }
  const before = {type:'ExpandString',value:original};
  const newer = {type:'String',value:replacement};
  try {
    assert.deepEqual(registry('original'),{run:before,backup:null});
    const entry = (await data('startup')).entries.find(item=>item.name===name && item.source==='HKCU Run');
    assert.equal(entry?.target,original);
    assert.match(entry.registry_revision,/^[0-9a-f]{64}$/);
    const reviewed = {name,revision:entry.registry_revision,restore:false};
    assert.equal((await request('startup_run',{...reviewed,confirmed:false})).success,false);
    registry('replacement');
    assert.equal((await request('startup_run',{...reviewed,confirmed:true})).success,false);
    assert.deepEqual(registry('read'),{run:newer,backup:null});
    assert.deepEqual(registry('original'),{run:before,backup:null});
    await clickNav('启动项管理');
    await confirm('禁用');
    await waitFor(`!(${lookup})`);
    assert.deepEqual(registry('read'),{run:null,backup:before});
    await clickNav('恢复中心');
    registry('replacement');
    await confirm('恢复注册表启动项');
    await waitFor("document.querySelector('.workspace [role=alert]')?.textContent.includes('同名启动项')");
    assert.deepEqual(registry('read'),{run:newer,backup:before});
    registry('remove');
    await confirm('恢复注册表启动项');
    await waitFor(`!(${lookup})`);
    assert.deepEqual(registry('read'),{run:before,backup:null});
    const operations=(await data('recovery_overview')).operations.filter(item=>item.target===`HKCU Run · ${name}`);
    for (const [action,status] of [['禁用启动项','成功'],['恢复启动项','失败'],['恢复启动项','成功']]) {
      assert.ok(operations.some(item=>item.action===action && item.status===status));
    }
    console.log('PASS current-user Run confirmation, stale-value rejection, atomic raw backup, conflict-safe restore and independent audit');
  } finally {
    registry('cleanup');
  }
}

async function verifyRecycle() {
  const recycle = await data('recycle_summary');
  assert.ok(Number.isInteger(recycle.count) && recycle.count>=0 && Number.isFinite(recycle.bytes) && recycle.bytes>=0);
  const binItems = JSON.parse(await data('tool',{tool:'recycle_items',confirmed:false}));
  assert.ok(Array.isArray(binItems) && binItems.length<=100 && binItems.every(item=>typeof item.name==='string'));
  const native = await data('recycle_scan');
  assert.ok(Array.isArray(native.items) && native.items.length<=100);
  assert.equal((await request('recycle_delete',{batch:native.batch,ids:[0],confirmed:false})).success,false);
  assert.equal((await request('recycle_delete',{batch:native.batch+1,ids:[0],confirmed:true})).success,false);
  if (recycle.count > 0) assert.ok(binItems.length > 0);
  await clickNav('垃圾清理');
  await button('扫描回收站');
  await waitFor("[...document.querySelectorAll('.workspace section')].some(panel => panel.querySelector('h2')?.textContent==='Windows 回收站' && panel.innerText.includes('共 ') && (panel.querySelector('tbody') || panel.innerText.includes('Windows 未返回回收站项目')))");
  console.log(`PASS read-only Windows Recycle Bin: ${recycle.count} reported items, ${recycle.bytes} bytes, ${binItems.length} preview rows`);
}

function explorerLocations() {
  return execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',
    '[Console]::OutputEncoding = [Text.UTF8Encoding]::new(); (New-Object -ComObject Shell.Application).Windows() | ForEach-Object { if ($_.FullName -like "*explorer.exe") { $_.Document.Folder.Self.Path } }'
  ],{encoding:'utf8',windowsHide:true}).split(/\r?\n/);
}

const normalizeExplorerPath = path => path.trim().replace(/[\\/]+$/,'').toLowerCase();

async function waitForExplorerLocation(directory) {
  const expected = normalizeExplorerPath(directory);
  let visible;
  const deadline = Date.now() + Math.max(8000,defaultWaitMs);
  do {
    visible = explorerLocations().filter(Boolean);
    if (visible.some(path=>normalizeExplorerPath(path)===expected)) return;
    await delay(300);
  } while (Date.now() < deadline);
  throw new Error(`Explorer did not expose ${directory}. Visible locations: ${visible.join('; ')}`);
}

async function verifySoftwareLocation(expectedDirectory) {
  const paths = explorerLocations;
  const normalized = normalizeExplorerPath;
  const baseline = new Set(paths().map(normalized));
  const software = await data('software');
  // NSIS quotes InstallLocation. Keep its raw value for the UI and registry check.
  const candidates = software.map(item=>({
    ...item, directory:item.location.trim().replace(/^"([^"]+)"$/,'$1')
  })).filter(({directory}) => /^[A-Z]:\\.*\s/i.test(directory) &&
    (!expectedDirectory || normalized(directory)===normalized(expectedDirectory)) &&
    !baseline.has(normalized(directory)) &&
    statSync(directory,{throwIfNoEntry:false})?.isDirectory());
  const target = candidates.find(item=>item.directory.endsWith('\\')) ?? candidates[0];
  assert.ok(target, 'A local registered install directory containing spaces is required');
  for (const location of ['https://example.invalid/', 'C:relative', 'C:\\Windows\\..\\Users', dirname(fileURLToPath(import.meta.url))]) {
    const reply = await request('open_install_location',{location});
    assert.equal(reply.success,false,location);
    assert.match(reply.error.message,/本地安装目录|软件清单/);
  }
  await clickNav('软件管理');
  await waitFor("document.querySelector('.workspace tbody tr')");
  await evaluate(`(() => {
    const scope = document.querySelector('[aria-label=软件安装范围]');
    scope.value = ${JSON.stringify(target.source)};
    scope.dispatchEvent(new Event('change',{bubbles:true}));
  })()`);
  await waitFor(`[...document.querySelectorAll('.workspace tbody tr small')].every(x => x.textContent === ${JSON.stringify(target.source)})`);
  await evaluate(`(() => {
    const row = [...document.querySelectorAll('.workspace tbody tr')].find(tr =>
      tr.cells[0]?.firstChild?.textContent === ${JSON.stringify(target.name)} &&
      tr.cells[1]?.textContent === ${JSON.stringify(target.version || 'N/A')});
    row.querySelector('button').click();
  })()`);
  await waitFor(`document.querySelector('.workspace dl')?.textContent.includes(${JSON.stringify(target.location)})`);
  console.log('PASS Windows uninstall-registry inventory, installation scope filter, visible detail, and rejection of unregistered paths');
  await button('打开安装目录');
  await waitFor("document.querySelector('.workspace [role=alert], .workspace [role=status]:not(:has(.spin))')");
  assert.equal(await evaluate("document.querySelector('.workspace [role=alert]')?.textContent ?? null"),null);
  assert.match(await evaluate("document.querySelector('.workspace [role=status]').textContent"),/已请求资源管理器打开安装目录/);
  console.log('PASS the app submitted the checked installation directory to Windows Explorer');
  await waitForExplorerLocation(target.directory);
  console.log(`PASS source filter, install details, rejection of unregistered paths, and Explorer window at the recorded directory (quoted: ${target.location!==target.directory}, trailing separator: ${target.directory.endsWith('\\')})`);
}

async function verifyExplorerLocations() {
  const fixture = JSON.parse(readFileSync(fixturePath,'utf8'));
  const process = (await data('processes')).find(item=>item.pid===fixture.pid);
  assert.ok(process, 'The disposable process is not in the Windows process inventory');
  assert.equal(normalizeExplorerPath(process.path),normalizeExplorerPath(fixture.process));
  const baseline = new Set(explorerLocations().map(normalizeExplorerPath));
  for (const target of [fixture.process,fixture.startup]) {
    assert.ok(!baseline.has(normalizeExplorerPath(dirname(target))),'The fixture folder must start closed');
  }
  await verifyProcessDetails(process,true);

  await clickNav('启动项管理');
  await waitFor("[...document.querySelectorAll('.workspace button')].some(b=>b.textContent==='检查目标和发布者' && !b.disabled)");
  await button('检查目标和发布者');
  const expected = JSON.stringify(fixture.shortcut_name);
  const row = `[...document.querySelectorAll('.workspace tbody tr')].find(row=>row.cells[0]?.textContent===${expected})`;
  await waitFor(`(${row})?.querySelector('summary')?.textContent==='路径存在'`);
  const signed = (await data('startup_inspect')).entries.find(item=>item.name===fixture.shortcut_name);
  assert.equal(normalizeExplorerPath(signed.executable),normalizeExplorerPath(fixture.startup));
  assert.equal(signed.signature?.status,'valid');
  const stale = await request('open_startup_location',{name:signed.name,source:signed.source,executable:fixture.process});
  assert.equal(stale.success,false);
  await evaluate(`(${row}).querySelector('summary').click()`);
  await evaluate(`[...(${row}).querySelectorAll('button')].find(b=>b.textContent==='打开目标目录').click()`);
  await waitFor("document.querySelector('.workspace').innerText.includes('已请求资源管理器打开启动项目录')");
  await waitForExplorerLocation(dirname(signed.executable));
  console.log('PASS Explorer exposed the fixture startup target directory');

  await verifySoftwareLocation(fixture.install);
}

async function verifySoftwareClassification() {
  const software = await data('software');
  const counts = Object.fromEntries(['msi','other','unknown'].map(kind=>[kind,software.filter(app=>app.installer===kind).length]));
  assert.equal(Object.values(counts).reduce((total,count)=>total+count,0),software.length);
  assert.ok(software.every(app=>!app.msi_product || app.installer==='msi'));
  const machine = JSON.parse(execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',`
    [Console]::OutputEncoding = [Text.UTF8Encoding]::new()
    $keys=@('HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
      'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*')
    $views=@(foreach ($key in $keys) {
      $entries=@(Get-ItemProperty -Path $key | Where-Object { $_.DisplayName -and $_.SystemComponent -ne 1 })
      $types=[ordered]@{msi=0;other=0;unknown=0}
      $dates=@(foreach ($entry in $entries) {
        if ($entry.WindowsInstaller -eq 1) { $types.msi++ }
        elseif ([string]::IsNullOrWhiteSpace([string]$entry.UninstallString)) { $types.unknown++ }
        else { $types.other++ }
        $date=[datetime]::MinValue
        $culture=[Globalization.CultureInfo]::InvariantCulture
        if ([datetime]::TryParseExact(([string]$entry.InstallDate).Trim(),'yyyyMMdd',$culture,[Globalization.DateTimeStyles]::None,[ref]$date)) {
          $date.ToString('yyyy-MM-dd',$culture)
        } else { '' }
      })
      @{types=$types;dates=$dates}
    })
    ConvertTo-Json -InputObject $views -Compress -Depth 4
  `],{encoding:'utf8',windowsHide:true}));
  const systemScopes = ['系统 64 位','系统 32 位'];
  const registered = item => item.registry_source ?? item.source;
  const normalizedDate = item => {
    const date = item.date.trim().replace(/^(\d{4})(\d{2})(\d{2})$/,'$1-$2-$3');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date.startsWith('0000')) return '';
    const time = Date.parse(date);
    return Number.isFinite(time) && new Date(time).toISOString().startsWith(date) ? date : '';
  };
  for (const [index, source] of systemScopes.entries()) {
    const entries = software.filter(app=>registered(app)===source);
    assert.deepEqual(Object.fromEntries(Object.keys(counts).map(kind=>[
      kind,entries.filter(app=>app.installer===kind).length,
    ])),machine[index].types);
    assert.deepEqual(entries.map(normalizedDate).sort(),machine[index].dates.sort());
  }
  await clickNav('软件管理');
  const select = "document.querySelector('[aria-label=软件安装类型]')";
  await waitFor(select);
  for (const [kind, label] of Object.entries({msi:'Windows Installer (MSI)',other:'其他卸载登记',unknown:'未提供卸载类型'})) {
    await evaluate(`(() => { const input=${select}; input.value=${JSON.stringify(kind)}; input.dispatchEvent(new Event('change',{bubbles:true})); })()`);
    await waitFor(`document.querySelectorAll('.workspace tbody tr').length===${counts[kind]}`);
    if (!counts[kind]) continue;
    await evaluate("document.querySelector('.workspace tbody button[aria-expanded=false]').click()");
    await waitFor(`document.querySelector('.workspace dl')?.innerText.includes(${JSON.stringify(label)})`);
    await evaluate("document.querySelector('.workspace tbody button[aria-expanded=true]').click()");
  }
  const sourceSelect = "document.querySelector('[aria-label=软件安装范围]')";
  const changeFilter = (selector, value) => evaluate(`(() => {
    const input=${selector};
    input.value=${JSON.stringify(value)};
    input.dispatchEvent(new Event('change',{bubbles:true}));
  })()`);
  const rowDates = "[...document.querySelectorAll('.workspace tbody tr')].map(row=>row.cells[3].textContent)";
  let datedRecords = 0;
  for (const source of new Set([...systemScopes,...software.map(app=>app.source)])) {
    const entries = software.filter(app=>app.source===source);
    const dates = entries.map(normalizedDate);
    const msiCount = entries.filter(app=>app.installer==='msi').length;
    assert.equal(await evaluate(`[...(${sourceSelect}).options].some(option=>option.value===${JSON.stringify(source)})`),dates.length > 0);
    if (!dates.length) continue;
    await changeFilter(sourceSelect, source);
    await changeFilter(select, 'msi');
    await waitFor(`document.querySelectorAll('.workspace tbody tr').length===${msiCount} &&
      [...document.querySelectorAll('.workspace tbody td small')].every(row=>row.textContent===${JSON.stringify(source)})`);
    await changeFilter(select, '');
    await changeFilter("document.querySelector('[aria-label=软件排序]')", 'date');
    const expectedDates = dates.sort((a,b)=>b.localeCompare(a)).map(date=>date || '—');
    await waitFor(`JSON.stringify(${rowDates})===JSON.stringify(${JSON.stringify(expectedDates)})`);
    await evaluate("document.querySelector('.workspace tbody button[aria-expanded=false]').click()");
    const firstDate = expectedDates[0] === '—' ? '无有效记录' : expectedDates[0];
    await waitFor(`document.querySelector('.workspace dl dd:last-child')?.textContent===${JSON.stringify(firstDate)}`);
    await evaluate("document.querySelector('.workspace tbody button[aria-expanded=true]').click()");
    datedRecords += expectedDates.filter(date=>date !== '—').length;
  }
  await evaluate(`(() => {
    for (const [input,value] of [[document.querySelector('[aria-label=软件安装范围]'),''],[document.querySelector('[aria-label=软件排序]'),'name']]) {
      input.value=value;
      input.dispatchEvent(new Event('change',{bubbles:true}));
    }
  })()`);
  await waitFor(`document.querySelectorAll('.workspace tbody tr').length===${software.length}`);
  console.log(`PASS software installer categories and UI filters match the Windows inventory (${JSON.stringify(counts)}); both system registry views independently checked`);
  console.log(`PASS software registration dates match the Windows registry and sort newest first (${datedRecords} dated entries)`);
}

async function verifyMsiUninstall(fixture, marker, userRegistration) {
  const software = await data('software');
  const candidates = fixture
    ? software.filter(item => item.msi_product === fixture && item.name === 'CyberGame Disposable MSI Fixture' && item.publisher === 'CyberGame Test')
    : software.filter(item => item.msi_product && software.filter(other => other.msi_product === item.msi_product).length === 1);
  const msiArgs = item => ({product:item.msi_product,source:item.source,registry_source:item.registry_source,name:item.name,version:item.version});
  let target;
  for (const item of candidates) {
    const eligibility = await request('verify_msi_uninstall', msiArgs(item));
    if (eligibility.success && eligibility.data === true) { target = item; break; }
    if (fixture) assert.fail(eligibility.error?.message);
  }
  if (fixture) assert.ok(target, 'The requested disposable MSI must be registered');
  if (!target) {
    console.log('LIMIT no unambiguous removable MSI found for confirmation verification');
    return;
  }
  const args = msiArgs(target);
  if (userRegistration) {
    assert.ok(fixture && marker && existsSync(marker));
    assert.equal(target.source,'当前用户');
    const expected = userRegistration.startsWith('HKCU:') ? '当前用户' : userRegistration.includes('WOW6432Node') ? '系统 32 位' : '系统 64 位';
    assert.equal(target.registry_source,expected);
    const mismatched = await request('verify_msi_uninstall',{...args,source:'系统 64 位'});
    assert.equal(mismatched.success,false);
    assert.match(mismatched.error.message,/登记已更改/);
    const staleRegistry = await request('uninstall_msi',{...args,registry_source:'invalid',confirmed:true});
    assert.equal(staleRegistry.success,false);
    assert.match(staleRegistry.error.message,/登记已更改/);
    console.log('PASS current-user MSI target and rejection of a mismatched system scope');
  }
  const auditRows = () => data('history').then(history => history.operations.filter(item =>
    item.action === '卸载 MSI 软件' && item.target.includes(target.msi_product)));
  const before = await auditRows();
  assert.match((await request('uninstall_msi',{...args,confirmed:false})).error.message,/请确认/);
  assert.match((await request('uninstall_msi',{...args,product:'invalid',confirmed:true})).error.message,/产品代码无效/);
  assert.match((await request('uninstall_msi',{...args,name:`${target.name} stale`,confirmed:true})).error.message,/登记已更改/);
  await clickNav('软件管理');
  await waitFor("document.querySelector('.workspace tbody tr')");
  if (userRegistration) {
    await evaluate(`(() => {
      const scope = document.querySelector('[aria-label=软件安装范围]');
      scope.value='当前用户';
      scope.dispatchEvent(new Event('change',{bubbles:true}));
    })()`);
    await waitFor("[...document.querySelectorAll('.workspace tbody tr small')].every(node=>node.textContent==='当前用户')");
  }
  await evaluate(`(() => {
    const row = [...document.querySelectorAll('.workspace tbody tr')].find(tr =>
      tr.cells[0]?.firstChild?.textContent === ${JSON.stringify(target.name)} &&
      tr.cells[0]?.querySelector('small')?.textContent === ${JSON.stringify(target.source)} &&
      tr.cells[1]?.textContent === ${JSON.stringify(target.version || 'N/A')});
    row.querySelector('button').click();
  })()`);
  await waitFor("[...document.querySelectorAll('.workspace button')].some(button => button.textContent === '启动 MSI 卸载' && !button.disabled)");
  if (userRegistration) {
    const label = await evaluate("document.querySelector('[aria-label=卸载登记位置]').textContent");
    assert.equal(label,userRegistration.slice(0,4)+' · '+target.registry_source);
  }
  await button('启动 MSI 卸载');
  await waitFor(`document.querySelector('[role=alertdialog]')?.textContent.includes(${JSON.stringify(target.name)})`);
  await evaluate("[...document.querySelectorAll('[role=alertdialog] button')].find(button => button.textContent === '取消').click()");
  await waitFor("!document.querySelector('[role=alertdialog]')");
  assert.deepEqual(await auditRows(), before);
  if (marker) assert.ok(existsSync(marker),'Cancellation must preserve the installed marker');
  console.log('PASS Windows Installer identity, confirmation, cancellation, invalid product and stale record rejection');
  if (fixture) {
    await button('启动 MSI 卸载');
    await evaluate("[...document.querySelectorAll('[role=alertdialog] button')].find(button => button.textContent === '确认执行').click()");
    if (marker) {
      const probe = fileURLToPath(new URL('./verify-msi-prompt.ps1',import.meta.url));
      const shell = userRegistration ? join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe') : 'pwsh';
      const output = execFileSync(shell,['-NoProfile','-File',probe,'-AppProcessId',processPid,'-Product',fixture,'-Marker',marker],{encoding:'utf8',windowsHide:true,timeout:35000}).trim();
      if (output) console.log(output);
    }
    await waitFor("document.querySelector('.workspace [role=alert]') || [...document.querySelectorAll('.workspace [role=status]')].some(entry=>entry.textContent.includes('Windows Installer 报告卸载完成'))", 90000);
    assert.equal(await evaluate("document.querySelector('.workspace [role=alert]')?.textContent ?? null"), null);
    if (marker) assert.equal(existsSync(marker),false,'Windows Installer must remove the installed marker');
    assert.ok(!(await data('software')).some(item => item.msi_product === fixture));
    assert.ok((await auditRows()).some(row => row.status === '成功' && !before.some(previous => previous.id === row.id)));
    console.log('PASS Windows Installer removed the disposable MSI and CyberGame recorded the result');
  }
}

async function verifyRecycleFixture() {
  const name = fixturePath.split(/[\\/]/).at(-1);
  const root = dirname(fixturePath).toLowerCase();
  const scan = await data('recycle_scan');
  const index = scan.items.findIndex(item=>item.name===name && item.original?.toLowerCase()===root);
  assert.ok(index >= 0,`The disposable file was absent from the Windows Recycle Bin preview (${scan.items.length} preview rows)`);
  const preview = scan.items[index];
  assert.ok(preview.can_delete,`The disposable file could not be selected: ${JSON.stringify(preview)}`);
  assert.equal(preview.bytes,Buffer.byteLength('CyberGame disposable recycle fixture'));
  assert.ok(preview.deleted > 0);
  const compatibilityPreview = JSON.parse(await data('tool',{tool:'recycle_items',confirmed:false}));
  const shellItem = compatibilityPreview.find(item=>item.name===name && item.original?.toLowerCase()===root);
  assert.equal(shellItem?.bytes,preview.bytes,'Windows PowerShell 5.1 must report the recycled file size');
  console.log('PASS Windows PowerShell 5.1 Shell preview reported the same disposable file size as the native scan');
  assert.equal((await request('recycle_delete',{batch:scan.batch,ids:[index],confirmed:false})).success,false);
  await clickNav('垃圾清理');
  await button('扫描回收站');
  const select = `document.querySelector('input[aria-label="${'选择 ' + name}"]')`;
  await waitFor(`${select} && !${select}.disabled`);
  await evaluate(`${select}.click()`);
  await button('永久删除所选文件');
  await waitFor("document.querySelector('[role=alertdialog]')?.innerText.includes('无法撤销')");
  await evaluate("[...document.querySelectorAll('[role=alertdialog] button')].find(b=>b.textContent==='取消').click()");
  await waitFor("!document.querySelector('[role=alertdialog]')");
  assert.ok(await evaluate(`${select}.checked`));
  assert.ok(!(await data('history')).operations.some(item=>item.action==='永久删除回收站文件' && item.target.toLowerCase()===fixturePath.toLowerCase()));
  await button('永久删除所选文件');
  await waitFor("document.querySelector('[role=alertdialog]')?.innerText.includes('无法撤销')");
  await evaluate("[...document.querySelectorAll('[role=alertdialog] button')].find(b=>b.textContent==='确认执行').click()");
  await waitFor(`document.querySelector('[aria-label=回收站清理结果]')?.innerText.includes(${JSON.stringify(name + ' · 已删除')})`);
  assert.ok(!(await data('recycle_scan')).items.some(item=>item.name===name && item.original?.toLowerCase()===root));
  assert.ok((await data('history')).operations.some(item=>item.action==='永久删除回收站文件' && item.target.toLowerCase()===fixturePath.toLowerCase() && item.status==='成功'));
  console.log('PASS selected disposable file deleted by Windows Shell, absent after rescan, and audited');
}
async function verifyProcessEvidence() {
    const pid=Number(processPid);
    assert.ok(Number.isInteger(pid) && pid>0);
    const target = item => item.name==='进程内存持续增长' && item.evidence.includes(`PID ${pid}）`);
    assert.ok(!(await data('diagnostics')).observations.some(target));
    for (let i=0; i<14; i++) {
      await delay(3000);
      const reading=(await data('processes')).find(process=>process.pid===pid);
      console.log(`Fixture PID ${pid}, IPC working set ${reading?.memory ?? 'unavailable'} bytes`);
      const observation=(await data('diagnostics')).observations.find(target);
      if (!observation) continue;
      assert.equal(observation.status,'警告');
      console.log(`PASS sustained Windows process working-set diagnosis: ${observation.evidence}`);
      await clickNav('性能诊断');
      await evaluate("document.querySelector('.workspace .primary').click()");
      await waitFor(`document.querySelector('.workspace').innerText.includes(${JSON.stringify(`PID ${pid}）`)})`);
      console.log('PASS live evidence displayed in the Windows UI');
      return verifyProcessCpuEvidence();
    }
    throw Error('No continuous working-set observation for test process');
}

async function verifyProcessCpuEvidence() {
  const pid = Number(processPid);
  const observe = async () => (await data('diagnostics')).observations.find(item=>
    item.name==='进程持续高 CPU' && item.evidence.includes(`PID ${pid}）`));
  assert.ok((await data('processes')).some(process=>process.pid===pid));
  assert.equal(await observe(),undefined);
  const start = Date.now();
  writeFileSync(fixturePath+'.cpu','start',{flag:'wx'});
  await delay(8500);
  assert.equal(await observe(),undefined,'A brief real CPU load must not trigger sustained diagnosis');
  let observation;
  while (Date.now()-start<42_000) {
    observation = await observe();
    if (observation) break;
    await delay(1000);
  }
  assert.ok(observation,'A sustained CPU load should trigger the diagnosis');
  assert.ok(Number(observation.evidence.match(/连续 (\d+) 秒/)?.[1])>=30,observation.evidence);
  console.log(`PASS sustained native process CPU: ${observation.evidence}; observed after ${Math.round((Date.now()-start)/1000)}s`);
  await clickNav('性能诊断');
  await evaluate("document.querySelector('.workspace .primary').click()");
  await waitFor(`document.querySelector('.workspace').innerText.includes(${JSON.stringify(`PID ${pid}）连续`)})`);
  if (screenshot && screenshot !== '-') {
    const image = await rpc('Page.captureScreenshot',{format:'png'});
    writeFileSync(screenshot,Buffer.from(image.data,'base64'));
  }
  while (!existsSync(fixturePath+'.idle') && Date.now()-start<50_000) await delay(250);
  assert.ok(existsSync(fixturePath+'.idle'),'The fixture must finish the CPU workload');
  for (let i=0; i<10; i++) {
    if (!await observe()) break;
    await delay(1000);
  }
  assert.equal(await observe(),undefined);
  assert.ok((await data('processes')).some(process=>process.pid===pid), 'CPU diagnosis must clear before the process exits');
  console.log('PASS CPU finding rendered in the Windows UI and cleared when the same process went idle');
}
let initialSettings;

async function verifyDiskActivity() {
  const drive = fixturePath.slice(0,2).toUpperCase();
  assert.match(drive,/^[A-Z]:$/);
  const observe = async () => (await data('diagnostics')).observations.find(item=>
    item.name==='磁盘持续活动' && item.evidence.startsWith(drive+' '));
  const reading = async () => (await data('overview')).sample.volumes.find(volume=>
    volume.mount.slice(0,2).toUpperCase()===drive)?.io;
  assert.equal(await observe(),undefined,'No warning at the start of the isolated session');
  const disk = spawn(memoryBytes,['-b128K','-t4','-o16','-r','-d50','-W0','-C0','-Su','-w0',fixturePath],
    {windowsHide:true,stdio:['ignore','pipe','pipe']});
  const exit = once(disk,'exit',{signal:AbortSignal.timeout(65_000)});
  let standardOutput = '', standardError = '';
  disk.stdout.on('data',chunk=>standardOutput+=chunk);
  disk.stderr.on('data',chunk=>standardError+=chunk);
  const samples = [];
  const at = Date.now();
  try {
    await delay(8500);
    assert.equal(await observe(),undefined,'A short workload must not trigger a sustained warning');
    let warning;
    while (Date.now()-at<46_000 && disk.exitCode===null) {
      const io = await reading();
      if (io) samples.push(io);
      warning = await observe();
      if (warning) break;
      await delay(1500);
    }
    assert.ok(warning,`No sustained warning. Last readings: ${JSON.stringify(samples.slice(-8))}. DiskSpd: ${standardError}`);
    assert.equal(warning.status,'警告');
    const seconds = Number(warning.evidence.match(/连续 (\d+) 秒/)?.[1]);
    assert.ok(seconds>=30,warning.evidence);
    assert.ok(samples.some(io=>io.active_percent>=90 && io.read_per_second>0));
    console.log(`PASS native sustained disk activity: ${warning.evidence}, detected after ${Math.round((Date.now()-at)/1000)}s of read-only load`);
    await clickNav('性能诊断');
    await waitFor("document.querySelector('.workspace .primary')?.textContent.trim()==='开始检测'");
    await evaluate("document.querySelector('.workspace .primary').click()");
    await waitFor(`document.querySelector('.workspace').innerText.includes(${JSON.stringify(drive+' 连续')})`);
    await waitFor("document.querySelector('.workspace').innerText.includes('查看卷活动和进程读写')");
    const image = await rpc('Page.captureScreenshot',{format:'png'});
    writeFileSync(screenshot,Buffer.from(image.data,'base64'));
    const [exitCode] = await exit;
    assert.equal(exitCode,0,standardError);
    writeFileSync(screenshot.replace(/\.png$/i,'-diskspd.txt'),standardOutput);
    for (let i=0;i<10;i++) {
      const io = await reading();
      if (io?.active_percent != null && io.active_percent<90 && !(await observe())) {
        console.log(`PASS warning clears after disk activity returns below 90% (${io.active_percent.toFixed(1)}%)`);
        return;
      }
      await delay(1000);
    }
    throw new Error('The test disk did not return below the activity threshold');
  } finally {
    if (disk.exitCode===null && disk.signalCode===null) disk.kill();
    await exit.catch(()=>{});
  }
}

async function verifyStartupApproval(fixtureName) {
  const reference = JSON.parse(execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',String.raw`
    [Console]::OutputEncoding = [Text.UTF8Encoding]::new()
    $root = 'Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved'
    $rows = foreach ($scope in @('CurrentUser','LocalMachine')) {
      $hive = [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]$scope,[Microsoft.Win32.RegistryView]::Registry64)
      foreach ($bucket in @('Run','Run32')) {
        $key = $hive.OpenSubKey("$root\$bucket")
        if ($key) {
          foreach ($name in $key.GetValueNames()) {
            $value = $key.GetValue($name)
            if ($value -is [byte[]]) {
              [pscustomobject]@{hive=$scope;bucket=$bucket;name=$name;hex=[BitConverter]::ToString($value)}
            }
          }
        }
      }
    }
    ConvertTo-Json -InputObject @($rows) -Compress
  `],{encoding:'utf8',windowsHide:true}));
  const sources = {'HKCU Run':['CurrentUser','Run'],'HKLM Run':['LocalMachine','Run'],'HKLM Run（32 位）':['LocalMachine','Run32']};
  const entries = (await data('startup')).entries;
  const states = new Set();
  for (const row of entries.filter(entry=>sources[entry.source])) {
    const [hive,bucket] = sources[row.source];
    const hex = reference.find(item=>item.hive===hive && item.bucket===bucket && item.name.toLowerCase()===row.name.toLowerCase())?.hex;
    const expected = hex === '02-00-00-00-00-00-00-00-00-00-00-00' ? 'Windows 记录为启用' :
      /^03-00-00-00(?:-[0-9A-F]{2}){8}$/.test(hex ?? '') && hex !== '03-00-00-00-00-00-00-00-00-00-00-00'
        ? 'Windows 记录为禁用' : 'Windows 状态未知';
    assert.equal(row.activation,expected,row.source);
    states.add(expected);
  }
  assert.equal(entries.find(entry=>entry.name===fixtureName && entry.local_shortcut)?.activation,'Windows 状态未知');
  const filter = "document.querySelector('select[aria-label=启动项启用状态]')";
  for (const state of states) {
    await evaluate(`{const filter=${filter}; filter.value=${JSON.stringify(state)}; filter.dispatchEvent(new Event('change',{bubbles:true}));}`);
    await waitFor(`(() => {
      const rows = [...${filter}.closest('section').querySelectorAll('tbody tr')];
      return rows.length && rows.every(row=>row.cells[1].querySelector('small').textContent===${JSON.stringify(state)});
    })()`);
  }
  await evaluate(`{const filter=${filter}; filter.value=''; filter.dispatchEvent(new Event('change',{bubbles:true}));}`);
  console.log(`PASS startup approval against native registry bytes and UI filtering: ${[...states].join(' / ')}`);
}

async function verifyDashboardConsent(fixture) {
  await clickNav('总览');
  await waitFor("document.querySelector('.hero-actions button')");
  await evaluate("[...document.querySelectorAll('.hero-actions button')].find(b=>b.textContent.trim()==='一键优化').click()");
  await waitFor("document.querySelector('.boost-dialog .boost-warn')",30000);
  const select = "document.querySelector('.boost-dialog details .boost-toggle input')";
  const consent = "document.querySelector('.boost-dialog [aria-label=确认所选高风险操作]')";
  const execute = "document.querySelector('.boost-dialog > .row.end .primary')";
  // Exercise the dialog without ever submitting the select-all list.
  await evaluate("document.querySelector('.boost-dialog details').open=true");
  await evaluate(`${select}.click()`);
  await waitFor(`${consent} && !${consent}.checked && ${execute}.disabled`);
  await evaluate(`${consent}.click()`);
  await waitFor(`!${execute}.disabled`);
  await evaluate("document.querySelector('.boost-mode button:last-child').click()");
  await waitFor(`!${consent}.checked && ${execute}.disabled`);
  await evaluate("document.querySelector('.boost-dialog > .row.end button:first-child').click()");
  await waitFor("!document.querySelector('.boost-dialog')");
  const plan = await data('one_click_preview');
  const file = plan.files.items.find(item => item.path === fixture);
  assert.equal(file?.rule_id,'cleanup.temp');
  const args = {batch:plan.batch,files:[file.id],pids:[],mode:'suppress',confirmed:true};
  assert.equal((await request('one_click_run',args)).success,false);
  assert.equal((await request('one_click_run',{...args,high_risk:{files:[file.id],pids:[1]}})).success,false);
  assert.ok(existsSync(fixture));
  const result = await data('one_click_run',{...args,high_risk:{files:[file.id],pids:[]}});
  assert.equal(result.results.length,1);
  assert.equal(result.results[0].item.rule_id,file.rule_id);
  assert.equal(result.results[0].outcome.status,'成功');
  assert.equal(existsSync(fixture),false);
  const audit = (await data('history')).operations[0];
  assert.equal(audit.rule_id,file.rule_id);
  assert.equal(audit.target,fixture);
  assert.equal(audit.file_effect,'removed');
  await clickNav('智能优化');
  console.log('PASS dashboard consent reset on mode change, selected fixture only and matching audit rule');
}

async function verifyOptimizationCancellation() {
  const fixture = fixturePath.replace(/\.tmp$/i,'-cancel-optimize.tmp');
  const buffer = Buffer.alloc(4*1024*1024,0x3c);
  writeFileSync(fixture,buffer,{flag:'wx'});
  try {
    const age = new Date(Date.now()-3*86400000);
    utimesSync(fixture,age,age);
    const before = (await data('history')).operations[0].id;
    await button('检查可执行项目');
    await waitFor("document.querySelector('.workspace input[type=checkbox]')");
    await button('选择全部安全检查');
    const checkbox = `input[aria-label=${JSON.stringify(`选择优化 ${fixture}`)}]`;
    await waitFor(`document.querySelector(${JSON.stringify(checkbox)})`);
    await evaluate(`document.querySelector(${JSON.stringify(checkbox)}).click()`);
    const [major,minor,patch] = (await data('overview')).host.version.split('.').map(Number);
    const hasRules = major > 0 || minor > 1 || patch >= 101;
    const consent = "document.querySelector('.workspace [aria-label=确认所选高风险操作]')";
    const execute = "[...document.querySelectorAll('.workspace button')].find(b=>b.textContent==='执行所选优化')";
    if (hasRules) {
      const mode = "document.querySelector('[aria-label=批量清理处理方式]')";
      assert.equal(await evaluate(`${mode}.value`),'quarantine');
      await button('查看确认清单');
      await waitFor(`${execute} && !${execute}.disabled`);
      assert.equal(await evaluate(`!!${consent}`),false);
      assert.ok(await evaluate("document.querySelector('.workspace .rule-details').textContent.includes('cleanup.isolate')"));
      await button('返回修改');
      await evaluate(`{ const select=${mode};select.value='delete';select.dispatchEvent(new Event('change',{bubbles:true})); }`);
      await button('查看确认清单');
      await waitFor(`${consent} && !${consent}.checked && ${execute}.disabled`);
      await evaluate(`${consent}.click()`);
      await waitFor(`!${execute}.disabled`);
      await button('返回修改');
    }
    await button('查看确认清单');
    if (hasRules) {
      await waitFor(`${consent} && !${consent}.checked && ${execute}.disabled`);
      await evaluate(`${consent}.click()`);
      await waitFor(`!${execute}.disabled`);
      console.log('PASS quarantine by default, explicit deletion authorization and consent reset after review');
    }
    await button('执行所选优化');
    const {DatabaseSync} = await import('node:sqlite');
    const appData = join(dirname(dirname(dirname(fixturePath))),'nexus','nexus.sqlite');
    const db = new DatabaseSync(appData,{timeout:3000});
    try {
      // Keep the first audit write in flight so the WebView can cancel between items.
      db.exec('BEGIN IMMEDIATE');
      await evaluate("document.querySelector('[role=alertdialog] .primary').click()");
      await waitFor("[...document.querySelectorAll('.workspace button')].some(b=>b.textContent==='取消剩余优化' && !b.disabled)");
      assert.equal(await data('optimize_cancel',{batch:0}),false);
      await button('取消剩余优化');
      await waitFor("document.querySelector('.workspace [role=status]')?.textContent.includes('已请求取消')");
    } finally {
      db.close();
    }
    await waitFor("document.querySelector('.workspace').innerText.includes('优化结果 · 成功 1 · 失败 0 · 跳过 0 · 已取消 3 项')");
    assert.deepEqual(readFileSync(fixture),buffer);
    const completed = (await data('history')).operations.filter(row=>row.id>before);
    assert.deepEqual(completed.map(({target,status})=>[target,status]),[['本机 Windows','成功']]);
    console.log('PASS cancel a confirmed optimization in the UI, finish the current item and preserve the remaining filesystem and audit state');
    if (hasRules) await verifyDashboardConsent(fixture);
  } finally {
    if (existsSync(fixture)) unlinkSync(fixture);
  }
}

async function verifyProcessDetails(fixture, requireExplorer = false) {
  const identity = {pid:fixture.pid,started:fixture.started};
  assert.equal((await request('process_details',{...identity,started:fixture.started+1})).success,false);
  assert.equal((await request('open_process_location',{...identity,started:fixture.started+1})).success,false);
  const details = await data('process_details',identity);
  const expectedAccount = execFileSync(join(process.env.SystemRoot,'System32','whoami.exe'),[],
    {encoding:'utf8',windowsHide:true}).trim();
  assert.equal(details.account?.toLocaleLowerCase(),expectedAccount.toLocaleLowerCase());
  assert.equal(details.path.toLowerCase(),fixture.path.toLowerCase());
  assert.equal(details.signature?.status,'valid');
  assert.match(details.signature.publisher,/Microsoft/i);

  await clickNav('进程管理');
  const row = `[...document.querySelectorAll('.workspace tbody tr')].find(tr=>tr.cells[1]?.textContent===${JSON.stringify(String(fixture.pid))})`;
  await waitFor(row);
  const select = (label,value) => evaluate(`(() => {
    const control = document.querySelector('select[aria-label=' + ${JSON.stringify(label)} + ']');
    control.value = ${JSON.stringify(value)};
    control.dispatchEvent(new Event('change',{bubbles:true}));
  })()`);
  await select('进程路径筛选','hidden');
  await waitFor(`!(${row})`);
  await select('进程路径筛选','visible');
  await select('进程排序','written');
  await waitFor(row);
  await evaluate(`(${row}).querySelector('button').click()`);
  const panel = "document.querySelector('.workspace section[aria-label$=进程详情]')";
  await waitFor(`(${panel})?.innerText.includes(${JSON.stringify(details.account)}) && (${panel})?.innerText.includes(${JSON.stringify(details.signature.publisher)})`);
  assert.equal(await evaluate(`(${panel}).querySelector('button').disabled`),false);
  await button('打开文件目录');
  await waitFor(`(${panel})?.innerText.includes('已请求资源管理器打开进程目录')`);
  console.log('PASS live process account matches whoami, Microsoft signature, path filter, stale identity rejection and directory handoff');
  const directory = dirname(details.path).toLowerCase();
  if (requireExplorer) {
    await waitForExplorerLocation(directory);
    console.log('PASS Explorer exposed the fixture process directory');
    return;
  }
  await delay(500);
  if (explorerLocations().some(path=>path.trim().toLowerCase()===directory)) {
    console.log('PASS Explorer exposed the fixture process directory');
  } else {
    console.log('LIMIT the isolated desktop did not expose the Explorer window for the process directory');
  }
}

async function verifyProcessNetwork() {
  let ready;
  for (let attempt = 0; !ready && attempt < 30; attempt++) {
    try { ready = JSON.parse(readFileSync(networkFixture,'utf8')); }
    catch { await delay(100); }
  }
  assert.ok(ready,'The Windows network fixture did not bind both loopback addresses');
  const {ports,pid} = ready;
  const sockets = [];
  try {
    for (const [index,host] of ['127.0.0.1','::1'].entries()) {
      const socket = createConnection({host,port:ports[index]});
      sockets.push(socket);
      await once(socket,'connect',{signal:AbortSignal.timeout(5000)});
    }
    await clickNav('进程管理');
    await evaluate(`(() => {
      const filter = document.querySelector('select[aria-label=进程路径筛选]');
      filter.value = '';
      filter.dispatchEvent(new Event('change',{bubbles:true}));
    })()`);
    const row = `[...document.querySelectorAll('.workspace tbody tr')].find(tr=>tr.cells[1]?.textContent===${JSON.stringify(String(pid))})`;
    await waitFor(row);
    const process = (await data('processes')).find(process=>process.pid===pid);
    assert.ok(process?.started);
    const identity = {pid,started:process.started};
    assert.deepEqual(await data('process_network',identity),{
      tcp_v4:{listening:1,established:1},tcp_v6:{listening:1,established:1},udp_v4:1,udp_v6:1,
    });
    assert.equal((await request('process_network',{...identity,started:identity.started+1})).success,false);
    await evaluate(`(${row}).querySelector('button').click()`);
    const display = (family,established) => `document.querySelector('[aria-label="${family} 网络活动"]')?.textContent.includes('TCP 已建立 ${established} · 侦听 1 · UDP 端点 1')`;
    await waitFor(`${display('IPv4',1)} && ${display('IPv6',1)}`);
    for (const socket of sockets) socket.destroy();
    await waitFor(`${display('IPv4',0)} && ${display('IPv6',0)}`);
    console.log('PASS per-PID IPv4 and IPv6 TCP/UDP counts, stale identity rejection, and live UI refresh after both TCP connections close');
  } finally {
    for (const socket of sockets) socket.destroy();
  }
}

async function verifyAbout(version) {
  const about = "[...document.querySelectorAll('.workspace section.panel')].find(section=>section.querySelector('h2')?.textContent==='关于 CyberGame')";
  await waitFor(`(${about})?.querySelector('#release-manifest:not(:disabled)')`);
  const source = new URL('../public/third-party-notices.txt',import.meta.url);
  const expectedNotices = readFileSync(source,'utf8');
  await button('查看许可证');
  const noticeText = "document.querySelector('pre[aria-label=直接依赖的许可证文本]')?.textContent";
  await waitFor(noticeText);
  const normalizedNotices = text => text.replace(/\r\n/g,'\n');
  assert.equal(normalizedNotices(await evaluate(noticeText)),normalizedNotices(expectedNotices));
  await button('收起许可证');

  const published = fileURLToPath(new URL(`../release/CyberGame-${version}-release.json`,import.meta.url));
  if (!existsSync(published) || !screenshot || screenshot === '-') {
    console.log('LIMIT local manifest and feedback output verification require the packaged release and a test output directory');
    return;
  }
  const base = mkdtempSync(join(dirname(screenshot),'about-'));
  const current = JSON.parse(readFileSync(published,'utf8').replace(/^\uFEFF/,''));
  const [major,minor,patch] = version.split('.').map(Number);
  const writeManifest = (tag, value) => {
    const path = join(base,`${tag}.json`);
    writeFileSync(path,JSON.stringify(value),{flag:'wx'});
    return path;
  };
  const newer = `${major}.${minor}.${patch+1}`;
  const fixtures = [
    [published,'当前版本与所选清单一致'],
    [writeManifest('newer',{...current,version:newer,artifacts:current.artifacts.map(item=>({...item,name:item.name.replace(version,newer)}))}),'所选清单包含较新版本'],
    [writeManifest('invalid',{...current,artifacts:[current.artifacts[0],current.artifacts[0]]}),'发行清单缺少有效的安装包和便携包校验信息'],
  ];
  const select = async (selector,path) => {
    const document = await rpc('DOM.getDocument');
    const {nodeId} = await rpc('DOM.querySelector',{nodeId:document.root.nodeId,selector});
    assert.ok(nodeId);
    await rpc('DOM.setFileInputFiles',{nodeId,files:[path]});
  };
  for (const [path, result] of [...fixtures,fixtures[0]]) {
    await select('#release-manifest',path);
    await waitFor(`(${about})?.textContent.includes(${JSON.stringify(result)})`);
  }
  assert.equal(await evaluate(`(${about})?.textContent.includes('所选清单包含较新版本')`),false);
  const verifyPackage = async (path,result) => {
    await waitFor("document.querySelector('#release-package:not(:disabled)')");
    await select('#release-package',path);
    await waitFor(`(${about})?.textContent.includes(${JSON.stringify(result)})`,60000);
  };
  for (const artifact of current.artifacts) {
    const path = join(dirname(published),artifact.name);
    assert.equal(artifact.bytes,statSync(path).size);
    await verifyPackage(path,`${artifact.name} 的 SHA-256 与所选发行清单一致`);
  }
  const zip = current.artifacts.find(item=>item.name.endsWith('.zip'));
  const modified = join(mkdtempSync(join(base,'changed-')),zip.name);
  const contents = readFileSync(join(dirname(published),zip.name));
  contents[0] ^= 1;
  writeFileSync(modified,contents,{flag:'wx'});
  await verifyPackage(modified,'文件的 SHA-256 与所选发行清单不匹配');
  const shorter = join(mkdtempSync(join(base,'short-')),zip.name);
  writeFileSync(shorter,contents.subarray(0,128),{flag:'wx'});
  await verifyPackage(shorter,'文件大小与所选发行清单不匹配');
  const unnamed = join(base,'renamed.zip');
  writeFileSync(unnamed,contents.subarray(0,128),{flag:'wx'});
  await verifyPackage(unnamed,'文件名与所选发行清单中的发布包不匹配');
  const modifiedHash = createHash('sha256').update(contents).digest('hex');
  await select('#release-manifest',writeManifest('legacy',{...current,artifacts:current.artifacts.map(({name,sha256})=>({name,sha256:name===zip.name ? modifiedHash : sha256}))}));
  await waitFor("document.querySelector('#release-package:not(:disabled)')");
  await verifyPackage(modified,`${zip.name} 的 SHA-256 与所选发行清单一致`);
  console.log('PASS both real release artifacts, modified bytes, size and name mismatches, and fallback for legacy manifests');

  const feedback = 'CyberGame 本地反馈验证\n复现步骤。';
  assert.equal((await request('save_feedback',{details:'   '})).success,false);
  assert.equal((await request('save_feedback',{details:'a'.repeat(4001)})).success,false);
  await evaluate(`(() => {
    const field=document.querySelector('#feedback-draft');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(field,${JSON.stringify(feedback)});
    field.dispatchEvent(new Event('input',{bubbles:true}));
  })()`);
  await waitFor("[...document.querySelectorAll('.workspace button')].some(b=>b.textContent==='保存反馈文本' && !b.disabled)");
  await button('保存反馈文本');
  const saved = "document.querySelector('[aria-label=反馈文件路径]')?.textContent";
  await waitFor(saved);
  const feedbackPath = await evaluate(saved);
  if (scope === 'isolated') assert.equal(dirname(feedbackPath),join(dirname(dirname(dirname(fixturePath))),'nexus'));
  assert.equal(readFileSync(feedbackPath,'utf8'),`CyberGame ${version}\n\n${feedback}\n`);
  await evaluate(`(${about}).scrollIntoView({block:'start'})`);
  const image = await rpc('Page.captureScreenshot',{format:'png'});
  writeFileSync(screenshot.replace(/\.png$/i,'-about.png'),Buffer.from(image.data,'base64'));
  console.log('PASS bundled license text, real local release file, newer and malformed manifests, and native feedback file contents');
}

async function verifyOnlineRelease() {
  const endpoint = 'https://api.github.com/repos/Yangzhou-Y/CyberGame/releases/latest';
  const response = await fetch(endpoint,{headers:{Accept:'application/vnd.github+json'},signal:AbortSignal.timeout(8000)});
  assert.equal(response.status,200);
  const latest = await response.json();
  const version = latest.tag_name.slice(1);
  const packageNames = [`CyberGame-${version}-x64-setup.exe`,`CyberGame-${version}-portable-x64.zip`];
  const packages = latest.assets.filter(asset=>packageNames.includes(asset.name));
  assert.equal(packages.length,2);

  await clickNav('设置');
  await waitFor("document.querySelector('#release-manifest:not(:disabled)')");
  const failureLog = [];
  ws.addEventListener('message', ({data}) => {
    const event = JSON.parse(data);
    if (event.method === 'Log.entryAdded') failureLog.push(event.params.entry.text);
    if (event.method === 'Network.loadingFailed') failureLog.push(event.params.errorText);
  });
  await rpc('Network.enable');
  await rpc('Log.enable');
  await button('在线检查更新');
  try {
    await waitFor("document.querySelector('#release-package:not(:disabled)')",12000);
  } catch (error) {
    const failure = await evaluate("document.querySelector('.about-grid [role=alert]')?.textContent");
    throw new Error([failure,...failureLog].filter(Boolean).join('\n'),{cause:error});
  }
  const hashes = await evaluate("[...document.querySelectorAll('.about-hashes code')].map(code=>code.textContent)");
  assert.deepEqual(hashes.sort(),packages.map(asset=>asset.digest.slice(7)).sort());
  console.log(`PASS WebView2 online query returned CyberGame ${version} and both real GitHub asset digests`);

  await rpc('Network.setBlockedURLs',{urls:[endpoint]});
  try {
    await button('在线检查更新');
    await waitFor("document.querySelector('.about-grid')?.textContent.includes('无法连接 GitHub，请检查网络后重试。')",12000);
    assert.equal(await evaluate("document.querySelector('.about-hashes') === null"),true);
  } finally {
    await rpc('Network.setBlockedURLs',{urls:[]});
  }
  await button('在线检查更新');
  await waitFor("document.querySelector('#release-package:not(:disabled)')",12000);
  const rejectedPage = await evaluate("window.__TAURI_INTERNALS__.invoke('nexus',{request:{type:'open_project_page',page:'https://example.com'}}).then(result=>result.error?.message ?? '',error=>String(error))");
  assert.match(rejectedPage,/unknown variant.*https:\/\/example\.com/);
  console.log('PASS connection error cleared stale digests, retry recovered, and native opener rejected arbitrary URLs');
}

async function verifyBundledAsset(source, url) {
  const expected = createHash('sha256').update(readFileSync(new URL(`../${source}`,import.meta.url))).digest('hex');
  const actual = await evaluate(`(async()=>{
    const response = await fetch(${JSON.stringify(url)});
    if (!response.ok) throw new Error('Could not load bundled asset: '+response.status);
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256',await response.arrayBuffer()));
    return Array.from(digest,byte=>byte.toString(16).padStart(2,'0')).join('');
  })()`);
  assert.equal(actual,expected,source);
}

async function verifyHeroBackground(theme) {
  const asset = await evaluate(`(async () => {
    const hero = document.querySelector('.hero');
    const layer = getComputedStyle(hero).backgroundImage.split('url("')[1]?.split('"')[0];
    if (!layer) return null;
    const image = new Image();
    image.src = layer;
    await image.decode();
    return {url:image.src,path:new URL(layer,location.href).pathname,width:image.naturalWidth,height:image.naturalHeight};
  })()`);
  assert.match(asset?.path ?? '', new RegExp(`/background-${theme}(?:-[^/]+)?\\.png$`));
  assert.ok(asset.width > 0 && asset.width > asset.height * 2);
  await verifyBundledAsset(`fig/background-${theme}.png`,asset.url);
}

const formatted = value => {
  if (value == null) return 'N/A';
  const index = Math.min(4,Math.floor(Math.log2(Math.max(1,value))/10));
  return `${(value/1024**index).toFixed(index < 2 ? 0 : 1)} ${['B','KiB','MiB','GiB','TiB'][index]}`;
};
const speed = value => value == null ? 'N/A' : `${formatted(value)}/s`;

async function waitForDashboardMetrics() {
  const nics = [...readWindowsTraffic().values()].filter(nic => !nic.loopback);
  const ready = nics.length ? "card.querySelector('strong').textContent !== 'N/A'" :
    "(card.querySelector('.metric-name').textContent === '网络下载' || card.querySelector('strong').textContent !== 'N/A')";
  await waitFor(`document.querySelectorAll('.metric').length === 4 &&
    [...document.querySelectorAll('.metric')].every(card => ${ready})`);
  const {sample} = await data('overview');
  if (nics.length) {
    assert.ok(sample.adapters.some(a => nics.some(n => n.name === a.name) &&
      Number.isFinite(a.down) && a.down >= 0 && Number.isFinite(a.up) && a.up >= 0),
      'Expected a Windows adapter with valid rates');
  } else {
    assert.deepEqual(sample.adapters,[], 'Windows reported no non-loopback interface');
  }
  return sample;
}

async function verifyNetworkCard(items) {
  const adapters = await evaluate("[...document.querySelectorAll('.workspace .adapter')].map(row=>[row.querySelector('span').textContent,row.querySelector('small').textContent,row.querySelector('[aria-label=累计流量]').textContent])");
  assert.deepEqual(adapters,items.map(item=>[item.name,`下载 ${speed(item.down)}上传 ${speed(item.up)}`,`累计接收 ${formatted(item.rx)} · 累计发送 ${formatted(item.tx)}`]));
  const sumRate = field => items.length && items.every(item=>item[field] != null)
    ? items.reduce((sum,item)=>sum+item[field],0) : null;
  const card = await evaluate(`(() => {
    const network = [...document.querySelectorAll('.metric')].find(el=>el.querySelector('.metric-name').textContent==='网络下载');
    return [network.querySelector('strong').textContent,network.querySelector('p').textContent,
      [...document.querySelectorAll('.workspace .empty')].some(el=>el.textContent==='暂无网卡数据')];
  })()`);
  assert.deepEqual(card,[speed(sumRate('down')),`上传 ${speed(sumRate('up'))} · ${items.length} 个网卡`,!items.length]);
  console.log(items.length ? `PASS dashboard totals, rates and cumulative traffic for ${items.length} adapters`
    : 'PASS no Windows adapter, no network rows, unavailable rates and empty state');
}

async function verifyDashboardNetwork() {
  initialSettings = await data('settings');
  const first = await waitForDashboardMetrics();
  await waitFor("document.querySelector('[aria-label=暂停监控]')");
  await evaluate("document.querySelector('[aria-label=暂停监控]').click()");
  await waitFor("document.querySelector('.live').textContent.includes('已暂停')");
  const {sample} = await data('overview');
  assert.equal(sample.adapters.length,first.adapters.length);
  await verifyNetworkCard(sample.adapters);
}

async function verifyStandard() {
  await verifyMaintenanceAccess();
  await verifySoftwareClassification();
  await verifyMsiUninstall();
  await clickNav('总览');
  await waitForDashboardMetrics();
  const {sample, host} = await data('overview');
  await waitFor("document.title === 'CyberGame' && document.querySelector('.brand-wordmark')?.naturalWidth > 0 && document.querySelector('.hero h1')");
  assert.equal(await evaluate("document.querySelector('.brand').children.length===1 && document.querySelector('.brand-wordmark').alt==='CyberGame' && document.querySelector('link[rel=icon]').href!==document.querySelector('.brand-wordmark').currentSrc"),true);
  await verifyBundledAsset('src/assets/cybergame-wordmark.png',await evaluate("document.querySelector('.brand-wordmark').currentSrc"));
  await verifyBundledAsset('src-tauri/icons/icon.png',await evaluate("document.querySelector('link[rel=icon]').href"));
  await waitFor("document.querySelector('[aria-label=\"CPU 和内存使用率时间序列\"] canvas')?.width > 0");
  assert.ok(await evaluate("performance.getEntriesByType('resource').some(entry=>/\\/Charts-[^/]+\\.js$/.test(entry.name))"));
  console.log('PASS text-only sidebar wordmark, separate application icon and separately loaded CPU and memory chart');
  assert.ok(host.os && host.name && sample.uptime > 0);
  assert.ok(sample.cpu >= 0 && sample.cpu <= 100 && sample.threads > 0);
  assert.ok(sample.total > 0 && sample.used <= sample.total && sample.available <= sample.total);
  assert.ok(sample.commit >= 0 && sample.commit_limit > 0);
  assert.ok(sample.volumes.some(v => v.total > 0 && v.free <= v.total));
  assert.ok(sample.volumes.every(v => v.io && [v.io.read_per_second,v.io.write_per_second].every(n => n === null || n >= 0)));
  assert.ok(sample.volumes.every(v => v.io.active_percent === null || (v.io.active_percent >= 0 && v.io.active_percent <= 100)));
  const diskCount = sample.volumes.filter(v => v.io.active_percent !== null && v.io.read_per_second !== null && v.io.write_per_second !== null).length;
  console.log(`${diskCount ? 'PASS' : 'LIMIT'} disk I/O: ${diskCount}/${sample.volumes.length} volumes with activity and two rates`);
  if (memoryBytes) assert.ok(Math.abs(sample.total - Number(memoryBytes)) / Number(memoryBytes) < .15);
  console.log(`PASS native samples: ${sample.threads} CPU threads, ${sample.total} B memory, ${sample.volumes.length} volumes, ${sample.adapters.length} NICs`);
  initialSettings = await data('settings');
  for (const label of labels) {
    await clickNav(label);
    await waitFor(`document.querySelector('nav [aria-current="page"]').getAttribute('aria-label') === ${JSON.stringify(label)} && document.querySelector('.workspace h2,.workspace h1')`);
  }
  console.log(`PASS navigation: ${labels.length} pages`);
  await verifyAbout(host.version);
  await evaluate(`(() => { const s = document.querySelector('select[aria-label="主题"]'); s.value = 'light'; s.dispatchEvent(new Event('change',{bubbles:true})); })()`);
  await waitFor("document.documentElement?.dataset.theme === 'light'");
  assert.equal((await data('settings')).theme, 'light');
  await clickNav('总览');
  await waitFor("document.querySelector('.hero h1')");
  await verifyHeroBackground('light');
  if (screenshot && screenshot !== '-') {
    const light = await rpc('Page.captureScreenshot',{format:'png'});
    writeFileSync(join(dirname(screenshot),'cybergame-light.png'),Buffer.from(light.data,'base64'));
  }
  await rpc('Emulation.setDeviceMetricsOverride',{width:760,height:540,deviceScaleFactor:1,mobile:false});
  await clickNav('总览');
  await waitFor('document.querySelector(".metric-grid") && document.documentElement.scrollWidth <= innerWidth');
  await verifyHeroBackground('light');
  if (screenshot && screenshot !== '-') {
    const compact = await rpc('Page.captureScreenshot',{format:'png'});
    writeFileSync(join(dirname(screenshot),'cybergame-compact.png'),Buffer.from(compact.data,'base64'));
  }
  await rpc('Emulation.clearDeviceMetricsOverride');
  await data('save_settings',{value:{...initialSettings,theme:'dark'}});
  const gapVisible = `document.querySelector('[aria-label="CPU 和内存使用率时间序列"][aria-describedby]') && document.querySelector('.workspace').textContent.includes('曲线空白处无可显示的采样')`;
  const reloadDashboard = async () => {
    const previous = await evaluate('performance.timeOrigin');
    await evaluate('location.reload()').catch(() => {});
    await waitFor(`performance.timeOrigin !== ${previous} && document.querySelector('.hero h1') && document.documentElement?.dataset.theme === 'dark'`);
  };
  const [major,minor,patch] = host.version.split('.').map(Number);
  if (major > 0 || minor > 1 || (minor === 1 && patch >= 90)) {
    const loadChart = async () => {
      await reloadDashboard();
      await waitFor(`document.querySelector('[aria-label="CPU 和内存使用率时间序列"] canvas') && document.querySelector('.footer span:nth-child(2)')?.textContent.startsWith('最近采样')`);
    };
    await loadChart();
    let interval = initialSettings.interval;
    if (scope === 'isolated' && interval < 5000 && await evaluate(`Boolean(${gapVisible})`)) {
      // A slow cold start can already have a gap before the test clicks Pause.
      // Establish a clean baseline at a supported interval, then require a new gap.
      console.log('INFO chart already interrupted at startup, checking short pause at a 5 s interval');
      interval = 5000;
      await data('save_settings',{value:{...initialSettings,theme:'dark',interval}});
      await loadChart();
    }
    assert.equal(await evaluate(`Boolean(${gapVisible})`),false);
    await evaluate("document.querySelector('[aria-label=暂停监控]').click()");
    await waitFor("document.querySelector('[aria-label=继续监控]')");
    const before = (await data('overview')).sample;
    await delay(300);
    await evaluate("document.querySelector('[aria-label=继续监控]').click()");
    await waitFor("document.querySelector('[aria-label=暂停监控]')");
    await waitFor(gapVisible);
    // An in-flight sample taken before pause may reach the chart on resume.
    // Independently require the native monitor to produce a newer sample.
    const resumeDeadline = Date.now() + interval * 2 + 1000;
    let after = (await data('overview')).sample;
    while ((after.at === before.at || (before.sampling_period != null && after.sampling_period === before.sampling_period))
      && Date.now() < resumeDeadline) {
      await delay(100);
      after = (await data('overview')).sample;
    }
    assert.ok(after.at > before.at);
    if (before.sampling_period != null) assert.ok(after.sampling_period > before.sampling_period);
    console.log(`PASS dashboard interruption after a short pause (native samples ${after.at-before.at} ms apart at check)`);
    if (interval !== initialSettings.interval) {
      await data('save_settings',{value:{...initialSettings,theme:'dark'}});
    }
  }
  await reloadDashboard();
  assert.equal((await data('settings')).theme,'dark');
  await verifyHeroBackground('dark');
  if (screenshot && screenshot !== '-') {
    const dark = await rpc('Page.captureScreenshot',{format:'png'});
    writeFileSync(join(dirname(screenshot),'cybergame-dark.png'),Buffer.from(dark.data,'base64'));
  }
  console.log('PASS bundled dashboard artwork in light and dark themes, including compact layout and persisted theme');
  await waitFor("document.querySelector('.footer span:nth-child(2)')?.textContent.startsWith('最近采样')");
  await evaluate(`document.querySelector('[aria-label="暂停监控"]').click()`);
  await waitFor("document.querySelector('.live').textContent.includes('已暂停')");
  const pausedAt = (await data('overview')).sample.at;
  await delay(Math.max(3200, initialSettings.interval * 3));
  const frozen = await data('overview');
  assert.equal(frozen.sample.at, pausedAt);
  const drive = execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',
    '(Get-CimInstance Win32_OperatingSystem).SystemDrive'],{encoding:'utf8',windowsHide:true}).trim().toUpperCase();
  assert.equal(frozen.host.system_drive,drive);
  const volume = frozen.sample.volumes.find(item=>item.mount.toUpperCase()===`${drive}\\`);
  assert.ok(volume);
  const systemDisk = `系统盘 ${drive} · 已用 ${formatted(volume.total-volume.free)} / 总容量 ${formatted(volume.total)} · 可用 ${formatted(volume.free)} · 读取 ${speed(volume.io.read_per_second)} · 写入 ${speed(volume.io.write_per_second)}`;
  await waitFor(`document.querySelector('[aria-label=系统盘详情]')?.textContent===${JSON.stringify(systemDisk)}`);
  await verifyNetworkCard(frozen.sample.adapters);
  console.log(`PASS Windows system drive ${drive}, matching capacity/IO`);
  const cpuCard = await evaluate("[...document.querySelectorAll('.metric')].find(card=>card.textContent.includes('CPU 使用率')).innerText");
  const memCard = await evaluate("[...document.querySelectorAll('.metric')].find(card=>card.textContent.includes('内存使用率')).innerText");
  assert.ok(cpuCard.includes(frozen.sample.mhz == null ? 'N/A' : `${frozen.sample.mhz} MHz`));
  assert.ok(memCard.includes(`可用 ${formatted(frozen.sample.available)}`));
  if (frozen.sample.commit != null) {
    const commit = `内存提交 ${formatted(frozen.sample.commit)} / ${formatted(frozen.sample.commit_limit)}`;
    await waitFor(`document.querySelector('[aria-label=内存提交量]')?.textContent===${JSON.stringify(commit)}`);
  }
  const powerScheme = await data('power_scheme');
  const nativeScheme = execFileSync(join(process.env.WINDIR,'System32','powercfg.exe'),['/getactivescheme'],{windowsHide:true}).toString('latin1');
  assert.ok(nativeScheme.toLowerCase().includes(powerScheme.id));
  await waitFor(`document.querySelector('[aria-label=当前电源方案]')?.title===${JSON.stringify(powerScheme.id)}`);
  const health = (await data('dashboard_activity')).diagnosis?.report.findings.find(item=>item.name==='系统健康');
  if (health) await waitFor(`document.querySelector('[aria-label=上次诊断系统健康]')?.textContent.endsWith(${JSON.stringify(health.status)})`);
  await button('读取 GPU 数据');
  const gpuPanel = "[...document.querySelectorAll('.workspace section')].find(panel=>panel.querySelector('h2')?.textContent==='GPU')";
  await waitFor(`(${gpuPanel})?.querySelector('.panel-title p')?.textContent.startsWith('读取于')`);
  const nativeModels = JSON.parse(execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',
    '[Console]::OutputEncoding=[Text.UTF8Encoding]::new(); ConvertTo-Json -InputObject @((Get-CimInstance Win32_VideoController).Name) -Compress'],{encoding:'utf8',windowsHide:true}));
  const gpuText = await evaluate(`(${gpuPanel}).innerText`);
  assert.ok(nativeModels.every(name=>gpuText.includes(name)),gpuText);
  const driver = await request('tool',{tool:'nvidia',confirmed:false});
  if (driver.success) {
    const expectedCount = driver.data.trim().split(/\r?\n/).filter(row=>row.split(',').length>=6).length;
    const sensorRows = hasDashboardSensors(host.version) ? '[aria-label="NVIDIA 传感器"] tbody tr' : 'tbody tr';
    const rows = await evaluate(`[...(${gpuPanel}).querySelectorAll('${sensorRows}')].map(row=>[...row.cells].map(cell=>cell.textContent))`);
    assert.equal(rows.length,expectedCount);
    for (const [name,usage,memory,temperature,clock] of rows) {
      assert.ok(nativeModels.some(model=>model.includes(name) || name.includes(model)));
      assert.match(usage,/^(?:\d+\.\d%|N\/A)$/);
      assert.match(memory,/^(?:\d+ MiB|N\/A) \/ (?:\d+ MiB|N\/A)$/);
      assert.match(temperature,/^(?:\d+ °C|N\/A)$/);
      assert.match(clock,/^(?:\d+ MHz|N\/A)$/);
    }
  }
  console.log(`PASS dashboard processor frequency, available and committed memory, native power and health, and ${nativeModels.length} real GPU models with on-demand driver sensors`);
  await evaluate(`document.querySelector('[aria-label="继续监控"]').click()`);
  await waitFor("document.querySelector('.live').textContent.includes('实时监控')");
  await waitFor(gapVisible);
  if (screenshot && screenshot !== '-') {
    await delay(2 * initialSettings.interval);
    const chart = await rpc('Page.captureScreenshot',{format:'png'});
    writeFileSync(join(dirname(screenshot),'cybergame-sampling-gap.png'),Buffer.from(chart.data,'base64'));
  }
  console.log('PASS real monitoring pause produced a visible sampling gap after resume');
  console.log('PASS themes, reload, compact viewport, and pause/resume');
  await clickNav('性能诊断');
  await evaluate("document.querySelector('.workspace .primary').click()");
  await waitFor("document.querySelector('.score-summary')");
  const report = await data('diagnostics');
  assert.equal(report.findings.length, 5);
  const temporary = report.observations.find(item=>item.name==='临时文件扫描');
  assert.equal(temporary?.status,'建议优化');
  assert.equal(temporary.destination,'cleaner');
  assert.match(temporary.evidence,/发现 [1-9]\d* 个候选临时文件/);
  assert.ok(existsSync(fixturePath), 'Diagnostics must leave the eligible temporary file in place');
  assert.ok(typeof report.score === 'number' && report.score >= 0 && report.score <= 100 && report.coverage < 100);
  assert.ok(report.observations.some(item=>item.name==='SFC 文件完整性' && item.status==='未知'));
  assert.ok(report.observations.some(item=>item.name==='DISM 组件存储' && item.status==='未知'));
  const power = report.observations.find(item=>item.name==='当前电源方案');
  assert.ok(power);
  const expectedPower = execFileSync(join(process.env.WINDIR,'System32','powercfg.exe'),['/getactivescheme'],{windowsHide:true})
    .toString('latin1').match(/\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/i)?.[0].toLowerCase();
  assert.ok(expectedPower, 'powercfg should show the active power scheme GUID');
  assert.equal(power.status,'信息');
  assert.ok(power.evidence.includes(expectedPower),JSON.stringify(power));
  assert.equal(report.findings.find(item=>item.name==='内存')?.destination,'memory_processes');
  const auditBefore = (await data('history')).operations;
  await button('检查高内存占用进程');
  await waitFor("document.querySelector('select[aria-label=进程排序]')?.value==='memory'");
  await clickNav('优化历史');
  const latestReportButton = "document.querySelector('button[aria-label=诊断记录下一页]')?.closest('section').querySelector('tbody button')";
  await waitFor(latestReportButton);
  await evaluate(`${latestReportButton}.click()`);
  await waitFor("document.querySelector('.score-summary')");
  await waitFor(`document.querySelector('.workspace').textContent.includes(${JSON.stringify(power.evidence)})`);
  await button('在工具箱核对电源方案');
  await waitFor("document.querySelector('nav [aria-current=page]')?.getAttribute('aria-label')==='系统工具箱'");
  assert.deepEqual((await data('history')).operations,auditBefore);
  console.log(`PASS current power scheme matched native powercfg and persisted in the diagnosis: ${power.evidence}`);
  console.log('PASS diagnostic recommendation opened memory-sorted processes, saved report opened toolbox, and no system action ran');
  const update = JSON.parse(await data('tool',{tool:'update_state',confirmed:false}));
  assert.ok(update.reboot_required===null || typeof update.reboot_required==='boolean');
  assert.ok(update.cached_pending===null || Number.isInteger(update.cached_pending) && update.cached_pending>=0);
  assert.ok((await data('diagnostics')).observations.some(item=>item.name==='Windows 更新本地状态'));
  console.log(`PASS offline Windows Update evidence: reboot ${update.reboot_required}, cached pending ${update.cached_pending}`);
  assert.ok((await data('software')).length > 0);
  assert.ok((await data('tool',{tool:'power',confirmed:false})).trim().length > 10);
  assert.ok((await data('tool',{tool:'network',confirmed:false})).trim().length > 10);
  await verifyToolOutput();
  await verifyLocalConnectivity();
  const gpu = JSON.parse(await data('tool',{tool:'gpu',confirmed:false}));
  assert.ok(Array.isArray(gpu.controllers));
  assert.ok(gpu.peak === null || (gpu.peak.Load >= 0 && gpu.peak.Load <= 100));
  console.log(`PASS diagnosis, installed software, power plan, network configuration and GPU inventory (${gpu.controllers.length} controllers, counters ${gpu.memory?.length ?? 0})`);
  await clickNav('硬件监控');
  const storage = JSON.parse(await data('tool',{tool:'storage',confirmed:false}));
  assert.ok(Array.isArray(storage) && storage.every(disk => typeof disk.name === 'string' && ('reliability' in disk) && ('error' in disk)));
  await evaluate("[...document.querySelectorAll('button')].find(button => button.textContent === '读取磁盘健康').click()");
  await waitFor(`document.body.textContent.includes(${JSON.stringify(storage[0]?.name ?? 'Windows 未返回可显示的物理磁盘。')})`);
  const associated = storage.flatMap(disk => (disk.volumes ?? []).map(volume => ({disk,volume})));
  if (associated.length) {
    const expected = JSON.parse(execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',
      '$physical=@(Get-PhysicalDisk); $rows=@(foreach($p in Get-Partition){ if ([string]$p.DriveLetter -notmatch "^[A-Z]$") {continue}; $disk=Get-Disk -Number $p.DiskNumber; $native=@($physical | Where-Object UniqueId -eq $disk.UniqueId); if($native.Count -eq 1){[pscustomobject]@{drive=[string]$p.DriveLetter; id=[string]$native[0].DeviceId}} }); ConvertTo-Json -InputObject $rows -Compress'
    ],{encoding:'utf8',windowsHide:true}));
    for (const {disk,volume} of associated) {
      assert.ok(expected.some(pair=>pair.drive===volume.drive && pair.id===disk.id));
      assert.ok(Number.isSafeInteger(volume.size) && Number.isSafeInteger(volume.free) && volume.size>0 && volume.free>=0 && volume.free<=volume.size);
      const sampled = sample.volumes.find(row=>row.mount.startsWith(`${volume.drive}:`));
      if (sampled) assert.equal(sampled.total,volume.size);
    }
    const panel = "[...document.querySelectorAll('.workspace section')].find(s=>s.querySelector('h2')?.textContent==='物理磁盘健康与可靠性')";
    const drives = associated.map(({volume})=>`${volume.drive}:`);
    await waitFor(`(${panel})?.innerText.includes('关联卷已用') && ${JSON.stringify(drives)}.every(drive=>(${panel}).innerText.includes(drive))`);
    if (screenshot && screenshot !== '-') {
      await evaluate(`(${panel}).scrollIntoView({block:'start'})`);
      const image = await rpc('Page.captureScreenshot',{format:'png'});
      writeFileSync(screenshot.replace(/\.png$/i,'-physical-volumes.png'),Buffer.from(image.data,'base64'));
    }
    console.log(`PASS physical disk association and volume usage: ${drives.join(', ')}`);
  } else {
    console.log('LIMIT Windows Storage did not supply a readable drive-letter association');
  }
  console.log(`PASS physical disk inventory and UI: ${storage.length} devices, ${storage.filter(disk => disk.reliability).length} reliability readings, ${storage.filter(disk => disk.error).length} provider errors`);
  const nvme = storage.filter(disk=>disk.nvme);
  for (const disk of nvme) {
    assert.ok(disk.nvme.temperature_c===null || Number.isInteger(disk.nvme.temperature_c));
    assert.ok(Number.isInteger(disk.nvme.percentage_used) && disk.nvme.percentage_used>=0 && disk.nvme.percentage_used<=255);
    assert.match(disk.nvme.media_errors,/^\d+$/);
    assert.match(disk.nvme.power_on_hours,/^\d+$/);
    assert.ok(Number.isInteger(disk.nvme.critical_warning) && disk.nvme.critical_warning>=0 && disk.nvme.critical_warning<=255);
  }
  if (nvme.length) {
    await waitFor(`[...document.querySelectorAll('.workspace tbody tr')].filter(row=>row.innerText.includes('NVMe SMART')).length===${nvme.length}`);
    const {observations} = await data('diagnostics');
    assert.equal(observations.filter(row=>row.name==='物理盘健康与可靠性' && row.evidence.includes('NVMe 警告位')).length,nvme.length);
    console.log(`PASS NVMe SMART through the native driver and persisted diagnostic evidence: ${nvme.length} drives`);
  } else {
    console.log(`LIMIT native NVMe SMART unavailable: ${storage.filter(disk=>disk.nvme_error).map(disk=>disk.nvme_error).join(' | ') || 'no addressable NVMe disk'}`);
  }
  const nvidia = await data('tool',{tool:'nvidia',confirmed:false}).catch(error => {
    if (gpu.controllers.some(controller => controller.Name?.includes('NVIDIA'))) throw error;
    return '';
  });
  if (nvidia) {
    assert.match(nvidia, /NVIDIA/i);
    await evaluate("[...document.querySelectorAll('button')].find(button => button.textContent === '读取传感器').click()");
    await waitFor("document.body.innerText.includes('°C') && document.body.innerText.includes('MiB')");
    console.log('PASS NVIDIA driver temperature, clocks, utilization and memory readings');
  }

  await clickNav('智能优化');
  await button('检查可执行项目');
  await waitFor("document.body.innerText.includes('选择全部安全检查')");
  await button('选择全部安全检查');
  assert.equal(await evaluate("[...document.querySelectorAll('.workspace input:checked')].length"), 3);
  await button('查看确认清单');
  await waitFor("document.body.innerText.includes('确认优化项目')");
  await button('执行所选优化');
  await waitFor("document.querySelector('[role=alertdialog] .primary')");
  await evaluate("document.querySelector('[role=alertdialog] .primary').click()");
  await waitFor("document.body.innerText.includes('优化结果 · 成功 3 · 失败 0 · 跳过 0')");
  if (screenshot) {
    const image = await rpc('Page.captureScreenshot',{format:'png'});
    writeFileSync(screenshot.replace(/\.png$/i,'-optimization.png'),Buffer.from(image.data,'base64'));
  }
  console.log('PASS optimization UI preview, safe selection, confirmation, and result');
  if (scope === 'isolated') await verifyOptimizationCancellation();

  if (fixturePath && fixturePath !== '-' && shortcutPath && shortcutPath !== '-') {
    const base = fixturePath.replace(/\.tmp$/i,'');
    const removed = `${base}-batch-success.tmp`;
    const changed = `${base}-batch-changed.tmp`;
    const protectedFile = `${base}-batch-readonly.tmp`;
    const name = shortcutPath.split('\\').at(-1);
    const bytes = 'disposable batch fixture';
    const age = new Date(Date.now() - 3 * 86400000);
    const paths = [removed,changed,protectedFile];
    try {
      for (const path of paths) {
        writeFileSync(path,bytes,{flag:'wx'});
        utimesSync(path,age,age);
      }
      chmodSync(protectedFile,0o444);
      const plan = await data('optimize_preview');
      const ids = [...paths,name].map(target => {
        const entry = plan.items.find(item => item.target === target);
        assert.ok(entry, `Missing batch fixture ${target}`);
        assert.equal(entry.safe,false);
        return entry.id;
      });
      assert.equal((await request('optimize_run',{batch:plan.batch,ids,confirmed:false})).success,false);
      assert.equal((await request('optimize_run',{batch:plan.batch,ids:[ids[0],ids[0]],confirmed:true})).success,false);
      assert.equal((await request('optimize_run',{batch:plan.batch+1,ids,confirmed:true})).success,false);
      assert.ok(paths.every(existsSync) && existsSync(shortcutPath));
      writeFileSync(changed,'changed after review');
      const run = {batch:plan.batch,ids,confirmed:true,mode:'delete'};
      if (plan.rules) {
        assert.equal(plan.rules['cleanup.temp'].level,'HIGH');
        assert.equal(plan.rules['cleanup.isolate'].level,'MEDIUM');
        assert.equal(plan.rules['system.inspect'].level,'LOW');
        for (const item of plan.items) assert.equal(plan.rules[item.rule_id].name,item.name);
        const before = (await data('history')).operations;
        for (const files of [undefined,ids.slice(0,2),[ids[0],ids[0],ids[1]],ids,[ids[0],ids[1],ids[3]]]) {
          const denied = await request('optimize_run',{...run,high_risk:files && {files,pids:[]}});
          assert.equal(denied.success,false);
        }
        assert.ok(paths.every(existsSync) && existsSync(shortcutPath));
        assert.deepEqual((await data('history')).operations,before);
        run.high_risk = {files:ids.slice(0,3),pids:[]};
        console.log('PASS missing, partial, duplicate, excess and substituted file authorization rejected before any action');
      }
      const result = await data('optimize_run',run);
      const reported = new Map(result.results.map(({item,outcome}) => [item.target,outcome]));
      assert.equal(result.removed,Buffer.byteLength(bytes));
      assert.equal(reported.get(removed).status,'成功');
      assert.equal(reported.get(changed).status,'跳过');
      assert.equal(reported.get(protectedFile).status,'失败');
      assert.equal(reported.get(name).status,'成功');
      assert.equal(existsSync(removed),false);
      assert.equal(readFileSync(changed,'utf8'),'changed after review');
      assert.equal(readFileSync(protectedFile,'utf8'),bytes);
      assert.equal(existsSync(shortcutPath),false);
      assert.ok((await data('startup')).disabled.includes(name));
      assert.equal((await request('optimize_run',{batch:plan.batch,ids,confirmed:true})).success,false);
      const history = await data('history');
      assert.ok([...reported].every(([target,outcome]) => history.operations.some(item => item.target === target && item.status === outcome.status)));
      const optimizedMove = history.operations.find(item=>item.target===name && item.action==='禁用启动快捷方式')?.shortcut_move;
      assert.equal(optimizedMove?.from,shortcutPath);
      assert.ok(existsSync(optimizedMove.to));
      await data('shortcut',{name,restore:true,confirmed:true});
      assert.ok(existsSync(shortcutPath));
      console.log('PASS mixed optimization batch: real deletion, reversible shortcut, stale skip, read-only failure, audit, rejected replay and invalid confirmation');
    } finally {
      for (const path of paths.filter(existsSync)) { chmodSync(path,0o666); unlinkSync(path); }
    }
  }

  if (fixturePath && fixturePath !== '-') {
    await clickNav('垃圾清理');
    await evaluate("document.querySelector('.workspace .primary').click()");
    const selector = `input[aria-label=${JSON.stringify(`选择 ${fixturePath}`)}]`;
    const fixtureBytes = statSync(fixturePath).size;
    await waitFor(`document.querySelector(${JSON.stringify(selector)})`);
    assert.match(await evaluate("document.querySelector('.workspace [role=status]').innerText"), /已检查 [1-9]\d* 项，找到 [1-9]\d* 个候选文件/);
    await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
    await waitFor(`document.querySelector('.workspace').innerText.includes('已选 1 项 · 预计可清理 ${statSync(fixturePath).size} B')`);
    assert.match(await evaluate("document.querySelector('.workspace').innerText"), /当前分类 [1-9]\d* 项 · /);
    await evaluate("[...document.querySelectorAll('.workspace button')].find(b=>b.textContent==='删除所选文件').click()");
    await waitFor('document.querySelector("[role=alertdialog]")');
    assert.ok(existsSync(fixturePath), 'Opening confirmation must leave the file untouched');
    await evaluate("document.querySelector('[role=alertdialog] .primary').click()");
    await waitFor('document.querySelector(".workspace").textContent.includes("1 项已删除")');
    assert.equal(existsSync(fixturePath), false);
    const logged = (await data('history')).operations.find(item => item.target === fixturePath && item.status === '成功');
    assert.equal(logged?.before_bytes,fixtureBytes);
    assert.equal(logged?.file_effect,'removed');
    assert.equal(logged?.recovery,null);
    console.log('PASS cleanup confirmation, handle deletion and persisted audit');
  }
  if (scope === 'isolated') {
    assert.equal(dirname(fixturePath),join(process.env.LOCALAPPDATA,'Temp'));
    await verifyCleanupPermissions();
    const slowEntries = Array.from({length:5000}, (_,i) => fixturePath.replace(/\.tmp$/i,`-scan-${i}.tmp`));
    const extraEntries = Array.from({length:15001}, (_,i) => fixturePath.replace(/\.tmp$/i,`-limit-${i}.keep`));
    try {
      writeFileSync(fixturePath,'scan-cancellation fixture',{flag:'wx'});
      const old = new Date(Date.now()-3*86400000);
      utimesSync(fixturePath,old,old);
      const preview = await data('scan',{group:'temporary'});
      const candidate = preview.files.find(file=>file.path===fixturePath);
      assert.ok(candidate);
      assert.equal(preview.progress.roots_done,preview.progress.roots_total);
      assert.equal(preview.progress.candidates,preview.files.length);
      assert.ok(preview.notes.every(note => !note.includes('仅检查前 20,000 项')));
      for (const path of slowEntries) writeFileSync(path,'',{flag:'wx'});
      await evaluate(`(() => {
        window.scanProgressObserved = '';
        const observer = new MutationObserver(() => {
          const cancel = [...document.querySelectorAll('.workspace button')]
            .find(button => button.textContent === '取消扫描' && !button.disabled);
          if (!cancel) return;
          observer.disconnect();
          window.scanProgressObserved = cancel.parentElement.innerText;
          cancel.click();
        });
        observer.observe(document.querySelector('.workspace'),{subtree:true,childList:true,attributes:true});
        document.querySelector('.workspace .primary').click();
      })()`);
      await waitFor("document.querySelector('.workspace').innerText.includes('扫描已取消')");
      assert.match(await evaluate('window.scanProgressObserved'), /已处理 \d+ \/ [1-9]\d* 个目录 · 检查 \d+ 项 · 找到 \d+ 项/);
      assert.equal((await request('clean',{batch:preview.batch,ids:[candidate.id],confirmed:true})).success,false);
      assert.equal(readFileSync(fixturePath,'utf8'),'scan-cancellation fixture');
      console.log('PASS live scan progress, UI cancellation and rejection of the earlier cleanup batch');
      for (const path of extraEntries) writeFileSync(path,'',{flag:'wx'});
      await evaluate("document.querySelector('.workspace .primary').click()");
      await waitFor("document.querySelector('.workspace').innerText.includes('仅检查前 20,000 项，扫描结果不完整')");
      assert.ok(extraEntries.every(existsSync));
      console.log('PASS actual directory scan reports the 20,000-entry limit in the UI and preserves unchecked files');
    } finally {
      for (const path of [fixturePath,...slowEntries,...extraEntries].filter(existsSync)) unlinkSync(path);
    }
    const limited = (await data('game_processes')).low_integrity !== false;
    const codeRoot = join(process.env.APPDATA,'Code','Cache','Cache_Data');
    const chromeRoot = join(process.env.LOCALAPPDATA,'Google','Chrome','User Data');
    const chromeCache = join(chromeRoot,'Profile 1','Cache','Cache_Data');
    const edgeCache = join(process.env.LOCALAPPDATA,'Microsoft','Edge','User Data','Default','Cache','Cache_Data');
    const outside = join(process.env.LOCALAPPDATA,'external-profile-fixture');
    const junction = join(chromeRoot,'Profile 2');
    const code = join(codeRoot,'0123456789abcdef_0');
    const chrome = join(chromeCache,'f_000001');
    const edge = join(edgeCache,'fedcba9876543210_1');
    const cookie = join(codeRoot,'Cookies');
    const index = join(chromeCache,'index');
    const login = join(chromeRoot,'Profile 1','Login Data');
    const external = join(outside,'Cache','Cache_Data','f_000002');
    const hardLink = join(codeRoot,'f_000003');
    const program = join(dirname(fixturePath),'chrome.exe');
    const firefoxProgram = join(dirname(fixturePath),'firefox.exe');
    const firefoxRoot = join(process.env.LOCALAPPDATA,'Mozilla','Firefox','Profiles','a1b2c3d4.default-release');
    const firefoxEntries = join(firefoxRoot,'cache2','entries');
    const firefox = join(firefoxEntries,'A'.repeat(40));
    const recentFirefox = join(firefoxEntries,'B'.repeat(40));
    const nestedFirefox = join(firefoxEntries,'nested','C'.repeat(40));
    const ignoredFirefox = [recentFirefox,nestedFirefox,join(firefoxRoot,'cookies.sqlite'),join(firefoxRoot,'cache2','index'),join(firefoxRoot,'storage','D'.repeat(40)),join(firefoxEntries,'e'.repeat(40))];
    const paths = [code,chrome,edge,cookie,index,login,external,hardLink,program,firefoxProgram,firefox,...ignoredFirefox];
    let child;
    const stop = async () => {
      if (!child || child.exitCode !== null || child.signalCode !== null) return;
      const exit = once(child,'exit');
      child.kill();
      await exit;
    };
    try {
      const age = new Date(Date.now() - 3 * 86400000);
      for (const path of paths.slice(0,7)) {
        mkdirSync(dirname(path),{recursive:true});
        writeFileSync(path,'disposable cache fixture',{flag:'wx'});
        utimesSync(path,age,age);
      }
      linkSync(cookie,hardLink);
      symlinkSync(outside,junction,'junction');
      const apps = await data('scan',{group:'app_cache'});
      assert.deepEqual(apps.files.map(file => [file.path,file.group,file.source]),[[code,'app_cache','Visual Studio Code']]);
      const browsers = await data('scan',{group:'browser_cache'});
      assert.deepEqual(new Set(browsers.files.map(file => file.path)),new Set([chrome,edge]));
      assert.ok(browsers.files.every(file => file.group === 'browser_cache'));
      assert.equal((await data('scan',{group:'temporary'})).files.some(file => [code,chrome,edge].includes(file.path)),false);
      await clickNav('垃圾清理');
      await evaluate("(() => {const control=document.querySelector('[aria-label=扫描范围]');control.value='app_cache';control.dispatchEvent(new Event('change',{bubbles:true}));})()");
      await evaluate("document.querySelector('.workspace .primary').click()");
      const cacheSelector = `input[aria-label=${JSON.stringify(`选择 ${code}`)}]`;
      await waitFor(`document.querySelector(${JSON.stringify(cacheSelector)})`);
      await button('选择当前分类全部');
      assert.equal(await evaluate("document.querySelectorAll('.workspace input:checked').length"),1);
      if (screenshot) {
        const image = await rpc('Page.captureScreenshot',{format:'png'});
        writeFileSync(screenshot.replace(/\.png$/i,'-cache.png'),Buffer.from(image.data,'base64'));
      }
      await button('删除所选文件');
      assert.ok(existsSync(code));
      await evaluate("document.querySelector('[role=alertdialog] .primary').click()");
      await waitFor("document.querySelector('.workspace').textContent.includes(" + JSON.stringify(limited ? '1 项跳过' : '1 项已删除') + ")");
      assert.equal(existsSync(code),limited);
      copyFileSync(join(process.env.SystemRoot,'System32','ping.exe'),program);
      const chromeWasRunning = (await data('processes')).some(process => process.name.toLowerCase()==='chrome.exe');
      child = spawn(program,['-t','127.0.0.1'],{windowsHide:true,stdio:'ignore'});
      await once(child,'spawn');
      const runChromeCache = async expectedProtection => {
        const plan = await data('optimize_preview');
        const item = plan.items.find(item => item.target === chrome && item.name === '删除浏览器缓存');
        if (expectedProtection && plan.blocked) {
          assert.equal(item,undefined);
          const group=plan.blocked.find(group=>group.target==='Google Chrome');
          assert.equal(group?.count,1);
          assert.equal(plan.rules[group.rule_id].level,'BLOCKED');
          const denied=await request('optimize_run',{batch:plan.batch,ids:[group.id],mode:'delete',confirmed:true,
            high_risk:{files:[group.id],pids:[]}});
          assert.equal(denied.success,false);
          assert.match(denied.error.message,/禁止执行/);
          return {status:'禁止执行',detail:group.reason};
        }
        assert.ok(item);
        return (await data('optimize_run',{batch:plan.batch,ids:[item.id],mode:'delete',confirmed:true,
          high_risk:plan.rules ? {files:[item.id],pids:[]} : undefined})).results[0].outcome;
      };
      const blocked = await runChromeCache(true);
      assert.ok(['禁止执行','跳过'].includes(blocked.status));
      assert.match(blocked.detail,/正在运行/);
      assert.ok(existsSync(chrome));
      await stop();
      if (!chromeWasRunning) {
        assert.equal((await runChromeCache(limited)).status,limited?blocked.status:'成功');
        assert.equal(existsSync(chrome),limited);
      }
      assert.ok([edge,cookie,index,login,external,hardLink].every(existsSync));
      const audit = (await data('history')).operations;
      assert.ok(audit.some(item => item.target===code && item.action==='删除应用缓存' && item.status===(limited?'跳过':'成功')));
      assert.equal(audit.some(item => item.target===chrome && item.action==='删除浏览器缓存' && item.status==='跳过'),blocked.status==='跳过');
      console.log(`PASS categorized cache scan, reviewed app-cache action, browser process guard, protected files and reparse points; browser action ${limited ? 'skipped under the limited token' : chromeWasRunning ? 'limited by an existing Chrome process' : 'verified after the fixture closed'}`);
      for (const path of [firefox,...ignoredFirefox]) {
        mkdirSync(dirname(path),{recursive:true});
        writeFileSync(path,'disposable Firefox cache fixture',{flag:'wx'});
        if (path !== recentFirefox) utimesSync(path,age,age);
      }
      await clickNav('垃圾清理');
      await evaluate("(() => {const control=document.querySelector('[aria-label=扫描范围]');control.value='browser_cache';control.dispatchEvent(new Event('change',{bubbles:true}));})()");
      await evaluate("document.querySelector('.workspace .primary').click()");
      await waitFor(`([...document.querySelectorAll('.workspace tbody tr')].some(row=>row.textContent.includes('Mozilla Firefox') && row.textContent.includes(${JSON.stringify('A'.repeat(40))})))`);
      const scanFirefox = async () => {
        const scan = await data('scan',{group:'browser_cache'});
        const files = scan.files.filter(file=>file.source==='Mozilla Firefox');
        assert.deepEqual(files.map(file=>file.path),[firefox]);
        return {batch:scan.batch,ids:[files[0].id],confirmed:true};
      };
      const firefoxWasRunning = (await data('processes')).some(process=>process.name.toLowerCase()==='firefox.exe');
      copyFileSync(join(process.env.SystemRoot,'System32','ping.exe'),firefoxProgram);
      child = spawn(firefoxProgram,['-t','127.0.0.1'],{windowsHide:true,stdio:'ignore'});
      await once(child,'spawn');
      const protectedFirefox = await data('clean',await scanFirefox());
      assert.equal(protectedFirefox.results[0].status,'跳过');
      assert.match(protectedFirefox.results[0].message,/正在运行/);
      assert.ok(existsSync(firefox));
      await stop();
      if (!firefoxWasRunning) {
        const deleted = await data('clean',await scanFirefox());
        assert.equal(deleted.results[0].status,limited?'跳过':'成功');
        assert.equal(existsSync(firefox),limited);
        assert.ok((await data('history')).operations.some(item=>item.target===firefox && item.action==='删除浏览器缓存' && item.status===(limited?'跳过':'成功')));
      }
      assert.ok(ignoredFirefox.every(existsSync));
      console.log(`PASS Firefox file selection, runtime protection and untouched non-candidates; removal ${limited ? 'skipped under the limited token' : firefoxWasRunning ? 'limited by existing Firefox' : 'verified after the fixture closed'}`);
    } finally {
      await stop();
      if (existsSync(junction)) unlinkSync(junction);
      for (const path of paths.filter(existsSync)) unlinkSync(path);
    }
  }
  if (scope === 'isolated') {
    const logs = join(process.env.APPDATA,'Code','logs','20200101T010203');
    const plugins = join(dirname(fixturePath),'nsb1a2b.tmp');
    const oldLog = join(logs,'main.log');
    const recentLog = join(logs,'terminal.log');
    const unknownLog = join(logs,'userDataSync.log');
    const oldPlugin = join(plugins,'System.dll');
    const recentPlugin = join(plugins,'nsis_tauri_utils.dll');
    const unknownPlugin = join(plugins,'other.dll');
    const disposable = [oldLog,recentLog,unknownLog,oldPlugin,recentPlugin,unknownPlugin];
    try {
      const old = new Date(Date.now()-9*86400000);
      const recent = new Date(Date.now()-3*86400000);
      for (const path of disposable) {
        mkdirSync(dirname(path),{recursive:true});
        writeFileSync(path,'disposable cleanup fixture',{flag:'wx'});
        const date = [recentLog,recentPlugin].includes(path) ? recent : old;
        utimesSync(path,date,date);
      }
      const logScan = await data('scan',{group:'logs'});
      assert.deepEqual(logScan.files.map(file=>[file.path,file.group]),[[oldLog,'logs']]);
      const limited = (await data('game_processes')).low_integrity !== false;
      const codeWasRunning = (await data('processes')).some(process => process.name.toLowerCase()==='code.exe');
      const skipped = limited || codeWasRunning;
      const logResult = await data('clean',{batch:logScan.batch,ids:[logScan.files[0].id],confirmed:true});
      assert.equal(logResult.results[0].status,skipped?'跳过':'成功');
      assert.equal(existsSync(oldLog),skipped);
      const setupScan = await data('scan',{group:'installer'});
      assert.deepEqual(setupScan.files.map(file=>[file.path,file.group]),[[oldPlugin,'installer']]);
      const batch = await data('optimize_preview');
      const plugin = batch.items.find(item=>item.target===oldPlugin && item.name==='清理安装器临时文件');
      assert.ok(plugin);
      const result = await data('optimize_run',{batch:batch.batch,ids:[plugin.id],mode:'quarantine',confirmed:true});
      assert.equal(result.isolated,1);
      assert.equal(existsSync(oldPlugin),false);
      const saved = (await data('quarantine_list')).find(item=>item.original===oldPlugin);
      assert.ok(saved?.available);
      await data('quarantine_manage',{id:saved.id,purge:false,confirmed:true});
      assert.equal(readFileSync(oldPlugin,'utf8'),'disposable cleanup fixture');
      assert.ok([recentLog,unknownLog,recentPlugin,unknownPlugin].every(existsSync));
      console.log(`PASS fixed log and installer scans, seven-day threshold, non-matching file protection, installer isolation/restore; log ${skipped?'skipped':'deleted'}`);
    } finally {
      for (const path of disposable.filter(existsSync)) unlinkSync(path);
    }
  }

  await verifyRecycle();
  if (scope === 'isolated') {
    const base = fixturePath.replace(/\.tmp$/i,'');
    const original = `${base}-isolate-restore.tmp`;
    const toPurge = `${base}-isolate-purge.tmp`;
    const quarantine = join(dirname(dirname(dirname(fixturePath))),'nexus','quarantine');
    const payloads = [];
    const contents = 'recoverable test payload';
    try {
      const age = new Date(Date.now() - 3 * 86400000);
      for (const path of [original,toPurge]) {
        writeFileSync(path,contents,{flag:'wx'});
        utimesSync(path,age,age);
      }
      const superseded = await data('scan',{group:'temporary'});
      const pending = await data('scan',{group:'temporary'});
      const itemToDiscard = pending.files.find(file => file.path === original);
      assert.ok(itemToDiscard);
      assert.notEqual(superseded.batch,pending.batch);
      assert.equal((await request('discard_cleanup_preview',{batch:superseded.batch})).success,false);
      await data('diagnostics');
      assert.equal((await data('recovery_overview')).pending.batch,pending.batch);
      assert.equal(readFileSync(original,'utf8'),contents);
      await clickNav('恢复中心');
      await waitFor("[...document.querySelectorAll('.workspace button')].some(b=>b.textContent==='放弃待确认清理' && !b.disabled)");
      await button('放弃待确认清理');
      await waitFor("document.querySelector('.workspace').textContent.includes('已放弃本次扫描') && document.querySelector('.workspace').textContent.includes('没有待确认的清理扫描')");
      assert.equal((await request('clean',{batch:pending.batch,ids:[itemToDiscard.id],confirmed:true})).success,false);
      assert.equal(readFileSync(original,'utf8'),contents);
      console.log('PASS recovery center discarded the current cleanup preview and rejected stale discard and execution');
      await clickNav('垃圾清理');
      await evaluate("(() => {const control=document.querySelector('[aria-label=扫描范围]');control.value='temporary';control.dispatchEvent(new Event('change',{bubbles:true}));})()");
      await evaluate("document.querySelector('.workspace .primary').click()");
      const selector = `input[aria-label=${JSON.stringify(`选择 ${original}`)}]`;
      await waitFor(`document.querySelector(${JSON.stringify(selector)})`);
      await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
      await button('隔离所选文件');
      assert.equal(readFileSync(original,'utf8'),contents);
      await evaluate("document.querySelector('[role=alertdialog] .primary').click()");
      await waitFor("document.querySelector('.workspace').textContent.includes('1 项已隔离')");
      const entry = (await data('quarantine_list')).find(entry => entry.original === original);
      assert.ok(entry?.available);
      const auditIsolation = (history,target) => history.operations.find(item=>item.action==='隔离清理文件' && item.target===target);
      const initial = auditIsolation(await data('history'),original);
      assert.equal(initial?.before_bytes,Buffer.byteLength(contents));
      assert.equal(initial?.file_effect,'isolated');
      assert.deepEqual(initial?.recovery,{id:entry.id,state:'active'});
      const stored = join(quarantine,`${entry.id}.qfile`);
      payloads.push(stored);
      assert.equal(readFileSync(stored,'utf8'),contents);
      assert.equal(existsSync(original),false);
      assert.equal((await request('quarantine_manage',{id:entry.id,purge:false,confirmed:false})).success,false);
      writeFileSync(original,'conflicting file',{flag:'wx'});
      await button('打开恢复中心');
      await waitFor("[...document.querySelectorAll('.workspace button')].some(b=>b.textContent==='恢复原路径' && !b.disabled)");
      await button('恢复原路径');
      await evaluate("document.querySelector('[role=alertdialog] .primary').click()");
      await waitFor("document.querySelector('.workspace [role=alert]')?.textContent.includes('原路径已有文件') && [...document.querySelectorAll('.workspace td')].some(td=>td.textContent.includes('原路径已有文件'))");
      assert.equal(readFileSync(original,'utf8'),'conflicting file');
      assert.equal(readFileSync(stored,'utf8'),contents);
      unlinkSync(original);
      await waitFor("document.querySelector('.workspace').textContent.includes('恢复原路径')");
      if (screenshot) {
        const image = await rpc('Page.captureScreenshot',{format:'png'});
        writeFileSync(screenshot.replace(/\.png$/i,'-quarantine.png'),Buffer.from(image.data,'base64'));
      }
      await button('恢复原路径');
      await evaluate("document.querySelector('[role=alertdialog] .primary').click()");
      await waitFor("[...document.querySelectorAll('.workspace [role=status]')].some(node=>node.textContent==='已恢复文件到原路径') && document.querySelector('.workspace').textContent.includes('隔离区暂无文件。')");
      await waitFor(`document.querySelector('.workspace').innerText.includes('恢复记录 #${entry.id} · 已恢复到原路径')`);
      assert.equal(readFileSync(original,'utf8'),contents);
      assert.equal(existsSync(stored),false);

      const plan = await data('optimize_preview');
      const item = plan.items.find(item => item.target === toPurge);
      assert.ok(item);
      const result = await data('optimize_run',{batch:plan.batch,ids:[item.id],confirmed:true,mode:'quarantine'});
      assert.equal(result.isolated,1);
      assert.equal(result.removed,0);
      const second = (await data('quarantine_list')).find(entry => entry.original === toPurge);
      assert.ok(second?.available);
      const secondStored = join(quarantine,`${second.id}.qfile`);
      const retained = `${secondStored}.kept`;
      payloads.push(secondStored,retained);
      renameSync(secondStored,retained);
      writeFileSync(secondStored,'replacement fixture',{flag:'wx'});
      assert.equal((await data('quarantine_list')).find(entry=>entry.id===second.id).available,false);
      assert.equal((await request('quarantine_manage',{id:second.id,purge:true,confirmed:true})).success,false);
      assert.equal(readFileSync(secondStored,'utf8'),'replacement fixture');
      unlinkSync(secondStored);
      renameSync(retained,secondStored);
      await data('quarantine_manage',{id:second.id,purge:true,confirmed:true});
      assert.equal(existsSync(secondStored),false);
      assert.equal(existsSync(toPurge),false);
      assert.equal((await data('quarantine_list')).length,0);
      assert.equal((await request('quarantine_manage',{id:second.id,purge:true,confirmed:true})).success,false);
      const history = await data('history');
      assert.deepEqual(auditIsolation(history,original)?.recovery,{id:entry.id,state:'restored'});
      assert.deepEqual(auditIsolation(history,toPurge)?.recovery,{id:second.id,state:'purged'});
      const audit = history.operations;
      for (const [action,target,status] of [['隔离清理文件',original,'成功'],['恢复隔离文件',original,'失败'],['恢复隔离文件',original,'成功'],['永久删除隔离文件',toPurge,'成功']]) {
        assert.ok(audit.some(item => item.action===action && item.target===target && item.status===status));
      }
      console.log('PASS quarantine UI and batch, conflict-safe restore, replacement protection, purge and linked audit states');
    } finally {
      for (const path of [original,toPurge,...payloads].filter(existsSync)) unlinkSync(path);
    }
  }
  if (shortcutPath && shortcutPath !== '-') {
    const name = shortcutPath.split('\\').at(-1);
    assert.ok((await data('startup')).entries.some(item => item.name === name && item.local_shortcut));
    if (scope==='isolated') {
      const evidence = await data('startup_inspect');
      const get = suffix => evidence.entries.find(item=>item.name===name.replace(/\.lnk$/i,`${suffix}.lnk`));
      const signed = get('');
      const unsigned = get(' unsigned');
      const missing = get(' missing');
      assert.ok(signed?.executable?.toLowerCase().endsWith('\\notepad.exe') && signed.exists, JSON.stringify(signed));
      assert.equal(signed.signature?.status,'valid',JSON.stringify(signed.signature));
      assert.match(signed.signature.publisher,/Microsoft/i);
      assert.ok(['embedded','catalog'].includes(signed.signature.source));
      assert.equal(unsigned?.signature?.status,'not_found',JSON.stringify(unsigned?.signature));
      assert.equal(missing?.exists,false,JSON.stringify(missing));
      assert.equal(missing.signature,null);
      assert.equal(missing.activation,'Windows 状态未知');
      const report = await data('diagnostics');
      assert.ok(report.observations.some(item=>item.name==='启动项发布者与签名'));
      const enabled = evidence.entries.filter(item=>item.activation==='Windows 记录为启用');
      const disabled = evidence.entries.filter(item=>item.activation==='Windows 记录为禁用');
      const unknown = evidence.entries.filter(item=>item.activation==='Windows 状态未知');
      const valid = enabled.filter(item=>item.exists===true).length;
      const invalid = enabled.filter(item=>item.exists===false).length;
      const unchecked = enabled.length-valid-invalid;
      const expectedScore = invalid || (valid && !unchecked) ? Math.max(0,100-invalid*10) : null;
      assert.equal(report.findings.find(item=>item.name==='启动项').score,expectedScore);
      const startup = report.observations.find(item=>item.name==='启动项启用状态与目标');
      assert.equal(startup?.evidence, `已启用：${valid} 个目标存在，${invalid} 个目标失效，${unchecked} 个目标无法核验。已禁用 ${disabled.length} 项。状态未知 ${unknown.length} 项，其中 ${unknown.filter(item=>item.exists===false).length} 个目标失效。`);
      await clickNav('优化历史');
      const latest = "document.querySelector('button[aria-label=诊断记录下一页]')?.closest('section').querySelector('tbody button')";
      await waitFor(latest);
      await evaluate(`${latest}.click()`);
      await waitFor(`document.querySelector('.workspace').textContent.includes(${JSON.stringify(startup.evidence)})`);
      await button('在启动项管理核对启用状态和目标');
      console.log(`PASS startup diagnosis checked active targets, tracked ${disabled.length} disabled and ${unknown.length} unknown items separately, and resolved the missing shortcut`);
      await waitFor("[...document.querySelectorAll('.workspace button')].some(b=>b.textContent==='检查目标和发布者' && !b.disabled)");
      await button('检查目标和发布者');
      await waitFor("document.querySelector('.workspace').innerText.includes('本地验证通过') && document.querySelector('.workspace').innerText.includes('Microsoft')");
      const location = {name:signed.name,source:signed.source,executable:signed.executable};
      assert.equal((await request('open_startup_location',{...location, executable:unsigned.executable})).success,false);
      assert.equal((await request('open_startup_location',{...location, name:missing.name, executable:missing.executable})).success,false);
      const signedRow = `[...document.querySelectorAll('.workspace tbody tr')].find(row=>row.cells[0].textContent===${JSON.stringify(signed.name)})`;
      await evaluate(`${signedRow}.querySelector('summary').click()`);
      await evaluate(`[...${signedRow}.querySelectorAll('button')].find(button=>button.textContent==='打开目标目录').click()`);
      await waitFor("document.querySelector('.workspace').innerText.includes('已请求资源管理器打开启动项目录')");
      console.log('PASS startup directory action revalidated the listed target and rejected changed and missing executable paths');
      const directory = dirname(signed.executable).toLowerCase();
      await delay(500);
      if (explorerLocations().some(path=>path.trim().toLowerCase()===directory)) {
        console.log('PASS Explorer exposed the fixture startup target directory');
      } else {
        console.log('LIMIT the isolated desktop did not expose the Explorer window for the startup target directory');
      }
      await verifyStartupApproval(name);
      if (screenshot) {
        const image = await rpc('Page.captureScreenshot',{format:'png'});
        writeFileSync(screenshot.replace(/\.png$/i,'-startup.png'),Buffer.from(image.data,'base64'));
      }
      console.log(`PASS native startup shortcut targets and offline publisher evidence: Windows file ${signed.signature.source}, unsigned file and missing target distinguished`);

      await verifyScheduledStartup(true);
    }
    assert.equal((await request('shortcut',{name,restore:false,confirmed:false})).success,false);
    await data('shortcut',{name,restore:false,confirmed:true});
    assert.equal(existsSync(shortcutPath), false);
    assert.ok((await data('startup')).disabled.includes(name));
    const disabled = (await data('history')).operations.find(item=>item.action==='禁用启动项' && item.target===name);
    assert.equal(disabled?.shortcut_move?.from,shortcutPath);
    const backup = disabled.shortcut_move.to;
    assert.ok(existsSync(backup));
    const backupBytes = readFileSync(backup);
    writeFileSync(shortcutPath,'disposable destination conflict',{flag:'wx'});
    try {
      const conflict = await request('shortcut',{name,restore:true,confirmed:true});
      assert.equal(conflict.success,false);
      assert.match(conflict.error.message,/目标路径已有文件/);
      assert.equal(readFileSync(shortcutPath,'utf8'),'disposable destination conflict');
      assert.deepEqual(readFileSync(backup),backupBytes);
      const failure = (await data('history')).operations.find(item=>item.action==='恢复启动项' && item.target===name);
      assert.equal(failure?.status,'失败');
      assert.equal(failure?.shortcut_move,null);
    } finally {
      unlinkSync(shortcutPath);
    }
    await clickNav('启动项管理');
    await button('打开恢复中心');
    const restoreButton = `[...document.querySelectorAll('.workspace tr')].find(row=>row.cells[0]?.textContent===${JSON.stringify(name)})?.querySelector('button')`;
    await waitFor(`${restoreButton} && !(${restoreButton}).disabled`);
    await evaluate(`(${restoreButton}).click()`);
    await evaluate("document.querySelector('[role=alertdialog] .primary').click()");
    await waitFor("[...document.querySelectorAll('.workspace [role=status]')].some(node=>node.textContent==='已验证快捷方式移动') && document.querySelector('.workspace').textContent.includes('恢复启动项')");
    assert.deepEqual(readFileSync(shortcutPath),backupBytes);
    const restored = (await data('recovery_overview')).operations.find(item=>item.action==='恢复启动项' && item.target===name && item.status==='成功');
    assert.deepEqual(restored?.shortcut_move,{from:backup,to:shortcutPath});
    await waitFor("document.querySelector('.workspace').textContent.includes('移动前') && document.querySelector('.workspace').textContent.includes('移动后')");
    console.log('PASS startup disable and recovery center restoration with verified before/after paths and preserved files on conflict');
  }
  if (processPid && processPid !== '-') {
    const fixture = (await data('processes')).find(item => item.pid === Number(processPid));
    assert.ok(fixture);
    await verifyProcessDetails(fixture);
    if (scope === 'isolated') await verifyProcessNetwork();
    const session = await data('game_start',{pid:fixture.pid});
    await delay(11_000);
    assert.equal((await request('end_process',{pid:4,started:1,confirmed:true})).success,false);
    assert.equal((await request('end_process',{pid:fixture.pid,started:fixture.started+1,confirmed:true})).success,false);
    await clickNav('游戏优化');
    await waitFor("document.querySelector('.workspace').textContent.includes('正在记录会话') && document.querySelector('[aria-label=游戏会话硬件时间序列] canvas')?.width > 0");
    const settings = await data('settings');
    await data('save_settings',{value:{...settings,paused:true}});
    try {
      const samples = await data('game_samples',{id:session});
      assert.ok(samples.length);
      await data('end_process',{pid:fixture.pid,started:fixture.started,confirmed:true});
      await waitFor("!document.querySelector('.workspace').textContent.includes('正在记录会话') && !document.querySelector('.workspace tbody').textContent.includes('记录中')");
      assert.equal((await data('game_state')).active,null);
      const closed = (await data('game_catalog')).sessions.find(item=>item.id===session);
      assert.ok(closed?.ended >= samples.at(-1).at);
      assert.deepEqual(await data('game_samples',{id:session}),samples);
      assert.ok(await evaluate("document.querySelector('[aria-label=游戏会话硬件时间序列] canvas')?.width > 0"));
    } finally {
      await data('save_settings',{value:settings});
    }
    console.log('PASS process identity and protection, automatic game completion while monitoring paused, and persisted last samples');
  }
  const history = await data('history');
  assert.ok(history.diagnostics.length && history.performance.length);
  const latestReport = history.diagnostics[0].report;
  assert.ok(latestReport.findings[0].evidence);
  const previous = history.diagnostics.slice(1).find(item => item.report.capacity)?.report.capacity;
  const current = latestReport.capacity;
  if (previous && current) {
    const available = value => value.total - value.used;
    const delta = (key, read) => current[key] && previous[key] ? read(current[key]) - read(previous[key]) : null;
    assert.deepEqual(history.diagnostics[0].change, {
      previous_at: previous.at,
      available_memory: delta('physical', available),
      commit_used: delta('commit', value => value.used),
      available_disk: delta('disk', available),
    });
  }
  await clickNav('优化历史');
  const viewReport = "document.querySelector('button[aria-label=诊断记录下一页]')?.closest('section').querySelector('tbody button')";
  await waitFor(viewReport);
  await evaluate(`${viewReport}.click()`);
  if (previous && current) {
    await waitFor("document.querySelector('[aria-label=诊断容量变化]')?.querySelectorAll('b').length===3");
    console.log('PASS historical capacity changes against the previous native readings');
  }
  await waitFor(`document.querySelector('.workspace .score-summary') && document.querySelector('.workspace').innerText.includes(${JSON.stringify(latestReport.findings[0].evidence)})`);
  console.log('PASS reopening evidence from the latest real Windows diagnostic report');
  console.log(`PASS retained SQLite history: ${history.performance.length} samples, ${history.diagnostics.length} reports`);
  const activity = await data('dashboard_activity');
  assert.deepEqual(activity.diagnosis,history.diagnostics[0]);
  assert.deepEqual(activity.operations,history.operations.slice(0,5));
  await clickNav('总览');
  await waitFor(`document.querySelector('[aria-label=最近诊断评分] strong')?.textContent===${JSON.stringify(String(latestReport.score ?? '未知'))}`);
  const recentPanel = "[...document.querySelectorAll('.workspace section')].find(panel=>panel.querySelector('h2')?.textContent==='最近操作')";
  await waitFor(`(${recentPanel})?.querySelectorAll('li').length===${activity.operations.length}`);
  assert.deepEqual(await evaluate(`[...(${recentPanel}).querySelectorAll('li')].map(row=>[row.querySelector('strong').textContent,row.querySelector('.path').textContent,row.querySelector('.pill').textContent])`),activity.operations.map(item=>[item.action,item.target,item.status]));
  if (screenshot && screenshot !== '-') {
    await evaluate(`(${recentPanel}).scrollIntoView({block:'center'})`);
    const image = await rpc('Page.captureScreenshot',{format:'png'});
    writeFileSync(join(dirname(screenshot),'dashboard-activity.png'),Buffer.from(image.data,'base64'));
  }
  const action = await evaluate("[...document.querySelectorAll('.workspace section')].find(panel=>panel.querySelector('h2')?.textContent==='最近诊断')?.querySelector('.dashboard-activity-list button')?.textContent");
  if (latestReport.findings.some(item=>item.score == null && item.destination)) assert.ok(action);
  if (action) {
    const recommendation = [...(latestReport.observations ?? []),...latestReport.findings].find(item=>item.action===action);
    const destinations = {processes:'进程管理',memory_processes:'进程管理',hardware:'硬件监控',startup:'启动项管理',toolbox:'系统工具箱',cleaner:'垃圾清理'};
    assert.ok(destinations[recommendation?.destination]);
    await button(action);
    await waitFor(`document.querySelector('nav [aria-current=page]')?.getAttribute('aria-label')===${JSON.stringify(destinations[recommendation.destination])}`);
    await clickNav('总览');
  }
  await waitFor("[...document.querySelectorAll('.workspace button')].some(button=>button.textContent==='查看诊断报告 →')");
  await button('查看诊断报告 →');
  await waitFor(`document.querySelector('.workspace .score-summary') && document.querySelector('.workspace').innerText.includes(${JSON.stringify(latestReport.findings[0].evidence)})`);
  console.log(`PASS dashboard recent diagnosis, ${activity.operations.length} actual audited operations and direct report opening${action ? ', with recommendation navigation' : ''}`);
  await clickNav('总览');
  if (screenshot) {
    await delay(500);
    const image = await rpc('Page.captureScreenshot',{format:'png'});
    writeFileSync(screenshot,Buffer.from(image.data,'base64'));
  }
}

async function verifyMaintenanceAccess() {
  const elevated = await data('maintenance_access');
  assert.equal(typeof elevated,'boolean');
  assert.equal((await request('run_elevated',{tool:'power',confirmed:true})).success,false);
  assert.equal((await request('run_elevated',{tool:'sfc',confirmed:false})).success,false);
  assert.equal((await request('run_elevated',{tool:'dns',confirmed:false})).success,false);
  assert.equal((await request('tool',{tool:'dns',confirmed:false})).success,false);
  await clickNav('系统工具箱');
  if (elevated) {
    await waitFor("document.querySelector('.workspace').innerText.includes('管理员令牌可用')");
    console.log('PASS elevated token displayed; no administrative scan initiated by the verifier');
    return;
  }
  await waitFor("[...document.querySelectorAll('.workspace button')].filter(b=>b.textContent==='申请管理员权限').length===4");
  await evaluate("[...document.querySelectorAll('.workspace button')].find(b=>b.textContent==='申请管理员权限').click()");
  await waitFor("document.querySelector('[role=alertdialog]')?.innerText.includes('Windows 将单独请求管理员授权')");
  await evaluate("[...document.querySelectorAll('[role=alertdialog] button')].find(b=>b.textContent==='取消').click()");
  const attempt = await request('tool',{tool:'sfc',confirmed:false});
  assert.equal(attempt.success,false);
  assert.match(attempt.error.message,/需要 Windows 管理员令牌/);
  const dnsAudits = async () => (await data('history')).operations.filter(entry=>entry.action==='清理 DNS 缓存');
  const before = await dnsAudits();
  await evaluate("[...document.querySelectorAll('.workspace section')].find(panel=>panel.querySelector('h2')?.textContent==='清空 DNS 缓存').querySelector('button').click()");
  await waitFor("document.querySelector('[role=alertdialog]')?.innerText.includes('后续连接会重新查询 DNS') && document.querySelector('[role=alertdialog]')?.innerText.includes('Windows 将单独请求管理员授权')");
  await evaluate("[...document.querySelectorAll('[role=alertdialog] button')].find(b=>b.textContent==='取消').click()");
  assert.deepEqual(await dnsAudits(),before);
  const dns = await request('tool',{tool:'dns',confirmed:true});
  assert.equal(dns.success,false);
  assert.match(dns.error.message,/需要 Windows 管理员令牌/);
  assert.equal((await dnsAudits())[0]?.status,'失败');
  console.log('PASS DNS confirmation cancellation and denial of direct cache flush under a standard token');
  const diagnosis = await data('diagnostics');
  assert.ok(diagnosis.observations.some(entry=>entry.name==='SFC 文件完整性' && entry.status==='未知' && entry.evidence.includes('管理员令牌')));
  assert.ok(!(await data('history')).operations.some(entry=>entry.action==='独立管理员检查'));
  await clickNav('总览');
  console.log('PASS standard token, per-tool confirmation and cancellation, denied direct SFC, and unknown diagnostic evidence');
}

async function verifyAdminMaintenance() {
  assert.equal(await data('maintenance_access'),true,'This verifier requires an administrator token on a disposable Windows host');
  await clickNav('系统工具箱');
  await waitFor("document.querySelector('.tool-grid')?.textContent.includes('管理员令牌可用')");
  const result = "[...document.querySelectorAll('.workspace section.panel')].find(panel=>!panel.closest('.tool-grid'))";
  const runCheck = async (title, trigger, expected, timeout) => {
    const heading = JSON.stringify(title);
    const panel = `[...document.querySelectorAll('.tool-grid section')].find(panel=>panel.querySelector('h2')?.textContent===${heading})`;
    await waitFor(`(${panel})?.querySelector('button:not(:disabled)')?.textContent === ${JSON.stringify(trigger)}`);
    await evaluate(`(${panel}).querySelector('button').click()`);
    await waitFor(`document.querySelector('[role=alertdialog]')?.querySelector('h2')?.textContent === ${heading}`);
    await evaluate("[...document.querySelectorAll('[role=alertdialog] button')].find(button=>button.textContent==='确认执行').click()");
    try {
      await waitFor(`(${result})?.querySelector('h2')?.textContent === ${heading} && !(${result})?.querySelector('[role=status]') && (${result})?.querySelector('pre,[role=alert]')`,timeout);
    } catch (error) {
      const output = await evaluate(`(${result})?.querySelector('pre')?.textContent`);
      throw new Error(`${title}: last live output ${output?.trim().slice(-1600) || '(empty)'}`,{cause:error});
    }
    const output = await evaluate(`(${result}).querySelector('pre,[role=alert]').textContent`);
    const failed = await evaluate(`Boolean((${result}).querySelector('[role=alert]'))`);
    assert.equal(failed,false,`${title}: ${output.slice(-1600)}`);
    assert.match(output,expected,title);
    console.log(`PASS ${title}: ${output.trim().split(/\r?\n/).filter(Boolean).slice(-3).join(' ').slice(0,500)}`);
  };
  await runCheck('DISM 映像状态','运行检查',/component store|组件存储/i,60_000);
  await runCheck('SFC 系统文件检查','运行检查',/did not find any integrity violations|found integrity violations|完整性冲突/i,420_000);
  const report = await data('diagnostics');
  for (const name of ['SFC 文件完整性','DISM 组件存储']) {
    const entry = report.observations.find(item=>item.name===name);
    assert.ok(['正常','警告'].includes(entry?.status),JSON.stringify(entry));
    console.log(`PASS ${entry.name} entered the real diagnostic report: ${entry.status}`);
  }
  await runCheck('清空 DNS 缓存','清除缓存',/Successfully flushed the DNS Resolver Cache|成功刷新 DNS/i,45_000);
  const audit = (await data('history')).operations.find(entry=>entry.action==='清理 DNS 缓存');
  assert.equal(audit?.status,'成功',JSON.stringify(audit));
  console.log('PASS the actual DNS cache flush was audited');
  await runCheck('磁盘检查','运行检查',/running CHKDSK in read-only mode|只读模式/i,480_000);
}

async function verifyLocalConnectivity() {
  const checks = await data('network_diagnostics');
  assert.deepEqual(checks.map(row=>row.kind),['loopback_ipv4','loopback_ipv6','gateway_ipv4']);
  for (const [row,address] of [[checks[0],'127.0.0.1'],[checks[1],'::1']]) {
    assert.equal(row.target,address);
    assert.ok(['reply','local_connection'].includes(row.status),JSON.stringify(row));
    const elapsed = row.status==='reply' ? row.round_trip_ms : row.elapsed_ms;
    assert.ok(Number.isInteger(elapsed) && elapsed>=0);
    if (row.status==='local_connection') assert.equal(row.icmp_code,5);
  }
  const routes = execFileSync('route.exe',['PRINT','-4'],{encoding:'utf8',windowsHide:true});
  const gateways = [...routes.matchAll(/^\s*0\.0\.0\.0\s+0\.0\.0\.0\s+((?:\d+\.){3}\d+)\s+/gm)].map(match=>match[1]);
  const gateway = checks[2];
  if (gateways.length) {
    assert.ok(gateways.includes(gateway.target),JSON.stringify(gateway));
    assert.ok(['reply','timeout','error'].includes(gateway.status));
  } else {
    assert.equal(gateway.target,null);
  }
  await clickNav('系统工具箱');
  const panel = "([...document.querySelectorAll('.workspace section')].find(section=>section.querySelector('h2')?.textContent==='网络连通性诊断' && section.querySelector('button')))";
  await waitFor(panel);
  await evaluate(`${panel}.querySelector('button').click()`);
  await waitFor("[...document.querySelectorAll('.workspace tbody tr')].some(row=>row.textContent.includes('IPv6 本机回环'))");
  assert.equal(await evaluate("[...document.querySelectorAll('.workspace tbody tr')].filter(row=>row.textContent.includes('本机回环') && /收到回应|已建立本机 TCP 连接/.test(row.textContent)).length"),2);
  assert.match(await evaluate("document.querySelector('.workspace').innerText"),/检测范围限于本机和默认 IPv4 网关/);
  console.log(`PASS IPv4 and IPv6 loopback (${checks[0].status}/${checks[1].status}) and local diagnostics UI; ${gateways.length ? 'target matched the Windows default route' : 'no IPv4 default gateway'} (${gateway.status}${gateway.code ? ` ${gateway.code}` : ''})`);
}

async function verifyToolOutput() {
  const info = await data('system_info');
  const overview = await data('overview');
  assert.equal(info.threads,overview.sample.threads);
  assert.equal(info.memory_bytes,overview.sample.total);
  assert.ok(info.windows && info.memory_bytes > 0);
  assert.equal((await request('tool',{tool:'network',confirmed:false,stream:'invalid stream'})).success,false);
  const streamed = await evaluate(`(async()=>{
    const events=[];
    const runtime=window.__TAURI_INTERNALS__;
    const name='tool-output';
    const id=await runtime.invoke('plugin:event|listen',{event:name,target:{kind:'Any'},handler:runtime.transformCallback(event=>events.push(event.payload))});
    try {
      const response=await runtime.invoke('nexus',{request:{type:'tool',tool:'network',confirmed:false,stream:'verification-network'}});
      for(let attempt=0;attempt<20&&!events.length;attempt++) await new Promise(resolve=>setTimeout(resolve,25));
      return {success:response.success, length:response.data?.length, events:events.map(({id,pipe,text})=>({id,pipe,length:text.length}))};
    } finally {
      await runtime.invoke('plugin:event|unlisten',{event:name,eventId:id});
    }
  })()`);
  assert.ok(streamed.success && streamed.length > 10);
  assert.ok(streamed.events.some(event=>event.id==='verification-network' && event.pipe==='stdout' && event.length>10));
  await clickNav('系统工具箱');
  const run = title => evaluate(`[...document.querySelectorAll('.tool-grid section')].find(panel=>panel.querySelector('h2')?.textContent===${JSON.stringify(title)}).querySelector('button').click()`);
  await run('系统信息');
  await waitFor("document.querySelector('.workspace pre')?.innerText.includes('逻辑处理器')");
  await run('Windows 更新状态');
  await waitFor("document.querySelector('.workspace pre')?.innerText.includes('本地缓存的待装更新')");
  const serviceResult = await request('service_status');
  await run('Windows 服务诊断');
  if (serviceResult.success) {
    const services = serviceResult.data;
    assert.deepEqual(services.map(service=>service.name).sort(),['Dnscache','EventLog','Schedule','WSearch','msiserver','wuauserv']);
    await waitFor("document.querySelectorAll('.workspace tbody tr').length===6 && document.querySelector('.workspace tbody').innerText.includes('EventLog')");
    for (const service of services) {
      assert.ok(service.state === null ? service.state_error : service.state >= 1 && service.state <= 7);
      assert.ok(service.start_type === null ? service.config_error : service.start_type >= 0 && service.start_type <= 4);
    }
    const eventLog = services.find(service=>service.name==='EventLog');
    const host = JSON.parse(execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',
      '$s=Get-Service EventLog -ErrorAction Stop; @{state=[int]$s.Status;start_type=[int]$s.StartType} | ConvertTo-Json -Compress'
    ],{encoding:'utf8',windowsHide:true}));
    for (const field of ['state','start_type']) if (eventLog[field] !== null) assert.equal(eventLog[field],host[field]);
    if (screenshot && screenshot !== '-') {
      await evaluate("document.querySelector('.workspace tbody').closest('.panel').scrollIntoView({block:'start'})");
      const image = await rpc('Page.captureScreenshot',{format:'png'});
      writeFileSync(screenshot.replace(/\.png$/i,'-services.png'),Buffer.from(image.data,'base64'));
    }
    console.log(`PASS Windows service diagnosis UI: ${services.filter(s=>s.state!=null).length} states, ${services.filter(s=>s.start_type!=null).length} startup types`);
  } else {
    assert.match(serviceResult.error.message,/无法读取 Windows 服务控制管理器/);
    await waitFor("document.querySelector('.workspace [role=alert]')?.textContent.includes('无法读取 Windows 服务控制管理器')");
    console.log('LIMIT Windows Service Control Manager denied access; the UI displayed the provider error');
  }
  await clickNav('总览');
  console.log('PASS Windows command output event, final result, system information and Windows Update UI');
}

async function verifyScheduledStartup(allowRestricted = false) {
  await clickNav('启动项管理');
  const response = await request('scheduled_startup');
  if (allowRestricted && !response.success && response.error.message.includes('task folders could not be read')) {
    await button('检查计划任务');
    await waitFor("document.querySelector('.workspace [role=alert]')?.innerText.includes('task folders could not be read')");
    console.log('LIMIT Windows Task Scheduler task folders could not be read; the UI reports the provider error');
    return;
  }
  assert.ok(response.success, JSON.stringify(response.error));
  const {tasks, incomplete, source} = response.data;
  assert.ok(['task_scheduler','powershell'].includes(source));
  assert.ok(tasks.some(task => task.enabled === true));
  assert.ok(tasks.some(task => task.enabled === false));
  assert.ok(tasks.every(task => task.triggers.length && task.triggers.every(trigger =>
    ['boot','logon'].includes(trigger.kind) && [true,false,null].includes(trigger.enabled))));
  const actions = tasks.flatMap(task => task.actions);
  assert.ok(actions.some(action => action.kind === 'com_handler' && action.class_id));
  const verified = actions.filter(action => action.kind === 'exec' && action.exists === true && action.signature?.status === 'valid');
  assert.ok(verified.length > 0, 'No signed executable found among readable scheduled tasks');
  assert.ok(verified.some(action => /Microsoft/i.test(action.signature.publisher ?? '')));
  await button('检查计划任务');
  await waitFor("document.querySelector('.workspace').innerText.includes('COM 处理程序') && document.querySelector('.workspace').innerText.includes('已禁用')");
  await evaluate(`[...document.querySelectorAll('.workspace section')].find(section => section.querySelector('h2')?.textContent === '启动与登录计划任务').querySelectorAll('details').forEach(detail => detail.open = true)`);
  await waitFor("[...document.querySelectorAll('.workspace section')].some(s => s.querySelector('h2')?.textContent === '启动与登录计划任务' && s.innerText.includes('本地验证通过') && s.innerText.includes('Microsoft'))");
  if (scope === 'scheduled-startup-required') {
    assert.equal(source,'task_scheduler');
    assert.equal(incomplete,false,'Expected the complete task inventory on the test desktop');
    const rows = await evaluate(`(() => {
      const panel = [...document.querySelectorAll('.workspace section')].find(s=>s.querySelector('h2')?.textContent==='启动与登录计划任务');
      return Array.from(panel.querySelectorAll('tbody tr'),({cells})=>[
        cells[0].firstChild.textContent,cells[0].querySelector('small').textContent,
        cells[1].firstChild.textContent,Array.from(cells[2].children,t=>t.textContent)
      ]);
    })()`);
    const label = enabled => enabled == null ? '未知' : enabled ? '已启用' : '已禁用';
    const expected = tasks.map(task=>[task.name,task.path,label(task.enabled),
      task.triggers.map(t=>(t.kind==='boot' ? '开机启动' : '用户登录')+label(t.enabled))]);
    assert.deepEqual(rows.sort(),expected.sort());
    console.log('PASS all scheduled startup rows match native names, folders, enabled states and triggers');
  }
  if (scope === 'scheduled-startup' && screenshot && screenshot !== '-') {
    await evaluate("[...document.querySelectorAll('.workspace section')].find(s => s.querySelector('h2')?.textContent==='启动与登录计划任务').scrollIntoView({block:'start'})");
    const image = await rpc('Page.captureScreenshot',{format:'png'});
    writeFileSync(screenshot,Buffer.from(image.data,'base64'));
  }
  console.log(`PASS scheduled startup API and UI via ${source}: ${tasks.length} Windows tasks, ${tasks.filter(task => task.enabled === false).length} disabled, ${verified.length} verified executable actions, partial=${incomplete}`);
}

async function verifyTaskConsole() {
  const denied = await request('open_task_scheduler',{confirmed:false});
  assert.equal(denied.success,false);
  assert.match(denied.error.message,/请先确认/);
  await clickNav('启动项管理');
  await button('打开 Windows 任务计划程序');
  await waitFor("document.querySelector('[role=alertdialog]')?.innerText.includes('单独请求管理员授权')");
  if (screenshot && screenshot !== '-') {
    const image = await rpc('Page.captureScreenshot',{format:'png'});
    writeFileSync(screenshot,Buffer.from(image.data,'base64'));
  }
  await evaluate("[...document.querySelectorAll('[role=alertdialog] button')].find(button=>button.textContent==='取消').click()");
  await waitFor("!document.querySelector('[role=alertdialog]')");
  console.log('PASS task console IPC rejects missing confirmation, and the UI can cancel before Windows elevation');
}

async function verifyScheduledStartupFixtures() {
  const fixture = JSON.parse(readFileSync(fixturePath,'utf8'));
  const {tasks, source, incomplete} = await data('scheduled_startup');
  assert.equal(source,'task_scheduler','Expected the native Windows Task Scheduler provider');
  const expected = [
    {suffix:'Boot', kind:'boot', enabled:true, state:'Ready', label:'开机启动'},
    {suffix:'Logon', kind:'logon', enabled:false, state:'Disabled', label:'用户登录'},
  ];
  for (const {suffix,kind,enabled,state} of expected) {
    const task = tasks.find(task=>task.name===`${fixture.prefix}-${suffix}`);
    assert.ok(task,`${suffix} fixture was absent from the Windows inventory`);
    assert.equal(task.path,'\\');
    assert.equal(task.enabled,enabled);
    assert.equal(task.state,state);
    assert.deepEqual(task.triggers,[{kind,enabled}]);
    assert.equal(task.actions.length,1);
    const [action] = task.actions;
    assert.equal(action.execute.toLowerCase(),fixture.target.toLowerCase());
    assert.equal(action.executable.toLowerCase(),fixture.target.toLowerCase());
    assert.equal(action.working_directory.toLowerCase(),fixture.working_directory.toLowerCase());
    assert.equal(action.exists,true);
    assert.equal(action.signature?.status,'valid',JSON.stringify(action.signature));
    assert.match(action.signature?.publisher ?? '',/Microsoft/i);
  }
  assert.equal(tasks.some(task=>task.name===`${fixture.prefix}-Once`),false,'A time-only task must stay out of the startup list');

  await clickNav('启动项管理');
  await button('检查计划任务');
  for (const {suffix,enabled,label} of expected) {
    const name = JSON.stringify(`${fixture.prefix}-${suffix}`);
    const row = `[...document.querySelectorAll('.workspace tr')].find(row=>row.cells[0]?.firstChild?.textContent===${name})`;
    await waitFor(`(${row})?.cells[3]?.querySelector('summary')?.textContent==='路径存在'`,30_000);
    await evaluate(`(${row}).querySelector('summary').click()`);
    const layout = await evaluate(`Array.from((${row}).cells,cell=>cell.innerText)`);
    const activated = enabled ? '已启用' : '已禁用';
    assert.ok(layout[1].includes(activated),JSON.stringify(layout));
    assert.ok(layout[2].includes(label) && layout[2].includes(activated),JSON.stringify(layout));
    assert.ok(layout[3].includes('本地验证通过') && /Microsoft/i.test(layout[3]),JSON.stringify(layout));
  }
  console.log(`PASS native scheduled task inventory and UI: ${tasks.length} Windows tasks, two exact startup fixtures with Microsoft signatures, time-only task excluded, partial=${incomplete}`);
  await verifyTaskConsole();
}

function desktopProbe() {
  const probePath = fileURLToPath(new URL('./windows-desktop-probe.ps1', import.meta.url));
  return action=>execFileSync('pwsh', ['-NoProfile','-File',probePath,'-AppPid',processPid,'-Action',action], {encoding:'utf8', windowsHide:true}).trim();
}

async function verifyDesktopLifecycle() {
  const native = desktopProbe();
  const controls = scope === 'window-controls';
  const titleButton = name => `document.querySelector('.titlebar-actions button[aria-label="${name}"]')`;
  const clickTitle = async name => {
    const target = titleButton(name);
    await waitFor(`${target}?.getBoundingClientRect().width > 0 && !${target}.disabled`);
    const {x,y} = await evaluate(`(() => {
      const b = ${target}.getBoundingClientRect();
      return {x:b.x+b.width/2,y:b.y+b.height/2};
    })()`);
    for (const type of ['mousePressed','mouseReleased']) {
      await rpc('Input.dispatchMouseEvent',{type,x,y,button:'left',clickCount:1});
    }
  };
  const minimize = () => controls ? clickTitle('最小化') : native('minimize');
  const closeWindow = () => controls ? clickTitle('关闭窗口') : native('close');
  const requireShell = memoryBytes === 'require-shell';
  const shellTray = await data('tray_ready');
  const trayState = shellTray ? 'tray-icon' : 'tray-window';
  const waitState = async expected => {
    const deadline = Date.now() + 8000;
    let actual;
    do {
      actual = native('state');
      if (actual === `${expected} ${trayState}`) return;
      await delay(200);
    } while (Date.now() < deadline);
    assert.equal(actual, `${expected} ${trayState}`);
  };
  const pause = async () => {
    await delay(1100);
    const at = (await data('overview')).sample.at;
    await delay(1600);
    assert.equal((await data('overview')).sample.at, at);
  };
  const samples = async () => {
    const at = (await data('overview')).sample.at;
    for (let i = 0; i < 20; i++) {
      await delay(250);
      if ((await data('overview')).sample.at > at) return;
    }
    assert.fail('Sampling did not continue');
  };
  await clickNav('设置');
  await waitFor("document.querySelector('select[aria-label=关闭按钮行为]') && !document.querySelector('select[aria-label=关闭按钮行为]').disabled");
  const original = await data('settings');
  assert.equal(original.close_to_tray,false);
  assert.equal(original.minimize_to_tray,false);
  console.log(`Explorer icon registration: ${native('tray-registration')}; application tray ready: ${shellTray}`);
  await waitState('visible');
  await samples();

  let registrationVerified = false;
  if (controls) {
    const initialZoom = native('zoom-state');
    const verifyBounds = () => {
      const bounds = native('window-bounds');
      const [x, y, width, height, left, top, right, bottom] = bounds.split(' ').map(Number);
      assert.ok(width > 0 && height > 0 && x >= left && y >= top &&
        x + width <= right && y + height <= bottom, 'Client outside Windows work area: ' + bounds);
      console.log('PASS native client within work area (x y width height left top right bottom)', bounds);
    };
    verifyBounds();
    const toggle = async maximized => {
      await clickTitle(maximized ? '最大化' : '还原');
      await waitFor(titleButton(maximized ? '还原' : '最大化'));
      assert.equal(native('zoom-state'),maximized ? 'maximized' : 'normal');
    };
    await toggle(initialZoom === 'normal');
    await toggle(initialZoom !== 'normal');
    verifyBounds();
    console.log('PASS titlebar maximize and restore match native window state');
  } else if (await data('login_startup') === 'off' && native('login-entry') === '') {
    const enabled = await request('set_login_startup',{enabled:true});
    if (enabled.success) {
      try {
        assert.equal(enabled.data,'current');
        const entry = native('login-entry');
        if (entry) {
          assert.equal(entry,`"${fixturePath}"`);
          registrationVerified = true;
          console.log('PASS current-user login registration matches the executable path');
        } else {
          console.log('LIMIT the application reports registration but the entry is not visible in the host registry');
        }
      } finally {
        assert.equal(await data('set_login_startup',{enabled:false}),'off');
        assert.equal(native('login-entry'),'');
      }
    } else {
      assert.match(enabled.error.message,/无法访问当前用户的 Windows 启动登记/);
      assert.equal(await data('login_startup'),'off');
      console.log(`LIMIT login registration: ${enabled.error.message}`);
    }
  } else {
    console.log('LIMIT existing login registration preserved');
  }
  if (requireShell && !controls) assert.ok(registrationVerified,'The current-user login registration could not be verified');

  await data('save_settings',{value:{...original, interval:500, background:false}});
  await rpc('Page.reload');
  await waitFor("document.querySelector('.hero h1')");
  await clickNav('设置');
  await waitFor("document.querySelector('select[aria-label=关闭按钮行为]')");
  const checkbox = name => `[...document.querySelectorAll('.settings-list label')].find(l=>l.innerText.startsWith(${JSON.stringify(name)})).querySelector('input')`;
  await waitFor(`!${checkbox('后台运行')}.checked`);
  await minimize();
  await waitState('minimized');
  await pause();

  // Reproduce a foreground probe interrupted by native minimization. The
  // underlying data remains available while automatic page polling sleeps.
  if (controls) {
    await clickNav('进程管理');
    await waitFor("document.querySelector('.workspace h2')?.textContent==='运行中的进程'");
    assert.equal(await data('window_active'),false);
    assert.ok((await data('processes')).length>0);
    assert.equal(await evaluate("document.querySelectorAll('.workspace tbody tr').length"),0);
  }
  native(shellTray ? 'tray-click' : 'restore');
  await waitState('visible');
  if (controls) {
    await waitFor("document.querySelector('.workspace tbody tr')");
    assert.equal(await data('window_active'),true);
    console.log('PASS process page suspended while minimized and populated on native restore without another click');
    await clickNav('设置');
    await waitFor("document.querySelector('select[aria-label=关闭按钮行为]')");
  }
  await samples();
  await evaluate(`${checkbox('最小化到托盘')}.click()`);
  await waitFor(`${checkbox('最小化到托盘')}.checked && !${checkbox('最小化到托盘')}.disabled`);
  assert.equal((await data('settings')).minimize_to_tray,true);
  await minimize();
  await waitState(shellTray ? 'hidden' : 'minimized');
  await pause();
  native(shellTray ? 'tray-click' : 'restore');
  await waitState('visible');
  await samples();
  console.log('PASS native minimize and foreground-only sampling');

  const closeAction = "document.querySelector('select[aria-label=关闭按钮行为]')";
  await evaluate(`{const select=${closeAction}; select.value='tray'; select.dispatchEvent(new Event('change',{bubbles:true}));}`);
  await waitFor(`${closeAction}.value === 'tray' && !${closeAction}.disabled`);
  assert.equal((await data('settings')).close_to_tray,true);
  await evaluate(`${checkbox('后台运行')}.click()`);
  await waitFor(`${checkbox('后台运行')}.checked && !${checkbox('后台运行')}.disabled`);
  if (!shellTray) {
    await waitFor("document.querySelector('.workspace').innerText.includes('Windows 通知区域当前不可用')");
    await minimize();
    await waitState('minimized');
    await samples();
    native('restore');
    await waitState('visible');
    console.log('LIMIT Explorer did not expose the notification icon; minimize and close use taskbar fallback');
    await closeWindow();
    if (requireShell) assert.fail('Explorer did not report a registered tray icon');
    return;
  }
  await closeWindow();
  await waitState('hidden');
  await samples();
  native('tray-click');
  await waitState('visible');
  console.log('PASS native close-to-tray and continued sampling while hidden');
  await data('save_settings',{value:original});
  await closeWindow();
}

async function verifyBackgroundSoak() {
  const native = desktopProbe();
  const [mode,phase] = memoryBytes.split('-');
  const timestamp = async () => (await data('overview')).sample.at;
  const displayed = "document.querySelector('.footer span:nth-child(2)').textContent";
  if (phase==='start') {
    const settings = await data('settings');
    await data('save_settings',{value:{...settings,background:mode==='live',paused:false,interval:1000}});
    if (mode==='live') native('minimize');
    await delay(2100);
    assert.match(native('state'),/^minimized /);
    console.log(`MEASUREMENT minimized WebView visibility: ${await evaluate('document.visibilityState')}`);
    assert.equal(await data('window_active'),false);
    writeFileSync(fixturePath,JSON.stringify({sample_at:await timestamp(),displayed:await evaluate(displayed)}));
    return;
  }
  const baseline = JSON.parse(readFileSync(fixturePath,'utf8'));
  assert.match(native('state'),/^minimized /);
  assert.equal((await data('settings')).background,mode==='live');
  assert.equal(await data('window_active'),false);
  assert.equal(await evaluate(displayed),baseline.displayed);
  const at = await timestamp();
  if (mode==='live') {
    assert.ok(at>baseline.sample_at && Date.now()-at<10000);
    console.log('PASS native background sampling advanced while the minimized dashboard display stayed unchanged');
    return;
  }
  assert.equal(at,baseline.sample_at);
  native('restore');
  for (let i=0;i<20;i++) {
    if (await timestamp()>at) {
      assert.match(native('state'),/^visible /);
      assert.equal(await data('window_active'),true);
      await waitFor(`${displayed} !== ${JSON.stringify(baseline.displayed)}`);
      console.log('PASS minimized samples and display stayed paused, then both resumed on native window restore');
      return;
    }
    await delay(250);
  }
  assert.fail('Foreground monitoring did not resume after restore');
}

async function verifyGameWriteRecovery(id) {
  const {DatabaseSync} = await import('node:sqlite');
  assert.ok(existsSync(fixturePath));
  const db = new DatabaseSync(fixturePath,{timeout:3000});
  const saved = () => db.prepare('SELECT payload FROM gaming_samples WHERE session_id=? ORDER BY id')
    .all(id).map(row=>JSON.parse(row.payload));
  const historyCount = () => db.prepare('SELECT count(*) AS n FROM performance_history').get().n;
  const status = "document.querySelector('[aria-label=会话写入状态]')?.innerText";
  let before, fullAt;
  try {
    db.exec("CREATE TRIGGER test_game_write_failure BEFORE INSERT ON gaming_samples BEGIN SELECT RAISE(ABORT,'game_write_fixture'); END");
    before = saved();
    assert.ok(before.length);
    const count = historyCount();
    await waitFor(`${status}?.includes('样本等待写入')`,15000);
    assert.match((await data('overview')).storageWarning,/游戏记录写入失败/);
    // Gaming stops polling when minimized. Verify the recorder independently,
    // then require the page to catch up when the native window is restored.
    const native = desktopProbe();
    assert.equal((await data('settings')).background,true);
    native('minimize');
    try {
      const deadline = Date.now() + 100000;
      while (await data('window_active') && Date.now() < deadline) await delay(100);
      assert.equal(native('window-state'),'minimized');
      assert.equal(await data('window_active'),false);
      let buffered = await data('game_state');
      assert.ok(buffered.pending > 0 && buffered.pending < 30);
      while (buffered.pending < 30 && Date.now() < deadline) {
        await delay(500);
        buffered = await data('game_state');
      }
      assert.equal(buffered.active,id);
      assert.equal(buffered.pending,30);
      assert.equal(await data('window_active'),false);
      fullAt = Date.now();
    } finally {
      native('restore');
    }
    await waitFor(`${status}?.includes('缓存已满')`,15000);
    assert.equal(await data('window_active'),true);
    console.log('PASS game buffer reached 30 in the background and the restored page showed the full buffer');
    await delay(4500);
    const full = await data('game_state');
    assert.equal(full.pending,30);
    assert.equal(full.buffer_limit,30);
    assert.deepEqual(full.latest,before.at(-1));
    assert.equal((await request('game_stop')).success,false);
    const value = {...await data('settings'),record_games:false};
    assert.equal((await request('save_settings',{value})).success,false);
    assert.equal((await data('settings')).record_games,true);
    assert.equal((await data('game_state')).active,id);
    assert.deepEqual(saved(),before);
    assert.ok(historyCount() >= count + 4);
  } finally {
    try { db.exec('DROP TRIGGER IF EXISTS test_game_write_failure'); } finally { db.close(); }
  }
  await waitFor(`${status}?.includes('正在记录会话') && !${status}?.includes('等待写入')`,15000);
  await waitFor("document.querySelector('.workspace').innerText.includes('曲线空白处无可显示的采样')",18000);
  const recovered = await data('game_state');
  assert.equal(recovered.pending,0);
  assert.equal((await data('overview')).storageWarning,null);
  const rows = (await data('game_sample_page',{id})).samples;
  assert.deepEqual(rows.slice(0,before.length),before);
  assert.ok(rows.every((row,i)=>!i || row.at>rows[i-1].at));
  const backlog = rows.slice(before.length).filter(row=>row.at<=fullAt);
  assert.equal(backlog.length,30);
  assert.deepEqual(rows.filter(row=>row.gap_before),[rows[before.length+30]]);
  assert.ok(rows[before.length+30].at>fullAt);
  console.log('PASS game write outage: 30 pending samples capped, performance history continued, stop and settings rolled back, exactly one ordered replay and visible chart gap');
}

async function verifyRecordingTarget(id, target, samples) {
  const state = await data('game_state');
  const session = (await data('games')).sessions.find(row=>row.id===id);
  assert.equal(state.active_name,target.name);
  assert.equal(state.active_pid,target.pid);
  assert.equal(state.recording_since,session.started);
  assert.equal(state.paused,false);
  const title = "document.querySelector('[aria-label=录制进程]')";
  const saved = "document.querySelector('[aria-label=最近保存的进程采样]')";
  await waitFor(`${title}?.innerText.includes(${JSON.stringify(target.name)}) && ${title}.innerText.includes('PID ${target.pid}') && !document.querySelector('select[aria-label=游戏进程]')`);
  await waitFor(`${saved}?.innerText.includes('进程 CPU') && ${saved}.innerText.includes('工作集') && !${saved}.innerText.includes('N/A')`);
  assert.equal(samples[0].process_cpu,null);
  assert.ok(samples.slice(1).every(row=>Number.isFinite(row.process_cpu) && row.process_cpu>=0 && row.process_cpu<=100));
  const latest = state.latest;
  assert.ok(latest.working_set>0 && Number.isSafeInteger(latest.working_set));
  const reference = Number(execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',
    `(Get-Process -Id ${Number(target.pid)} -ErrorAction Stop).WorkingSet64`],{encoding:'utf8'}).trim());
  assert.ok(reference>0 && Math.abs(latest.working_set-reference)<Math.max(8*1024*1024,reference*.3),
    `Game working set ${latest.working_set} differs from Windows ${reference}`);
  if (screenshot && screenshot!=='-') {
    const image = await rpc('Page.captureScreenshot',{format:'png'});
    writeFileSync(screenshot,Buffer.from(image.data,'base64'));
    const chart = "document.querySelector('[aria-label=游戏会话硬件时间序列]')";
    await waitFor(`${chart}?.querySelector('canvas')?.width > 0`);
    await evaluate(`${chart}.scrollIntoView({block:'center'})`);
    await delay(500);
    const graph = await rpc('Page.captureScreenshot',{format:'png'});
    writeFileSync(join(dirname(screenshot),'recording-curve.png'),Buffer.from(graph.data,'base64'));
  }
  console.log(`PASS recording target after navigation: ${target.name} PID ${target.pid}, CPU ${latest.process_cpu}%, working set ${latest.working_set} bytes, Windows ${reference} bytes`);
}

async function checkWorkingSetChart(samples, capture=false) {
  const valid = samples.filter(s=>s.working_set != null);
  const peak = valid.reduce((best,s)=>s.working_set>best.working_set ? s : best);
  const panel = "document.querySelector('.working-set')";
  const chart = "document.querySelector('[aria-label=进程内存工作集时间序列] canvas')";
  await waitFor(`${panel}?.querySelector('summary').innerText.includes('本页峰值 ${formatted(peak.working_set)}')`);
  assert.equal(await evaluate(`!!${chart}`),false);
  await evaluate(`${panel}.querySelector('summary').click()`);
  await waitFor(`${chart}?.width>0 && ${panel}.innerText.includes('有效读数 ${valid.length} / ${samples.length}')`);
  const when = await evaluate(`new Date(${peak.at}).toLocaleString('zh-CN',{hour12:false})`);
  assert.ok((await evaluate(`${panel}.innerText`)).includes(when));
  if (capture && screenshot && screenshot!=='-') {
    await evaluate(`${panel}.scrollIntoView({block:'center'})`);
    await delay(500);
    const image = await rpc('Page.captureScreenshot',{format:'png'});
    writeFileSync(join(dirname(screenshot),'working-set.png'),Buffer.from(image.data,'base64'));
  }
  await evaluate(`${panel}.querySelector('summary').click()`);
  await waitFor(`!${chart}`);
  console.log(`PASS working set chart: ${valid.length}/${samples.length} readings, peak ${peak.working_set} bytes at ${peak.at}, canvas released`);
}

async function verifyGamePause(id) {
  const config = await data('settings');
  const read = async () => (await data('game_sample_page',{id})).samples;
  const status = "document.querySelector('[aria-label=会话写入状态]')?.innerText";
  await data('save_settings',{value:{...config,paused:true}});
  let before;
  try {
    before = await read();
    assert.equal((await data('game_state')).paused,true);
    await waitFor(`${status}?.includes('已暂停监控') && !${status}.includes('正在记录会话')`);
    await delay(2500);
    assert.deepEqual(await read(),before);
  } finally {
    await data('save_settings',{value:config});
  }
  await waitFor(`${status}?.includes('正在记录会话')`);
  const deadline = Date.now()+12000;
  let resumed;
  do {
    resumed = (await read()).slice(before.length);
    if (resumed.length>=2) break;
    await delay(300);
  } while (Date.now()<deadline);
  assert.ok(resumed.length>=2);
  assert.equal(resumed[0].gap_before,true);
  assert.equal(resumed[0].process_cpu,null);
  if ('cpu_sensor' in before[0]) {
    assert.equal(resumed[0].cpu_sensor,null);
    assert.equal(resumed[0].sensor_at,null);
    for (const point of resumed) {
      if (point.cpu_sensor) assert.ok(point.cpu_sensor.at >= resumed[0].at);
      if (point.sensor_at) assert.ok(point.sensor_at >= resumed[0].at);
    }
    console.log('PASS CPU and GPU sensor results never cross the recording pause');
  }
  assert.ok(!resumed[1].gap_before && Number.isFinite(resumed[1].process_cpu));
  console.log('PASS monitoring pause froze game sampling, resume marked the gap and rebuilt the CPU baseline');
}

async function verifyGameFilter(process, title) {
  const [major,minor,patch] = (await data('overview')).host.version.split('.').map(Number);
  if (!(major>0 || minor>1 || (minor===1 && patch>=95))) return;
  const input = "document.querySelector('.game-filter input')";
  const picker = "document.querySelector('select[aria-label=游戏进程]')";
  const target = JSON.stringify(`${process.pid}:${process.started}`);
  const preview = "document.querySelector('[aria-label=待录制进程]')";
  const start = "document.querySelector('.game-picker .primary')";
  const filter = value => evaluate(`(() => {
    const input=${input};
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(value)});
    input.dispatchEvent(new Event('input',{bubbles:true}));
  })()`);
  const contains = `[...(${picker}?.options ?? [])].some(option=>option.value===${target})`;
  await waitFor(`${input} && ${contains}`);
  const count = await evaluate(`${picker}.options.length`);
  for (const text of [process.name.toUpperCase(),process.path,title,String(process.pid)].filter(Boolean)) {
    await filter(`  ${text}  `);
    await waitFor(contains);
    assert.equal(await evaluate(`${picker}.value`),'');
  }
  assert.equal(await evaluate(`${picker}.options.length`),2,'PID search should show only the placeholder and the exact process');
  await evaluate(`{const control=${picker}; control.value=${target}; control.dispatchEvent(new Event('change',{bubbles:true}));}`);
  await waitFor(`${preview}?.textContent.includes('PID ${process.pid}') && !${start}.disabled`);
  assert.ok((await evaluate(`${preview}.textContent`)).includes(process.path));
  await filter(randomUUID());
  await waitFor(`${picker}.disabled && ${picker}.options.length===1 && !${preview} && ${start}.disabled`);
  await button('清空搜索');
  await waitFor(`${picker}.options.length===${count} && ${picker}.value==='' && ${start}.disabled`);
  assert.equal((await data('game_state')).active,null);
  console.log('PASS game search, executable preview, no-match and cleared selection', title ? 'including launcher title' : 'for manual selection');
}

async function verifyRunHistory() {
  const {host} = await data('overview');
  const [major,minor,patch] = host.version.split('.').map(Number);
  if (!major && (minor < 1 || (minor === 1 && patch < 97))) return;
  const runs = await data('previous_runs');
  const expected = {
    'game-settings':[], 'game-interrupt':[true],
    'game-recover':[false,true], 'game-clean-exit':[true,false,true],
  }[scope];
  assert.deepEqual(runs.map(run=>run.finished!=null),expected);
  for (const run of runs) {
    assert.equal(run.version,host.version);
    assert.ok(run.pid>0 && run.observed>=run.started);
    assert.equal(run.exiting!=null,run.finished!=null);
    if (run.finished!=null) assert.ok(run.finished>=run.exiting);
    assert.deepEqual(Object.keys(run).sort(),['exiting','finished','observed','pid','sampling','started','version','window']);
  }
  if (scope!=='game-recover') return;
  assert.equal(runs[0].window,'visible');
  assert.equal(runs[0].sampling,true);
  await clickNav('设置');
  await waitFor("document.querySelector('#feedback-draft')");
  await button('查看运行记录');
  await waitFor("document.querySelectorAll('#previous-runs article').length === 2");
  const history = "document.querySelector('#previous-runs')";
  const messages = await evaluate(`[...${history}.querySelectorAll('article')].map(row=>row.innerText)`);
  assert.match(messages[0],/未记录退出/);
  assert.match(messages[1],/退出流程已完成/);
  assert.ok((await evaluate(`${history}.innerText`)).includes('写入失败'));
  assert.equal(await evaluate("document.querySelector('#feedback-draft').value"),'');
  await evaluate(`${history}.querySelector('article button').click()`);
  const draft = await evaluate("document.querySelector('#feedback-draft').value");
  assert.ok(draft.includes('PID '+runs[0].pid) && draft.includes('未记录退出') && draft.includes('正在采样'));
  assert.equal(await evaluate("document.querySelector('[aria-label=反馈文件路径]')"),null);
  console.log('PASS run history distinguishes forced exit, completed shutdown and current instance, feedback remains an unsaved draft');
}

async function verifyGameRestart() {
  await verifyRunHistory();
  const readConfig = () => data('settings');
  const sessions = () => data('games');
  const setting = "[...document.querySelectorAll('.settings-list label')].find(label=>label.innerText.startsWith('记录游戏会话'))?.querySelector('input')";
  const setRecording = async enabled => {
    await clickNav('设置');
    await waitFor(`(${setting})?.disabled === false`);
    assert.equal(await evaluate(`(${setting}).checked`), !enabled);
    await evaluate(`(${setting}).click()`);
    await waitFor(`(${setting})?.checked === ${enabled} && !(${setting}).disabled`);
    assert.equal((await readConfig()).record_games, enabled);
  };
  const start = async (verifySensors = false) => {
    const [major,minor,patch] = (await data('overview')).host.version.split('.').map(Number);
    const cpuSupported = major>0 || minor>1 || (minor===1 && patch>=89);
    let expectGpu = false;
    let expectTemperature = false;
    if (verifySensors) {
      const windows = await request('tool',{tool:'gpu',confirmed:false});
      if (windows.success) expectGpu = typeof JSON.parse(windows.data).peak?.Load === 'number';
      const nvidia = await request('tool',{tool:'nvidia',confirmed:false});
      if (nvidia.success) expectTemperature = nvidia.data.trim().split(/\r?\n/).some(row =>
        /^\d+$/.test(row.split(',').at(-5)?.trim() ?? ''));
    }
    const id = await data('game_start',{pid:Number(processPid)});
    assert.equal((await sessions()).active,id);
    for (let attempt=0; attempt<100; attempt++) {
      const session = (await sessions()).sessions.find(row=>row.id===id);
      const point = session?.samples.at(-1);
      if (point && (!verifySensors || (point.sensor_at && (!cpuSupported || point.cpu_sensor) && (!expectGpu || point.gpu_load != null) &&
        (!expectTemperature || point.gpu_temperature != null)))) {
        if (verifySensors) {
          if (cpuSupported) {
            const {at,status,hottest} = point.cpu_sensor;
            assert.ok(at <= point.at && point.at-at <= (hottest ? 15000 : 60000));
            if (status === 'ok') {
              assert.ok(hottest.cpu && hottest.name && hottest.celsius>0 && hottest.celsius<=150);
              assert.match(hottest.provider,/^(LibreHardwareMonitor|OpenHardwareMonitor)$/);
            } else {
              assert.match(status,/^(missing|empty|denied|error)$/);
              assert.equal(hottest,null);
            }
            console.log('PASS CPU temperature checkpoint',status,hottest?.celsius ?? 'unavailable');
          }
          assert.ok(point.sensor_at <= point.at && point.at - point.sensor_at <= 15000);
          assert.ok(point.gpu_load === null || (point.gpu_load >= 0 && point.gpu_load <= 100));
          assert.ok(point.gpu_temperature === null || (point.temperature_device && Number.isInteger(point.gpu_temperature)));
          console.log(`PASS session sensor checkpoint: GPU engine ${point.gpu_load ?? 'unavailable'}%, NVIDIA temperature ${point.gpu_temperature ?? 'unavailable'} °C`);
        }
        return id;
      }
      await delay(250);
    }
    assert.fail('No durable game sample with expected sensors appeared');
  };
  if (scope === 'game-settings') {
    assert.equal((await readConfig()).record_games, true);
    const process = (await data('processes')).find(entry=>entry.pid===Number(processPid));
    assert.ok(process?.path);
    const target = {pid:process.pid,started:process.started};
    assert.equal((await data('game_profile',target)).interval,10);
    assert.equal((await request('save_game_profile',{...target,profile:{interval:1,notifications:true,background_hint:true,power_hint:true}})).success,false);
    await clickNav('游戏优化');
    const select = "document.querySelector('select[aria-label=游戏进程]')";
    const identity = JSON.stringify(`${process.pid}:${process.started}`);
    await waitFor(`[...(${select}?.options ?? [])].some(option=>option.value===${identity})`);
    await verifyGameFilter(process);
    await evaluate(`{const control=${select}; control.value=${identity}; control.dispatchEvent(new Event('change',{bubbles:true}));}`);
    await waitFor("document.querySelector('select[aria-label=游戏采样频率]')");
    await evaluate("{const control=document.querySelector('select[aria-label=游戏采样频率]'); control.value='2'; control.dispatchEvent(new Event('change',{bubbles:true}));}");
    for (const label of ['资源通知','后台程序提示','电源模式提示']) {
      await evaluate(`[...document.querySelectorAll('.settings-list label')].find(item=>item.innerText.startsWith(${JSON.stringify(label)})).querySelector('input').click()`);
    }
    await button('保存游戏配置');
    await waitFor("document.querySelector('.workspace').innerText.includes('游戏配置已保存')");
    assert.deepEqual(await data('game_profile',target),{interval:2,notifications:true,background_hint:true,power_hint:true});
    const id = await start();
    const profileDeadline = Date.now() + 12000;
    let samples = [];
    while (samples.length<3 && Date.now()<profileDeadline) {
      samples = (await sessions()).sessions.find(row=>row.id===id).samples;
      if (samples.length<3) await delay(250);
    }
    assert.ok(samples.length>=3);
    assert.ok(samples[2].at-samples[0].at>=3900 && samples[2].at-samples[0].at<9000);
    await clickNav('总览');
    await clickNav('游戏优化');
    await waitFor("document.querySelector('.workspace').innerText.includes('Windows 当前电源计划') && document.querySelector('.workspace').innerText.includes('其他高占用进程') && document.querySelector('.workspace').innerText.includes('每 2 秒')");
    await waitFor("document.querySelector('.workspace pre')?.innerText.match(/[0-9a-f]{8}-[0-9a-f]{4}-/i)");
    console.log(`PASS profile UI, Windows power plan and independent recording cadence: ${samples[2].at-samples[0].at} ms across 2 intervals`);
    const state = await data('game_state');
    const [major,minor,patch] = (await data('overview')).host.version.split('.').map(Number);
    const checkTarget = major>0 || minor>1 || (minor===1 && patch>=86);
    if (checkTarget) await verifyRecordingTarget(id,process,samples);
    if ('buffer_limit' in state) await verifyGameWriteRecovery(id);
    if (checkTarget) await verifyGamePause(id);
    await setRecording(false);
    const stopped = await sessions();
    assert.equal(stopped.active,null);
    assert.ok(stopped.sessions.some(row=>row.id===id && row.ended && row.samples.length));
    if (major>0 || minor>1 || (minor===1 && patch>=92)) {
      await clickNav('游戏优化');
      await waitFor("document.querySelector('.workspace tbody .table-link')");
      await evaluate("document.querySelector('.workspace tbody .table-link').click()");
      await checkWorkingSetChart(stopped.sessions.find(row=>row.id===id).samples,true);
    }
    const refused = await request('game_start',{pid:Number(processPid)});
    assert.equal(refused.success,false);
    assert.match(refused.error.message,/开启游戏会话记录/);
    await clickNav('游戏优化');
    await waitFor("document.querySelector('.workspace').innerText.includes('游戏会话记录已关闭')");
    assert.equal((await sessions()).sessions.length,1);
    console.log('PASS disabling game records ends and preserves the current session, blocks new records in IPC and UI');
  } else if (scope === 'game-interrupt') {
    assert.equal((await readConfig()).record_games,false);
    const completed = (await sessions()).sessions[0];
    assert.ok(completed?.ended);
    if ('buffer_limit' in await data('game_state')) {
      const tracksProcess = 'process_cpu' in completed.samples[0];
      assert.equal(completed.samples.filter(row=>row.gap_before).length,tracksProcess ? 2 : 1);
      const exported = JSON.parse(readFileSync(await data('export_history'),'utf8'));
      assert.deepEqual(exported.gaming_sessions.find(game=>game.id===completed.id).samples,completed.samples);
      console.log('PASS recovered game samples and sampling gap survived restart and full export');
    }
    await setRecording(true);
    await start(true);
    assert.deepEqual((await sessions()).profile,{interval:2,notifications:true,background_hint:true,power_hint:true});
    console.log('PASS restarted app retained disabled setting and history; re-enabled capture checkpointed new samples');
  } else if (scope === 'game-recover') {
    assert.equal((await readConfig()).record_games,true);
    const recovered = await sessions();
    assert.equal(recovered.active,null);
    assert.equal(recovered.sessions.length,2);
    assert.equal(recovered.sessions[0].ended,null);
    assert.ok(recovered.sessions.every(row=>row.samples.length));
    assert.ok(recovered.sessions[1].ended);
    await clickNav('游戏优化');
    await waitFor("document.querySelector('.workspace').innerText.includes('记录中断')");
    await evaluate("document.querySelector('.workspace tbody .table-link').click()");
    await waitFor("document.querySelector('[aria-label=游戏会话硬件时间序列] canvas')?.width > 0 && document.querySelector('.workspace').innerText.includes('传感器读取时间')");
    const sampled = recovered.sessions[0].samples.at(-1);
    if (sampled.cpu_sensor) {
      const {at,hottest} = sampled.cpu_sensor;
      const cpuLabel = "document.querySelector('[aria-label=\"会话 CPU 温度\"]')?.innerText";
      await waitFor(`${cpuLabel}?.includes(${JSON.stringify(await evaluate(`new Date(${at}).toLocaleString('zh-CN',{hour12:false})`))})`);
      const text = await evaluate(cpuLabel);
      if (hottest) assert.ok(text.includes(hottest.celsius.toFixed(1)+' °C') && text.includes(hottest.name));
      else assert.ok(!text.includes('°C'));
      console.log('PASS recovered CPU sensor status and original query time',sampled.cpu_sensor.status);
    }
    assert.ok(sampled.sensor_at);
    if (sampled.gpu_temperature != null) {
      await waitFor(`document.querySelector('.workspace').innerText.includes(${JSON.stringify(`GPU 温度 ${sampled.gpu_temperature} °C`)})`);
    }
    console.log('PASS forced interruption left a readable last checkpoint and prior completed history');
    await start();
  } else {
    const restored = await sessions();
    const [major,minor,patch] = (await data('overview')).host.version.split('.').map(Number);
    const workingSetChart = major>0 || minor>1 || (minor===1 && patch>=92);
    assert.equal(restored.active,null);
    assert.equal(restored.sessions.length,3);
    assert.ok(restored.sessions[0].ended && restored.sessions[0].samples.length);
    console.log('PASS normal application exit finished the active recording');
    const {DatabaseSync} = await import('node:sqlite');
    const db = new DatabaseSync(fixturePath,{timeout:3000});
    try {
      const add = db.prepare('INSERT INTO gaming_sessions(started,ended,process,samples) VALUES(?,?,?,?)');
      for (let index=1; index<=52; index++) {
        add.run(1000,2000,`Paging fixture ${index}`,JSON.stringify([{at:1000,cpu:5,memory:6,gpu_temperature:50+index}]));
      }
    } finally { db.close(); }
    const newer = await data('game_catalog',{});
    assert.equal(newer.sessions.length,20);
    assert.ok(newer.sessions.every(row=>row.sample_count===1 && !Object.hasOwn(row,'samples')));
    const middle = await data('game_catalog',{before:newer.next});
    const older = await data('game_catalog',{before:middle.next});
    assert.equal(middle.sessions.length,20);
    assert.equal(older.sessions.length,15);
    assert.equal(older.next,null);
    assert.equal(new Set([...newer.sessions,...middle.sessions,...older.sessions].map(row=>row.id)).size,55);
    assert.deepEqual(await data('game_samples',{id:restored.sessions[0].id}),restored.sessions[0].samples);
    await clickNav('游戏优化');
    await waitFor("document.querySelector('.workspace tbody button')?.textContent==='Paging fixture 52'");
    await evaluate("document.querySelector('[aria-label=会话历史下一页]').click()");
    await waitFor("document.querySelector('.workspace tbody button')?.textContent==='Paging fixture 32'");
    await evaluate("document.querySelector('[aria-label=会话历史下一页]').click()");
    await waitFor("document.querySelector('.workspace tbody button')?.textContent==='Paging fixture 12'");
    await button('Paging fixture 2');
    await waitFor("document.querySelector('.workspace').innerText.includes('GPU 温度 52 °C')");
    await button('Paging fixture 1');
    if (workingSetChart) await waitFor("document.querySelector('.workspace').innerText.includes('本页暂无进程内存工作集读数。') && !document.querySelector('.working-set')");
    await waitFor("document.querySelector('.workspace').innerText.includes('GPU 温度 51 °C') && !document.querySelector('.workspace').innerText.includes('GPU 温度 52 °C')");
    await evaluate("document.querySelector('[aria-label=会话历史上一页]').click()");
    await waitFor("document.querySelector('.workspace tbody button')?.textContent==='Paging fixture 32' && !document.querySelector('[aria-label=游戏会话硬件时间序列]')");
    console.log('PASS game catalog paged 55 sessions, isolated selected details and preserved the real recordings');
    const longDb = new DatabaseSync(fixturePath,{timeout:3000});
    let longId;
    try {
      longDb.exec('BEGIN IMMEDIATE');
      longId = Number(longDb.prepare('INSERT INTO gaming_sessions(started,ended,process) VALUES(?,?,?)').run(1000,2170000,'Long recording fixture').lastInsertRowid);
      const add = longDb.prepare('INSERT INTO gaming_samples(session_id,payload) VALUES(?,?)');
      for (let index=1; index<=2163; index++) {
        const thermal = index === 2163 ? {cpu_sensor:{at:2162500,status:'ok',hottest:{
          provider:'OpenHardwareMonitor',cpu:'cpu/0',name:'Fixture Package',celsius:64.5
        }}} : {};
        const working_set = index===2 ? null : index===1 ? 0 : index===3 ? 8*1024**2 : index%5*1024**3;
        add.run(longId,JSON.stringify({at:index*1000,cpu:5,memory:6,working_set,gpu_temperature:index===3 ? 47 : index===2163 ? 88 : 55,...thermal}));
      }
      longDb.exec('COMMIT');
    } finally { longDb.close(); }
    const current = await data('game_sample_page',{id:longId});
    assert.equal(current.samples.length,2160);
    assert.equal(current.samples[0].at,4000);
    const early = await data('game_sample_page',{id:longId,before:current.next});
    assert.deepEqual(early.samples.map(point=>point.at),[1000,2000,3000]);
    assert.equal(early.next,null);
    await clickNav('总览');
    await clickNav('游戏优化');
    await waitFor("document.querySelector('.workspace tbody button')?.textContent==='Long recording fixture'");
    await button('Long recording fixture');
    await waitFor("document.querySelector('.workspace').innerText.includes('GPU 温度 88 °C')");
    const thermal = "document.querySelector('[aria-label=\"会话 CPU 温度\"]')";
    if ('cpu_sensor' in restored.sessions[0].samples[0]) {
      await waitFor(`${thermal}?.innerText.includes('64.5 °C · cpu/0 · Fixture Package · OpenHardwareMonitor')`);
      console.log('PASS named CPU temperature fixture in paged history');
    }
    if (workingSetChart) await checkWorkingSetChart(current.samples);
    await button('较早采样');
    await waitFor("document.querySelector('.workspace').innerText.includes('GPU 温度 47 °C')");
    assert.equal(await evaluate(`!!${thermal}`),false);
    if (workingSetChart) await checkWorkingSetChart(early.samples);
    await button('较新采样');
    await waitFor("document.querySelector('.workspace').innerText.includes('GPU 温度 88 °C')");
    console.log('PASS 2163-sample native game history preserved the first three samples and paged the chart in both directions');
  }
}

async function supportsCatalogLabels() {
  const [major,minor,patch] = (await data('overview')).host.version.split('.').map(Number);
  return major>0 || minor>1 || (minor===1 && patch>=102);
}

async function verifyCatalogLabel(expected) {
  const latest = (await data('games')).sessions[0];
  assert.ok(latest.ended);
  assert.deepEqual(latest.catalog_game,expected);
  const page = await data('game_catalog');
  const session = page.sessions.find(s => s.id === latest.id);
  assert.deepEqual(session.catalog_game,expected);
  const file = await data('export_history');
  const saved = JSON.parse(readFileSync(file,'utf8')).gaming_sessions.find(s => s.id === latest.id);
  assert.deepEqual(saved.catalog_game,expected ?? undefined);
  assert.equal(saved.process,latest.process);
  await waitFor(`document.querySelector('.workspace tbody .table-link')?.textContent===${JSON.stringify(expected?.title ?? latest.process)}`);
  console.log(expected
    ? 'PASS game title, source, application ID and original process in history and export'
    : 'PASS manual recording retained its executable without an inferred game label');
}

async function verifySteamDetection() {
  const {processes,steam} = await data('game_processes');
  const live = processes.find(process=>process.pid===Number(processPid));
  assert.ok(live?.path, `Windows did not return the live Steam process path (PID present=${!!live}, catalog=${steam.catalog_read}, installations=${steam.installations})`);
  assert.ok(steam.catalog_read && steam.installations > 0, JSON.stringify(steam));
  const match = steam.matches.find(process=>process.pid===live.pid);
  const expectMatch = scope === 'steam-detection';
  if (expectMatch) {
    assert.equal(match?.app_id, Number(memoryBytes), JSON.stringify(steam));
    assert.equal(match.started, live.started);
    assert.ok(match.title);
  } else {
    assert.equal(match,undefined);
  }
  assert.equal((await request('game_start',{pid:live.pid,started:live.started+1})).success,false);
  await clickNav('游戏优化');
  const select = "document.querySelector('select[aria-label=游戏进程]')";
  const identity = JSON.stringify(`${live.pid}:${live.started}`);
  const group = expectMatch ? 'Steam 安装目录匹配' : '手动选择进程';
  await waitFor(`[...(${select}?.querySelector('optgroup[label="${group}"]')?.children ?? [])].some(option=>option.value===${identity})`);
  await waitFor(`document.querySelector('.workspace').innerText.includes('已读取 ${steam.installations} 项 Steam 安装记录')`);
  await waitFor(`${select}?.querySelector('optgroup[label="手动选择进程"]')?.children.length > 0`);
  await evaluate(`{const select=${select}; select.value=${identity}; select.dispatchEvent(new Event('change',{bubbles:true}));}`);
  await button('开始记录');
  await waitFor("document.querySelector('.workspace').innerText.includes('正在记录会话')");
  const started = await data('games');
  assert.equal(started.sessions[0].process,live.name);
  const expected = match ? {platform:'Steam',title:match.title,app_id:String(match.app_id)} : null;
  const checkLabels = await supportsCatalogLabels();
  if (checkLabels) assert.deepEqual((await data('game_state')).catalog_game,expected);
  await button('结束记录');
  await waitFor("!document.querySelector('.workspace').innerText.includes('正在记录会话')");
  assert.ok((await data('games')).sessions[0].ended);
  if (checkLabels) await verifyCatalogLabel(expected);
  console.log(`PASS ${expectMatch ? `Steam match ${match.title}, app ${match.app_id}` : 'Steam library and manual selection'}: ${steam.installations} manifests, stale identity rejected and UI session closed`);
}

async function verifyEpicPreviewCatalog() {
  const {processes,epic,steam,low_integrity:limited} = await data('game_processes');
  assert.equal(epic.catalog_read,true,'Epic Preview catalog unreadable');
  assert.equal(epic.installations,Number(memoryBytes),'Unexpected Epic Preview installation count');
  assert.equal(typeof limited,'boolean');
  // The selector lists a process matched by both launchers in the Steam group only.
  const identity = item => `${item.pid}:${item.started}`;
  const steamIds = new Set(steam.matches.map(identity));
  const expected = epic.matches.map(identity).filter(id=>!steamIds.has(id)).sort();
  await clickNav('游戏优化');
  await waitFor(`document.querySelector('.workspace').innerText.includes('已读取 ${epic.installations} 项 Epic 安装记录，匹配 ${expected.length} 个运行进程')`);
  const notice = "document.querySelector('.workspace [aria-label=进程读取受限]')";
  assert.equal(await evaluate(`Boolean(${notice})`),limited);
  const group = label => `document.querySelector('select[aria-label=游戏进程] optgroup[label="${label}"]')`;
  const options = await evaluate(`Array.from(${group('Epic 清单匹配')}?.children ?? [],option=>option.value).sort()`);
  assert.deepEqual(options,expected);
  console.log(`PASS Epic Preview catalog: ${epic.installations} installations, ${options.length} visible matches, low integrity=${limited}`);
  if (!Number(processPid)) {
    console.log('LIMIT no live game PID supplied, game identity not verified');
    return;
  }
  const game = processes.find(p=>p.pid===Number(processPid));
  assert.ok(game?.path,`Expected process unreadable (present=${!!game}, low integrity=${limited})`);
  const match = epic.matches.find(m=>m.pid===game.pid && m.started===game.started);
  assert.ok(match?.title && match.app_id,'Expected running game was not matched');
  const label = steamIds.has(identity(game)) ? 'Steam 安装目录匹配' : 'Epic 清单匹配';
  assert.ok(await evaluate(`Array.from(${group(label)}?.children ?? [],option=>option.value).includes(${JSON.stringify(identity(game))})`));
  console.log('PASS requested Epic game identity in the running process list and the game selector');
}

async function verifyEpicDetection() {
  const {processes,epic,low_integrity:lowIntegrity} = await data('game_processes');
  assert.equal(typeof lowIntegrity, 'boolean');
  const game = processes.find(process=>process.pid===Number(processPid));
  const helper = processes.find(process=>process.pid===Number(memoryBytes));
  assert.ok(game?.path && helper?.path);
  assert.equal(dirname(game.path),dirname(helper.path));
  const preview = scope === 'epic-preview-detection';
  const title = preview ? 'Epic Fixture' : 'Epic Verification Game';
  assert.ok(epic.catalog_read && epic.installations >= 1);
  if (preview) assert.equal(epic.installations, 1);
  assert.deepEqual(epic.matches.find(candidate=>candidate.pid===game.pid),
    {pid:game.pid,started:game.started,title,app_id:'CyberGameFixture'});
  assert.ok(!epic.matches.some(candidate=>candidate.pid===helper.pid));
  await clickNav('游戏优化');
  const visibilityNotice = "document.querySelector('.workspace [role=status][aria-label=进程读取受限]')";
  const select = "document.querySelector('select[aria-label=游戏进程]')";
  const gameId = JSON.stringify(`${game.pid}:${game.started}`);
  const helperId = JSON.stringify(`${helper.pid}:${helper.started}`);
  await waitFor(`[...(${select}?.querySelector('optgroup[label="Epic 清单匹配"]')?.children ?? [])].some(option=>option.value===${gameId})`);
  await waitFor(`[...(${select}?.querySelector('optgroup[label="手动选择进程"]')?.children ?? [])].some(option=>option.value===${helperId})`);
  await verifyGameFilter(game,title);
  assert.equal(await evaluate(`Boolean(${visibilityNotice})`),lowIntegrity);
  await evaluate(`{const select=${select}; select.value=${gameId}; select.dispatchEvent(new Event('change',{bubbles:true}));}`);
  await button('开始记录');
  await waitFor("document.querySelector('.workspace').innerText.includes('正在记录会话')");
  assert.equal((await data('games')).active_pid,game.pid);
  const expected = {platform:'Epic',title,app_id:'CyberGameFixture'};
  const checkLabels = await supportsCatalogLabels();
  if (checkLabels) assert.deepEqual((await data('game_state')).catalog_game,expected);
  await button('结束记录');
  await waitFor("!document.querySelector('.workspace').innerText.includes('正在记录会话')");
  assert.ok((await data('games')).sessions[0].ended);
  if (checkLabels) await verifyCatalogLabel(expected);
  console.log(preview
    ? 'PASS Epic Preview catalog matched the exact executable, a removed sibling stayed manual, and the UI saved the session'
    : 'PASS Epic legacy catalog matched the exact executable, sibling stayed manual, and the UI saved the session');
}

async function verifyVolumeInventory() {
  // Includes ready USB drives. Ignore empty readers, optical media and network shares.
  const native = JSON.parse(execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',
    "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.Encoding]::UTF8; " +
    "ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_LogicalDisk | Where-Object {$_.DriveType -in 2,3 -and $_.Size -gt 0} | Select-Object DeviceID,FileSystem,Size)"
  ],{encoding:'utf8',windowsHide:true}));
  assert.ok(native.length,'Expected at least the Windows system volume');
  await clickNav('硬件监控');
  const table = "[...document.querySelectorAll('.workspace section')].find(s=>s.querySelector('h2')?.textContent==='磁盘卷')";
  await waitFor(`(${table})?.querySelector('tbody tr')`);
  const {sample,notices} = await data('overview');
  const mounts = sample.volumes.map(v=>v.mount.toUpperCase());
  assert.equal(new Set(mounts).size,mounts.length,'Duplicate mount in native sampling');
  const warnings = sample.volumes.filter(v=>v.total>0 && v.free/v.total<0.1).map(v=>v.mount);
  assert.deepEqual(notices.disk,warnings);
  for (const drive of native) {
    const volume = sample.volumes[mounts.indexOf(drive.DeviceID.toUpperCase()+'\\')];
    assert.ok(volume,`Missing ready ${drive.FileSystem} volume ${drive.DeviceID}`);
    assert.equal(volume.total,drive.Size,drive.DeviceID);
    assert.ok(volume.free>=0 && volume.free<=volume.total);
    const fields = [volume.mount,volume.name||'N/A',volume.kind==='Unknown(-1)'?'N/A':volume.kind];
    await waitFor(`[...(${table}).querySelectorAll('tbody tr')].some(row=>${JSON.stringify(fields)}.every((v,i)=>row.cells[i]?.textContent===v))`);
  }
  await evaluate("document.querySelector('button[aria-label=通知]').click()");
  const displayed = "[...document.querySelectorAll('.notifications p')].map(p=>p.textContent).filter(s=>s.endsWith(' 的剩余空间低于 10%。'))";
  const expected = warnings.map(mount=>mount+' 的剩余空间低于 10%。');
  await waitFor(`document.querySelector('.notifications') && JSON.stringify(${displayed})===${JSON.stringify(JSON.stringify(expected))}`);
  await evaluate("document.querySelector('button[aria-label=关闭通知]').click()");
  await waitFor("!document.querySelector('.notifications')");
  console.log('PASS Windows volume inventory, hardware rows and visible low-space alerts',
    native.map(d=>d.DeviceID+' '+d.FileSystem).join(', '),warnings.length);
}

async function verifyNotifications() {
  const disk = '低磁盘空间提醒', resource = '高资源占用提醒', thermal = 'GPU 高温提醒';
  const settings = () => data('settings');
  const check = label => `[...document.querySelectorAll('.settings-list label')].find(item=>item.innerText.startsWith(${JSON.stringify(label)}))?.querySelector('input')`;
  const setOption = async (label, expected) => {
    const control = check(label);
    await waitFor(`(${control})?.disabled === false`);
    assert.notEqual(await evaluate(`(${control}).checked`),expected);
    await evaluate(`(${control}).click()`);
    await waitFor(`(${control})?.checked === ${expected} && !(${control}).disabled`);
  };
  const phaseOne = scope === 'notifications-settings';
  const initial = await settings();
  assert.equal(initial.notify_disk,phaseOne);
  assert.equal(initial.notify_resources,!phaseOne);
  assert.equal(initial.notify_temperature,!phaseOne);
  assert.equal((await data('games')).active,null);
  if (phaseOne) await verifyVolumeInventory();
  await clickNav('设置');
  if (phaseOne) {
    await setOption(disk,false);
    await setOption(resource,true);
    await setOption(thermal,true);
  }
  const configured = await settings();
  assert.equal(configured.notify_disk,false);
  assert.equal(configured.notify_resources,true);
  assert.equal(configured.notify_temperature,true);
  const driver = await request('tool',{tool:'nvidia',confirmed:false});
  const hasTemperature = driver.success && driver.data.trim().split(/\r?\n/).some(row =>
    /^\d+$/.test(row.split(',').at(-5)?.trim() ?? ''));
  let current;
  for (let attempt=0; attempt<60; attempt++) {
    current = await data('overview');
    if (current.sample && (!hasTemperature || current.notices.temperature)) break;
    await delay(250);
  }
  assert.ok(current.sample);
  assert.deepEqual(current.notices.disk,current.sample.volumes.filter(volume=>volume.total && volume.free/volume.total<.10).map(volume=>volume.mount));
  if (hasTemperature) {
    const point = current.notices.temperature;
    assert.ok(point?.device && Number.isInteger(point.degrees));
    assert.ok(point.at <= current.sample.at && current.sample.at-point.at<=15000);
    await waitFor(`document.querySelector('.workspace').innerText.includes('当前 ${point.degrees} °C')`);
    console.log(`PASS idle desktop thermal sensor ${point.degrees} °C from the NVIDIA driver`);
  } else {
    assert.equal(current.notices.temperature,null);
    await waitFor("document.querySelector('.workspace').innerText.includes('当前没有可用温度读数')");
  }
  await evaluate("document.querySelector('button[aria-label=通知]').click()");
  await waitFor("document.querySelector('.notifications')?.innerText.includes('本机通知')");
  assert.equal(await evaluate("document.querySelector('.notifications').innerText.includes('剩余空间低于')"),false);
  if (!phaseOne) {
    await setOption(thermal,false);
    for (let attempt=0; attempt<25; attempt++) {
      if (!(await data('overview')).notices.temperature) break;
      await delay(250);
    }
    assert.equal((await data('overview')).notices.temperature,null);
  }
  console.log(`PASS notification settings ${phaseOne ? 'saved' : 'restored on restart and temperature disabled'}`);
}

async function verifyPerformanceRetention() {
  const {DatabaseSync} = await import('node:sqlite');
  const db = new DatabaseSync(fixturePath,{timeout:3000});
  const expired = Date.now()-15*86_400_000;
  const recent = expired + 12*86_400_000;
  try {
    const add = db.prepare('INSERT INTO performance_history(at,cpu,memory) VALUES(?,?,?)');
    add.run(expired,21,35);
    add.run(recent,22,36);
    db.prepare("INSERT INTO gaming_sessions(started,ended,process,samples) VALUES(?,?,?,?)")
      .run(expired,expired+1000,'retention-fixture.exe',JSON.stringify([{at:expired,cpu:21,memory:35}]));
  } finally { db.close(); }
  const settings = await data('settings');
  assert.equal(settings.retention,30);
  const value = {...settings,retention:7};
  for (const approval of [{},{confirmed_audit_retention:true},{confirmed_performance_retention:[14,7]}]) {
    assert.equal((await request('save_settings',{value,...approval})).success,false);
  }
  const select = "document.querySelector('select[aria-label=历史保存]')";
  const choose = async () => {
    await waitFor(`${select}?.value==='30' && !${select}.disabled`);
    await evaluate(`{const s=${select};s.value='7';s.dispatchEvent(new Event('change',{bubbles:true}));}`);
    await waitFor("document.querySelector('[role=alertdialog]')?.innerText.includes('从 30 天改为 7 天')");
  };
  await choose();
  await evaluate("document.querySelector('[role=alertdialog] button').click()");
  await waitFor("!document.querySelector('[role=alertdialog]')");
  assert.equal((await data('settings')).retention,30);
  const backup = JSON.parse(readFileSync(await data('export_history'),'utf8'));
  assert.ok(backup.performance.some(row=>row.at===expired));
  await choose();
  await evaluate("[...document.querySelectorAll('[role=alertdialog] button')].find(b=>b.textContent==='确认缩短').click()");
  await waitFor(`${select}?.value==='7' && !${select}.disabled`);
  const after = JSON.parse(readFileSync(await data('export_history'),'utf8'));
  assert.ok(!after.performance.some(row=>row.at===expired));
  assert.ok(after.performance.some(row=>row.at===recent));
  assert.deepEqual(after.gaming_sessions,backup.gaming_sessions);
  assert.ok(after.gaming_sessions.some(game=>game.process==='retention-fixture.exe' && game.samples[0].at===expired));
  assert.ok(after.operations.some(row=>row.action==='调整性能历史保留期' && row.detail.includes('1 条样本')));
  console.log('PASS performance retention rejected stale approval, cancellation preserved export, confirmed deletion kept recent data and game history');
}

async function verifyPausedDiagnosis() {
  const {host} = await data('overview');
  const [major,minor,patch] = host.version.split('.').map(Number);
  if (!(major>0 || minor>1 || (minor===1 && patch>=87))) return;
  const settings = await data('settings');
  await waitFor("document.querySelector('[aria-label=暂停监控]')");
  await evaluate("document.querySelector('[aria-label=暂停监控]').click()");
  try {
    await waitFor("document.querySelector('.live').textContent.includes('已暂停')");
    await delay(1000);
    const paused = (await data('overview')).sample?.at;
    const before = Date.now();
    await clickNav('性能诊断');
    await waitFor("document.querySelector('.workspace .primary')?.textContent.trim()==='开始检测'");
    await evaluate("document.querySelector('.workspace .primary').click()");
    await waitFor("document.querySelector('[aria-label=检测时的容量]')",30000);
    const {report} = (await data('history')).diagnostics[0];
    const {physical,commit,disk,at} = report.capacity;
    assert.ok(at >= before && at <= Date.now() && (!paused || at > paused));
    assert.equal((await data('overview')).sample?.at,paused);
    assert.equal((await data('settings')).paused,true);
    assert.equal(report.findings.find(item=>item.name==='CPU').score,null);
    const free = physical.total - physical.used;
    const nativeFree = freemem();
    assert.equal(physical.total,totalmem());
    assert.ok(Math.abs(free-nativeFree)<2*1024**3);
    assert.ok(commit.total>0 && commit.used>0);
    const volume = statfsSync(host.system_drive+'\\');
    assert.equal(disk.total,volume.blocks*volume.bsize);
    assert.ok(Math.abs(disk.total-disk.used-volume.bavail*volume.bsize)<1024**3);
    const pressure = Math.max(physical.used*100/physical.total,commit.used*100/commit.total);
    assert.equal(report.findings.find(item=>item.name==='内存').score,pressure>=95 ? 45 : pressure>=85 ? 70 : 100);
    await evaluate("document.querySelector('.score-method summary').click()");
    await waitFor("document.querySelector('.score-method[open]')?.innerText.includes('未知项不参与计算')");
    if (screenshot && screenshot !== '-') {
      const chart = await rpc('Page.captureScreenshot',{format:'png'});
      writeFileSync(join(dirname(screenshot),'paused-diagnosis.png'),Buffer.from(chart.data,'base64'));
    }
    console.log(`PASS manual diagnosis during pause: frozen=${paused}, measured=${at}, memory free=${free} vs ${nativeFree}, disk free=${disk.total-disk.used} vs ${volume.bavail*volume.bsize}, CPU unknown`);
  } finally {
    await data('save_settings',{value:settings});
    await evaluate('location.reload()').catch(()=>{});
    await waitFor("document.querySelector('[aria-label=暂停监控]')");
  }
}

async function verifyAuditRetention() {
  const [major,minor,patch] = (await data('overview')).host.version.split('.').map(Number);
  const checkPerformance = major>0 || minor>1 || (minor===1 && patch>=84);
  const history = async () => (await data('history')).operations;
  const labels = async () => new Set((await history()).map(item=>item.action));
  const query = "document.querySelector('select[aria-label=操作日志保留期]')";
  if (scope === 'audit-settings') {
    await verifyPausedDiagnosis();
    const {DatabaseSync} = await import('node:sqlite');
    assert.ok(existsSync(fixturePath));
    const original = await data('settings');
    assert.equal(original.audit_retention,0);
    const seed = (label, days, status) => {
      const db = new DatabaseSync(fixturePath,{timeout:3000});
      try {
        db.prepare('INSERT INTO optimization_logs(at,action,target,status,detail) VALUES(?,?,?,?,?)')
          .run(Date.now()-days*86_400_000,label,'verification fixture',status,'');
      } finally { db.close(); }
    };
    seed('retention expired success',60,'成功');
    seed('retention expired failure',55,'失败');
    seed('retention pending',60,'待核对');
    seed('retention recent',5,'成功');
    const attempted = await request('save_settings',{value:{...original,audit_retention:30}});
    assert.equal(attempted.success,false);
    assert.equal((await data('settings')).audit_retention,0);
    assert.ok((await labels()).has('retention expired success'));
    await clickNav('设置');
    await waitFor(`${query}?.value === '0'`);
    await evaluate(`{const select=${query}; select.value='30'; select.dispatchEvent(new Event('change',{bubbles:true}));}`);
    await button('应用保留期');
    await waitFor("document.querySelector('[role=alertdialog]')?.innerText.includes('永久清除')");
    await evaluate("[...document.querySelectorAll('[role=alertdialog] button')].find(b=>b.textContent==='取消').click()");
    assert.equal((await data('settings')).audit_retention,0);
    assert.ok((await labels()).has('retention expired failure'));
    await button('应用保留期');
    await waitFor("document.querySelector('[role=alertdialog]')");
    await evaluate("[...document.querySelectorAll('[role=alertdialog] button')].find(b=>b.textContent==='确认执行').click()");
    for (let attempt=0; attempt<20; attempt++) {
      if ((await data('settings')).audit_retention===30) break;
      await delay(250);
    }
    assert.equal((await data('settings')).audit_retention,30);
    let current = await labels();
    assert.ok(!current.has('retention expired success') && !current.has('retention expired failure'));
    assert.ok(current.has('retention pending') && current.has('retention recent'));
    assert.ok((await history()).some(row=>row.action==='调整操作日志保留期' && row.detail.includes('2 条')));
    if (checkPerformance) await verifyPerformanceRetention();
    await delay(2000);
    seed('retention expire at restart',65,'跳过');
    assert.ok((await labels()).has('retention expire at restart'));
    console.log('PASS audit confirmation, completed and pending data boundaries, and adjustment log');
  } else {
    assert.equal((await data('settings')).audit_retention,30);
    if (checkPerformance) {
      assert.equal((await data('settings')).retention,7);
      const restored = JSON.parse(readFileSync(await data('export_history'),'utf8'));
      assert.ok(restored.gaming_sessions.some(game=>game.process==='retention-fixture.exe' && game.samples.length===1));
      assert.ok(restored.performance.every(row=>row.at>Date.now()-8*86_400_000));
      console.log('PASS performance policy and separate game history survived restart');
    }
    let current;
    for (let attempt=0; attempt<20; attempt++) {
      current = await labels();
      if (!current.has('retention expire at restart')) break;
      await delay(250);
    }
    assert.ok(!current.has('retention expire at restart'));
    assert.ok(current.has('retention pending') && current.has('retention recent'));
    console.log('PASS audit retention persisted and removed newly expired records on restart');
  }
}

async function verifyInstallerData() {
  const {host} = await data('overview');
  assert.equal(host.version,memoryBytes);
  const settings = await data('settings');
  if (scope === 'installer-data-before' || scope === 'installer-data-upgrade-before') {
    const retention = 'audit_retention' in settings ? {audit_retention:90} : {};
    const theme = settings.theme === 'dark' ? 'light' : 'dark';
    const saved = await data('save_settings',{value:{...settings,...retention,theme,interval:2000},confirmed_audit_retention:true});
    assert.equal(saved.theme,theme);
    assert.equal(saved.interval,2000);
    await data('diagnostics');
    const history = await data('history');
    const savedReport = history.diagnostics[0];
    assert.ok(savedReport?.at && savedReport.report.findings.length);
    const operation = history.operations.find(entry=>entry.action==='调整操作日志保留期');
    if ('audit_retention' in settings) assert.ok(operation);
    let game;
    if (scope === 'installer-data-upgrade-before') {
      const pid = Number(processPid);
      assert.ok(Number.isSafeInteger(pid) && pid>0 && saved.record_games);
      const id = await data('game_start',{pid});
      const deadline = Date.now()+Math.max(defaultWaitMs,30000);
      while (Date.now()<deadline) {
        if ((await data('games')).sessions.find(row=>row.id===id)?.samples.length >= 2) break;
        await delay(500);
      }
      await data('game_stop');
      game = (await data('games')).sessions.find(row=>row.id===id);
      assert.ok(game?.ended && game.samples.length >= 2 && game.samples[0].at < game.samples[1].at,
        'Expected a finished recording with at least two ordered samples');
      console.log(`PASS recorded ${game.samples.length} sample(s) for the previous CyberGame process`);
    }
    writeFileSync(fixturePath,JSON.stringify({settings:saved,report:savedReport,operation,game}),{flag:'wx'});
    console.log(`PASS CyberGame ${host.version} saved non-default settings and a real Windows diagnostic report`);
    return;
  }
  const original = JSON.parse(readFileSync(fixturePath,'utf8'));
  // The installed target may itself be a historical release. Require picker
  // defaults when upgrading to 0.1.107+, and retain every previously saved field.
  const [major,minor,patch] = host.version.split('.').map(Number);
  const hasPicker = major>0 || minor>1 || (minor===1 && patch>=107);
  const expectedSettings = {...original.settings};
  if (hasPicker && !('appearance' in expectedSettings)) {
    expectedSettings.appearance = {skin:'glass',expo:'light',night:'dark'};
  }
  assert.deepEqual(settings,expectedSettings);
  assert.ok(['dark','light'].includes(settings.theme));
  const skin = settings.appearance?.skin ?? 'glass';
  const mode = skin === 'glass' ? settings.theme : settings.appearance[skin];
  const expected = mode === 'system'
    ? await evaluate("matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'")
    : mode;
  await waitFor(`document.querySelector('.hero h1') &&
    (document.documentElement.dataset.skin ?? 'glass') === '${skin}' &&
    document.documentElement.dataset.theme === '${expected}'`);
  const history = await data('history');
  const persisted = history.diagnostics.find(report=>report.at===original.report.at);
  assert.deepEqual(persisted,original.report);
  if (original.game) {
    const saved = original.game;
    const current = (await data('games')).sessions.find(row=>row.id===saved.id);
    assert.ok(current);
    for (const key of ['process','started','ended']) assert.equal(current[key],saved[key],key);
    assert.equal(current.samples.length,saved.samples.length);
    // Newer versions can add optional fields to old readings.
    saved.samples.forEach((point,index)=>{
      for (const [key,value] of Object.entries(point)) assert.deepEqual(current.samples[index][key],value,key);
    });
    console.log(`PASS upgrade retained the completed recording and all ${saved.samples.length} original sample(s)`);
  }
  if (original.operation) {
    const migrated = history.operations.find(entry=>entry.id===original.operation.id);
    assert.ok(migrated);
    for (const [key,value] of Object.entries(original.operation)) assert.deepEqual(migrated[key],value,key);
    assert.equal(migrated.before_bytes ?? null,null);
    assert.equal(migrated.file_effect ?? null,null);
    assert.equal(migrated.recovery ?? null,null);
    assert.equal(migrated.shortcut_move ?? null,null);
    console.log('PASS the upgrade retained the original audit row');
  }
  console.log(`PASS CyberGame ${host.version} reopened the same data and retained settings and the full diagnostic report`);
  await verifyPausedDiagnosis();
}

async function verifyHistoryPaging() {
  const {DatabaseSync} = await import('node:sqlite');
  assert.ok(existsSync(fixturePath));
  const db = new DatabaseSync(fixturePath,{timeout:3000});
  const base = Date.now()-600_000;
  const gameName = '历史游戏 "样本"';
  const legacyPoint = {at:base,cpu:0,memory:45};
  const gamePoint = position => ({at:base+position+1,cpu:position%100,memory:45,gpu_load:null});
  let gameId, activeGameId;
  try {
    db.exec('BEGIN IMMEDIATE');
    const perf=db.prepare('INSERT INTO performance_history(at,cpu,memory) VALUES(?,?,?)');
    const diagnose=db.prepare('INSERT INTO diagnostic_results(at,report) VALUES(?,?)');
    const operation=db.prepare('INSERT INTO optimization_logs(at,action,target,status,detail) VALUES(?,?,?,?,?)');
    for(let position=0;position<305;position++) perf.run(base+position*1000,position%100,60);
    for(let position=0;position<55;position++) {
      const unknown = position < 5 || position === 52;
      diagnose.run(base+position*1000,JSON.stringify({
        score:unknown ? null : position,
        coverage:unknown ? 0 : 20,
        findings:[{name:'历史诊断证据 '+position, weight:20, score:unknown ? null : position,
          status:unknown ? '未知' : '警告', evidence:'已保存的证据 '+position,
          action:'核对连续采样', risk:'只读', reversible:false}],
      }));
      operation.run(base,'history fixture '+position,'test','成功','');
    }
    const session = db.prepare('INSERT INTO gaming_sessions(started,ended,process,samples) VALUES(?,?,?,?)');
    gameId = Number(session.run(base,base+3000,gameName,JSON.stringify([legacyPoint])).lastInsertRowid);
    activeGameId = Number(session.run(base+4000,null,'Active fixture','[]').lastInsertRowid);
    const sample = db.prepare('INSERT INTO gaming_samples(session_id,payload) VALUES(?,?)');
    for (let position=0;position<2165;position++) sample.run(gameId,JSON.stringify(gamePoint(position)));
    db.exec('COMMIT');
  } finally { db.close(); }
  for (const [section, size, key] of [['performance',300,'at'],['diagnostics',50,'at'],['operations',50,'id']]) {
    const first = await data('history_page',{section});
    assert.equal(first.items.length,size);
    assert.equal(first.next,first.items.at(-1)[key]);
    const last = await data('history_page',{section,before:first.next});
    assert.ok(last.items.length>=5);
    assert.equal(last.next,null);
    assert.ok(last.items.every(item=>item[key]<first.next));
    assert.equal(new Set([...first.items,...last.items].map(item=>item[key])).size,size+last.items.length);
  }
  assert.equal((await request('history_page',{section:'operations',before:-1})).success,false);
  await clickNav('优化历史');
  const diagnosticPanel = "[...document.querySelectorAll('.workspace section')].find(panel=>panel.querySelector('h2')?.textContent==='诊断记录')";
  const scoreCanvas = `(${diagnosticPanel})?.querySelector('[aria-label=本页诊断规则评分时间序列] canvas')`;
  await waitFor(scoreCanvas);
  const diagnosticCheck = await evaluate(`(() => {
    const panel = ${diagnosticPanel};
    const cells = [...panel.querySelectorAll('tbody tr')].map(row=>[row.cells[1].textContent,row.cells[2].textContent]);
    panel.querySelector('tbody button').click();
    return {first:cells[0],unknown:cells.filter(([score])=>score==='未知').length};
  })()`);
  assert.deepEqual(diagnosticCheck,{first:['54','20%'],unknown:1});
  await waitFor(`(${diagnosticPanel})?.innerText.includes('已保存的证据 54')`);
  assert.ok(await evaluate(`(${diagnosticPanel}).innerText.includes('核对连续采样')`));
  assert.equal(await evaluate(`[...(${diagnosticPanel}).querySelectorAll('button')].some(button=>button.textContent==='核对连续采样')`),false);
  if (screenshot && screenshot !== '-') {
    await evaluate(`(${diagnosticPanel}).scrollIntoView({block:'start'})`);
    await delay(250);
    const image = await rpc('Page.captureScreenshot',{format:'png'});
    writeFileSync(screenshot,Buffer.from(image.data,'base64'));
  }
  const moreReports = "document.querySelector('button[aria-label=诊断记录下一页]')";
  await evaluate(`${moreReports}.click()`);
  await waitFor(`(${diagnosticPanel})?.querySelectorAll('tbody tr').length===5`);
  assert.equal(await evaluate(`Boolean(${scoreCanvas})`),false);
  await evaluate(`(${diagnosticPanel}).querySelector('tbody button').click()`);
  await waitFor(`(${diagnosticPanel})?.innerText.includes('已保存的证据 4')`);
  await evaluate("document.querySelector('button[aria-label=诊断记录上一页]').click()");
  await waitFor(scoreCanvas);
  console.log('PASS diagnostic score history, unknown readings, and stored evidence on both pages');
  const next = "document.querySelector('button[aria-label=操作记录下一页]')";
  const previous = "document.querySelector('button[aria-label=操作记录上一页]')";
  await waitFor(`${next} && !${next}.disabled`);
  await evaluate(`${next}.click()`);
  await waitFor("document.querySelector('.workspace').innerText.includes('history fixture 0') && !document.querySelector('.workspace').innerText.includes('history fixture 54')");
  await waitFor("[...document.querySelectorAll('.workspace button')].some(b=>b.textContent==='导出当前页 JSON' && !b.disabled)");
  const exported = await evaluate(`(async()=>{
    const create=URL.createObjectURL, click=HTMLAnchorElement.prototype.click;
    let content, filename;
    try {
      URL.createObjectURL=blob=>{content=blob.text();return create.call(URL,blob);};
      HTMLAnchorElement.prototype.click=function(){filename=this.download;};
      [...document.querySelectorAll('.workspace button')].find(b=>b.textContent==='导出当前页 JSON').click();
      return {filename, data:JSON.parse(await content)};
    } finally {
      URL.createObjectURL=create;
      HTMLAnchorElement.prototype.click=click;
    }
  })()`);
  assert.equal(exported.filename,'cybergame-history.json');
  assert.equal(exported.data.performance.length,300);
  assert.equal(exported.data.diagnostics.length,50);
  assert.ok(exported.data.operations.some(item=>item.action==='history fixture 0'));
  assert.ok(!exported.data.operations.some(item=>item.action==='history fixture 54'));
  await button('导出全部历史 JSON');
  const savedPath = "document.querySelector('[aria-label=完整历史文件路径]')?.textContent";
  await waitFor(savedPath);
  const saved = await evaluate(savedPath);
  assert.equal(dirname(saved),dirname(fixturePath));
  assert.match(saved,/CyberGame-history-\d+-\d+\.json$/i);
  assert.equal(existsSync(saved.replace(/\.json$/,'.partial')),false);
  const complete = JSON.parse(readFileSync(saved,'utf8'));
  const sampleRows = complete.performance.filter(item=>item.at>=base && item.at<=base+304000);
  const diagnoses = complete.diagnostics.filter(item=>item.at>=base && item.at<=base+54000);
  const audits = complete.operations.filter(item=>item.action.startsWith('history fixture '));
  assert.equal(sampleRows.length,305);
  assert.equal(diagnoses.length,55);
  assert.equal(audits.length,55);
  for (const [rows,key] of [[sampleRows,'at'],[diagnoses,'at'],[audits,'id']]) {
    assert.ok(rows.every((row,index)=>index===0 || row[key]<rows[index-1][key]));
  }
  assert.ok(audits.some(item=>item.action==='history fixture 54'));
  assert.ok(audits.some(item=>item.action==='history fixture 0'));
  assert.deepEqual(complete.gaming_sessions[0],{id:activeGameId,started:base+4000,ended:null,process:'Active fixture',samples:[]});
  assert.deepEqual(complete.gaming_sessions[1],{id:gameId,started:base,ended:base+3000,process:gameName,
    samples:[legacyPoint,...Array.from({length:2165},(_, position)=>gamePoint(position))]});
  assert.ok(await evaluate("document.querySelector('.workspace').innerText.includes('history fixture 0') && !document.querySelector('.workspace').innerText.includes('history fixture 54')"));
  console.log('PASS full history exported all 415 known rows, both games and 2,166 game samples from the selected older page');
  await evaluate(`${previous}.click()`);
  await waitFor("document.querySelector('.workspace').innerText.includes('history fixture 54')");
  console.log('PASS all three SQLite histories paged without duplicates; UI navigation and current-page JSON preserved the selected page');
}

try {
  await waitFor("document.querySelector('.hero h1') && window.__TAURI_INTERNALS__");
  if (scope === 'temporary-live' || scope === 'temporary-reopened') {
    const pid = Number(processPid);
    const recovery = await data('recovery_overview');
    assert.deepEqual(recovery.suppressed,[]);
    assert.equal(recovery.suppression_error,null);
    if (scope === 'temporary-reopened') {
      assert.deepEqual(recovery.operations.map(o=>[o.rule_id,o.status]),[
        ['process.restore','成功'],['process.suppress','成功'],
        ['process.restore','成功'],['process.suppress','成功'],
      ]);
      await clickNav('恢复中心');
      await waitFor("document.querySelector('.workspace').innerText.includes('没有待恢复的临时设置')");
      console.log('PASS automatic recovery audited once per suppression on restart and normal exit');
    } else {
      await data('processes');
      await delay(2600);
      const plan = await data('one_click_preview');
      const match = plan.processes.find(p=>p.pid===pid);
      if (!match) {
        const helper = (await data('processes')).find(p=>p.pid===pid);
        console.log('Fixture eligibility', {helper, candidates:plan.processes.length,
          minimumWorkingSet:plan.processes.at(-1)?.memory, lowIntegrity:(await data('game_processes')).low_integrity});
      }
      assert.ok(match && match.name.toLowerCase()==='recoveryfixture.exe','Expected only the test helper as the target');
      assert.equal(match.path.replace(/^\\\\\?\\/,'').toLowerCase(),fixturePath.toLowerCase());
      const args = {batch:plan.batch,files:[],pids:[pid],mode:'suppress',high_risk:{files:[],pids:[]}};
      assert.equal((await request('one_click_run',{...args,confirmed:false})).success,false);
      const result = await data('one_click_run',{...args,confirmed:true});
      assert.equal(result.results.length,1);
      assert.equal(result.results[0].outcome.status,'成功',JSON.stringify(result));
      const current = await data('recovery_overview');
      assert.deepEqual(current.suppressed,[{name:match.name,pid}]);
      assert.equal(current.operations[0].rule_id,'process.suppress');
      assert.equal(current.operations[0].status,'成功');
      console.log('PASS confirmed one-click suppression affected only the selected test process');
    }
  }
  else if (scope?.startsWith('temporary-')) {
    await clickNav('恢复中心');
    const page="document.querySelector('.workspace').innerText";
    const state=await data('recovery_overview');
    if (scope==='temporary-damaged') {
      assert.match(state.boost_error,/boost-power\.json/);
      assert.match(state.suppression_error,/background-suppression\.json/);
      await waitFor(page+".includes('boost-power.json') && "+page+".includes('background-suppression.json')");
      assert.equal(await evaluate(page+".includes('没有待恢复的临时设置')"),false);
      const shot = await rpc('Page.captureScreenshot',{format:'png'});
      writeFileSync(join(fixturePath,'damaged-records.png'),Buffer.from(shot.data,'base64'));
      console.log('PASS both unreadable journals reported without an empty-state message');
    } else {
      assert.deepEqual(state.suppressed,[{name:'RecoveryFixture.exe',pid:Number(processPid)}]);
      await waitFor(page+".includes('RecoveryFixture.exe')");
      const attempts=state.operations.filter(o=>o.rule_id==='process.restore');
      assert.equal(attempts.length,1);
      assert.equal(attempts[0].status,'失败');
      assert.match(attempts[0].detail,/保留外部设置/);
      await button('恢复后台进程设置');
      await waitFor("document.querySelector('.dialog .primary')");
      if(scope==='temporary-conflict'){
        await evaluate("document.querySelector('.dialog .row.end button').click()");
        await waitFor("!document.querySelector('.dialog')");
        assert.deepEqual(await data('recovery_overview'),state);
        await delay(300);
        const shot = await rpc('Page.captureScreenshot',{format:'png'});
        writeFileSync(join(fixturePath,'pending-recovery.png'),Buffer.from(shot.data,'base64'));
        await clickNav('总览');
        await waitFor("document.querySelector('.hero h1')");
        console.log('PASS independent priority change retained, failed attempt audited, dialog cancelled');
      } else {
        assert.equal(scope,'temporary-retry');
        const journal = join(fixturePath,'background-suppression.json');
        const original = readFileSync(journal);
        try {
          writeFileSync(journal,'[]');
          const refused = await request('restore_suppressed');
          assert.equal(refused.success,false);
          assert.match(refused.error.message,/恢复记录已变化/);
          assert.equal(readFileSync(journal,'utf8'),'[]');
          const changed = await data('recovery_overview');
          assert.match(changed.suppression_error,/恢复记录已变化/);
          assert.deepEqual(changed.operations,state.operations);
        } finally {
          writeFileSync(journal,original);
        }
        console.log('PASS replaced process journal rejected without writing a new operation');
        await evaluate("document.querySelector('.dialog .primary').click()");
        await waitFor(page+".includes('没有待恢复的临时设置')");
        const after=await data('recovery_overview');
        assert.deepEqual(after.suppressed,[]);
        assert.deepEqual(after.operations.filter(o=>o.rule_id==='process.restore').map(o=>o.status),['成功','失败']);
        console.log('PASS confirmed retry restored the fixture and retained both outcomes');
      }
    }
  }
  else if (scope==='walkthrough') {
    const {walkthrough} = await import('./walkthrough.mjs');
    await walkthrough({rpc,evaluate,data,waitFor,clickNav,button,output:screenshot});
  }
  else if (scope==='dashboard-network') await verifyDashboardNetwork();
  else if (scope==='optimization-protection') {
    const {verifyOptimizationProtection} = await import('./verify-optimization-protection.mjs');
    await verifyOptimizationProtection({fixturePath,screenshot,rpc,evaluate,request,data,waitFor,clickNav,button});
  }
  else if (scope==='diagnostic-progress') {
    const {verifyDiagnosticProgress} = await import('./verify-diagnostic-progress.mjs');
    await verifyDiagnosticProgress({fixturePath,screenshot,rpc,evaluate,request,data,waitFor,clickNav,button});
  }
  else if (scope==='recycle') await verifyRecycle();
  else if (scope==='recycle-fixture') await verifyRecycleFixture();
  else if (scope==='process-evidence') await verifyProcessEvidence();
  else if (scope==='scheduled-startup' || scope==='scheduled-startup-required') {
    await verifyScheduledStartup(scope==='scheduled-startup');
    await verifyTaskConsole();
  }
  else if (scope==='scheduled-startup-fixtures') await verifyScheduledStartupFixtures();
  else if (scope==='desktop-lifecycle' || scope==='window-controls') await verifyDesktopLifecycle();
  else if (scope?.startsWith('game-')) await verifyGameRestart();
  else if (scope === 'recordings-settings' || scope === 'recordings-restart') {
    const { verifyGameRetention } = await import('./verify-game-retention.mjs');
    await verifyGameRetention({scope,fixturePath,screenshot,rpc,evaluate,request,data,waitFor,clickNav});
  }
  else if (scope?.startsWith('notifications-')) await verifyNotifications();
  else if (scope?.startsWith('audit-')) await verifyAuditRetention();
  else if (scope === 'history-paging') await verifyHistoryPaging();
  else if (scope?.startsWith('sampling-')) await verifyStartupSampling();
  else if (scope === 'boost-start' || scope === 'boost-recover') {
    if (process.env.GITHUB_ACTIONS !== 'true' || process.env.RUNNER_ENVIRONMENT !== 'github-hosted') throw Error('Requires disposable runner');
    const pid = Number(processPid);
    if (scope === 'boost-start') {
      await data('processes');
      await delay(2400);
      await verifyDashboardDialogs();
      const plan=await data('one_click_preview');
      const file=plan.files.items.find(f=>f.path.endsWith('boost-selected.tmp'));
      assert.ok(file && plan.files.items.some(f=>f.path.endsWith('boost-preserved.tmp')));
      assert.ok(plan.processes.some(p=>p.pid===pid && p.name.toLowerCase()==='cyberqahelper.exe'),JSON.stringify(plan.processes));
      const args={batch:plan.batch,pids:[pid],files:[file.id],mode:'suppress',confirmed:true};
      assert.equal((await request('boost_run',{batch:plan.batch,pids:[pid],power:false,confirmed:true})).success,false);
      assert.equal((await request('one_click_run',{...args,confirmed:false})).success,false);
      if (plan.rules) {
        assert.equal((await request('one_click_run',args)).success,false);
        assert.equal((await request('one_click_run',{...args,high_risk:{files:[file.id],pids:[pid]}})).success,false);
        assert.ok(existsSync(fixturePath));
        args.high_risk={files:[file.id],pids:[]};
      }
      const result=await data('one_click_run',args);
      assert.equal(result.results.length,2);
      assert.ok(result.results.every(r=>r.outcome.status==='成功' && !r.outcome.audit_error),JSON.stringify(result));
      assert.equal(existsSync(fixturePath),false);
      assert.ok(existsSync(shortcutPath));
      assert.equal((await data('overview')).suppressed.count,1);
      console.log('PASS explicit dashboard choices, preview isolation, selected temp file and suppression');
      const power=await data('boost_preview');
      const enabled=await data('boost_run',{batch:power.batch,pids:[],power:true,confirmed:true});
      assert.ok(enabled.power.applied,JSON.stringify(enabled));
      const again=await data('boost_preview');
      assert.equal((await request('boost_run',{batch:again.batch,pids:[],power:true,confirmed:true})).success,false);
      assert.equal((await data('overview')).boost.original,power.power.id);
      console.log('PASS separate Boost AC settings and repeated activation guard');
    } else {
      const overview=await data('overview');
      assert.equal(overview.suppressed.count,0);
      assert.ok(overview.boost.active);
      await waitFor("document.querySelector('.boost-active button')");
      await evaluate("document.querySelector('.boost-active button').click()");
      await waitFor("!document.querySelector('.boost-active')",15000);
      assert.equal((await data('power_scheme')).id,overview.boost.original);
      // Simulate a user selecting an unrelated plan in Windows, both before
      // confirmation and while Boost is active. Only use a disposable copy.
      const original = overview.boost.original;
      const external = randomUUID();
      const powercfg = (...args) => execFileSync(join(process.env.SystemRoot,'System32','powercfg.exe'),args);
      powercfg('/duplicatescheme', original, external);
      try {
        const stale = await data('boost_preview');
        powercfg('/setactive',external);
        const rejected = await request('boost_run',{batch:stale.batch,pids:[],power:true,confirmed:true});
        assert.equal(rejected.success,false);
        assert.equal((await data('power_scheme')).id,external);
        assert.equal((await data('overview')).boost.active,false);
        powercfg('/setactive',original);
        const fresh = await data('boost_preview');
        const result = await data('boost_run',{batch:fresh.batch,pids:[],power:true,confirmed:true});
        assert.ok(result.power.applied,JSON.stringify(result));
        powercfg('/setactive',external);
        assert.equal((await data('boost_restore')).scheme,external);
        assert.equal((await data('power_scheme')).id,external);
        assert.equal((await data('overview')).boost.active,false);
        console.log('PASS stale Boost preview rejected and external power choice preserved on restore');
      } finally {
        powercfg('/setactive',original);
        powercfg('/delete',external);
      }
      await data('processes');
      await delay(2400);
      const plan=await data('boost_preview');
      assert.ok(plan.processes.some(p=>p.pid===pid && p.name.toLowerCase()==='cyberqahelper.exe'));
      const stop={batch:plan.batch,pids:[pid],power:false,confirmed:true};
      if (plan.rules) {
        assert.equal((await request('boost_run',stop)).success,false);
        stop.high_risk={files:[],pids:[pid]};
      }
      const ended=await data('boost_run',stop);
      assert.equal(ended.ended,1,JSON.stringify(ended));
      console.log('PASS recovery after forced restart, dashboard restore and selected fixture exit');
    }
  }
  else if (scope === 'gpu-sensors') await verifyGpuSensors();
  else if (scope === 'cache-process-visibility') await verifyCacheProcessVisibility();
  else if (scope === 'edge-cache') {
    const { verifyEdgeCache } = await import('./verify-edge-cache.mjs');
    await verifyEdgeCache(data);
  }
  else if (scope === 'online-release') await verifyOnlineRelease();
  else if (scope === 'startup-registry') await verifyRegistryStartup();
  else if (scope === 'motion-traffic') await verifySamplingMotion();
  else if (scope === 'window-layouts') await verifyWindowLayouts();
  else if (scope === 'admin-maintenance') await verifyAdminMaintenance();
  else if (scope?.startsWith('installer-data-')) await verifyInstallerData();
  else if (scope === 'software-location') await verifySoftwareLocation();
  else if (scope === 'explorer-locations') await verifyExplorerLocations();
  else if (scope === 'msi-uninstall') await verifyMsiUninstall(process.env.CYBERGAME_TEST_MSI_PRODUCT);
  else if (scope === 'msi-fixture-uninstall') {
    const fixture = JSON.parse(readFileSync(fixturePath,'utf8'));
    if (fixture.perUser) assert.ok(fixture.registry);
    await verifyMsiUninstall(fixture.product,fixture.marker,fixture.perUser ? fixture.registry : undefined);
  }
  else if (scope === 'process-network') await verifyProcessNetwork();
  else if (scope === 'epic-preview-catalog') await verifyEpicPreviewCatalog();
  else if (scope === 'epic-detection' || scope === 'epic-preview-detection') await verifyEpicDetection();
  else if (scope === 'disk-evidence') await verifyDiskActivity();
  else if (scope === 'background-soak') await verifyBackgroundSoak();
  else if (scope === 'soak-response') {
    const start = performance.now();
    const {sample} = await data('overview');
    let age = Date.now()-sample.at;
    // Windows wall clocks in Node and the native process may disagree by
    // one timer tick. Recheck the same sample, never fetch a fresher one.
    if (age < 0 && age >= -16) {
      console.log(`Rechecking native sample after clock offset ${age}ms`);
      await delay(32);
      age = Date.now()-sample.at;
    }
    assert.ok(age>=0 && age<10000,`Native sample age ${age}ms`);
    await clickNav('进程管理');
    try {
      await waitFor("document.querySelector('nav [aria-current=page]')?.getAttribute('aria-label') === '进程管理' && document.querySelector('.workspace tbody tr')");
    } catch (error) {
      const read = (response, fallback) => Promise.race([response.catch(() => fallback),delay(3000,fallback,{ref:false})]);
      const [page, active, count] = await Promise.all([
        read(evaluate(`({
          selected:document.querySelector('nav [aria-current=page]')?.getAttribute('aria-label'),
          heading:document.querySelector('.workspace h2')?.textContent,
          busy:!!document.querySelector('.workspace [role=status] .spin'),
          empty:!!document.querySelector('.workspace .empty'),
          error:document.querySelector('.workspace [role=alert]')?.textContent,
          visible:document.visibilityState, rows:document.querySelectorAll('.workspace tbody tr').length
        })`),null),
        read(data('window_active'),null),
        read(data('processes').then(processes => processes.length),null),
      ]);
      let nativeWindow;
      if (Number(processPid) > 0) {
        try { nativeWindow = desktopProbe()('window-state'); }
        catch (probeError) { nativeWindow = probeError.message; }
      }
      console.error(`Process page after soak timeout: ${JSON.stringify({page,active,count,nativeWindow})}`);
      throw error;
    }
    await clickNav('优化历史');
    await waitFor("document.querySelector('.workspace [aria-label=操作记录上一页]') && document.querySelector('.workspace tbody tr')");
    await clickNav('总览');
    await waitFor("document.querySelector('.hero h1') && document.querySelector('.metric strong')?.textContent!=='N/A' && document.querySelector('[aria-label=\"CPU 和内存使用率时间序列\"] canvas')?.width > 0");
    console.log(`PASS soak ${memoryBytes}s: native sample age ${age}ms; process, history and dashboard chart loaded in ${Math.round(performance.now()-start)}ms`);
  }
  else if (scope==='steam-detection' || scope==='steam-catalog') await verifySteamDetection();
  else await verifyStandard();
} finally {
  if (initialSettings) await data('save_settings',{value:initialSettings}).catch(() => {});
  ws.close();
}
