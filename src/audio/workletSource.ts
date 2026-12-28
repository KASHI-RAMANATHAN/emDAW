/**
 * Self-contained AudioWorklet source loaded via Blob URL so Vite dev and production builds
 * never suffer from broken worker path resolution.
 *
 * Vocal Chain & Pitch Correction v2 improvements:
 * - Downsampled (2x, ~24kHz) YIN CMNDF monophonic pitch detector (eliminates octave jumps
 *   and skips high-frequency sibilance via dual fullband/lowband voicing gate)
 * - Sub-sample parabolic lag interpolation (< 0.5 cent jitter vs 14-21 cent integer steps)
 * - Median-of-3 + 2-frame jump-confirmation guard (kills single-frame octave glitches)
 * - Musical scale Schmitt-trigger hysteresis (eliminates boundary pitch flutter)
 * - Pitch-synchronous dual-head Hann grain length (integer multiples of T0 -> in-phase summing,
 *   no AM warbling/beating) + smooth unvoiced consonant bypass
 * - Phase-aligned dry/wet tap (eliminates static 11ms comb phasing when mix < 100%)
 * - Smoothly slewed full-period warm harmonic metallic sheen (preserves fundamental vs hollow T0/2 comb)
 * - Two-band formant preservation tilt/body compensator + DC blocker after asymmetric saturation
 * - Sample-accurate targetStartCtxTime gating & currentFrame dropout watchdog in PCM recorder
 */
