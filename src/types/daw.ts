export type MusicalKey =
  | 'C'
  | 'C#'
  | 'D'
  | 'D#'
  | 'E'
  | 'F'
  | 'F#'
  | 'G'
  | 'G#'
  | 'A'
  | 'A#'
  | 'B';

export type MusicalScale =
  | 'chromatic'
  | 'major'
  | 'minor'
  | 'harmonicMinor'
  | 'melodicMinor'
  | 'pentatonicMajor'
  | 'pentatonicMinor'
  | 'dorian';

export type TrackType = 'instrumental' | 'vocal';

export type MonitorMode = 'off' | 'dry' | 'wet';

export type LatencyProfile = 'interactive' | 'balanced' | 'playback';

export type AppView = 'studio' | 'mixer' | 'devices' | 'projects';

export type DelayDivision = '1/8' | '1/8d' | '1/4' | '1/4d' | '1/16';

export interface PitchCorrectionParams {
  enabled: boolean;
  key: MusicalKey;
  scale: MusicalScale;
  /** 0 ms (hard robotic) to 120 ms (natural smooth glide) */
  retuneSpeedMs: number;
  /** 0 to 100 — preserves natural vibrato & micro-pitch nuances */
  humanize: number;
  /** 0 to 100 — overall pitch-correction wet mix */
  mix: number;
  /** 0 to 100 — compensates spectral tilt/envelope to keep natural vocal identity */
  formantPreserve: number;
  /** 0 to 100 — subtle tight resonant sheen for robotic-yet-warm Auto-Tune texture */
  metallicCharacter: number;
}

export interface EqParams {
  enabled: boolean;
  /** Desk rumble / plosive cut (Hz) */
  highPassHz: number;
  /** Low shelf gain at 160 Hz (dB) */
  lowGainDb: number;
  /** Low-mid body/mud cut bell at 340 Hz (dB) */
  midGainDb: number;
  /** Vocal presence bell at 3.2 kHz (dB) */
  presenceGainDb: number;
  /** Air high shelf gain at 10 kHz (dB) */
  airGainDb: number;
}

export interface CompressorParams {
  enabled: boolean;
  thresholdDb: number;
  ratio: number;
  attackMs: number;
  releaseMs: number;
  kneeDb: number;
  makeupDb: number;
}

export interface SaturationParams {
  enabled: boolean;
  /** 0 to 100 */
  drive: number;
  /** 0 to 100 — lowpass tilt warmth control */
  warmth: number;
  /** 0 to 100 */
  mix: number;
}

export interface ReverbParams {
  enabled: boolean;
  /** 0.3 to 4.5 seconds */
  decaySec: number;
  /** 0 to 80 ms */
  preDelayMs: number;
  /** 0 to 100 — high frequency damping */
  damping: number;
  /** 0 to 100 */
  mix: number;
}

export interface DelayParams {
  enabled: boolean;
  division: DelayDivision;
  /** 0 to 80 */
  feedback: number;
  /** 0 to 100 */
  tone: number;
  pingPong: boolean;
  /** 0 to 100 */
  mix: number;
}

export type SnapMode = 'off' | 'bar' | 'beat' | '1/8' | '1/16';

export interface GateParams {
  enabled: boolean;
  /** Threshold in dB (-70 to -20) */
  thresholdDb: number;
  /** Attenuation depth when closed in dB (-60 to 0) */
  reductionDb: number;
}

export interface DeEsserParams {
  enabled: boolean;
  /** Sibilance detection threshold in dB (-42 to -6) */
  thresholdDb: number;
  /** Attenuation intensity (0 to 100%) */
  amount: number;
  /** Center detection frequency in Hz (4000 to 9500) */
  frequencyHz: number;
}

export interface VocalChainParams {
  pitch: PitchCorrectionParams;
  eq: EqParams;
  compressor: CompressorParams;
  saturation: SaturationParams;
  reverb: ReverbParams;
  delay: DelayParams;
  gate?: GateParams;
  deEsser?: DeEsserParams;
}

export interface VocalPreset {
  id: string;
  name: string;
  description: string;
  isFactory: boolean;
  params: VocalChainParams;
}

