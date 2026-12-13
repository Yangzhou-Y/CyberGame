param(
    [Parameter(Mandatory=$true)][string]$Executable,
    [int]$Port = 18953,
    [ValidateSet("normal","before-move","after-move","uncertain")][string]$Mode = "normal"
)
$ErrorActionPreference = "Stop"
$binary = (Resolve-Path -LiteralPath $Executable).Path
$root = Join-Path (New-Item -ItemType Directory -Path "verification-local" -Force).FullName ("quarantine-restart-" + [guid]::NewGuid().ToString("N"))
$originalLocal = $env:LOCALAPPDATA
$originalRoaming = $env:APPDATA
$originalBrowserArguments = $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS
$active = $null
$env:LOCALAPPDATA = Join-Path $root "local"
$env:APPDATA = Join-Path $root "roaming"
$temp = (New-Item -ItemType Directory -Path (Join-Path $env:LOCALAPPDATA "Temp") -Force).FullName
$fixture = Join-Path $temp "quarantine-restart-fixture.tmp"
$dataDir = Join-Path $root "nexus"

$probe = @'
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
const [, , phase, port, path] = process.argv;
let page;
for (let attempt=0; attempt<60 && !page; attempt++) {
  try { page=(await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(target => target.type==='page' && target.url.includes('tauri')); }
  catch {}
  if (!page) await wait(250);
}
assert.ok(page,'WebView2 failed to expose the test page');
const socket = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve,reject) => {
  socket.addEventListener('open',resolve,{once:true});
  socket.addEventListener('error',reject,{once:true});
});
let sequence = 0;
async function evaluate(expression) {
  const id = ++sequence;
  return new Promise((resolve,reject) => {
    const onMessage = event => {
      const result = JSON.parse(event.data);
      if (result.id !== id) return;
      socket.removeEventListener('message',onMessage);
      if (result.error || result.result?.exceptionDetails) reject(new Error(JSON.stringify(result)));
      else resolve(result.result?.result?.value);
    };
    socket.addEventListener('message',onMessage);
    socket.send(JSON.stringify({id,method:'Runtime.evaluate',params:{expression,awaitPromise:true,returnByValue:true}}));
  });
}
async function request(type, payload={}) {
  const response = await evaluate(`window.__TAURI_INTERNALS__.invoke('nexus', ${JSON.stringify({request:{type,...payload}})})`);
  assert.equal(response?.success,true,JSON.stringify(response));
  return response.data;
}
try {
  let ready=false;
  for (let attempt=0; attempt<60 && !ready; attempt++) {
    ready=await evaluate("typeof window.__TAURI_INTERNALS__?.invoke === 'function'").catch(()=>false);
    if (!ready) await wait(250);
  }
  assert.ok(ready,'Tauri IPC did not initialize');
  if (phase==='isolate') {
    const scan = await request('scan',{group:'temporary'});
    const file = scan.files.find(file => file.path===path);
    assert.ok(file);
    const result = await request('clean',{batch:scan.batch,ids:[file.id],confirmed:true,mode:'quarantine'});
    assert.equal(result.isolated,1);
    assert.equal(existsSync(path),false);
    console.log('PASS first Windows process isolated the restart fixture');
  } else if (phase==='normal') {
    const items = await request('quarantine_list');
    const record = items.find(item => item.original===path);
    assert.ok(record?.available,'Restart requires a usable persisted entry');
    await request('quarantine_manage',{id:record.id,purge:false,confirmed:true});
    assert.equal(readFileSync(path,'utf8'),'restart fixture payload');
    assert.equal((await request('quarantine_list')).length,0);
    console.log('PASS relaunched Windows process loaded persisted state and restored original bytes');
  } else {
    const audit = (await request('history')).operations.find(row=>row.action==='恢复隔离文件' && row.target===path);
    const isolation = (await request('history')).operations.find(row=>row.action==='隔离清理文件' && row.target===path);
    const record = (await request('quarantine_list')).find(row=>row.original===path);
    if (phase==='after-move') {
      assert.equal(audit?.status,'成功');
      assert.match(audit.detail,/重启核对确认/);
      assert.equal(isolation.recovery.state,'restored');
      assert.equal(record,undefined);
      assert.equal(readFileSync(path,'utf8'),'restart fixture payload');
    } else if (phase==='before-move') {
      assert.equal(audit?.status,'失败');
      assert.match(audit.detail,/仍在隔离区/);
      assert.ok(record?.available);
      assert.equal(existsSync(path),false);
      await request('quarantine_manage',{id:record.id,purge:false,confirmed:true});
      assert.equal(readFileSync(path,'utf8'),'restart fixture payload');
    } else {
      assert.equal(audit?.status,'待核对');
      assert.equal(isolation.recovery.state,'active');
      assert.equal(record?.available,false);
      assert.equal(readFileSync(path,'utf8'),'restart fixture payload');
    }
    console.log(`PASS restart reconciled the expected state for ${phase}`);
  }
} finally { socket.close(); }
'@

