param(
    [Parameter(Mandatory)][string]$Package,
    [ValidateRange(1024, 65534)][int]$Port = 19140
)
$ErrorActionPreference = "Stop"
$zip = Get-Item -LiteralPath $Package
if ($zip.Name -notmatch '^CyberGame-(\d+\.\d+\.\d+)-portable-x64\.zip$') {
    throw "Expected a CyberGame Windows x64 portable release ZIP."
}
$version = $Matches[1]
$manifestPath = Join-Path $zip.DirectoryName "CyberGame-$version-release.json"
$manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
$expected = $manifest.artifacts | Where-Object name -eq $zip.Name
if ($manifest.version -ne $version -or (Get-FileHash -LiteralPath $zip.FullName).Hash -ne $expected.sha256) {
    throw "The portable package does not match its release manifest."
}
$workspace = Split-Path -Parent $PSScriptRoot
$runName = "portable-launcher-" + [guid]::NewGuid().ToString("N").Substring(0, 8)
$run = Join-Path $workspace "verification-local/$runName"
$testFolder = "便携版 验证"
$unpacked = Join-Path $run $testFolder
Expand-Archive -LiteralPath $zip.FullName -DestinationPath $unpacked
$launcher = Join-Path $testFolder "Start-CyberGame-Portable.cmd"
$binary = Join-Path $unpacked "cybergame.exe"
$data = Join-Path $unpacked "data"
$evidence = Join-Path $run "persistence.json"
$probe = Join-Path $PSScriptRoot "verify-windows.mjs"
$originalArgs = $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS

function Find-TestApp {
    Get-CimInstance Win32_Process -Filter "Name='cybergame.exe'" | Where-Object ExecutablePath -eq $binary
}

Push-Location $run
try {
    foreach ($phase in @("installer-data-before", "installer-data-after")) {
        $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=$Port --remote-debugging-address=127.0.0.1"
        # Wait for the launcher alone. A redirected pipeline can stay open until the app exits.
        $shell = Start-Process -FilePath $env:ComSpec -ArgumentList ('/d /c ""{0}""' -f $launcher) -WorkingDirectory $run -WindowStyle Hidden -PassThru
        try {
            if (!$shell.WaitForExit(10000)) { throw "Portable launcher did not return within 10 seconds." }
            if ($shell.ExitCode -ne 0) { throw "Portable launcher exited with code $($shell.ExitCode)." }
        } finally {
            $shell.Dispose()
        }
        node $probe $Port $evidence "-" "-" "-" $version $phase
        if ($LASTEXITCODE -ne 0) { throw "Portable application verification failed during $phase." }
        $running = @(Find-TestApp)
        if ($running.Count -ne 1) { throw "Expected one CyberGame process at the unpacked path." }
        if (!(Test-Path -LiteralPath (Join-Path $data "nexus.sqlite") -PathType Leaf) -or
            !(Test-Path -LiteralPath (Join-Path $data "webview") -PathType Container)) {
            throw "Portable data was not created alongside the application."
        }
        $app = Get-Process -Id $running[0].ProcessId
        try {
            $null = $app.Handle
            $null = & "$PSScriptRoot/windows-desktop-probe.ps1" -AppPid $app.Id -Action close
            if (!$app.WaitForExit(10000) -or $app.ExitCode -ne 0) {
                throw "The portable application did not close normally."
            }
        } finally {
            $app.Dispose()
        }
        $Port++
    }
    "PASS shipped portable launcher from a Unicode path with spaces and a different current directory"
    "PASS adjacent data, settings, diagnosis and audit survived a normal exit and relaunch"
    "Evidence directory: $run"
} finally {
    $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = $originalArgs
    Pop-Location
    Find-TestApp | ForEach-Object { Stop-Process -Id $_.ProcessId }
}