export const VOCAL_WORKLET_CODE = `
const HANN_LUT_SIZE = 1024;
const HANN_LUT = new Float32Array(HANN_LUT_SIZE);
for (let i = 0; i < HANN_LUT_SIZE; i++) {
  HANN_LUT[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / HANN_LUT_SIZE));
}

function fastTanh(x) {
  if (x > 3.0) return 1.0;
  if (x < -3.0) return -1.0;
  const x2 = x * x;
  return (x * (27.0 + x2)) / (27.0 + 9.0 * x2);
}

class CadencePitchCorrector extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'enabled', defaultValue: 1, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'retuneSpeedMs', defaultValue: 16, minValue: 0, maxValue: 150, automationRate: 'k-rate' },
      { name: 'humanize', defaultValue: 28, minValue: 0, maxValue: 100, automationRate: 'k-rate' },
      { name: 'mix', defaultValue: 100, minValue: 0, maxValue: 100, automationRate: 'k-rate' },
      { name: 'formantPreserve', defaultValue: 92, minValue: 0, maxValue: 100, automationRate: 'k-rate' },
      { name: 'metallicCharacter', defaultValue: 18, minValue: 0, maxValue: 100, automationRate: 'k-rate' }
    ];
  }

  constructor() {
    super();
    this.scaleMask = [1, 0, 1, 1, 0, 1, 0, 1, 1, 0, 1, 0]; // Default C natural minor

    // --- YIN CMNDF analysis path (2x downsampled low-passed buffer, zero audio latency added) ---
    this.decimRate = sampleRate * 0.5;
    this.decimToggle = 0;
    this.decimAcc = 0;
    this.lpDcPrevX = 0;
    this.lpDcPrevY = 0;
    this.lpState1 = 0;
    this.lpState2 = 0;
    // 2-pole ~950 Hz analysis low-pass attenuates sibilants & upper formants before F0 detection
    this.lpAlpha = 1 - Math.exp((-2 * Math.PI * 950) / sampleRate);

    this.dsBufSize = 1024;
    this.dsMask = this.dsBufSize - 1;
    this.dsBuf = new Float32Array(this.dsBufSize);
    this.dsIdx = 0;

    // YIN window length W + maxLag <= dsBufSize
    this.yinWin = Math.min(360, Math.floor(0.015 * this.decimRate));
    this.minLag = Math.max(12, Math.floor(this.decimRate / 680));
    this.maxLag = Math.min(this.dsBufSize - this.yinWin - 4, Math.floor(this.decimRate / 65));
    this.yinBuf = new Float32Array(this.maxLag + 4);
    this.yinLin = new Float32Array(this.yinWin + this.maxLag + 4);

    // Fullband vs lowband energy ratio for clean unvoiced / sibilant rejection
    this.fullEnergyAcc = 0;
    this.lowEnergyAcc = 0;
    this.energyCount = 0;

    // 128-sample hop (2.67ms @ 48kHz)
    this.hopCounter = 0;
    this.hopSize = 128;

    // Pitch history for median-of-3 smoothing & 2-frame jump confirmation
    this.hist0 = 0;
    this.hist1 = 0;
    this.hist2 = 0;
    this.histCount = 0;
    this.pendingJumpHz = 0;
    this.pendingJumpCount = 0;

    // Schmitt-trigger note lock (prevents rapid boundary pitch flutter)
    this.lockedMidi = 0;
    this.hasLockedMidi = false;
    this.noteHoldFrames = 0;
    this.unvoicedCount = 0;

    // --- Pitch-synchronous dual-head Hann granular shifter ---
    this.delaySize = 4096;
    this.delayMask = this.delaySize - 1;
    this.delayBuf = new Float32Array(this.delaySize);
    this.writeIdx = 0;
    this.phase = 0;
    this.baseGrain = Math.floor(0.024 * sampleRate);
    this.grainSamples = this.baseGrain;
    this.targetGrain = this.baseGrain;
    this.grainSlew = 1 - Math.exp(-1 / (0.018 * sampleRate));

    // Smooth consonant bypass gate (0 = aligned dry unvoiced, 1 = pitch-corrected voiced)
    this.voicedGate = 0;
    this.gateAttack = 1 - Math.exp(-1 / (0.005 * sampleRate));
    this.gateRelease = 1 - Math.exp(-1 / (0.016 * sampleRate));

    // Smoothly slewed full-period warm harmonic metallic sheen (no fundamental cancellation)
    this.combSize = 2048;
    this.combMask = this.combSize - 1;
    this.combBuf = new Float32Array(this.combSize);
    this.combWrite = 0;
    this.combLp = 0;
    this.combHpPrev = 0;
    this.combDelaySmooth = Math.floor(sampleRate / 160);
    this.combDelaySlew = 1 - Math.exp(-1 / (0.012 * sampleRate));

    // Two-band formant preservation split (~520 Hz chest / ~2100 Hz presence)
    this.fLowLp = 0;
    this.fMidLp = 0;
    this.fLowCoeff = Math.exp((-2 * Math.PI * 520) / sampleRate);
    this.fMidCoeff = Math.exp((-2 * Math.PI * 2100) / sampleRate);

    // Tracking state
    this.currentRatio = 1.0;
    this.targetRatio = 1.0;
    this.detectedHz = 0;
    this.targetHz = 0;
    this.detectedMidi = 0;
    this.targetMidi = 0;
    this.centsOff = 0;
    this.confidence = 0;
    this.voicedHold = 0;
    this.lastValidHz = 0;

    // Reusable telemetry object (zero GC churn on audio thread)
    this.telemetryCounter = 0;
    this.telemetryInterval = Math.floor(sampleRate / 24);
    this.blockPeak = 0;
    this.blockSumSq = 0;
    this.blockCount = 0;
    this.telemetryMsg = {
      type: 'telemetry',
      detectedHz: 0,
      targetHz: 0,
      detectedMidi: 0,
      targetMidi: 0,
      centsOff: 0,
      voiced: false,
      confidence: 0,
      peak: 0,
      rms: 0,
      algoDelayMs: 0,
      droppedQuanta: 0
    };

    // Dropout detection via Web Audio global currentFrame continuity
    this.expectedNextFrame = -1;
    this.droppedQuanta = 0;

    this.port.onmessage = (event) => {
      const msg = event.data;
      if (!msg) return;
      if (msg.type === 'setScale' && Array.isArray(msg.mask) && msg.mask.length === 12) {
        this.scaleMask = msg.mask;
        this.hasLockedMidi = false; // Re-evaluate lock immediately on key/scale change
      } else if (msg.type === 'resetStats') {
        this.droppedQuanta = 0;
      }
    };
  }

  freqToMidi(freq) {
    return freq > 0 ? 69 + 12 * Math.log2(freq / 440) : 0;
  }

  midiToFreq(midi) {
    return 440 * Math.pow(2, (midi - 69) / 12);
  }

  isNoteInScale(midi) {
    const pc = ((Math.round(midi) % 12) + 12) % 12;
    return this.scaleMask[pc] !== 0;
  }

  snapMidiWithHysteresis(midi, hysteresisSemitones) {
    let best = Math.round(midi);
    let bestDist = 999;
    const base = Math.floor(midi) - 4;
    for (let m = base; m <= base + 8; m++) {
      const pc = ((m % 12) + 12) % 12;
      if (this.scaleMask[pc]) {
        const d = Math.abs(m - midi);
        if (d < bestDist) {
          bestDist = d;
          best = m;
        }
      }
    }

    if (this.hasLockedMidi && this.isNoteInScale(this.lockedMidi)) {
      const lockedDist = Math.abs(this.lockedMidi - midi);
      // Keep current scale note unless candidate beats it beyond hysteresis margin
      if (best !== this.lockedMidi && lockedDist <= bestDist + hysteresisSemitones) {
        return this.lockedMidi;
      }
    }

    if (!this.hasLockedMidi || best !== this.lockedMidi) {
      this.lockedMidi = best;
      this.hasLockedMidi = true;
      this.noteHoldFrames = 0;
    } else {
      this.noteHoldFrames++;
    }
    return best;
  }

  median3(a, b, c) {
    if (a > b) {
      if (b > c) return b;
      return a > c ? c : a;
    }
    if (a > c) return a;
    return b > c ? c : b;
  }

  detectPitchYin() {
    const fullRms = Math.sqrt(this.fullEnergyAcc / Math.max(1, this.energyCount));
    const lowRms = Math.sqrt(this.lowEnergyAcc / Math.max(1, this.energyCount));
    this.fullEnergyAcc = 0;
    this.lowEnergyAcc = 0;
    this.energyCount = 0;

    // Silence gate + sibilant/unvoiced rejection (high HF energy with weak lowband body)
    if (fullRms < 0.009 || lowRms < 0.006 || lowRms < fullRms * 0.28) {
      return { hz: 0, conf: 0 };
    }

    const W = this.yinWin;
    const minL = this.minLag;
    const maxL = this.maxLag;
    const need = W + maxL + 2;
    const dsBuf = this.dsBuf;
    const dsMask = this.dsMask;
    const lin = this.yinLin;
    const start = (this.dsIdx - need) & dsMask;

    for (let i = 0; i < need; i++) {
      lin[i] = dsBuf[(start + i) & dsMask];
    }

    // Step 1 & 2: Difference function d(tau) & Cumulative Mean Normalized Difference (CMNDF)
    const yin = this.yinBuf;
    yin[0] = 1.0;
    let runningSum = 0;
    let minVal = 1.0;
    let minTau = -1;

    // Stride-2 inside W halves CPU while keeping CMNDF trough sharpness intact
    for (let tau = 1; tau <= maxL; tau++) {
      let sum = 0;
      for (let j = 0; j < W; j += 2) {
        const diff = lin[j] - lin[j + tau];
        sum += diff * diff;
      }
      yin[tau] = sum;
      runningSum += sum;
      const cmnd = runningSum > 1e-12 ? (sum * tau) / runningSum : 1.0;
      yin[tau] = cmnd;
      if (tau >= minL && cmnd < minVal) {
        minVal = cmnd;
        minTau = tau;
      }
    }

    // Step 3: Absolute threshold — pick FIRST local dip below 0.16 (prevents octave-down errors)
    const absThresh = 0.16;
    let chosenTau = -1;
    let chosenVal = 1.0;
    for (let tau = minL; tau <= maxL; tau++) {
      if (yin[tau] < absThresh) {
        while (tau + 1 <= maxL && yin[tau + 1] < yin[tau]) {
          tau++;
        }
        chosenTau = tau;
        chosenVal = yin[tau];
        break;
      }
    }

    // Breathy vocal fallback if no dip beat strict 0.16 threshold
    if (chosenTau < 0 && minTau >= minL && minVal < 0.28) {
      chosenTau = minTau;
      chosenVal = minVal;
    }

    if (chosenTau < minL) {
      return { hz: 0, conf: Math.max(0, 1 - minVal) };
    }

    // Step 4: Octave-up harmonic check — if tau/2 is also strongly periodic, prefer the true F0
    const halfTau = Math.round(chosenTau * 0.5);
    if (halfTau >= minL + 1 && halfTau <= maxL - 1) {
      let bestSub = halfTau;
      let bestSubVal = yin[halfTau];
      for (let k = halfTau - 2; k <= halfTau + 2; k++) {
        if (k >= minL && k <= maxL && yin[k] < bestSubVal) {
          bestSubVal = yin[k];
          bestSub = k;
        }
      }
      if (bestSubVal < chosenVal * 1.18 && bestSubVal < 0.18) {
        chosenTau = bestSub;
        chosenVal = bestSubVal;
      }
    }

    // Step 5: Sub-sample parabolic interpolation (< 0.5 cent jitter!)
    let refinedTau = chosenTau;
    if (chosenTau > minL && chosenTau < maxL) {
      const y0 = yin[chosenTau - 1];
      const y1 = yin[chosenTau];
      const y2 = yin[chosenTau + 1];
      const denom = 2 * (2 * y1 - y2 - y0);
      if (Math.abs(denom) > 1e-12) {
        const delta = Math.max(-0.5, Math.min(0.5, (y2 - y0) / denom));
        refinedTau = chosenTau + delta;
      }
    }

    const hz = this.decimRate / refinedTau;
    const conf = Math.max(0, Math.min(1, 1 - chosenVal));
    if (hz < 65 || hz > 680 || conf < 0.68) {
      return { hz: 0, conf };
    }
    return { hz, conf };
  }

  readLinear(idx) {
    const i0 = Math.floor(idx);
    const frac = idx - i0;
    const m = this.delayMask;
    const a = this.delayBuf[i0 & m];
    const b = this.delayBuf[(i0 + 1) & m];
    return a + (b - a) * frac;
  }

  updateTargetGrain(hz) {
    if (hz < 65) return;
    const period = sampleRate / hz;
    // Pick even integer number of pitch periods so dual Hann taps offset by 0.5*grain = integer*T0 (in-phase!)
    let mult = 4;
    if (hz < 115) mult = 2;
    else if (hz > 275) mult = 6;
    const desired = mult * period;
    const minG = Math.floor(0.017 * sampleRate);
    const maxG = Math.floor(0.032 * sampleRate);
    this.targetGrain = Math.max(minG, Math.min(maxG, desired));
  }

  process(inputs, outputs, parameters) {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || !input[0] || !output || !output[0]) {
      return true;
    }

    const inL = input[0];
    const blockLen = inL.length;

    // Detect discontinuous render quantum gaps (real audio-thread dropouts)
    if (this.expectedNextFrame >= 0 && currentFrame !== this.expectedNextFrame) {
      this.droppedQuanta++;
    }
    this.expectedNextFrame = currentFrame + blockLen;

    const isMonoIn = input.length === 1 || !input[1];
    const inR = isMonoIn ? inL : input[1];
    const outL = output[0];
    const outR = output.length > 1 ? output[1] : null;

    const enabled = parameters.enabled[0] > 0.5;
    const mix = enabled ? parameters.mix[0] / 100 : 0;

    // True zero-latency short-circuit bypass
    if (!enabled || mix <= 0.001) {
      outL.set(inL);
      if (outR) outR.set(isMonoIn ? inL : inR);

      let peak = 0;
      let sumSq = 0;
      for (let i = 0; i < blockLen; i++) {
        const a = inL[i];
        const abs = a < 0 ? -a : a;
        if (abs > peak) peak = abs;
        sumSq += a * a;
      }
      if (peak > this.blockPeak) this.blockPeak = peak;
      this.blockSumSq += sumSq;
      this.blockCount += blockLen;

      this.telemetryCounter += blockLen;
      if (this.telemetryCounter >= this.telemetryInterval) {
        this.telemetryCounter = 0;
        const msg = this.telemetryMsg;
        msg.detectedHz = 0;
        msg.targetHz = 0;
        msg.detectedMidi = 0;
        msg.targetMidi = 0;
        msg.centsOff = 0;
        msg.voiced = false;
        msg.confidence = 0;
        msg.peak = this.blockPeak;
        msg.rms = Math.sqrt(this.blockSumSq / Math.max(1, this.blockCount));
        msg.algoDelayMs = 0;
        msg.droppedQuanta = this.droppedQuanta;
        this.port.postMessage(msg);
        this.blockPeak = 0;
        this.blockSumSq = 0;
        this.blockCount = 0;
      }
      return true;
    }

    const retuneSpeedMs = parameters.retuneSpeedMs[0];
    const humanize = parameters.humanize[0] / 100;
    const formantAmt = parameters.formantPreserve[0] / 100;
    const metallicAmt = parameters.metallicCharacter[0] / 100;

    // Smooth exponential retune constant: 0ms => ~2.2ms lock (no click zipper), 16ms => warm digital lock
    const tauSec = retuneSpeedMs <= 0.5 ? 0.0022 : Math.max(0.0022, retuneSpeedMs * 0.001);
    const retuneAlpha = 1 - Math.exp(-1 / (tauSec * sampleRate));

    // Scale hysteresis tightens slightly for hard robotic snap and widens for smooth melodic singing
    const hysteresisSemi = retuneSpeedMs <= 2 ? 0.09 : 0.14 + Math.min(0.06, retuneSpeedMs * 0.0012);

    // Block-rate two-band formant preservation compensation
    const semiBlock = 12 * Math.log2(this.currentRatio);
    const useFormant = formantAmt > 0.01;
    const lowComp = useFormant
      ? Math.max(0.76, Math.min(1.30, Math.pow(2, (-semiBlock * 0.11 * formantAmt) / 6)))
      : 1;
    const midComp = useFormant
      ? Math.max(0.84, Math.min(1.18, Math.pow(2, (-semiBlock * 0.04 * formantAmt) / 6)))
      : 1;
    const highComp = useFormant
      ? Math.max(0.82, Math.min(1.22, Math.pow(2, (semiBlock * 0.06 * formantAmt) / 6)))
      : 1;

    const delayMask = this.delayMask;
    const delayBuf = this.delayBuf;
    const dsBuf = this.dsBuf;
    const dsMask = this.dsMask;
    const combBuf = this.combBuf;
    const combMask = this.combMask;
    const lpAlpha = this.lpAlpha;
    const fLowC = this.fLowCoeff;
    const fLowInv = 1 - fLowC;
    const fMidC = this.fMidCoeff;
    const fMidInv = 1 - fMidC;
    const gSlew = this.grainSlew;
    const cSlew = this.combDelaySlew;
    const doMetallic = metallicAmt > 0.01 && this.lastValidHz > 65;
    // Gentle glossy robotic sheen tuned to the corrected note (zero hollow cancellation)
    const sheenHz = this.targetHz > 65 ? this.targetHz : this.lastValidHz;
    const metallicBlend = metallicAmt * 0.22;
    const targetCombDelay = doMetallic
      ? Math.max(32, Math.min(this.combSize - 8, sampleRate / sheenHz))
      : this.combDelaySmooth;

    const algoDelayMs = ((this.grainSamples * 0.5 + 4) / sampleRate) * 1000;

    for (let i = 0; i < blockLen; i++) {
      const dryL = inL[i];
      const dryR = isMonoIn ? dryL : inR[i];
      const mono = isMonoIn ? dryL : 0.5 * (dryL + dryR);

      const absM = mono < 0 ? -mono : mono;
      if (absM > this.blockPeak) this.blockPeak = absM;
      this.blockSumSq += mono * mono;
      this.blockCount++;

      // Write audio delay line
      delayBuf[this.writeIdx] = mono;

      // Analysis-only DC block + 2-pole ~950Hz LP + 2x decimation
      const dcY = mono - this.lpDcPrevX + 0.992 * this.lpDcPrevY;
      this.lpDcPrevX = mono;
      this.lpDcPrevY = dcY;
      this.lpState1 += lpAlpha * (dcY - this.lpState1);
      this.lpState2 += lpAlpha * (this.lpState1 - this.lpState2);

      this.fullEnergyAcc += mono * mono;
      this.lowEnergyAcc += this.lpState2 * this.lpState2;
      this.energyCount++;

      this.decimAcc += this.lpState2;
      this.decimToggle++;
      if (this.decimToggle >= 2) {
        this.decimToggle = 0;
        dsBuf[this.dsIdx] = this.decimAcc * 0.5;
        this.dsIdx = (this.dsIdx + 1) & dsMask;
        this.decimAcc = 0;
      }

      this.hopCounter++;
      if (this.hopCounter >= this.hopSize) {
        this.hopCounter = 0;
        const det = this.detectPitchYin();
        this.confidence = det.conf;

        if (det.hz > 0) {
          this.unvoicedCount = 0;
          let acceptedHz = det.hz;

          // 2-frame jump confirmation guard against transient octave/harmonic flips
          if (this.lastValidHz > 65 && this.voicedHold > 0) {
            const semiJump = Math.abs(12 * Math.log2(det.hz / this.lastValidHz));
            if (semiJump > 7.5) {
              if (
                this.pendingJumpHz > 65 &&
                Math.abs(12 * Math.log2(det.hz / this.pendingJumpHz)) < 2.0
              ) {
                this.pendingJumpCount++;
              } else {
                this.pendingJumpHz = det.hz;
                this.pendingJumpCount = 1;
              }
              if (this.pendingJumpCount < 2) {
                acceptedHz = this.lastValidHz;
              } else {
                this.pendingJumpCount = 0;
                this.hist0 = acceptedHz;
                this.hist1 = acceptedHz;
                this.hist2 = acceptedHz;
                this.histCount = 3;
              }
            } else {
              this.pendingJumpCount = 0;
            }
          }

          // Median-of-3 smoothing removes isolated single-frame spikes without lagging slides
          this.hist2 = this.hist1;
          this.hist1 = this.hist0;
          this.hist0 = acceptedHz;
          if (this.histCount < 3) this.histCount++;
          const smoothHz =
            this.histCount >= 3
              ? this.median3(this.hist0, this.hist1, this.hist2)
              : acceptedHz;

          this.detectedHz = smoothHz;
          this.lastValidHz = smoothHz;
          this.voicedHold = 6;
          this.updateTargetGrain(smoothHz);

          const midi = this.freqToMidi(smoothHz);
          const snapped = this.snapMidiWithHysteresis(midi, hysteresisSemi);
          const targetHz = this.midiToFreq(snapped);
          this.detectedMidi = midi;
          this.targetMidi = snapped;
          this.targetHz = targetHz;
          this.centsOff = (midi - snapped) * 100;

          let ratio = targetHz / smoothHz;
          const absCents = this.centsOff < 0 ? -this.centsOff : this.centsOff;
          // Humanize preserves natural vibrato & micro-pitch expression on sustained notes
          if (humanize > 0 && absCents < 50) {
            const holdBoost = Math.min(1.0, this.noteHoldFrames / 16);
            const blend = (1 - absCents / 50) * humanize * (0.48 + 0.24 * holdBoost);
            ratio = 1 + (ratio - 1) * (1 - blend);
          }
          this.targetRatio = Math.max(0.75, Math.min(1.33, ratio));
        } else if (this.voicedHold > 0) {
          this.voicedHold--;
        } else {
          this.unvoicedCount++;
          if (this.unvoicedCount > 4) {
            this.hasLockedMidi = false;
            this.histCount = 0;
            this.pendingJumpCount = 0;
          }
          this.detectedHz = 0;
          this.targetHz = 0;
          this.targetRatio = 1.0;
          this.centsOff = 0;
        }
      }

      // Smooth grain size toward integer multiple of pitch period T0
      this.grainSamples += (this.targetGrain - this.grainSamples) * gSlew;
      const grain = this.grainSamples;

      // Smooth pitch ratio tracking
      this.currentRatio += (this.targetRatio - this.currentRatio) * retuneAlpha;

      // Consonant/unvoiced crossfade gate
      const gateTarget = this.detectedHz > 0 ? 1.0 : 0.0;
      const gAlpha = gateTarget > this.voicedGate ? this.gateAttack : this.gateRelease;
      this.voicedGate += (gateTarget - this.voicedGate) * gAlpha;

      // Phase-aligned dry reference tap (eliminates hollow 11ms static comb filter when mix < 100% or unvoiced!)
      const alignDelay = grain * 0.5 + 4;
      const alignedDry = this.readLinear(this.writeIdx - alignDelay);

      // Dual-tap pitch-synchronous Hann granular shifter
      const rate = 1 - this.currentRatio;
      this.phase += rate / grain;
      if (this.phase >= 1) this.phase -= 1;
      else if (this.phase < 0) this.phase += 1;

      const phase2 = this.phase >= 0.5 ? this.phase - 0.5 : this.phase + 0.5;
      const w1 = HANN_LUT[(this.phase * HANN_LUT_SIZE) & (HANN_LUT_SIZE - 1)];
      const w2 = HANN_LUT[(phase2 * HANN_LUT_SIZE) & (HANN_LUT_SIZE - 1)];

      const d1 = this.phase * grain;
      const d2 = phase2 * grain;
      let shifted =
        this.readLinear(this.writeIdx - 4 - d1) * w1 +
        this.readLinear(this.writeIdx - 4 - d2) * w2;

      // Two-band formant preservation (warm chest F1 + natural throat F2 + crisp air)
      if (useFormant) {
        this.fLowLp = fLowC * this.fLowLp + fLowInv * shifted;
        this.fMidLp = fMidC * this.fMidLp + fMidInv * shifted;
        const midBand = this.fMidLp - this.fLowLp;
        const highBand = shifted - this.fMidLp;
        shifted = this.fLowLp * lowComp + midBand * midComp + highBand * highComp;
      }

      // Slewed full-period glossy harmonic sheen (positive polarity preserves chest fundamental!)
      this.combDelaySmooth += (targetCombDelay - this.combDelaySmooth) * cSlew;
      let combOut = 0;
      if (doMetallic && this.voicedGate > 0.02) {
        const readPos = this.combWrite - this.combDelaySmooth;
        const ci0 = Math.floor(readPos);
        const cf = readPos - ci0;
        const cSample =
          combBuf[ci0 & combMask] * (1 - cf) + combBuf[(ci0 + 1) & combMask] * cf;
        // High-pass slightly + warm low-pass damping so sheen sits around airy vocal harmonics (no mud)
        const cHp = cSample - this.combHpPrev;
        this.combHpPrev = cSample;
        this.combLp = this.combLp * 0.58 + (cSample * 0.65 + cHp * 0.35) * 0.42;
        combOut = this.combLp * 0.16;
        combBuf[this.combWrite] = fastTanh(shifted + combOut);
        shifted = shifted + combOut * (metallicBlend * 2.2) * this.voicedGate;
      } else {
        combBuf[this.combWrite] = shifted;
      }
      this.combWrite = (this.combWrite + 1) & combMask;

      this.writeIdx = (this.writeIdx + 1) & delayMask;

      // Clean time-aligned crossfade: zero comb phasing, razor-sharp consonants!
      const effWet = mix * this.voicedGate;
      const outVal = alignedDry * (1 - effWet) + shifted * effWet;
      outL[i] = outVal;
      if (outR) {
        outR[i] = outVal;
      }
    }

    this.telemetryCounter += blockLen;
    if (this.telemetryCounter >= this.telemetryInterval) {
      this.telemetryCounter = 0;
      const msg = this.telemetryMsg;
      msg.detectedHz = this.detectedHz;
      msg.targetHz = this.targetHz;
      msg.detectedMidi = this.detectedMidi;
      msg.targetMidi = this.targetMidi;
      msg.centsOff = this.centsOff;
      msg.voiced = this.detectedHz > 0;
      msg.confidence = this.confidence;
      msg.peak = this.blockPeak;
      msg.rms = Math.sqrt(this.blockSumSq / Math.max(1, this.blockCount));
      msg.algoDelayMs = algoDelayMs;
      msg.droppedQuanta = this.droppedQuanta;
      this.port.postMessage(msg);
      this.blockPeak = 0;
      this.blockSumSq = 0;
      this.blockCount = 0;
    }

    return true;
  }
}

class CadenceTubeSaturation extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'enabled', defaultValue: 1, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'drive', defaultValue: 22, minValue: 0, maxValue: 100, automationRate: 'k-rate' },
      { name: 'warmth', defaultValue: 72, minValue: 0, maxValue: 100, automationRate: 'k-rate' },
      { name: 'mix', defaultValue: 28, minValue: 0, maxValue: 100, automationRate: 'k-rate' }
    ];
  }

  constructor() {
    super();
    this.lpL = 0;
    this.lpR = 0;
    // DC blocker prevents asymmetric tube clipping from shifting waveform center into compressor
    this.dcPrevXL = 0;
    this.dcPrevYL = 0;
    this.dcPrevXR = 0;
    this.dcPrevYR = 0;
    this.dcR = 1 - Math.exp((-2 * Math.PI * 16) / sampleRate);
    this.dcCoeff = Math.max(0.985, Math.min(0.9985, 1 - this.dcR));
  }

  process(inputs, outputs, parameters) {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || !input[0] || !output || !output[0]) return true;

    const enabled = parameters.enabled[0] > 0.5;
    const drive = parameters.drive[0] / 100;
    const warmth = parameters.warmth[0] / 100;
    const mix = enabled ? parameters.mix[0] / 100 : 0;

    const inL = input[0];
    const isMonoIn = input.length === 1 || !input[1];
    const inR = isMonoIn ? inL : input[1];
    const outL = output[0];
    const outR = output.length > 1 ? output[1] : null;

    if (!enabled || mix <= 0.001) {
      outL.set(inL);
      if (outR) outR.set(isMonoIn ? inL : inR);
      return true;
    }

    const k = 1 + drive * 4.6;
    const bias = 0.055 * drive;
    const biasOffset = fastTanh(k * bias);
    const invNorm = 1 / Math.max(0.6, fastTanh(k));
    const cutoff = 2600 + (1 - warmth) * 9800;
    const coeff = Math.exp((-2 * Math.PI * cutoff) / sampleRate);
    const invCoeff = 1 - coeff;
    const dryMix = 1 - mix;
    const dcC = this.dcCoeff;

    for (let i = 0; i < inL.length; i++) {
      const xl = inL[i];
      const dlRaw = (fastTanh(k * (xl + bias)) - biasOffset) * invNorm;
      const dl = dlRaw - this.dcPrevXL + dcC * this.dcPrevYL;
      this.dcPrevXL = dlRaw;
      this.dcPrevYL = dl;

      this.lpL = coeff * this.lpL + invCoeff * dl;
      const wl = this.lpL * 0.85 + dl * 0.15;
      const yl = xl * dryMix + wl * mix;
      outL[i] = yl;

      if (outR) {
        if (isMonoIn) {
          outR[i] = yl;
        } else {
          const xr = inR[i];
          const drRaw = (fastTanh(k * (xr + bias)) - biasOffset) * invNorm;
          const dr = drRaw - this.dcPrevXR + dcC * this.dcPrevYR;
          this.dcPrevXR = drRaw;
          this.dcPrevYR = dr;

          this.lpR = coeff * this.lpR + invCoeff * dr;
          const wr = this.lpR * 0.85 + dr * 0.15;
          outR[i] = xr * dryMix + wr * mix;
        }
      }
    }

    return true;
  }
}

class CadencePcmRecorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.isRecording = false;
    this.waitingForStart = false;
    this.targetStartCtxTime = 0;
    this.actualStartCtxTime = -1;
    this.samplesCaptured = 0;
    this.chunkSize = 4096;
    this.bufferL = new Float32Array(this.chunkSize);
    this.writeOffset = 0;

    // Continuous hardware/audio-thread dropout watchdog
    this.expectedNextFrame = -1;
    this.droppedQuanta = 0;
    this.statsCounter = 0;
    this.statsInterval = Math.floor(sampleRate / 4); // 4 Hz diagnostics

    this.port.onmessage = (event) => {
      const msg = event.data;
      if (!msg) return;
      if (msg.type === 'start') {
        this.writeOffset = 0;
        this.samplesCaptured = 0;
        this.actualStartCtxTime = -1;
        this.targetStartCtxTime = typeof msg.targetStartCtxTime === 'number' ? msg.targetStartCtxTime : currentTime;
        this.waitingForStart = true;
        this.isRecording = false;
      } else if (msg.type === 'stop') {
        if (this.writeOffset > 0) {
          const finalChunk = this.bufferL.slice(0, this.writeOffset);
          this.port.postMessage({ type: 'chunk', samples: finalChunk }, [finalChunk.buffer]);
          this.writeOffset = 0;
        }
        const actualStart = this.actualStartCtxTime >= 0 ? this.actualStartCtxTime : currentTime;
        this.isRecording = false;
        this.waitingForStart = false;
        this.port.postMessage({
          type: 'stopped',
          targetStartCtxTime: this.targetStartCtxTime,
          actualStartCtxTime: actualStart,
          samplesCaptured: this.samplesCaptured,
          droppedQuanta: this.droppedQuanta
        });
      } else if (msg.type === 'resetStats') {
        this.droppedQuanta = 0;
      }
    };
  }

  process(inputs, outputs) {
    const input = inputs[0];
    const blockLen = input && input[0] ? input[0].length : 128;

    if (this.expectedNextFrame >= 0 && currentFrame !== this.expectedNextFrame) {
      this.droppedQuanta++;
    }
    this.expectedNextFrame = currentFrame + blockLen;

    this.statsCounter += blockLen;
    if (this.statsCounter >= this.statsInterval) {
      this.statsCounter = 0;
      this.port.postMessage({
        type: 'health',
        droppedQuanta: this.droppedQuanta,
        ctxTime: currentTime
      });
    }

    if (input && input[0]) {
      const inL = input[0];
      const inR = input.length > 1 ? input[1] : null;
      const blockEndCtxTime = currentTime + blockLen / sampleRate;

      let startSample = 0;
      if (this.waitingForStart) {
        if (blockEndCtxTime >= this.targetStartCtxTime) {
          const offsetSec = Math.max(0, this.targetStartCtxTime - currentTime);
          startSample = Math.min(blockLen - 1, Math.round(offsetSec * sampleRate));
          this.actualStartCtxTime = currentTime + startSample / sampleRate;
          this.waitingForStart = false;
          this.isRecording = true;
        }
      }

      if (this.isRecording) {
        for (let i = startSample; i < blockLen; i++) {
          this.bufferL[this.writeOffset++] = inR ? 0.5 * (inL[i] + inR[i]) : inL[i];
          this.samplesCaptured++;
          if (this.writeOffset >= this.chunkSize) {
            const chunk = this.bufferL.slice(0);
            this.port.postMessage({ type: 'chunk', samples: chunk }, [chunk.buffer]);
            this.writeOffset = 0;
          }
        }
      }
    }

    // Keep output strictly silent
    const output = outputs[0];
    if (output && output[0]) {
      output[0].fill(0);
      if (output.length > 1 && output[1]) output[1].fill(0);
    }
    return true;
  }
}

class CadenceNoiseGate extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'enabled', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'thresholdDb', defaultValue: -48, minValue: -70, maxValue: -20, automationRate: 'k-rate' },
      { name: 'reductionDb', defaultValue: -32, minValue: -60, maxValue: 0, automationRate: 'k-rate' }
    ];
  }

  constructor() {
    super();
    this.env = 0;
    this.gain = 1;
    this.holdCtr = 0;
    this.envAtt = 1 - Math.exp(-1 / (0.002 * sampleRate));
    this.envRel = 1 - Math.exp(-1 / (0.06 * sampleRate));
    this.gAtt = 1 - Math.exp(-1 / (0.004 * sampleRate));
    this.gRel = 1 - Math.exp(-1 / (0.11 * sampleRate));
    this.holdSamples = Math.floor(0.055 * sampleRate);
  }

  process(inputs, outputs, parameters) {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || !input[0] || !output || !output[0]) return true;

    const inL = input[0];
    const outL = output[0];
    const outR = output.length > 1 ? output[1] : null;
    const enabled = parameters.enabled[0] > 0.5;
    if (!enabled) {
      outL.set(inL);
      if (outR) outR.set(input[1] || inL);
      this.gain = 1;
      return true;
    }

    const threshLin = Math.pow(10, parameters.thresholdDb[0] / 20);
    const floorGain = Math.pow(10, Math.min(0, parameters.reductionDb[0]) / 20);
    const inR = input.length > 1 && input[1] ? input[1] : inL;

    for (let i = 0; i < inL.length; i++) {
      const xl = inL[i];
      const abs = xl < 0 ? -xl : xl;
      this.env += (abs - this.env) * (abs > this.env ? this.envAtt : this.envRel);
      let target = floorGain;
      if (this.env >= threshLin) {
        target = 1;
        this.holdCtr = this.holdSamples;
      } else if (this.holdCtr > 0) {
        target = 1;
        this.holdCtr--;
      }
      this.gain += (target - this.gain) * (target > this.gain ? this.gAtt : this.gRel);
      outL[i] = xl * this.gain;
      if (outR) outR[i] = inR[i] * this.gain;
    }
    return true;
  }
}

class CadenceDeEsser extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'enabled', defaultValue: 1, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'thresholdDb', defaultValue: -22, minValue: -42, maxValue: -6, automationRate: 'k-rate' },
      { name: 'amount', defaultValue: 35, minValue: 0, maxValue: 100, automationRate: 'k-rate' },
      { name: 'frequencyHz', defaultValue: 6500, minValue: 4000, maxValue: 9500, automationRate: 'k-rate' }
    ];
  }

  constructor() {
    super();
    this.x1 = 0; this.x2 = 0; this.y1 = 0; this.y2 = 0;
    this.env = 0;
    this.lastFreq = -1;
    this.b0 = 0; this.b2 = 0; this.a1 = 0; this.a2 = 0;
    this.envAtt = 1 - Math.exp(-1 / (0.0015 * sampleRate));
    this.envRel = 1 - Math.exp(-1 / (0.045 * sampleRate));
  }

  updateFilter(freqHz) {
    const freq = Math.max(3500, Math.min(Math.min(11000, sampleRate * 0.42), freqHz));
    if (Math.abs(freq - this.lastFreq) < 5) return;
    this.lastFreq = freq;
    const w0 = (2 * Math.PI * freq) / sampleRate;
    const alpha = Math.sin(w0) / (2 * 2.1);
    const cosW0 = Math.cos(w0);
    const a0 = 1 + alpha;
    this.b0 = alpha / a0;
    this.b2 = -alpha / a0;
    this.a1 = (-2 * cosW0) / a0;
    this.a2 = (1 - alpha) / a0;
  }

  process(inputs, outputs, parameters) {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || !input[0] || !output || !output[0]) return true;

    const inL = input[0];
    const outL = output[0];
    const outR = output.length > 1 ? output[1] : null;
    const enabled = parameters.enabled[0] > 0.5;
    const amt = enabled ? Math.max(0, Math.min(1, parameters.amount[0] / 100)) : 0;
    if (!enabled || amt <= 0.001) {
      outL.set(inL);
      if (outR) outR.set(input[1] || inL);
      return true;
    }

    this.updateFilter(parameters.frequencyHz[0]);
    const threshLin = Math.pow(10, parameters.thresholdDb[0] / 20);
    const maxAtten = amt * 0.85;
    const b0 = this.b0;
    const b2 = this.b2;
    const a1 = this.a1;
    const a2 = this.a2;

    for (let i = 0; i < inL.length; i++) {
      const x0 = inL[i];
      const sib = b0 * x0 + b2 * this.x2 - a1 * this.y1 - a2 * this.y2;
      this.x2 = this.x1; this.x1 = x0;
      this.y2 = this.y1; this.y1 = sib;

      const absSib = sib < 0 ? -sib : sib;
      this.env += (absSib - this.env) * (absSib > this.env ? this.envAtt : this.envRel);
      let reduc = 0;
      if (this.env > threshLin) {
        const ratioOver = (this.env - threshLin) / Math.max(1e-6, this.env);
        reduc = Math.min(maxAtten, ratioOver * maxAtten * 1.45);
      }
      const outVal = x0 - sib * reduc;
      outL[i] = outVal;
      if (outR) outR[i] = outVal;
    }
    return true;
  }
}

registerProcessor('cadence-pitch-corrector', CadencePitchCorrector);
registerProcessor('cadence-tube-saturation', CadenceTubeSaturation);
registerProcessor('cadence-noise-gate', CadenceNoiseGate);
registerProcessor('cadence-de-esser', CadenceDeEsser);
registerProcessor('cadence-pcm-recorder', CadencePcmRecorder);
`;

let cachedWorkletUrl: string | null = null;

export function getVocalWorkletUrl(): string {
  if (!cachedWorkletUrl) {
    const blob = new Blob([VOCAL_WORKLET_CODE], { type: 'application/javascript' });
    cachedWorkletUrl = URL.createObjectURL(blob);
  }
  return cachedWorkletUrl;
}
