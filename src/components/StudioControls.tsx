import React from 'react';
import { MeterLevels, PitchTelemetry } from '../types/daw';
import { midiToNoteName } from '../audio/musicTheory';

interface ParamSliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  defaultValue?: number;
  unit?: string;
  formatValue?: (v: number) => string;
  accent?: 'amber' | 'neutral';
  onChange: (value: number) => void;
  disabled?: boolean;
}

export const ParamSlider: React.FC<ParamSliderProps> = ({
  label,
  value,
  min,
  max,
  step = 1,
  defaultValue,
  unit = '',
  formatValue,
  accent = 'amber',
  onChange,
  disabled = false,
}) => {
  const display = formatValue ? formatValue(value) : `${value}${unit}`;
  const pct = Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100));

  return (
    <div className={`flex flex-col gap-1 ${disabled ? 'opacity-40 pointer-events-none' : ''}`}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-normal text-[#8b929e] truncate">
          {label}
        </span>
        <span
          className="text-[11px] font-mono tabular-nums text-[#dfe3ea] shrink-0"
          title={defaultValue !== undefined ? 'Double-click slider to reset' : undefined}
        >
          {display}
        </span>
      </div>
      <div className="relative flex items-center h-3.5">
        <div className="absolute inset-x-0 h-[2px] rounded-full bg-[#22262f] pointer-events-none">
          <div
            className={`h-full rounded-full ${accent === 'amber' ? 'bg-[#e8a33a]' : 'bg-[#646d7c]'}`}
            style={{ width: `${pct}%` }}
          />
        </div>
        <input
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          onChange={(e) => onChange(parseFloat(e.target.value))}
          onDoubleClick={() => {
            if (defaultValue !== undefined) onChange(defaultValue);
          }}
          aria-label={label}
          className={`studio-slider relative w-full z-10 ${accent === 'amber' ? 'studio-slider-amber' : ''}`}
        />
      </div>
    </div>
  );
};

interface LevelMeterProps {
  levels: MeterLevels;
  orientation?: 'vertical' | 'horizontal';
  className?: string;
  onClearClip?: () => void;
}

export const LevelMeter: React.FC<LevelMeterProps> = ({
  levels,
  orientation = 'horizontal',
  className = '',
  onClearClip,
}) => {
  const toPct = (lin: number) => {
    if (lin <= 0.002) return 0;
    const db = 20 * Math.log10(lin);
    return Math.max(0, Math.min(100, ((db + 48) / 48) * 100));
  };

  const peakPct = toPct(levels.peak);
  const rmsPct = toPct(levels.rms);
  const colorClass = levels.clipped
    ? 'bg-[#e04f4f]'
    : peakPct > 86
    ? 'bg-[#e8a33a]'
    : 'bg-[#38b77e]';

  if (orientation === 'vertical') {
    return (
      <div
        onClick={levels.clipped && onClearClip ? onClearClip : undefined}
        title={levels.clipped && onClearClip ? 'Clipped — click to clear latch' : undefined}
        className={`relative w-1.5 bg-[#111318] rounded-full overflow-hidden ${
          levels.clipped && onClearClip ? 'cursor-pointer ring-1 ring-[#e04f4f]/80' : ''
        } ${className}`}
        aria-hidden={!onClearClip}
      >
        <div
          className={`absolute bottom-0 inset-x-0 transition-[height] duration-75 ${colorClass} opacity-40`}
          style={{ height: `${peakPct}%` }}
        />
        <div
          className={`absolute bottom-0 inset-x-0 transition-[height] duration-75 ${colorClass}`}
          style={{ height: `${rmsPct}%` }}
        />
        {levels.clipped && <div className="absolute top-0 inset-x-0 h-1 bg-[#ff4a4a]" />}
        <div className="absolute inset-x-0 top-[12.5%] h-px bg-[#262b34]" />
      </div>
    );
  }

  return (
    <div
      className={`relative h-1.5 bg-[#14171d] rounded-full overflow-hidden ${className}`}
      aria-hidden="true"
    >
      <div
        className={`absolute left-0 inset-y-0 transition-[width] duration-75 ${colorClass} opacity-40`}
        style={{ width: `${peakPct}%` }}
      />
      <div
        className={`absolute left-0 inset-y-0 transition-[width] duration-75 ${colorClass}`}
        style={{ width: `${rmsPct}%` }}
      />
    </div>
  );
};

interface PitchTunerDisplayProps {
  telemetry: PitchTelemetry;
  enabled: boolean;
}

export const PitchTunerDisplay: React.FC<PitchTunerDisplayProps> = ({ telemetry, enabled }) => {
  const voiced = telemetry.voiced && telemetry.detectedHz > 0;
  const noteIn = voiced ? midiToNoteName(telemetry.detectedMidi) : '--';
  const noteTarget = voiced ? midiToNoteName(telemetry.targetMidi) : '--';
  const clampedCents = Math.max(-50, Math.min(50, telemetry.centsOff));
  const indicatorLeft = 50 + clampedCents * 0.9;
  const onPitch = voiced && Math.abs(telemetry.centsOff) <= 8;

  return (
    <div className="bg-[#0a0b0e] rounded px-2.5 py-2 flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-baseline gap-2">
          <span className="font-mono tabular-nums text-[13px] font-medium text-[#eceef2] min-w-[26px]">
            {noteIn}
          </span>
          <span className="text-[10px] text-[#5c6370]">→</span>
          <span
            className={`font-mono tabular-nums text-[13px] font-medium min-w-[26px] ${
              enabled && voiced ? 'text-[#e8a33a]' : 'text-[#8b929e]'
            }`}
          >
            {noteTarget}
          </span>
        </div>
        <div className="flex items-center gap-2.5 text-[10px] font-mono tabular-nums text-[#7b8390]">
          <span>{voiced ? `${telemetry.detectedHz.toFixed(1)} Hz` : '0.0 Hz'}</span>
          <span className={onPitch ? 'text-[#38b77e]' : 'text-[#a8afb9]'}>
            {voiced ? `${telemetry.centsOff > 0 ? '+' : ''}${Math.round(telemetry.centsOff)}c` : '0c'}
          </span>
        </div>
      </div>

      <div className="relative h-1 bg-[#181b22] rounded-full overflow-hidden">
        <div className="absolute left-1/2 top-0 bottom-0 w-px bg-[#3a414f]" />
        {voiced && (
          <div
            className={`absolute top-0 bottom-0 w-2 -ml-1 rounded-full transition-[left] duration-75 ${
              onPitch ? 'bg-[#38b77e]' : 'bg-[#e8a33a]'
            }`}
            style={{ left: `${indicatorLeft}%` }}
          />
        )}
      </div>
    </div>
  );
};
