[CmdletBinding()]
param(
    [string]$Destination
)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
if (!$Destination) { $Destination = Join-Path $root "output/ModelProcessor" }
$viewer = Join-Path $root "src/web-viewer"
if (!(Test-Path -LiteralPath (Join-Path $viewer "node_modules/three"))) {
    & pnpm --dir $viewer install --frozen-lockfile
    if ($LASTEXITCODE -ne 0) { throw "Viewer dependencies failed" }
}
& pnpm --dir $viewer build
if ($LASTEXITCODE -ne 0) { throw "Viewer build failed" }
& dotnet publish (Join-Path $root "src/ModelProcessor") -c Release -o $Destination
if ($LASTEXITCODE -ne 0) { throw "ModelProcessor publish failed" }
$server = Join-Path $Destination "scripts"
New-Item -ItemType Directory -Path $server -Force | Out-Null
Copy-Item -LiteralPath (Join-Path $viewer "scripts/serve-tiles.mjs") -Destination $server -Force
Copy-Item -LiteralPath (Join-Path $viewer "dist") -Destination $Destination -Recurse -Force
foreach ($file in "ModelProcessor.exe", "draco_decoder.wasm", "draco_wasm_wrapper.cjs", "dist/index.html") {
    if (!(Test-Path -LiteralPath (Join-Path $Destination $file))) { throw "Missing model tool file $file" }
}
Write-Host "3D Tiles tools ready in $Destination"
