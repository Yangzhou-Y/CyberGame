$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$status = 'missing'
$readings = @()
foreach ($provider in 'LibreHardwareMonitor','OpenHardwareMonitor') {
    try {
        $query = @{ Namespace = "root\$provider"; OperationTimeoutSec = 4; ErrorAction = 'Stop' }
        $cpus = @(Get-CimInstance @query -ClassName Hardware | Where-Object {
            $_.HardwareType -eq 'CPU' -and $_.Identifier
        } | ForEach-Object { $_.Identifier })
        $sensors = Get-CimInstance @query -ClassName Sensor
        if ($status -eq 'missing') { $status = 'empty' }
        $readings = @(foreach ($sensor in $sensors) {
            if ($sensor.SensorType -ne 'Temperature' -or $sensor.Parent -notin $cpus -or
                !$sensor.Name -or $null -eq $sensor.Value) { continue }
            $c = [double]$sensor.Value
            if ($c -gt 0 -and $c -le 150) {
                [pscustomobject]@{ cpu = $sensor.Parent; name = $sensor.Name; celsius = $c }
            }
        })
        if ($readings.Count) { $status = 'ok'; break }
    } catch {
        $code = $_.Exception.NativeErrorCode
        if ($code -eq 'AccessDenied' -or $_.FullyQualifiedErrorId -match '0x800(41003|70005)' -or $_.Exception -is [UnauthorizedAccessException]) {
            $status = 'denied'
        } elseif ($code -notin 'InvalidNamespace','InvalidClass' -and $_.FullyQualifiedErrorId -notmatch '0x800410(0e|10)' -and $status -ne 'denied') {
            $status = 'error'
        }
    }
}
if (!$readings.Count) { $provider = $null }
[pscustomobject]@{ status = $status; provider = $provider; readings = $readings } |
    ConvertTo-Json -Compress -Depth 4
