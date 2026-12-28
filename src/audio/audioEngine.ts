import {
  AudioClip,
  AudioDeviceOption,
  AudioEngineAdapter,
  AudioEngineSettings,
  DspPluginDescriptor,
  ExportOptions,
  LatencyProfile,
  MeterLevels,
  MonitoringDiagnostics,
  NativeBridgeStatus,
  PitchTelemetry,
  ProjectData,
  StereoMeterLevels,
  Track,
} from '../types/daw';
import {
  computePeaks,
  createPracticeBeatBuffer,
  createReverbImpulse,
  encodeWav,
  normalizeAudioBuffer,
  processBufferOfflineVocalDsp,
} from './dspAlgorithms';
import { dbToLinear, delayDivisionToSeconds } from './musicTheory';
import { resolveDeEsserParams, resolveGateParams, resolveVocalBus } from './presets';
import { scheduleParamAutomation } from './automation';
import { VocalChainGraph } from './vocalChain';
import { getVocalWorkletUrl } from './workletSource';
import { loadAudioBufferFromDb, saveAudioBufferToDb } from '../storage/projectStorage';
import { zipSync } from 'fflate';

interface TrackNodeSet {
  type: 'instrumental' | 'vocal';
  busGroup: 'vocals' | 'master';
  input: GainNode;
  /** Only allocated for vocal tracks — instrumental tracks bypass VocalChainGraph completely */
  chain: VocalChainGraph | null;
  gain: GainNode;
  pan: StereoPannerNode;
  splitter: ChannelSplitterNode;
  analyserL: AnalyserNode;
  analyserR: AnalyserNode;
  analyserBufL: Float32Array<ArrayBuffer>;
  analyserBufR: Float32Array<ArrayBuffer>;
}

const EMPTY_METER: MeterLevels = { peak: 0, rms: 0, clipped: false };
const EMPTY_STEREO_METER: StereoMeterLevels = { left: EMPTY_METER, right: EMPTY_METER };

const EMPTY_PITCH: PitchTelemetry = {
  detectedHz: 0,
  targetHz: 0,
  detectedMidi: 0,
  targetMidi: 0,
  centsOff: 0,
  voiced: false,
  confidence: 0,
  peak: 0,
  rms: 0,
};

function makeId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

class WebAudioDawEngine implements AudioEngineAdapter {
  readonly bridgeStatus: NativeBridgeStatus = {
    mode: 'browser-webaudio',
    connected: true,
    driver: 'Web Audio API (WASAPI shared via Chromium)',
    vst3HostingAvailable: false,
    aiDspCompilerAvailable: false,
  };

  private ctx: AudioContext | null = null;
  private workletLoaded = false;
  private activeLatencyProfile: LatencyProfile = 'interactive';

  private vocalBusGain: GainNode | null = null;
  private vocalBusComp: DynamicsCompressorNode | null = null;
  private vocalBusCompConnected = false;

  private masterGain: GainNode | null = null;
  private masterLimiter: DynamicsCompressorNode | null = null;
  private masterLimiterConnected = true;
  private masterSplitter: ChannelSplitterNode | null = null;
  private masterAnalyserL: AnalyserNode | null = null;
  private masterAnalyserR: AnalyserNode | null = null;
  private masterBufL = new Float32Array(new ArrayBuffer(512 * 4));
  private masterBufR = new Float32Array(new ArrayBuffer(512 * 4));

  private micStream: MediaStream | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private micInputGain: GainNode | null = null;
  private micAnalyser: AnalyserNode | null = null;
  private micBuf = new Float32Array(new ArrayBuffer(512 * 4));

  // Direct zero-lookahead Dry monitoring tap (bypasses masterLimiter ~6ms lookahead)
  private micDryMonitorGain: GainNode | null = null;
  private dryMonitorConnected = false;

  // FX monitoring graph (physically disconnected when monitorMode !== 'wet' && !(!recordDry && recording))
  private micWetMonitorChain: VocalChainGraph | null = null;
  private micWetMonitorGain: GainNode | null = null;
  private wetMonitorConnected = false;

  private micClippedUntil = 0;

  // Recorder nodes
  private recorderNode: AudioWorkletNode | null = null;
  private recorderSink: GainNode | null = null;
  private fallbackProcessor: ScriptProcessorNode | null = null;
  private recorderBackend: 'worklet' | 'scriptprocessor' | 'none' = 'none';
  private currentRecorderSource: 'none' | 'mic' | 'wetChain' = 'none';
  private recordedChunks: Float32Array[] = [];
  private isRecordingFlag = false;
  private recordStartTimelineSec = 0;
  private recordTargetStartCtxTime = 0;
  private recordTargetTrackId = '';
  private recordDryFlag = true;
  private stopResolve: ((clip: AudioClip | null) => void) | null = null;
  private selectedVocalTrackId = '';
  private auditionSource: AudioBufferSourceNode | null = null;
  private onUnexpectedRecordingStop: ((clip: AudioClip | null, reason: string) => void) | null = null;

  // Measured diagnostics & dropout tracking
  private recorderDroppedQuanta = 0;
  private pitchDroppedQuanta = 0;
  private lastHealthPerfMs = 0;
  private maxCallbackJitterMs = 0;
  private lastRecordSyncErrorMs: number | null = null;
  private lastRecordDurationSec: number | null = null;
  private lastRecordSampleCount: number | null = null;

  // Track graphs & cached buffers
  private trackNodes = new Map<string, TrackNodeSet>();
  private buffers = new Map<string, AudioBuffer>();
  private activeSources: AudioBufferSourceNode[] = [];
  private trackClippedL = new Map<string, boolean>();
  private trackClippedR = new Map<string, boolean>();
  private masterClippedL = false;
  private masterClippedR = false;

  // Transport & count-in state
  private isPlayingFlag = false;
  private isCountingInFlag = false;
  private countInTimer: number | null = null;
  private countInCancelToken = 0;
  private playheadSec = 0;
  private playbackOriginCtxTime = 0;
  private playbackOriginSec = 0;
  private metronomeTimer: number | null = null;
  private nextMetroBeat = 0;

  // Cached project & settings references
  private project: ProjectData | null = null;
  private settings: AudioEngineSettings | null = null;
  private livePitch: PitchTelemetry = { ...EMPTY_PITCH };
  private sinkSupported = false;
  private lastError: string | null = null;

  private listeners = new Set<() => void>();
  private externalMonitoringActive = false;

  setExternalMonitoringActive(active: boolean) {
    if (this.externalMonitoringActive === active) return;
    this.externalMonitoringActive = active;
    this.applyMonitorRouting();
    this.emit();
  }

