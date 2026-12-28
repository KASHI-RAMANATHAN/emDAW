import { VocalChainParams } from '../types/daw';
import { freqToMidi, getScaleMask, midiToFreq } from './musicTheory';
import { resolveDeEsserParams, resolveGateParams } from './presets';

/**
 * Downsamples an AudioBuffer into normalized peak amplitudes (0..1) for fast Canvas waveforms.
 */
export function computePeaks(buffer: AudioBuffer, targetBuckets = 800): number[] {
  const length = buffer.length;
  if (length === 0) return [];
  const buckets = Math.min(targetBuckets, Math.max(64, Math.floor(length / 64)));
  const blockSize = Math.floor(length / buckets);
  const channels = buffer.numberOfChannels;
  const chData: Float32Array[] = [];
  for (let c = 0; c < channels; c++) {
    chData.push(buffer.getChannelData(c));
  }

  const peaks: number[] = new Array(buckets);
  let maxOverall = 0.001;

  for (let i = 0; i < buckets; i++) {
    const start = i * blockSize;
    const end = i === buckets - 1 ? length : Math.min(length, start + blockSize);
    let maxVal = 0;
    const step = Math.max(1, Math.floor((end - start) / 128));
    for (let j = start; j < end; j += step) {
      for (let c = 0; c < channels; c++) {
        const v = Math.abs(chData[c][j]);
        if (v > maxVal) maxVal = v;
      }
    }
    peaks[i] = maxVal;
    if (maxVal > maxOverall) maxOverall = maxVal;
  }

  // Preserve true gain staging visually so quiet takes (-24 dBFS) look clearly quieter than 0 dBFS.
  for (let i = 0; i < buckets; i++) {
    peaks[i] = Math.min(1, peaks[i]);
  }
  return peaks;
}

/**
 * Builds a smooth stereo algorithmic plate/hall impulse response buffer for ConvolverNode.
 */
export function createReverbImpulse(
  ctx: BaseAudioContext,
  decaySec: number,
  preDelayMs: number,
  damping: number
): AudioBuffer {
  const sr = ctx.sampleRate;
  const preDelaySamples = Math.floor((Math.max(0, preDelayMs) / 1000) * sr);
  const tailSamples = Math.floor(Math.max(0.25, Math.min(5.0, decaySec)) * sr);
  const length = preDelaySamples + tailSamples;
  const impulse = ctx.createBuffer(2, length, sr);

  const dampAlpha = 0.12 + (Math.max(0, Math.min(100, damping)) / 100) * 0.72;
  const earlyReflections = [0.007, 0.013, 0.019, 0.029, 0.041];

  for (let ch = 0; ch < 2; ch++) {
    const data = impulse.getChannelData(ch);
    let seed = ch === 0 ? 123456789 : 987654321;
    let lpState = 0;

    for (let i = 0; i < tailSamples; i++) {
      // Fast deterministic PRNG for click-free velvet-like noise
      seed = (seed * 1664525 + 1013904223) | 0;
      const white = ((seed >>> 0) / 4294967295) * 2 - 1;
      const t = i / tailSamples;
      // Smooth exponential decay with gentle fade-in to avoid metallic onset slap
      const fadeIn = Math.min(1, i / (sr * 0.018));
      const env = fadeIn * Math.pow(1 - t, 2.35) * Math.exp(-t * 2.2);

      // Progressive damping toward the tail
      const dynamicDamp = Math.min(0.92, dampAlpha * (0.65 + 0.45 * t));
      lpState = lpState + (1 - dynamicDamp) * (white - lpState);

      data[preDelaySamples + i] = lpState * env * 0.65;
    }

    // Subtle stereo early reflections for vocal intimacy
    for (let r = 0; r < earlyReflections.length; r++) {
      const offset = preDelaySamples + Math.floor((earlyReflections[r] + ch * 0.0018) * sr);
      if (offset < length) {
        data[offset] += (r % 2 === 0 ? 1 : -1) * (0.28 - r * 0.045);
      }
    }
  }

  return impulse;
}

/**
 * Generates a realistic warm soft-clipping curve for WaveShaperNode (used in offline export & fallback).
 */
export function createSaturationCurve(drivePercent: number, samples = 2048): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(new ArrayBuffer(samples * 4));
  const k = 1 + (Math.max(0, Math.min(100, drivePercent)) / 100) * 6.5;
  const bias = 0.08 * (drivePercent / 100);
  const norm = Math.tanh(k);
  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / samples - 1;
    const asym = Math.tanh(k * (x + bias)) - Math.tanh(k * bias);
    curve[i] = asym / Math.max(0.5, norm);
  }
  return curve;
}

