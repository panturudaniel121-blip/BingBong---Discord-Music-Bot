$ErrorActionPreference = "Stop"

function Update-SessionPath {
    $machinePath = [Environment]::GetEnvironmentVariable("Path", "Machine")
    $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
    $env:Path = (@($machinePath, $userPath) | Where-Object { $_ }) -join ";"
}

function Test-NodeVersion {
    $nodeCmd = Get-Command node -ErrorAction SilentlyContinue
    if (-not $nodeCmd) { return $false }
    $raw = (& node -v 2>$null)
    if (-not $raw) { return $false }
    $clean = $raw.Trim().TrimStart("v")
    try {
        return ([version]$clean) -ge ([version]"22.12.0")
    } catch {
        return $false
    }
}

function Install-WithWinget {
    param(
        [Parameter(Mandatory = $true)][string]$Id,
        [Parameter(Mandatory = $true)][string]$Name
    )

    if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
        Write-Error "winget nu a fost gasit. Instaleaza manual $Name si ruleaza din nou setup.ps1."
        exit 1
    }

    Write-Host "Instalez $Name ($Id)..." -ForegroundColor Cyan
    & winget install -e --id $Id --accept-source-agreements --accept-package-agreements
    if ($LASTEXITCODE -ne 0) {
        Write-Error "Instalarea pentru $Name a esuat (exit code $LASTEXITCODE)."
        exit $LASTEXITCODE
    }
    Update-SessionPath
}

Write-Host "=== Setup discord-music-bot ===" -ForegroundColor Green

if (-not (Test-NodeVersion)) {
    Install-WithWinget -Id "OpenJS.NodeJS.LTS" -Name "Node.js LTS"
    if (-not (Test-NodeVersion)) {
        Write-Error "Node.js >= 22.12.0 nu este inca disponibil in PATH. Redeschide PowerShell si ruleaza din nou setup.ps1."
        exit 1
    }
} else {
    Write-Host "[OK] Node.js $(& node -v)" -ForegroundColor Green
}

if (-not (Get-Command yt-dlp -ErrorAction SilentlyContinue)) {
    Install-WithWinget -Id "yt-dlp.yt-dlp" -Name "yt-dlp"
} else {
    Write-Host "[OK] yt-dlp $(& yt-dlp --version)" -ForegroundColor Green
}

if (-not (Get-Command ffmpeg -ErrorAction SilentlyContinue)) {
    Install-WithWinget -Id "Gyan.FFmpeg" -Name "FFmpeg"
} else {
    Write-Host "[OK] ffmpeg gasit" -ForegroundColor Green
}

Push-Location $PSScriptRoot
try {
    Write-Host "Instalez pachetele npm..." -ForegroundColor Cyan
    & npm install
    if ($LASTEXITCODE -ne 0) {
        Write-Error "npm install a esuat (exit code $LASTEXITCODE)."
        exit $LASTEXITCODE
    }

    Write-Host ""
    Write-Host "Instalare completa!" -ForegroundColor Green

    if (-not (Test-Path ".env")) {
        Write-Host "Urmatorul pas: creeaza fisierul .env cu DISCORD_TOKEN=tokenul_tau_discord" -ForegroundColor Yellow
    }
    if (-not (Test-Path "default_playlist.txt")) {
        Write-Host "Optional: creeaza default_playlist.txt cu URL-ul playlistului implicit" -ForegroundColor Yellow
    }
    Write-Host "Pornire bot: node index.js" -ForegroundColor Cyan
} finally {
    Pop-Location
}
