param(
    [Parameter(Mandatory=$true)][string]$Installer,
    [switch]$Isolated,
    [switch]$UseDefaultInstallPath,
    [switch]$VerifyBrandIcons,
    [switch]$InstallerOnly,
    [switch]$DefaultProfileSmoke,
    [switch]$NativeWindowSmoke,
    [ValidateRange(0,3600)][int]$LabForegroundSeconds = 0,
    [switch]$OnlineReleaseSmoke,
    [switch]$StartupRegistrySmoke,
    [switch]$HistoryExportSmoke,
    [switch]$GameDetectionSmoke,
    [switch]$AdminMaintenanceSmoke,
    [switch]$ScheduledStartupSmoke,
    [switch]$RecycleSmoke,
    [switch]$StartupSamplingSmoke,
    [switch]$GpuSensorsSmoke,
    [switch]$CacheProcessVisibilitySmoke,
    [switch]$MsiUninstallSmoke,
    [switch]$DesktopLifecycleSmoke,
    [switch]$ShellIntegrationSmoke,
    [switch]$MissingInstallDirectorySmoke,
    [switch]$WizardRepairSmoke,
    [switch]$UpgradeDefaultProfileSmoke,
    [string]$PreviousInstaller,
    [ValidateRange(1,120)][int]$DataPhaseExitTimeoutSeconds = 8
)
$ErrorActionPreference = "Stop"
$testDefaultProfile = $DefaultProfileSmoke -or $NativeWindowSmoke
if ($UpgradeDefaultProfileSmoke -and (!$PreviousInstaller -or !$InstallerOnly -or
    !($UseDefaultInstallPath -or $MissingInstallDirectorySmoke))) {
    throw 'UpgradeDefaultProfileSmoke requires PreviousInstaller, InstallerOnly and either UseDefaultInstallPath or MissingInstallDirectorySmoke.'
}
if ($ShellIntegrationSmoke -and ($PreviousInstaller -or $Isolated -or $UseDefaultInstallPath -or $InstallerOnly -or $testDefaultProfile)) {
    throw "ShellIntegrationSmoke needs a fresh generated installation and its own application profile."
}
if ($WizardRepairSmoke -and !$MissingInstallDirectorySmoke) {
    throw 'WizardRepairSmoke requires MissingInstallDirectorySmoke on a disposable desktop.'
}
if ($MissingInstallDirectorySmoke) {
    if (!$PreviousInstaller -or $Isolated -or $UseDefaultInstallPath) {
        throw "MissingInstallDirectorySmoke requires PreviousInstaller and a generated install path."
    }
    if ((Test-Path -LiteralPath "HKCU:/Software/nexus/CyberGame") -or
        (Test-Path -LiteralPath (Join-Path $env:LOCALAPPDATA "CyberGame"))) {
        throw "Use a fresh profile without a saved install location or default installation."
    }
}
if ($Isolated -and $UseDefaultInstallPath) {
    throw "Choose either workspace isolation or the default Windows install path."
}
if ($testDefaultProfile -and (!$UseDefaultInstallPath -or $InstallerOnly -or $PreviousInstaller)) {
    throw "The default profile smoke test requires a fresh default-path install."
}
if ($DefaultProfileSmoke -and $NativeWindowSmoke) {
    throw 'Choose one default-profile UI verifier.'
}
if ($LabForegroundSeconds -and (!$NativeWindowSmoke -or $LabForegroundSeconds -lt 60)) {
    throw 'LabForegroundSeconds requires NativeWindowSmoke and a duration of 60–3600 seconds.'
}
if (($OnlineReleaseSmoke -or $RecycleSmoke -or $DesktopLifecycleSmoke) -and !$DefaultProfileSmoke) {
    throw "The online release, Recycle Bin and desktop lifecycle smoke tests require the default-profile smoke test."
}
if ($StartupRegistrySmoke -and !$DefaultProfileSmoke) {
    throw 'StartupRegistrySmoke requires DefaultProfileSmoke.'
}
if ($StartupSamplingSmoke -and !$DefaultProfileSmoke) {
    throw 'StartupSamplingSmoke requires DefaultProfileSmoke.'
}
if ($GpuSensorsSmoke -and !$DefaultProfileSmoke) {
    throw 'GpuSensorsSmoke requires DefaultProfileSmoke.'
}
if ($CacheProcessVisibilitySmoke -and !$DefaultProfileSmoke) {
    throw 'CacheProcessVisibilitySmoke requires DefaultProfileSmoke.'
}
if ($HistoryExportSmoke -and !$DefaultProfileSmoke) {
    throw 'HistoryExportSmoke requires DefaultProfileSmoke.'
}
if ($GameDetectionSmoke -and !$DefaultProfileSmoke) {
    throw 'GameDetectionSmoke requires DefaultProfileSmoke.'
}
if ($MsiUninstallSmoke -and !$DefaultProfileSmoke) {
    throw "The MSI uninstall smoke test requires the default-profile smoke test."
}
if (($AdminMaintenanceSmoke -or $ScheduledStartupSmoke) -and !$DefaultProfileSmoke) {
    throw "The maintenance and scheduled startup smoke tests require the default-profile smoke test."
}
if (($AdminMaintenanceSmoke -or $ScheduledStartupSmoke) -and !([Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator))) {
    throw "Run the maintenance and scheduled startup smoke tests only on a disposable Windows host with an administrator token."
}
$Installer = (Resolve-Path -LiteralPath $Installer).Path
$registry = "Software\Microsoft\Windows\CurrentVersion\Uninstall\CyberGame"
function Get-CyberGameDatabaseFingerprint([string]$Path) {
    # Read only after the app exits. SQLite may leave committed rows in the WAL.
    # The shared-memory index (-shm) is transient and can be rebuilt.
    if (!(Test-Path -LiteralPath $Path -PathType Leaf)) { throw 'Test database is missing.' }
    $parts = foreach ($file in @($Path, "$Path-wal", "$Path-journal")) {
        if (Test-Path -LiteralPath $file -PathType Leaf) {
            $hash = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash
            Write-Host "Checked SHA-256 of $(Split-Path -Leaf $file)"
            "$(Split-Path -Leaf $file)=$hash"
        }
    }
    return $parts -join '|'
}