/**
 * Encodes an AudioBuffer into a downloadable 16-bit or 24-bit stereo PCM WAV Blob.
 */
export function encodeWav(
  buffer: AudioBuffer,
  bitDepth: 16 | 24 = 24,
  dither = false
): Blob {
  const numChannels = Math.min(2, buffer.numberOfChannels);
  const sampleRate = buffer.sampleRate;
  const numFrames = buffer.length;
  const bytesPerSample = bitDepth / 8;
  const blockAlign = numChannels * bytesPerSample;
  const dataSize = numFrames * blockAlign;
  const arrayBuffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(arrayBuffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitDepth, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  const left = buffer.getChannelData(0);
  const right = numChannels > 1 ? buffer.getChannelData(1) : left;
  const useTpdf = bitDepth === 16 && dither;
  // Deterministic LCG PRNG for reproducible TPDF noise (+/- 1 LSB triangular distribution)
  let rngState = 0x13579bdf;
  const nextRand = () => {
    rngState = (Math.imul(rngState, 1664525) + 1013904223) >>> 0;
    return rngState / 4294967296;
  };
  let offset = 44;

  for (let i = 0; i < numFrames; i++) {
    for (let ch = 0; ch < numChannels; ch++) {
      const s = Math.max(-1, Math.min(1, ch === 0 ? left[i] : right[i]));
      if (bitDepth === 16) {
        let val = s * 32767;
        if (useTpdf) {
          val += nextRand() - nextRand();
        }
        const intVal = Math.max(-32768, Math.min(32767, Math.round(val)));
        view.setInt16(offset, intVal, true);
        offset += 2;
      } else {
        const val = Math.round(s < 0 ? s * 0x800000 : s * 0x7fffff);
        view.setUint8(offset, val & 0xff);
        view.setUint8(offset + 1, (val >> 8) & 0xff);
        view.setUint8(offset + 2, (val >> 16) & 0xff);
        offset += 3;
      }
    }
  }

  return new Blob([arrayBuffer], { type: 'audio/wav' });
}

/**
 * Normalizes an AudioBuffer in place to targetPeakDb (e.g., -1.0 dBFS).
 */
export function normalizeAudioBuffer(buffer: AudioBuffer, targetPeakDb = -1.0): number {
  let maxPeak = 0;
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < data.length; i++) {
      const a = Math.abs(data[i]);
      if (a > maxPeak) maxPeak = a;
    }
  }
  if (maxPeak < 0.0001) return 1;
  const target = Math.pow(10, targetPeakDb / 20);
  const gain = target / maxPeak;
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < data.length; i++) {
      data[i] *= gain;
    }
  }
  return gain;
}

/**
 * Offline soft noise gate matching the live CadenceVocalDynamics AudioWorklet.
 */
export function processBufferOfflineGate(
  input: Float32Array,
  sampleRate: number,
  thresholdDb: number,
  reductionDb: number
): Float32Array {
  const n = input.length;
  const output = new Float32Array(n);
  const threshLin = Math.pow(10, thresholdDb / 20);
  const floorGain = Math.pow(10, Math.min(0, reductionDb) / 20);
  const envAtt = 1 - Math.exp(-1 / (0.002 * sampleRate));
  const envRel = 1 - Math.exp(-1 / (0.06 * sampleRate));
  const gAtt = 1 - Math.exp(-1 / (0.004 * sampleRate));
  const gRel = 1 - Math.exp(-1 / (0.11 * sampleRate));
  const holdSamples = Math.floor(0.055 * sampleRate);

  let env = 0;
  let gain = 1;
  let holdCtr = 0;

  for (let i = 0; i < n; i++) {
    const x = input[i];
    const abs = x < 0 ? -x : x;
    env += (abs - env) * (abs > env ? envAtt : envRel);
    let target = floorGain;
    if (env >= threshLin) {
      target = 1;
      holdCtr = holdSamples;
    } else if (holdCtr > 0) {
      target = 1;
      holdCtr--;
    }
    gain += (target - gain) * (target > gain ? gAtt : gRel);
    output[i] = x * gain;
  }
  return output;
}

/**
 * Offline split-band dynamic de-esser matching the live CadenceVocalDynamics AudioWorklet.
 */
