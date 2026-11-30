# Installs or updates PoE2 Trade Mod Filter for Brave, Chrome or Edge on Windows.
# Run install.bat, or: powershell -ExecutionPolicy Bypass -File install.ps1 [-Browser Brave|Chrome|Edge]
param([ValidateSet('Brave', 'Chrome', 'Edge')][string]$Browser)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

$ZipUrl = 'https://github.com/Attrom/poe2-trade-extension/archive/refs/heads/main.zip'
if (-not $env:LOCALAPPDATA) { throw 'LOCALAPPDATA is not set.' }
$Dest = Join-Path $env:LOCALAPPDATA 'PoE2TradeModFilter'

$Browsers = @(
    @{ Name = 'Brave'; Scheme = 'brave'; Exe = 'brave.exe'; Rel = 'BraveSoftware\Brave-Browser' },
    @{ Name = 'Chrome'; Scheme = 'chrome'; Exe = 'chrome.exe'; Rel = 'Google\Chrome' },
    @{ Name = 'Edge'; Scheme = 'edge'; Exe = 'msedge.exe'; Rel = 'Microsoft\Edge' }
)

function Find-Exe($b) {
    foreach ($root in @($env:ProgramFiles, ${env:ProgramFiles(x86)}, $env:LOCALAPPDATA)) {
        if (-not $root) { continue }
        $p = Join-Path $root "$($b.Rel)\Application\$($b.Exe)"
        if (Test-Path -LiteralPath $p) { return $p }
    }
    foreach ($hive in 'HKCU:', 'HKLM:') {
        $item = Get-ItemProperty -Path "$hive\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\$($b.Exe)" -ErrorAction SilentlyContinue
        if ($item -and $item.'(default)') {
            $p = $item.'(default)'.Trim('"')
            if (Test-Path -LiteralPath $p) { return $p }
        }
    }
    return $null
}

$ExtName = 'PoE2 Trade Mod Filter'

# folders of every unpacked copy of this extension, in any profile of the browser
function Get-LoadedCopies($b) {
    $found = @()
    $userData = Join-Path $env:LOCALAPPDATA "$($b.Rel)\User Data"
    if (-not (Test-Path -LiteralPath $userData)) { return $found }
    foreach ($prof in Get-ChildItem -LiteralPath $userData -Directory -ErrorAction SilentlyContinue) {
        foreach ($name in 'Secure Preferences', 'Preferences') {
            $f = Join-Path $prof.FullName $name
            if (-not (Test-Path -LiteralPath $f)) { continue }
            $text = Get-Content -LiteralPath $f -Raw -Encoding UTF8 -ErrorAction SilentlyContinue
            if (-not $text) { continue }
            foreach ($m in [regex]::Matches($text, '"path":"((?:[^"\\]|\\.)*)"')) {
                try {
                    $p = [regex]::Unescape($m.Groups[1].Value)
                    if ($found -contains $p -or -not [IO.Path]::IsPathRooted($p)) { continue }
                    $mf = Join-Path $p 'manifest.json'
                    if (-not (Test-Path -LiteralPath $mf)) { continue }
                    if ((Get-Content -LiteralPath $mf -Raw -Encoding UTF8 | ConvertFrom-Json).name -eq $ExtName) { $found += $p }
                }
                catch { continue }
            }
        }
    }
    return $found
}

function Test-Installed($b) { return [bool](@(Get-LoadedCopies $b) | Where-Object { $_ -eq $Dest }) }

function Copy-Extension($src) {
    if (-not (Test-Path -LiteralPath (Join-Path $src 'manifest.json'))) { throw "No manifest.json in $src" }
    if (Test-Path -LiteralPath $Dest) { Get-ChildItem -LiteralPath $Dest -Force | Remove-Item -Recurse -Force }
    else { New-Item -ItemType Directory -Path $Dest | Out-Null }
    $skipFiles = @('.gitignore', '.gitattributes')
    $skipDirs = @('.git', '.github', 'tools')
    foreach ($item in Get-ChildItem -LiteralPath $src -Force) {
        if ($item.PSIsContainer) { if ($skipDirs -contains $item.Name) { continue } }
        elseif ($skipFiles -contains $item.Name -or $item.Extension -in '.md', '.bat', '.ps1') { continue }
        Copy-Item -LiteralPath $item.FullName -Destination $Dest -Recurse -Force
    }
}

