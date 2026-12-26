# Windows 11, PowerShell 7. Drives only CyberGame instances launched here.
# No debug port, interactive key injection, real user profile or global input.
param(
    [Parameter(Mandatory)][string]$Executable,
    [string]$PreviousExecutable,
    [string]$Artifacts = 'verification-local',
    [switch]$QuickChecks,
    [switch]$VerifyCpuStop,
    [ValidateRange(0,3600)][int]$ForegroundSeconds = 0
)
$ErrorActionPreference = 'Stop'
if ($ForegroundSeconds -gt 0 -and $ForegroundSeconds -lt 60) { throw 'Choose 0 or 60–3600 seconds.' }
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
$probe = Join-Path $PSScriptRoot 'windows-desktop-probe.ps1'
$run = (New-Item -ItemType Directory -Path (Join-Path $Artifacts ('lab-' + [guid]::NewGuid().ToString('N')))).FullName
$data = Join-Path $run 'profile'
$app = $null
$window = $null
$descendants = [System.Windows.Automation.TreeScope]::Descendants
$element = [System.Windows.Automation.AutomationElement]
$pattern = [System.Windows.Automation.InvokePattern]::Pattern
$select = [System.Windows.Automation.SelectionItemPattern]::Pattern
$expand = [System.Windows.Automation.ExpandCollapsePattern]::Pattern
$toggle = [System.Windows.Automation.TogglePattern]::Pattern
$value = [System.Windows.Automation.ValuePattern]::Pattern
$timeout = 20