export function processBufferOfflineDeEsser(
  input: Float32Array,
  sampleRate: number,
  thresholdDb: number,
  amountPct: number,
  frequencyHz: number
): Float32Array {
  const n = input.length;
  const output = new Float32Array(n);
  const amt = Math.max(0, Math.min(1, amountPct / 100));
  if (amt <= 0.001) {
    output.set(input);
    return output;
  }
  const freq = Math.max(3500, Math.min(Math.min(11000, sampleRate * 0.42), frequencyHz));
  const w0 = (2 * Math.PI * freq) / sampleRate;
  const alpha = Math.sin(w0) / (2 * 2.1);
  const cosW0 = Math.cos(w0);
  const a0 = 1 + alpha;
  const b0 = alpha / a0;
  const b1 = 0;
  const b2 = -alpha / a0;
  const a1 = (-2 * cosW0) / a0;
  const a2 = (1 - alpha) / a0;

  const threshLin = Math.pow(10, thresholdDb / 20);
  const envAtt = 1 - Math.exp(-1 / (0.0015 * sampleRate));
  const envRel = 1 - Math.exp(-1 / (0.045 * sampleRate));
  const maxAtten = amt * 0.85; // Up to ~16.5 dB reduction on sharp sibilance

  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  let env = 0;

  for (let i = 0; i < n; i++) {
    const x0 = input[i];
    const sib = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = x0;
    y2 = y1; y1 = sib;

    const absSib = sib < 0 ? -sib : sib;
    env += (absSib - env) * (absSib > env ? envAtt : envRel);
    let reduc = 0;
    if (env > threshLin) {
      const ratioOver = (env - threshLin) / Math.max(1e-6, env);
      reduc = Math.min(maxAtten, ratioOver * maxAtten * 1.45);
    }
    output[i] = x0 - sib * reduc;
  }
  return output;
}

/**
 * Offline HPF + Gate + Pitch Correction + Saturation + De-Esser processor.
 * Used during WAV export so exported vocals match the real-time AudioWorklet sound.
 */
