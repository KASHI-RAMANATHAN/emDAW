param(
  [string]$AsioSdkDir = ""
)

$ErrorActionPreference = "Stop"

Write-Host "=== emDAW Native Engine Build (Windows) ===" -ForegroundColor Cyan

foreach ($tool in @("cmake", "git")) {
  if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) {
    throw "Required tool '$tool' not found on PATH. Install it via winget before building."
  }
}

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $scriptDir

$cmakeArgs = @(
  "-B", "build",
  "-G", "Visual Studio 17 2022",
  "-A", "x64"
)

if ($AsioSdkDir -ne "") {
  if (-not (Test-Path "$AsioSdkDir/common")) {
    throw "ASIO SDK directory '$AsioSdkDir/common' does not exist."
  }
  Write-Host "Enabling Steinberg ASIO SDK from: $AsioSdkDir" -ForegroundColor Yellow
  $cmakeArgs += "-DCADENCE_ASIO_SDK_DIR=$AsioSdkDir"
} else {
  Write-Host "Building with WASAPI Exclusive + Shared (no ASIO SDK specified)." -ForegroundColor Gray
}

& cmake @cmakeArgs
if ($LASTEXITCODE -ne 0) { throw "CMake configure failed." }

& cmake --build build --config Release
if ($LASTEXITCODE -ne 0) { throw "CMake build failed." }

$exePath = Join-Path $scriptDir "build\CadenceEngine_artefacts\Release\CadenceEngine.exe"
if (-not (Test-Path $exePath)) {
  throw "Expected binary not found at: $exePath"
}

Write-Host "Build complete: $exePath" -ForegroundColor Green
Write-Host "Run it before clicking 'Connect Native Engine' in emDAW -> Devices." -ForegroundColor Gray
