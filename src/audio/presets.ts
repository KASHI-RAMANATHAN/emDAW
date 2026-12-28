import {
  DeEsserParams,
  GateParams,
  ProjectData,
  VocalBusSettings,
  VocalChainParams,
  VocalPreset,
} from '../types/daw';

export const DEFAULT_VOCAL_BUS: VocalBusSettings = {
  volume: 1.0,
  muted: false,
  compEnabled: false,
  compThresholdDb: -16,
  compRatio: 2.2,
};

export function resolveVocalBus(project?: Pick<ProjectData, 'vocalBus'> | null): VocalBusSettings {
  return project?.vocalBus
    ? { ...DEFAULT_VOCAL_BUS, ...project.vocalBus }
    : { ...DEFAULT_VOCAL_BUS };
}

export const DEFAULT_GATE_PARAMS: GateParams = {
  enabled: false,
  thresholdDb: -48,
  reductionDb: -32,
};

export const DEFAULT_DEESSER_PARAMS: DeEsserParams = {
  enabled: true,
  thresholdDb: -22,
  amount: 35,
  frequencyHz: 6500,
};

export function resolveGateParams(params: VocalChainParams): GateParams {
  return params.gate ? { ...DEFAULT_GATE_PARAMS, ...params.gate } : { ...DEFAULT_GATE_PARAMS };
}

export function resolveDeEsserParams(params: VocalChainParams): DeEsserParams {
  return params.deEsser
    ? { ...DEFAULT_DEESSER_PARAMS, ...params.deEsser }
    : { ...DEFAULT_DEESSER_PARAMS };
}

export const WARM_ROBOTIC_LEAD_PARAMS: VocalChainParams = {
  pitch: {
    enabled: true,
    key: 'C',
    scale: 'minor',
    retuneSpeedMs: 16,
    humanize: 28,
    mix: 100,
    formantPreserve: 92,
    metallicCharacter: 18,
  },
  eq: {
    enabled: true,
    highPassHz: 85,
    lowGainDb: -0.5,
    midGainDb: -2.5,
    presenceGainDb: 2.2,
    airGainDb: 2.0,
  },
  compressor: {
    enabled: true,
    thresholdDb: -18,
    ratio: 3.6,
    attackMs: 12,
    releaseMs: 140,
    kneeDb: 10,
    makeupDb: 3.0,
  },
  saturation: {
    enabled: true,
    drive: 22,
    warmth: 72,
    mix: 28,
  },
  reverb: {
    enabled: true,
    decaySec: 1.55,
    preDelayMs: 28,
    damping: 62,
    mix: 18,
  },
  delay: {
    enabled: true,
    division: '1/8',
    feedback: 24,
    tone: 46,
    pingPong: true,
    mix: 12,
  },
  gate: { ...DEFAULT_GATE_PARAMS },
  deEsser: { ...DEFAULT_DEESSER_PARAMS },
};

