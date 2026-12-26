param(
    [Parameter(Mandatory=$true)][string]$Executable,
    [string]$Artifacts = "verification-local",
    [int]$Port = 18943,
    [switch]$Isolated,
    [switch]$RecycleReadOnly,
    [switch]$RecycleFixture,
    [switch]$ProcessEvidence,
    [switch]$ScheduledStartup,
    [switch]$DesktopLifecycle,
    [switch]$WindowControls,
    [switch]$RequireDesktopShell,
    [switch]$BackgroundSoak,
    [switch]$DiagnosticProgress,
    [switch]$OptimizationProtection,
    [switch]$GameRetention,
    [switch]$GameRestart,
    [switch]$Notifications,
    [switch]$AuditRetention,
    [switch]$MinimizeBeforeClose,
    [switch]$HistoryPaging,
    [switch]$StartupSampling,
    [switch]$GpuSensors,
    [switch]$CacheProcessVisibility,
    [switch]$EdgeCache,
    [switch]$WindowLayouts,
    [switch]$Walkthrough,
    [switch]$DashboardNetwork,
    [switch]$SamplingMotion,
    [switch]$SoftwareLocation,
    [switch]$MsiUninstall,
    [switch]$ProcessNetwork,
    [switch]$EpicDetection,
    [switch]$EpicPreviewDetection,
    [string]$DiskSpd,
    [uint32]$ExpectedSteamPid,
    [uint32]$ExpectedSteamAppId,
    [switch]$SteamCatalog,
    [ValidateRange(1,4294967295)][uint32]$ExpectedEpicPreviewCount,
    [ValidateRange(1,4294967295)][uint32]$ExpectedEpicPid,
    [ValidateRange(12, 3600)][int]$MeasureSeconds = 12
)
$ErrorActionPreference = "Stop"
function Assert-DebugPortAvailable([int]$Number) {
    if ([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners().Port -contains $Number) {
        throw "WebView2 debug port $Number is in use. Choose an unused port."
    }
}
Assert-DebugPortAvailable $Port
$checkWindow = $DesktopLifecycle -or $WindowControls
$app = $null
$child = $null
$networkChild = $null
$epicSibling = $null
$argument = $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS
$Executable = (Resolve-Path -LiteralPath $Executable).Path
$Artifacts = (New-Item -ItemType Directory -Path $Artifacts -Force).FullName
$suffix = [guid]::NewGuid().ToString("N")
$originalLocal = $env:LOCALAPPDATA
$originalRoaming = $env:APPDATA
$originalProgramData = $env:ProgramData
$diskEvidence = ![string]::IsNullOrEmpty($DiskSpd)
$steamDetection = $ExpectedSteamPid -ne 0 -and $ExpectedSteamAppId -ne 0
if (($ExpectedSteamPid -ne 0) -xor ($ExpectedSteamAppId -ne 0)) { throw "Provide both Steam fixture identifiers." }
$epicFixture = $EpicDetection -or $EpicPreviewDetection
$epicCatalog = $ExpectedEpicPreviewCount -gt 0
if ($ExpectedEpicPid -and !$epicCatalog) { throw 'ExpectedEpicPid requires ExpectedEpicPreviewCount.' }
$focused = $OptimizationProtection -or $DiagnosticProgress -or $DashboardNetwork -or $Walkthrough -or $RecycleReadOnly -or $RecycleFixture -or $ProcessEvidence -or $ScheduledStartup -or $checkWindow -or $BackgroundSoak -or $GameRestart -or $steamDetection -or $SteamCatalog -or $Notifications -or $AuditRetention -or $GameRetention -or $HistoryPaging -or $StartupSampling -or $GpuSensors -or $CacheProcessVisibility -or $EdgeCache -or $WindowLayouts -or $SamplingMotion -or $SoftwareLocation -or $MsiUninstall -or $ProcessNetwork -or $epicFixture -or $epicCatalog -or $diskEvidence
$modeCount = @($OptimizationProtection,$DiagnosticProgress,$DashboardNetwork,$Walkthrough,$Isolated,$RecycleReadOnly,$RecycleFixture,$ProcessEvidence,$ScheduledStartup,$DesktopLifecycle,$WindowControls,$BackgroundSoak,$GameRestart,$steamDetection,$SteamCatalog,$Notifications,$AuditRetention,$GameRetention,$HistoryPaging,$StartupSampling,$GpuSensors,$CacheProcessVisibility,$EdgeCache,$WindowLayouts,$SamplingMotion,$SoftwareLocation,$MsiUninstall,$ProcessNetwork,$EpicDetection,$EpicPreviewDetection,$epicCatalog,$diskEvidence).Where({ $_ }).Count
if ($modeCount -gt 1) {
    throw "Choose one verification mode."
}
if ($EpicPreviewDetection) {
    # A registered launcher journal takes precedence over the fixture in LOCALAPPDATA.
    $registered = Get-ItemPropertyValue -LiteralPath 'HKCU:\Software\Epic Games\EpicGamesLauncher' -Name AppDataPath -ErrorAction SilentlyContinue
    if ($registered -and (Test-Path -LiteralPath (Join-Path $registered 'installations.jsonl') -PathType Leaf)) {
        throw 'An Epic Preview journal is registered. Use a clean test account for EpicPreviewDetection or ExpectedEpicPreviewCount for the real catalog.'
    }
}
if ($RequireDesktopShell -and !$checkWindow) { throw 'RequireDesktopShell requires DesktopLifecycle or WindowControls.' }
if ($MinimizeBeforeClose -and !($AuditRetention -or $GameRestart)) {
    throw 'MinimizeBeforeClose requires AuditRetention or GameRestart.'
}
$windowProbe = Join-Path $PSScriptRoot 'windows-desktop-probe.ps1'
if ($focused) {
    $dataDir = Join-Path $Artifacts "focused-$suffix"
    if ($CacheProcessVisibility -or $EdgeCache -or $DiagnosticProgress -or $OptimizationProtection) {
        $env:LOCALAPPDATA = Join-Path $dataDir "local"
        $env:APPDATA = Join-Path $dataDir "roaming"
    }
} elseif ($Isolated) {
    $sandbox = Join-Path $Artifacts "run-$suffix"
    $env:LOCALAPPDATA = Join-Path $sandbox "local"
    $env:APPDATA = Join-Path $sandbox "roaming"
    $null = New-Item -ItemType Directory -Path (Join-Path $env:LOCALAPPDATA "Temp") -Force
    $startup = Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs\Startup"
    $dataDir = Join-Path $sandbox "nexus"
} else {
    $startup = [Environment]::GetFolderPath("Startup")
    $dataDir = Join-Path $env:LOCALAPPDATA "com.nexus.optimize"
}
$tempPath = Join-Path $env:LOCALAPPDATA "Temp\nexus-verify-$suffix.tmp"
$shortcutPath = if (!$focused) { Join-Path $startup "NEXUS verification $suffix.lnk" }
$extraShortcuts = @()
$loginRegistry = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$loginRegistryNative = 'HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Run'
$initialLoginEntry = if ($DesktopLifecycle) {
    [Microsoft.Win32.Registry]::GetValue($loginRegistryNative,'com.nexus.optimize',$null)
}
$childPath = Join-Path $Artifacts "NexusRuntimeFixture-$suffix.exe"
$resourceScript = Join-Path $Artifacts "NexusMemoryFixture-$suffix.cjs"
$networkExecutable = Join-Path $Artifacts "CyberGameNetworkFixture-$suffix.exe"
$networkFixture = Join-Path $Artifacts "CyberGameNetworkFixture-$suffix.json"
$recycledPath = Join-Path $Artifacts "NexusRecycleFixture-$suffix"
$diskFixture = Join-Path $Artifacts "CyberGameDiskFixture-$suffix.bin"
function Get-AppSamples([int]$RootId) {
    $all = @(Get-CimInstance Win32_Process -Filter "Name = 'msedgewebview2.exe'")
    $known = [Collections.Generic.HashSet[int]]::new()
    [void]$known.Add($RootId)
    do {
        $count = $known.Count
        foreach ($entry in $all) {
            if ($known.Contains($entry.ParentProcessId)) { [void]$known.Add($entry.ProcessId) }
        }
    } while ($count -ne $known.Count)
    Get-Process -Id @($known) -ErrorAction SilentlyContinue
}
try {
    if ($Isolated -or $ProcessNetwork) {
        Copy-Item -LiteralPath (Get-Command node.exe -CommandType Application).Source -Destination $networkExecutable
        $networkScript = Join-Path $PSScriptRoot "process-network-fixture.mjs"
        $networkChild = Start-Process -FilePath $networkExecutable -ArgumentList "`"$networkScript`"" -WindowStyle Hidden -PassThru -RedirectStandardOutput $networkFixture
    }
    if ($GameRestart -or $Notifications -or $AuditRetention -or $GameRetention -or $HistoryPaging -or $StartupSampling) {
        $phases = if ($GameRetention) { @("recordings-settings","recordings-restart") } elseif ($StartupSampling) { @("sampling-settings","sampling-restart") } elseif ($HistoryPaging) { @("history-paging") } elseif ($AuditRetention) { @("audit-settings","audit-restart") } elseif ($Notifications) { @("notifications-settings","notifications-restart") } else { @("game-settings","game-interrupt","game-recover","game-clean-exit") }
        foreach ($phase in $phases) {
            Assert-DebugPortAvailable $Port
            $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=$Port --remote-debugging-address=127.0.0.1"
            $app = Start-Process -FilePath $Executable -ArgumentList "--data-dir `"$dataDir`"" -WindowStyle Hidden -PassThru -RedirectStandardError (Join-Path $Artifacts "$phase.log")
            # Retain the process handle so Windows PowerShell can read ExitCode after exit.
            $null = $app.Handle
            $phaseArg = if ($phase -eq "sampling-restart") { ([DateTimeOffset]$app.StartTime).ToUnixTimeMilliseconds() } elseif ($AuditRetention -or $GameRetention -or $HistoryPaging -or $GameRestart) { Join-Path $dataDir "nexus.sqlite" } else { "-" }
            $phaseScreenshot = if ($phase -eq "recordings-settings") { Join-Path $Artifacts "recordings-confirmation.png" } elseif ($HistoryPaging) { Join-Path $Artifacts "diagnostic-history.png" } elseif ($phase -eq "game-settings") { Join-Path $Artifacts "recording-target.png" } elseif ($phase -eq "audit-settings") { Join-Path $Artifacts "paused-diagnosis.png" } else { "-" }
            node (Join-Path $PSScriptRoot "verify-windows.mjs") $Port $phaseArg "-" $app.Id $phaseScreenshot "-" $phase
            if ($LASTEXITCODE -ne 0) { throw "$phase verification failed" }
            if ($phase -eq "game-interrupt") {
                Stop-Process -Id $app.Id
            } else {
                # Process.CloseMainWindow can select Tao's untitled event window when minimized.
                if ($MinimizeBeforeClose) {
                    $null = & $windowProbe -AppPid $app.Id -Action minimize
                    $timer = [Diagnostics.Stopwatch]::StartNew()
                    do {
                        Start-Sleep -Milliseconds 100
                        $state = & $windowProbe -AppPid $app.Id -Action window-state
                    } while ($state -ne 'minimized' -and $timer.ElapsedMilliseconds -lt 5000)
                    if ($state -ne 'minimized') { throw "Window did not minimize ($phase, $state)" }
                } else {
                    $state = & $windowProbe -AppPid $app.Id -Action window-state
                }
                $timer = [Diagnostics.Stopwatch]::StartNew()
                $null = & $windowProbe -AppPid $app.Id -Action close
            }
            if (!$app.WaitForExit(8000)) { throw "Test application did not exit ($phase)" }
            if ($phase -ne "game-interrupt" -and $app.ExitCode -ne 0) { throw "Test application did not close cleanly ($phase, exit code '$($app.ExitCode)')" }
            if ($phase -ne "game-interrupt") { "PASS $phase closed from $state in $($timer.ElapsedMilliseconds) ms" }
            $app.Dispose()
            $app = $null
            $Port++
        }
        return
    }
    if ($focused) {
        if ($Walkthrough) {
            $env:LOCALAPPDATA = Join-Path $dataDir "local"
            $env:APPDATA = Join-Path $dataDir "roaming"
            $null = New-Item -ItemType Directory -Path (Join-Path $env:LOCALAPPDATA 'Temp'),$env:APPDATA
        }
        if ($diskEvidence) {
            $DiskSpd = (Resolve-Path -LiteralPath $DiskSpd).Path
            $stream = [IO.File]::Open($diskFixture, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write)
            try {
                $block = [byte[]]::new(4MB)
                [Security.Cryptography.RandomNumberGenerator]::Fill($block)
                for ($index=0; $index -lt 16; $index++) { $stream.Write($block, 0, $block.Length) }
                $stream.Flush($true)
            } finally { $stream.Dispose() }
        }
        if ($epicCatalog) {
            # Leave LOCALAPPDATA and registry untouched. Exclude legacy manifests from the comparison.
            $env:ProgramData = Join-Path $dataDir "ProgramData"
        }
        if ($epicFixture) {
            $env:ProgramData = Join-Path $dataDir "ProgramData"
            $gameRoot = (New-Item -ItemType Directory -Path (Join-Path $dataDir "Epic Fixture") -Force).FullName
            $childPath = Join-Path $gameRoot "Game.exe"
            $siblingPath = Join-Path $gameRoot "Helper.exe"
            $ping = Join-Path $env:SystemRoot "System32/ping.exe"
            Copy-Item -LiteralPath $ping -Destination $childPath
            Copy-Item -LiteralPath $ping -Destination $siblingPath
            if ($EpicPreviewDetection) {
                $env:LOCALAPPDATA = Join-Path $dataDir "LocalAppData"
                $catalogRoot = (New-Item -ItemType Directory -Path (Join-Path $env:LOCALAPPDATA "com.epicgames.eglv2") -Force).FullName
                @(
                    @{version=1;entries=0}
                    @{installationId="game";complete=$false}
                    @{installationId="game";complete=$true;dir=$gameRoot;platform="Windows";artifactId="CyberGameFixture";launchExecutable="Game.exe"}
                    @{installationId="helper";complete=$true;dir=$gameRoot;platform="Windows";artifactId="RemovedFixture";launchExecutable="Helper.exe"}
                    @{installationId="helper";deleted=$true}
                ) | ForEach-Object { ConvertTo-Json -InputObject $_ -Compress } |
                    Set-Content -LiteralPath (Join-Path $catalogRoot "installations.jsonl") -Encoding utf8
            } else {
                $manifestRoot = (New-Item -ItemType Directory -Path (Join-Path $env:ProgramData "Epic/EpicGamesLauncher/Data/Manifests") -Force).FullName
                $item = @{AppName="CyberGameFixture";DisplayName="Epic Verification Game";InstallLocation=$gameRoot;LaunchExecutable="Game.exe";bIsIncompleteInstall=$false}
                $item | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $manifestRoot "game.item") -Encoding utf8
                $item.LaunchExecutable = "Helper.exe"
                $item.bIsIncompleteInstall = $true
                $item | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $manifestRoot "incomplete.item") -Encoding utf8
                $item.LaunchExecutable = "..\outside.exe"
                $item.bIsIncompleteInstall = $false
                $item | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $manifestRoot "traversal.item") -Encoding utf8
            }
            $child = Start-Process -FilePath $childPath -ArgumentList "-t","127.0.0.1" -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $gameRoot "game.log")
            $epicSibling = Start-Process -FilePath $siblingPath -ArgumentList "-t","127.0.0.1" -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $gameRoot "helper.log")
        }
        if ($RecycleFixture) {
            [IO.File]::WriteAllText($recycledPath,'CyberGame disposable recycle fixture')
            Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class RecycleFixtureOperation {
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
    private struct Operation {
        public IntPtr Owner;
        public uint Function;
        public IntPtr From;
        public IntPtr To;
        public ushort Flags;
        public int Aborted;
        public IntPtr Names;
        public IntPtr Title;
    }
    [DllImport("shell32.dll", CharSet=CharSet.Unicode)]
    private static extern int SHFileOperation(ref Operation operation);
    public static bool Recycle(string path) {
        var input = Marshal.StringToHGlobalUni(path + "\0");
        try {
            var op = new Operation { Function=3, From=input, Flags=0x0454 };
            return SHFileOperation(ref op)==0 && op.Aborted==0;
        } finally { Marshal.FreeHGlobal(input); }
    }
}
'@
            if (![RecycleFixtureOperation]::Recycle($recycledPath) -or (Test-Path -LiteralPath $recycledPath)) {
                throw "Windows could not recycle the disposable test file."
            }
        }
        $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=$Port --remote-debugging-address=127.0.0.1"
        $app = Start-Process -FilePath $Executable -ArgumentList "--data-dir `"$dataDir`"" -WindowStyle Hidden -PassThru -RedirectStandardError (Join-Path $Artifacts "recycle-console.log")
        if ($Walkthrough) {
            $output = Join-Path $Artifacts "CyberGame-$suffix.html"
            node (Join-Path $PSScriptRoot "verify-windows.mjs") $Port "-" "-" $app.Id $output "-" "walkthrough"
            if ($LASTEXITCODE) { throw "Walkthrough failed" }
            $null = & $windowProbe -AppPid $app.Id -Action close
            if (!$app.WaitForExit(15000)) { throw "Walkthrough window did not exit" }
            "PASS local walkthrough $output"
            return
        }
        if ($BackgroundSoak) {
            $null = $app.Handle
            $csv = Join-Path $Artifacts "background-measurement.csv"
            # Load the native probe once, outside the measurement interval.
            $null = & $windowProbe -AppPid $app.Id -Action window-state
            foreach ($mode in @("live","paused")) {
                $sampleFile = Join-Path $dataDir "background-$mode.json"
                node (Join-Path $PSScriptRoot "verify-windows.mjs") $Port $sampleFile "-" $app.Id "-" "$mode-start" "background-soak"
                if ($LASTEXITCODE -ne 0) { throw "Background $mode setup failed" }
                $started = @{}
                Get-AppSamples $app.Id | ForEach-Object { $started[$_.Id] = $_.CPU }
                $checks = 0
                $firstChangeMs = $null
                $firstState = $null
                $clock = [Diagnostics.Stopwatch]::StartNew()
                # A briefly restored window can refresh the dashboard even if both
                # endpoint probes report minimized. Record it without moving the window.
                do {
                    try {
                        if ($app.HasExited) { throw 'Process exited' }
                        $state = [NexusDesktopProbe]::Invoke($app.Id, 'window-state')
                    } catch {
                        # A window can disappear just before the process exits.
                        if (!$app.WaitForExit(2000)) { throw }
                        $code = '0x{0:X8}' -f $app.ExitCode
                        $exitTime = $app.ExitTime.ToUniversalTime().ToString('o')
                        $detail = "CyberGame PID $($app.Id) exited during background $mode at $exitTime with code $code after $checks checks"
                        if ($null -ne $firstChangeMs) { $detail += ", first $firstState at $firstChangeMs ms" }
                        $console = Get-Content -LiteralPath (Join-Path $Artifacts 'recycle-console.log') -Tail 10 -ErrorAction SilentlyContinue
                        if ($console) { $detail += "`nApplication stderr:`n" + ($console -join "`n") }
                        throw $detail
                    }
                    $checks++
                    if ($state -ne 'minimized' -and $null -eq $firstChangeMs) {
                        $firstChangeMs = $clock.ElapsedMilliseconds
                        $firstState = $state
                    }
                    $remaining = $MeasureSeconds * 1000 - $clock.ElapsedMilliseconds
                    if ($remaining -gt 0) { Start-Sleep -Milliseconds ([Math]::Min(200L, $remaining)) }
                } while ($remaining -gt 0)
                $samples = @(Get-AppSamples $app.Id)
                $cpu = ($samples | ForEach-Object { $_.CPU - [double]($started[$_.Id]) } | Measure-Object -Sum).Sum
                [pscustomobject]@{
                    mode=$mode
                    wall_seconds=[Math]::Round($clock.Elapsed.TotalSeconds,3)
                    cpu_seconds=[Math]::Round($cpu,3)
                    private_bytes=($samples | Measure-Object -Property PrivateMemorySize64 -Sum).Sum
                    processes=$samples.Count
                    window_checks=$checks
                    first_non_minimized_ms=$firstChangeMs
                    first_non_minimized_state=$firstState
                } | Export-Csv -LiteralPath $csv -NoTypeInformation -Append:($mode -eq "paused")
                if ($null -ne $firstChangeMs) {
                    throw "Background $mode measurement interrupted: window was $firstState at $firstChangeMs ms"
                }
                node (Join-Path $PSScriptRoot "verify-windows.mjs") $Port $sampleFile "-" $app.Id "-" "$mode-end" "background-soak"
                if ($LASTEXITCODE -ne 0) { throw "Background $mode verification failed" }
            }
            return
        }
        $profile = if ($OptimizationProtection) { "optimization-protection" } elseif ($DiagnosticProgress) { "diagnostic-progress" } elseif ($EdgeCache) { "edge-cache" } elseif ($DashboardNetwork) { "dashboard-network" } elseif ($RecycleReadOnly) { "recycle" } elseif ($RecycleFixture) { "recycle-fixture" } elseif ($ProcessEvidence) { "process-evidence" } elseif ($WindowControls) { "window-controls" } elseif ($DesktopLifecycle) { "desktop-lifecycle" } elseif ($CacheProcessVisibility) { "cache-process-visibility" } elseif ($GpuSensors) { "gpu-sensors" } elseif ($WindowLayouts) { "window-layouts" } elseif ($SamplingMotion) { "motion-traffic" } elseif ($steamDetection) { "steam-detection" } elseif ($SteamCatalog) { "steam-catalog" } elseif ($SoftwareLocation) { "software-location" } elseif ($MsiUninstall) { "msi-uninstall" } elseif ($ProcessNetwork) { "process-network" } elseif ($epicCatalog) { "epic-preview-catalog" } elseif ($EpicPreviewDetection) { "epic-preview-detection" } elseif ($EpicDetection) { "epic-detection" } elseif ($diskEvidence) { "disk-evidence" } else { "scheduled-startup" }
        if ($ProcessEvidence) {
            Copy-Item -LiteralPath (Get-Command node.exe -CommandType Application).Source -Destination $childPath
            [IO.File]::WriteAllText($resourceScript,@'
const fs = require('node:fs');
const hold = [];
const grow = () => { if (hold.length < 11) hold.push(Buffer.alloc(24 * 1024 * 1024, 23)); };
grow();
const memoryTimer = setInterval(grow, 4500);
const trigger = setInterval(() => {
  if (!fs.existsSync(__filename + '.cpu')) return;
  clearInterval(trigger);
  clearInterval(memoryTimer);
  const until = Date.now() + 43000;
  while (Date.now() < until) Math.sqrt(Math.random());
  fs.writeFileSync(__filename + '.idle', 'idle');
  setTimeout(() => process.exit(0), 20000);
}, 100);
'@)
            $child = Start-Process -FilePath $childPath -ArgumentList "`"$resourceScript`"" -WindowStyle Hidden -PassThru -RedirectStandardError (Join-Path $Artifacts "memory-fixture.log")
        }
        $fixturePid = if ($checkWindow -or $SteamCatalog) { $app.Id } elseif ($child) { $child.Id } elseif ($steamDetection) { $ExpectedSteamPid } else { "-" }
        $fixtureArg = if ($DiagnosticProgress -or $OptimizationProtection) { $dataDir } elseif ($DesktopLifecycle) { $Executable } elseif ($RecycleFixture) {$recycledPath} elseif ($diskEvidence) { $diskFixture } elseif ($ProcessEvidence) { $resourceScript } else { "-" }
        $fixtureInfo = if ($steamDetection) { $ExpectedSteamAppId } elseif ($epicFixture) { $epicSibling.Id } elseif ($diskEvidence) { $DiskSpd } elseif ($RequireDesktopShell) { 'require-shell' } else { "-" }
        $focusScreenshot = if ($GpuSensors -or $DiagnosticProgress -or $OptimizationProtection) { Join-Path $Artifacts "$profile.png" } elseif ($diskEvidence) { Join-Path $Artifacts "disk-diagnostic.png" } elseif ($ProcessEvidence) { Join-Path $Artifacts "cpu-diagnostic.png" } elseif ($ScheduledStartup) { Join-Path $Artifacts "scheduled-startup.png" } else { "-" }
        if ($epicCatalog) {
            $fixturePid = $ExpectedEpicPid
            $fixtureInfo = $ExpectedEpicPreviewCount
        }
        node (Join-Path $PSScriptRoot "verify-windows.mjs") $Port $fixtureArg "-" $fixturePid $focusScreenshot $fixtureInfo $profile $networkFixture
        if ($LASTEXITCODE -ne 0) { throw "$profile verification failed" }
        if ($checkWindow) {
            if (!$app.WaitForExit(8000) -or $app.ExitCode -ne 0) { throw "Default window close did not exit cleanly." }
            "PASS normal window close exits the process"
        }
        return
    }
    [IO.File]::WriteAllText($tempPath, "NEXUS disposable verification fixture")
    [IO.File]::SetLastWriteTimeUtc($tempPath, [datetime]::UtcNow.AddDays(-3))
    New-Item -ItemType Directory -Path $startup -Force | Out-Null
    $shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($shortcutPath)
    $shortcut.TargetPath = Join-Path $env:SystemRoot "System32\notepad.exe"
    $shortcut.Save()
    if ($Isolated) {
        $shell = New-Object -ComObject WScript.Shell
        $unsignedPath = Join-Path $startup "NEXUS verification $suffix unsigned.lnk"
        $missingPath = Join-Path $startup "NEXUS verification $suffix missing.lnk"
        $extraShortcuts = @($unsignedPath,$missingPath)
        $unsignedShortcut=$shell.CreateShortcut($unsignedPath)
        $unsignedShortcut.TargetPath=$Executable
        $unsignedShortcut.Save()
        $missingShortcut=$shell.CreateShortcut($missingPath)
        $missingShortcut.TargetPath=Join-Path $Artifacts "NexusMissingFixture-$suffix.exe"
        $missingShortcut.Save()
    }
    $userProfile = (Resolve-Path -LiteralPath $env:USERPROFILE).Path.TrimEnd('\') + '\'
    if (!$childPath.StartsWith($userProfile,[StringComparison]::OrdinalIgnoreCase)) {
        $childPath = Join-Path $userProfile (Split-Path -Leaf $childPath)
    }
    Copy-Item -LiteralPath (Join-Path $env:SystemRoot "System32\ping.exe") -Destination $childPath
    $child = Start-Process -FilePath $childPath -ArgumentList @("-t","127.0.0.1") -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $Artifacts "fixture-console.log")
    $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=$Port --remote-debugging-address=127.0.0.1"
    $launch = @{FilePath=$Executable; WindowStyle="Hidden"; PassThru=$true; RedirectStandardError=(Join-Path $Artifacts "app-console.log")}
    if ($Isolated) { $launch.ArgumentList = "--data-dir `"$dataDir`"" }
    $app = Start-Process @launch
    $null = $app.Handle
    $memory = (Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory
    $fixtureScope = if ($Isolated) { "isolated" } else { "standard" }
    node (Join-Path $PSScriptRoot "verify-windows.mjs") $Port $tempPath $shortcutPath $child.Id (Join-Path $Artifacts "dashboard.png") $memory $fixtureScope $networkFixture
    if ($LASTEXITCODE -ne 0) {
        $detail = "WebView2 verification failed with exit code $LASTEXITCODE"
        if ($app.WaitForExit(2000)) {
            $detail += ("; CyberGame PID {0} exited at {1:o} with code 0x{2:X8}" -f $app.Id, $app.ExitTime.ToUniversalTime(), $app.ExitCode)
        } else {
            $detail += "; CyberGame PID $($app.Id) was still running before cleanup"
        }
        throw $detail
    }
    if (!$child.HasExited) { throw "The verification process is still running" }
    $before = @{}
    $initial = @(Get-AppSamples $app.Id)
    $initial | ForEach-Object { $before[$_.Id] = $_.CPU }
    $privateBytes = ($initial | Measure-Object -Property PrivateMemorySize64 -Sum).Sum
    "MEASUREMENT start: $privateBytes private bytes"
    $measurement = [Diagnostics.Stopwatch]::StartNew()
    $measurementFile = Join-Path $Artifacts "resource-measurement.csv"
    if ($MeasureSeconds -gt 12) {
        $windowState=& $windowProbe -AppPid $app.Id -Action window-state
        [pscustomobject]@{wall_seconds=0;cpu_seconds=0;private_bytes=$privateBytes;pids=($initial.Id -join ",");native_window=$windowState} |
            Export-Csv -LiteralPath $measurementFile -NoTypeInformation
        if ($windowState -ne 'visible') {
            throw "Foreground measurement requires a visible test window. PID $($app.Id) was $windowState at the start."
        }
    }
    $elapsed = 0
    while ($elapsed -lt $MeasureSeconds) {
        $step = [Math]::Min(30, $MeasureSeconds - $elapsed)
        Start-Sleep -Seconds $step
        $elapsed += $step
        $app.Refresh()
        if ($app.HasExited) {
            $code = '0x{0:X8}' -f $app.ExitCode
            $exitTime = $app.ExitTime.ToUniversalTime().ToString('o')
            $console = Get-Content -LiteralPath $launch.RedirectStandardError -Tail 10 -ErrorAction SilentlyContinue
            $detail = "CyberGame PID $($app.Id) exited during resource measurement at $exitTime with code $code"
            if ($console) { $detail += "`nApplication stderr:`n" + ($console -join "`n") }
            throw $detail
        }
        $samples = @(Get-AppSamples $app.Id)
        $cpuSeconds = ($samples | ForEach-Object { $_.CPU - [double]($before[$_.Id]) } | Measure-Object -Sum).Sum
        $privateBytes = ($samples | Measure-Object -Property PrivateMemorySize64 -Sum).Sum
        "MEASUREMENT CyberGame host and {0} WebView2 descendants after {1}s: CPU seconds {2:N3}, total private bytes {3}" -f ($samples.Count-1), $elapsed, $cpuSeconds, $privateBytes
        if ($MeasureSeconds -gt 12) {
            $windowState=& $windowProbe -AppPid $app.Id -Action window-state
            [pscustomobject]@{
                wall_seconds=[Math]::Round($measurement.Elapsed.TotalSeconds,3)
                cpu_seconds=[Math]::Round($cpuSeconds,3)
                private_bytes=$privateBytes
                pids=($samples.Id -join ",")
                native_window=$windowState
            } | Export-Csv -LiteralPath $measurementFile -NoTypeInformation -Append
            # A minimized WebView can still return document.visibilityState=visible.
            # Do not navigate or blame a suspended process table for a timeout.
            if ($windowState -ne 'visible') {
                throw "Foreground measurement interrupted after $elapsed seconds. PID $($app.Id) was $windowState. Use -BackgroundSoak to measure minimized operation."
            }
            if ($elapsed % 60 -eq 0 -or $elapsed -eq $MeasureSeconds) {
                node (Join-Path $PSScriptRoot "verify-windows.mjs") $Port "-" "-" $app.Id "-" $elapsed "soak-response"
                if ($LASTEXITCODE -ne 0) { throw "Responsiveness verification failed after $elapsed seconds" }
            }
        }
    }
} finally {
    $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = $argument
    $env:LOCALAPPDATA = $originalLocal
    $env:APPDATA = $originalRoaming
    $env:ProgramData = $originalProgramData
    foreach ($process in @($app,$child,$networkChild,$epicSibling)) {
        if ($process -and !$process.HasExited) {
            if ($process -eq $app) {
                try { $null = & $windowProbe -AppPid $app.Id -Action close }
                catch { Write-Warning "Could not close the CyberGame test window during cleanup: $_" }
                [void]$process.WaitForExit(3000)
            } elseif ($process.CloseMainWindow()) { [void]$process.WaitForExit(3000) }
            if (!$process.HasExited) {
                Stop-Process -Id $process.Id -ErrorAction SilentlyContinue
                [void]$process.WaitForExit(4000)
            }
        }
    }
    if ($epicFixture) {
        foreach ($path in @($childPath,$siblingPath)) {
            if ($path -and (Test-Path -LiteralPath $path -PathType Leaf)) { Remove-Item -LiteralPath $path }
        }
    }
    if ($Isolated -or $ProcessNetwork) {
        foreach ($path in @($networkExecutable,$networkFixture)) {
            if (Test-Path -LiteralPath $path -PathType Leaf) { Remove-Item -LiteralPath $path }
        }
    }
    if (!$focused) {
        $backup = Join-Path $dataDir "disabled-startup\NEXUS verification $suffix.lnk"
        foreach ($path in @($tempPath,$shortcutPath,$backup,$childPath) + $extraShortcuts) {
            if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path }
        }
    }
    if ($ProcessEvidence) {
        foreach ($path in @($resourceScript,"$resourceScript.cpu","$resourceScript.idle",$childPath)) {
            if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path }
        }
    }
    if ($RecycleFixture -and (Test-Path -LiteralPath $recycledPath)) { Remove-Item -LiteralPath $recycledPath }
    if ($diskEvidence -and (Test-Path -LiteralPath $diskFixture -PathType Leaf)) { Remove-Item -LiteralPath $diskFixture }
    if ($DesktopLifecycle -and $null -eq $initialLoginEntry) {
        $entry = [Microsoft.Win32.Registry]::GetValue($loginRegistryNative,'com.nexus.optimize',$null)
        if ($entry -ceq ('"' + $Executable + '"')) {
            Remove-ItemProperty -LiteralPath $loginRegistry -Name 'com.nexus.optimize'
        }
    }
}