function Get-CyberGameRegistration {
    foreach ($hive in @("CurrentUser", "LocalMachine")) {
        foreach ($view in @("Registry64", "Registry32")) {
            $root = [Microsoft.Win32.RegistryKey]::OpenBaseKey($hive, $view)
            try {
                $key = $root.OpenSubKey($registry)
                if ($key) {
                    try {
                        [pscustomobject]@{
                            Hive = $hive
                            View = $view
                            Name = $key.GetValue("DisplayName")
                            Version = $key.GetValue("DisplayVersion")
                            Location = $key.GetValue("InstallLocation")
                            Uninstaller = $key.GetValue("UninstallString")
                        }
                    } finally { $key.Dispose() }
                }
            } finally { $root.Dispose() }
        }
    }
}
function Invoke-Nsis([string]$Path, [string]$Arguments, [switch]$AllowPartial) {
    $options = [Diagnostics.ProcessStartInfo]::new()
    $options.FileName = $Path
    $options.Arguments = $Arguments
    $options.UseShellExecute = $false
    $options.CreateNoWindow = $true
    $process = [Diagnostics.Process]::Start($options)
    try {
        if (!$process.WaitForExit(90000)) { throw "Installer operation timed out ($Path)" }
        if ($process.ExitCode -ne 0 -and !($AllowPartial -and $process.ExitCode -eq 3)) {
            throw "Installer operation exit code $($process.ExitCode) ($Path)"
        }
        return $process.ExitCode
    } finally {
        $process.Dispose()
    }
}
function Test-Registration([string]$Version, [string]$Location, [string]$Uninstaller) {
    $entries = @(Get-CyberGameRegistration)
    if (!$entries.Count) { return $false }
    foreach ($entry in $entries) {
        if ($entry.Hive -ne "CurrentUser" -or $entry.Name -ne "CyberGame" -or $entry.Version -ne $Version -or
            $entry.Location -ne ('"' + $Location + '"') -or $entry.Uninstaller -ne ('"' + $Uninstaller + '"')) {
            throw "Windows uninstall registration does not match the current-user installation."
        }
    }
    return $true
}
function Get-IconHash([string]$Path) {
    $icon = [Drawing.Icon]::ExtractAssociatedIcon($Path)
    if (!$icon) { throw "No Windows icon in $Path" }
    $bitmap = $icon.ToBitmap()
    $buffer = [IO.MemoryStream]::new()
    try {
        $bitmap.Save($buffer,[Drawing.Imaging.ImageFormat]::Png)
        $buffer.Position = 0
        (Get-FileHash -InputStream $buffer -Algorithm SHA256).Hash
    } finally {
        $buffer.Dispose()
        $bitmap.Dispose()
        $icon.Dispose()
    }
}
function Get-InstalledWindowEvidence([Diagnostics.Process]$Client) {
    $children = Get-CimInstance Win32_Process -OperationTimeoutSec 5 -Filter "ParentProcessId = $($Client.Id)" |
        Select-Object -ExpandProperty Name
    $Client.Refresh()
    "Native GUI process state. Session $($Client.SessionId). Subprocesses $($children -join ', '). Main window present $($Client.MainWindowHandle -ne [IntPtr]::Zero)."
    if ($Client.MainWindowHandle -eq [IntPtr]::Zero) { return }
    Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
    $window = [System.Windows.Automation.AutomationElement]::FromHandle($Client.MainWindowHandle)
    foreach ($label in '设备总览', '性能诊断') {
        $condition = [System.Windows.Automation.PropertyCondition]::new(
            [System.Windows.Automation.AutomationElement]::NameProperty, $label)
        $element = $window.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $condition)
        "Native accessibility element '$label' present $($null -ne $element)."
    }
}