export interface AudioClip {
  id: string;
  trackId: string;
  name: string;
  /** Position on timeline in seconds */
  startTime: number;
  /** Offset into the underlying audio buffer in seconds */
  trimStart: number;
  /** Visible clip length in seconds */
  duration: number;
  /** Total decoded source duration in seconds */
  sourceDuration: number;
  /** Gain multiplier in dB (-24 to +12) */
  gainDb: number;
  /** Fade in duration in seconds */
  fadeIn: number;
  /** Fade out duration in seconds */
  fadeOut: number;
  /** Key in IndexedDB audioBuffers store */
  bufferId: string;
  /** Precomputed normalized peak envelope (0..1) for fast Canvas rendering */
  peaks: number[];
  /** Whether the recording was captured dry (non-destructive) or with FX printed */
  recordedDry: boolean;
  /** Non-destructive take comping mute flag (skips clip in live playback & export) */
  compMuted?: boolean;
}

export interface AutomationPoint {
  timeSec: number;
  value: number;
}

export interface TrackAutomation {
  volume: AutomationPoint[];
  pan: AutomationPoint[];
}

export type BusGroup = 'vocals' | 'master';

export interface VocalBusSettings {
  volume: number;
  muted: boolean;
  compEnabled: boolean;
  compThresholdDb: number;
  compRatio: number;
}

export interface Track {
  id: string;
  name: string;
  type: TrackType;
  color: string;
  /** Volume in linear gain (0..1.5, 1 = 0 dB) */
  volume: number;
  /** Stereo pan (-1..1) */
  pan: number;
  muted: boolean;
  solo: boolean;
  armed: boolean;
  /** Whether vocal chain processing is active on this track */
  fxEnabled: boolean;
  /** Optional preset ID last applied to this track */
  activePresetId?: string;
  /** Routing bus group (defaults to 'vocals' for vocal tracks, 'master' for instrumentals) */
  busGroup?: BusGroup;
  /** Optional breakpoint automation lanes for volume and pan */
  automation?: TrackAutomation;
  vocalChain: VocalChainParams;
}

export interface LoopRegion {
  enabled: boolean;
  start: number;
  end: number;
}

export interface ProjectData {
  id: string;
  name: string;
  bpm: number;
  timeSignature: [number, number];
  sampleRate: number;
  createdAt: number;
  updatedAt: number;
  tracks: Track[];
  clips: AudioClip[];
  loop: LoopRegion;
  masterVolume: number;
  activePresetId: string;
  keyScaleSync?: {
    enabled: boolean;
    key: MusicalKey;
    scale: MusicalScale;
  };
  vocalBus?: VocalBusSettings;
  masterLimiterEnabled?: boolean;
  masterLimiterCeilingDb?: number;
}

export interface AudioDeviceOption {
  deviceId: string;
  label: string;
  kind: 'audioinput' | 'audiooutput';
}

export interface AudioEngineSettings {
  inputDeviceId: string;
  outputDeviceId: string;
  latencyProfile: LatencyProfile;
  echoCancellation: boolean;
  noiseSuppression: boolean;
  autoGainControl: boolean;
  monitorMode: MonitorMode;
  recordDry: boolean;
  /** Manual latency compensation applied to recorded clips (ms) */
  inputOffsetMs: number;
  metronomeEnabled: boolean;
  metronomeVolume: number;
  countInBars: number;
  /** Software pre-DSP microphone trim in dB (-18 to +12, default 0) */
  inputGainDb?: number;
}

export interface MeterLevels {
  peak: number;
  rms: number;
  clipped: boolean;
}

export interface StereoMeterLevels {
  left: MeterLevels;
  right: MeterLevels;
}

export interface PitchTelemetry {
  detectedHz: number;
  targetHz: number;
  detectedMidi: number;
  targetMidi: number;
  centsOff: number;
  voiced: boolean;
  confidence: number;
  peak: number;
  rms: number;
}

