param([Parameter(Mandatory)][string]$Executable)
$ErrorActionPreference = "Stop"
if ($env:GITHUB_ACTIONS -ne "true" -or $env:RUNNER_ENVIRONMENT -ne "github-hosted") { throw "Requires disposable GitHub runner" }
$root = Join-Path $env:RUNNER_TEMP ([guid]::NewGuid().ToString())
$fixture = Join-Path $env:ProgramFiles ("CyberQA-" + [guid]::NewGuid())
$null = New-Item -ItemType Directory -Path $fixture
$helper = Join-Path $fixture "CyberQAHelper.exe"
Copy-Item (Get-Command node.exe).Source $helper
$env:LOCALAPPDATA = Join-Path $root "local"
$temp = New-Item -ItemType Directory -Path "$env:LOCALAPPDATA\Temp" -Force
$selected = Join-Path $temp.FullName "boost-selected.tmp"
$preserved = Join-Path $temp.FullName "boost-preserved.tmp"
foreach ($file in @($selected,$preserved)) {
    Set-Content $file 'fixture'
    (Get-Item $file).LastWriteTime = (Get-Date).AddDays(-45)
}
$data = Join-Path $root 'data'
$script = Join-Path $root 'fixture.cjs'
Set-Content $script 'global.payload=Buffer.alloc(64*1024*1024,42);setInterval(()=>{},60000)'
$child = Start-Process $helper -ArgumentList "`"$script`"" -WindowStyle Hidden -PassThru
$before = (powercfg /getactivescheme | Out-String).Trim()
$schemes = (powercfg /list | Out-String).Trim()
$high = (powercfg /qh SCHEME_MIN SUB_PROCESSOR | Out-String).Trim()
try {
    $priority = $child.PriorityClass
    $port = 19454
    foreach ($phase in @('boost-start','boost-recover')) {
        $port++
        $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=$port --remote-debugging-address=127.0.0.1"
        $stdout = Join-Path $root "$phase-stdout.log"
        $stderr = Join-Path $root "$phase-stderr.log"
        $app = Start-Process $Executable -ArgumentList "--data-dir `"$data`"" -WindowStyle Hidden -PassThru -RedirectStandardOutput $stdout -RedirectStandardError $stderr
        try {
            if ($phase -eq 'boost-recover') {
                $limit = (Get-Date).AddSeconds(20)
                do { Start-Sleep -Milliseconds 200; $child.Refresh() } while ($child.PriorityClass -ne $priority -and (Get-Date) -lt $limit)
                if ($child.PriorityClass -ne $priority) { throw "Original priority was not restored" }
                Write-Output "PASS original priority restored after forced restart"
            }
            node (Join-Path $PSScriptRoot 'verify-windows.mjs') $port $selected $preserved $child.Id "-" "-" $phase
            if ($LASTEXITCODE) { throw "$phase failed" }
            $child.Refresh()
            if ($phase -eq 'boost-start') {
                if ($child.PriorityClass -ne 'Idle' -or (powercfg /getactivescheme | Out-String).Trim() -eq $before) { throw "Expected priority and scheme changes" }
            } elseif (!$child.HasExited) { throw "Fixture did not exit" }
        } catch {
            $app.Refresh()
            if ($app.HasExited) {
                Write-Output ('CyberGame PID {0} exited with 0x{1:X8}' -f $app.Id,$app.ExitCode)
            } else {
                & (Join-Path $PSScriptRoot 'windows-desktop-probe.ps1') -AppPid $app.Id -Action window-state
                Get-CimInstance Win32_Process -Filter "ParentProcessId = $($app.Id)" | Select-Object -ExpandProperty Name
            }
            Get-Content -LiteralPath $stdout,$stderr -Tail 25 -ErrorAction SilentlyContinue
            throw
        } finally {
            if (!$app.HasExited) { $app.Kill(); $app.WaitForExit() }
        }
    }
    if ((powercfg /getactivescheme | Out-String).Trim() -ne $before -or (powercfg /list | Out-String).Trim() -ne $schemes -or (powercfg /qh SCHEME_MIN SUB_PROCESSOR | Out-String).Trim() -ne $high) { throw 'Existing power schemes changed' }
    Write-Output 'PASS power plan inventory, original active GUID and high performance processor settings preserved'
} finally {
    if (!$child.HasExited) { $child.Kill(); $child.WaitForExit() }
}