function Wait-AccessibleElement([Diagnostics.Process]$Client, [string]$Label, [switch]$Button, [switch]$ScrollIntoView) {
    $condition = [System.Windows.Automation.PropertyCondition]::new(
        [System.Windows.Automation.AutomationElement]::NameProperty, $Label)
    if ($Button) {
        $buttonType = [System.Windows.Automation.PropertyCondition]::new(
            [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
            [System.Windows.Automation.ControlType]::Button)
        $condition = [System.Windows.Automation.AndCondition]::new($condition, $buttonType)
    }
    $deadline = [Diagnostics.Stopwatch]::StartNew()
    do {
        $Client.Refresh()
        if ($Client.HasExited) { throw "CyberGame exited with code $($Client.ExitCode) while waiting for '$Label'." }
        if ($Client.MainWindowHandle -ne [IntPtr]::Zero) {
            $window = [System.Windows.Automation.AutomationElement]::FromHandle($Client.MainWindowHandle)
            $element = $window.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $condition)
            if ($element -and ($Button -or !$element.Current.IsOffscreen)) { return $element }
            if ($element -and $ScrollIntoView) {
                # The capacity summary can put the evidence below the fold on a small desktop.
                # Ask WebView2 to scroll, then require a visible element on the next poll.
                $scrollItem = $null
                if ($element.TryGetCurrentPattern([System.Windows.Automation.ScrollItemPattern]::Pattern, [ref]$scrollItem)) {
                    $scrollItem.ScrollIntoView()
                }
            }
        }
        Start-Sleep -Milliseconds 400
    } while ($deadline.Elapsed.TotalSeconds -lt 60)
    throw "Windows accessibility could not find the visible element '$Label'."
}