export const FACTORY_PRESETS: VocalPreset[] = [
  {
    id: 'warm-robotic-lead',
    name: 'Warm Robotic Lead',
    description:
      'Smooth, warm, digitally locked-in male vocal: 16ms retune with 28% humanize, 100% phase-clean mix, 92% formant preservation, subtle glossy sheen, warm tape saturation, gentle 3.6:1 glue, and tucked plate/echo.',
    isFactory: true,
    params: WARM_ROBOTIC_LEAD_PARAMS,
  },
  {
    id: 'melodic-trap-lead',
    name: 'Melodic Trap Lead',
    description:
      'Tighter 8ms modern melodic lock with preserved chest body, controlled metallic polish, punchy presence, and dotted-8th ping-pong delay.',
    isFactory: true,
    params: {
      pitch: {
        enabled: true,
        key: 'C',
        scale: 'minor',
        retuneSpeedMs: 8,
        humanize: 14,
        mix: 100,
        formantPreserve: 86,
        metallicCharacter: 26,
      },
      eq: {
        enabled: true,
        highPassHz: 95,
        lowGainDb: -1.0,
        midGainDb: -2.8,
        presenceGainDb: 2.8,
        airGainDb: 2.6,
      },
      compressor: {
        enabled: true,
        thresholdDb: -19,
        ratio: 4.5,
        attackMs: 8,
        releaseMs: 115,
        kneeDb: 8,
        makeupDb: 3.8,
      },
      saturation: {
        enabled: true,
        drive: 26,
        warmth: 64,
        mix: 32,
      },
      reverb: {
        enabled: true,
        decaySec: 1.75,
        preDelayMs: 32,
        damping: 56,
        mix: 20,
      },
      delay: {
        enabled: true,
        division: '1/8d',
        feedback: 30,
        tone: 44,
        pingPong: true,
        mix: 17,
      },
    },
  },
  {
    id: 'hard-tune-hook',
    name: 'Hard Tune Hook',
    description:
      'Crisp 2ms robotic Auto-Tune lock with pronounced harmonic sheen, bright top-end air, and wider rhythmic delay for hooks and ad-libs.',
    isFactory: true,
    params: {
      pitch: {
        enabled: true,
        key: 'C',
        scale: 'minor',
        retuneSpeedMs: 2,
        humanize: 4,
        mix: 100,
        formantPreserve: 76,
        metallicCharacter: 44,
      },
      eq: {
        enabled: true,
        highPassHz: 95,
        lowGainDb: -1.8,
        midGainDb: -2.5,
        presenceGainDb: 3.2,
        airGainDb: 3.0,
      },
      compressor: {
        enabled: true,
        thresholdDb: -20,
        ratio: 5.0,
        attackMs: 6,
        releaseMs: 95,
        kneeDb: 6,
        makeupDb: 4.2,
      },
      saturation: {
        enabled: true,
        drive: 30,
        warmth: 58,
        mix: 36,
      },
      reverb: {
        enabled: true,
        decaySec: 1.9,
        preDelayMs: 34,
        damping: 50,
        mix: 24,
      },
      delay: {
        enabled: true,
        division: '1/8d',
        feedback: 34,
        tone: 48,
        pingPong: true,
        mix: 20,
      },
    },
  },
  {
    id: 'silky-pop-polish',
    name: 'Silky Pop Polish',
    description:
      'Radio-ready melodic polish: smooth 24ms retune, open air shelf, subtle harmonic warmth, and tight short plate space.',
    isFactory: true,
    params: {
      pitch: {
        enabled: true,
        key: 'C',
        scale: 'major',
        retuneSpeedMs: 24,
        humanize: 34,
        mix: 100,
        formantPreserve: 95,
        metallicCharacter: 8,
      },
      eq: {
        enabled: true,
        highPassHz: 90,
        lowGainDb: -0.5,
        midGainDb: -1.8,
        presenceGainDb: 2.2,
        airGainDb: 3.0,
      },
      compressor: {
        enabled: true,
        thresholdDb: -17,
        ratio: 3.2,
        attackMs: 14,
        releaseMs: 130,
        kneeDb: 10,
        makeupDb: 2.8,
      },
      saturation: {
        enabled: true,
        drive: 16,
        warmth: 70,
        mix: 22,
      },
      reverb: {
        enabled: true,
        decaySec: 1.25,
        preDelayMs: 22,
        damping: 58,
        mix: 16,
      },
      delay: {
        enabled: true,
        division: '1/4',
        feedback: 20,
        tone: 52,
        pingPong: true,
        mix: 9,
      },
    },
  },
  {
    id: 'clean-studio-vocal',
    name: 'Clean Studio Vocal',
    description:
      'Transparent pitch polish with gentle 38ms retune, natural vibrato preservation, light bus compression, and subtle room glue.',
    isFactory: true,
    params: {
      pitch: {
        enabled: true,
        key: 'C',
        scale: 'minor',
        retuneSpeedMs: 38,
        humanize: 48,
        mix: 85,
        formantPreserve: 96,
        metallicCharacter: 0,
      },
      eq: {
        enabled: true,
        highPassHz: 80,
        lowGainDb: 0.0,
        midGainDb: -1.2,
        presenceGainDb: 1.8,
        airGainDb: 1.5,
      },
      compressor: {
        enabled: true,
        thresholdDb: -16,
        ratio: 2.8,
        attackMs: 15,
        releaseMs: 145,
        kneeDb: 12,
        makeupDb: 2.2,
      },
      saturation: {
        enabled: true,
        drive: 12,
        warmth: 76,
        mix: 16,
      },
      reverb: {
        enabled: true,
        decaySec: 0.95,
        preDelayMs: 18,
        damping: 64,
        mix: 13,
      },
      delay: {
        enabled: false,
        division: '1/4',
        feedback: 16,
        tone: 55,
        pingPong: false,
        mix: 8,
      },
    },
  },
  {
    id: 'intimate-warm-rnb',
    name: 'Intimate Warm R&B',
    description:
      'Silky close-mic vocal with soft tube body, mellow highs, expressive vibrato preservation, and lush dark plate.',
    isFactory: true,
    params: {
      pitch: {
        enabled: true,
        key: 'C',
        scale: 'minor',
        retuneSpeedMs: 26,
        humanize: 36,
        mix: 100,
        formantPreserve: 94,
        metallicCharacter: 10,
      },
      eq: {
        enabled: true,
        highPassHz: 75,
        lowGainDb: 1.0,
        midGainDb: -1.5,
        presenceGainDb: 1.5,
        airGainDb: 1.2,
      },
      compressor: {
        enabled: true,
        thresholdDb: -19,
        ratio: 3.4,
        attackMs: 13,
        releaseMs: 165,
        kneeDb: 12,
        makeupDb: 3.0,
      },
      saturation: {
        enabled: true,
        drive: 26,
        warmth: 80,
        mix: 32,
      },
      reverb: {
        enabled: true,
        decaySec: 2.1,
        preDelayMs: 30,
        damping: 72,
        mix: 24,
      },
      delay: {
        enabled: true,
        division: '1/4',
        feedback: 28,
        tone: 38,
        pingPong: true,
        mix: 14,
      },
    },
  },
  {
    id: 'dry-tracking',
    name: 'Dry Tracking',
    description:
      'Minimal-overhead monitoring chain with desk-rumble high-pass and gentle protective compression only.',
    isFactory: true,
    params: {
      pitch: {
        enabled: false,
        key: 'C',
        scale: 'minor',
        retuneSpeedMs: 16,
        humanize: 28,
        mix: 100,
        formantPreserve: 92,
        metallicCharacter: 0,
      },
      eq: {
        enabled: true,
        highPassHz: 80,
        lowGainDb: 0,
        midGainDb: 0,
        presenceGainDb: 0,
        airGainDb: 0,
      },
      compressor: {
        enabled: true,
        thresholdDb: -14,
        ratio: 2.5,
        attackMs: 10,
        releaseMs: 100,
        kneeDb: 8,
        makeupDb: 1.5,
      },
      saturation: {
        enabled: false,
        drive: 0,
        warmth: 68,
        mix: 0,
      },
      reverb: {
        enabled: false,
        decaySec: 1.2,
        preDelayMs: 20,
        damping: 60,
        mix: 0,
      },
      delay: {
        enabled: false,
        division: '1/8',
        feedback: 20,
        tone: 48,
        pingPong: false,
        mix: 0,
      },
    },
  },
];

