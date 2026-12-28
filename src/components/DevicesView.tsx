import React from 'react';
import {
  Download,
  Headphones,
  Mic,
  MicOff,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react';
import {
  AudioDeviceOption,
  AudioEngineSettings,
  DspPluginDescriptor,
  LatencyProfile,
  MeterLevels,
  MonitoringDiagnostics,
  NativeBridgeStatus,
  PitchTelemetry,
} from '../types/daw';
import { LevelMeter, ParamSlider, PitchTunerDisplay } from './StudioControls';
import type { NativeEngineState } from '../audio/nativeEngineClient';

interface DevicesViewProps {
  settings: AudioEngineSettings;
  inputs: AudioDeviceOption[];
  outputs: AudioDeviceOption[];
  outputSelectionSupported: boolean;
  micActive: boolean;
  sampleRate: number;
  latencyInfo: { baseMs: number; outputMs: number; totalMs: number };
  workletLoaded: boolean;
  inputMeter: MeterLevels;
  pitchTelemetry: PitchTelemetry;
  bridgeStatus: NativeBridgeStatus;
  plugins: DspPluginDescriptor[];
  diagnostics: MonitoringDiagnostics;
  nativeState: NativeEngineState;
  onUpdateSettings: (patch: Partial<AudioEngineSettings>) => void;
  onRefreshDevices: () => void;
  onMicToggle: () => void;
  onResetDiagnostics: () => void;
  onNativeConnect: () => void;
  onNativeDisconnect: () => void;
  onNativeRefreshDevices: () => void;
  onNativeSetDriver: (config: {
    deviceType?: string;
    inputDevice?: string;
    outputDevice?: string;
    sampleRate?: number;
    bufferSize?: number;
  }) => void;
  onNativeResetStats: () => void;
}

const LATENCY_OPTIONS: { value: LatencyProfile; title: string; detail: string }[] = [
  {
    value: 'interactive',
    title: 'Low Latency',
    detail: 'Smallest buffer for live vocal monitoring (~5–15 ms).',
  },
  {
    value: 'balanced',
    title: 'Balanced',
    detail: 'Extra headroom on busy projects (~15–28 ms).',
  },
  {
    value: 'playback',
    title: 'High Stability',
    detail: 'Largest buffer for mixing and editing (~30–60 ms).',
  },
];

export const DevicesView: React.FC<DevicesViewProps> = ({
  settings,
  inputs,
  outputs,
  outputSelectionSupported,
  micActive,
  sampleRate,
  latencyInfo,
  workletLoaded,
  inputMeter,
  pitchTelemetry,
  bridgeStatus,
  plugins,
  diagnostics,
  nativeState,
  onUpdateSettings,
  onRefreshDevices,
  onMicToggle,
  onResetDiagnostics,
  onNativeConnect,
  onNativeDisconnect,
  onNativeRefreshDevices,
  onNativeSetDriver,
  onNativeResetStats,
}) => {
  const nativeConnected = nativeState.status === 'connected';
  const nativeStatusLabel =
    nativeState.status === 'connected'
      ? 'Connected'
      : nativeState.status === 'connecting'
      ? 'Connecting...'
      : nativeState.status === 'error'
      ? 'Not Reachable'
      : 'Disconnected';
  const nativeTel = nativeState.telemetry;
  const nativeDev = nativeState.devices;
  const nativeSr = nativeTel?.sampleRate || nativeDev?.sampleRate || 48000;
  const nativeInLatMs = nativeTel
    ? (nativeTel.inputLatencySamples / Math.max(1, nativeSr)) * 1000
    : null;
  const nativeOutLatMs = nativeTel
    ? (nativeTel.outputLatencySamples / Math.max(1, nativeSr)) * 1000
    : null;
  const nativeRoundTripMs =
    nativeInLatMs !== null && nativeOutLatMs !== null
      ? nativeInLatMs + nativeOutLatMs
      : null;
  const fmtMs = (val: number | null) =>
    val === null || !Number.isFinite(val) ? 'N/A' : `${val.toFixed(2)} ms`;
  const fmtHz = (val: number | null) =>
    val === null || !Number.isFinite(val) ? 'N/A' : `${val.toLocaleString()} Hz`;
  const fmtBool = (val: boolean | null) =>
    val === null ? 'N/A' : val ? 'On' : 'Off';

  return (
    <div className="flex-1 min-h-0 overflow-y-auto bg-[#090a0c]">
      <div className="max-w-5xl mx-auto px-6 py-7 flex flex-col gap-8">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#1c1f26] pb-4">
          <div>
            <h1 className="text-[18px] font-semibold text-[#eceef2]">Audio Devices</h1>
            <p className="text-[12px] text-[#7b8290] mt-0.5">
              Select USB microphone & wired headphones, tune latency, and verify live monitoring.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onRefreshDevices}
              className="h-8 px-3 flex items-center gap-1.5 rounded bg-[#14171d] hover:bg-[#1c2028] text-[12px] font-medium text-[#dfe3ea] cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5 text-[#8b929e]" />
              <span>Rescan</span>
            </button>
            <button
              type="button"
              onClick={onMicToggle}
              className={`h-8 px-3.5 flex items-center gap-1.5 rounded text-[12px] font-semibold cursor-pointer ${
                micActive
                  ? 'bg-[#38b77e] text-[#09150f] hover:bg-[#49c98f]'
                  : 'bg-[#e8a33a] text-[#0c0d10] hover:bg-[#f1b452]'
              }`}
            >
              {micActive ? <Mic className="w-3.5 h-3.5" /> : <MicOff className="w-3.5 h-3.5" />}
              <span>{micActive ? 'Disconnect Mic' : 'Enable Mic'}</span>
            </button>
          </div>
        </div>

        {/* Two-column Device Selection & Live Mic Check */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-stretch">
          <div className="bg-[#0d0f13] border border-[#1c1f26] rounded-md p-5 flex flex-col gap-4">
            <h2 className="text-[13px] font-semibold text-[#eceef2]">Input & Output</h2>

            <label className="flex flex-col gap-1.5">
              <span className="text-[11px] text-[#8b929e] flex items-center gap-1.5">
                <Mic className="w-3.5 h-3.5 text-[#e8a33a]" />
                <span>Microphone Input</span>
              </span>
              <select
                value={settings.inputDeviceId}
                onChange={(e) => onUpdateSettings({ inputDeviceId: e.target.value })}
                className="h-8 bg-[#13161c] rounded px-2.5 text-[12px] text-[#eceef2] focus:outline-none focus:ring-1 focus:ring-[#e8a33a]"
              >
                <option value="">System Default Microphone</option>
                {inputs.map((dev) => (
                  <option key={dev.deviceId} value={dev.deviceId}>
                    {dev.label}
                  </option>
                ))}
              </select>
              {inputs.length === 0 && (
                <span className="text-[11px] text-[#6d7482]">
                  Enable microphone once to list USB device names.
                </span>
              )}
            </label>

            <label className="flex flex-col gap-1.5">
              <span className="text-[11px] text-[#8b929e] flex items-center gap-1.5">
                <Headphones className="w-3.5 h-3.5 text-[#4ea1f3]" />
                <span>Headphone / Speaker Output</span>
              </span>
              <select
                value={settings.outputDeviceId}
                onChange={(e) => onUpdateSettings({ outputDeviceId: e.target.value })}
                disabled={!outputSelectionSupported}
                className="h-8 bg-[#13161c] rounded px-2.5 text-[12px] text-[#eceef2] focus:outline-none focus:ring-1 focus:ring-[#e8a33a] disabled:opacity-50"
              >
                <option value="">System Default Output</option>
                {outputs.map((dev) => (
                  <option key={dev.deviceId} value={dev.deviceId}>
                    {dev.label}
                  </option>
                ))}
              </select>
              {!outputSelectionSupported && (
                <span className="text-[11px] text-[#6d7482]">
                  Direct output switching requires Chromium/Edge desktop; using default playback.
                </span>
              )}
            </label>

            <div className="pt-3 border-t border-[#181b22] flex flex-col gap-2">
              <span className="text-[11px] text-[#8b929e]">
                Browser Mic Processing (Keep Off for Studio Vocals)
              </span>
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    ['echoCancellation', 'Echo Cancel'],
                    ['noiseSuppression', 'Noise Supp.'],
                    ['autoGainControl', 'Auto Gain'],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => onUpdateSettings({ [key]: !settings[key] })}
                    className={`h-7 rounded text-[11px] font-medium transition-colors cursor-pointer ${
                      settings[key]
                        ? 'bg-[#e8a33a]/15 text-[#f3be66]'
                        : 'bg-[#13161c] text-[#7b8290] hover:text-[#eceef2]'
                    }`}
                  >
                    {label}: {settings[key] ? 'On' : 'Off'}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Live Mic Check */}
          <div className="bg-[#0d0f13] border border-[#1c1f26] rounded-md p-5 flex flex-col justify-between gap-4">
            <div className="flex flex-col gap-3.5">
              <h2 className="text-[13px] font-semibold text-[#eceef2]">Live Mic & Pitch Check</h2>

              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between text-[11px] text-[#7b8290]">
                  <span>Input Level</span>
                  <span className="font-mono tabular-nums text-[#dfe3ea]">
                    {inputMeter.clipped
                      ? 'CLIPPING'
                      : inputMeter.peak > 0.002
                      ? `${(20 * Math.log10(inputMeter.peak)).toFixed(1)} dBFS`
                      : '-∞ dBFS'}
                  </span>
                </div>
                <LevelMeter levels={inputMeter} className="h-2.5" />
              </div>

              <PitchTunerDisplay telemetry={pitchTelemetry} enabled={micActive} />

              <div className="grid grid-cols-3 divide-x divide-[#1c1f26] bg-[#0a0b0e] rounded py-2 text-[12px]">
                <div className="px-3">
                  <div className="text-[10px] text-[#6d7482]">Sample Rate</div>
                  <div className="font-mono tabular-nums text-[#eceef2] mt-0.5">
                    {(sampleRate / 1000).toFixed(1)} kHz
                  </div>
                </div>
                <div className="px-3">
                  <div className="text-[10px] text-[#6d7482]">Est. Latency</div>
                  <div className="font-mono tabular-nums text-[#eceef2] mt-0.5">
                    {latencyInfo.totalMs.toFixed(1)} ms
                  </div>
                </div>
                <div className="px-3">
                  <div className="text-[10px] text-[#6d7482]">DSP Thread</div>
                  <div className="font-mono text-[#eceef2] mt-0.5">
                    {workletLoaded ? 'Worklet' : 'Native'}
                  </div>
                </div>
              </div>
            </div>

            <div className="flex items-start gap-2.5 px-3 py-2 rounded bg-[#16130d] text-[11px] text-[#dcc598]">
              <ShieldAlert className="w-3.5 h-3.5 text-[#e8a33a] shrink-0 mt-0.5" />
              <span>Use wired headphones during live monitoring to avoid feedback loops.</span>
            </div>
          </div>
        </div>

        {/* Buffer / Latency Profile + Recording Behavior */}
        <div className="bg-[#0d0f13] border border-[#1c1f26] rounded-md p-5 flex flex-col gap-5">
          <h2 className="text-[13px] font-semibold text-[#eceef2]">
            Latency Profile & Recording
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {LATENCY_OPTIONS.map((opt) => {
              const selected = settings.latencyProfile === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => onUpdateSettings({ latencyProfile: opt.value })}
                  className={`text-left p-3.5 rounded transition-colors cursor-pointer ${
                    selected
                      ? 'bg-[#e8a33a]/10 ring-1 ring-[#e8a33a]/60'
                      : 'bg-[#12151b] hover:bg-[#161a21]'
                  }`}
                >
                  <div className="text-[12px] font-semibold text-[#eceef2]">{opt.title}</div>
                  <p className="text-[11px] text-[#7b8290] mt-1 leading-relaxed">{opt.detail}</p>
                </button>
              );
            })}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-4 border-t border-[#181b22]">
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <span className="text-[12px] text-[#c7ccd6]">Take Capture</span>
                <div className="flex items-center gap-0.5 bg-[#12151b] p-0.5 rounded">
                  <button
                    type="button"
                    onClick={() => onUpdateSettings({ recordDry: true })}
                    className={`px-2.5 py-1 text-[11px] font-medium rounded-sm cursor-pointer ${
                      settings.recordDry
                        ? 'bg-[#e8a33a] text-[#0c0d10]'
                        : 'text-[#8b929e] hover:text-white'
                    }`}
                  >
                    Dry (Recommended)
                  </button>
                  <button
                    type="button"
                    onClick={() => onUpdateSettings({ recordDry: false })}
                    className={`px-2.5 py-1 text-[11px] font-medium rounded-sm cursor-pointer ${
                      !settings.recordDry
                        ? 'bg-[#262c38] text-white'
                        : 'text-[#8b929e] hover:text-white'
                    }`}
                  >
                    Print FX
                  </button>
                </div>
              </div>
              <p className="text-[11px] text-[#6d7482] leading-relaxed">
                Records lossless raw PCM while you still hear live FX in headphones.
              </p>
            </div>

            <div className="flex flex-col justify-center gap-1.5">
              <ParamSlider
                label="Timing Compensation Offset"
                value={settings.inputOffsetMs}
                min={-120}
                max={200}
                step={5}
                defaultValue={0}
                formatValue={(v) => `${v > 0 ? '+' : ''}${v} ms`}
                accent="neutral"
                onChange={(v) => onUpdateSettings({ inputOffsetMs: v })}
              />
              <p className="text-[11px] text-[#6d7482]">
                Nudge positive if recorded takes sit late behind the beat.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-4 border-t border-[#181b22]">
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <span className="text-[12px] text-[#c7ccd6]">Count-In</span>
                <div className="flex items-center gap-0.5 bg-[#12151b] p-0.5 rounded">
                  {([0, 1, 2] as const).map((bars) => (
                    <button
                      key={bars}
                      type="button"
                      onClick={() => onUpdateSettings({ countInBars: bars })}
                      className={`px-2.5 py-1 text-[11px] font-medium rounded-sm cursor-pointer ${
                        (settings.countInBars ?? 0) === bars
                          ? 'bg-[#e8a33a] text-[#0c0d10]'
                          : 'text-[#8b929e] hover:text-white'
                      }`}
                    >
                      {bars === 0 ? 'Off' : `${bars} ${bars === 1 ? 'Bar' : 'Bars'}`}
                    </button>
                  ))}
                </div>
              </div>
              <p className="text-[11px] text-[#6d7482]">
                Metronome pre-roll clicks before capture starts.
              </p>
            </div>

            <div className="flex flex-col justify-center gap-1.5">
              <ParamSlider
                label="Input Gain Trim (Pre-DSP)"
                value={settings.inputGainDb ?? 0}
                min={-18}
                max={12}
                step={0.5}
                defaultValue={0}
                formatValue={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`}
                onChange={(v) => onUpdateSettings({ inputGainDb: v })}
              />
              <p className="text-[11px] text-[#6d7482]">
                Software trim before metering and recording.
              </p>
            </div>
          </div>
        </div>

        {/* Monitoring Diagnostics */}
        <div className="bg-[#0d0f13] border border-[#1c1f26] rounded-md p-5 flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-[13px] font-semibold text-[#eceef2]">
                Monitoring Diagnostics
              </h2>
              <p className="text-[11px] text-[#7b8290] mt-0.5">
                Live Web Audio measurements (&ldquo;N/A&rdquo; when not exposed by driver).
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  const payload = {
                    capturedAt: new Date().toISOString(),
                    driver: bridgeStatus.driver,
                    settings: {
                      latencyProfile: settings.latencyProfile,
                      monitorMode: settings.monitorMode,
                      recordDry: settings.recordDry,
                      inputOffsetMs: settings.inputOffsetMs,
                      inputGainDb: settings.inputGainDb ?? 0,
                      countInBars: settings.countInBars,
                    },
                    browserDiagnostics: diagnostics,
                    nativeTelemetry: nativeState.telemetry,
                  };
                  const blob = new Blob([JSON.stringify(payload, null, 2)], {
                    type: 'application/json',
                  });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement('a');
                  a.href = url;
                  a.download = `cadence_diagnostics_${Date.now()}.json`;
                  document.body.appendChild(a);
                  a.click();
                  document.body.removeChild(a);
                  window.setTimeout(() => URL.revokeObjectURL(url), 3000);
                }}
                className="h-7 px-2.5 flex items-center gap-1 rounded bg-[#14171d] hover:bg-[#1c2028] text-[11px] font-medium text-[#dfe3ea] cursor-pointer"
              >
                <Download className="w-3 h-3 text-[#e8a33a]" />
                <span>Export Report</span>
              </button>
              <button
                type="button"
                onClick={onResetDiagnostics}
                className="h-7 px-2.5 rounded bg-[#14171d] hover:bg-[#1c2028] text-[11px] font-medium text-[#c7ccd6] cursor-pointer"
              >
                Reset
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-px bg-[#181b22] rounded overflow-hidden text-[12px]">
            {[
              ['AudioContext', diagnostics.contextState, false],
              ['Context Rate', fmtHz(diagnostics.sampleRate), true],
              ['Mic Rate', fmtHz(diagnostics.micSampleRate), true],
              ['Render Quantum', `${diagnostics.quantumSizeSamples} spl · ${fmtMs(diagnostics.quantumDurationMs)}`, true],
              ['ctx.baseLatency', fmtMs(diagnostics.baseLatencyMs), true],
              ['ctx.outputLatency', fmtMs(diagnostics.outputLatencyMs), true],
              ['Output Queue', fmtMs(diagnostics.outputQueueDepthMs), true],
              ['Mic Track Latency', fmtMs(diagnostics.micReportedLatencyMs), true],
              ['Est. Dry Path', fmtMs(diagnostics.measuredDryLatencyMs), true],
              ['Est. FX Path', fmtMs(diagnostics.measuredFxLatencyMs), true],
              ['Pitch Algo Delay', fmtMs(diagnostics.fxPitchAlgoLatencyMs), true],
              ['Active Chains', `${diagnostics.activeVocalChainCount} / ${diagnostics.totalVocalChainCount}`, true],
              ['Dropped Quanta', String(diagnostics.droppedQuanta), true, diagnostics.droppedQuanta > 0 ? 'text-[#e04f4f]' : 'text-[#38b77e]'],
              ['Max Jitter', `${diagnostics.maxCallbackJitterMs.toFixed(1)} ms`, true],
              [
                'Take Sync Delta',
                diagnostics.lastRecordSyncErrorMs === null
                  ? 'N/A'
                  : `${diagnostics.lastRecordSyncErrorMs >= 0 ? '+' : ''}${diagnostics.lastRecordSyncErrorMs.toFixed(2)} ms`,
                true,
              ],
              ['Recorder', diagnostics.recorderBackend, false],
            ].map(([label, value, tabular, tone]) => (
              <div key={String(label)} className="bg-[#0a0b0e] px-3 py-2">
                <div className="text-[10px] text-[#6d7482]">{label}</div>
                <div
                  className={`font-mono ${tabular ? 'tabular-nums' : ''} ${
                    tone ? String(tone) : 'text-[#eceef2]'
                  } mt-0.5 text-[11px]`}
                >
                  {value}
                </div>
              </div>
            ))}
          </div>

          <div className="text-[11px] font-mono text-[#7b8290] flex flex-wrap gap-x-4 gap-y-1">
            <span>Dry bypasses limiter: {diagnostics.dryBypassesLimiter ? 'Yes' : 'No'}</span>
            <span>FX monitor: {diagnostics.fxMonitorConnected ? 'Yes' : 'No'}</span>
            <span>
              EC/NS/AGC: {fmtBool(diagnostics.micEchoCancellation)} /{' '}
              {fmtBool(diagnostics.micNoiseSuppression)} / {fmtBool(diagnostics.micAutoGainControl)}
            </span>
            <span>Mic ch: {diagnostics.micChannelCount ?? 'N/A'}</span>
          </div>

          {diagnostics.warnings.length > 0 && (
            <div className="flex flex-col gap-1 pt-2 border-t border-[#181b22]">
              {diagnostics.warnings.map((w, idx) => (
                <div key={idx} className="text-[11px] text-[#e8c68a]">
                  • {w}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Practical Hardware Testing Procedure */}
        <div className="bg-[#0d0f13] border border-[#1c1f26] rounded-md p-5 flex flex-col gap-2.5">
          <h2 className="text-[13px] font-semibold text-[#eceef2]">
            Hardware Testing Procedure (USB Mic + Wired Headphones)
          </h2>
          <ol className="text-[12px] text-[#8b929e] leading-relaxed list-decimal list-inside flex flex-col gap-1.5">
            <li>
              <strong className="text-[#dfe3ea]">Windows Sound:</strong> Set both USB mic and
              wired headphones to 48,000 Hz in Windows Sound Settings and disable Audio Enhancements.
            </li>
            <li>
              <strong className="text-[#dfe3ea]">Dry Check:</strong> Enable mic, choose Dry + Low
              Latency, and verify Active Chains is 0. Use the mic&apos;s 3.5 mm jack for zero-latency
              direct hardware monitoring when available.
            </li>
            <li>
              <strong className="text-[#dfe3ea]">FX Check:</strong> Switch to FX and verify Dropped
              Quanta stays at 0; step up to Balanced if clicks occur.
            </li>
            <li>
              <strong className="text-[#dfe3ea]">Sync Check:</strong> Record 2 bars of click from
              headphones into the mic, inspect grid alignment, and set Timing Compensation Offset.
            </li>
          </ol>
        </div>

        {/* Native Windows Engine (WASAPI Exclusive / ASIO) */}
        <div className="bg-[#0d0f13] border border-[#1c1f26] rounded-md p-5 flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-[13px] font-semibold text-[#eceef2]">
                Native Windows Engine (WASAPI Exclusive / ASIO)
              </h2>
              <p className="text-[11px] text-[#7b8290] mt-0.5">
                Local JUCE 8 backend at <span className="font-mono text-[#a8afb9]">{nativeState.url}</span>{' '}
                · Active driver: <span className="font-mono text-[#a8afb9]">{bridgeStatus.driver}</span>
              </p>
            </div>
            <div className="flex items-center gap-2.5">
              <span
                className={`text-[11px] font-mono ${
                  nativeConnected
                    ? 'text-[#38b77e]'
                    : nativeState.status === 'error'
                    ? 'text-[#e8c68a]'
                    : 'text-[#6d7482]'
                }`}
              >
                {nativeStatusLabel}
              </span>
              {nativeConnected ? (
                <>
                  <button
                    type="button"
                    onClick={onNativeRefreshDevices}
                    className="h-7 px-2.5 rounded bg-[#14171d] hover:bg-[#1c2028] text-[11px] font-medium text-[#dfe3ea] whitespace-nowrap cursor-pointer"
                  >
                    Refresh Drivers
                  </button>
                  <button
                    type="button"
                    onClick={onNativeDisconnect}
                    className="h-7 px-2.5 rounded bg-[#221618] hover:bg-[#2d1c1e] text-[11px] font-medium text-[#f2b8b8] whitespace-nowrap cursor-pointer"
                  >
                    Disconnect
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={onNativeConnect}
                  disabled={nativeState.status === 'connecting'}
                  className="h-7 px-3 rounded bg-[#e8a33a] hover:bg-[#f1b452] disabled:opacity-60 text-[11px] font-semibold text-[#0c0d10] whitespace-nowrap cursor-pointer"
                >
                  {nativeState.status === 'connecting'
                    ? 'Connecting...'
                    : 'Connect Native Engine'}
                </button>
              )}
            </div>
          </div>

          {nativeState.status === 'error' && nativeState.error && (
            <div className="px-3 py-2 rounded bg-[#16130d] text-[11px] text-[#e8d5b0]">
              {nativeState.error}
            </div>
          )}

          {nativeConnected && nativeDev && (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3 pt-3 border-t border-[#181b22]">
              <label className="flex flex-col gap-1">
                <span className="text-[11px] text-[#7b8290]">Driver Type</span>
                <select
                  value={nativeDev.currentDeviceType}
                  onChange={(e) => onNativeSetDriver({ deviceType: e.target.value })}
                  className="h-7 bg-[#13161c] rounded px-2 text-[12px] text-[#eceef2] focus:outline-none focus:ring-1 focus:ring-[#e8a33a]"
                >
                  {nativeDev.deviceTypes.map((dt) => (
                    <option key={dt} value={dt}>
                      {dt}
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-[11px] text-[#7b8290]">Input Device</span>
                <select
                  value={nativeDev.inputDevice}
                  onChange={(e) => onNativeSetDriver({ inputDevice: e.target.value })}
                  className="h-7 bg-[#13161c] rounded px-2 text-[12px] text-[#eceef2] focus:outline-none focus:ring-1 focus:ring-[#e8a33a]"
                >
                  {nativeDev.inputs.map((dev) => (
                    <option key={dev} value={dev}>
                      {dev}
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-[11px] text-[#7b8290]">Output Device</span>
                <select
                  value={nativeDev.outputDevice}
                  onChange={(e) => onNativeSetDriver({ outputDevice: e.target.value })}
                  className="h-7 bg-[#13161c] rounded px-2 text-[12px] text-[#eceef2] focus:outline-none focus:ring-1 focus:ring-[#e8a33a]"
                >
                  {nativeDev.outputs.map((dev) => (
                    <option key={dev} value={dev}>
                      {dev}
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-[11px] text-[#7b8290]">Sample Rate</span>
                <select
                  value={nativeDev.sampleRate}
                  onChange={(e) => onNativeSetDriver({ sampleRate: Number(e.target.value) })}
                  className="h-7 bg-[#13161c] rounded px-2 text-[12px] font-mono tabular-nums text-[#eceef2] focus:outline-none focus:ring-1 focus:ring-[#e8a33a]"
                >
                  {nativeDev.sampleRates.map((sr) => (
                    <option key={sr} value={sr}>
                      {sr.toLocaleString()} Hz
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-[11px] text-[#7b8290]">Buffer Size</span>
                <select
                  value={nativeDev.bufferSize}
                  onChange={(e) => onNativeSetDriver({ bufferSize: Number(e.target.value) })}
                  className="h-7 bg-[#13161c] rounded px-2 text-[12px] font-mono tabular-nums text-[#eceef2] focus:outline-none focus:ring-1 focus:ring-[#e8a33a]"
                >
                  {nativeDev.bufferSizes.map((bs) => (
                    <option key={bs} value={bs}>
                      {bs} spl ({((bs / Math.max(1, nativeDev.sampleRate)) * 1000).toFixed(2)} ms)
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}

          {nativeConnected && nativeTel && (
            <div className="flex flex-col gap-3 pt-3 border-t border-[#181b22]">
              <div className="flex items-center justify-between gap-3">
                <span className="text-[12px] font-medium text-[#c7ccd6]">
                  Native Driver Telemetry
                </span>
                <button
                  type="button"
                  onClick={onNativeResetStats}
                  className="h-6 px-2.5 rounded bg-[#14171d] hover:bg-[#1c2028] text-[11px] font-medium text-[#dfe3ea] cursor-pointer"
                >
                  Reset XRuns
                </button>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-px bg-[#181b22] rounded overflow-hidden text-[12px]">
                <div className="bg-[#0a0b0e] px-3 py-2">
                  <div className="text-[10px] text-[#6d7482]">Input</div>
                  <div className="font-mono tabular-nums text-[#eceef2] mt-0.5 text-[11px]">
                    {nativeTel.inputLatencySamples} spl · {fmtMs(nativeInLatMs)}
                  </div>
                </div>
                <div className="bg-[#0a0b0e] px-3 py-2">
                  <div className="text-[10px] text-[#6d7482]">Output</div>
                  <div className="font-mono tabular-nums text-[#eceef2] mt-0.5 text-[11px]">
                    {nativeTel.outputLatencySamples} spl · {fmtMs(nativeOutLatMs)}
                  </div>
                </div>
                <div className="bg-[#0a0b0e] px-3 py-2">
                  <div className="text-[10px] text-[#6d7482]">Round-Trip</div>
                  <div className="font-mono tabular-nums text-[#eceef2] mt-0.5 text-[11px]">
                    {fmtMs(nativeRoundTripMs)}
                  </div>
                </div>
                <div className="bg-[#0a0b0e] px-3 py-2">
                  <div className="text-[10px] text-[#6d7482]">CPU Load</div>
                  <div className="font-mono tabular-nums text-[#eceef2] mt-0.5 text-[11px]">
                    {nativeTel.cpuLoadPercent.toFixed(1)}%
                  </div>
                </div>
                <div className="bg-[#0a0b0e] px-3 py-2">
                  <div className="text-[10px] text-[#6d7482]">XRuns</div>
                  <div
                    className={`font-mono tabular-nums mt-0.5 text-[11px] ${
                      nativeTel.xruns > 0 ? 'text-[#e04f4f]' : 'text-[#38b77e]'
                    }`}
                  >
                    {nativeTel.xruns}
                  </div>
                </div>
                <div className="bg-[#0a0b0e] px-3 py-2">
                  <div className="text-[10px] text-[#6d7482]">Native Pitch</div>
                  <div className="font-mono tabular-nums text-[#eceef2] mt-0.5 text-[11px]">
                    {nativeTel.voiced && nativeTel.detectedHz > 0
                      ? `${nativeTel.detectedHz.toFixed(1)} Hz`
                      : '—'}
                  </div>
                </div>
              </div>
              {nativeTel.lastRecordingPath && (
                <div className="text-[11px] text-[#7b8290]">
                  Last 24-bit WAV:{' '}
                  <span className="font-mono text-[#c7ccd6] break-all">
                    {nativeTel.lastRecordingPath}
                  </span>
                </div>
              )}
            </div>
          )}

          <p className="text-[11px] text-[#6d7482] leading-relaxed max-w-3xl">
            Windows build scripts:{' '}
            <span className="font-mono text-[#a8afb9]">native-engine/BUILD_WINDOWS.md</span>,{' '}
            <span className="font-mono text-[#a8afb9]">build-windows.ps1</span>, and{' '}
            <span className="font-mono text-[#a8afb9]">start-cadence-local.ps1</span>.
          </p>
        </div>

        {/* DSP Plugin Registry & Extension Architecture */}
        <div className="bg-[#0d0f13] border border-[#1c1f26] rounded-md p-5 flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-[13px] font-semibold text-[#eceef2]">DSP Plugin Registry</h2>
            <div className="flex items-center gap-3 text-[11px] font-mono text-[#6d7482]">
              <span>VST3 Host: {bridgeStatus.vst3HostingAvailable ? 'Ready' : 'JUCE Planned'}</span>
              <span>Custom DSP: {bridgeStatus.aiDspCompilerAvailable ? 'Ready' : 'Planned'}</span>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-px bg-[#181b22] rounded overflow-hidden">
            {plugins.map((plug) => {
              const effRate = sampleRate || 48000;
              const latMs = (plug.latencySamples / effRate) * 1000;
              return (
                <div key={plug.id} className="bg-[#0a0b0e] px-3 py-2 flex flex-col gap-0.5">
                  <div className="text-[11px] font-medium text-[#eceef2] truncate">{plug.name}</div>
                  <div className="flex items-center justify-between text-[10px] font-mono text-[#6d7482]">
                    <span className="uppercase">{plug.category}</span>
                    <span>
                      {plug.latencySamples > 0
                        ? `${plug.latencySamples} spl (${latMs.toFixed(1)} ms)`
                        : '0 spl'}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};
