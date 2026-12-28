import { MonitorMode, VocalChainParams } from '../types/daw';
import { delayDivisionToSeconds, getScaleMask } from './musicTheory';
import { resolveDeEsserParams, resolveGateParams } from './presets';

export interface NativeDeviceSnapshot {
  currentDeviceType: string;
  deviceTypes: string[];
  inputs: string[];
  outputs: string[];
  sampleRates: number[];
  bufferSizes: number[];
  sampleRate: number;
  bufferSize: number;
  inputDevice: string;
  outputDevice: string;
}

export interface NativeTelemetry {
  deviceType: string;
  deviceName: string;
  sampleRate: number;
  bufferSize: number;
  inputLatencySamples: number;
  outputLatencySamples: number;
  cpuLoadPercent: number;
  xruns: number;
  inputPeak: number;
  masterPeak: number;
  detectedHz: number;
  targetHz: number;
  centsOff: number;
  voiced: boolean;
  recording: boolean;
  lastRecordingPath: string;
}

export interface NativeEngineState {
  status: 'disconnected' | 'connecting' | 'connected' | 'error';
  url: string;
  error: string | null;
  devices: NativeDeviceSnapshot | null;
  telemetry: NativeTelemetry | null;
}

const DEFAULT_URL = 'ws://127.0.0.1:9420';

/**
 * Localhost WebSocket IPC client connecting Cadence Studio to the native
 * Windows JUCE C++ engine (WASAPI Exclusive / ASIO) running on 127.0.0.1:9420.
 * Zero cloud traffic, zero fake simulation when the local binary isn't running.
 */
class NativeEngineClient {
  private ws: WebSocket | null = null;
  private state: NativeEngineState = {
    status: 'disconnected',
    url: DEFAULT_URL,
    error: null,
    devices: null,
    telemetry: null,
  };
  private listeners = new Set<() => void>();

