[CmdletBinding()]
param(
    [ValidateSet("single","stream","incremental")][string]$Mode = "stream",
    [string]$Sample = "C:\Program Files\Autodesk\Revit 2019\Samples\rst_basic_sample_project.rvt",
    [ValidateRange(1,4096)][int]$BatchLimit = 4096,
    [ValidateRange(1,10)][int]$Trials = 3,
    [string]$Plugin,
    [string]$Processor,
    [string]$WorkRoot,
    [switch]$Draco,
    [switch]$Links,
    [switch]$Rotate
)
$ErrorActionPreference='Stop'
$hostDir = "C:\Program Files\Autodesk\Revit 2019"
$run = [Guid]::NewGuid().ToString("N")
$repo = (Resolve-Path (Join-Path $PSScriptRoot "../..")).Path
if (!$Plugin) { $Plugin = "$repo/output/Revit2019" }
if (!$Processor) { $Processor = "$repo/output/ModelProcessor/ModelProcessor.exe" }
if (!$WorkRoot) { $WorkRoot = "$repo/output" }
$dir = Join-Path $WorkRoot "revit-$run"
Write-Host "Run $dir"
New-Item -ItemType Directory -Path $dir | Out-Null
Copy-Item -LiteralPath $Sample -Destination "$dir/sample.rvt"
Copy-Item "$Plugin/*.dll" $dir
(Resolve-Path $Processor).Path | Set-Content "$dir/processor.txt" -Encoding utf8
if ($Mode -eq "stream") { New-Item -ItemType File -Path "$dir/stream" | Out-Null }
if ($Mode -eq "incremental") { @($BatchLimit, $Trials) | Set-Content -LiteralPath "$dir/incremental" -Encoding ascii }
if ($Draco) { New-Item -ItemType File -Path "$dir/draco" | Out-Null }
if ($Links -or $Rotate) { New-Item -ItemType File -Path "$dir/links" | Out-Null }
if ($Rotate) { New-Item -ItemType File -Path "$dir/rotate" | Out-Null }
$csc = & "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe" -latest -requires Microsoft.Component.MSBuild -find MSBuild\**\Bin\Roslyn\csc.exe | Select-Object -First 1
& $csc /nologo /target:library /platform:x64 /define:REVIT2019 "/out:$dir/RevitHostTest.dll" "/r:$hostDir/RevitAPI.dll" "/r:$hostDir/RevitAPIUI.dll" "/r:$dir/RevitGltfExporter.2019.dll" "/r:$dir/GltfExporter.Shared.dll" "$PSScriptRoot/RevitHostTest.cs" "$PSScriptRoot/IncrementalTest.cs"
if($LASTEXITCODE){throw "Revit smoke build failed"}
@"
<?xml version="1.0" encoding="utf-8"?>
<RevitAddIns>
  <AddIn Type="Application">
    <Name>GLB Samples</Name>
    <Assembly>$dir\RevitHostTest.dll</Assembly>
    <AddInId>7DEAB059-4EF6-4D26-928C-90A36D8E5692</AddInId>
    <FullClassName>RevitHostTest</FullClassName>
    <VendorId>LOCAL</VendorId>
    <VendorDescription>GLB export test</VendorDescription>
  </AddIn>
</RevitAddIns>
"@ | Set-Content "$dir/Smoke.addin" -Encoding utf8
@'
' Revit journal for an isolated sample test.
Dim Jrn
Set Jrn = CrsJournalScript
Jrn.Command "StartupPage" , "Exit the application , ID_APP_EXIT"
'@ | Set-Content "$dir/journal.txt" -Encoding ascii
$p = Start-Process -FilePath "$hostDir/Revit.exe" -ArgumentList "/nosplash ""$dir\journal.txt""" -WorkingDirectory $dir -WindowStyle Hidden -PassThru
$timeout = if ($Mode -eq 'incremental') { 900000 } else { 240000 }
if (!$p.WaitForExit($timeout)) { throw "Timeout in test process $($p.Id), see $dir" }
$log = Join-Path $dir "result.txt"
if (!(Test-Path $log)) { throw "No test output, see journal in $dir" }
$rows = Get-Content -LiteralPath $log -Encoding UTF8
if ($rows[-1] -ne "PASS") { throw ($rows -join [Environment]::NewLine) }
if ($Mode -eq "incremental") {
    Import-Csv "$dir/times.csv" | Format-Table | Out-Host
    return [pscustomobject]@{ path=$dir; mode=$Mode; view=$rows[0] }
}
$ms,$peak,$bytes = $rows[0].Split(',')
if ($Mode -eq "single") {
    & $Processor "$dir/model.glb" "$dir/model.tiles" | Out-Null
    if ($LASTEXITCODE) { throw "Processing failed" }
}
[pscustomobject]@{ path=$dir; mode=$Mode; view=$rows[1]; captureMs=[long]$ms; peakBytes=[long]$peak; sourceBytes=[long]$bytes }
