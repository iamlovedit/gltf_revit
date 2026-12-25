[CmdletBinding()]
param(
    [string]$AutoCAD = 'C:\Program Files\Autodesk\AutoCAD 2020',
    [string]$Drawing = 'blocks',
    [ValidateSet('single','stream','incremental')][string]$Mode = 'stream',
    [ValidateRange(1,4096)][int]$BatchLimit = 4096,
    [ValidateRange(1,10)][int]$Trials = 3,
    [string]$Plugin,
    [string]$Processor,
    [string]$WorkRoot,
    [switch]$NoProperties,
    [switch]$Draco
)
$ErrorActionPreference = "Stop"
$repo = (Resolve-Path (Join-Path $PSScriptRoot "../..")).Path
if (!$Plugin) { $Plugin = Join-Path $repo 'output/AutoCadGltfExporter.bundle/Contents' }
if (!$Processor) { $Processor = "$repo/output/ModelProcessor/ModelProcessor.exe" }
if (!$WorkRoot) { $WorkRoot = "$repo/output" }
$env:GLB_TEST_PROCESSOR = (Resolve-Path $Processor).Path
$env:GLB_TEST_DWG = if ($Drawing -in 'blocks', 'modules', 'mixed-modules', 'nested-modules') { $Drawing } else { (Resolve-Path -LiteralPath $Drawing).Path }
$env:GLB_TEST_MODE = $Mode
$env:GLB_TEST_LIMIT = $BatchLimit
$env:GLB_TEST_TRIALS = $Trials
$env:GLB_TEST_PROPS = [int](!$NoProperties)
$env:GLB_TEST_DRACO = [int]$Draco.IsPresent
$run = [Guid]::NewGuid().ToString("N")
$dir = Join-Path $WorkRoot "cad-$run"
New-Item -ItemType Directory -Path $dir | Out-Null
$env:GLB_TEST_DEST = Join-Path $dir $Mode
Write-Host "Run $dir"
Copy-Item -Path "$Plugin/*.dll" -Destination $dir
$compiler = & "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe" -latest -requires Microsoft.Component.MSBuild -find MSBuild\**\Bin\Roslyn\csc.exe | Select-Object -First 1
& $compiler /nologo /target:library /platform:x64 "/out:$dir/CadExportTest.dll" "/r:$dir/GltfExporter.Shared.dll" `
    "/r:$AutoCAD/acdbmgd.dll" "/r:$AutoCAD/accoremgd.dll" "/r:$AutoCAD/acmgd.dll" "$PSScriptRoot/CadExportTest.cs" "$PSScriptRoot/IncrementalTest.cs"
if ($LASTEXITCODE) { throw "Test build failed" }
$script = Join-Path $dir 'export.scr'
@('_.NETLOAD', ('"' + $dir.Replace('\','/') + '/CadExportTest.dll"'), 'BENCHTILES', '_.QUIT', '_Y', '') | Set-Content -LiteralPath $script -Encoding ascii
$console = Join-Path $AutoCAD "accoreconsole.exe"
$process = Start-Process -FilePath $console -ArgumentList "/isolate GLB$run ""$dir"" /s ""$script""" -WindowStyle Hidden -PassThru -Wait -RedirectStandardOutput "$dir/console.log" -RedirectStandardError "$dir/errors.log"
$log = "$env:GLB_TEST_DEST.txt"
if (!(Test-Path $log)) { throw "Core Console failed, see $dir/console.log" }
$result = @(Get-Content -LiteralPath $log)
if ($result[-1] -ne "PASS" -or $process.ExitCode) { throw "Core exit $($process.ExitCode), $($result -join [Environment]::NewLine)" }
if ($Mode -eq "incremental") {
    Import-Csv "$dir/times.csv" | Format-Table | Out-Host
    return [pscustomobject]@{ path=$dir; mode=$Mode }
}
$ms,$peak,$bytes = $result[0].Split(',')
[pscustomobject]@{ path=$env:GLB_TEST_DEST; mode=$Mode; captureMs=[long]$ms; peakBytes=[long]$peak; sourceBytes=[long]$bytes }