  onStateChange(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private emit() {
    this.listeners.forEach((cb) => cb());
  }

  listAvailablePlugins(): DspPluginDescriptor[] {
    return [
      {
        id: 'cadence-noise-gate',
        name: 'Soft Vocal Noise Gate',
        format: 'builtin-worklet',
        category: 'dynamics',
        latencySamples: 0,
      },
      {
        id: 'cadence-pitch-corrector',
        name: 'Pitch Corrector & Formant Shifter',
        format: 'builtin-worklet',
        category: 'pitch',
        latencySamples: 528, // ~11ms avg @ 48kHz (22ms Hann grain / 2)
      },
      {
        id: 'cadence-tube-saturation',
        name: 'Warm Tube / Tape Saturation',
        format: 'builtin-worklet',
        category: 'saturation',
        latencySamples: 0,
      },
      {
        id: 'cadence-de-esser',
        name: 'Split-Band Vocal De-Esser',
        format: 'builtin-worklet',
        category: 'dynamics',
        latencySamples: 0,
      },
      {
        id: 'cadence-vocal-eq',
        name: '4-Band Vocal EQ + High-Pass',
        format: 'builtin-worklet',
        category: 'eq',
        latencySamples: 0,
      },
      {
        id: 'cadence-vocal-comp',
        name: 'Controlled Vocal Compressor',
        format: 'builtin-worklet',
        category: 'dynamics',
        latencySamples: 288, // Web Audio DynamicsCompressorNode ~6ms lookahead
      },
      {
        id: 'cadence-plate-reverb',
        name: 'Algorithmic Plate Reverb',
        format: 'builtin-worklet',
        category: 'space',
        latencySamples: 0,
      },
      {
        id: 'cadence-stereo-delay',
        name: 'Tempo-Synced Stereo Delay',
        format: 'builtin-worklet',
        category: 'space',
        latencySamples: 0,
      },
    ];
  }

  isOutputSelectionSupported(): boolean {
    return (
      typeof AudioContext !== 'undefined' &&
      'setSinkId' in AudioContext.prototype
    );
  }

  getSampleRate(): number {
    return this.ctx ? this.ctx.sampleRate : 48000;
  }

  getRecordStartSec(): number {
    return this.recordStartTimelineSec;
  }

  setSelectedVocalTrackId(id: string): void {
    this.selectedVocalTrackId = id;
  }

  setUnexpectedRecordingStopHandler(
    cb: ((clip: AudioClip | null, reason: string) => void) | null
  ): void {
    this.onUnexpectedRecordingStop = cb;
  }

  resetDiagnostics() {
    this.recorderDroppedQuanta = 0;
    this.pitchDroppedQuanta = 0;
    this.maxCallbackJitterMs = 0;
    this.lastHealthPerfMs = 0;
    this.recorderNode?.port.postMessage({ type: 'resetStats' });
    this.micWetMonitorChain?.resetStats();
    this.trackNodes.forEach((n) => n.chain?.resetStats());
    this.emit();
  }

  getDiagnostics(): MonitoringDiagnostics {
    const sr = this.ctx ? this.ctx.sampleRate : null;
    const quantumSizeSamples = 128;
    const quantumDurationMs = sr ? (quantumSizeSamples / sr) * 1000 : null;

    const rawBase = this.ctx && typeof this.ctx.baseLatency === 'number' && this.ctx.baseLatency > 0
      ? this.ctx.baseLatency * 1000
      : null;
    const rawOut = this.ctx && typeof this.ctx.outputLatency === 'number' && this.ctx.outputLatency > 0
      ? this.ctx.outputLatency * 1000
      : null;

    let outputQueueDepthMs: number | null = null;
    if (this.ctx && typeof this.ctx.getOutputTimestamp === 'function') {
      try {
        const ts = this.ctx.getOutputTimestamp();
        if (ts && typeof ts.contextTime === 'number' && ts.contextTime > 0) {
          const delta = (this.ctx.currentTime - ts.contextTime) * 1000;
          if (Number.isFinite(delta) && delta >= 0 && delta < 500) {
            outputQueueDepthMs = delta;
          }
        }
      } catch {
        outputQueueDepthMs = null;
      }
    }

    // Read real USB mic MediaStreamTrack settings
    const trackSettings = this.micStream?.getAudioTracks?.()[0]?.getSettings?.() as
      | (MediaTrackSettings & { latency?: number })
      | undefined;

    const micSampleRate =
      trackSettings && typeof trackSettings.sampleRate === 'number'
        ? trackSettings.sampleRate
        : null;
    const micChannelCount =
      trackSettings && typeof trackSettings.channelCount === 'number'
        ? trackSettings.channelCount
        : null;
    const micReportedLatencyMs =
      trackSettings && typeof trackSettings.latency === 'number'
        ? trackSettings.latency * 1000
        : null;

    let totalVocalChainCount = 0;
    let activeVocalChainCount = 0;
    this.trackNodes.forEach((n) => {
      if (n.chain) {
        totalVocalChainCount++;
        if (n.chain.isFxConnected()) activeVocalChainCount++;
      }
    });
    if (this.micWetMonitorChain) {
      totalVocalChainCount++;
      if (this.wetMonitorConnected && this.micWetMonitorChain.isFxConnected()) {
        activeVocalChainCount++;
      }
    }

    const fxPitchAlgoLatencyMs =
      this.wetMonitorConnected && this.micWetMonitorChain
        ? this.micWetMonitorChain.getAlgoDelayMs()
        : 0;

    // DynamicsCompressorNode in Web Audio typically adds ~6ms internal lookahead
    const compLookaheadMs = this.wetMonitorConnected && this.getTargetVocalTrack()?.vocalChain.compressor.enabled
      ? 6.0
      : 0;

    const measuredDryLatencyMs =
      this.ctx
        ? (micReportedLatencyMs ?? 0) + (rawBase ?? 0) + (rawOut ?? outputQueueDepthMs ?? 0)
        : null;

    const measuredFxLatencyMs =
      measuredDryLatencyMs !== null
        ? measuredDryLatencyMs + fxPitchAlgoLatencyMs + compLookaheadMs + 6.0 /* master limiter */
        : null;

    const warnings: string[] = [];
    if (this.ctx && this.ctx.state !== 'running') {
      warnings.push(`AudioContext state is "${this.ctx.state}" (click Play or Connect Mic to resume).`);
    }
    if (micSampleRate && sr && micSampleRate !== sr) {
      warnings.push(
        `Sample rate mismatch: USB mic is ${micSampleRate} Hz while AudioContext is ${sr} Hz (Windows resampling adds latency).`
      );
    }
    if (trackSettings?.echoCancellation) {
      warnings.push('Echo Cancellation is active on the microphone — disable for clean, low-latency vocals.');
    }
    if (trackSettings?.noiseSuppression) {
      warnings.push('Noise Suppression is active on the microphone — disable to avoid vocal artifacts and delay.');
    }
    if (this.recorderBackend === 'scriptprocessor') {
      warnings.push('Recorder fell back to legacy ScriptProcessorNode (higher latency/CPU than AudioWorklet).');
    }
    if (this.settings?.monitorMode === 'dry' && this.micActiveState()) {
      warnings.push('Dry direct path bypasses master safety limiter to save ~6 ms lookahead — use wired headphones.');
    }
    if (this.recorderDroppedQuanta + this.pitchDroppedQuanta > 0) {
      warnings.push(
        `Detected ${this.recorderDroppedQuanta + this.pitchDroppedQuanta} audio quantum gap(s). Try Balanced latency profile if you hear clicks.`
      );
    }

    return {
      contextState: this.ctx ? this.ctx.state : 'uninitialized',
      sampleRate: sr,
      micSampleRate,
      micChannelCount,
      micReportedLatencyMs,
      micEchoCancellation:
        trackSettings && typeof trackSettings.echoCancellation === 'boolean'
          ? trackSettings.echoCancellation
          : null,
      micNoiseSuppression:
        trackSettings && typeof trackSettings.noiseSuppression === 'boolean'
          ? trackSettings.noiseSuppression
          : null,
      micAutoGainControl:
        trackSettings && typeof trackSettings.autoGainControl === 'boolean'
          ? trackSettings.autoGainControl
          : null,
      latencyProfile: this.activeLatencyProfile,
      monitorMode: this.settings?.monitorMode ?? 'wet',
      recordDry: this.settings?.recordDry ?? true,
      quantumSizeSamples,
      quantumDurationMs,
      baseLatencyMs: rawBase,
      outputLatencyMs: rawOut,
      outputQueueDepthMs,
      dryBypassesLimiter: true,
      fxMonitorConnected: this.wetMonitorConnected,
      activeVocalChainCount,
      totalVocalChainCount,
      fxPitchAlgoLatencyMs,
      measuredDryLatencyMs,
      measuredFxLatencyMs,
      workletLoaded: this.workletLoaded,
      recorderBackend: this.recorderBackend,
      outputSinkSupported: this.isOutputSelectionSupported(),
      droppedQuanta: this.recorderDroppedQuanta + this.pitchDroppedQuanta,
      maxCallbackJitterMs: this.maxCallbackJitterMs,
      lastRecordSyncErrorMs: this.lastRecordSyncErrorMs,
      lastRecordDurationSec: this.lastRecordDurationSec,
      lastRecordSampleCount: this.lastRecordSampleCount,
      warnings,
    };
  }

  getEstimatedLatencyMs(): { baseMs: number; outputMs: number; totalMs: number } {
    const d = this.getDiagnostics();
    const baseMs = d.baseLatencyMs ?? 0;
    const outputMs = d.outputLatencyMs ?? d.outputQueueDepthMs ?? 0;
    const totalMs =
      d.monitorMode === 'dry'
        ? d.measuredDryLatencyMs ?? 0
        : d.measuredFxLatencyMs ?? 0;
    return { baseMs, outputMs, totalMs };
  }

  getLastError(): string | null {
    return this.lastError;
  }

  clearError() {
    this.lastError = null;
    this.emit();
  }

  private micActiveState(): boolean {
    return Boolean(this.micStream && this.micStream.active);
  }

  isMicActive(): boolean {
    return this.micActiveState();
  }

  isPlaying(): boolean {
    return this.isPlayingFlag;
  }

  isRecording(): boolean {
    return this.isRecordingFlag;
  }

  isCountingIn(): boolean {
    return this.isCountingInFlag;
  }

  getWorkletLoaded(): boolean {
    return this.workletLoaded;
  }

  getPlayhead(): number {
    if (this.isPlayingFlag && this.ctx) {
      const elapsed = this.ctx.currentTime - this.playbackOriginCtxTime;
      let pos = this.playbackOriginSec + Math.max(0, elapsed);
      if (this.project?.loop.enabled && !this.isRecordingFlag) {
        const { start, end } = this.project.loop;
        if (end > start + 0.1 && pos >= end) {
          this.restartPlaybackFrom(start);
          return start;
        }
      }
      this.playheadSec = pos;
      return pos;
    }
    return this.playheadSec;
  }

  getPitchTelemetry(): PitchTelemetry {
    return this.livePitch;
  }

  getMonitorCompReductionDb(): number {
    if (this.wetMonitorConnected && this.micWetMonitorChain) {
      const r = this.micWetMonitorChain.getCompressionReductionDb();
      if (Math.abs(r) > 0.1) return r;
    }
    const armed = this.project?.tracks.find((t) => t.armed);
    if (armed) {
      return this.trackNodes.get(armed.id)?.chain?.getCompressionReductionDb() || 0;
    }
    return 0;
  }

  private measureChannel(
    analyser: AnalyserNode | null,
    buf: Float32Array<ArrayBuffer>,
    latchedClip: boolean
  ): MeterLevels {
    if (!analyser) return EMPTY_METER;
    analyser.getFloatTimeDomainData(buf);
    let peak = 0;
    let sumSq = 0;
    for (let i = 0; i < buf.length; i++) {
      const v = buf[i];
      const abs = v < 0 ? -v : v;
      if (abs > peak) peak = abs;
      sumSq += v * v;
    }
    const rms = Math.sqrt(sumSq / buf.length);
    return { peak, rms, clipped: latchedClip || peak >= 0.99 };
  }

  clearMasterClip(): void {
    this.masterClippedL = false;
    this.masterClippedR = false;
  }

  clearTrackClip(trackId: string): void {
    this.trackClippedL.set(trackId, false);
    this.trackClippedR.set(trackId, false);
  }

  getMasterStereoMeter(): StereoMeterLevels {
    const left = this.measureChannel(this.masterAnalyserL, this.masterBufL, this.masterClippedL);
    const right = this.measureChannel(this.masterAnalyserR, this.masterBufR, this.masterClippedR);
    if (left.peak >= 0.99) this.masterClippedL = true;
    if (right.peak >= 0.99) this.masterClippedR = true;
    return {
      left: { ...left, clipped: this.masterClippedL },
      right: { ...right, clipped: this.masterClippedR },
    };
  }

  getMasterMeter(): MeterLevels {
    const st = this.getMasterStereoMeter();
    return {
      peak: Math.max(st.left.peak, st.right.peak),
      rms: Math.max(st.left.rms, st.right.rms),
      clipped: st.left.clipped || st.right.clipped,
    };
  }

  getInputMeter(): MeterLevels {
    if (!this.micAnalyser) return EMPTY_METER;
    this.micAnalyser.getFloatTimeDomainData(this.micBuf);
    let peak = 0;
    let sumSq = 0;
    for (let i = 0; i < this.micBuf.length; i++) {
      const v = this.micBuf[i];
      const abs = v < 0 ? -v : v;
      if (abs > peak) peak = abs;
      sumSq += v * v;
    }
    const rms = Math.sqrt(sumSq / this.micBuf.length);
    if (peak >= 0.985) {
      this.micClippedUntil = performance.now() + 1200;
    }
    return { peak, rms, clipped: performance.now() < this.micClippedUntil };
  }

  getTrackStereoMeter(trackId: string): StereoMeterLevels {
    const node = this.trackNodes.get(trackId);
    if (!node) return EMPTY_STEREO_METER;
    const prevL = this.trackClippedL.get(trackId) || false;
    const prevR = this.trackClippedR.get(trackId) || false;
    const left = this.measureChannel(node.analyserL, node.analyserBufL, prevL);
    const right = this.measureChannel(node.analyserR, node.analyserBufR, prevR);
    if (left.peak >= 0.99) this.trackClippedL.set(trackId, true);
    if (right.peak >= 0.99) this.trackClippedR.set(trackId, true);
    return {
      left: { ...left, clipped: prevL || left.peak >= 0.99 },
      right: { ...right, clipped: prevR || right.peak >= 0.99 },
    };
  }

  getTrackMeter(trackId: string): MeterLevels {
    const st = this.getTrackStereoMeter(trackId);
    return {
      peak: Math.max(st.left.peak, st.right.peak),
      rms: Math.max(st.left.rms, st.right.rms),
      clipped: st.left.clipped || st.right.clipped,
    };
  }

  async ensureContext(profile?: LatencyProfile): Promise<AudioContext> {
    const targetProfile = profile || this.settings?.latencyProfile || 'interactive';

    if (this.ctx && this.ctx.state !== 'closed') {
      if (this.ctx.state === 'suspended') {
        await this.ctx.resume();
      }
      return this.ctx;
    }

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    // Omit forced sampleRate so Chromium uses the native hardware sample rate (avoids SRC delay)
    this.ctx = new AudioCtx({ latencyHint: targetProfile });
    this.activeLatencyProfile = targetProfile;
    this.sinkSupported = this.isOutputSelectionSupported();

    this.ctx.onstatechange = () => {
      this.emit();
    };

    try {
      const url = getVocalWorkletUrl();
      await this.ctx.audioWorklet.addModule(url);
      this.workletLoaded = true;
    } catch (err) {
      console.warn('AudioWorklet failed to load; falling back to native nodes:', err);
      this.workletLoaded = false;
    }

    // Vocal Group Bus: optional glue compressor -> masterGain
    this.vocalBusGain = this.ctx.createGain();
    this.vocalBusGain.gain.value = resolveVocalBus(this.project).volume;
    this.vocalBusComp = this.ctx.createDynamicsCompressor();
    this.vocalBusComp.threshold.value = -16;
    this.vocalBusComp.knee.value = 6;
    this.vocalBusComp.ratio.value = 2.2;
    this.vocalBusComp.attack.value = 0.015;
    this.vocalBusComp.release.value = 0.16;
    this.vocalBusCompConnected = false;

    // Master bus for playback & FX monitoring: Gain -> (Optional Safety Limiter) -> Analyser -> Destination
    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = this.project?.masterVolume ?? 0.92;

    this.vocalBusGain.connect(this.masterGain);

    this.masterLimiter = this.ctx.createDynamicsCompressor();
    this.masterLimiter.threshold.value = this.project?.masterLimiterCeilingDb ?? -0.8;
    this.masterLimiter.knee.value = 2.5;
    this.masterLimiter.ratio.value = 20;
    this.masterLimiter.attack.value = 0.002;
    this.masterLimiter.release.value = 0.08;

    this.masterSplitter = this.ctx.createChannelSplitter(2);
    this.masterAnalyserL = this.ctx.createAnalyser();
    this.masterAnalyserL.fftSize = 512;
    this.masterAnalyserR = this.ctx.createAnalyser();
    this.masterAnalyserR.fftSize = 512;
    this.masterBufL = new Float32Array(new ArrayBuffer(this.masterAnalyserL.fftSize * 4));
    this.masterBufR = new Float32Array(new ArrayBuffer(this.masterAnalyserR.fftSize * 4));

    const limOn = this.project?.masterLimiterEnabled !== false;
    this.masterLimiterConnected = limOn;
    if (limOn) {
      this.masterGain.connect(this.masterLimiter);
      this.masterLimiter.connect(this.masterSplitter);
      this.masterLimiter.connect(this.ctx.destination);
    } else {
      this.masterGain.connect(this.masterSplitter);
      this.masterGain.connect(this.ctx.destination);
    }
    this.masterSplitter.connect(this.masterAnalyserL, 0);
    this.masterSplitter.connect(this.masterAnalyserR, 1);

    if (this.sinkSupported && this.settings?.outputDeviceId) {
      await this.applyOutputDevice(this.settings.outputDeviceId);
    }

    if (this.project) {
      this.syncProjectGraph(this.project);
    }

    if (this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }

    this.emit();
    return this.ctx;
  }

  private async applyOutputDevice(deviceId: string) {
    if (!this.ctx || !this.isOutputSelectionSupported()) return;
    try {
      const sinkable = this.ctx as AudioContext & { setSinkId?: (id: string) => Promise<void> };
      if (sinkable.setSinkId) {
        await sinkable.setSinkId(deviceId || '');
      }
    } catch (err) {
      this.lastError = `Output device switch not supported by browser: ${
        err instanceof Error ? err.message : String(err)
      }`;
      this.emit();
    }
  }

  async enumerateDevices(): Promise<{ inputs: AudioDeviceOption[]; outputs: AudioDeviceOption[] }> {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
      return { inputs: [], outputs: [] };
    }
    const list = await navigator.mediaDevices.enumerateDevices();
    const inputs: AudioDeviceOption[] = [];
    const outputs: AudioDeviceOption[] = [];
    let inIdx = 1;
    let outIdx = 1;

    for (const d of list) {
      if (d.kind === 'audioinput') {
        inputs.push({
          deviceId: d.deviceId,
          label: d.label || `Microphone ${inIdx++}`,
          kind: 'audioinput',
        });
      } else if (d.kind === 'audiooutput') {
        outputs.push({
          deviceId: d.deviceId,
          label: d.label || `Audio Output ${outIdx++}`,
          kind: 'audiooutput',
        });
      }
    }
    return { inputs, outputs };
  }

