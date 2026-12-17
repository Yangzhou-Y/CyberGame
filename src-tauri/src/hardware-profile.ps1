# CyberGame read-only hardware inventory.
# Emits one compact JSON object. Every optional CIM class is isolated so a missing
# class (for example no battery on a desktop) never hides the rest of the profile.
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$OutputEncoding = [Text.Encoding]::UTF8

function Clean-Text($value) {
    if ($null -eq $value) { return $null }
    if ($value -is [array]) { $value = ($value | ForEach-Object { [string]$_ }) -join '' }
    $text = ([string]$value -replace "`0", '').Trim()
    if ($text.Length -eq 0) { return $null }
    return $text
}
function Date-Text($value) {
    if ($null -eq $value -or [string]::IsNullOrWhiteSpace([string]$value)) { return $null }
    if ($value -is [datetime]) { return $value.ToString('yyyy-MM-dd') }
    try { return ([datetime]$value).ToString('yyyy-MM-dd') } catch {}
    try { return ([Management.ManagementDateTimeConverter]::ToDateTime([string]$value)).ToString('yyyy-MM-dd') }
    catch { return $null }
}
function Uid-Text($value) {
    if ($null -eq $value) { return $null }
    try { return Clean-Text (-join ($value | Where-Object { $_ -ne 0 } | ForEach-Object { [char]$_ })) }
    catch { return $null }
}
function Positive-Number($value) {
    if ($null -eq $value) { return $null }
    try { $number = [int64]$value; if ($number -gt 0) { return $number } else { return $null } }
    catch { return $null }
}

$errors = New-Object System.Collections.Generic.List[string]

# ---------- computer, firmware, board, OS ----------
$systemInfo = [ordered]@{ manufacturer = $null; model = $null }
try {
    $cs = Get-CimInstance Win32_ComputerSystem -OperationTimeoutSec 5 -ErrorAction Stop | Select-Object -First 1
    $systemInfo.manufacturer = Clean-Text $cs.Manufacturer
    $systemInfo.model = Clean-Text $cs.Model
} catch { $errors.Add('ComputerSystem') }

$biosInfo = [ordered]@{ manufacturer = $null; version = $null; date = $null }
try {
    $bios = Get-CimInstance Win32_BIOS -OperationTimeoutSec 5 -ErrorAction Stop | Select-Object -First 1
    $biosInfo.manufacturer = Clean-Text $bios.Manufacturer
    $biosInfo.version = Clean-Text $bios.SMBIOSBIOSVersion
    $biosInfo.date = Date-Text $bios.ReleaseDate
} catch { $errors.Add('BIOS') }

$boardInfo = [ordered]@{ manufacturer = $null; product = $null; version = $null }
try {
    $board = Get-CimInstance Win32_BaseBoard -OperationTimeoutSec 5 -ErrorAction Stop | Select-Object -First 1
    $boardInfo.manufacturer = Clean-Text $board.Manufacturer
    $boardInfo.product = Clean-Text $board.Product
    $boardInfo.version = Clean-Text $board.Version
} catch { $errors.Add('BaseBoard') }

$osInfo = [ordered]@{ caption = $null; version = $null; build = $null; architecture = $null; installed = $null }
try {
    $os = Get-CimInstance Win32_OperatingSystem -OperationTimeoutSec 5 -ErrorAction Stop | Select-Object -First 1
    $osInfo.caption = Clean-Text $os.Caption
    $osInfo.version = Clean-Text $os.Version
    $osInfo.build = Clean-Text $os.BuildNumber
    $osInfo.architecture = Clean-Text $os.OSArchitecture
    $osInfo.installed = Date-Text $os.InstallDate
} catch { $errors.Add('OperatingSystem') }

# ---------- CPU ----------
$cpuInfo = [ordered]@{ name = $null; manufacturer = $null; socket = $null; cores = $null; logical = $null; max_mhz = $null; l2_kb = $null; l3_kb = $null; architecture = $null }
try {
    $cpu = Get-CimInstance Win32_Processor -OperationTimeoutSec 5 -ErrorAction Stop | Select-Object -First 1
    $cpuInfo.name = Clean-Text $cpu.Name
    $cpuInfo.manufacturer = Clean-Text $cpu.Manufacturer
    $cpuInfo.socket = Clean-Text $cpu.SocketDesignation
    $cpuInfo.cores = Positive-Number $cpu.NumberOfCores
    $cpuInfo.logical = Positive-Number $cpu.NumberOfLogicalProcessors
    $cpuInfo.max_mhz = Positive-Number $cpu.MaxClockSpeed
    $cpuInfo.l2_kb = Positive-Number $cpu.L2CacheSize
    $cpuInfo.l3_kb = Positive-Number $cpu.L3CacheSize
    $cpuInfo.architecture = Clean-Text $cpu.Architecture
} catch { $errors.Add('Processor') }

