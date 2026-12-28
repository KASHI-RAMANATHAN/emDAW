import { PitchTelemetry, VocalChainParams } from '../types/daw';
import { createReverbImpulse } from './dspAlgorithms';
import { delayDivisionToSeconds, getScaleMask } from './musicTheory';
import { resolveDeEsserParams, resolveGateParams } from './presets';

/**
 * Encapsulates the real-time vocal processing chain for a single vocal track or live monitor bus:
 * Input -> HPF -> Noise Gate (Worklet) -> Pitch Corrector (Worklet, mono)
 *       -> Tube Saturation (Worklet, mono) -> De-Esser (Worklet, mono)
 *       -> Low Shelf / Mid Bell / Presence Bell / Air Shelf EQ
 *       -> Dynamics Compressor (+ Makeup Gain)
 *       -> Parallel Reverb Send (lazy ConvolverNode) + Parallel Stereo Tempo-Synced Delay
 *       -> Output
 *
 * Optimization audit improvements:
 * - Physically disconnects the FX input branch from `this.input` when `fxEnabled === false`,
 *   preventing Chromium from ticking AudioWorklets, Compressor, and ConvolverNode when bypassed.
 * - Uses `outputChannelCount: [1]` on mono-input pitch & saturation worklets (avoids duplicate L/R DSP).
 * - Lazily builds the stereo ConvolverNode impulse response only when reverb is actually enabled.
 * - Caches scale signature so `postMessage({ type: 'setScale' })` only fires on actual Key/Scale changes.
 */
export class VocalChainGraph {
  readonly input: GainNode;
  readonly output: GainNode;

  private ctx: AudioContext;
  private hpf: BiquadFilterNode;
  private gateNode: AudioWorkletNode | null = null;
  private pitchNode: AudioWorkletNode | null = null;
  private satNode: AudioWorkletNode | null = null;
  private deEsserNode: AudioWorkletNode | null = null;

  private eqLow: BiquadFilterNode;
  private eqMid: BiquadFilterNode;
  private eqPresence: BiquadFilterNode;
  private eqAir: BiquadFilterNode;

  private compressor: DynamicsCompressorNode;
  private compMakeup: GainNode;
  private compDry: GainNode;
  private compWet: GainNode;
  private compSum: GainNode;

  private reverbPreGain: GainNode;
  private reverbHpf: BiquadFilterNode;
  private reverbConvolver: ConvolverNode;
  private reverbWet: GainNode;
  private lastReverbSignature = '';

  private delayPreGain: GainNode;
  private delayHpf: BiquadFilterNode;
  private delayInR: GainNode;
  private delayL: DelayNode;
  private delayR: DelayNode;
  private delayFbSelfL: GainNode;
  private delayFbSelfR: GainNode;
  private delayFbCrossL: GainNode;
  private delayFbCrossR: GainNode;
  private delayFilterL: BiquadFilterNode;
  private delayFilterR: BiquadFilterNode;
  private delayMerger: ChannelMergerNode;
  private delayWet: GainNode;

  private dryThru: GainNode;
  private wetBus: GainNode;

  private currentBpm = 120;
  private currentParams: VocalChainParams;
  private lastScaleSignature = '';
  private lastParamSignature = '';
  private fxConnected = false;
  private reverbConnected = false;
  private delayConnected = false;
  private lastAlgoDelayMs = 0;
  private lastDroppedQuanta = 0;
  private onTelemetry?: (t: PitchTelemetry) => void;
  private onDropoutUpdate?: (dropped: number) => void;

