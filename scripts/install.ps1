<#
.SYNOPSIS
  Installs or removes zen-mods in a Zen Browser installation.
.DESCRIPTION
  Copies the loader, its preference file and the zenmods folder into the Zen install folder,
  and the built MCP server into bin\.
  Zen reads them at its next start. Run again after editing files in this repository.
.EXAMPLE
  .\install.ps1
  .\install.ps1 -Uninstall
#>
param(
    [string]$ZenDir = (Join-Path $env:LOCALAPPDATA 'Zen Browser'),
    [switch]$Uninstall
)

$ErrorActionPreference = 'Stop'
$repo = Split-Path $PSScriptRoot -Parent
$loader = Join-Path $ZenDir 'zen-mods-config.js'
$prefs = Join-Path $ZenDir 'defaults\pref\zen-mods-prefs.js'
$modules = Join-Path $ZenDir 'zenmods'

if (-not (Test-Path (Join-Path $ZenDir 'zen.exe'))) {
    throw "Zen was not found in '$ZenDir'. Pass -ZenDir with the folder that holds zen.exe."
}

if ($Uninstall) {
    foreach ($path in $loader, $prefs, $modules) {
        if (Test-Path $path) { Remove-Item $path -Recurse -Force -Confirm:$false }
    }
    Write-Output "zen-mods removed from $ZenDir. Restart Zen."
    return
}

Copy-Item (Join-Path $repo 'bridge\zen-mods-config.js') $loader -Force
Copy-Item (Join-Path $repo 'bridge\zen-mods-prefs.js') $prefs -Force
New-Item -ItemType Directory -Force (Join-Path $modules 'animations') | Out-Null
Copy-Item (Join-Path $repo 'bridge\zenmods\*.mjs') $modules -Force
Copy-Item (Join-Path $repo 'bridge\zenmods\*.css') $modules -Force
Copy-Item (Join-Path $repo 'mods\animations\chrome.css') (Join-Path $modules 'animations\chrome.css') -Force

# Each extension folder gets the shared background script next to its own manifest and config.
$extensions = Join-Path $modules 'extensions'
$shared = Join-Path $repo 'extensions\assistant\background.js'
$sources = Get-ChildItem (Join-Path $repo 'extensions') -Directory |
    Where-Object { Test-Path (Join-Path $_.FullName 'manifest.json') }
foreach ($source in $sources) {
    $target = Join-Path $extensions $source.Name
    New-Item -ItemType Directory -Force $target | Out-Null
    Copy-Item (Join-Path $source.FullName '*') $target -Force
    Copy-Item $shared $target -Force
}

# The MCP server runs from bin\ so that a later "cargo build" is not blocked by a running copy.
$built = Join-Path $repo 'mcp\target\release\zen-mcp.exe'
if (Test-Path $built) {
    $bin = Join-Path $repo 'bin'
    New-Item -ItemType Directory -Force $bin | Out-Null
    $target = Join-Path $bin 'zen-mcp.exe'
    $old = Join-Path $bin 'zen-mcp.old.exe'
    $same = (Test-Path $target) -and ((Get-FileHash $built).Hash -eq (Get-FileHash $target).Hash)
    if (-not $same) {
        try {
            Copy-Item $built $target -Force
        } catch {
            # A running copy cannot be overwritten, but Windows lets it be renamed. MCP clients
            # that are open keep the old file; new ones start the new build.
            Remove-Item $old -Force -Confirm:$false -ErrorAction SilentlyContinue
            Rename-Item $target $old
            Copy-Item $built $target
            Write-Warning "zen-mcp.exe was in use. Restart your MCP client to get the new build."
        }
    }
}
Write-Output "zen-mods installed in $ZenDir. Restart Zen to load it."
