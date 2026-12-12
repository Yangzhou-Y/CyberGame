$ErrorActionPreference = 'Stop'
$query = Join-Path $PSScriptRoot '../src-tauri/src/cpu-sensors.ps1'
function Get-CimInstance {
    param($Namespace,$ClassName,$OperationTimeoutSec,$ErrorAction)
    if ($scenario -eq 'denied') { throw [UnauthorizedAccessException]::new() }
    if ($scenario -eq 'error') { throw 'Provider failed' }
    if ($ClassName -eq 'Hardware') {
        [pscustomobject]@{HardwareType='Cpu';Identifier='/cpu/0'}
        [pscustomobject]@{HardwareType='GpuNvidia';Identifier='/gpu/0'}
        return
    }
    foreach ($value in @($null,0,-5,151,[double]::NaN)) {
        [pscustomobject]@{SensorType='Temperature';Parent='/cpu/0';Name='Invalid';Value=$value}
    }
    [pscustomobject]@{SensorType='Temperature';Parent='/gpu/0';Name='CPU';Value=75}
    [pscustomobject]@{SensorType='Load';Parent='/cpu/0';Name='Load';Value=25}
    if ($scenario -eq 'ok' -and $Namespace -eq 'root\OpenHardwareMonitor') {
        [pscustomobject]@{SensorType='Temperature';Parent='/cpu/0';Name='Package';Value=53.5}
    }
}
foreach ($scenario in 'denied','error','empty','ok') {
    $result = & $query | ConvertFrom-Json
    if ($result.status -ne $scenario) { throw "Wrong status for $scenario" }
    if ($scenario -eq 'ok') {
        if ($result.provider -ne 'OpenHardwareMonitor' -or $result.readings.Count -ne 1 -or
            $result.readings[0].celsius -ne 53.5) { throw 'Wrong sensor selected' }
    } elseif ($result.readings.Count -or $result.provider) { throw 'Unexpected data' }
    Write-Output "PASS CPU sensor fixture $scenario"
}
