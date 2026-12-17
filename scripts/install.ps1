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
    $iconDir = Join-Path $ZenDir 'browser\chrome\icons\default'
    foreach ($ico in 'main-window.ico', 'default.ico') {
        $p = Join-Path $iconDir $ico
        if (Test-Path $p) { Remove-Item $p -Force -Confirm:$false }
    }
    $veDir = Join-Path $ZenDir 'browser\VisualElements'
    foreach ($png in 'VisualElements_150.png', 'VisualElements_70.png') {
        $bak = Join-Path $veDir "$png.zen.bak"
        if (Test-Path $bak) { Move-Item $bak (Join-Path $veDir $png) -Force }
    }
    $startLnk = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Zen.lnk'
    if (Test-Path $startLnk) {
        $sh = New-Object -ComObject WScript.Shell
        $lnk = $sh.CreateShortcut($startLnk)
        $lnk.IconLocation = ',0'
        $lnk.Save()
    }
    Write-Output "zen-mods removed from $ZenDir. Restart Zen."
    return
}

Copy-Item (Join-Path $repo 'bridge\zen-mods-config.js') $loader -Force
Copy-Item (Join-Path $repo 'bridge\zen-mods-prefs.js') $prefs -Force
New-Item -ItemType Directory -Force (Join-Path $modules 'animations') | Out-Null
New-Item -ItemType Directory -Force (Join-Path $modules 'assets') | Out-Null
Copy-Item (Join-Path $repo 'bridge\zenmods\*.mjs') $modules -Force
Copy-Item (Join-Path $repo 'bridge\zenmods\*.css') $modules -Force
Copy-Item (Join-Path $repo 'mods\animations\chrome.css') (Join-Path $modules 'animations\chrome.css') -Force

# Install Google Chrome logo assets (in-browser, live window/taskbar icon, VisualElements, Start Menu shortcut).
$assetsSrc = Join-Path $repo 'assets'
if (Test-Path $assetsSrc) {
    Copy-Item (Join-Path $assetsSrc '*') (Join-Path $modules 'assets') -Force
    $chromeIco = Join-Path $assetsSrc 'chrome.ico'
    if (Test-Path $chromeIco) {
        $iconDir = Join-Path $ZenDir 'browser\chrome\icons\default'
        New-Item -ItemType Directory -Force $iconDir | Out-Null
        Copy-Item $chromeIco (Join-Path $iconDir 'main-window.ico') -Force
        Copy-Item $chromeIco (Join-Path $iconDir 'default.ico') -Force
        $startLnk = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Zen.lnk'
        if (Test-Path $startLnk) {
            $sh = New-Object -ComObject WScript.Shell
            $lnk = $sh.CreateShortcut($startLnk)
            $lnk.IconLocation = "$(Join-Path $iconDir 'main-window.ico'),0"
            $lnk.Save()
        }
    }
    $veDir = Join-Path $ZenDir 'browser\VisualElements'
    if (Test-Path $veDir) {
        foreach ($pair in @(@('chrome-logo-150.png', 'VisualElements_150.png'), @('chrome-logo-70.png', 'VisualElements_70.png'))) {
            $src = Join-Path $assetsSrc $pair[0]
            $dst = Join-Path $veDir $pair[1]
            $bak = "$dst.zen.bak"
            if ((Test-Path $src) -and (Test-Path $dst)) {
                if (-not (Test-Path $bak)) { Copy-Item $dst $bak -Force }
                Copy-Item $src $dst -Force
            }
        }
    }
}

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
