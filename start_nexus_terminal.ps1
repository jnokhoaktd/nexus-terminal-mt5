<#
.SYNOPSIS
    NEXUS // Cosmic Obsidian Spatial UI & Unified 4-Source Data Hub Launcher
.DESCRIPTION
    Starts the FastAPI 4-source Data Hub (`data_hub.main:app` on :8000) and the
    Cosmic Obsidian Vite/React frontend (`web_terminal/` on :5173), installs
    missing dependencies on first run if needed, and opens the terminal in the browser.
#>

param(
    [int]$HubPort = 8000,
    [int]$UiPort = 5173,
    [switch]$SkipInstall,
    [switch]$NoBrowser
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $MyInvocation.MyCommand.Definition
Set-Location $RepoRoot

Write-Host ""
Write-Host "  ================================================================" -ForegroundColor DarkGray
Write-Host "   NEXUS // COSMIC OBSIDIAN TERMINAL + UNIFIED 4-SOURCE DATA HUB  " -ForegroundColor White
Write-Host "  ================================================================" -ForegroundColor DarkGray
Write-Host ""

# 1. Bootstrap .env from .env.example if missing
if (-not (Test-Path (Join-Path $RepoRoot ".env")) -and (Test-Path (Join-Path $RepoRoot ".env.example"))) {
    Copy-Item (Join-Path $RepoRoot ".env.example") (Join-Path $RepoRoot ".env")
    Write-Host "[INIT] Created .env from .env.example (edit CMC_API_KEY / TV_WEBHOOK_SECRET anytime)." -ForegroundColor Cyan
}

# 2. Resolve Python executable (prefer local venv if present)
$PythonExe = "python"
foreach ($Candidate in @(
    (Join-Path $RepoRoot ".venv\Scripts\python.exe"),
    (Join-Path $RepoRoot "venv\Scripts\python.exe")
)) {
    if (Test-Path $Candidate) {
        $PythonExe = $Candidate
        break
    }
}

if (-not $SkipInstall) {
    Write-Host "[1/4] Verifying Python Data Hub dependencies..." -ForegroundColor Gray
    & $PythonExe -m pip install -q -r (Join-Path $RepoRoot "data_hub\requirements.txt")

    $NodeModules = Join-Path $RepoRoot "web_terminal\node_modules"
    if (-not (Test-Path $NodeModules)) {
        Write-Host "[2/4] Installing Cosmic Obsidian frontend packages (npm install)..." -ForegroundColor Gray
        Push-Location (Join-Path $RepoRoot "web_terminal")
        try {
            npm install
        } finally {
            Pop-Location
        }
    } else {
        Write-Host "[2/4] Frontend node_modules already present." -ForegroundColor DarkGray
    }
}

# 3. Launch FastAPI Unified 4-Source Data Hub (:8000)
Write-Host "[3/4] Launching Unified 4-Source FastAPI Data Hub on http://127.0.0.1:$HubPort ..." -ForegroundColor Green
$Env:HUB_PORT = "$HubPort"
$HubProc = Start-Process -FilePath $PythonExe `
    -ArgumentList "-m", "uvicorn", "data_hub.main:app", "--host", "127.0.0.1", "--port", "$HubPort" `
    -WorkingDirectory $RepoRoot `
    -PassThru

# Wait briefly for Hub readiness
for ($i = 0; $i -lt 25; $i++) {
    try {
        $Resp = Invoke-RestMethod -Uri "http://127.0.0.1:$HubPort/api/health" -TimeoutSec 1
        if ($Resp.status -eq "ok") {
            Write-Host "      Data Hub ONLINE -> MT5: $($Resp.sources.mt5.state) | MarketCap: $($Resp.sources.marketcap.provider)" -ForegroundColor Cyan
            break
        }
    } catch {
        Start-Sleep -Milliseconds 300
    }
}

# 4. Launch Cosmic Obsidian Vite Dev Server (:5173)
Write-Host "[4/4] Launching Cosmic Obsidian Spatial UI on http://localhost:$UiPort ..." -ForegroundColor Green
$Env:VITE_HUB_PROXY_TARGET = "http://127.0.0.1:$HubPort"
$NpmCmd = if ($IsWindows -or $Env:OS -eq "Windows_NT") { "npm.cmd" } else { "npm" }
$UiProc = Start-Process -FilePath $NpmCmd `
    -ArgumentList "run", "dev", "--", "--port", "$UiPort" `
    -WorkingDirectory (Join-Path $RepoRoot "web_terminal") `
    -PassThru

Start-Sleep -Seconds 2
$TargetUrl = "http://localhost:$UiPort"
if (-not $NoBrowser) {
    Start-Process $TargetUrl
}

Write-Host ""
Write-Host "  NEXUS Cosmic Obsidian Terminal is live at: $TargetUrl" -ForegroundColor White
Write-Host "  Unified FastAPI Data Hub docs at:          http://127.0.0.1:$HubPort/docs" -ForegroundColor Gray
Write-Host "  Press Ctrl+C to shut down both processes." -ForegroundColor DarkGray
Write-Host ""

try {
    Wait-Process -Id @($HubProc.Id, $UiProc.Id)
} finally {
    foreach ($P in @($HubProc, $UiProc)) {
        if ($null -ne $P -and -not $P.HasExited) {
            Stop-Process -Id $P.Id -Force -ErrorAction SilentlyContinue
        }
    }
    Write-Host "[STOPPED] NEXUS Data Hub and Web Terminal shut down cleanly." -ForegroundColor Yellow
}