  constructor(
    ctx: AudioContext,
    initialParams: VocalChainParams,
    workletLoaded: boolean,
    onTelemetry?: (t: PitchTelemetry) => void,
    monoInput = true,
    onDropoutUpdate?: (dropped: number) => void
  ) {
    this.ctx = ctx;
    this.currentParams = initialParams;
    this.onTelemetry = onTelemetry;
    this.onDropoutUpdate = onDropoutUpdate;

    this.input = ctx.createGain();
    this.output = ctx.createGain();
    this.dryThru = ctx.createGain();
    this.wetBus = ctx.createGain();

    // High-pass filter cuts mic desk rumble / plosives
    this.hpf = ctx.createBiquadFilter();
    this.hpf.type = 'highpass';
    this.hpf.Q.value = 0.707;

    // 4-band musical vocal EQ
    this.eqLow = ctx.createBiquadFilter();
    this.eqLow.type = 'lowshelf';
    this.eqLow.frequency.value = 160;

    this.eqMid = ctx.createBiquadFilter();
    this.eqMid.type = 'peaking';
    this.eqMid.frequency.value = 340;
    this.eqMid.Q.value = 1.2;

    this.eqPresence = ctx.createBiquadFilter();
    this.eqPresence.type = 'peaking';
    this.eqPresence.frequency.value = 3200;
    this.eqPresence.Q.value = 0.95;

    this.eqAir = ctx.createBiquadFilter();
    this.eqAir.type = 'highshelf';
    this.eqAir.frequency.value = 10000;

    // Controlled vocal compressor with parallel dry/wet bypass
    this.compressor = ctx.createDynamicsCompressor();
    this.compMakeup = ctx.createGain();
    this.compDry = ctx.createGain();
    this.compWet = ctx.createGain();
    this.compSum = ctx.createGain();

    // Reverb send (lazily connected only when enabled & mix > 0)
    // 180 Hz HPF keeps low-end vocal mud out of the plate tail
    this.reverbPreGain = ctx.createGain();
    this.reverbHpf = ctx.createBiquadFilter();
    this.reverbHpf.type = 'highpass';
    this.reverbHpf.frequency.value = 180;
    this.reverbHpf.Q.value = 0.707;
    this.reverbConvolver = ctx.createConvolver();
    this.reverbWet = ctx.createGain();

    // Stereo tempo-synced delay send (lazily connected only when enabled & mix > 0)
    // 200 Hz HPF keeps echoes focused and airy behind the dry vocal
    this.delayPreGain = ctx.createGain();
    this.delayHpf = ctx.createBiquadFilter();
    this.delayHpf.type = 'highpass';
    this.delayHpf.frequency.value = 200;
    this.delayHpf.Q.value = 0.707;
    this.delayInR = ctx.createGain();
    this.delayL = ctx.createDelay(2.0);
    this.delayR = ctx.createDelay(2.0);
    this.delayFbSelfL = ctx.createGain();
    this.delayFbSelfR = ctx.createGain();
    this.delayFbCrossL = ctx.createGain();
    this.delayFbCrossR = ctx.createGain();
    this.delayFilterL = ctx.createBiquadFilter();
    this.delayFilterL.type = 'lowpass';
    this.delayFilterR = ctx.createBiquadFilter();
    this.delayFilterR.type = 'lowpass';
    this.delayMerger = ctx.createChannelMerger(2);
    this.delayWet = ctx.createGain();

    const chCount = monoInput ? 1 : 2;

    if (workletLoaded) {
      try {
        this.pitchNode = new AudioWorkletNode(ctx, 'cadence-pitch-corrector', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          channelCount: chCount,
          channelCountMode: monoInput ? 'explicit' : 'max',
          outputChannelCount: [chCount],
        });
        this.pitchNode.port.onmessage = (e) => {
          const data = e.data;
          if (!data || data.type !== 'telemetry') return;
          if (typeof data.algoDelayMs === 'number') {
            this.lastAlgoDelayMs = data.algoDelayMs;
          }
          if (typeof data.droppedQuanta === 'number' && data.droppedQuanta !== this.lastDroppedQuanta) {
            this.lastDroppedQuanta = data.droppedQuanta;
            this.onDropoutUpdate?.(data.droppedQuanta);
          }
          this.onTelemetry?.(data as PitchTelemetry);
        };
      } catch {
        this.pitchNode = null;
      }

      try {
        this.satNode = new AudioWorkletNode(ctx, 'cadence-tube-saturation', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          channelCount: chCount,
          channelCountMode: monoInput ? 'explicit' : 'max',
          outputChannelCount: [chCount],
        });
      } catch {
        this.satNode = null;
      }