# ---------- memory modules ----------
$memoryTypes = @{ 20 = 'DDR'; 21 = 'DDR2'; 22 = 'DDR2 FB-DIMM'; 24 = 'DDR3'; 26 = 'DDR4'; 27 = 'LPDDR'; 28 = 'LPDDR2'; 29 = 'LPDDR3'; 30 = 'LPDDR4'; 32 = 'HBM'; 33 = 'HBM2'; 34 = 'DDR5'; 35 = 'LPDDR5' }
$formFactors = @{ 8 = 'DIMM'; 12 = 'SODIMM'; 13 = 'SRIMM' }
$memoryModules = @()
$memoryTotal = [int64]0
try {
    $modules = @(Get-CimInstance Win32_PhysicalMemory -OperationTimeoutSec 5 -ErrorAction Stop | Sort-Object DeviceLocator)
    foreach ($module in $modules) {
        $capacity = Positive-Number $module.Capacity
        if ($capacity) { $memoryTotal += $capacity }
        $typeCode = if ($null -ne $module.SMBIOSMemoryType) { [int]$module.SMBIOSMemoryType } else { 0 }
        $formCode = if ($null -ne $module.FormFactor) { [int]$module.FormFactor } else { 0 }
        $memoryModules += [ordered]@{
            locator = Clean-Text $module.DeviceLocator
            bank = Clean-Text $module.BankLabel
            manufacturer = Clean-Text $module.Manufacturer
            part_number = Clean-Text $module.PartNumber
            capacity_bytes = $capacity
            speed_mhz = Positive-Number $module.Speed
            configured_mhz = Positive-Number $module.ConfiguredClockSpeed
            type_code = if ($typeCode -gt 0) { $typeCode } else { $null }
            memory_type = if ($memoryTypes.ContainsKey($typeCode)) { $memoryTypes[$typeCode] } else { $null }
            form_factor = if ($formFactors.ContainsKey($formCode)) { $formFactors[$formCode] } else { $null }
        }
    }
} catch { $errors.Add('PhysicalMemory') }
$memorySlots = $null
try {
    $arrays = @(Get-CimInstance Win32_PhysicalMemoryArray -OperationTimeoutSec 5 -ErrorAction Stop)
    $slotCount = 0
    foreach ($array in $arrays) { $n = Positive-Number $array.MemoryDevices; if ($n) { $slotCount += [int]$n } }
    if ($slotCount -gt 0) { $memorySlots = $slotCount }
} catch { $errors.Add('PhysicalMemoryArray') }
$memoryInfo = [ordered]@{
    modules = @($memoryModules)
    slots = $memorySlots
    total_bytes = if ($memoryTotal -gt 0) { $memoryTotal } else { $null }
}

# ---------- GPU / display adapters ----------
$videoControllers = @()
try {
    $videoControllers = @(Get-CimInstance Win32_VideoController -OperationTimeoutSec 5 -ErrorAction Stop | ForEach-Object {
        [ordered]@{
            name = Clean-Text $_.Name
            driver_version = Clean-Text $_.DriverVersion
            driver_date = Date-Text $_.DriverDate
            video_processor = Clean-Text $_.VideoProcessor
            current_width = Positive-Number $_.CurrentHorizontalResolution
            current_height = Positive-Number $_.CurrentVerticalResolution
            current_refresh = Positive-Number $_.CurrentRefreshRate
        }
    })
} catch { $errors.Add('VideoController') }

# ---------- monitor identity (EDID text only; no serial numbers are returned) ----------
$monitors = @()
try {
    $monitors = @(Get-CimInstance -Namespace root\wmi -ClassName WmiMonitorID -OperationTimeoutSec 5 -ErrorAction Stop | ForEach-Object {
        [ordered]@{
            manufacturer = Uid-Text $_.ManufacturerName
            name = Uid-Text $_.UserFriendlyName
            year = Positive-Number $_.YearOfManufacture
            week = Positive-Number $_.WeekOfManufacture
        }
    })
} catch { $errors.Add('WmiMonitorID') }

# ---------- battery (desktops simply report present=false) ----------
$batteryInfo = [ordered]@{ present = $false; name = $null; designed_mwh = $null; full_mwh = $null; charge_percent = $null; cycle_count = $null; status = $null }
try {
    $battery = @(Get-CimInstance Win32_Battery -OperationTimeoutSec 5 -ErrorAction Stop | Select-Object -First 1)
    if ($battery.Count -gt 0) {
        $batteryInfo.present = $true
        if ($null -ne $battery.EstimatedChargeRemaining) { $batteryInfo.charge_percent = [int]$battery.EstimatedChargeRemaining }
        if ($null -ne $battery.BatteryStatus) { $batteryInfo.status = [int]$battery.BatteryStatus }
        try {
            $static = Get-CimInstance -Namespace root\wmi -ClassName BatteryStaticData -OperationTimeoutSec 5 -ErrorAction Stop | Select-Object -First 1
            $batteryInfo.name = Clean-Text $static.ManufactureName
            $batteryInfo.designed_mwh = Positive-Number $static.DesignedCapacity
        } catch { $errors.Add('BatteryStaticData') }
        try {
            $full = Get-CimInstance -Namespace root\wmi -ClassName BatteryFullChargedCapacity -OperationTimeoutSec 5 -ErrorAction Stop | Select-Object -First 1
            $batteryInfo.full_mwh = Positive-Number $full.FullChargedCapacity
        } catch { $errors.Add('BatteryFullChargedCapacity') }
        try {
            $cycles = Get-CimInstance -Namespace root\wmi -ClassName BatteryCycleCount -OperationTimeoutSec 5 -ErrorAction Stop | Select-Object -First 1
            $batteryInfo.cycle_count = Positive-Number $cycles.CycleCount
        } catch { $errors.Add('BatteryCycleCount') }
    }
} catch { $errors.Add('Battery') }

[ordered]@{
    generated_at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    system = $systemInfo
    bios = $biosInfo
    board = $boardInfo
    os = $osInfo
    cpu = $cpuInfo
    memory = $memoryInfo
    gpus = @($videoControllers)
    monitors = @($monitors)
    battery = $batteryInfo
    errors = @($errors.ToArray())
} | ConvertTo-Json -Depth 7 -Compress