  async connectMicrophone(settings?: AudioEngineSettings): Promise<boolean> {
    if (settings) {
      this.settings = settings;
    }
    const cfg = this.settings;
    if (!cfg) return false;

    try {
      const ctx = await this.ensureContext(cfg.latencyProfile);
      this.disconnectMicrophone();

      const buildConstraints = (exact: boolean): MediaStreamConstraints => ({
        audio: {
          deviceId: cfg.inputDeviceId
            ? exact
              ? { exact: cfg.inputDeviceId }
              : { ideal: cfg.inputDeviceId }
            : undefined,
          echoCancellation: cfg.echoCancellation,
          noiseSuppression: cfg.noiseSuppression,
          autoGainControl: cfg.autoGainControl,
          channelCount: 1,
          // Ask OS driver for lowest available capture quantum
          latency: cfg.latencyProfile === 'interactive' ? 0 : cfg.latencyProfile === 'balanced' ? 0.012 : 0.03,
        } as MediaTrackConstraints,
        video: false,
      });

      try {
        this.micStream = await navigator.mediaDevices.getUserMedia(
          buildConstraints(Boolean(cfg.inputDeviceId))
        );
      } catch {
        this.micStream = await navigator.mediaDevices.getUserMedia(buildConstraints(false));
      }

      // Handle unexpected USB microphone unplug / track termination cleanly
      const micTrack = this.micStream.getAudioTracks()[0];
      if (micTrack) {
        micTrack.onended = () => {
          const reason = 'Microphone disconnected unexpectedly. Check your USB cable and audio device selection.';
          if (this.isRecordingFlag) {
            void this.stopRecording().then((savedClip) => {
              this.disconnectMicrophone();
              this.lastError = reason;
              this.emit();
              this.onUnexpectedRecordingStop?.(savedClip, reason);
            });
          } else {
            this.disconnectMicrophone();
            this.lastError = reason;
            this.emit();
          }
        };
      }

      this.micSource = ctx.createMediaStreamSource(this.micStream);

      // Software pre-DSP trim gain (-18 to +12 dB) right after micSource
      this.micInputGain = ctx.createGain();
      const trimDb = Math.max(-18, Math.min(12, cfg.inputGainDb ?? 0));
      this.micInputGain.gain.value = Math.pow(10, trimDb / 20);
      this.micSource.connect(this.micInputGain);

      // Parallel zero-latency metering tap (never delays output path)
      this.micAnalyser = ctx.createAnalyser();
      this.micAnalyser.fftSize = 512;
      this.micBuf = new Float32Array(new ArrayBuffer(this.micAnalyser.fftSize * 4));
      this.micInputGain.connect(this.micAnalyser);

      // Direct Dry monitor gain — wired straight to ctx.destination when monitorMode === 'dry'
      // (bypasses DynamicsCompressorNode lookahead limiter to save ~6ms latency!)
      this.micDryMonitorGain = ctx.createGain();
      this.micDryMonitorGain.gain.value = 0;

      // FX monitor gain & mono vocal chain — physically connected only when needed
      this.micWetMonitorGain = ctx.createGain();
      this.micWetMonitorGain.gain.value = 0;

      const armedTrack = this.getTargetVocalTrack();
      this.micWetMonitorChain = new VocalChainGraph(
        ctx,
        armedTrack.vocalChain,
        this.workletLoaded,
        (t) => {
          this.livePitch = t;
        },
        true,
        (dropped) => {
          this.pitchDroppedQuanta = dropped;
        }
      );

      // Set up lossless sample-accurate PCM recorder node
      if (this.workletLoaded) {
        this.recorderNode = new AudioWorkletNode(ctx, 'cadence-pcm-recorder', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          channelCount: 1,
          channelCountMode: 'explicit',
          outputChannelCount: [1],
        });
        this.recorderBackend = 'worklet';
        this.recorderSink = ctx.createGain();
        this.recorderSink.gain.value = 0;
        this.recorderNode.connect(this.recorderSink);
        this.recorderSink.connect(ctx.destination);
        this.recorderNode.port.onmessage = (event) => {
          const msg = event.data;
          if (!msg) return;
          if (msg.type === 'chunk' && msg.samples) {
            this.recordedChunks.push(msg.samples as Float32Array);
          } else if (msg.type === 'health') {
            this.recorderDroppedQuanta = msg.droppedQuanta || 0;
            const nowPerf = performance.now();
            if (this.lastHealthPerfMs > 0) {
              // Expected interval is ~250ms (4 Hz); measure excess jitter
              const gap = nowPerf - this.lastHealthPerfMs;
              const jitter = Math.max(0, gap - 250);
              if (jitter > this.maxCallbackJitterMs && jitter < 5000) {
                this.maxCallbackJitterMs = jitter;
              }
            }
            this.lastHealthPerfMs = nowPerf;
          } else if (msg.type === 'stopped') {
            if (
              typeof msg.targetStartCtxTime === 'number' &&
              typeof msg.actualStartCtxTime === 'number'
            ) {
              this.lastRecordSyncErrorMs =
                (msg.actualStartCtxTime - msg.targetStartCtxTime) * 1000;
            }
            if (typeof msg.droppedQuanta === 'number') {
              this.recorderDroppedQuanta = msg.droppedQuanta;
            }
            void this.finalizeRecording(
              typeof msg.actualStartCtxTime === 'number' ? msg.actualStartCtxTime : undefined
            );
          }
        };
      } else {
        this.fallbackProcessor = ctx.createScriptProcessor(1024, 1, 1);
        this.recorderBackend = 'scriptprocessor';
        this.recorderSink = ctx.createGain();
        this.recorderSink.gain.value = 0;
        this.fallbackProcessor.onaudioprocess = (ev) => {
          if (!this.isRecordingFlag) return;
          const input = ev.inputBuffer.getChannelData(0);
          const copy = new Float32Array(input.length);
          copy.set(input);
          this.recordedChunks.push(copy);
        };
        this.fallbackProcessor.connect(this.recorderSink);
        this.recorderSink.connect(ctx.destination);
      }

      this.applyMonitorRouting();
      this.lastError = null;
      this.emit();
      return true;
    } catch (err) {
      this.lastError =
        err instanceof Error
          ? `Microphone error: ${err.message}`
          : 'Could not access microphone. Check Windows privacy & browser permissions.';
      this.emit();
      return false;
    }
  }

  private setDryMonitorConnected(connect: boolean) {
    if (!this.ctx || !this.micInputGain || !this.micDryMonitorGain) return;
    if (connect === this.dryMonitorConnected) return;
    if (connect) {
      // DIRECT zero-lookahead connection: micInputGain -> dryGain -> destination (skips masterLimiter!)
      this.micInputGain.connect(this.micDryMonitorGain);
      this.micDryMonitorGain.connect(this.ctx.destination);
    } else {
      try {
        this.micInputGain.disconnect(this.micDryMonitorGain);
        this.micDryMonitorGain.disconnect(this.ctx.destination);
      } catch {
        // Already disconnected
      }
    }
    this.dryMonitorConnected = connect;
  }

  private setWetMonitorConnected(connect: boolean) {
    if (!this.micInputGain || !this.micWetMonitorChain || !this.micWetMonitorGain || !this.masterGain) {
      return;
    }
    if (connect === this.wetMonitorConnected) return;
    if (connect) {
      this.micInputGain.connect(this.micWetMonitorChain.input);
      this.micWetMonitorChain.output.connect(this.micWetMonitorGain);
      this.micWetMonitorGain.connect(this.masterGain);
    } else {
      try {
        this.micInputGain.disconnect(this.micWetMonitorChain.input);
        this.micWetMonitorChain.output.disconnect(this.micWetMonitorGain);
        this.micWetMonitorGain.disconnect(this.masterGain);
      } catch {
        // Already disconnected
      }
    }
    this.wetMonitorConnected = connect;
  }

  private rewireRecorderInput() {
    const recTarget = this.recorderNode || this.fallbackProcessor;
    if (!recTarget) {
      this.currentRecorderSource = 'none';
      return;
    }

    const dry = this.settings?.recordDry ?? true;
    const desired: 'none' | 'mic' | 'wetChain' =
      dry && this.micInputGain
        ? 'mic'
        : !dry && this.micWetMonitorChain
          ? 'wetChain'
          : 'none';

    // Avoid disconnecting/reconnecting mid-take when monitoring mode changes
    if (desired === this.currentRecorderSource) return;

    try {
      this.micInputGain?.disconnect(recTarget);
    } catch {
      // Not previously connected
    }
    try {
      this.micWetMonitorChain?.output.disconnect(recTarget);
    } catch {
      // Not previously connected
    }

    if (desired === 'mic' && this.micInputGain) {
      this.micInputGain.connect(recTarget);
    } else if (desired === 'wetChain' && this.micWetMonitorChain) {
      this.micWetMonitorChain.output.connect(recTarget);
    }
    this.currentRecorderSource = desired;
  }

  disconnectMicrophone() {
    this.setDryMonitorConnected(false);
    this.setWetMonitorConnected(false);
    try {
      this.micSource?.disconnect();
      this.micInputGain?.disconnect();
      this.micDryMonitorGain?.disconnect();
      this.micWetMonitorGain?.disconnect();
      this.micWetMonitorChain?.dispose();
      this.recorderNode?.disconnect();
      this.fallbackProcessor?.disconnect();
      this.recorderSink?.disconnect();
    } catch {
      // Ignore teardown errors
    }
    if (this.micStream) {
      this.micStream.getTracks().forEach((t) => {
        t.onended = null;
        t.stop();
      });
    }
    this.micStream = null;
    this.micSource = null;
    this.micInputGain = null;
    this.micAnalyser = null;
    this.micDryMonitorGain = null;
    this.micWetMonitorGain = null;
    this.micWetMonitorChain = null;
    this.recorderNode = null;
    this.fallbackProcessor = null;
    this.recorderSink = null;
    this.recorderBackend = 'none';
    this.currentRecorderSource = 'none';
    this.livePitch = { ...EMPTY_PITCH };
    this.emit();
  }

  private applyMonitorRouting() {
    if (!this.ctx || !this.micDryMonitorGain || !this.micWetMonitorGain) return;
    const mode = this.settings?.monitorMode ?? 'wet';
    const recordWet = !(this.settings?.recordDry ?? true);
    const now = this.ctx.currentTime;
    const armed = this.getTargetVocalTrack();
    // Clamp dry direct monitor gain <= 1.0 since it intentionally bypasses masterLimiter
    const rawVol = armed ? armed.volume : 0.9;
    const drySafeVol = Math.min(1.0, Math.max(0, rawVol * (this.project?.masterVolume ?? 0.92)));
    const wetVol = Math.min(1.2, Math.max(0, rawVol));

    // Prevent double-monitoring when the native JUCE engine is actively monitoring the microphone
    const effMode = this.externalMonitoringActive ? 'off' : mode;
    const wantDry = effMode === 'dry';
    const wantWetBranch = effMode === 'wet' || (!this.externalMonitoringActive && this.isRecordingFlag && recordWet);
    const wantWetAudible = effMode === 'wet';

    // Physically connect only the active branch to guarantee zero feedback summation and zero wasted DSP
    this.setDryMonitorConnected(wantDry);
    this.setWetMonitorConnected(wantWetBranch);

    this.micDryMonitorGain.gain.cancelScheduledValues(now);
    this.micDryMonitorGain.gain.setValueAtTime(this.micDryMonitorGain.gain.value, now);
    this.micDryMonitorGain.gain.linearRampToValueAtTime(wantDry ? drySafeVol : 0, now + 0.004);

    this.micWetMonitorGain.gain.cancelScheduledValues(now);
    this.micWetMonitorGain.gain.setValueAtTime(this.micWetMonitorGain.gain.value, now);
    this.micWetMonitorGain.gain.linearRampToValueAtTime(wantWetAudible ? wetVol : 0, now + 0.004);

    if (this.micWetMonitorChain && this.project) {
      this.micWetMonitorChain.applyParams(
        armed.vocalChain,
        wantWetBranch && armed.fxEnabled,
        this.project.bpm
      );
    }
    this.rewireRecorderInput();
  }

  async applySettings(settings: AudioEngineSettings): Promise<void> {
    const prev = this.settings;
    this.settings = settings;

    const needsContextRebuild =
      this.ctx && prev && prev.latencyProfile !== settings.latencyProfile;
    if (needsContextRebuild && !this.isPlayingFlag && !this.isRecordingFlag) {
      await this.rebuildContextForLatency(settings.latencyProfile);
    }

    if (this.ctx && prev?.outputDeviceId !== settings.outputDeviceId) {
      await this.applyOutputDevice(settings.outputDeviceId);
    }

    const needsMicReconnect =
      this.micStream &&
      prev &&
      (prev.inputDeviceId !== settings.inputDeviceId ||
        prev.echoCancellation !== settings.echoCancellation ||
        prev.noiseSuppression !== settings.noiseSuppression ||
        prev.autoGainControl !== settings.autoGainControl ||
        needsContextRebuild);

    if (this.micInputGain && this.ctx) {
      const trimDb = Math.max(-18, Math.min(12, settings.inputGainDb ?? 0));
      this.micInputGain.gain.setTargetAtTime(Math.pow(10, trimDb / 20), this.ctx.currentTime, 0.008);
    }

    if (needsMicReconnect) {
      await this.connectMicrophone(settings);
    } else {
      this.applyMonitorRouting();
    }
    this.emit();
  }

  private async rebuildContextForLatency(profile: LatencyProfile) {
    const wasMicConnected = this.isMicActive();
    this.stop();
    this.disconnectMicrophone();
    this.trackNodes.forEach((n) => {
      n.chain?.dispose();
      n.gain.disconnect();
      n.pan.disconnect();
    });
    this.trackNodes.clear();
    if (this.ctx) {
      await this.ctx.close();
      this.ctx = null;
    }
    this.workletLoaded = false;
    await this.ensureContext(profile);
    if (wasMicConnected) {
      await this.connectMicrophone(this.settings || undefined);
    }
  }

  private getTargetVocalTrack(explicitTrackId?: string): Track {
    const tracks = this.project?.tracks || [];
    if (explicitTrackId) {
      const explicit = tracks.find((t) => t.id === explicitTrackId && t.type === 'vocal');
      if (explicit) return explicit;
    }
    const armed = tracks.find((t) => t.armed && t.type === 'vocal');
    if (armed) return armed;
    const firstVocal = tracks.find((t) => t.type === 'vocal');
    if (firstVocal) return firstVocal;
    return tracks[0];
  }

  syncProjectGraph(project: ProjectData) {
    this.project = project;
    if (!this.ctx || !this.masterGain) return;

    const now = this.ctx.currentTime;
    this.masterGain.gain.setTargetAtTime(project.masterVolume, now, 0.01);

    // Master Safety Limiter bypass & ceiling
    if (this.masterLimiter && this.masterSplitter) {
      const limOn = project.masterLimiterEnabled !== false;
      const ceilingDb = Math.max(-6, Math.min(-0.1, project.masterLimiterCeilingDb ?? -0.8));
      this.masterLimiter.threshold.setTargetAtTime(ceilingDb, now, 0.01);
      if (limOn !== this.masterLimiterConnected) {
        try {
          this.masterGain.disconnect(this.masterLimiter);
          this.masterGain.disconnect(this.masterSplitter);
          this.masterGain.disconnect(this.ctx.destination);
        } catch {
          // Ignore partial disconnect
        }
        try {
          this.masterLimiter.disconnect(this.masterSplitter);
          this.masterLimiter.disconnect(this.ctx.destination);
        } catch {
          // Ignore partial disconnect
        }
        if (limOn) {
          this.masterGain.connect(this.masterLimiter);
          this.masterLimiter.connect(this.masterSplitter);
          this.masterLimiter.connect(this.ctx.destination);
        } else {
          this.masterGain.connect(this.masterSplitter);
          this.masterGain.connect(this.ctx.destination);
        }
        this.masterLimiterConnected = limOn;
      }
    }

    // Vocal Bus settings & glue compressor bypass
    const vBus = resolveVocalBus(project);
    if (this.vocalBusGain && this.vocalBusComp) {
      this.vocalBusGain.gain.setTargetAtTime(vBus.muted ? 0 : vBus.volume, now, 0.01);
      this.vocalBusComp.threshold.setTargetAtTime(vBus.compThresholdDb, now, 0.01);
      this.vocalBusComp.ratio.setTargetAtTime(Math.max(1, vBus.compRatio), now, 0.01);
      if (vBus.compEnabled !== this.vocalBusCompConnected) {
        try {
          this.vocalBusGain.disconnect(this.masterGain);
          this.vocalBusGain.disconnect(this.vocalBusComp);
          this.vocalBusComp.disconnect(this.masterGain);
        } catch {
          // Ignore partial disconnect
        }
        if (vBus.compEnabled) {
          this.vocalBusGain.connect(this.vocalBusComp);
          this.vocalBusComp.connect(this.masterGain);
        } else {
          this.vocalBusGain.connect(this.masterGain);
        }
        this.vocalBusCompConnected = vBus.compEnabled;
      }
    }

    const anySolo = project.tracks.some((t) => t.solo);
    const activeIds = new Set(project.tracks.map((t) => t.id));

    for (const [id, nodeSet] of this.trackNodes.entries()) {
      if (!activeIds.has(id)) {
        nodeSet.chain?.dispose();
        nodeSet.gain.disconnect();
        nodeSet.pan.disconnect();
        this.trackNodes.delete(id);
      }
    }

    for (const track of project.tracks) {
      let nodeSet = this.trackNodes.get(track.id);
      if (!nodeSet) {
        const input = this.ctx.createGain();
        const gain = this.ctx.createGain();
        const pan = this.ctx.createStereoPanner();
        const splitter = this.ctx.createChannelSplitter(2);
        const analyserL = this.ctx.createAnalyser();
        const analyserR = this.ctx.createAnalyser();
        analyserL.fftSize = 256;
        analyserR.fftSize = 256;
        const analyserBufL = new Float32Array(new ArrayBuffer(analyserL.fftSize * 4));
        const analyserBufR = new Float32Array(new ArrayBuffer(analyserR.fftSize * 4));

        // Only allocate VocalChainGraph (pitch/sat/gate/de-esser worklets + convolver + delay) for vocal tracks!
        let chain: VocalChainGraph | null = null;
        if (track.type === 'vocal') {
          chain = new VocalChainGraph(
            this.ctx,
            track.vocalChain,
            this.workletLoaded,
            (t) => {
              const focusTrackId =
                this.selectedVocalTrackId || this.getTargetVocalTrack()?.id || '';
              if (track.id === focusTrackId && (!this.isMicActive() || !this.livePitch.voiced)) {
                this.livePitch = t;
              }
            },
            true,
            (dropped) => {
              this.pitchDroppedQuanta = Math.max(this.pitchDroppedQuanta, dropped);
            }
          );
          input.connect(chain.input);
          chain.output.connect(gain);
        } else {
          input.connect(gain);
        }

        const busGroup = track.busGroup ?? (track.type === 'vocal' ? 'vocals' : 'master');
        const destNode =
          busGroup === 'vocals' && this.vocalBusGain ? this.vocalBusGain : this.masterGain;

        gain.connect(pan);
        pan.connect(splitter);
        splitter.connect(analyserL, 0);
        splitter.connect(analyserR, 1);
        pan.connect(destNode);

        nodeSet = {
          type: track.type,
          busGroup,
          input,
          chain,
          gain,
          pan,
          splitter,
          analyserL,
          analyserR,
          analyserBufL,
          analyserBufR,
        };
        this.trackNodes.set(track.id, nodeSet);
      }

      // Re-route bus destination dynamically if user changed busGroup
      const nextBus = track.busGroup ?? (track.type === 'vocal' ? 'vocals' : 'master');
      if (nodeSet.busGroup !== nextBus && this.vocalBusGain) {
        try {
          nodeSet.pan.disconnect(this.vocalBusGain);
        } catch {
          // Not connected
        }
        try {
          nodeSet.pan.disconnect(this.masterGain);
        } catch {
          // Not connected
        }
        nodeSet.pan.connect(nextBus === 'vocals' ? this.vocalBusGain : this.masterGain);
        nodeSet.busGroup = nextBus;
      }

      const audible = !track.muted && (!anySolo || track.solo);
      const hasVolAuto = Boolean(track.automation?.volume?.length);
      const hasPanAuto = Boolean(track.automation?.pan?.length);
      if (!this.isPlayingFlag || !hasVolAuto) {
        nodeSet.gain.gain.cancelScheduledValues(now);
        nodeSet.gain.gain.setTargetAtTime(audible ? track.volume : 0, now, 0.01);
      }
      if (!this.isPlayingFlag || !hasPanAuto) {
        nodeSet.pan.pan.cancelScheduledValues(now);
        nodeSet.pan.pan.setTargetAtTime(track.pan, now, 0.01);
      }
      if (nodeSet.chain) {
        nodeSet.chain.applyParams(track.vocalChain, audible && track.fxEnabled, project.bpm);
      }
    }

    this.applyMonitorRouting();
  }

  hasBuffer(bufferId: string): boolean {
    return this.buffers.has(bufferId);
  }

  setBuffer(bufferId: string, buffer: AudioBuffer) {
    this.buffers.set(bufferId, buffer);
  }

  async ensureClipBuffersLoaded(project: ProjectData): Promise<string[]> {
    const ctx = await this.ensureContext();
    const missing = new Set<string>();
    for (const clip of project.clips) {
      if (!this.buffers.has(clip.bufferId)) {
        const loaded = await loadAudioBufferFromDb(clip.bufferId, ctx);
        if (loaded) {
          this.buffers.set(clip.bufferId, loaded);
        } else {
          missing.add(clip.bufferId);
        }
      }
    }
    return Array.from(missing);
  }

  async importAudioFile(file: File, trackId: string, insertAtSec = 0): Promise<AudioClip> {
    const ctx = await this.ensureContext();
    const arrayBuffer = await file.arrayBuffer();
    const decoded = await ctx.decodeAudioData(arrayBuffer);
    const bufferId = makeId('buf');
    this.buffers.set(bufferId, decoded);
    await saveAudioBufferToDb(bufferId, decoded);

    const peaks = computePeaks(decoded, 900);
    return {
      id: makeId('clip'),
      trackId,
      name: file.name.replace(/\.[^/.]+$/, ''),
      startTime: Math.max(0, insertAtSec),
      trimStart: 0,
      duration: decoded.duration,
      sourceDuration: decoded.duration,
      gainDb: 0,
      fadeIn: 0.01,
      fadeOut: 0.02,
      bufferId,
      peaks,
      recordedDry: true,
    };
  }

  async createPracticeInstrumental(trackId: string, bpm = 120): Promise<AudioClip> {
    const ctx = await this.ensureContext();
    const buffer = createPracticeBeatBuffer(ctx, bpm, 8);
    const bufferId = makeId('buf');
    this.buffers.set(bufferId, buffer);
    await saveAudioBufferToDb(bufferId, buffer);
    const peaks = computePeaks(buffer, 720);

    return {
      id: makeId('clip'),
      trackId,
      name: `Practice Loop (${bpm} BPM Cm)`,
      startTime: 0,
      trimStart: 0,
      duration: buffer.duration,
      sourceDuration: buffer.duration,
      gainDb: -2,
      fadeIn: 0.02,
      fadeOut: 0.15,
      bufferId,
      peaks,
      recordedDry: true,
    };
  }

  stopAudition(): void {
    if (this.auditionSource) {
      try {
        this.auditionSource.onended = null;
        this.auditionSource.stop();
        this.auditionSource.disconnect();
      } catch {
        // Already stopped
      }
      this.auditionSource = null;
    }
  }

  async auditionClip(clip: AudioClip): Promise<boolean> {
    if (!this.project) return false;
    this.stopAudition();
    const ctx = await this.ensureContext();
    await this.ensureClipBuffersLoaded(this.project);
    this.syncProjectGraph(this.project);

    const buffer = this.buffers.get(clip.bufferId);
    const trackNode = this.trackNodes.get(clip.trackId);
    if (!buffer || !trackNode) return false;

    const src = ctx.createBufferSource();
    src.buffer = buffer;

    const clipGain = ctx.createGain();
    const baseLin = dbToLinear(clip.gainDb);
    const offset = Math.max(0, Math.min(buffer.duration - 0.01, clip.trimStart));
    const dur = Math.max(0.01, Math.min(clip.duration, buffer.duration - offset));
    const now = ctx.currentTime + 0.008;

    const effFadeIn = Math.min(Math.max(0, clip.fadeIn), dur * 0.5);
    const effFadeOut = Math.min(Math.max(0, clip.fadeOut), Math.max(0, dur - effFadeIn));

    clipGain.gain.setValueAtTime(baseLin, now);
    if (effFadeIn > 0.005) {
      clipGain.gain.setValueAtTime(0.0001, now);
      clipGain.gain.linearRampToValueAtTime(baseLin, now + effFadeIn);
    }
    if (effFadeOut > 0.005) {
      const fadeStart = now + dur - effFadeOut;
      clipGain.gain.setValueAtTime(baseLin, fadeStart);
      clipGain.gain.linearRampToValueAtTime(0.0001, now + dur);
    }

    // Ensure auditioned clip's track is temporarily audible even if muted
    const track = this.project.tracks.find((t) => t.id === clip.trackId);
    if (track) {
      trackNode.gain.gain.setTargetAtTime(track.volume, ctx.currentTime, 0.008);
    }

    src.connect(clipGain);
    clipGain.connect(trackNode.input);
    src.onended = () => {
      if (this.auditionSource === src) {
        this.auditionSource = null;
        if (this.project) this.syncProjectGraph(this.project);
      }
    };
    this.auditionSource = src;
    src.start(now, offset, dur);
    return true;
  }

  private clearActiveSources() {
    this.stopAudition();
    for (const src of this.activeSources) {
      try {
        src.stop();
        src.disconnect();
      } catch {
        // Already stopped
      }
    }
    this.activeSources = [];
    if (this.metronomeTimer !== null) {
      window.clearInterval(this.metronomeTimer);
      this.metronomeTimer = null;
    }
  }

  private scheduleClipsFrom(fromSec: number, leadTimeSec = 0.012): number {
    if (!this.ctx || !this.project) return 0;
    this.clearActiveSources();

    const now = this.ctx.currentTime + leadTimeSec;
    this.playbackOriginCtxTime = now;
    this.playbackOriginSec = fromSec;

    // Schedule track Volume & Pan automation curves from `fromSec`
    const anySolo = this.project.tracks.some((t) => t.solo);
    for (const track of this.project.tracks) {
      const node = this.trackNodes.get(track.id);
      if (!node) continue;
      const audible = !track.muted && (!anySolo || track.solo);
      const volAuto = track.automation?.volume;
      const panAuto = track.automation?.pan;
      if (volAuto && volAuto.length > 0) {
        scheduleParamAutomation(
          node.gain.gain,
          volAuto,
          now,
          fromSec,
          track.volume,
          audible ? 1 : 0
        );
      }
      if (panAuto && panAuto.length > 0) {
        scheduleParamAutomation(node.pan.pan, panAuto, now, fromSec, track.pan, 1);
      }
    }

    for (const clip of this.project.clips) {
      if (clip.compMuted) continue;
      const buffer = this.buffers.get(clip.bufferId);
      const trackNode = this.trackNodes.get(clip.trackId);
      if (!buffer || !trackNode) continue;

      const clipEnd = clip.startTime + clip.duration;
      if (clipEnd <= fromSec) continue;

      const src = this.ctx.createBufferSource();
      src.buffer = buffer;

      const clipGain = this.ctx.createGain();
      const baseLin = dbToLinear(clip.gainDb);

      let when = now;
      let offset = clip.trimStart;
      let playDur = clip.duration;

      if (fromSec > clip.startTime) {
        const into = fromSec - clip.startTime;
        offset += into;
        playDur -= into;
      } else {
        when = now + (clip.startTime - fromSec);
      }

      if (playDur <= 0.005 || offset >= buffer.duration) continue;
      playDur = Math.min(playDur, buffer.duration - offset);

      const effFadeIn = Math.min(Math.max(0, clip.fadeIn), clip.duration * 0.5);
      const effFadeOut = Math.min(Math.max(0, clip.fadeOut), Math.max(0, clip.duration - effFadeIn));

      clipGain.gain.setValueAtTime(baseLin, when);

      if (effFadeIn > 0.005 && fromSec <= clip.startTime + effFadeIn) {
        const fadeStart = clip.startTime;
        const relStart = Math.max(0, fromSec - fadeStart);
        const remFade = Math.max(0.005, effFadeIn - relStart);
        const startRatio = Math.max(0.0001, relStart / effFadeIn);
        clipGain.gain.setValueAtTime(baseLin * startRatio, when);
        clipGain.gain.linearRampToValueAtTime(baseLin, when + remFade);
      }

      if (effFadeOut > 0.005) {
        const fadeBeginAbs = clipEnd - effFadeOut;
        if (fadeBeginAbs > fromSec) {
          const relDelay = fadeBeginAbs - Math.max(fromSec, clip.startTime);
          clipGain.gain.setValueAtTime(baseLin, when + relDelay);
          clipGain.gain.linearRampToValueAtTime(0.0001, when + relDelay + effFadeOut);
        } else {
          const intoFade = fromSec - fadeBeginAbs;
          const remFade = Math.max(0.005, effFadeOut - intoFade);
          const ratio = Math.max(0.0001, 1 - intoFade / effFadeOut);
          clipGain.gain.setValueAtTime(baseLin * ratio, when);
          clipGain.gain.linearRampToValueAtTime(0.0001, when + remFade);
        }
      }

      src.connect(clipGain);
      clipGain.connect(trackNode.input);
      src.start(when, offset, playDur);
      this.activeSources.push(src);
    }

    this.startMetronomeScheduler(fromSec);
    return now;
  }

  private startMetronomeScheduler(fromSec: number) {
    if (!this.ctx || !this.project) return;
    const beatDur = 60 / Math.max(40, this.project.bpm || 120);
    this.nextMetroBeat = Math.ceil(fromSec / beatDur);

    this.metronomeTimer = window.setInterval(() => {
      if (!this.isPlayingFlag || !this.ctx || !this.project || !this.settings?.metronomeEnabled) {
        return;
      }
      const lookaheadSec = 0.14;
      const curTimeline =
        this.playbackOriginSec + (this.ctx.currentTime - this.playbackOriginCtxTime);
      const bDur = 60 / Math.max(40, this.project.bpm || 120);
      const beatsPerBar = this.project.timeSignature[0] || 4;

      while (this.nextMetroBeat * bDur < curTimeline + lookaheadSec) {
        const beatTime = this.nextMetroBeat * bDur;
        const when = this.playbackOriginCtxTime + (beatTime - this.playbackOriginSec);
        if (when >= this.ctx.currentTime - 0.01) {
          this.triggerClick(when, this.nextMetroBeat % beatsPerBar === 0);
        }
        this.nextMetroBeat++;
      }
    }, 35);
  }

  private triggerClick(when: number, isDownbeat: boolean) {
    if (!this.ctx || !this.masterGain) return;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(isDownbeat ? 1320 : 880, when);
    const vol = (this.settings?.metronomeVolume ?? 0.45) * (isDownbeat ? 0.35 : 0.2);
    g.gain.setValueAtTime(0.0001, when);
    g.gain.linearRampToValueAtTime(vol, when + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, when + 0.045);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(when);
    osc.stop(when + 0.055);
  }

  private restartPlaybackFrom(sec: number) {
    this.playheadSec = sec;
    this.scheduleClipsFrom(sec, 0.01);
    this.emit();
  }

  async play(fromSec?: number): Promise<void> {
    if (!this.project) return;
    await this.ensureContext();
    await this.ensureClipBuffersLoaded(this.project);
    this.syncProjectGraph(this.project);

    const startAt = typeof fromSec === 'number' ? Math.max(0, fromSec) : this.playheadSec;
    this.playheadSec = startAt;
    this.isPlayingFlag = true;
    this.scheduleClipsFrom(startAt, 0.012);
    this.emit();
  }

  pause(): void {
    if (this.isPlayingFlag) {
      this.playheadSec = this.getPlayhead();
    }
    this.isPlayingFlag = false;
    this.clearActiveSources();
    this.emit();
  }

  private cancelCountIn(): void {
    this.countInCancelToken++;
    if (this.countInTimer !== null) {
      window.clearTimeout(this.countInTimer);
      this.countInTimer = null;
    }
    if (this.isCountingInFlag) {
      this.isCountingInFlag = false;
      this.emit();
    }
  }

  stop(): void {
    this.cancelCountIn();
    if (this.isRecordingFlag) {
      void this.stopRecording();
    }
    this.isPlayingFlag = false;
    this.clearActiveSources();
    this.playheadSec = 0;
    this.emit();
  }

  seek(timeSec: number): void {
    const clamped = Math.max(0, timeSec);
    this.playheadSec = clamped;
    if (this.isPlayingFlag && !this.isRecordingFlag) {
      this.scheduleClipsFrom(clamped, 0.01);
    }
    this.emit();
  }

  async startRecording(targetTrackId?: string): Promise<void> {
    if (!this.project || this.isRecordingFlag || this.isCountingInFlag) return;
    this.stopAudition();
    const ctx = await this.ensureContext();

    if (!this.isMicActive()) {
      const ok = await this.connectMicrophone(this.settings || undefined);
      if (!ok) return;
    }

    await this.ensureClipBuffersLoaded(this.project);
    this.syncProjectGraph(this.project);

    const targetTrack = this.getTargetVocalTrack(targetTrackId);
    const countInBars = Math.max(0, Math.min(2, Math.round(this.settings?.countInBars ?? 0)));

    if (countInBars > 0 && this.project) {
      const token = ++this.countInCancelToken;
      const beatsPerBar = this.project.timeSignature[0] || 4;
      const totalBeats = countInBars * beatsPerBar;
      const beatDur = 60 / Math.max(40, this.project.bpm || 120);
      const countStart = ctx.currentTime + 0.04;
      for (let b = 0; b < totalBeats; b++) {
        this.triggerClick(countStart + b * beatDur, b % beatsPerBar === 0);
      }
      this.isCountingInFlag = true;
      this.emit();
      await new Promise<void>((resolve) => {
        this.countInTimer = window.setTimeout(() => {
          this.countInTimer = null;
          resolve();
        }, Math.round(totalBeats * beatDur * 1000));
      });
      if (token !== this.countInCancelToken || !this.project) {
        return;
      }
      this.isCountingInFlag = false;
    }

    this.recordTargetTrackId = targetTrack.id;
    this.recordDryFlag = this.settings?.recordDry ?? true;
    this.recordedChunks = [];
    this.recordStartTimelineSec = this.getPlayhead();
    this.isRecordingFlag = true;
    this.applyMonitorRouting();

    // Schedule playback 16ms ahead so recorder AudioWorklet receives exact targetStartCtxTime first
    this.isPlayingFlag = true;
    const exactStartCtxTime = this.scheduleClipsFrom(this.recordStartTimelineSec, 0.016);
    this.recordTargetStartCtxTime = exactStartCtxTime;

    if (this.recorderNode) {
      this.recorderNode.port.postMessage({
        type: 'start',
        targetStartCtxTime: exactStartCtxTime,
      });
    }
    this.emit();
  }

  stopRecording(): Promise<AudioClip | null> {
    if (this.isCountingInFlag) {
      this.cancelCountIn();
      return Promise.resolve(null);
    }
    if (!this.isRecordingFlag) return Promise.resolve(null);

    return new Promise((resolve) => {
      this.stopResolve = resolve;
      this.isPlayingFlag = false;
      this.playheadSec = this.getPlayhead();
      this.clearActiveSources();

      if (this.recorderNode) {
        this.recorderNode.port.postMessage({ type: 'stop' });
        window.setTimeout(() => {
          if (this.stopResolve) {
            void this.finalizeRecording();
          }
        }, 350);
      } else {
        void this.finalizeRecording();
      }
    });
  }

  private async finalizeRecording(actualStartCtxTime?: number) {
    const resolve = this.stopResolve;
    this.stopResolve = null;
    this.isRecordingFlag = false;
    this.applyMonitorRouting();

    const chunks = this.recordedChunks;
    this.recordedChunks = [];

    if (!chunks.length || !this.ctx) {
      this.emit();
      resolve?.(null);
      return;
    }

    let totalLen = 0;
    for (const c of chunks) totalLen += c.length;
    if (totalLen < 256) {
      this.emit();
      resolve?.(null);
      return;
    }

    const sr = this.ctx.sampleRate;
    const mono = new Float32Array(totalLen);
    let offset = 0;
    for (const c of chunks) {
      mono.set(c, offset);
      offset += c.length;
    }

    this.lastRecordSampleCount = totalLen;
    this.lastRecordDurationSec = totalLen / sr;

    const audioBuffer = this.ctx.createBuffer(1, totalLen, sr);
    audioBuffer.copyToChannel(mono, 0);

    const bufferId = makeId('rec');
    this.buffers.set(bufferId, audioBuffer);
    await saveAudioBufferToDb(bufferId, audioBuffer);

    // Align clip accurately using actual worklet start sample vs playback origin + manual offset
    const syncDeltaSec =
      typeof actualStartCtxTime === 'number' && this.recordTargetStartCtxTime > 0
        ? actualStartCtxTime - this.recordTargetStartCtxTime
        : 0;
    const manualOffsetSec = (this.settings?.inputOffsetMs ?? 0) / 1000;
    const adjustedStart = Math.max(
      0,
      this.recordStartTimelineSec + syncDeltaSec - manualOffsetSec
    );
    const existingNums = (this.project?.clips || [])
      .filter((c) => c.trackId === this.recordTargetTrackId)
      .map((c) => {
        const m = /^Vocal Take (\d+)$/i.exec(c.name.trim());
        return m ? parseInt(m[1], 10) : 0;
      });
    const takeCount = existingNums.length > 0 ? Math.max(...existingNums) + 1 : 1;

    const clip: AudioClip = {
      id: makeId('clip'),
      trackId: this.recordTargetTrackId,
      name: `Vocal Take ${takeCount}`,
      startTime: adjustedStart,
      trimStart: 0,
      duration: audioBuffer.duration,
      sourceDuration: audioBuffer.duration,
      gainDb: 0,
      fadeIn: 0.015,
      fadeOut: 0.025,
      bufferId,
      peaks: computePeaks(audioBuffer, 720),
      recordedDry: this.recordDryFlag,
    };

    this.emit();
    resolve?.(clip);
  }

  private async renderMixdownBuffer(
    options: ExportOptions,
    onlyTrackId?: string,
    forceFx?: boolean,
    onProgress?: (p: number) => void
  ): Promise<AudioBuffer> {
    if (!this.project) {
      throw new Error('No active project to export.');
    }
    await this.ensureClipBuffersLoaded(this.project);
    onProgress?.(0.08);

    const sr = options.sampleRate;
    const includeTail = options.includeTail ?? true;
    const anySolo = this.project.tracks.some((t) => t.solo);
    const audibleTracks = onlyTrackId
      ? this.project.tracks.filter((t) => t.id === onlyTrackId)
      : this.project.tracks.filter((t) => {
          if (t.muted || (anySolo && !t.solo)) return false;
          if (options.stemFilter === 'dry' || options.stemFilter === 'wet') {
            return t.type === 'vocal';
          }
          return true;
        });

    let rangeStart = 0;
    let rangeEnd = 10;
    if (options.rangeMode === 'loop' && this.project.loop.end > this.project.loop.start + 0.1) {
      rangeStart = this.project.loop.start;
      rangeEnd = this.project.loop.end;
    } else {
      let maxEnd = 0;
      let maxFxTail = 0.5;
      for (const c of this.project.clips) {
        const trk = audibleTracks.find((t) => t.id === c.trackId);
        if (trk) {
          maxEnd = Math.max(maxEnd, c.startTime + c.duration);
          const fxOn = forceFx !== undefined ? forceFx : trk.fxEnabled;
          if (includeTail && trk.type === 'vocal' && fxOn) {
            const rev = trk.vocalChain.reverb;
            const del = trk.vocalChain.delay;
            if (rev.enabled && rev.mix > 0.1) {
              maxFxTail = Math.max(maxFxTail, rev.decaySec + rev.preDelayMs / 1000 + 0.25);
            }
            if (del.enabled && del.mix > 0.1) {
              const dSec = Math.max(0.04, Math.min(1.5, delayDivisionToSeconds(del.division, this.project.bpm)));
              const fb = Math.max(0.05, Math.min(0.78, del.feedback / 100));
              const echoes = Math.min(12, Math.ceil(Math.log(0.01) / Math.log(fb)));
              maxFxTail = Math.max(maxFxTail, Math.min(5.0, dSec * echoes));
            }
          }
        }
      }
      const tailSec = includeTail ? Math.max(0.5, Math.min(6.0, maxFxTail)) : 0.1;
      rangeEnd = Math.max(2, maxEnd + tailSec);
    }

    const totalFrames = Math.ceil((rangeEnd - rangeStart) * sr);
    const numChannels = options.channels === 'mono' ? 1 : 2;
    const offline = new OfflineAudioContext(numChannels, totalFrames, sr);

    const masterGain = offline.createGain();
    masterGain.gain.value = onlyTrackId ? 1.0 : this.project.masterVolume;

    const limOn = this.project.masterLimiterEnabled !== false;
    if (limOn) {
      const limiter = offline.createDynamicsCompressor();
      limiter.threshold.value = Math.max(-6, Math.min(-0.1, this.project.masterLimiterCeilingDb ?? -0.8));
      limiter.knee.value = 2.5;
      limiter.ratio.value = 20;
      limiter.attack.value = 0.002;
      limiter.release.value = 0.08;
      masterGain.connect(limiter);
      limiter.connect(offline.destination);
    } else {
      masterGain.connect(offline.destination);
    }

    // Offline Vocal Bus (only applied on full mixdown, bypassed on isolated stems)
    const vBus = resolveVocalBus(this.project);
    let vocalBusDest: AudioNode = masterGain;
    if (!onlyTrackId) {
      const vBusGain = offline.createGain();
      vBusGain.gain.value = vBus.muted ? 0 : vBus.volume;
      if (vBus.compEnabled) {
        const vBusComp = offline.createDynamicsCompressor();
        vBusComp.threshold.value = vBus.compThresholdDb;
        vBusComp.knee.value = 6;
        vBusComp.ratio.value = Math.max(1, vBus.compRatio);
        vBusComp.attack.value = 0.015;
        vBusComp.release.value = 0.16;
        vBusGain.connect(vBusComp);
        vBusComp.connect(masterGain);
      } else {
        vBusGain.connect(masterGain);
      }
      vocalBusDest = vBusGain;
    }

    let processedClips = 0;
    const totalClips = Math.max(
      1,
      this.project.clips.filter((c) => !c.compMuted && audibleTracks.some((t) => t.id === c.trackId)).length
    );

    for (const track of audibleTracks) {
      const trackGain = offline.createGain();
      trackGain.gain.value = track.volume;
      const trackPan = offline.createStereoPanner();
      trackPan.pan.value = track.pan;
      if (track.automation?.volume?.length) {
        scheduleParamAutomation(trackGain.gain, track.automation.volume, 0, rangeStart, track.volume, 1);
      }
      if (track.automation?.pan?.length) {
        scheduleParamAutomation(trackPan.pan, track.automation.pan, 0, rangeStart, track.pan, 1);
      }
      const busGroup = track.busGroup ?? (track.type === 'vocal' ? 'vocals' : 'master');
      trackGain.connect(trackPan);
      trackPan.connect(busGroup === 'vocals' ? vocalBusDest : masterGain);

      let trackInput: AudioNode = trackGain;
      const effFxEnabled =
        forceFx !== undefined
          ? forceFx
          : options.stemFilter === 'dry'
            ? false
            : options.stemFilter === 'wet'
              ? true
              : track.fxEnabled;
      const useFx = track.type === 'vocal' && effFxEnabled;

      if (useFx) {
        const vc = track.vocalChain;
        const gateCfg = resolveGateParams(vc);
        const deCfg = resolveDeEsserParams(vc);
        const offlineHasPreDsp =
          vc.pitch.enabled || vc.saturation.enabled || gateCfg.enabled || deCfg.enabled;
        const hpf = offline.createBiquadFilter();
        hpf.type = 'highpass';
        hpf.Q.value = 0.707;
        hpf.frequency.value = vc.eq.enabled ? Math.max(20, vc.eq.highPassHz) : 20;

        const eqLow = offline.createBiquadFilter();
        eqLow.type = 'lowshelf';
        eqLow.frequency.value = 160;
        eqLow.gain.value = vc.eq.enabled ? vc.eq.lowGainDb : 0;

        const eqMid = offline.createBiquadFilter();
        eqMid.type = 'peaking';
        eqMid.frequency.value = 340;
        eqMid.Q.value = 1.2;
        eqMid.gain.value = vc.eq.enabled ? vc.eq.midGainDb : 0;

        const eqPres = offline.createBiquadFilter();
        eqPres.type = 'peaking';
        eqPres.frequency.value = 3200;
        eqPres.Q.value = 0.95;
        eqPres.gain.value = vc.eq.enabled ? vc.eq.presenceGainDb : 0;

        const eqAir = offline.createBiquadFilter();
        eqAir.type = 'highshelf';
        eqAir.frequency.value = 10000;
        eqAir.gain.value = vc.eq.enabled ? vc.eq.airGainDb : 0;

        const postEq = offline.createGain();

        if (offlineHasPreDsp) {
          // HPF, Gate, Pitch, Saturation & De-Esser ran inside processBufferOfflineVocalDsp (matches live order)
          trackInput = eqLow;
        } else {
          hpf.connect(eqLow);
          trackInput = hpf;
        }
        eqLow.connect(eqMid);
        eqMid.connect(eqPres);
        eqPres.connect(eqAir);

        if (vc.compressor.enabled) {
          const comp = offline.createDynamicsCompressor();
          comp.threshold.value = vc.compressor.thresholdDb;
          comp.ratio.value = Math.max(1, vc.compressor.ratio);
          comp.attack.value = Math.max(0.001, vc.compressor.attackMs / 1000);
          comp.release.value = Math.max(0.02, vc.compressor.releaseMs / 1000);
          comp.knee.value = vc.compressor.kneeDb;
          const makeup = offline.createGain();
          makeup.gain.value = Math.pow(10, vc.compressor.makeupDb / 20);
          eqAir.connect(comp);
          comp.connect(makeup);
          makeup.connect(postEq);
        } else {
          eqAir.connect(postEq);
        }

        postEq.connect(trackGain);

        if (vc.reverb.enabled && vc.reverb.mix > 0) {
          const revHpf = offline.createBiquadFilter();
          revHpf.type = 'highpass';
          revHpf.frequency.value = 180;
          revHpf.Q.value = 0.7;
          const conv = offline.createConvolver();
          conv.buffer = createReverbImpulse(
            offline,
            vc.reverb.decaySec,
            vc.reverb.preDelayMs,
            vc.reverb.damping
          );
          const revWet = offline.createGain();
          revWet.gain.value = (vc.reverb.mix / 100) * 0.9;
          postEq.connect(revHpf);
          revHpf.connect(conv);
          conv.connect(revWet);
          revWet.connect(trackGain);
        }

        if (vc.delay.enabled && vc.delay.mix > 0) {
          const delaySec = Math.max(
            0.04,
            Math.min(1.5, delayDivisionToSeconds(vc.delay.division, this.project.bpm))
          );
          const delHpf = offline.createBiquadFilter();
          delHpf.type = 'highpass';
          delHpf.frequency.value = 200;
          delHpf.Q.value = 0.7;
          const dL = offline.createDelay(2.0);
          const dR = offline.createDelay(2.0);
          dL.delayTime.value = delaySec;
          dR.delayTime.value = vc.delay.pingPong ? delaySec * 0.5 : delaySec;
          const fbVal = Math.min(0.78, vc.delay.feedback / 100);
          const fbL = offline.createGain();
          const fbR = offline.createGain();
          fbL.gain.value = fbVal;
          fbR.gain.value = fbVal;
          const fL = offline.createBiquadFilter();
          const fR = offline.createBiquadFilter();
          const tone = 1200 + (vc.delay.tone / 100) * 7000;
          fL.frequency.value = tone;
          fR.frequency.value = tone;
          const merger = offline.createChannelMerger(2);
          const wet = offline.createGain();
          wet.gain.value = (vc.delay.mix / 100) * 0.85;

          postEq.connect(delHpf);
          delHpf.connect(dL);
          dL.connect(fL);
          dR.connect(fR);
          if (vc.delay.pingPong) {
            fL.connect(fbL);
            fbL.connect(dR);
            fR.connect(fbR);
            fbR.connect(dL);
          } else {
            // Parallel L/R mono echoes with zero cross-feed
            delHpf.connect(dR);
            fL.connect(fbL);
            fbL.connect(dL);
            fR.connect(fbR);
            fbR.connect(dR);
          }
          fL.connect(merger, 0, 0);
          fR.connect(merger, 0, 1);
          merger.connect(wet);
          wet.connect(trackGain);
        }
      }

      const trackClips = this.project.clips.filter(
        (c) => c.trackId === track.id && !c.compMuted
      );
      for (const clip of trackClips) {
        const rawBuf = this.buffers.get(clip.bufferId);
        if (!rawBuf) continue;

        const clipEnd = clip.startTime + clip.duration;
        if (clipEnd <= rangeStart || clip.startTime >= rangeEnd) continue;

        let when = Math.max(0, clip.startTime - rangeStart);
        let offset = clip.trimStart;
        let dur = clip.duration;
        if (clip.startTime < rangeStart) {
          const cut = rangeStart - clip.startTime;
          offset += cut;
          dur -= cut;
        }
        dur = Math.min(dur, rangeEnd - (rangeStart + when), rawBuf.duration - offset);
        if (dur <= 0.005) continue;

        let bufToUse = rawBuf;
        let bufStartOffset = offset;
        const vcGate = resolveGateParams(track.vocalChain);
        const vcDeEsser = resolveDeEsserParams(track.vocalChain);
        if (
          useFx &&
          (track.vocalChain.pitch.enabled ||
            track.vocalChain.saturation.enabled ||
            vcGate.enabled ||
            vcDeEsser.enabled)
        ) {
          // Process only the active trimmed slice (+ pre-roll so YIN & HPF settle cleanly)
          const rawSr = rawBuf.sampleRate;
          const preRollSamples = Math.min(Math.floor(offset * rawSr), Math.floor(0.14 * rawSr));
          const startSample = Math.max(0, Math.floor(offset * rawSr) - preRollSamples);
          const endSample = Math.min(
            rawBuf.length,
            Math.ceil((offset + dur + 0.02) * rawSr)
          );
          const sliceLen = Math.max(1, endSample - startSample);
          const monoSlice = new Float32Array(sliceLen);
          const c0 = rawBuf.getChannelData(0);
          if (rawBuf.numberOfChannels > 1) {
            const c1 = rawBuf.getChannelData(1);
            for (let i = 0; i < sliceLen; i++) {
              monoSlice[i] = 0.5 * (c0[startSample + i] + c1[startSample + i]);
            }
          } else {
            monoSlice.set(c0.subarray(startSample, endSample));
          }
          const processed = processBufferOfflineVocalDsp(
            monoSlice,
            rawSr,
            track.vocalChain
          );
          const processedBuf = offline.createBuffer(1, processed.length, rawSr);
          processedBuf.copyToChannel(processed as Float32Array<ArrayBuffer>, 0);
          bufToUse = processedBuf;
          bufStartOffset = Math.max(0, offset - startSample / rawSr);
        }

        const src = offline.createBufferSource();
        src.buffer = bufToUse;

        const g = offline.createGain();
        const lin = dbToLinear(clip.gainDb);

        const effFadeIn = Math.min(Math.max(0, clip.fadeIn), clip.duration * 0.5);
        const effFadeOut = Math.min(Math.max(0, clip.fadeOut), Math.max(0, clip.duration - effFadeIn));

        g.gain.setValueAtTime(lin, when);
        const playAbsStart = rangeStart + when;
        const playAbsEnd = playAbsStart + dur;

        if (effFadeIn > 0.005 && playAbsStart < clip.startTime + effFadeIn) {
          const intoFadeIn = Math.max(0, playAbsStart - clip.startTime);
          const remFadeIn = Math.min(dur, effFadeIn - intoFadeIn);
          const startGain = Math.max(0.0001, lin * (intoFadeIn / effFadeIn));
          const endGain = Math.max(0.0001, lin * Math.min(1, (intoFadeIn + remFadeIn) / effFadeIn));
          g.gain.setValueAtTime(startGain, when);
          g.gain.linearRampToValueAtTime(endGain, when + Math.max(0.002, remFadeIn));
        }

        if (effFadeOut > 0.005 && playAbsEnd > clipEnd - effFadeOut) {
          const fadeOutBeginAbs = clipEnd - effFadeOut;
          if (fadeOutBeginAbs >= playAbsStart) {
            const relDelay = fadeOutBeginAbs - playAbsStart;
            const visibleFadeDur = Math.max(0.002, playAbsEnd - fadeOutBeginAbs);
            const endRatio = Math.max(0, Math.min(1, (clipEnd - playAbsEnd) / effFadeOut));
            g.gain.setValueAtTime(lin, when + relDelay);
            g.gain.linearRampToValueAtTime(Math.max(0.0001, lin * endRatio), when + relDelay + visibleFadeDur);
          } else {
            const intoFadeOut = playAbsStart - fadeOutBeginAbs;
            const startRatio = Math.max(0, Math.min(1, 1 - intoFadeOut / effFadeOut));
            const endRatio = Math.max(0, Math.min(1, (clipEnd - playAbsEnd) / effFadeOut));
            g.gain.setValueAtTime(Math.max(0.0001, lin * startRatio), when);
            g.gain.linearRampToValueAtTime(Math.max(0.0001, lin * endRatio), when + dur);
          }
        }

        src.connect(g);
        g.connect(trackInput);
        src.start(when, bufStartOffset, dur);

        processedClips++;
        onProgress?.(0.1 + 0.55 * (processedClips / totalClips));
      }
    }

    onProgress?.(0.72);
    const rendered = await offline.startRendering();
    onProgress?.(0.88);

    if (options.normalize) {
      normalizeAudioBuffer(rendered, -1.0);
    } else {
      let maxPeak = 0;
      for (let ch = 0; ch < rendered.numberOfChannels; ch++) {
        const d = rendered.getChannelData(ch);
        for (let i = 0; i < d.length; i++) {
          const a = Math.abs(d[i]);
          if (a > maxPeak) maxPeak = a;
        }
      }
      if (maxPeak > 0.99) {
        normalizeAudioBuffer(rendered, -0.3);
      }
    }
    return rendered;
  }

  async exportWav(options: ExportOptions, onProgress?: (p: number) => void): Promise<Blob> {
    const rendered = await this.renderMixdownBuffer(options, undefined, undefined, onProgress);
    const wavBlob = encodeWav(rendered, options.bitDepth, Boolean(options.dither));
    onProgress?.(1.0);
    return wavBlob;
  }

  async exportStemsZip(options: ExportOptions, onProgress?: (p: number) => void): Promise<Blob> {
    if (!this.project) {
      throw new Error('No active project to export.');
    }
    const targetTracks = this.project.tracks.filter((t) => {
      if (options.stemFilter === 'dry' || options.stemFilter === 'wet') {
        return t.type === 'vocal';
      }
      return this.project!.clips.some((c) => c.trackId === t.id);
    });
    if (targetTracks.length === 0) {
      throw new Error('No tracks with audio clips to export as stems.');
    }

    const zipEntries: Record<string, Uint8Array> = {};
    for (let i = 0; i < targetTracks.length; i++) {
      const trk = targetTracks[i];
      const forceFx =
        options.stemFilter === 'dry'
          ? false
          : options.stemFilter === 'wet'
            ? true
            : undefined;
      const buf = await this.renderMixdownBuffer(options, trk.id, forceFx, (p) => {
        onProgress?.((i + p) / targetTracks.length);
      });
      const wavBlob = encodeWav(buf, options.bitDepth, Boolean(options.dither));
      const bytes = new Uint8Array(await wavBlob.arrayBuffer());
      const safeTrack = trk.name.replace(/[^a-z0-9-_]+/gi, '_').toLowerCase() || `track_${i + 1}`;
      const suffix =
        options.stemFilter === 'dry'
          ? '_dry'
          : options.stemFilter === 'wet'
            ? '_wet'
            : '';
      zipEntries[`${String(i + 1).padStart(2, '0')}_${safeTrack}${suffix}.wav`] = bytes;
    }

    const zipped = zipSync(zipEntries, { level: 0 });
    onProgress?.(1.0);
    return new Blob([zipped as Uint8Array<ArrayBuffer>], { type: 'application/zip' });
  }
}

export const audioEngine = new WebAudioDawEngine();