export function cloneVocalChain(params: VocalChainParams): VocalChainParams {
  return {
    pitch: { ...params.pitch },
    eq: { ...params.eq },
    compressor: { ...params.compressor },
    saturation: { ...params.saturation },
    reverb: { ...params.reverb },
    delay: { ...params.delay },
    gate: resolveGateParams(params),
    deEsser: resolveDeEsserParams(params),
  };
}

export function isVocalChainEqual(a: VocalChainParams, b: VocalChainParams): boolean {
  const numEq = (x: number, y: number) => Math.abs(x - y) < 0.001;
  const ga = resolveGateParams(a);
  const gb = resolveGateParams(b);
  const da = resolveDeEsserParams(a);
  const db = resolveDeEsserParams(b);
  return (
    a.pitch.enabled === b.pitch.enabled &&
    a.pitch.key === b.pitch.key &&
    a.pitch.scale === b.pitch.scale &&
    numEq(a.pitch.retuneSpeedMs, b.pitch.retuneSpeedMs) &&
    numEq(a.pitch.humanize, b.pitch.humanize) &&
    numEq(a.pitch.mix, b.pitch.mix) &&
    numEq(a.pitch.formantPreserve, b.pitch.formantPreserve) &&
    numEq(a.pitch.metallicCharacter, b.pitch.metallicCharacter) &&
    a.eq.enabled === b.eq.enabled &&
    numEq(a.eq.highPassHz, b.eq.highPassHz) &&
    numEq(a.eq.lowGainDb, b.eq.lowGainDb) &&
    numEq(a.eq.midGainDb, b.eq.midGainDb) &&
    numEq(a.eq.presenceGainDb, b.eq.presenceGainDb) &&
    numEq(a.eq.airGainDb, b.eq.airGainDb) &&
    a.compressor.enabled === b.compressor.enabled &&
    numEq(a.compressor.thresholdDb, b.compressor.thresholdDb) &&
    numEq(a.compressor.ratio, b.compressor.ratio) &&
    numEq(a.compressor.attackMs, b.compressor.attackMs) &&
    numEq(a.compressor.releaseMs, b.compressor.releaseMs) &&
    numEq(a.compressor.kneeDb, b.compressor.kneeDb) &&
    numEq(a.compressor.makeupDb, b.compressor.makeupDb) &&
    a.saturation.enabled === b.saturation.enabled &&
    numEq(a.saturation.drive, b.saturation.drive) &&
    numEq(a.saturation.warmth, b.saturation.warmth) &&
    numEq(a.saturation.mix, b.saturation.mix) &&
    a.reverb.enabled === b.reverb.enabled &&
    numEq(a.reverb.decaySec, b.reverb.decaySec) &&
    numEq(a.reverb.preDelayMs, b.reverb.preDelayMs) &&
    numEq(a.reverb.damping, b.reverb.damping) &&
    numEq(a.reverb.mix, b.reverb.mix) &&
    a.delay.enabled === b.delay.enabled &&
    a.delay.division === b.delay.division &&
    numEq(a.delay.feedback, b.delay.feedback) &&
    numEq(a.delay.tone, b.delay.tone) &&
    a.delay.pingPong === b.delay.pingPong &&
    numEq(a.delay.mix, b.delay.mix) &&
    ga.enabled === gb.enabled &&
    numEq(ga.thresholdDb, gb.thresholdDb) &&
    numEq(ga.reductionDb, gb.reductionDb) &&
    da.enabled === db.enabled &&
    numEq(da.thresholdDb, db.thresholdDb) &&
    numEq(da.amount, db.amount) &&
    numEq(da.frequencyHz, db.frequencyHz)
  );
}
