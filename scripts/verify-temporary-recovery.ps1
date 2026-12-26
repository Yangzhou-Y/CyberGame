param(
    [Parameter(Mandatory)][string]$Executable,
    [ValidateRange(1024,65531)][int]$Port=19890,
    [switch]$LiveSuppression
)
$ErrorActionPreference='Stop'
$appPath=(Get-Item -LiteralPath $Executable).FullName
$root=Join-Path (Split-Path $PSScriptRoot -Parent) ('verification-local/temporary-recovery-'+[guid]::NewGuid().ToString('N'))
$root=(New-Item -ItemType Directory -Path $root).FullName
$fixture=Join-Path $root 'RecoveryFixture.exe'
$previousArgs=$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS
$previousProfile=$env:WEBVIEW2_USER_DATA_FOLDER
if ($LiveSuppression) {
    # Build a disposable, windowless .NET Framework process with a known working set.
    [IO.File]::WriteAllText("$root/idle.cs",@'
class IdleFixture {
    static void Main() {
        var pages = new byte[64 * 1024 * 1024];
        for (int i = 0; i < pages.Length; i += 4096) pages[i] = 1;
        System.Threading.Thread.Sleep(900000);
        System.GC.KeepAlive(pages);
    }
}
'@)
    & "$env:SystemRoot/Microsoft.NET/Framework64/v4.0.30319/csc.exe" /nologo /target:winexe "/out:$fixture" "$root\idle.cs"
    if ($LASTEXITCODE) {throw 'Could not compile the idle fixture'}
    $child=Start-Process $fixture -WindowStyle Hidden -PassThru -RedirectStandardError "$root/fixture.log"
} else {
    Copy-Item -LiteralPath "$env:SystemRoot/System32/ping.exe" -Destination $fixture
    $child=Start-Process $fixture -ArgumentList '-t','127.0.0.1' -WindowStyle Hidden -PassThru -RedirectStandardOutput "$root/ping.log"
}
try {
    if ($LiveSuppression) {
        $original=$child.PriorityClass
        if ($original -eq 'Idle') {throw 'The fixture must start above Idle'}
        $data=(New-Item -ItemType Directory -Path "$root/live").FullName
        $journal=Join-Path $data 'background-suppression.json'
        $env:WEBVIEW2_USER_DATA_FOLDER=Join-Path $data 'web'
        foreach ($phase in 'interrupt','close','reopened') {
            if([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners().Port -contains $Port){throw "Port $Port is in use"}
            $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=$Port --remote-debugging-address=127.0.0.1"
            if ($child.HasExited) {throw 'The test fixture exited early'}
            # Only the test instance sees the simulated installation root.
            $start=[Diagnostics.ProcessStartInfo]::new($appPath,'--data-dir "'+$data+'"')
            $start.UseShellExecute=$false
            $start.WindowStyle='Hidden'
            $start.EnvironmentVariables['ProgramFiles']=$root
            $start.EnvironmentVariables['ProgramFiles(x86)']=$root
            $app=[Diagnostics.Process]::Start($start)
            try {
                $scope=if ($phase -eq 'reopened') {'temporary-reopened'} else {'temporary-live'}
                node "$PSScriptRoot/verify-windows.mjs" $Port $fixture '-' $child.Id '-' '-' $scope
                if ($LASTEXITCODE) {throw "Failed $phase"}
                $child.Refresh()
                if ($phase -ne 'reopened') {
                    $record=Get-Content -LiteralPath $journal -Raw | ConvertFrom-Json
                    if ($child.PriorityClass -ne 'Idle' -or $record.pid -ne $child.Id -or $record.priority -ne [int]$original) {throw 'Wrong suppression state'}
                }
                if ($phase -eq 'interrupt') { $app.Kill() }
                else { $null=& "$PSScriptRoot/windows-desktop-probe.ps1" -AppPid $app.Id -Action close }
                if (!$app.WaitForExit(30000)) {throw "App did not exit during $phase"}
                $child.Refresh()
                if ($phase -eq 'interrupt') {
                    if ($child.PriorityClass -ne 'Idle' -or !(Test-Path -LiteralPath $journal)) {throw 'No interruption evidence'}
                } elseif ($app.ExitCode -ne 0 -or $child.PriorityClass -ne $original -or (Test-Path -LiteralPath $journal)) {
                    throw 'Recovery did not restore the original Windows priority or remove the journal'
                }
                "PASS $phase verified native priority $($child.PriorityClass) and journal state"
            } finally {
                if (!$app.HasExited) {$app.Kill();$app.WaitForExit()}
            }
            $Port++
        }
        "PASS live suppression recovery. Evidence $root"
        return
    }
    foreach($phase in 'damaged','conflict') {
        if([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners().Port -contains $Port){throw "Port $Port is in use"}
        $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=$Port --remote-debugging-address=127.0.0.1"
        $data=(New-Item -ItemType Directory -Path "$root/$phase").FullName
        $env:WEBVIEW2_USER_DATA_FOLDER=Join-Path $data 'web'
        $journal=Join-Path $data 'background-suppression.json'
        $power=Join-Path $data 'boost-power.json'
        if ($phase -eq 'damaged') {
            foreach ($file in $journal,$power) { [IO.File]::WriteAllText($file,'{') }
        } else {
            $child.PriorityClass='BelowNormal'
            $entry=[ordered]@{
                pid=$child.Id
                started=([DateTimeOffset]$child.StartTime).ToUnixTimeSeconds()
                name='RecoveryFixture.exe'
                path=$fixture
                priority=[int][Diagnostics.ProcessPriorityClass]::Normal
                throttling=$null
            }
            [IO.File]::WriteAllText($journal,(ConvertTo-Json -InputObject @($entry) -Compress))
        }
        $app=Start-Process $appPath -ArgumentList ('--data-dir "'+$data+'"') -WindowStyle Hidden -PassThru -RedirectStandardError "$data/console.log"
        try {
            node "$PSScriptRoot/verify-windows.mjs" $Port $data '-' $child.Id '-' '-' "temporary-$phase"
            if($LASTEXITCODE){throw "Failed $phase"}
            if ($phase -eq 'conflict') {
                $child.Refresh()
                if ($child.PriorityClass -ne 'BelowNormal' -or !(Test-Path -LiteralPath $journal)){throw 'External setting or recovery data lost'}
                $child.PriorityClass='Idle'
                node "$PSScriptRoot/verify-windows.mjs" $Port $data '-' $child.Id '-' '-' 'temporary-retry'
                if($LASTEXITCODE){throw 'Retry failed'}
                $child.Refresh()
                if ($child.PriorityClass -ne 'Normal' -or (Test-Path -LiteralPath $journal)){throw 'Expected original priority and no pending recovery'}
            }
            $null=& "$PSScriptRoot/windows-desktop-probe.ps1" -AppPid $app.Id -Action close
            if (!$app.WaitForExit(12000) -or $app.ExitCode -ne 0){throw 'App did not exit normally'}
            if($phase -eq 'damaged'){
                foreach ($file in $journal,$power) {
                    if ([IO.File]::ReadAllText($file) -cne '{'){throw 'A damaged journal was replaced'}
                }
            }
        } finally {
            if (!$app.HasExited){$app.Kill();$app.WaitForExit()}
        }
        $Port++
    }
    "PASS native priority, journal retention, retry, cleanup and normal close. Evidence $root"
} finally {
    if (!$child.HasExited){$child.Kill();$child.WaitForExit()}
    $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=$previousArgs
    $env:WEBVIEW2_USER_DATA_FOLDER=$previousProfile
}