$seed = @'
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { copyFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
const [, , data, original, phase] = process.argv;
const db = new DatabaseSync(join(data,'nexus.sqlite'),{timeout:3000});
const row = db.prepare("SELECT id FROM quarantine WHERE original=? AND state='active'").get(original);
assert.ok(row);
db.exec("BEGIN IMMEDIATE");
const audit = db.prepare("INSERT INTO optimization_logs(at,action,target,status,detail) VALUES(?,'恢复隔离文件',?,'待核对','')").run(Date.now(),original);
db.prepare("INSERT INTO quarantine_restore_intents(quarantine_id,audit_id) VALUES(?,?)").run(row.id,audit.lastInsertRowid);
db.exec("COMMIT");
db.close();
const stored = join(data,'quarantine',`${row.id}.qfile`);
if (phase==='after-move') renameSync(stored,original);
if (phase==='uncertain') {
  copyFileSync(stored,original);
  renameSync(stored,`${original}.retained`);
}
'@

function Close-FixtureProcess($process) {
    if (!$process -or $process.HasExited) { return }
    try { $null = & "$PSScriptRoot/windows-desktop-probe.ps1" -AppPid $process.Id -Action close }
    catch { Write-Warning "Could not close the CyberGame fixture window: $_" }
    [void]$process.WaitForExit(3000)
    if (!$process.HasExited) { Stop-Process -Id $process.Id; $process.WaitForExit() }
}
try {
    [IO.File]::WriteAllText($fixture,"restart fixture payload")
    [IO.File]::SetLastWriteTimeUtc($fixture,[datetime]::UtcNow.AddDays(-3))
    foreach ($phase in @("isolate",$Mode)) {
        $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=$Port --remote-debugging-address=127.0.0.1"
        $active = Start-Process -FilePath $binary -ArgumentList "--data-dir `"$dataDir`"" -WindowStyle Hidden -PassThru -RedirectStandardError (Join-Path $root "$phase.log")
        $probe | node --input-type=module - $phase $Port $fixture
        if ($LASTEXITCODE -ne 0) { throw "Restart check failed during $phase" }
        Close-FixtureProcess $active
        $active = $null
        if ($phase -eq "isolate" -and $Mode -ne "normal") {
            $seed | node --disable-warning=ExperimentalWarning --input-type=module - $dataDir $fixture $Mode
            if ($LASTEXITCODE -ne 0) { throw "Could not prepare interrupted restore fixture" }
        }
        $Port++
    }
} finally {
    Close-FixtureProcess $active
    $env:LOCALAPPDATA = $originalLocal
    $env:APPDATA = $originalRoaming
    $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = $originalBrowserArguments
    if (Test-Path -LiteralPath $fixture) { Remove-Item -LiteralPath $fixture }
    if (Test-Path -LiteralPath "$fixture.retained") { Remove-Item -LiteralPath "$fixture.retained" }
}