export function processBufferOfflineVocalDsp(
  input: Float32Array,
  sampleRate: number,
  params: VocalChainParams
): Float32Array {
  const n = input.length;
  const output = new Float32Array(n);
  const pitchParams = params.pitch;
  const satParams = params.saturation;
  const gateParams = resolveGateParams(params);
  const deEsserParams = resolveDeEsserParams(params);

  if (
    !pitchParams.enabled &&
    !satParams.enabled &&
    !gateParams.enabled &&
    !deEsserParams.enabled
  ) {
    output.set(input);
    return output;
  }

  // Apply desk-rumble / plosive HPF BEFORE gate, pitch detection & saturation (matches live VocalChainGraph)
  const hpfCutoff = params.eq.enabled ? Math.max(20, Math.min(220, params.eq.highPassHz)) : 20;
  let preFiltered: Float32Array = input;
  if (hpfCutoff > 20.5) {
    const w0 = (2 * Math.PI * hpfCutoff) / sampleRate;
    const cosW0 = Math.cos(w0);
    const alpha = Math.sin(w0) / (2 * 0.70710678);
    const a0 = 1 + alpha;
    const b0 = ((1 + cosW0) * 0.5) / a0;
    const b1 = -(1 + cosW0) / a0;
    const b2 = b0;
    const a1 = (-2 * cosW0) / a0;
    const a2 = (1 - alpha) / a0;
    const hpfBuf = new Float32Array(n);
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < n; i++) {
      const x0 = input[i];
      const y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1; x1 = x0;
      y2 = y1; y1 = y0;
      hpfBuf[i] = y0;
    }
    preFiltered = hpfBuf;
  }

  // Gate runs right before Pitch/Sat so room noise never triggers pitch detection
  if (gateParams.enabled) {
    preFiltered = processBufferOfflineGate(
      preFiltered,
      sampleRate,
      gateParams.thresholdDb,
      gateParams.reductionDb
    );
  }

  const mask = getScaleMask(pitchParams.key, pitchParams.scale);
  const hannSize = 1024;
  const hannLut = new Float32Array(hannSize);
  for (let i = 0; i < hannSize; i++) {
    hannLut[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / hannSize));
  }

  const fastTanh = (x: number): number => {
    if (x > 3.0) return 1.0;
    if (x < -3.0) return -1.0;
    const x2 = x * x;
    return (x * (27.0 + x2)) / (27.0 + 9.0 * x2);
  };

  // --- YIN CMNDF 2x-downsampled analysis path ---
  const decimRate = sampleRate * 0.5;
  let decimToggle = 0;
  let decimAcc = 0;
  let lpDcPrevX = 0;
  let lpDcPrevY = 0;
  let lpState1 = 0;
  let lpState2 = 0;
  const lpAlpha = 1 - Math.exp((-2 * Math.PI * 950) / sampleRate);

  const dsBufSize = 1024;
  const dsMask = dsBufSize - 1;
  const dsBuf = new Float32Array(dsBufSize);
  let dsIdx = 0;

  const yinWin = Math.min(360, Math.floor(0.015 * decimRate));
  const minLag = Math.max(12, Math.floor(decimRate / 680));
  const maxLag = Math.min(dsBufSize - yinWin - 4, Math.floor(decimRate / 65));
  const yinBuf = new Float32Array(maxLag + 4);
  const yinLin = new Float32Array(yinWin + maxLag + 4);

  let fullEnergyAcc = 0;
  let lowEnergyAcc = 0;
  let energyCount = 0;
  let hopCounter = 0;
  const hopSize = 128;

  let hist0 = 0;
  let hist1 = 0;
  let hist2 = 0;
  let histCount = 0;
  let pendingJumpHz = 0;
  let pendingJumpCount = 0;

  let lockedMidi = 0;
  let hasLockedMidi = false;
  let noteHoldFrames = 0;
  let unvoicedCount = 0;

  // --- Pitch-synchronous dual-head Hann granular shifter ---
  const delaySize = 4096;
  const delayMask = delaySize - 1;
  const delayBuf = new Float32Array(delaySize);
  let writeIdx = 0;
  let phase = 0;
  let grainSamples = Math.floor(0.024 * sampleRate);
  let targetGrain = grainSamples;
  const grainSlew = 1 - Math.exp(-1 / (0.018 * sampleRate));

  // Smooth consonant bypass gate
  let voicedGate = 0;
  const gateAttack = 1 - Math.exp(-1 / (0.005 * sampleRate));
  const gateRelease = 1 - Math.exp(-1 / (0.016 * sampleRate));

  // Full-period glossy harmonic sheen
  const combSize = 2048;
  const combMask = combSize - 1;
  const combBuf = new Float32Array(combSize);
  let combWrite = 0;
  let combLp = 0;
  let combHpPrev = 0;
  let combDelaySmooth = Math.floor(sampleRate / 160);
  const combDelaySlew = 1 - Math.exp(-1 / (0.012 * sampleRate));

  // Two-band formant preservation split
  let fLowLp = 0;
  let fMidLp = 0;
  const fLowCoeff = Math.exp((-2 * Math.PI * 520) / sampleRate);
  const fMidCoeff = Math.exp((-2 * Math.PI * 2100) / sampleRate);

  // Saturation warmth + DC blocker
  let satLp = 0;
  let satDcPrevX = 0;
  let satDcPrevY = 0;
  const satDcCoeff = Math.max(
    0.985,
    Math.min(0.9985, Math.exp((-2 * Math.PI * 16) / sampleRate))
  );
  const satDriveNorm = satParams.drive / 100;
  const satWarmthNorm = satParams.warmth / 100;
  const satCutoff = 2600 + (1 - satWarmthNorm) * 9800;
  const satCoeff = Math.exp((-2 * Math.PI * satCutoff) / sampleRate);
  const satDriveK = 1 + satDriveNorm * 4.6;
  const satBias = 0.055 * satDriveNorm;
  const satBiasOff = fastTanh(satDriveK * satBias);
  const satInvNorm = 1 / Math.max(0.6, fastTanh(satDriveK));
  const satMix = satParams.enabled ? satParams.mix / 100 : 0;

  const pitchMix = pitchParams.enabled ? pitchParams.mix / 100 : 0;
  const metallicAmt = pitchParams.metallicCharacter / 100;
  const formantAmt = pitchParams.formantPreserve / 100;
  const humanizeAmt = pitchParams.humanize / 100;
  const retuneSpeedMs = pitchParams.retuneSpeedMs;
  const tauSec = retuneSpeedMs <= 0.5 ? 0.0022 : Math.max(0.0022, retuneSpeedMs * 0.001);
  const retuneAlpha = 1 - Math.exp(-1 / (tauSec * sampleRate));
  const hysteresisSemi =
    retuneSpeedMs <= 2 ? 0.09 : 0.14 + Math.min(0.06, retuneSpeedMs * 0.0012);

  let currentRatio = 1.0;
  let targetRatio = 1.0;
  let lastValidHz = 0;
  let detectedHz = 0;
  let targetHz = 0;
  let voicedHold = 0;

  const median3 = (a: number, b: number, c: number): number => {
    if (a > b) {
      if (b > c) return b;
      return a > c ? c : a;
    }
    if (a > c) return a;
    return b > c ? c : b;
  };

  const snapMidiWithHysteresis = (midi: number): number => {
    let best = Math.round(midi);
    let bestDist = 999;
    const base = Math.floor(midi) - 4;
    for (let m = base; m <= base + 8; m++) {
      const pc = ((m % 12) + 12) % 12;
      if (mask[pc]) {
        const d = Math.abs(m - midi);
        if (d < bestDist) {
          bestDist = d;
          best = m;
        }
      }
    }

    if (hasLockedMidi && mask[((Math.round(lockedMidi) % 12) + 12) % 12] !== 0) {
      const lockedDist = Math.abs(lockedMidi - midi);
      if (best !== lockedMidi && lockedDist <= bestDist + hysteresisSemi) {
        noteHoldFrames++;
        return lockedMidi;
      }
    }

    if (!hasLockedMidi || best !== lockedMidi) {
      lockedMidi = best;
      hasLockedMidi = true;
      noteHoldFrames = 0;
    } else {
      noteHoldFrames++;
    }
    return best;
  };

  const detectPitchYin = (): { hz: number; conf: number } => {
    const fullRms = Math.sqrt(fullEnergyAcc / Math.max(1, energyCount));
    const lowRms = Math.sqrt(lowEnergyAcc / Math.max(1, energyCount));
    fullEnergyAcc = 0;
    lowEnergyAcc = 0;
    energyCount = 0;

    if (fullRms < 0.009 || lowRms < 0.006 || lowRms < fullRms * 0.28) {
      return { hz: 0, conf: 0 };
    }

    const need = yinWin + maxLag + 2;
    const start = (dsIdx - need) & dsMask;
    for (let i = 0; i < need; i++) {
      yinLin[i] = dsBuf[(start + i) & dsMask];
    }

    yinBuf[0] = 1.0;
    let runningSum = 0;
    let minVal = 1.0;
    let minTau = -1;
    for (let tau = 1; tau <= maxLag; tau++) {
      let sum = 0;
      for (let j = 0; j < yinWin; j += 2) {
        const diff = yinLin[j] - yinLin[j + tau];
        sum += diff * diff;
      }
      runningSum += sum;
      const cmnd = runningSum > 1e-12 ? (sum * tau) / runningSum : 1.0;
      yinBuf[tau] = cmnd;
      if (tau >= minLag && cmnd < minVal) {
        minVal = cmnd;
        minTau = tau;
      }
    }

    let chosenTau = -1;
    let chosenVal = 1.0;
    for (let tau = minLag; tau <= maxLag; tau++) {
      if (yinBuf[tau] < 0.16) {
        while (tau + 1 <= maxLag && yinBuf[tau + 1] < yinBuf[tau]) tau++;
        chosenTau = tau;
        chosenVal = yinBuf[tau];
        break;
      }
    }
    if (chosenTau < 0 && minTau >= minLag && minVal < 0.28) {
      chosenTau = minTau;
      chosenVal = minVal;
    }
    if (chosenTau < minLag) return { hz: 0, conf: Math.max(0, 1 - minVal) };

    const halfTau = Math.round(chosenTau * 0.5);
    if (halfTau >= minLag + 1 && halfTau <= maxLag - 1) {
      let bestSub = halfTau;
      let bestSubVal = yinBuf[halfTau];
      for (let k = halfTau - 2; k <= halfTau + 2; k++) {
        if (k >= minLag && k <= maxLag && yinBuf[k] < bestSubVal) {
          bestSubVal = yinBuf[k];
          bestSub = k;
        }
      }
      if (bestSubVal < chosenVal * 1.18 && bestSubVal < 0.18) {
        chosenTau = bestSub;
        chosenVal = bestSubVal;
      }
    }

    let refinedTau = chosenTau;
    if (chosenTau > minLag && chosenTau < maxLag) {
      const y0 = yinBuf[chosenTau - 1];
      const y1 = yinBuf[chosenTau];
      const y2 = yinBuf[chosenTau + 1];
      const denom = 2 * (2 * y1 - y2 - y0);
      if (Math.abs(denom) > 1e-12) {
        refinedTau = chosenTau + Math.max(-0.5, Math.min(0.5, (y2 - y0) / denom));
      }
    }

    const hz = decimRate / refinedTau;
    const conf = Math.max(0, Math.min(1, 1 - chosenVal));
    if (hz < 65 || hz > 680 || conf < 0.68) return { hz: 0, conf };
    return { hz, conf };
  };

  const readLinear = (idx: number): number => {
    const i0 = Math.floor(idx);
    const frac = idx - i0;
    const a = delayBuf[i0 & delayMask];
    const b = delayBuf[(i0 + 1) & delayMask];
    return a + (b - a) * frac;
  };

  for (let i = 0; i < n; i++) {
    const x = preFiltered[i];
    let y = x;

    if (pitchMix > 0.001) {
      delayBuf[writeIdx] = x;

      const dcY = x - lpDcPrevX + 0.992 * lpDcPrevY;
      lpDcPrevX = x;
      lpDcPrevY = dcY;
      lpState1 += lpAlpha * (dcY - lpState1);
      lpState2 += lpAlpha * (lpState1 - lpState2);

      fullEnergyAcc += x * x;
      lowEnergyAcc += lpState2 * lpState2;
      energyCount++;

      decimAcc += lpState2;
      decimToggle++;
      if (decimToggle >= 2) {
        decimToggle = 0;
        dsBuf[dsIdx] = decimAcc * 0.5;
        dsIdx = (dsIdx + 1) & dsMask;
        decimAcc = 0;
      }

      hopCounter++;
      if (hopCounter >= hopSize) {
        hopCounter = 0;
        const det = detectPitchYin();
        if (det.hz > 0) {
          unvoicedCount = 0;
          let acceptedHz = det.hz;
          if (lastValidHz > 65 && voicedHold > 0) {
            const semiJump = Math.abs(12 * Math.log2(det.hz / lastValidHz));
            if (semiJump > 7.5) {
              if (
                pendingJumpHz > 65 &&
                Math.abs(12 * Math.log2(det.hz / pendingJumpHz)) < 2.0
              ) {
                pendingJumpCount++;
              } else {
                pendingJumpHz = det.hz;
                pendingJumpCount = 1;
              }
              if (pendingJumpCount < 2) {
                acceptedHz = lastValidHz;
              } else {
                pendingJumpCount = 0;
                hist0 = acceptedHz;
                hist1 = acceptedHz;
                hist2 = acceptedHz;
                histCount = 3;
              }
            } else {
              pendingJumpCount = 0;
            }
          }

          hist2 = hist1;
          hist1 = hist0;
          hist0 = acceptedHz;
          if (histCount < 3) histCount++;
          const smoothHz = histCount >= 3 ? median3(hist0, hist1, hist2) : acceptedHz;

          detectedHz = smoothHz;
          lastValidHz = smoothHz;
          voicedHold = 6;

          const period = sampleRate / smoothHz;
          const mult = smoothHz < 115 ? 2 : smoothHz > 275 ? 6 : 4;
          targetGrain = Math.max(
            Math.floor(0.017 * sampleRate),
            Math.min(Math.floor(0.032 * sampleRate), mult * period)
          );

          const midi = freqToMidi(smoothHz);
          const snapped = snapMidiWithHysteresis(midi);
          targetHz = midiToFreq(snapped);
          const cents = Math.abs((midi - snapped) * 100);
          let ratio = targetHz / smoothHz;
          if (humanizeAmt > 0 && cents < 50) {
            const holdBoost = Math.min(1.0, noteHoldFrames / 16);
            const blend = (1 - cents / 50) * humanizeAmt * (0.48 + 0.24 * holdBoost);
            ratio = 1 + (ratio - 1) * (1 - blend);
          }
          targetRatio = Math.max(0.75, Math.min(1.33, ratio));
        } else if (voicedHold > 0) {
          voicedHold--;
        } else {
          unvoicedCount++;
          if (unvoicedCount > 4) {
            hasLockedMidi = false;
            histCount = 0;
            pendingJumpCount = 0;
          }
          detectedHz = 0;
          targetHz = 0;
          targetRatio = 1.0;
        }
      }

      grainSamples += (targetGrain - grainSamples) * grainSlew;
      currentRatio += (targetRatio - currentRatio) * retuneAlpha;

      const gateTarget = detectedHz > 0 ? 1.0 : 0.0;
      voicedGate += (gateTarget - voicedGate) * (gateTarget > voicedGate ? gateAttack : gateRelease);

      const alignedDry = readLinear(writeIdx - (grainSamples * 0.5 + 4));

      const rate = 1 - currentRatio;
      phase += rate / grainSamples;
      if (phase >= 1) phase -= 1;
      else if (phase < 0) phase += 1;

      const phase2 = phase >= 0.5 ? phase - 0.5 : phase + 0.5;
      const w1 = hannLut[(phase * hannSize) & (hannSize - 1)];
      const w2 = hannLut[(phase2 * hannSize) & (hannSize - 1)];

      let shifted =
        readLinear(writeIdx - 4 - phase * grainSamples) * w1 +
        readLinear(writeIdx - 4 - phase2 * grainSamples) * w2;

      if (formantAmt > 0.01) {
        fLowLp = fLowCoeff * fLowLp + (1 - fLowCoeff) * shifted;
        fMidLp = fMidCoeff * fMidLp + (1 - fMidCoeff) * shifted;
        const shiftSemi = 12 * Math.log2(currentRatio);
        const lowComp = Math.max(0.76, Math.min(1.3, Math.pow(2, (-shiftSemi * 0.11 * formantAmt) / 6)));
        const midComp = Math.max(0.84, Math.min(1.18, Math.pow(2, (-shiftSemi * 0.04 * formantAmt) / 6)));
        const highComp = Math.max(0.82, Math.min(1.22, Math.pow(2, (shiftSemi * 0.06 * formantAmt) / 6)));
        shifted = fLowLp * lowComp + (fMidLp - fLowLp) * midComp + (shifted - fMidLp) * highComp;
      }

      const sheenHz = targetHz > 65 ? targetHz : lastValidHz;
      const doMetallic = metallicAmt > 0.01 && sheenHz > 65;
      const tgtComb = doMetallic
        ? Math.max(32, Math.min(combSize - 8, sampleRate / sheenHz))
        : combDelaySmooth;
      combDelaySmooth += (tgtComb - combDelaySmooth) * combDelaySlew;
      if (doMetallic && voicedGate > 0.02) {
        const readPos = combWrite - combDelaySmooth;
        const ci0 = Math.floor(readPos);
        const cf = readPos - ci0;
        const cSample =
          combBuf[ci0 & combMask] * (1 - cf) + combBuf[(ci0 + 1) & combMask] * cf;
        const cHp = cSample - combHpPrev;
        combHpPrev = cSample;
        combLp = combLp * 0.58 + (cSample * 0.65 + cHp * 0.35) * 0.42;
        const combOut = combLp * 0.16;
        combBuf[combWrite] = fastTanh(shifted + combOut);
        shifted = shifted + combOut * (metallicAmt * 0.22 * 2.2) * voicedGate;
      } else {
        combBuf[combWrite] = shifted;
      }
      combWrite = (combWrite + 1) & combMask;
      writeIdx = (writeIdx + 1) & delayMask;

      const effWet = pitchMix * voicedGate;
      y = alignedDry * (1 - effWet) + shifted * effWet;
    }

    if (satMix > 0.001) {
      const drRaw = (fastTanh(satDriveK * (y + satBias)) - satBiasOff) * satInvNorm;
      const driven = drRaw - satDcPrevX + satDcCoeff * satDcPrevY;
      satDcPrevX = drRaw;
      satDcPrevY = driven;
      satLp = satCoeff * satLp + (1 - satCoeff) * driven;
      const wetSat = satLp * 0.85 + driven * 0.15;
      y = y * (1 - satMix) + wetSat * satMix;
    }

    output[i] = Math.max(-1.0, Math.min(1.0, y));
  }

  if (deEsserParams.enabled && deEsserParams.amount > 0.1) {
    const deEssed = processBufferOfflineDeEsser(
      output,
      sampleRate,
      deEsserParams.thresholdDb,
      deEsserParams.amount,
      deEsserParams.frequencyHz
    );
    for (let i = 0; i < n; i++) {
      deEssed[i] = Math.max(-1.0, Math.min(1.0, deEssed[i]));
    }
    return deEssed;
  }

  return output;
}

