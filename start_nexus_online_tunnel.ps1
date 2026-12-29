<#
.SYNOPSIS
    NEXUS // Cách 1 (0 VND/month) — FastAPI 4-Source Data Hub + MT5 Live + Cloudflare Tunnel Launcher
.DESCRIPTION
    Starts `data_hub.main:app` on 127.0.0.1:8000 (connecting directly to local Windows MT5,
    TradingView Webhooks, CoinMarketCap, and Ops telemetry) and exposes it over free HTTPS/WSS
    using Cloudflare Tunnel (`cloudflared`).

    Modes:
    - Named Tunnel (Permanent free HTTPS URL like https://api.yourdomain.com):
      Set `CLOUDFLARE_TUNNEL_TOKEN=<token>` in `.env` (or pass `-TunnelToken`).
    - Quick Tunnel (Zero account required, instant `https://*.trycloudflare.com` URL):
      Leave `CLOUDFLARE_TUNNEL_TOKEN` empty.
#>

param(
    [int]$HubPort = 8000,
    [string]$TunnelToken = "",
    [switch]$SkipInstall
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $MyInvocation.MyCommand.Definition
Set-Location $RepoRoot

Write-Host ""
Write-Host "  =====================================================================" -ForegroundColor DarkGray
Write-Host "   NEXUS // DATA HUB + MT5 LIVE + CLOUDFLARE TUNNEL (FREE HYBRID MODE) " -ForegroundColor White
Write-Host "  =====================================================================" -ForegroundColor DarkGray
Write-Host ""

# 1. Load .env if present (to pick up CLOUDFLARE_TUNNEL_TOKEN, HUB_CORS_ORIGINS, TV_WEBHOOK_SECRET, etc.)
$EnvPath = Join-Path $RepoRoot ".env"
if (-not (Test-Path $EnvPath) -and (Test-Path (Join-Path $RepoRoot ".env.example"))) {
    Copy-Item (Join-Path $RepoRoot ".env.example") $EnvPath
    Write-Host "[INIT] Created .env from .env.example." -ForegroundColor Cyan
}
if (Test-Path $EnvPath) {
    Get-Content $EnvPath | ForEach-Object {
        $line = $_.Trim()
        if ($line -and -not $line.StartsWith("#") -and $line.Contains("=")) {
            $parts = $line.Split("=", 2)
            $k = $parts[0].Trim()
            $v = $parts[1].Trim().Trim('"').Trim("'")
            if ($k -and -not [Environment]::GetEnvironmentVariable($k, "Process")) {
                [Environment]::SetEnvironmentVariable($k, $v, "Process")
            }
        }
    }
}

if (-not $TunnelToken) {
    $TunnelToken = [Environment]::GetEnvironmentVariable("CLOUDFLARE_TUNNEL_TOKEN", "Process")
}

# 2. Resolve Python executable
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
    Write-Host "[1/3] Verifying Python Data Hub dependencies..." -ForegroundColor Gray
    & $PythonExe -m pip install -q -r (Join-Path $RepoRoot "data_hub\requirements.txt")
}

# 3. Locate cloudflared (repo root cloudflared.exe or PATH)
$CloudflaredExe = $null
$LocalCf = Join-Path $RepoRoot "cloudflared.exe"
if (Test-Path $LocalCf) {
    $CloudflaredExe = $LocalCf
} elseif (Get-Command "cloudflared" -ErrorAction SilentlyContinue) {
    $CloudflaredExe = (Get-Command "cloudflared").Source
} else {
    Write-Host "[ERROR] cloudflared not found in repo root or PATH." -ForegroundColor Red
    Write-Host "Install free in 10 seconds via PowerShell:" -ForegroundColor Yellow
    Write-Host "  winget install --id Cloudflare.cloudflared" -ForegroundColor White
    Write-Host "Or download cloudflared-windows-amd64.exe -> save as $LocalCf" -ForegroundColor Gray
    exit 1
}

# 4. Start FastAPI 4-Source Data Hub on 127.0.0.1:$HubPort
Write-Host "[2/3] Starting Unified 4-Source Data Hub on http://127.0.0.1:$HubPort ..." -ForegroundColor Green
$Env:HUB_PORT = "$HubPort"
$HubProc = Start-Process -FilePath $PythonExe `
    -ArgumentList "-m", "uvicorn", "data_hub.main:app", "--host", "127.0.0.1", "--port", "$HubPort" `
    -WorkingDirectory $RepoRoot `
    -PassThru

for ($i = 0; $i -lt 30; $i++) {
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

# 5. Start Cloudflare Tunnel (Named if token set, otherwise Quick Tunnel)
if ($TunnelToken) {
    Write-Host "[3/3] Starting Named Cloudflare Tunnel (permanent HTTPS/WSS route)..." -ForegroundColor Green
    $CfArgs = @("tunnel", "--no-autoupdate", "run", "--token", $TunnelToken)
} else {
    Write-Host "[3/3] Starting Quick Cloudflare Tunnel (free instant https://*.trycloudflare.com)..." -ForegroundColor Yellow
    Write-Host "      Copy the https://*.trycloudflare.com URL printed below into VITE_HUB_URL on Cloudflare Pages." -ForegroundColor Gray
    $CfArgs = @("tunnel", "--no-autoupdate", "--url", "http://127.0.0.1:$HubPort")
}

$CfProc = Start-Process -FilePath $CloudflaredExe `
    -ArgumentList $CfArgs `
    -WorkingDirectory $RepoRoot `
    -NoNewWindow `
    -PassThru

Write-Host ""
Write-Host "  Press Ctrl+C to stop both Data Hub and Cloudflare Tunnel cleanly." -ForegroundColor DarkGray
Write-Host ""

try {
    Wait-Process -Id @($HubProc.Id, $CfProc.Id)
} finally {
    foreach ($P in @($CfProc, $HubProc)) {
        if ($null -ne $P -and -not $P.HasExited) {
            Stop-Process -Id $P.Id -Force -ErrorAction SilentlyContinue
        }
    }
    Write-Host "[STOPPED] NEXUS Data Hub and Cloudflare Tunnel shut down cleanly." -ForegroundColor Yellow
}
