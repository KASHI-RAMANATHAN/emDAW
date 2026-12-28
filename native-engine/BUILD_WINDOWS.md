# Building CadenceEngine on Windows (WASAPI Exclusive + Optional ASIO)

This directory contains the native C++20 / JUCE 8 backend for **emDAW**.
Once compiled and running on your Windows laptop, the React app automatically connects
to it over localhost (`ws://127.0.0.1:9420`) with zero cloud dependencies.

## Prerequisites
1. **Windows 10 or 11**
2. **Visual Studio 2022 Build Tools** (select *"Desktop development with C++"*)
3. **CMake 3.22+** (`winget install Kitware.CMake`)
4. **Git** (`winget install Git.Git`) — CMake automatically fetches JUCE 8.0.4.

## Build (WASAPI Exclusive — works out of the box with USB mics & wired headphones)

Open PowerShell in `native-engine/`:

```powershell
cmake -B build -G "Visual Studio 17 2022" -A x64
cmake --build build --config Release
```

Run the engine:

```powershell
.\build\CadenceEngine_artefacts\Release\CadenceEngine.exe
```

## Optional: Enable Steinberg ASIO
If you use an ASIO audio interface or ASIO4ALL/FlexASIO with your USB microphone:

1. Download the Steinberg ASIO SDK from Steinberg's developer portal and unzip to `C:\SDKs\asiosdk`.
2. Reconfigure CMake with the SDK path:

```powershell
cmake -B build -G "Visual Studio 17 2022" -A x64 -DCADENCE_ASIO_SDK_DIR="C:/SDKs/asiosdk"
cmake --build build --config Release
```

## Connecting from emDAW
1. Leave `CadenceEngine.exe` running on localhost.
2. In emDAW, open the **Devices** tab.
3. Click **Connect Native Engine**.
4. Select **Windows Audio (Exclusive Mode)** or **ASIO**, pick your USB mic and wired headphones, and set buffer size to **64** or **128 samples** at **48000 Hz**.
5. Recorded takes are written losslessly as 24-bit WAV files into `Documents\CadenceRecordings\`.

## Quick Build & Launch Scripts
- Run `.\build-windows.ps1` in PowerShell inside `native-engine/` to configure and compile the Release binary (`-AsioSdkDir "C:/SDKs/asiosdk"` optional).
- Run `.\start-cadence-local.ps1` to launch both `CadenceEngine.exe` (when built) and the local emDAW UI on `http://localhost:3000`.

## Native DSP Parity Notes
- Mirrors Noise Gate, Pitch Correction + Formant Preservation + Metallic Sheen, Tube Saturation, Split-Band De-Esser, 4-Band EQ + HPF, Compressor, and Tempo-Synced Stereo Delay.
- Plate reverb currently runs in the browser Web Audio engine and offline WAV/Stems export.

## Recommended Windows Setup for Lowest Latency
- Set both your USB mic and wired headphones to **48,000 Hz** in Windows Sound Settings.
- Disable **Audio Enhancements** and allow **Exclusive Mode** ("Allow applications to take exclusive control of this device").
- Start at **128 samples** (`2.67 ms` per buffer at 48 kHz); drop to **64 samples** (`1.33 ms`) if CPU load stays under ~40% and `xruns` remains `0`.