function Get-Extension {
    $tmp = Join-Path ([IO.Path]::GetTempPath()) ('pmf-' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $tmp | Out-Null
    try {
        $zip = Join-Path $tmp 'main.zip'
        Invoke-WebRequest -Uri $ZipUrl -OutFile $zip -UseBasicParsing
        Expand-Archive -LiteralPath $zip -DestinationPath $tmp -Force
        $src = Get-ChildItem -LiteralPath $tmp -Directory | Select-Object -First 1
        if (-not $src) { throw 'Downloaded archive is empty.' }
        Copy-Extension $src.FullName
    }
    catch {
        if ($PSScriptRoot -and (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'manifest.json'))) {
            Write-Host "Download failed ($($_.Exception.Message)); using the files next to this script."
            Copy-Extension $PSScriptRoot
        }
        else { throw }
    }
    finally { Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue }
}

try {
    Write-Host 'PoE2 Trade Mod Filter'
    Get-Extension
    Write-Host "Files: $Dest"

    $found = @()
    foreach ($b in $Browsers) {
        $exe = Find-Exe $b
        if ($exe) { $b.Path = $exe; $found += $b }
    }

    if ($Browser) {
        $pick = @($found | Where-Object { $_.Name -eq $Browser })
        if (-not $pick) { throw "$Browser was not found." }
        $b = $pick[0]
    }
    elseif ($found.Count -eq 0) {
        Set-Clipboard -Value $Dest
        Write-Host 'No Brave, Chrome or Edge found. Open your browser''s extensions page, turn on Developer mode,'
        Write-Host 'click Load unpacked and pick the folder above (its path is on the clipboard).'
        exit 0
    }
    elseif ($found.Count -eq 1) { $b = $found[0] }
    else {
        for ($i = 0; $i -lt $found.Count; $i++) { Write-Host "  $($i + 1). $($found[$i].Name)" }
        do { $n = Read-Host "Browser (1-$($found.Count))" } until ($n -match '^\d+$' -and [int]$n -ge 1 -and [int]$n -le $found.Count)
        $b = $found[[int]$n - 1]
    }

    $others = @(Get-LoadedCopies $b | Where-Object { $_ -ne $Dest })
    foreach ($o in $others) { Write-Host "Remove the older copy loaded from $o (its card on the extensions page)." -ForegroundColor Yellow }

    if (Test-Installed $b) {
        Write-Host "Updated. Restart $($b.Name), or press reload on the extension card, then refresh the trade site."
        exit 0
    }

    $url = "$($b.Scheme)://extensions"
    Set-Clipboard -Value $url
    Start-Process -FilePath $b.Path
    Write-Host ''
    Write-Host "1. In $($b.Name), click the address bar, press Ctrl+V, then Enter ($url)."
    Write-Host '2. Turn on Developer mode and leave it on.'
    Read-Host '   Press Enter here when done' | Out-Null
    Set-Clipboard -Value $Dest
    Write-Host '3. Click Load unpacked. Click the Folder box, press Ctrl+A, then Ctrl+V, then click Select Folder.'
    Write-Host '   Waiting for the extension to appear...'
    $ok = $false
    for ($t = 0; $t -lt 90 -and -not $ok; $t++) {
        if (Test-Installed $b) { $ok = $true } else { Start-Sleep -Seconds 2 }
    }
    if ($ok) { Write-Host 'Installed. Refresh the trade site.' }
    else { Write-Host 'Not detected yet. If the extension card is there, you are done: refresh the trade site.' }
    if ($b.Name -eq 'Edge') { Write-Host 'If Edge offers to turn off developer mode extensions, close that message instead.' }
}
catch {
    Write-Host "Error: $($_.Exception.Message)" -ForegroundColor Red
    exit 1
}
