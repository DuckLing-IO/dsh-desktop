param(
  [ValidateSet('npx', 'source')][string]$Mode = 'npx',
  [string]$SourcePath = '',
  [string]$InstalledVersion = '',
  [string]$InstallerVersion = '',
  [switch]$Persist
)

$ErrorActionPreference = 'Stop'

function Convert-SemVer([string]$Value) {
  if ($Value -notmatch '^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$') { return $null }
  return [pscustomobject]@{
    Core = @([int]$Matches[1], [int]$Matches[2], [int]$Matches[3])
    Pre = if ($Matches[4]) { @($Matches[4] -split '\.') } else { @() }
  }
}

function Compare-SemVer([string]$Left, [string]$Right) {
  $a = Convert-SemVer $Left
  $b = Convert-SemVer $Right
  if ($null -eq $a -or $null -eq $b) { throw 'Invalid semantic version' }
  for ($index = 0; $index -lt 3; $index++) {
    if ($a.Core[$index] -gt $b.Core[$index]) { return 1 }
    if ($a.Core[$index] -lt $b.Core[$index]) { return -1 }
  }
  if ($a.Pre.Count -eq 0 -and $b.Pre.Count -eq 0) { return 0 }
  if ($a.Pre.Count -eq 0) { return 1 }
  if ($b.Pre.Count -eq 0) { return -1 }
  $length = [Math]::Max($a.Pre.Count, $b.Pre.Count)
  for ($index = 0; $index -lt $length; $index++) {
    if ($index -ge $a.Pre.Count) { return -1 }
    if ($index -ge $b.Pre.Count) { return 1 }
    $leftNumber = 0
    $rightNumber = 0
    $leftNumeric = [int]::TryParse($a.Pre[$index], [ref]$leftNumber)
    $rightNumeric = [int]::TryParse($b.Pre[$index], [ref]$rightNumber)
    if ($leftNumeric -and $rightNumeric -and $leftNumber -ne $rightNumber) { return $(if ($leftNumber -gt $rightNumber) { 1 } else { -1 }) }
    if ($leftNumeric -and -not $rightNumeric) { return -1 }
    if (-not $leftNumeric -and $rightNumeric) { return 1 }
    $comparison = [string]::CompareOrdinal($a.Pre[$index], $b.Pre[$index])
    if ($comparison -ne 0) { return $(if ($comparison -gt 0) { 1 } else { -1 }) }
  }
  return 0
}

function Save-Selection([string]$SelectedMode, [string]$SelectedPath, [string]$Version) {
  if (-not $Persist) { return }
  $key = 'HKCU:\Software\DSHDesktop'
  New-Item $key -Force | Out-Null
  New-ItemProperty $key -Name DshLaunchMode -Value $SelectedMode -PropertyType String -Force | Out-Null
  New-ItemProperty $key -Name DetectedVersion -Value $Version -PropertyType String -Force | Out-Null
  if ($SelectedMode -eq 'source') {
    New-ItemProperty $key -Name DshSourcePath -Value $SelectedPath -PropertyType String -Force | Out-Null
  } else {
    Remove-ItemProperty $key -Name DshSourcePath -ErrorAction SilentlyContinue
  }
  Remove-ItemProperty $key -Name DshPackagePath -ErrorAction SilentlyContinue
  Remove-ItemProperty $key -Name DshSource -ErrorAction SilentlyContinue
}

function Find-SourceRoot([string]$Candidate) {
  if (-not $Candidate) { return $null }
  $current = $Candidate.Trim().Trim('"')
  if ((Split-Path $current -Leaf) -eq 'package.json') { $current = Split-Path $current -Parent }
  for ($depth = 0; $depth -lt 5; $depth++) {
    $manifestPath = Join-Path $current 'package.json'
    if (Test-Path $manifestPath -PathType Leaf) {
      try { $manifest = Get-Content $manifestPath -Raw | ConvertFrom-Json } catch { return $null }
      if ($manifest.name -eq '@deepseek-ai/dsh-root') { return (Resolve-Path $current).Path }
    }
    $parent = Split-Path $current -Parent
    if (-not $parent -or $parent -eq $current) { break }
    $current = $parent
  }
  return $null
}