  onStateChange(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private emit() {
    this.listeners.forEach((cb) => cb());
  }

  getState(): NativeEngineState {
    return this.state;
  }

  isConnected(): boolean {
    return this.state.status === 'connected' && this.ws?.readyState === WebSocket.OPEN;
  }

  connect(url = DEFAULT_URL): Promise<boolean> {
    this.disconnect();
    this.state = { ...this.state, status: 'connecting', url, error: null };
    this.emit();

    return new Promise((resolve) => {
      let settled = false;
      try {
        const ws = new WebSocket(url);
        this.ws = ws;

        const timeout = window.setTimeout(() => {
          if (!settled && ws.readyState !== WebSocket.OPEN) {
            settled = true;
            ws.close();
            this.state = {
              status: 'error',
              url,
              error:
                'No local CadenceEngine.exe responded on ws://127.0.0.1:9420. Build and run native-engine/ first (see native-engine/BUILD_WINDOWS.md).',
              devices: null,
              telemetry: null,
            };
            this.emit();
            resolve(false);
          }
        }, 2500);

        ws.onopen = () => {
          window.clearTimeout(timeout);
          settled = true;
          this.state = { ...this.state, status: 'connected', error: null };
          this.emit();
          this.send({ cmd: 'getDevices' });
          resolve(true);
        };

        ws.onmessage = (ev) => {
          try {
            const msg = JSON.parse(String(ev.data));
            if (msg.type === 'devices') {
              this.state = {
                ...this.state,
                devices: {
                  currentDeviceType: msg.currentDeviceType || '',
                  deviceTypes: Array.isArray(msg.deviceTypes) ? msg.deviceTypes : [],
                  inputs: Array.isArray(msg.inputs) ? msg.inputs : [],
                  outputs: Array.isArray(msg.outputs) ? msg.outputs : [],
                  sampleRates: Array.isArray(msg.sampleRates) ? msg.sampleRates : [],
                  bufferSizes: Array.isArray(msg.bufferSizes) ? msg.bufferSizes : [],
                  sampleRate: Number(msg.sampleRate) || 48000,
                  bufferSize: Number(msg.bufferSize) || 128,
                  inputDevice: msg.inputDevice || '',
                  outputDevice: msg.outputDevice || '',
                },
              };
              this.emit();
            } else if (msg.type === 'telemetry') {
              this.state = {
                ...this.state,
                telemetry: {
                  deviceType: msg.deviceType || '',
                  deviceName: msg.deviceName || '',
                  sampleRate: Number(msg.sampleRate) || 48000,
                  bufferSize: Number(msg.bufferSize) || 128,
                  inputLatencySamples: Number(msg.inputLatencySamples) || 0,
                  outputLatencySamples: Number(msg.outputLatencySamples) || 0,
                  cpuLoadPercent: Number(msg.cpuLoadPercent) || 0,
                  xruns: Number(msg.xruns) || 0,
                  inputPeak: Number(msg.inputPeak) || 0,
                  masterPeak: Number(msg.masterPeak) || 0,
                  detectedHz: Number(msg.detectedHz) || 0,
                  targetHz: Number(msg.targetHz) || 0,
                  centsOff: Number(msg.centsOff) || 0,
                  voiced: Boolean(msg.voiced),
                  recording: Boolean(msg.recording),
                  lastRecordingPath: String(msg.lastRecordingPath || ''),
                },
              };
              this.emit();
            }
          } catch {
            // Ignore malformed JSON packet
          }
        };

        ws.onerror = () => {
          window.clearTimeout(timeout);
          if (!settled) {
            settled = true;
            this.state = {
              status: 'error',
              url,
              error:
                'Could not connect to ws://127.0.0.1:9420. Start CadenceEngine.exe locally on Windows, then retry.',
              devices: null,
              telemetry: null,
            };
            this.emit();
            resolve(false);
          }
        };

        ws.onclose = () => {
          this.ws = null;
          if (this.state.status === 'connected') {
            this.state = {
              ...this.state,
              status: 'disconnected',
              devices: null,
              telemetry: null,
            };
            this.emit();
          }
        };
      } catch (err) {
        if (!settled) {
          settled = true;
          this.state = {
            status: 'error',
            url,
            error: err instanceof Error ? err.message : 'WebSocket unavailable.',
            devices: null,
            telemetry: null,
          };
          this.emit();
          resolve(false);
        }
      }
    });
  }

  disconnect() {
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // Ignore close errors
      }
      this.ws = null;
    }
    this.state = {
      ...this.state,
      status: 'disconnected',
      error: null,
      devices: null,
      telemetry: null,
    };
    this.emit();
  }

  private send(payload: Record<string, unknown>) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
    }
  }

  refreshDevices() {
    this.send({ cmd: 'getDevices' });
  }

  setDriver(config: {
    deviceType?: string;
    inputDevice?: string;
    outputDevice?: string;
    sampleRate?: number;
    bufferSize?: number;
  }) {
    this.send({ cmd: 'setDriver', ...config });
  }

  setMonitor(mode: MonitorMode, gain: number, masterGain: number) {
    this.send({ cmd: 'setMonitor', mode, gain, masterGain });
  }

  syncVocalChain(params: VocalChainParams, fxEnabled: boolean, bpm: number) {
    this.send({
      cmd: 'setVocalChain',
      fxEnabled,
      bpm,
      pitch: {
        ...params.pitch,
        scaleMask: getScaleMask(params.pitch.key, params.pitch.scale),
      },
      gate: resolveGateParams(params),
      deEsser: resolveDeEsserParams(params),
      saturation: params.saturation,
      eq: params.eq,
      compressor: params.compressor,
      reverb: params.reverb,
      delay: {
        ...params.delay,
        timeSec: Math.max(0.04, Math.min(1.5, delayDivisionToSeconds(params.delay.division, bpm))),
      },
    });
  }

  startRecording() {
    this.send({ cmd: 'recordStart' });
  }

  stopRecording() {
    this.send({ cmd: 'recordStop' });
  }

  resetStats() {
    this.send({ cmd: 'resetStats' });
  }
}

export const nativeEngineClient = new NativeEngineClient();