/**
 * Generates a short practice beat / instrumental backing loop (real synthesized Web Audio buffer)
 * so the user can test vocal recording, timing, and monitoring immediately before importing their own beat.
 */
export function createPracticeBeatBuffer(
  ctx: BaseAudioContext,
  bpm = 120,
  bars = 8
): AudioBuffer {
  const sr = ctx.sampleRate;
  const beats = bars * 4;
  const totalDur = (60 / bpm) * beats;
  const length = Math.floor(totalDur * sr);
  const buffer = ctx.createBuffer(2, length, sr);
  const L = buffer.getChannelData(0);
  const R = buffer.getChannelData(1);

  const beatSec = 60 / bpm;
  // Smooth moody C minor chord progression (Cm - Ab - Eb - Bb)
  const chords = [
    [130.81, 155.56, 196.0, 233.08], // Cm7
    [103.83, 130.81, 155.56, 196.0], // Abmaj7
    [155.56, 196.0, 233.08, 293.66], // Ebmaj7
    [116.54, 146.83, 174.61, 220.0], // Bbmaj7
  ];

  // Deterministic noise for crisp hi-hat & snare
  let seed = 424242;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) | 0;
    return ((seed >>> 0) / 4294967295) * 2 - 1;
  };

  for (let i = 0; i < length; i++) {
    const t = i / sr;
    const beatFloat = t / beatSec;
    const beatIdx = Math.floor(beatFloat);
    const barIdx = Math.floor(beatIdx / 4);
    const beatInBar = beatIdx % 4;
    const fracBeat = beatFloat - beatIdx;
    const subSec = fracBeat * beatSec;

    // 1. Kick drum (1, 2.5, 3 in trap/melodic pop pocket)
    let kick = 0;
    const triggerKick =
      beatInBar === 0 || (beatInBar === 2 && barIdx % 2 === 0);
    if (triggerKick && subSec < 0.28) {
      const pitchEnv = 140 * Math.exp(-subSec * 28) + 46;
      const ampEnv = Math.exp(-subSec * 10.5);
      kick = Math.sin(2 * Math.PI * pitchEnv * subSec * 0.55) * ampEnv * 0.62;
    }
    if (beatInBar === 2 && barIdx % 2 === 1 && subSec < 0.26) {
      const pitchEnv = 135 * Math.exp(-subSec * 28) + 48;
      const ampEnv = Math.exp(-subSec * 11);
      kick += Math.sin(2 * Math.PI * pitchEnv * subSec * 0.55) * ampEnv * 0.52;
    }

    // 2. Soft snare / rim clap on 2 & 4
    let snare = 0;
    if ((beatInBar === 1 || beatInBar === 3) && subSec < 0.16) {
      const n = rand();
      const body = Math.sin(2 * Math.PI * 195 * subSec) * Math.exp(-subSec * 26);
      const crisp = n * Math.exp(-subSec * 20);
      snare = (body * 0.22 + crisp * 0.26) * 0.72;
    }

    // 3. Soft 8th-note hi-hat
    let hat = 0;
    const eighthSec = (beatFloat * 2 - Math.floor(beatFloat * 2)) * (beatSec / 2);
    if (eighthSec < 0.045) {
      const isOff = Math.floor(beatFloat * 2) % 2 === 1;
      hat = rand() * Math.exp(-eighthSec * (isOff ? 90 : 120)) * (isOff ? 0.08 : 0.05);
    }

    // 4. Warm electric pad chord in C minor
    const chord = chords[barIdx % chords.length];
    const barPos = (t % (beatSec * 4)) / (beatSec * 4);
    const padEnv =
      Math.min(1, barPos * 8) * Math.min(1, (1 - barPos) * 5 + 0.35);
    let padL = 0;
    let padR = 0;
    for (let c = 0; c < chord.length; c++) {
      const f = chord[c];
      const detune = c % 2 === 0 ? 1.0018 : 0.9982;
      const toneL = Math.sin(2 * Math.PI * f * t) * 0.7 + Math.sin(2 * Math.PI * f * 2 * t) * 0.12;
      const toneR = Math.sin(2 * Math.PI * f * detune * t) * 0.7 + Math.sin(2 * Math.PI * f * 2 * t) * 0.12;
      padL += toneL * 0.068 * padEnv;
      padR += toneR * 0.068 * padEnv;
    }

    // 5. Deep subtle sub bass following root
    const bassFreq = chord[0] * 0.5;
    const bass = Math.sin(2 * Math.PI * bassFreq * t) * 0.2 * padEnv;

    const mixL = kick + snare + hat * 0.8 + padL + bass;
    const mixR = kick + snare + hat * 1.1 + padR + bass;

    // Gentle master soft clip
    L[i] = Math.tanh(mixL * 0.95) * 0.82;
    R[i] = Math.tanh(mixR * 0.95) * 0.82;
  }

  return buffer;
}
