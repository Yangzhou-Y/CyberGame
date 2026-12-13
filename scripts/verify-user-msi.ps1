param(
    [Parameter(Mandatory)][string]$Executable,
    [Parameter(Mandatory)][string]$FixtureDirectory,
    [ValidateRange(1024,65535)][int]$Port = 19437
)
# Run only in a disposable Windows VM with a freshly built marker-only fixture.
$ErrorActionPreference = 'Stop'
$principal = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'This test needs a standard user token.'
}
$app = Get-Item -LiteralPath $Executable
if ($app.VersionInfo.ProductName -ne 'CyberGame') { throw 'Unexpected application.' }
$msi = (Get-Item -LiteralPath (Join-Path $FixtureDirectory 'fixture.msi')).FullName
$fixture = Get-Content -LiteralPath (Join-Path $FixtureDirectory 'fixture.json') -Raw | ConvertFrom-Json
$product = ([guid]$fixture.product).ToString('B').ToUpperInvariant()
if ($product -cne $fixture.product -or (Get-FileHash -LiteralPath $msi).Hash -ne $fixture.sha256) {
    throw 'Fixture identity or digest mismatch.'
}
$suffix = $product.Substring(1,8)
$marker = Join-Path $env:LOCALAPPDATA "CyberGameMsiFixture-$suffix\marker.txt"
$uninstall = "Software\Microsoft\Windows\CurrentVersion\Uninstall\$product"
$key = "HKCU:\$uninstall"
$machineKeys = @("HKLM:\$uninstall","HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\$product")
foreach ($path in @($key,(Split-Path -Parent $marker)) + $machineKeys) {
    if (Test-Path -LiteralPath $path) { throw 'Expected a fresh disposable MSI fixture.' }
}
$folder = (New-Item -ItemType Directory -Path (Join-Path $env:TEMP "CyberGame-MSI-$suffix")).FullName
$log = Join-Path $folder 'msi.log'
$installer = Join-Path ([Environment]::SystemDirectory) 'msiexec.exe'
$install = Start-Process -FilePath $installer -ArgumentList "/i `"$msi`" /qn /norestart /l*v `"$log`"" -WindowStyle Hidden -PassThru -Wait
if ($install.ExitCode -ne 0) { throw "MSI installation failed ($($install.ExitCode)), see $log" }
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class UserMsiEvidence {
    [DllImport("msi.dll", CharSet=CharSet.Unicode)]
    public static extern uint MsiEnumProductsExW(string product, IntPtr sid, uint contexts, uint index,
        IntPtr code, out int context, IntPtr owner, IntPtr size);
    public static uint Read(string product, uint index, out int context) {
        return MsiEnumProductsExW(product, IntPtr.Zero, 7, index, IntPtr.Zero, out context, IntPtr.Zero, IntPtr.Zero);
    }
}
'@
$context = 0
$extra = 0
if ([UserMsiEvidence]::Read($product,0,[ref]$context) -ne 0 -or $context -ne 2 -or
    [UserMsiEvidence]::Read($product,1,[ref]$extra) -ne 259) {
    throw 'Windows Installer must identify a single per-user unmanaged product.'
}
$found = @(@($key) + $machineKeys | Where-Object { Test-Path -LiteralPath $_ })
if ($found.Count -ne 1) { throw 'Expected exactly one registry entry.' }
$entry = Get-ItemProperty -LiteralPath $found[0]
if ($entry.DisplayName -cne 'CyberGame Disposable MSI Fixture' -or $entry.Publisher -cne 'CyberGame Test' -or
    $entry.WindowsInstaller -ne 1 -or [IO.File]::ReadAllText($marker) -cne 'CyberGame disposable MSI marker') {
    throw 'Expected exactly the disposable marker and its current-user registration.'
}
"PASS user marker, native context $context and independent registration at $($found[0])"
$evidence = Join-Path $folder 'evidence.json'
$json = @{ product=$product; marker=$marker; perUser=$true; registry=$found[0] } | ConvertTo-Json -Compress
[IO.File]::WriteAllText($evidence,$json)
$oldArguments = $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS
$client = $null
try {
    $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=$Port --remote-debugging-address=127.0.0.1"
    $client = Start-Process -FilePath $app.FullName -ArgumentList "--data-dir `"$folder\data`"" -WindowStyle Hidden -PassThru -RedirectStandardError (Join-Path $folder 'desktop.log')
    $null = $client.Handle
    node (Join-Path $PSScriptRoot 'verify-windows.mjs') $Port $evidence '-' $client.Id '-' '-' msi-fixture-uninstall
    if ($LASTEXITCODE) { throw 'Per-user MSI verification failed.' }
    $null = & "$PSScriptRoot/windows-desktop-probe.ps1" -AppPid $client.Id -Action close
    if (!$client.WaitForExit(10000) -or $client.ExitCode -ne 0) {
        throw 'Application failed to close cleanly.'
    }
    if ([UserMsiEvidence]::Read($product,0,[ref]$context) -ne 259 -or
        (Test-Path -LiteralPath $found[0]) -or (Test-Path -LiteralPath $marker)) {
        throw 'The current-user marker or registration is still present.'
    }
    'PASS independent verification of current-user MSI removal and clean application exit'
} finally {
    $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = $oldArguments
    if ($client -and !$client.HasExited) {
        try { $null = & "$PSScriptRoot/windows-desktop-probe.ps1" -AppPid $client.Id -Action close }
        catch { Write-Warning "Could not close the CyberGame fixture window: $_" }
    }
    if ($client) { $client.Dispose() }
}
