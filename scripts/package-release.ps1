param([string]$Target = "x86_64-pc-windows-gnu")
$ErrorActionPreference = "Stop"
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot "..")).Path
$manifest = Get-Content (Join-Path $root "src-tauri/tauri.conf.json") -Raw | ConvertFrom-Json
$version = $manifest.version
$built = Join-Path $root "src-tauri/target/$Target/release"
$installer = Join-Path $built "bundle/nsis/$($manifest.productName)_${version}_x64-setup.exe"
$files = @((Join-Path $built "cybergame.exe"), (Join-Path $built "WebView2Loader.dll"), (Join-Path $PSScriptRoot "Start-CyberGame-Portable.cmd"))
foreach ($file in @($installer) + $files) {
    if (!(Test-Path -LiteralPath $file -PathType Leaf)) { throw "Missing release file $file" }
}
$release = Join-Path $root "release"
$portable = Join-Path $release "CyberGame-portable"
$null = New-Item -Path $portable -ItemType Directory -Force
$setupName = "CyberGame-$version-x64-setup.exe"
$portableName = "CyberGame-$version-portable-x64.zip"
Copy-Item -LiteralPath $installer -Destination (Join-Path $release $setupName) -Force
Copy-Item -LiteralPath $files -Destination $portable -Force
$portableFiles = $files | ForEach-Object { Join-Path $portable (Split-Path $_ -Leaf) }
Compress-Archive -LiteralPath $portableFiles -DestinationPath (Join-Path $release $portableName) -Force
Get-ChildItem -LiteralPath $release -File |
    Where-Object { $_.Name -match '^(CyberGame|NEXUS-Optimize)-[0-9]+\.[0-9]+\.[0-9]+-(x64-setup\.exe|portable-x64\.zip)$' } |
    Sort-Object Name |
    Get-FileHash -Algorithm SHA256 |
    ForEach-Object { '{0}  {1}' -f $_.Hash.ToLowerInvariant(), (Split-Path $_.Path -Leaf) } |
    Set-Content -Encoding utf8 (Join-Path $release "SHA256SUMS.txt")
$artifacts = @($setupName, $portableName | ForEach-Object {
    $file = Get-Item -LiteralPath (Join-Path $release $_)
    $hash = Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256
    [ordered]@{ name = $_; sha256 = $hash.Hash.ToLowerInvariant(); bytes = $file.Length }
})
$releaseManifest = Join-Path $release "CyberGame-$version-release.json"
[ordered]@{ product = $manifest.productName; platform = 'windows-x64'; version = $version; artifacts = $artifacts } |
    ConvertTo-Json -Depth 4 | Set-Content -Encoding utf8 $releaseManifest
Get-Item -LiteralPath (Join-Path $release $setupName), (Join-Path $release $portableName), $releaseManifest
