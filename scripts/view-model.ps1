[CmdletBinding()]
param(
    [Parameter(Mandatory = $true, Position = 0)]
    [string]$Path,
    [string]$Destination,
    [string]$Placements,
    [ValidateRange(0, 65535)]
    [int]$Port = 0,
    [switch]$Rebuild
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$viewer = Join-Path $root "src/web-viewer"
$source = Get-Item -LiteralPath $Path
if ($Rebuild -or !(Test-Path -LiteralPath (Join-Path $viewer "node_modules/three"))) {
    & pnpm --dir $viewer install --frozen-lockfile
    if ($LASTEXITCODE -ne 0) { throw "Viewer dependency installation failed" }
}
if ($source.PSIsContainer -and (Test-Path -LiteralPath (Join-Path $source.FullName "tileset.json") -PathType Leaf)) {
    $dataset = $source.FullName
} elseif (!$source.PSIsContainer -and $source.Name -eq "tileset.json") {
    $dataset = $source.DirectoryName
} else {
    if (!$source.PSIsContainer -and $source.Extension -ne ".glb") {
        throw "Expected a repository GLB, a GLB directory or tileset.json"
    }
    if (!$Destination) {
        $Destination = Join-Path $root ("output/tiles/" + [Guid]::NewGuid().ToString("N"))
    }
    $dataset = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Destination)
    $options = @($source.FullName, $dataset)
    if ($Placements) {
        $options += @("--placements", (Get-Item -LiteralPath $Placements).FullName)
    }
    & dotnet run --project (Join-Path $root "src/ModelProcessor") --configuration Release -- @options
    if ($LASTEXITCODE -ne 0) { throw "Dataset build failed" }
}

Write-Host "Dataset: $dataset"
Push-Location -LiteralPath $viewer
try {
    if ($Rebuild -or !(Test-Path -LiteralPath "dist/index.html")) {
        & pnpm build
        if ($LASTEXITCODE -ne 0) { throw "Viewer build failed" }
    }
    & node scripts/serve-tiles.mjs $dataset $Port
    if ($LASTEXITCODE -ne 0) { throw "Preview server failed" }
} finally {
    Pop-Location
}