function Wait-CyberCondition([scriptblock]$Check, [string]$Description, [int]$Seconds = $timeout) {
    $deadline = [DateTime]::UtcNow.AddSeconds($Seconds)
    do {
        if ($app.HasExited) { throw "Application exited during $Description ($($app.ExitCode))" }
        try { if (& $Check) { return } }
        catch [System.Windows.Automation.ElementNotAvailableException] { }
        Start-Sleep -Milliseconds 120
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "Timed out during $Description"
}
function Find-CyberControl([string]$Name, [string]$Kind = 'Button') {
    $byName = [System.Windows.Automation.PropertyCondition]::new($element::NameProperty, $Name)
    $byKind = [System.Windows.Automation.PropertyCondition]::new($element::ControlTypeProperty, [System.Windows.Automation.ControlType]::$Kind)
    $window.FindFirst($descendants, [System.Windows.Automation.AndCondition]::new($byName, $byKind))
}
function Invoke-CyberControl([string]$Name, [string]$Kind = 'Button') {
    Wait-CyberCondition { (Find-CyberControl $Name $Kind).Current.IsEnabled } "enabled $Kind $Name"
    $control = Find-CyberControl $Name $Kind
    $supported = $control.GetSupportedPatterns()
    if ($supported -contains $pattern) { $control.GetCurrentPattern($pattern).Invoke() }
    elseif ($supported -contains $select) { $control.GetCurrentPattern($select).Select() }
    elseif ($supported -contains $expand) { $control.GetCurrentPattern($expand).Expand() }
    elseif ($supported -contains $toggle) { $control.GetCurrentPattern($toggle).Toggle() }
    else { throw "No supported action for $Name" }
    Start-Sleep -Milliseconds 180
}
function Get-CyberValue([string]$Name) {
    $control = Find-CyberControl $Name ComboBox
    if ($control -and $control.Current.IsEnabled) { $control.GetCurrentPattern($value).Current.Value }
}
function Set-CyberOption([string]$Name, [string]$Option) {
    Invoke-CyberControl $Name ComboBox
    # WebView2 can collapse the native popup before it exposes its list items.
    # Reopen only a collapsed menu and still require a selectable item and the stored value.
    $opened = [Diagnostics.Stopwatch]::StartNew()
    Wait-CyberCondition {
        if ((Find-CyberControl $Option ListItem).Current.IsEnabled) { return $true }
        if ($opened.ElapsedMilliseconds -ge 800) {
            $combo = Find-CyberControl $Name ComboBox
            if ($combo -and $combo.Current.IsEnabled) {
                $menu = $combo.GetCurrentPattern($expand)
                if ($menu.Current.ExpandCollapseState -eq 'Collapsed') {
                    Write-Host "Reopening collapsed $Name for $Option"
                    $menu.Expand()
                }
            }
            $opened.Restart()
        }
        return $false
    } "list item $Option in $Name"
    Invoke-CyberControl $Option ListItem
    Wait-CyberCondition { (Get-CyberValue $Name) -eq $Option } "$Name = $Option"
}
function Confirm-CyberSkin([string]$Name, [string]$Mode) {
    Wait-CyberCondition { (Get-CyberValue '主题') -eq $Mode } "mode $Name $Mode"
    Invoke-CyberControl '界面主题'
    foreach ($item in '液态玻璃','云端世博','午夜航线') {
        $pressed = (Find-CyberControl $item).GetCurrentPattern($toggle).Current.ToggleState
        if (($pressed -eq 'On') -ne ($item -eq $Name)) { throw "Unexpected selection for $item" }
    }
    Invoke-CyberControl '取消'
}
function Select-CyberSkin([string]$Name, [string]$Mode) {
    Invoke-CyberControl '界面主题'
    Invoke-CyberControl $Name
    Confirm-CyberSkin $Name $Mode
}
function Start-CyberTest([string]$Path, [string]$Stage) {
    $binary = (Resolve-Path -LiteralPath $Path).Path
    $script:app = Start-Process -FilePath $binary -ArgumentList ('--data-dir "' + $data + '"') -WindowStyle Hidden -PassThru -RedirectStandardError (Join-Path $run "$Stage.log")
    Wait-CyberCondition {
        $app.Refresh()
        $app.MainWindowHandle -ne 0 -and $app.MainWindowTitle -eq 'CyberGame'
    } 'CyberGame window'
    if ($app.Path -ne $binary) { throw 'Unexpected process' }
    if ((& $probe -AppPid $app.Id -Action window-state) -eq 'minimized') {
        $null = & $probe -AppPid $app.Id -Action restore
    }
    $script:window = $element::FromHandle($app.MainWindowHandle)
    Wait-CyberCondition { (Find-CyberControl '设置') -and !$window.Current.BoundingRectangle.IsEmpty } 'dashboard'
    Invoke-CyberControl '设置'
    Wait-CyberCondition { Get-CyberValue '主题' } 'settings'
}
function Close-CyberTest {
    if (!$app -or $app.HasExited) { return }
    $null = & $probe -AppPid $app.Id -Action close
    if (!$app.WaitForExit(15000)) { throw 'The test instance did not exit normally' }
    if ($app.ExitCode -ne 0) { throw "Unexpected application exit code $($app.ExitCode)" }
}
function Get-CyberBounds([string]$Stage) {
    $rows = foreach ($page in '总览','硬件监控','设置') {
        Invoke-CyberControl $page
        Start-Sleep -Milliseconds 550
        # The invisible resize border can vary by one physical pixel at 125% DPI.
        # Compare exact positions inside the document and its full viewport size.
        $document = Find-CyberControl 'CyberGame' Document
        if (!$document) { throw "Missing WebView document on $page" }
        $box = $document.Current.BoundingRectangle
        if ($box.IsEmpty -or $box.Width -le 0 -or $box.Height -le 0) { throw 'Restore the test window for layout verification' }
        foreach ($item in $window.FindAll($descendants, [System.Windows.Automation.Condition]::TrueCondition)) {
            $control = $item.Current
            if ($control.ControlType.ProgrammaticName -notmatch 'Button|ComboBox|CheckBox' -or
                $control.Name -in '硬件实验台','界面主题') { continue }
            $r = $control.BoundingRectangle
            if ($r.IsEmpty -or $r.Width -eq 0) { continue }
            [pscustomobject]@{
                Page=$page; Name=$control.Name; X=$r.X-$box.X; Y=$r.Y-$box.Y; W=$r.Width; H=$r.Height
                ViewWidth=$box.Width; ViewHeight=$box.Height
            }
        }
    }
    if ($rows.Count -lt 60) { throw 'Incomplete layout sample' }
    $rows | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $run "$Stage.json") -Encoding utf8
    $rows
}
function Test-CyberBounds([string]$Stage) {
    $current = @(Get-CyberBounds $Stage)
    $diff = Compare-Object $reference $current -Property Page,Name,X,Y,W,H,ViewWidth,ViewHeight
    if ($diff) { throw "Layout changed in $Stage $(($diff | Select-Object -First 8 | Format-Table | Out-String))" }
    Write-Host "PASS $Stage matched the bounds of $($current.Count) original controls"
}
function Measure-CyberLabForeground {
    # Sample the app and its private test database. Only aggregate counters are recorded.
    $readHistory = @'
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(process.argv[1], {readOnly:true, timeout:3000});
const series = db.prepare('SELECT count(*) AS rows, max(at) AS latest FROM performance_history').get();
const run = db.prepare('SELECT pid, window_state, sampling FROM run_history ORDER BY id DESC LIMIT 1').get();
db.close();
console.log(JSON.stringify({...series,...run}));
'@
    Invoke-CyberControl '设置'
    Select-CyberSkin '午夜航线' '深色'
    Invoke-CyberControl '总览'
    Wait-CyberCondition { Find-CyberControl '暂停监控' } 'monitoring dashboard'
    $csv = Join-Path $run 'foreground.csv'
    $database = Join-Path $data 'nexus.sqlite'
    $clock = [Diagnostics.Stopwatch]::StartNew()
    $startCpu = $app.CPU
    $lastRows = -1
    $checks = 0
    for ($at = 0; ; $at = [Math]::Min($at + 30, $ForegroundSeconds)) {
        $wait = [Math]::Max(0, $at * 1000 - [int]$clock.ElapsedMilliseconds)
        if ($app.WaitForExit($wait)) { throw "Application exited before the $at second sample" }
        $native = & $probe -AppPid $app.Id -Action window-state
        if ($native -ne 'visible') { throw "Expected a visible test window at $at seconds, found $native" }
        $latency = $null
        if ($at -gt 0 -and ($at % 60 -eq 0 -or $at -eq $ForegroundSeconds)) {
            $hop = [Diagnostics.Stopwatch]::StartNew()
            Invoke-CyberControl '硬件监控'
            Wait-CyberCondition { Find-CyberControl '硬件实验台' } 'lab entry'
            Invoke-CyberControl '总览'
            Wait-CyberCondition { Find-CyberControl '暂停监控' } 'return to dashboard'
            $latency = $hop.ElapsedMilliseconds
            $checks++
        }
        $raw = node --disable-warning=ExperimentalWarning -e $readHistory $database
        if ($LASTEXITCODE) { throw 'Could not read sampling evidence' }
        $history = $raw | ConvertFrom-Json
        $app.Refresh()
        [pscustomobject]@{
            scheduled_seconds=$at; wall_seconds=[Math]::Round($clock.Elapsed.TotalSeconds,3)
            pid=$app.Id; app_private_bytes=$app.PrivateMemorySize64
            app_cpu_seconds=[Math]::Round($app.CPU - $startCpu,3)
            native_window=$native; recorded_window=$history.window_state; sampling=$history.sampling
            rows=$history.rows; latest=$history.latest; navigation_ms=$latency
        } | Export-Csv -LiteralPath $csv -NoTypeInformation -Append
        # History is persisted roughly every 10 seconds. A final partial
        # period can be too short for a new row (e.g. a 61-second test).
        if ($history.pid -ne $app.Id -or $history.window_state -ne 'visible' -or !$history.sampling -or
            $history.rows -lt $lastRows -or ($at % 30 -eq 0 -and $history.rows -eq $lastRows)) {
            throw "Foreground history did not progress normally at $at seconds"
        }
        $lastRows = $history.rows
        if ($at % 300 -eq 0) { Write-Host "Foreground $at s, $lastRows history rows, $checks navigation checks" }
        if ($at -eq $ForegroundSeconds) { break }
    }
    Write-Host "PASS Midnight Flight stayed visible at all measurement points for $ForegroundSeconds seconds ($checks navigation checks)"
}
function Test-CyberStressStop {
    # Windows exposes the name set by Rust for each worker. Check actual thread
    # lifetime, independent of whether WebView is still processing UI messages.
    if (!('CyberLabThreads' -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
public static class CyberLabThreads {
    [DllImport("kernel32.dll")] static extern IntPtr OpenThread(uint rights, bool inherit, int tid);
    [DllImport("kernel32.dll")] static extern int GetThreadDescription(IntPtr thread, out IntPtr text);
    [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr text);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    public static int Count(Process app) {
        app.Refresh();
        int result = 0;
        foreach (ProcessThread thread in app.Threads) {
            var handle = OpenThread(0x0800, false, thread.Id);
            if (handle == IntPtr.Zero) continue;
            try {
                IntPtr text;
                if (GetThreadDescription(handle, out text) < 0 || text == IntPtr.Zero) continue;
                try {
                    if (Marshal.PtrToStringUni(text).StartsWith("cybergame-stress-", StringComparison.Ordinal)) result++;
                } finally { LocalFree(text); }
            } finally { CloseHandle(handle); }
        }
        return result;
    }
}
'@
    }
    foreach ($stop in 'button','navigate','minimize') {
        foreach ($label in '15 秒','单线程') {
            if ((Find-CyberControl $label).GetCurrentPattern($toggle).Current.ToggleState -ne 'On') {
                throw "Expected the short single-thread preset before starting ($label)"
            }
        }
        Invoke-CyberControl '开始 CPU 压测'
        Invoke-CyberControl '确认执行'
        Wait-CyberCondition { [CyberLabThreads]::Count($app) -eq 1 } 'single native worker' 3
        $clock = [Diagnostics.Stopwatch]::StartNew()
        switch ($stop) {
            'button' { Invoke-CyberControl '停止压测' }
            'navigate' { Invoke-CyberControl '性能快测' TabItem }
            'minimize' {
                $null = & $probe -AppPid $app.Id -Action minimize
                Wait-CyberCondition { (& $probe -AppPid $app.Id -Action window-state) -eq 'minimized' } 'minimized' 3
            }
        }
        Wait-CyberCondition { [CyberLabThreads]::Count($app) -eq 0 } "native stop on $stop" 3
        Write-Host "PASS native worker stopped on $stop (observed within $($clock.ElapsedMilliseconds) ms)"
        if ($stop -eq 'minimize') { $null = & $probe -AppPid $app.Id -Action restore }
        if ($stop -eq 'navigate') { Invoke-CyberControl '烤机压测' TabItem }
        Wait-CyberCondition { (Find-CyberControl '开始 CPU 压测').Current.IsEnabled } 'ready for next run'
    }
}
try {
    Write-Host "Isolated profile and measurements in $run"
    if ($PreviousExecutable) {
        Start-CyberTest $PreviousExecutable 'before'
        if (Find-CyberControl '界面主题') {
            throw 'PreviousExecutable must predate the theme picker. Omit it to test the current version alone.'
        }
        Set-CyberOption '主题' '浅色'
        Set-CyberOption '刷新频率' '2 秒'
        $reference = @(Get-CyberBounds 'before')
        Close-CyberTest
    }
    Start-CyberTest $Executable 'candidate'
    if ($PreviousExecutable) {
        Confirm-CyberSkin '液态玻璃' '浅色'
        if ((Get-CyberValue '刷新频率') -ne '2 秒') { throw 'Legacy refresh interval lost' }
        Test-CyberBounds 'glass'
    } else {
        Confirm-CyberSkin '液态玻璃' '深色'
        Set-CyberOption '主题' '浅色'
        Set-CyberOption '刷新频率' '2 秒'
        $reference = @(Get-CyberBounds 'glass')
    }
    Select-CyberSkin '云端世博' '浅色'
    Test-CyberBounds 'expo'
    Set-CyberOption '主题' '深色'
    Select-CyberSkin '午夜航线' '深色'
    Test-CyberBounds 'night'
    Set-CyberOption '主题' '浅色'
    Select-CyberSkin '云端世博' '深色'
    Set-CyberOption '主题' '跟随系统'
    Select-CyberSkin '午夜航线' '浅色'
    Set-CyberOption '主题' '深色'
    Close-CyberTest
    if ($PreviousExecutable) {
        Start-CyberTest $PreviousExecutable 'rollback'
        if ((Get-CyberValue '主题') -ne '浅色' -or (Get-CyberValue '刷新频率') -ne '2 秒') { throw 'Legacy settings altered' }
        Set-CyberOption '刷新频率' '5 秒'
        Close-CyberTest
        Write-Host 'PASS previous executable reopened and updated settings'
    }
    Start-CyberTest $Executable 'restart'
    Confirm-CyberSkin '午夜航线' '深色'
    $expected = if ($PreviousExecutable) { '5 秒' } else { '2 秒' }
    if ((Get-CyberValue '刷新频率') -ne $expected) { throw 'Unexpected refresh interval after restart' }
    Select-CyberSkin '液态玻璃' '浅色'
    Select-CyberSkin '云端世博' '跟随系统'
    Write-Host 'PASS independent light, dark and system modes persisted after restart'
    Invoke-CyberControl '硬件监控'
    Invoke-CyberControl '硬件实验台'
    Wait-CyberCondition { Find-CyberControl '重新读取' } 'read-only hardware inventory' 75
    foreach ($tab in '硬件档案','性能快测','烤机压测','屏幕测试','外设测试') {
        if (!(Find-CyberControl $tab TabItem)) { throw "Missing lab tab $tab" }
    }
    if ($QuickChecks) {
        Invoke-CyberControl '性能快测' TabItem
        Invoke-CyberControl '运行 CPU 微基准'
        Wait-CyberCondition { Find-CyberControl '多核加速比' Text } 'CPU result'
        Invoke-CyberControl '64 MiB'
        Invoke-CyberControl '开始内存快检'
        Wait-CyberCondition { Find-CyberControl '校验结果' Text } 'memory result'
        if (!(Find-CyberControl '通过' Text)) { throw 'Check memory test result' }
        Write-Host 'PASS CPU microbenchmark and 64 MiB memory test'
    }
    Invoke-CyberControl '烤机压测' TabItem
    foreach ($trigger in '开始 CPU 压测','打开显卡压测') {
        Invoke-CyberControl $trigger
        if (!(Find-CyberControl '确认执行')) { throw "Confirmation missing on $trigger" }
        Invoke-CyberControl '取消'
    }
    if ($VerifyCpuStop) { Test-CyberStressStop }
    Invoke-CyberControl '屏幕测试' TabItem
    Invoke-CyberControl '开始屏幕巡检'
    foreach ($slide in '纯黑','纯白','红色','绿色','蓝色','中灰','灰阶渐变','彩色渐变','棋盘格','1px 网格') {
        Wait-CyberCondition { Find-CyberControl $slide Text } "screen slide $slide"
        Invoke-CyberControl '下一步 →'
    }
    Invoke-CyberControl '退出 Esc'
    Invoke-CyberControl '开始运动测试'
    Invoke-CyberControl '退出 Esc'
    Invoke-CyberControl '外设测试' TabItem
    foreach ($tool in '键盘测试','鼠标测试') {
        Invoke-CyberControl "开始$tool"
        Invoke-CyberControl "退出$tool"
    }
    Invoke-CyberControl '硬件监控'
    Wait-CyberCondition { Find-CyberControl '硬件实验台' } 'return to hardware page'
    Write-Host 'PASS inventory, confirmation dialogs, 10 screen slides, motion and input overlays'
    if ($ForegroundSeconds) { Measure-CyberLabForeground }
    Close-CyberTest
} finally {
    if ($app -and !$app.HasExited) { Close-CyberTest }
}