      try {
        this.gateNode = new AudioWorkletNode(ctx, 'cadence-noise-gate', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          channelCount: chCount,
          channelCountMode: monoInput ? 'explicit' : 'max',
          outputChannelCount: [chCount],
        });
      } catch {
        this.gateNode = null;
      }

      try {
        this.deEsserNode = new AudioWorkletNode(ctx, 'cadence-de-esser', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          channelCount: chCount,
          channelCountMode: monoInput ? 'explicit' : 'max',
          outputChannelCount: [chCount],
        });
      } catch {
        this.deEsserNode = null;
      }
    }

    // Bypass path always ready (zero added latency)
    this.input.connect(this.dryThru);
    this.dryThru.connect(this.output);

    // Internal FX chain wiring (matches offline DSP order: HPF -> Gate -> Pitch -> Sat -> De-Esser -> EQ -> Comp)
    let cursor: AudioNode = this.hpf;
    if (this.gateNode) {
      cursor.connect(this.gateNode);
      cursor = this.gateNode;
    }
    if (this.pitchNode) {
      cursor.connect(this.pitchNode);
      cursor = this.pitchNode;
    }
    if (this.satNode) {
      cursor.connect(this.satNode);
      cursor = this.satNode;
    }
    if (this.deEsserNode) {
      cursor.connect(this.deEsserNode);
      cursor = this.deEsserNode;
    }
    cursor.connect(this.eqLow);
    this.eqLow.connect(this.eqMid);
    this.eqMid.connect(this.eqPresence);
    this.eqPresence.connect(this.eqAir);

    // Compressor stage
    this.eqAir.connect(this.compDry);
    this.compDry.connect(this.compSum);
    this.eqAir.connect(this.compressor);
    this.compressor.connect(this.compMakeup);
    this.compMakeup.connect(this.compWet);
    this.compWet.connect(this.compSum);

    // Direct signal to wetBus
    this.compSum.connect(this.wetBus);

    // Internal Reverb sub-graph
    this.reverbPreGain.connect(this.reverbHpf);
    this.reverbHpf.connect(this.reverbConvolver);
    this.reverbConvolver.connect(this.reverbWet);
    this.reverbWet.connect(this.wetBus);

    // Internal Delay sub-graph:
    // - Ping-Pong ON:  delayHpf -> delayL -> crossL -> delayR -> crossR -> delayL (delayInR=0, self=0)
    // - Ping-Pong OFF: delayHpf -> delayL/delayR in parallel with self-feedback only (delayInR=1, cross=0)
    this.delayPreGain.connect(this.delayHpf);
    this.delayHpf.connect(this.delayL);
    this.delayHpf.connect(this.delayInR);
    this.delayInR.connect(this.delayR);

    this.delayL.connect(this.delayFilterL);
    this.delayR.connect(this.delayFilterR);

    this.delayFilterL.connect(this.delayFbSelfL);
    this.delayFbSelfL.connect(this.delayL);
    this.delayFilterR.connect(this.delayFbSelfR);
    this.delayFbSelfR.connect(this.delayR);

    this.delayFilterL.connect(this.delayFbCrossL);
    this.delayFbCrossL.connect(this.delayR);
    this.delayFilterR.connect(this.delayFbCrossR);
    this.delayFbCrossR.connect(this.delayL);

    this.delayFilterL.connect(this.delayMerger, 0, 0);
    this.delayFilterR.connect(this.delayMerger, 0, 1);
    this.delayMerger.connect(this.delayWet);
    this.delayWet.connect(this.wetBus);

    this.wetBus.connect(this.output);

    this.applyParams(initialParams, true, 120);
  }

  isFxConnected(): boolean {
    return this.fxConnected;
  }

  getAlgoDelayMs(): number {
    return this.fxConnected && this.currentParams.pitch.enabled && this.currentParams.pitch.mix > 0.1
      ? this.lastAlgoDelayMs
      : 0;
  }

  resetStats() {
    this.lastDroppedQuanta = 0;
    this.pitchNode?.port.postMessage({ type: 'resetStats' });
  }

  setTelemetryCallback(cb?: (t: PitchTelemetry) => void) {
    this.onTelemetry = cb;
  }

  getCompressionReductionDb(): number {
    return this.fxConnected && this.currentParams.compressor.enabled
      ? this.compressor.reduction || 0
      : 0;
  }

  private connectFxBranch(enable: boolean) {
    if (enable === this.fxConnected) return;
    if (enable) {
      this.input.connect(this.hpf);
    } else {
      try {
        this.input.disconnect(this.hpf);
      } catch {
        // Already disconnected
      }
      this.lastAlgoDelayMs = 0;
    }
    this.fxConnected = enable;
  }

  private connectReverbSend(enable: boolean) {
    if (enable === this.reverbConnected) return;
    if (enable) {
      this.compSum.connect(this.reverbPreGain);
    } else {
      try {
        this.compSum.disconnect(this.reverbPreGain);
      } catch {
        // Already disconnected
      }
    }
    this.reverbConnected = enable;
  }

  private connectDelaySend(enable: boolean) {
    if (enable === this.delayConnected) return;
    if (enable) {
      this.compSum.connect(this.delayPreGain);
    } else {
      try {
        this.compSum.disconnect(this.delayPreGain);
      } catch {
        // Already disconnected
      }
    }
    this.delayConnected = enable;
  }

  applyParams(params: VocalChainParams, fxEnabled: boolean, bpm: number) {
    const paramSig = JSON.stringify({ fxEnabled, bpm, params });
    if (paramSig === this.lastParamSignature) {
      return; // Skip redundant AudioParam scheduling & worklet IPC
    }
    this.lastParamSignature = paramSig;
    this.currentParams = params;
    this.currentBpm = bpm;

    const now = this.ctx.currentTime;
    const ramp = 0.008;

    this.connectFxBranch(fxEnabled);
    this.dryThru.gain.cancelScheduledValues(now);
    this.wetBus.gain.cancelScheduledValues(now);
    this.dryThru.gain.setValueAtTime(this.dryThru.gain.value, now);
    this.wetBus.gain.setValueAtTime(this.wetBus.gain.value, now);
    this.dryThru.gain.linearRampToValueAtTime(fxEnabled ? 0 : 1, now + 0.004);
    this.wetBus.gain.linearRampToValueAtTime(fxEnabled ? 1 : 0, now + 0.004);

    if (!fxEnabled) {
      this.connectReverbSend(false);
      this.connectDelaySend(false);
      return;
    }

    // Pitch Corrector AudioWorklet (smooth ramps prevent slider zipper noise)
    if (this.pitchNode) {
      const p = params.pitch;
      this.pitchNode.parameters.get('enabled')?.setValueAtTime(p.enabled ? 1 : 0, now);
      this.pitchNode.parameters.get('retuneSpeedMs')?.setTargetAtTime(p.retuneSpeedMs, now, ramp);
      this.pitchNode.parameters.get('humanize')?.setTargetAtTime(p.humanize, now, ramp);
      this.pitchNode.parameters.get('mix')?.setTargetAtTime(p.mix, now, ramp);
      this.pitchNode.parameters.get('formantPreserve')?.setTargetAtTime(p.formantPreserve, now, ramp);
      this.pitchNode.parameters.get('metallicCharacter')?.setTargetAtTime(p.metallicCharacter, now, ramp);

      const scaleSig = `${p.key}_${p.scale}`;
      if (scaleSig !== this.lastScaleSignature) {
        this.lastScaleSignature = scaleSig;
        this.pitchNode.port.postMessage({
          type: 'setScale',
          mask: getScaleMask(p.key, p.scale),
        });
      }
    }

    // Noise Gate AudioWorklet
    if (this.gateNode) {
      const g = resolveGateParams(params);
      this.gateNode.parameters.get('enabled')?.setValueAtTime(g.enabled ? 1 : 0, now);
      this.gateNode.parameters.get('thresholdDb')?.setTargetAtTime(g.thresholdDb, now, ramp);
      this.gateNode.parameters.get('reductionDb')?.setTargetAtTime(g.reductionDb, now, ramp);
    }

    // Tube Saturation AudioWorklet
    if (this.satNode) {
      const s = params.saturation;
      this.satNode.parameters.get('enabled')?.setValueAtTime(s.enabled ? 1 : 0, now);
      this.satNode.parameters.get('drive')?.setTargetAtTime(s.drive, now, ramp);
      this.satNode.parameters.get('warmth')?.setTargetAtTime(s.warmth, now, ramp);
      this.satNode.parameters.get('mix')?.setTargetAtTime(s.mix, now, ramp);
    }

    // De-Esser AudioWorklet
    if (this.deEsserNode) {
      const de = resolveDeEsserParams(params);
      this.deEsserNode.parameters.get('enabled')?.setValueAtTime(de.enabled ? 1 : 0, now);
      this.deEsserNode.parameters.get('thresholdDb')?.setTargetAtTime(de.thresholdDb, now, ramp);
      this.deEsserNode.parameters.get('amount')?.setTargetAtTime(de.amount, now, ramp);
      this.deEsserNode.parameters.get('frequencyHz')?.setTargetAtTime(de.frequencyHz, now, ramp);
    }

    // EQ
    const eq = params.eq;
    this.hpf.frequency.setTargetAtTime(eq.enabled ? Math.max(20, eq.highPassHz) : 20, now, ramp);
    this.eqLow.gain.setTargetAtTime(eq.enabled ? eq.lowGainDb : 0, now, ramp);
    this.eqMid.gain.setTargetAtTime(eq.enabled ? eq.midGainDb : 0, now, ramp);
    this.eqPresence.gain.setTargetAtTime(eq.enabled ? eq.presenceGainDb : 0, now, ramp);
    this.eqAir.gain.setTargetAtTime(eq.enabled ? eq.airGainDb : 0, now, ramp);

    // Compressor
    const c = params.compressor;
    this.compressor.threshold.setTargetAtTime(c.thresholdDb, now, ramp);
    this.compressor.ratio.setTargetAtTime(Math.max(1, c.ratio), now, ramp);
    this.compressor.attack.setTargetAtTime(Math.max(0.001, c.attackMs / 1000), now, ramp);
    this.compressor.release.setTargetAtTime(Math.max(0.02, c.releaseMs / 1000), now, ramp);
    this.compressor.knee.setTargetAtTime(c.kneeDb, now, ramp);
    const makeupLin = Math.pow(10, c.makeupDb / 20);
    this.compMakeup.gain.setTargetAtTime(makeupLin, now, ramp);
    this.compDry.gain.setTargetAtTime(c.enabled ? 0 : 1, now, ramp);
    this.compWet.gain.setTargetAtTime(c.enabled ? 1 : 0, now, ramp);

    // Lazy Reverb: only generate impulse response & connect send when enabled with mix > 0
    const r = params.reverb;
    const revActive = r.enabled && r.mix > 0.1;
    this.connectReverbSend(revActive);
    if (revActive) {
      const revSig = `${r.decaySec.toFixed(2)}_${Math.round(r.preDelayMs)}_${Math.round(r.damping)}`;
      if (revSig !== this.lastReverbSignature) {
        this.lastReverbSignature = revSig;
        this.reverbConvolver.buffer = createReverbImpulse(
          this.ctx,
          r.decaySec,
          r.preDelayMs,
          r.damping
        );
      }
      this.reverbPreGain.gain.setTargetAtTime(1, now, ramp);
      this.reverbWet.gain.setTargetAtTime((r.mix / 100) * 0.9, now, ramp);
    } else {
      this.reverbPreGain.gain.setTargetAtTime(0, now, ramp);
      this.reverbWet.gain.setTargetAtTime(0, now, ramp);
    }

    // Lazy Delay: only connect send when enabled with mix > 0
    const d = params.delay;
    const delayActive = d.enabled && d.mix > 0.1;
    this.connectDelaySend(delayActive);
    if (delayActive) {
      const delaySec = Math.max(0.04, Math.min(1.5, delayDivisionToSeconds(d.division, bpm)));
      this.delayL.delayTime.setTargetAtTime(delaySec, now, 0.03);
      this.delayR.delayTime.setTargetAtTime(d.pingPong ? delaySec * 0.5 : delaySec, now, 0.03);
      const fb = Math.max(0, Math.min(0.78, d.feedback / 100));
      this.delayInR.gain.setTargetAtTime(d.pingPong ? 0 : 1, now, ramp);
      this.delayFbSelfL.gain.setTargetAtTime(d.pingPong ? 0 : fb, now, ramp);
      this.delayFbSelfR.gain.setTargetAtTime(d.pingPong ? 0 : fb, now, ramp);
      this.delayFbCrossL.gain.setTargetAtTime(d.pingPong ? fb : 0, now, ramp);
      this.delayFbCrossR.gain.setTargetAtTime(d.pingPong ? fb : 0, now, ramp);
      const toneFreq = 1200 + (d.tone / 100) * 7000;
      this.delayFilterL.frequency.setTargetAtTime(toneFreq, now, ramp);
      this.delayFilterR.frequency.setTargetAtTime(toneFreq, now, ramp);
      this.delayPreGain.gain.setTargetAtTime(1, now, ramp);
      this.delayWet.gain.setTargetAtTime((d.mix / 100) * 0.85, now, ramp);
    } else {
      this.delayPreGain.gain.setTargetAtTime(0, now, ramp);
      this.delayWet.gain.setTargetAtTime(0, now, ramp);
    }
  }

  refreshTempo(bpm: number) {
    if (bpm !== this.currentBpm) {
      this.applyParams(this.currentParams, this.fxConnected, bpm);
    }
  }

  dispose() {
    this.connectFxBranch(false);
    this.connectReverbSend(false);
    this.connectDelaySend(false);
    try {
      this.input.disconnect();
      this.output.disconnect();
      this.gateNode?.disconnect();
      this.pitchNode?.disconnect();
      this.satNode?.disconnect();
      this.deEsserNode?.disconnect();
      this.reverbConvolver.disconnect();
      this.delayL.disconnect();
      this.delayR.disconnect();
    } catch {
      // Safe teardown
    }
  }
}