export interface MonitoringDiagnostics {
  contextState: AudioContextState | 'uninitialized';
  sampleRate: number | null;
  micSampleRate: number | null;
  micChannelCount: number | null;
  micReportedLatencyMs: number | null;
  micEchoCancellation: boolean | null;
  micNoiseSuppression: boolean | null;
  micAutoGainControl: boolean | null;
  latencyProfile: LatencyProfile;
  monitorMode: MonitorMode;
  recordDry: boolean;
  quantumSizeSamples: number;
  quantumDurationMs: number | null;
  /** Chromium AudioContext.baseLatency (ms), null when unavailable */
  baseLatencyMs: number | null;
  /** Chromium AudioContext.outputLatency (ms), null when unavailable or 0 */
  outputLatencyMs: number | null;
  /** Measured queued output depth from getOutputTimestamp() (ms), null when unavailable */
  outputQueueDepthMs: number | null;
  /** Whether Dry monitoring bypasses master DynamicsCompressorNode lookahead limiter */
  dryBypassesLimiter: boolean;
  /** Whether the live FX worklet graph is currently connected & ticking */
  fxMonitorConnected: boolean;
  /** Number of vocal chain graphs currently wired in AudioContext */
  activeVocalChainCount: number;
  /** Number of vocal chain graphs allocated total */
  totalVocalChainCount: number;
  /** Algorithmic pitch-shifter delay (ms) when active, 0 when bypassed */
  fxPitchAlgoLatencyMs: number;
  /** Estimated software dry round-trip sum (ms) from available measurements, null if ctx uninitialized */
  measuredDryLatencyMs: number | null;
  /** Estimated software FX round-trip sum (ms) from available measurements, null if ctx uninitialized */
  measuredFxLatencyMs: number | null;
  workletLoaded: boolean;
  recorderBackend: 'worklet' | 'scriptprocessor' | 'none';
  outputSinkSupported: boolean;
  /** Real count of AudioWorklet frame discontinuities detected */
  droppedQuanta: number;
  /** Largest wall-clock gap between consecutive audio-thread reports (ms) */
  maxCallbackJitterMs: number;
  /** Last recording sync delta between requested playback origin and actual first captured sample (ms) */
  lastRecordSyncErrorMs: number | null;
  lastRecordDurationSec: number | null;
  lastRecordSampleCount: number | null;
  /** Measured main-thread state sync warnings (real issues only) */
  warnings: string[];
}

export interface ExportOptions {
  sampleRate: 44100 | 48000;
  bitDepth: 16 | 24;
  channels?: 'stereo' | 'mono';
  normalize: boolean;
  rangeMode: 'full' | 'loop';
  mode?: 'mixdown' | 'stems';
  dither?: boolean;
  includeTail?: boolean;
  stemFilter?: 'all' | 'dry' | 'wet';
}

/**
 * Future native backend adapter contract.
 * WebAudioEngine implements this today; a future local JUCE/C++ engine
 * speaking WASAPI/ASIO + VST3 over WebSocket/IPC can plug into the same contract.
 */
export interface DspPluginDescriptor {
  id: string;
  name: string;
  format: 'builtin-worklet' | 'vst3' | 'ai-dsp';
  category: 'pitch' | 'dynamics' | 'eq' | 'saturation' | 'space' | 'custom';
  latencySamples: number;
}

export interface NativeBridgeStatus {
  mode: 'browser-webaudio' | 'native-juce-ipc';
  connected: boolean;
  driver: 'Web Audio API (WASAPI shared via Chromium)' | 'ASIO' | 'WASAPI Exclusive';
  vst3HostingAvailable: boolean;
  aiDspCompilerAvailable: boolean;
}

export interface AudioEngineAdapter {
  readonly bridgeStatus: NativeBridgeStatus;
  listAvailablePlugins(): DspPluginDescriptor[];
  enumerateDevices(): Promise<{ inputs: AudioDeviceOption[]; outputs: AudioDeviceOption[] }>;
  applySettings(settings: AudioEngineSettings): Promise<void>;
  play(fromSec?: number): Promise<void>;
  pause(): void;
  stop(): void;
  seek(timeSec: number): void;
  startRecording(): Promise<void>;
  stopRecording(): Promise<AudioClip | null>;
  exportWav(options: ExportOptions, onProgress?: (p: number) => void): Promise<Blob>;
}