function Find-NpxCachedDsh {
  $npm = Get-Command npm.cmd -ErrorAction SilentlyContinue
  if ($null -eq $npm) { $npm = Get-Command npm -ErrorAction SilentlyContinue }
  if ($null -eq $npm) { return $null }
  try { $cacheRoot = @(& $npm.Source config get cache 2>$null | Select-Object -Last 1)[0].ToString().Trim() } catch { return $null }
  if (-not $cacheRoot) { return $null }
  $npxRoot = Join-Path $cacheRoot '_npx'
  if (-not (Test-Path $npxRoot -PathType Container)) { return $null }
  $entries = @(Get-ChildItem $npxRoot -Directory -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending)
  foreach ($entry in $entries) {
    $packageRoot = Join-Path $entry.FullName 'node_modules\@deepseek-ai\dsh'
    $manifestPath = Join-Path $packageRoot 'package.json'
    if (-not (Test-Path $manifestPath -PathType Leaf)) { continue }
    try { $manifest = Get-Content $manifestPath -Raw | ConvertFrom-Json } catch { continue }
    if ($manifest.name -ne '@deepseek-ai/dsh' -or $null -eq (Convert-SemVer $manifest.version)) { continue }
    $binRelative = if ($manifest.bin -is [string]) { $manifest.bin } else { $manifest.bin.dsh }
    if (-not $binRelative -or -not (Test-Path (Join-Path $packageRoot $binRelative) -PathType Leaf)) { continue }
    return [pscustomobject]@{ Version = $manifest.version; PackageRoot = $packageRoot }
  }
  return $null
}

if ($InstalledVersion -and $InstallerVersion) {
  if ((Compare-SemVer $InstalledVersion $InstallerVersion) -gt 0) {
    Write-Output "DOWNGRADE|$InstalledVersion|$InstallerVersion"
    exit 5
  }
}

$node = Get-Command node.exe -ErrorAction SilentlyContinue
if ($null -eq $node) { $node = Get-Command node -ErrorAction SilentlyContinue }
if ($null -eq $node) {
  Write-Output 'NODE_NOT_FOUND'
  exit 2
}

if ($Mode -eq 'npx') {
  $npx = Get-Command npx.cmd -ErrorAction SilentlyContinue
  if ($null -eq $npx) { $npx = Get-Command npx -ErrorAction SilentlyContinue }
  if ($null -eq $npx) {
    Write-Output 'NPX_NOT_FOUND'
    exit 2
  }

  $cachedDsh = Find-NpxCachedDsh
  if ($null -eq $cachedDsh) {
    Write-Output 'NPX_DEEPSEEK_HARNESS_NOT_PREPARED'
    exit 2
  }
  $version = $cachedDsh.Version
  if ((Compare-SemVer $version '0.1.0-rc.6') -lt 0) {
    Write-Output "DEEPSEEK_HARNESS_VERSION_TOO_OLD|$version"
    exit 3
  }
  Save-Selection 'npx' '' $version
  Write-Output "READY|npx|$version|$($cachedDsh.PackageRoot)"
  exit 0
}

$pnpm = Get-Command pnpm.cmd -ErrorAction SilentlyContinue
if ($null -eq $pnpm) { $pnpm = Get-Command pnpm -ErrorAction SilentlyContinue }
if ($null -eq $pnpm) {
  Write-Output 'PNPM_NOT_FOUND'
  exit 2
}

$sourceRoot = Find-SourceRoot $SourcePath
if (-not $sourceRoot) {
  Write-Output 'DEEPSEEK_HARNESS_SOURCE_NOT_FOUND'
  exit 2
}

try { $rootManifest = Get-Content (Join-Path $sourceRoot 'package.json') -Raw | ConvertFrom-Json } catch { Write-Output 'DEEPSEEK_HARNESS_MANIFEST_INVALID'; exit 2 }
$requiredFiles = @(
  'pnpm-workspace.yaml',
  'apps\cli\package.json',
  'apps\cli\src\bin.ts'
)
if (-not $rootManifest.scripts.dsh -or @($requiredFiles | Where-Object { -not (Test-Path (Join-Path $sourceRoot $_) -PathType Leaf) }).Count -gt 0) {
  Write-Output 'DEEPSEEK_HARNESS_SOURCE_INVALID'
  exit 2
}
try { $cliManifest = Get-Content (Join-Path $sourceRoot 'apps\cli\package.json') -Raw | ConvertFrom-Json } catch { Write-Output 'DEEPSEEK_HARNESS_MANIFEST_INVALID'; exit 2 }
if ($cliManifest.name -ne '@deepseek-ai/dsh' -or $null -eq (Convert-SemVer $cliManifest.version)) {
  Write-Output 'DEEPSEEK_HARNESS_SOURCE_INVALID'
  exit 2
}
if (-not (Test-Path (Join-Path $sourceRoot 'node_modules') -PathType Container)) {
  Write-Output 'DEEPSEEK_HARNESS_SOURCE_DEPENDENCIES_MISSING'
  exit 2
}
if (-not (Test-Path (Join-Path $sourceRoot 'apps\cli\lib\bin.js') -PathType Leaf)) {
  Write-Output 'DEEPSEEK_HARNESS_SOURCE_NOT_BUILT'
  exit 2
}

Save-Selection 'source' $sourceRoot $cliManifest.version
Write-Output "READY|source|$($cliManifest.version)|$sourceRoot"
exit 0