function Invoke-NativeWindowPhase([string]$Path, [string]$EvidenceDirectory, [string]$DataDirectory) {
    Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
    $originalArguments = $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS
    $client = $null
    try {
        $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--force-renderer-accessibility'
        $launch = @{FilePath=$Path; WindowStyle='Hidden'; PassThru=$true; RedirectStandardError=(Join-Path $EvidenceDirectory 'native-window.stderr')}
        if ($DataDirectory) { $launch.ArgumentList = "--data-dir `"$DataDirectory`"" }
        $client = Start-Process @launch
        $null = $client.Handle
        $null = Wait-AccessibleElement $client '设备总览'
        $pages = [ordered]@{
            '性能诊断' = '系统性能诊断'
            '智能优化' = '智能优化中心'
            '垃圾清理' = '扫描文件'
            '启动项管理' = '登录启动项'
            '进程管理' = '运行中的进程'
            '硬件监控' = '处理器与内存'
            '软件管理' = '已安装软件'
            '游戏优化' = '游戏会话记录'
            '系统工具箱' = 'SFC 系统文件检查'
            '优化历史' = '性能历史'
            '恢复中心' = '刷新恢复状态'
            '设置' = '常规'
            '总览' = '设备总览'
        }
        foreach ($page in $pages.GetEnumerator()) {
            $navigation = Wait-AccessibleElement $client $page.Key -Button
            $navigation.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
            $null = Wait-AccessibleElement $client $page.Value
            "PASS Windows UI Automation opened $($page.Key) and found '$($page.Value)'"
            if ($page.Key -eq '性能诊断') {
                $start = Wait-AccessibleElement $client '开始检测' -Button
                $start.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
                $null = Wait-AccessibleElement $client '检测证据' -ScrollIntoView
                'PASS Windows UI Automation ran a read-only diagnostic and showed its evidence'
            }
        }
        $null = & "$PSScriptRoot/windows-desktop-probe.ps1" -AppPid $client.Id -Action close
        if (!$client.WaitForExit(8000) -or $client.ExitCode -ne 0) {
            throw 'CyberGame did not close normally after native navigation.'
        }
        "PASS Windows UI Automation visited all $($pages.Count) pages and closed the application"
    } finally {
        $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = $originalArguments
        if ($client -and !$client.HasExited) {
            Stop-Process -Id $client.Id -ErrorAction SilentlyContinue
            [void]$client.WaitForExit(8000)
        }
        if ($client) { $client.Dispose() }
    }
}

function Invoke-DataPhase([string]$Path, [string]$DataDirectory, [string]$Evidence, [string]$Version, [string]$Phase, [int]$Port, [switch]$DefaultProfile) {
    $originalArguments = $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS
    $isArm = [Runtime.InteropServices.RuntimeInformation]::OSArchitecture -eq 'Arm64'
    $client = $null
    try {
        $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=$Port --remote-debugging-address=127.0.0.1"
        if ($isArm) { $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS += " --force-renderer-accessibility" }
        $console = Join-Path (Split-Path -Parent $Evidence) "$Phase.log"
        $launch = @{FilePath=$Path; WindowStyle="Hidden"; PassThru=$true; RedirectStandardError=$console}
        if (!$DefaultProfile) { $launch.ArgumentList = "--data-dir `"$DataDirectory`"" }
        $client = Start-Process @launch
        $null = $client.Handle
        node (Join-Path $PSScriptRoot "verify-windows.mjs") $Port $Evidence "-" $client.Id "-" $Version $Phase
        if ($LASTEXITCODE -ne 0) {
            $client.Refresh()
            $state = if ($client.HasExited) { "exit code $($client.ExitCode)" } else { "process still running" }
            Write-Warning "$Phase failed ($state). SQLite exists: $(Test-Path -LiteralPath (Join-Path $DataDirectory 'nexus.sqlite'))"
            Get-Content -LiteralPath $console -Tail 30 -ErrorAction SilentlyContinue | ForEach-Object { Write-Warning $_ }
            if (!$client.HasExited -and $isArm) {
                try { Get-InstalledWindowEvidence $client | ForEach-Object { Write-Warning $_ } }
                catch { Write-Warning "Native GUI evidence unavailable. $($_.Exception.Message)" }
            }
            throw "$Phase failed"
        }
        $null = & "$PSScriptRoot/windows-desktop-probe.ps1" -AppPid $client.Id -Action close
        $closing = [Diagnostics.Stopwatch]::StartNew()
        if (!$client.WaitForExit($DataPhaseExitTimeoutSeconds * 1000)) {
            throw "CyberGame $Version did not exit within $DataPhaseExitTimeoutSeconds seconds after $Phase"
        }
        if ($client.ExitCode -ne 0) {
            throw ("CyberGame $Version exited after $Phase with code 0x{0:X8}" -f $client.ExitCode)
        }
        "PASS CyberGame $Version exited normally after $Phase in $($closing.ElapsedMilliseconds) ms"
    } finally {
        $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = $originalArguments
        if ($client -and !$client.HasExited) {
            Stop-Process -Id $client.Id -ErrorAction SilentlyContinue
            [void]$client.WaitForExit(8000)
        }
        if ($client) { $client.Dispose() }
    }
}

function Invoke-ExplorerLocationPhase([string]$Path, [string]$DataDirectory, [string]$Evidence, [string]$Version, [switch]$VerifyInstalledPath) {
    $directory = Split-Path -Parent $Evidence
    $processDirectory = (New-Item -ItemType Directory -Path (Join-Path $directory 'Process Fixture')).FullName
    $targetDirectory = (New-Item -ItemType Directory -Path (Join-Path $directory 'Startup Fixture')).FullName
    $processPath = Join-Path $processDirectory 'CyberGame-Verification-Ping.exe'
    $startupTarget = Join-Path $targetDirectory 'whoami.exe'
    Copy-Item -LiteralPath (Join-Path ([Environment]::SystemDirectory) 'ping.exe') -Destination $processPath
    Copy-Item -LiteralPath (Join-Path ([Environment]::SystemDirectory) 'whoami.exe') -Destination $startupTarget
    $startup = [Environment]::GetFolderPath('Startup','DoNotVerify')
    $null = New-Item -ItemType Directory -Path $startup -Force
    $shortcutName = 'CyberGame-Explorer-Verification-' + [guid]::NewGuid().ToString('N') + '.lnk'
    $shortcutPath = Join-Path $startup $shortcutName
    $fixture = $null
    try {
        $shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($shortcutPath)
        $shortcut.TargetPath = $startupTarget
        $shortcut.Save()
        $fixture = Start-Process -FilePath $processPath -ArgumentList '-t','127.0.0.1' -WindowStyle Hidden -PassThru
        $targets = @{pid=$fixture.Id; process=$processPath; startup=$startupTarget; shortcut_name=$shortcutName}
        if ($VerifyInstalledPath) { $targets.install = Split-Path -Parent $Path }
        $targets | ConvertTo-Json -Compress | Set-Content -LiteralPath $Evidence -Encoding utf8NoBOM
        Invoke-DataPhase $Path $DataDirectory $Evidence $Version 'explorer-locations' 18992 -DefaultProfile:(!$VerifyInstalledPath)
    } finally {
        if ($fixture -and !$fixture.HasExited) { Stop-Process -Id $fixture.Id }
        if (Test-Path -LiteralPath $shortcutPath -PathType Leaf) { Remove-Item -LiteralPath $shortcutPath }
    }
}

function Invoke-MsiUninstallPhase([string]$Path, [string]$DataDirectory, [string]$Evidence, [string]$Version) {
    $candle = Get-Command candle.exe -CommandType Application -ErrorAction SilentlyContinue
    if ($candle) {
        $wixBin = Split-Path -Parent $candle.Source
    } else {
        $wixBin = Join-Path ([Environment]::GetFolderPath('ProgramFilesX86')) 'WiX Toolset v3.14\bin'
    }
    $directory = Split-Path -Parent $Evidence
    $msi = Join-Path $directory 'fixture.msi'
    $object = Join-Path $directory 'fixture.wixobj'
    $marker = Join-Path $directory 'marker.txt'
    $id = [guid]::NewGuid()
    $product = $id.ToString('B').ToUpperInvariant()
    $name = 'CyberGame-MSI-' + $id.ToString('N')
    $installed = Join-Path (Join-Path $env:ProgramW6432 $name) 'marker.txt'
    $key = "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\$product"
    $text = 'CyberGame disposable MSI marker'
    [IO.File]::WriteAllText($marker,$text)
    & (Join-Path $wixBin 'candle.exe') -nologo -arch x64 "-dProductCode=$product" "-dFolderName=$name" "-dMarkerPath=$marker" -out $object (Join-Path $PSScriptRoot 'msi-verification-fixture.wxs')
    if ($LASTEXITCODE) { throw 'WiX failed to compile the fixture.' }
    & (Join-Path $wixBin 'light.exe') -nologo -out $msi $object
    if ($LASTEXITCODE) { throw 'WiX failed to link the fixture.' }
    $installer = Join-Path ([Environment]::SystemDirectory) 'msiexec.exe'
    $log = Join-Path $directory 'fixture-install.log'
    try {
        $install = Start-Process -FilePath $installer -ArgumentList "/i `"$msi`" /qn /norestart /l*v `"$log`"" -WindowStyle Hidden -Wait -PassThru
        if ($install.ExitCode -ne 0) {
            Get-Content -LiteralPath $log -Tail 30 -ErrorAction SilentlyContinue
            throw "Windows Installer could not install the disposable fixture ($($install.ExitCode))."
        }
        if (!(Test-Path -LiteralPath $key) -or [IO.File]::ReadAllText($installed) -cne $text) {
            throw 'Windows did not register the disposable MSI and its marker.'
        }
        @{product = $product; marker = $installed} | ConvertTo-Json -Compress | Set-Content -LiteralPath $Evidence -Encoding utf8NoBOM
        Invoke-DataPhase $Path $DataDirectory $Evidence $Version 'msi-fixture-uninstall' 18990 -DefaultProfile
        if ((Test-Path -LiteralPath $key) -or (Test-Path -LiteralPath $installed)) {
            throw 'Windows Installer left the fixture marker or registration in place.'
        }
        'PASS independent registry and filesystem checks confirmed the MSI was removed'
    } finally {
        if (Test-Path -LiteralPath $key) {
            $cleanup = Start-Process -FilePath $installer -ArgumentList "/x $product /qn /norestart" -WindowStyle Hidden -Wait -PassThru
            if ($cleanup.ExitCode -ne 0) { Write-Warning "Disposable MSI cleanup returned $($cleanup.ExitCode)." }
        }
    }
}

function Invoke-ScheduledStartupPhase([string]$Path, [string]$DataDirectory, [string]$Evidence, [string]$Version) {
    $system = [Environment]::SystemDirectory
    $target = Join-Path $system 'whoami.exe'
    $signature = Get-AuthenticodeSignature -LiteralPath $target
    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'Microsoft') {
        throw "The scheduled task fixture requires the Microsoft-signed Windows whoami.exe."
    }
    $prefix = 'CyberGame-Verification-' + [guid]::NewGuid().ToString('N')
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent().Name
    $principal = New-ScheduledTaskPrincipal -UserId $identity -LogonType Interactive -RunLevel Limited
    $action = New-ScheduledTaskAction -Execute $target -WorkingDirectory $system
    $settings = New-ScheduledTaskSettingsSet -DisallowDemandStart
    $disabled = New-ScheduledTaskSettingsSet -DisallowDemandStart -Disable
    $boot = New-ScheduledTaskTrigger -AtStartup
    $logon = New-ScheduledTaskTrigger -AtLogOn -User $identity
    $logon.Enabled = $false
    $once = New-ScheduledTaskTrigger -Once -At (Get-Date).AddDays(1)
    $knownTasks = [ordered]@{ "$prefix-Boot" = $boot; "$prefix-Logon" = $logon; "$prefix-Once" = $once }
    $registered = @()
    try {
        $snapshots = @{}
        foreach ($name in $knownTasks.Keys) {
            $options = if ($name -eq "$prefix-Logon") { $disabled } else { $settings }
            $null = Register-ScheduledTask -TaskName $name -TaskPath '\' -Action $action -Trigger $knownTasks[$name] -Settings $options -Principal $principal
            $registered += $name
            $snapshots[$name] = @((Export-ScheduledTask -TaskName $name -TaskPath '\'), (Get-ScheduledTaskInfo -TaskName $name -TaskPath '\').LastRunTime)
        }
        @{ prefix = $prefix; target = $target; working_directory = $system } |
            ConvertTo-Json -Compress | Set-Content -LiteralPath $Evidence -Encoding utf8NoBOM
        Invoke-DataPhase $Path $DataDirectory $Evidence $Version 'scheduled-startup-fixtures' 18988 -DefaultProfile
        foreach ($name in $registered) {
            if ((Export-ScheduledTask -TaskName $name -TaskPath '\') -cne $snapshots[$name][0] -or
                (Get-ScheduledTaskInfo -TaskName $name -TaskPath '\').LastRunTime -ne $snapshots[$name][1]) {
                throw "Scheduled task changed or ran during verification: $name"
            }
        }
        'PASS native task definitions and last run times remained identical'
    } finally {
        foreach ($name in $registered) {
            Unregister-ScheduledTask -TaskName $name -TaskPath '\' -Confirm:$false
        }
    }
}
if (Get-CyberGameRegistration) { throw "CyberGame is already registered on this device. Preserve that installation and test on a fresh profile." }
$setupInfo = (Get-Item -LiteralPath $Installer).VersionInfo
if ($setupInfo.ProductName -ne "CyberGame") { throw "Expected a CyberGame installer." }
if ($PreviousInstaller) {
    $PreviousInstaller = (Resolve-Path -LiteralPath $PreviousInstaller).Path
    $previousInfo = (Get-Item -LiteralPath $PreviousInstaller).VersionInfo
    if ($previousInfo.ProductName -ne "CyberGame" -or [version]$previousInfo.ProductVersion -ge [version]$setupInfo.ProductVersion) {
        throw "Expected an older CyberGame installer."
    }
}
$base = if ($Isolated) { (New-Item -ItemType Directory -Path "verification-local" -Force).FullName } else { $env:LOCALAPPDATA }
$runName = "CyberGameVerification-" + [guid]::NewGuid().ToString("N")
if ($UseDefaultInstallPath) {
    $installPath = Join-Path ([Environment]::GetFolderPath("LocalApplicationData")) "CyberGame"
    if ((Test-Path -LiteralPath $installPath) -or (Test-Path -LiteralPath "HKCU:/Software/nexus/CyberGame")) {
        throw "The default location or CyberGame install location registry entry already exists. Test on a fresh profile."
    }
    $setupArguments = "/S /NS"
} else {
    $installPath = Join-Path $base $runName
    if ($MissingInstallDirectorySmoke -or $ShellIntegrationSmoke) {
        $installPath = Join-Path $base "$runName Alternate Location"
        if (Test-Path -LiteralPath $installPath) { throw "Test install path already exists." }
    }
    $setupArguments = "/S /NS /D=$installPath"
}
$app = Join-Path $installPath "cybergame.exe"
$uninstaller = Join-Path $installPath "uninstall.exe"
if ($testDefaultProfile -or $UpgradeDefaultProfileSmoke) {
    $identifier = (Get-Content -LiteralPath (Join-Path $PSScriptRoot "../src-tauri/tauri.conf.json") -Raw | ConvertFrom-Json).identifier
    $dataDirectory = Join-Path ([Environment]::GetFolderPath("LocalApplicationData")) $identifier
    if (Test-Path -LiteralPath $dataDirectory) { throw "The default profile already exists. Test on a fresh Windows account." }
    $evidenceDirectory = (New-Item -ItemType Directory -Path (Join-Path "verification-local" $runName) -Force).FullName
    $dataEvidence = Join-Path $evidenceDirectory "default-profile-evidence.json"
}
$originalTemp = $env:TEMP
$originalTmp = $env:TMP
if ($Isolated) {
    $env:TEMP = (New-Item -ItemType Directory -Path (Join-Path $base "nsis-temp") -Force).FullName
    $env:TMP = $env:TEMP
}
try {
    if ($PreviousInstaller) {
        if (!$UpgradeDefaultProfileSmoke) {
            $dataDirectory = (New-Item -ItemType Directory -Path (Join-Path $base "$runName-data")).FullName
            $dataEvidence = Join-Path $dataDirectory "upgrade-evidence.json"
        }
        $previousExit = Invoke-Nsis $PreviousInstaller $setupArguments -AllowPartial:$Isolated
        if ((Get-Item -LiteralPath $app).VersionInfo.ProductVersion -ne $previousInfo.ProductVersion) { throw "Unexpected previous executable version" }
        $previousRegistered = Test-Registration $previousInfo.ProductVersion $installPath $uninstaller
        if ($previousExit -eq 3 -and $previousRegistered) { throw "Previous installer and registry disagreed." }
        if (!$Isolated -and !$previousRegistered) { throw "Previous installation did not register with Windows." }
        $beforePhase = if ($UpgradeDefaultProfileSmoke) { 'installer-data-upgrade-before' } else { 'installer-data-before' }
        Invoke-DataPhase $app $dataDirectory $dataEvidence $previousInfo.ProductVersion $beforePhase 18984 -DefaultProfile:$UpgradeDefaultProfileSmoke
        if ($UpgradeDefaultProfileSmoke) {
            $profileDb = Join-Path $dataDirectory 'nexus.sqlite'
            $beforeUpgrade = Get-CyberGameDatabaseFingerprint $profileDb
            if (Test-Path -LiteralPath (Join-Path $installPath 'data')) { throw 'Old version used portable data.' }
        }
        if ($MissingInstallDirectorySmoke) {
            # Only move this run's installation. Never take a move target from the registry.
            $savedLocation = (Get-Item -LiteralPath "HKCU:/Software/nexus/CyberGame").GetValue("")
            if ($savedLocation -ne $installPath -or !(Test-Registration $previousInfo.ProductVersion $installPath $uninstaller)) {
                throw "Cannot confirm the previous installer saved this run's path."
            }
            if ($WizardRepairSmoke) {
                & "$PSScriptRoot/verify-installer-wizard.ps1" -Installer $Installer -TestDirectory $installPath -Expected uninstall
            }
            Rename-Item -LiteralPath $installPath -NewName "$runName Archived"
            if (Test-Path -LiteralPath $installPath) { throw "Previous install path still exists." }
            $setupArguments = "/S /NS"
        }
    }
    if ($WizardRepairSmoke) {
        & "$PSScriptRoot/verify-installer-wizard.ps1" -Installer $Installer -TestDirectory $installPath -Expected keep -ContinueInstall
        $installExit = 0 # The wizard verifier checked the process exit code.
    } else {
        $installExit = Invoke-Nsis $Installer $setupArguments -AllowPartial:$Isolated
    }
    $binaryInstalled = Test-Path -LiteralPath $app
    $registered = Test-Registration $setupInfo.ProductVersion $installPath $uninstaller
    if ($installExit -eq 3 -and $registered) { throw "Installer and registry disagreed." }
    if (!$binaryInstalled -or (!$registered -and !$Isolated)) { throw "Install result: executable=$binaryInstalled, HKCU registration=$registered" }
    "PASS NSIS current-user install files"
    if ($registered) { "PASS Windows uninstall registration" }
    else { "LIMIT Windows uninstall registration unavailable in the isolated execution context (installer exit $installExit)" }
    if ($MissingInstallDirectorySmoke) { "PASS reinstall recreated the saved custom path without a directory argument" }
    if ($VerifyBrandIcons) {
        Add-Type -AssemblyName System.Drawing
        $iconHashes = @($Installer,$app,$uninstaller) | ForEach-Object { Get-IconHash $_ } | Sort-Object -Unique
        if (@($iconHashes).Count -ne 1) { throw "Setup, application, and uninstaller have different Windows icons." }
        "PASS setup, application and uninstaller expose identical Windows icons"
    }
    if ($PreviousInstaller) {
        if ((Get-Item -LiteralPath $app).VersionInfo.ProductVersion -ne $setupInfo.ProductVersion) { throw "Installer did not replace the previous version" }
        if ($UpgradeDefaultProfileSmoke) {
            if ((Get-CyberGameDatabaseFingerprint $profileDb) -ne $beforeUpgrade) { throw 'Upgrade changed the default database or its journal before relaunch.' }
            'PASS upgrade preserved the default profile database byte for byte before launch (including any WAL and rollback journal)'
        }
        Invoke-DataPhase $app $dataDirectory $dataEvidence $setupInfo.ProductVersion "installer-data-after" 18985 -DefaultProfile:$UpgradeDefaultProfileSmoke
        if ($UpgradeDefaultProfileSmoke -and (Test-Path -LiteralPath (Join-Path $installPath 'data'))) { throw 'Upgraded version used portable data.' }
    }
    if ($ShellIntegrationSmoke) {
        $evidenceDirectory = (New-Item -ItemType Directory -Path (Join-Path "verification-local" $runName) -Force).FullName
        $profileDirectory = Join-Path $evidenceDirectory 'profile'
        Invoke-DataPhase $app $profileDirectory (Join-Path $evidenceDirectory 'tasks.json') $setupInfo.ProductVersion 'scheduled-startup-required' 18988
        Invoke-ExplorerLocationPhase $app $profileDirectory (Join-Path $evidenceDirectory 'locations.json') $setupInfo.ProductVersion -VerifyInstalledPath
    } elseif ($NativeWindowSmoke) {
        Invoke-NativeWindowPhase $app $evidenceDirectory
        $checkReport = @'
const {DatabaseSync} = require('node:sqlite');
const db = new DatabaseSync(process.argv[1], {readOnly: true});
const row = db.prepare('SELECT report FROM diagnostic_results').get();
db.close();
if (!row || !JSON.parse(row.report).findings?.length) throw new Error('Native diagnostic report missing');
console.log('PASS the native diagnostic report was written to the default SQLite profile');
'@
        node -e $checkReport (Join-Path $dataDirectory 'nexus.sqlite')
        if ($LASTEXITCODE) { throw 'Could not confirm the native diagnostic report in SQLite.' }
        if ($LabForegroundSeconds) {
            & "$PSScriptRoot/verify-lab-themes.ps1" -Executable $app -Artifacts $evidenceDirectory -ForegroundSeconds $LabForegroundSeconds
        }
    } elseif ($DefaultProfileSmoke) {
        Invoke-DataPhase $app $dataDirectory $dataEvidence $setupInfo.ProductVersion "installer-data-before" 18984 -DefaultProfile
        Invoke-DataPhase $app $dataDirectory $dataEvidence $setupInfo.ProductVersion "installer-data-after" 18985 -DefaultProfile
        if ($OnlineReleaseSmoke) {
            Invoke-DataPhase $app $dataDirectory $dataEvidence $setupInfo.ProductVersion "online-release" 18986 -DefaultProfile
        }
        if ($StartupRegistrySmoke) {
            Invoke-DataPhase $app $dataDirectory $dataEvidence $setupInfo.ProductVersion "startup-registry" 18997 -DefaultProfile
        }
        if ($HistoryExportSmoke) {
            & "$PSScriptRoot\verify-windows.ps1" -Executable $app -Artifacts (Join-Path $evidenceDirectory 'history-export') -HistoryPaging -Port 18998
            & "$PSScriptRoot\verify-windows.ps1" -Executable $app -Artifacts (Join-Path $evidenceDirectory 'history-retention') -AuditRetention -MinimizeBeforeClose -Port 18997
        }
        if ($GameDetectionSmoke) {
            & "$PSScriptRoot\verify-windows.ps1" -Executable $app -Artifacts (Join-Path $evidenceDirectory 'game-restart') -GameRestart -Port 19030
            & "$PSScriptRoot\verify-windows.ps1" -Executable $app -Artifacts (Join-Path $evidenceDirectory 'epic-legacy') -EpicDetection -Port 18995
            & "$PSScriptRoot\verify-windows.ps1" -Executable $app -Artifacts (Join-Path $evidenceDirectory 'epic-preview') -EpicPreviewDetection -Port 18996
        }
        if ($AdminMaintenanceSmoke) {
            Invoke-DataPhase $app $dataDirectory $dataEvidence $setupInfo.ProductVersion "admin-maintenance" 18987 -DefaultProfile
        }
        if ($ScheduledStartupSmoke) {
            Invoke-ScheduledStartupPhase $app $dataDirectory (Join-Path $evidenceDirectory 'scheduled-startup-fixtures.json') $setupInfo.ProductVersion
        }
        if ($RecycleSmoke) {
            & "$PSScriptRoot\verify-windows.ps1" -Executable $app -Artifacts (Join-Path $dataDirectory 'recycle-verification') -RecycleFixture -Port 18989
        }
        if ($StartupSamplingSmoke) {
            & "$PSScriptRoot\verify-windows.ps1" -Executable $app -Artifacts (Join-Path $evidenceDirectory 'startup-sampling') -StartupSampling -Port 18983
        }
        if ($GpuSensorsSmoke) {
            & "$PSScriptRoot\verify-windows.ps1" -Executable $app -Artifacts (Join-Path $evidenceDirectory 'gpu-sensors') -GpuSensors -Port 18984
        }
        if ($CacheProcessVisibilitySmoke) {
            & "$PSScriptRoot\verify-windows.ps1" -Executable $app -Artifacts (Join-Path $evidenceDirectory 'cache-process-visibility') -CacheProcessVisibility -Port 18982
        }
        if ($MsiUninstallSmoke) {
            Invoke-MsiUninstallPhase $app $dataDirectory (Join-Path $evidenceDirectory 'msi-fixture.json') $setupInfo.ProductVersion
        }
        if ($DesktopLifecycleSmoke) {
            Get-Process explorer -ErrorAction SilentlyContinue | Select-Object ProcessName, SessionId
            & "$PSScriptRoot\verify-windows.ps1" -Executable $app -Artifacts (Join-Path $dataDirectory 'desktop-verification') -DesktopLifecycle -RequireDesktopShell -Port 18991
            Invoke-ExplorerLocationPhase $app $dataDirectory (Join-Path $evidenceDirectory 'explorer-location-fixtures.json') $setupInfo.ProductVersion
        }
        if (Test-Path -LiteralPath (Join-Path $installPath "data")) { throw "The installed application used the portable directory." }
        "PASS startup and relaunch using the default application profile"
    } elseif (!$InstallerOnly) {
        & "$PSScriptRoot\verify-windows.ps1" -Executable $app -Port 18944 -Isolated:$Isolated
    }
    if ($PreviousInstaller -or $testDefaultProfile) {
        $database = Join-Path $dataDirectory "nexus.sqlite"
        $databaseHash = Get-CyberGameDatabaseFingerprint $database
    }
} finally {
    try {
        if (Test-Path -LiteralPath $uninstaller) {
            $null = Invoke-Nsis $uninstaller "/S"
            # NSIS relaunches a temporary copy so it can remove its original file.
            $deadline = [Diagnostics.Stopwatch]::StartNew()
            while ($deadline.Elapsed.TotalSeconds -lt 20 -and (
                (Test-Path -LiteralPath $app) -or (Test-Path -LiteralPath $uninstaller) -or (Get-CyberGameRegistration)
            )) {
                Start-Sleep -Milliseconds 200
            }
        }
    } finally {
        $env:TEMP = $originalTemp
        $env:TMP = $originalTmp
    }
}
if ((Test-Path -LiteralPath $app) -or (Test-Path -LiteralPath $uninstaller) -or (Get-CyberGameRegistration)) { throw "Uninstall left executable files or registration in place" }
"PASS NSIS uninstall removed the installed executable"
if ($registered) { "PASS NSIS uninstall removed Windows registration" }
if ($PreviousInstaller -or $testDefaultProfile) {
    if ((Get-CyberGameDatabaseFingerprint $database) -ne $databaseHash) {
        throw "Uninstall removed or changed the test database or its journal."
    }
    "PASS normal uninstall preserved the test database byte for byte (including any WAL and rollback journal)"
}
