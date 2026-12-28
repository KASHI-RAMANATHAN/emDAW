import { DelayDivision, MusicalKey, MusicalScale } from '../types/daw';

export const MUSICAL_KEYS: MusicalKey[] = [
  'C',
  'C#',
  'D',
  'D#',
  'E',
  'F',
  'F#',
  'G',
  'G#',
  'A',
  'A#',
  'B',
];

export const SCALE_DEFINITIONS: Record<
  MusicalScale,
  { label: string; intervals: number[] }
> = {
  chromatic: {
    label: 'Chromatic',
    intervals: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
  },
  major: {
    label: 'Major',
    intervals: [0, 2, 4, 5, 7, 9, 11],
  },
  minor: {
    label: 'Natural Minor',
    intervals: [0, 2, 3, 5, 7, 8, 10],
  },
  harmonicMinor: {
    label: 'Harmonic Minor',
    intervals: [0, 2, 3, 5, 7, 8, 11],
  },
  melodicMinor: {
    label: 'Melodic Minor',
    intervals: [0, 2, 3, 5, 7, 9, 11],
  },
  pentatonicMajor: {
    label: 'Major Pentatonic',
    intervals: [0, 2, 4, 7, 9],
  },
  pentatonicMinor: {
    label: 'Minor Pentatonic',
    intervals: [0, 3, 5, 7, 10],
  },
  dorian: {
    label: 'Dorian',
    intervals: [0, 2, 3, 5, 7, 9, 10],
  },
};

export const SCALE_LIST: MusicalScale[] = [
  'minor',
  'major',
  'chromatic',
  'harmonicMinor',
  'melodicMinor',
  'pentatonicMinor',
  'pentatonicMajor',
  'dorian',
];

export const DELAY_DIVISIONS: { value: DelayDivision; label: string; beats: number }[] = [
  { value: '1/16', label: '1/16', beats: 0.25 },
  { value: '1/8', label: '1/8', beats: 0.5 },
  { value: '1/8d', label: '1/8 Dotted', beats: 0.75 },
  { value: '1/4', label: '1/4', beats: 1.0 },
  { value: '1/4d', label: '1/4 Dotted', beats: 1.5 },
];

export function keyToSemitone(key: MusicalKey): number {
  return Math.max(0, MUSICAL_KEYS.indexOf(key));
}

export function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export function freqToMidi(freq: number): number {
  if (freq <= 0) return 0;
  return 69 + 12 * Math.log2(freq / 440);
}

export function midiToNoteName(midi: number): string {
  if (midi <= 0 || !Number.isFinite(midi)) return '--';
  const rounded = Math.round(midi);
  const name = MUSICAL_KEYS[((rounded % 12) + 12) % 12];
  const octave = Math.floor(rounded / 12) - 1;
  return `${name}${octave}`;
}

export function snapMidiToScale(
  midi: number,
  key: MusicalKey,
  scale: MusicalScale
): number {
  if (midi <= 0 || !Number.isFinite(midi)) return 0;
  const root = keyToSemitone(key);
  const intervals = SCALE_DEFINITIONS[scale].intervals;
  let bestMidi = Math.round(midi);
  let bestDist = Infinity;
  const baseOctave = Math.floor(midi / 12) - 1;

  for (let oct = baseOctave; oct <= baseOctave + 2; oct++) {
    for (let i = 0; i < intervals.length; i++) {
      const candidate = oct * 12 + root + intervals[i];
      const dist = Math.abs(candidate - midi);
      if (dist < bestDist) {
        bestDist = dist;
        bestMidi = candidate;
      }
    }
  }
  return bestMidi;
}

export function getScaleMask(key: MusicalKey, scale: MusicalScale): number[] {
  const root = keyToSemitone(key);
  const mask = new Array(12).fill(0);
  for (const interval of SCALE_DEFINITIONS[scale].intervals) {
    mask[(root + interval) % 12] = 1;
  }
  return mask;
}

export function delayDivisionToSeconds(division: DelayDivision, bpm: number): number {
  const safeBpm = Math.max(40, Math.min(240, bpm || 120));
  const entry = DELAY_DIVISIONS.find((d) => d.value === division) ?? DELAY_DIVISIONS[1];
  return (60 / safeBpm) * entry.beats;
}

export function linearToDb(gain: number): number {
  if (gain <= 0.0001) return -60;
  return 20 * Math.log10(gain);
}

export function dbToLinear(db: number): number {
  if (db <= -59.5) return 0;
  return Math.pow(10, db / 20);
}

export function formatDb(gain: number): string {
  if (gain <= 0.0001) return '-∞';
  const db = linearToDb(gain);
  return `${db > 0 ? '+' : ''}${db.toFixed(1)}`;
}

export function formatTimecode(seconds: number): string {
  const s = Math.max(0, seconds);
  const mins = Math.floor(s / 60);
  const secs = Math.floor(s % 60);
  const ms = Math.floor((s - Math.floor(s)) * 100);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(ms).padStart(2, '0')}`;
}

export function formatBarBeat(
  seconds: number,
  bpm: number,
  timeSigTop: number
): string {
  const safeBpm = Math.max(40, bpm || 120);
  const totalBeats = Math.max(0, seconds) * (safeBpm / 60);
  const bar = Math.floor(totalBeats / timeSigTop) + 1;
  const beat = Math.floor(totalBeats % timeSigTop) + 1;
  const sub = Math.floor((totalBeats - Math.floor(totalBeats)) * 4) + 1;
  return `${String(bar).padStart(2, '0')}.${beat}.${sub}`;
}
