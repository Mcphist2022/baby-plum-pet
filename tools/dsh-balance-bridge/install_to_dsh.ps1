<#
.SYNOPSIS
    Safely mounts or unmounts the @local/baby-plum-balance-bridge headless plugin in DeepSeek Harness (DSH).
.DESCRIPTION
    Idempotent installer that ONLY:
      1) Creates/removes a directory junction under <DshProfileDir>\node_modules\@local\baby-plum-balance-bridge
      2) Updates <DshProfileDir>\package.json (with an automatic timestamped .bak backup before writing)
    Never modifies cordis.yml or @local/balance-viewer.
.EXAMPLE
    .\install_to_dsh.ps1 -WhatIf
    .\install_to_dsh.ps1
    .\install_to_dsh.ps1 -Uninstall
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [switch]$Uninstall,
    [string]$DshProfileDir = 'C:\Users\87909\.dsh\profiles\desktop',
    [string]$PluginSourceDir = ''
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if ([string]::IsNullOrWhiteSpace($PluginSourceDir)) {
    $PluginSourceDir = $PSScriptRoot
    if ([string]::IsNullOrWhiteSpace($PluginSourceDir)) {
        $PluginSourceDir = Split-Path -Parent $MyInvocation.MyCommand.Path
    }
}

$PluginName = '@local/baby-plum-balance-bridge'
$PackageJsonPath = Join-Path $DshProfileDir 'package.json'
$NodeModulesLocalDir = Join-Path $DshProfileDir 'node_modules\@local'
$JunctionPath = Join-Path $NodeModulesLocalDir 'baby-plum-balance-bridge'

