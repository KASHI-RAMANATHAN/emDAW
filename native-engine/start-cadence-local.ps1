param(
  [int]$Port = 3000
)

$ErrorActionPreference = "Stop"

if (-not (Get-Command "npm" -ErrorAction SilentlyContinue)) {
  throw "Node.js / npm not found on PATH. Install Node.js LTS first: winget install OpenJS.NodeJS.LTS"
}

$nativeDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$rootDir = Split-Path -Parent $nativeDir
$exePath = Join-Path $nativeDir "build\CadenceEngine_artefacts\Release\CadenceEngine.exe"

Set-Location $rootDir

if (-not (Test-Path (Join-Path $rootDir "node_modules"))) {
  Write-Host "First-time setup: installing npm dependencies..." -ForegroundColor Yellow
  npm install --legacy-peer-deps
  if ($LASTEXITCODE -ne 0) { throw "npm install failed." }
}

$nativeProc = $null
if (Test-Path $exePath) {
  Write-Host "Starting CadenceEngine.exe on ws://127.0.0.1:9420 ..." -ForegroundColor Cyan
  $nativeProc = Start-Process -FilePath $exePath -PassThru
} else {
  Write-Host "CadenceEngine.exe not built yet; starting browser Web Audio mode only." -ForegroundColor Yellow
  Write-Host "Run native-engine\build-windows.ps1 to enable WASAPI Exclusive / ASIO." -ForegroundColor Gray
}

try {
  Write-Host "Starting emDAW locally on http://localhost:$Port ..." -ForegroundColor Green
  npm run dev -- --port=$Port
} finally {
  if ($nativeProc -and -not $nativeProc.HasExited) {
    Write-Host "Stopping CadenceEngine.exe ..." -ForegroundColor Gray
    Stop-Process -Id $nativeProc.Id -Force -ErrorAction SilentlyContinue
  }
}