function Resolve-NormalizedPath {
    param([Parameter(Mandatory = $true)][string]$PathValue)
    return (Resolve-Path -LiteralPath $PathValue).ProviderPath.TrimEnd('\')
}

function Write-Utf8NoBom {
    param(
        [Parameter(Mandatory = $true)][string]$PathValue,
        [Parameter(Mandatory = $true)][string]$Text
    )
    $encoding = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($PathValue, $Text, $encoding)
}

function Get-ReparseTargetNormalized {
    param([Parameter(Mandatory = $true)][string]$PathValue)
    $item = Get-Item -LiteralPath $PathValue -Force
    if (-not ($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint)) {
        return $null
    }
    $target = $item.Target
    if ($target -is [array]) {
        $target = $target[0]
    }
    if (-not $target) {
        return ''
    }
    return ([string]$target).TrimEnd('\')
}

if (-not (Test-Path -LiteralPath $DshProfileDir -PathType Container)) {
    throw "DSH profile directory not found: $DshProfileDir"
}
if (-not (Test-Path -LiteralPath $PackageJsonPath -PathType Leaf)) {
    throw "DSH profile package.json not found: $PackageJsonPath"
}

$resolvedSource = Resolve-NormalizedPath -PathValue $PluginSourceDir
if (-not $Uninstall) {
    foreach ($reqFile in @('package.json', 'cordis.patch.yml', 'index.js', 'client.js')) {
        $fullReq = Join-Path $resolvedSource $reqFile
        if (-not (Test-Path -LiteralPath $fullReq -PathType Leaf)) {
            throw "Required plugin file missing: $fullReq"
        }
    }
}

$linkValue = 'link:' + ($resolvedSource -replace '\\', '/')
$rawJson = [System.IO.File]::ReadAllText($PackageJsonPath, [System.Text.Encoding]::UTF8)
$pkg = $rawJson | ConvertFrom-Json

$pkgChanged = $false
$junctionAction = 'none'

if ($Uninstall) {
    Write-Output "[baby-plum-balance-bridge] Mode: UNINSTALL"
    Write-Output "  Profile dir : $DshProfileDir"
    Write-Output "  Junction    : $JunctionPath"

    if (Test-Path -LiteralPath $JunctionPath) {
        $item = Get-Item -LiteralPath $JunctionPath -Force
        if (-not ($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint)) {
            throw "Refusing to remove non-junction directory: $JunctionPath"
        }
        $junctionAction = 'remove'
    }

    if ($pkg.PSObject.Properties['dependencies'] -and $null -ne $pkg.dependencies) {
        if ($pkg.dependencies.PSObject.Properties[$PluginName]) {
            $pkg.dependencies.PSObject.Properties.Remove($PluginName)
            $pkgChanged = $true
        }
    }

    if ($pkg.PSObject.Properties['dsh'] -and $null -ne $pkg.dsh -and
        $pkg.dsh.PSObject.Properties['profile'] -and $null -ne $pkg.dsh.profile -and
        $pkg.dsh.profile.PSObject.Properties['bundles'] -and $null -ne $pkg.dsh.profile.bundles) {
        $oldBundles = @($pkg.dsh.profile.bundles)
        $newBundles = @($oldBundles | Where-Object { $_ -ne $PluginName })
        if ($newBundles.Count -ne $oldBundles.Count) {
            $pkg.dsh.profile.bundles = @($newBundles)
            $pkgChanged = $true
        }
    }

    if ($junctionAction -eq 'remove') {
        if ($PSCmdlet.ShouldProcess($JunctionPath, 'Remove directory junction')) {
            [System.IO.Directory]::Delete($JunctionPath, $false)
            Write-Output "  [OK] Removed junction: $JunctionPath"
        }
    } else {
        Write-Output "  [SKIP] Junction not present."
    }

    if ($pkgChanged) {
        $timestamp = Get-Date -Format 'yyyyMMdd-HHmmss'
        $backupPath = "$PackageJsonPath.$timestamp.bak"
        if ($PSCmdlet.ShouldProcess($PackageJsonPath, "Backup to $backupPath and remove $PluginName")) {
            Copy-Item -LiteralPath $PackageJsonPath -Destination $backupPath -Force
            $outJson = ($pkg | ConvertTo-Json -Depth 16) + "`n"
            Write-Utf8NoBom -PathValue $PackageJsonPath -Text $outJson
            Write-Output "  [OK] Backed up package.json -> $backupPath"
            Write-Output "  [OK] Removed $PluginName from package.json"
        }
    } else {
        Write-Output "  [SKIP] package.json already clean."
    }

    Write-Output "[baby-plum-balance-bridge] Uninstall completed."
    exit 0
}

# === INSTALL MODE ===
Write-Output "[baby-plum-balance-bridge] Mode: INSTALL"
Write-Output "  Plugin src  : $resolvedSource"
Write-Output "  Profile dir : $DshProfileDir"
Write-Output "  Junction    : $JunctionPath"
Write-Output "  Link entry  : $PluginName -> $linkValue"

if (Test-Path -LiteralPath $JunctionPath) {
    $existingTarget = Get-ReparseTargetNormalized -PathValue $JunctionPath
    if ($null -eq $existingTarget) {
        throw "Path already exists and is not a junction: $JunctionPath"
    }
    if ($existingTarget -ieq $resolvedSource) {
        $junctionAction = 'none'
    } else {
        $junctionAction = 'recreate'
    }
} else {
    $junctionAction = 'create'
}

if (-not $pkg.PSObject.Properties['dependencies'] -or $null -eq $pkg.dependencies) {
    $pkg | Add-Member -NotePropertyName 'dependencies' -NotePropertyValue ([PSCustomObject]@{}) -Force
    $pkgChanged = $true
}
$currentDep = $null
if ($pkg.dependencies.PSObject.Properties[$PluginName]) {
    $currentDep = [string]$pkg.dependencies.$PluginName
}
if ($currentDep -ne $linkValue) {
    $pkg.dependencies | Add-Member -NotePropertyName $PluginName -NotePropertyValue $linkValue -Force
    $pkgChanged = $true
}

if (-not $pkg.PSObject.Properties['dsh'] -or $null -eq $pkg.dsh) {
    $pkg | Add-Member -NotePropertyName 'dsh' -NotePropertyValue ([PSCustomObject]@{}) -Force
    $pkgChanged = $true
}
if (-not $pkg.dsh.PSObject.Properties['profile'] -or $null -eq $pkg.dsh.profile) {
    $pkg.dsh | Add-Member -NotePropertyName 'profile' -NotePropertyValue ([PSCustomObject]@{}) -Force
    $pkgChanged = $true
}
$bundles = @()
if ($pkg.dsh.profile.PSObject.Properties['bundles'] -and $null -ne $pkg.dsh.profile.bundles) {
    $bundles = @($pkg.dsh.profile.bundles)
}
if ($bundles -notcontains $PluginName) {
    $bundles = @($bundles + $PluginName)
    $pkg.dsh.profile | Add-Member -NotePropertyName 'bundles' -NotePropertyValue $bundles -Force
    $pkgChanged = $true
}

if ($junctionAction -eq 'recreate') {
    if ($PSCmdlet.ShouldProcess($JunctionPath, "Recreate directory junction -> $resolvedSource")) {
        [System.IO.Directory]::Delete($JunctionPath, $false)
        New-Item -ItemType Junction -Path $JunctionPath -Target $resolvedSource | Out-Null
        Write-Output "  [OK] Recreated junction -> $resolvedSource"
    }
} elseif ($junctionAction -eq 'create') {
    if ($PSCmdlet.ShouldProcess($JunctionPath, "Create directory junction -> $resolvedSource")) {
        if (-not (Test-Path -LiteralPath $NodeModulesLocalDir -PathType Container)) {
            New-Item -ItemType Directory -Path $NodeModulesLocalDir -Force | Out-Null
        }
        New-Item -ItemType Junction -Path $JunctionPath -Target $resolvedSource | Out-Null
        Write-Output "  [OK] Created junction -> $resolvedSource"
    }
} else {
    Write-Output "  [SKIP] Junction already points to $resolvedSource"
}

if ($pkgChanged) {
    $timestamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $backupPath = "$PackageJsonPath.$timestamp.bak"
    if ($PSCmdlet.ShouldProcess($PackageJsonPath, "Backup to $backupPath and register $PluginName")) {
        Copy-Item -LiteralPath $PackageJsonPath -Destination $backupPath -Force
        $outJson = ($pkg | ConvertTo-Json -Depth 16) + "`n"
        Write-Utf8NoBom -PathValue $PackageJsonPath -Text $outJson
        Write-Output "  [OK] Backed up package.json -> $backupPath"
        Write-Output "  [OK] Registered $PluginName in package.json (dependencies + dsh.profile.bundles)"
    }
} else {
    Write-Output "  [SKIP] package.json already up to date."
}

Write-Output "[baby-plum-balance-bridge] Done. Restart DeepSeek Harness to activate."
