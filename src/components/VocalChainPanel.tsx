import React, { useState } from 'react';
import { ChevronDown, ChevronUp, Power, Save, Trash2 } from 'lucide-react';
import {
  DelayDivision,
  MusicalKey,
  MusicalScale,
  PitchTelemetry,
  Track,
  VocalChainParams,
  VocalPreset,
} from '../types/daw';
import {
  DELAY_DIVISIONS,
  MUSICAL_KEYS,
  SCALE_DEFINITIONS,
  SCALE_LIST,
} from '../audio/musicTheory';
import {
  cloneVocalChain,
  DEFAULT_DEESSER_PARAMS,
  DEFAULT_GATE_PARAMS,
  isVocalChainEqual,
  resolveDeEsserParams,
  resolveGateParams,
  WARM_ROBOTIC_LEAD_PARAMS,
} from '../audio/presets';
import { ParamSlider, PitchTunerDisplay } from './StudioControls';

interface VocalChainPanelProps {
  track: Track | null;
  presets: VocalPreset[];
  activePresetId: string;
  pitchTelemetry: PitchTelemetry;
  compReductionDb: number;
  bpm: number;
  keySyncEnabled?: boolean;
  onUpdateChain: (trackId: string, next: VocalChainParams) => void;
  onToggleTrackFx: (trackId: string, enabled: boolean) => void;
  onApplyPreset: (preset: VocalPreset) => void;
  onSaveUserPreset: (name: string) => void;
  onDeleteUserPreset: (presetId: string) => void;
}

const PowerToggle: React.FC<{
  enabled: boolean;
  label: string;
  onClick: () => void;
}> = ({ enabled, label, onClick }) => (
  <button
    type="button"
    onClick={onClick}
    aria-label={label}
    className={`w-5 h-5 flex items-center justify-center rounded transition-colors cursor-pointer ${
      enabled
        ? 'bg-[#e8a33a]/15 text-[#f3be66]'
        : 'text-[#59606c] hover:text-[#a8afb9]'
    }`}
  >
    <Power className="w-3 h-3" />
  </button>
);

export const VocalChainPanel: React.FC<VocalChainPanelProps> = ({
  track,
  presets,
  activePresetId,
  pitchTelemetry,
  compReductionDb,
  bpm,
  keySyncEnabled = false,
  onUpdateChain,
  onToggleTrackFx,
  onApplyPreset,
  onSaveUserPreset,
  onDeleteUserPreset,
}) => {
  const [collapsed, setCollapsed] = useState(false);
  const [savingPreset, setSavingPreset] = useState(false);
  const [presetName, setPresetName] = useState('');
  const [abSlots, setAbSlots] = useState<
    Record<string, { active: 'A' | 'B'; A: VocalChainParams; B: VocalChainParams }>
  >({});

  if (!track) return null;

  const currentAb = abSlots[track.id] ?? {
    active: 'A' as const,
    A: track.vocalChain,
    B: track.vocalChain,
  };

  const handleToggleAb = (target: 'A' | 'B') => {
    if (currentAb.active === target) return;
    const saved = {
      ...currentAb,
      [currentAb.active]: cloneVocalChain(track.vocalChain),
      active: target,
    };
    setAbSlots((prev) => ({ ...prev, [track.id]: saved }));
    onUpdateChain(track.id, cloneVocalChain(saved[target]));
  };

  const handleCopyAb = () => {
    const other: 'A' | 'B' = currentAb.active === 'A' ? 'B' : 'A';
    const nextSlot = {
      active: currentAb.active,
      A: currentAb.active === 'A' ? cloneVocalChain(track.vocalChain) : currentAb.A,
      B: currentAb.active === 'B' ? cloneVocalChain(track.vocalChain) : currentAb.B,
      [other]: cloneVocalChain(track.vocalChain),
    };
    setAbSlots((prev) => ({ ...prev, [track.id]: nextSlot }));
  };

  const vc = track.vocalChain;
  const gate = resolveGateParams(vc);
  const deEsser = resolveDeEsserParams(vc);
  const isVocal = track.type === 'vocal';
  const effectivePresetId = track.activePresetId || activePresetId;
  const activePreset = presets.find((p) => p.id === effectivePresetId);
  const presetModified =
    isVocal && activePreset ? !isVocalChainEqual(vc, activePreset.params) : false;

  const patch = <K extends keyof VocalChainParams>(
    section: K,
    updates: Partial<NonNullable<VocalChainParams[K]>>
  ) => {
    const base = (
      section === 'gate' ? gate : section === 'deEsser' ? deEsser : vc[section]
    ) as NonNullable<VocalChainParams[K]>;
    onUpdateChain(track.id, {
      ...vc,
      [section]: {
        ...base,
        ...updates,
      },
    });
  };

  const handleSavePreset = () => {
    const trimmed = presetName.trim();
    if (!trimmed) return;
    onSaveUserPreset(trimmed);
    setPresetName('');
    setSavingPreset(false);
  };

  const grAbs = Math.max(0, Math.min(24, Math.abs(compReductionDb || 0)));

  return (
    <section
      aria-label="Vocal Chain Inspector"
      className="shrink-0 bg-[#0b0d10] border-t border-[#1c1f26] flex flex-col"
    >
      {/* Header strip */}
      <div className="h-10 px-4 flex items-center justify-between gap-4 border-b border-[#181b22]">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={() => setCollapsed((c) => !c)}
            className="flex items-center gap-1.5 text-[12px] font-semibold text-[#eceef2] hover:text-white cursor-pointer whitespace-nowrap"
          >
            {collapsed ? (
              <ChevronUp className="w-3.5 h-3.5 text-[#7b8290]" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5 text-[#7b8290]" />
            )}
            <span>Vocal Chain</span>
          </button>

          <span className="text-[#3f4654]" aria-hidden="true">
            ·
          </span>
          <span className="text-[12px] text-[#7b8290] truncate">{track.name}</span>

          {isVocal && (
            <button
              type="button"
              onClick={() => onToggleTrackFx(track.id, !track.fxEnabled)}
              className={`h-6 px-2 flex items-center gap-1 rounded text-[11px] font-medium transition-colors cursor-pointer shrink-0 ${
                track.fxEnabled
                  ? 'bg-[#e8a33a]/15 text-[#f3be66]'
                  : 'bg-[#14171d] text-[#7b8290] hover:text-[#eceef2]'
              }`}
            >
              <Power className="w-3 h-3" />
              <span>{track.fxEnabled ? 'Active' : 'Bypassed'}</span>
            </button>
          )}
        </div>

        {/* Preset controls */}
        {isVocal && (
          <div className="flex items-center gap-2 shrink-0">
            <label className="flex items-center gap-2 text-[11px] text-[#7b8290]">
              <span className="hidden sm:inline">Preset</span>
              <select
                value={effectivePresetId}
                onChange={(e) => {
                  const found = presets.find((p) => p.id === e.target.value);
                  if (found) onApplyPreset(found);
                }}
                className="h-6 bg-[#13161c] rounded px-2 text-[11px] text-[#eceef2] focus:outline-none focus:ring-1 focus:ring-[#e8a33a]"
              >
                {presets.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                    {p.isFactory ? '' : ' (Custom)'}
                    {p.id === effectivePresetId && presetModified ? ' *' : ''}
                  </option>
                ))}
              </select>
              {presetModified && (
                <span
                  title="Vocal chain has unsaved edits relative to the selected preset"
                  className="text-[10px] font-mono text-[#e8a33a]"
                >
                  Modified
                </span>
              )}
            </label>

            {/* Instant A/B Compare */}
            <div
              className="flex items-center rounded bg-[#13161c] overflow-hidden shrink-0"
              title="Compare two vocal chain settings on this track"
            >
              <button
                type="button"
                onClick={() => handleToggleAb('A')}
                className={`h-6 px-2 text-[10px] font-semibold cursor-pointer transition-colors ${
                  currentAb.active === 'A'
                    ? 'bg-[#e8a33a] text-[#0c0d10]'
                    : 'text-[#8b929e] hover:text-[#eceef2]'
                }`}
              >
                A
              </button>
              <button
                type="button"
                onClick={() => handleToggleAb('B')}
                className={`h-6 px-2 text-[10px] font-semibold cursor-pointer transition-colors ${
                  currentAb.active === 'B'
                    ? 'bg-[#e8a33a] text-[#0c0d10]'
                    : 'text-[#8b929e] hover:text-[#eceef2]'
                }`}
              >
                B
              </button>
              <button
                type="button"
                onClick={handleCopyAb}
                title={`Copy current ${currentAb.active} settings to ${currentAb.active === 'A' ? 'B' : 'A'}`}
                className="h-6 px-1.5 text-[10px] font-mono border-l border-[#1f232c] text-[#7b8290] hover:text-[#eceef2] cursor-pointer"
              >
                {currentAb.active}→{currentAb.active === 'A' ? 'B' : 'A'}
              </button>
            </div>

            {activePreset && !activePreset.isFactory && (
              <button
                type="button"
                onClick={() => onDeleteUserPreset(activePreset.id)}
                title="Delete custom preset"
                className="h-6 w-6 flex items-center justify-center rounded text-[#7b8290] hover:text-[#e04f4f] hover:bg-[#1a1618] cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}

            {savingPreset ? (
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={presetName}
                  onChange={(e) => setPresetName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleSavePreset();
                    if (e.key === 'Escape') setSavingPreset(false);
                  }}
                  placeholder="Preset name"
                  autoFocus
                  className="h-6 w-28 bg-[#13161c] ring-1 ring-[#e8a33a] rounded px-2 text-[11px] text-[#eceef2] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={handleSavePreset}
                  className="h-6 px-2 rounded bg-[#e8a33a] text-[#0c0d10] text-[11px] font-semibold cursor-pointer"
                >
                  Save
                </button>
                <button
                  type="button"
                  onClick={() => setSavingPreset(false)}
                  className="h-6 px-1.5 rounded text-[11px] text-[#8b929e] hover:text-white cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setSavingPreset(true)}
                className="h-6 px-2 flex items-center gap-1 rounded bg-[#14171d] hover:bg-[#1c2028] text-[11px] font-medium text-[#c7ccd6] cursor-pointer whitespace-nowrap"
              >
                <Save className="w-3 h-3" />
                <span>Save Preset</span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* Rack body: Seamless hairline-divided modules */}
      {!collapsed &&
        (isVocal ? (
          <div className="overflow-x-auto overflow-y-auto max-h-[336px]">
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-[1.45fr_0.95fr_0.95fr_0.95fr_1fr_0.9fr] divide-x divide-[#181b22] min-w-[1120px]">
              {/* Module 1: Real-Time Pitch Correction */}
              <div className="px-4 py-3 flex flex-col gap-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-[#c7ccd6]">
                    Pitch
                  </span>
                  <PowerToggle
                    enabled={vc.pitch.enabled}
                    label="Toggle Pitch Correction"
                    onClick={() => patch('pitch', { enabled: !vc.pitch.enabled })}
                  />
                </div>

                <PitchTunerDisplay
                  telemetry={pitchTelemetry}
                  enabled={track.fxEnabled && vc.pitch.enabled}
                />

                <div className="grid grid-cols-2 gap-2">
                  <label className="flex flex-col gap-1">
                    <span className="text-[10px] text-[#7b8290]">
                      Key {keySyncEnabled ? '(Synced)' : ''}
                    </span>
                    <select
                      value={vc.pitch.key}
                      onChange={(e) =>
                        patch('pitch', { key: e.target.value as MusicalKey })
                      }
                      className="h-6 bg-[#13161c] rounded px-2 text-[11px] font-mono text-[#eceef2] focus:outline-none focus:ring-1 focus:ring-[#e8a33a]"
                    >
                      {MUSICAL_KEYS.map((k) => (
                        <option key={k} value={k}>
                          {k}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-[10px] text-[#7b8290]">
                      Scale {keySyncEnabled ? '(Synced)' : ''}
                    </span>
                    <select
                      value={vc.pitch.scale}
                      onChange={(e) =>
                        patch('pitch', { scale: e.target.value as MusicalScale })
                      }
                      className="h-6 bg-[#13161c] rounded px-2 text-[11px] text-[#eceef2] focus:outline-none focus:ring-1 focus:ring-[#e8a33a]"
                    >
                      {SCALE_LIST.map((s) => (
                        <option key={s} value={s}>
                          {SCALE_DEFINITIONS[s].label}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <div className="grid grid-cols-2 gap-x-3 gap-y-2">
                  <ParamSlider
                    label="Retune Speed"
                    value={vc.pitch.retuneSpeedMs}
                    min={0}
                    max={120}
                    step={1}
                    defaultValue={WARM_ROBOTIC_LEAD_PARAMS.pitch.retuneSpeedMs}
                    formatValue={(v) => (v === 0 ? '0 ms (Hard)' : `${v} ms`)}
                    disabled={!vc.pitch.enabled}
                    onChange={(v) => patch('pitch', { retuneSpeedMs: v })}
                  />
                  <ParamSlider
                    label="Effect Mix"
                    value={vc.pitch.mix}
                    min={0}
                    max={100}
                    step={1}
                    defaultValue={WARM_ROBOTIC_LEAD_PARAMS.pitch.mix}
                    unit="%"
                    disabled={!vc.pitch.enabled}
                    onChange={(v) => patch('pitch', { mix: v })}
                  />
                  <ParamSlider
                    label="Formant Keep"
                    value={vc.pitch.formantPreserve}
                    min={0}
                    max={100}
                    step={1}
                    defaultValue={WARM_ROBOTIC_LEAD_PARAMS.pitch.formantPreserve}
                    unit="%"
                    disabled={!vc.pitch.enabled}
                    onChange={(v) => patch('pitch', { formantPreserve: v })}
                  />
                  <ParamSlider
                    label="Metallic Sheen"
                    value={vc.pitch.metallicCharacter}
                    min={0}
                    max={100}
                    step={1}
                    defaultValue={WARM_ROBOTIC_LEAD_PARAMS.pitch.metallicCharacter}
                    unit="%"
                    disabled={!vc.pitch.enabled}
                    onChange={(v) => patch('pitch', { metallicCharacter: v })}
                  />
                </div>
                <ParamSlider
                  label="Humanize / Vibrato"
                  value={vc.pitch.humanize}
                  min={0}
                  max={100}
                  step={1}
                  defaultValue={WARM_ROBOTIC_LEAD_PARAMS.pitch.humanize}
                  unit="%"
                  accent="neutral"
                  disabled={!vc.pitch.enabled}
                  onChange={(v) => patch('pitch', { humanize: v })}
                />
              </div>

              {/* Module 2: EQ + High-Pass */}
              <div className="px-4 py-3 flex flex-col gap-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-[#c7ccd6]">
                    Vocal EQ
                  </span>
                  <PowerToggle
                    enabled={vc.eq.enabled}
                    label="Toggle EQ"
                    onClick={() => patch('eq', { enabled: !vc.eq.enabled })}
                  />
                </div>

                <div className="flex flex-col gap-2.5 flex-1 justify-between">
                  <ParamSlider
                    label="High-Pass Cut"
                    value={vc.eq.highPassHz}
                    min={20}
                    max={220}
                    step={5}
                    defaultValue={WARM_ROBOTIC_LEAD_PARAMS.eq.highPassHz}
                    unit=" Hz"
                    accent="neutral"
                    disabled={!vc.eq.enabled}
                    onChange={(v) => patch('eq', { highPassHz: v })}
                  />
                  <ParamSlider
                    label="Low Body (160 Hz)"
                    value={vc.eq.lowGainDb}
                    min={-10}
                    max={10}
                    step={0.5}
                    defaultValue={WARM_ROBOTIC_LEAD_PARAMS.eq.lowGainDb}
                    formatValue={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`}
                    accent="neutral"
                    disabled={!vc.eq.enabled}
                    onChange={(v) => patch('eq', { lowGainDb: v })}
                  />
                  <ParamSlider
                    label="Mud Cut (340 Hz)"
                    value={vc.eq.midGainDb}
                    min={-10}
                    max={10}
                    step={0.5}
                    defaultValue={WARM_ROBOTIC_LEAD_PARAMS.eq.midGainDb}
                    formatValue={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`}
                    accent="neutral"
                    disabled={!vc.eq.enabled}
                    onChange={(v) => patch('eq', { midGainDb: v })}
                  />
                  <ParamSlider
                    label="Presence (3.2 kHz)"
                    value={vc.eq.presenceGainDb}
                    min={-8}
                    max={10}
                    step={0.5}
                    defaultValue={WARM_ROBOTIC_LEAD_PARAMS.eq.presenceGainDb}
                    formatValue={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`}
                    disabled={!vc.eq.enabled}
                    onChange={(v) => patch('eq', { presenceGainDb: v })}
                  />
                  <ParamSlider
                    label="Air Shelf (10 kHz)"
                    value={vc.eq.airGainDb}
                    min={-8}
                    max={10}
                    step={0.5}
                    defaultValue={WARM_ROBOTIC_LEAD_PARAMS.eq.airGainDb}
                    formatValue={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`}
                    disabled={!vc.eq.enabled}
                    onChange={(v) => patch('eq', { airGainDb: v })}
                  />
                </div>
              </div>

              {/* Module 2b: Noise Gate & De-Esser */}
              <div className="px-4 py-3 flex flex-col gap-3">
                <div className="flex flex-col gap-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-[#c7ccd6]">
                      Noise Gate
                    </span>
                    <PowerToggle
                      enabled={gate.enabled}
                      label="Toggle Noise Gate"
                      onClick={() => patch('gate', { enabled: !gate.enabled })}
                    />
                  </div>
                  <ParamSlider
                    label="Threshold"
                    value={gate.thresholdDb}
                    min={-70}
                    max={-20}
                    step={1}
                    defaultValue={DEFAULT_GATE_PARAMS.thresholdDb}
                    unit=" dB"
                    accent="neutral"
                    disabled={!gate.enabled}
                    onChange={(v) => patch('gate', { thresholdDb: v })}
                  />
                  <ParamSlider
                    label="Reduction"
                    value={gate.reductionDb}
                    min={-60}
                    max={0}
                    step={1}
                    defaultValue={DEFAULT_GATE_PARAMS.reductionDb}
                    unit=" dB"
                    accent="neutral"
                    disabled={!gate.enabled}
                    onChange={(v) => patch('gate', { reductionDb: v })}
                  />
                </div>

                <div className="h-px bg-[#181b22]" />

                <div className="flex flex-col gap-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-[#c7ccd6]">
                      De-Esser
                    </span>
                    <PowerToggle
                      enabled={deEsser.enabled}
                      label="Toggle De-Esser"
                      onClick={() => patch('deEsser', { enabled: !deEsser.enabled })}
                    />
                  </div>
                  <ParamSlider
                    label="Threshold"
                    value={deEsser.thresholdDb}
                    min={-42}
                    max={-6}
                    step={1}
                    defaultValue={DEFAULT_DEESSER_PARAMS.thresholdDb}
                    unit=" dB"
                    disabled={!deEsser.enabled}
                    onChange={(v) => patch('deEsser', { thresholdDb: v })}
                  />
                  <ParamSlider
                    label="Amount"
                    value={deEsser.amount}
                    min={0}
                    max={100}
                    step={1}
                    defaultValue={DEFAULT_DEESSER_PARAMS.amount}
                    unit="%"
                    disabled={!deEsser.enabled}
                    onChange={(v) => patch('deEsser', { amount: v })}
                  />
                  <ParamSlider
                    label="Frequency"
                    value={deEsser.frequencyHz}
                    min={4000}
                    max={9500}
                    step={100}
                    defaultValue={DEFAULT_DEESSER_PARAMS.frequencyHz}
                    formatValue={(v) => `${(v / 1000).toFixed(1)} kHz`}
                    accent="neutral"
                    disabled={!deEsser.enabled}
                    onChange={(v) => patch('deEsser', { frequencyHz: v })}
                  />
                </div>
              </div>

              {/* Module 3: Compressor */}
              <div className="px-4 py-3 flex flex-col gap-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-[#c7ccd6]">
                    Compressor
                  </span>
                  <PowerToggle
                    enabled={vc.compressor.enabled}
                    label="Toggle Compressor"
                    onClick={() => patch('compressor', { enabled: !vc.compressor.enabled })}
                  />
                </div>

                {/* Live Gain Reduction meter */}
                <div className="flex flex-col gap-1">
                  <div className="flex items-center justify-between text-[10px] font-mono tabular-nums text-[#7b8290]">
                    <span>GR</span>
                    <span>{grAbs > 0.1 ? `-${grAbs.toFixed(1)} dB` : '0.0 dB'}</span>
                  </div>
                  <div className="h-1 bg-[#14171d] rounded-full overflow-hidden flex justify-end">
                    <div
                      className="h-full bg-[#e8a33a] transition-[width] duration-75"
                      style={{ width: `${(grAbs / 24) * 100}%` }}
                    />
                  </div>
                </div>

                <div className="flex flex-col gap-2 flex-1 justify-between">
                  <ParamSlider
                    label="Threshold"
                    value={vc.compressor.thresholdDb}
                    min={-40}
                    max={0}
                    step={0.5}
                    defaultValue={WARM_ROBOTIC_LEAD_PARAMS.compressor.thresholdDb}
                    unit=" dB"
                    disabled={!vc.compressor.enabled}
                    onChange={(v) => patch('compressor', { thresholdDb: v })}
                  />
                  <ParamSlider
                    label="Ratio"
                    value={vc.compressor.ratio}
                    min={1}
                    max={12}
                    step={0.1}
                    defaultValue={WARM_ROBOTIC_LEAD_PARAMS.compressor.ratio}
                    formatValue={(v) => `${v.toFixed(1)}:1`}
                    disabled={!vc.compressor.enabled}
                    onChange={(v) => patch('compressor', { ratio: v })}
                  />
                  <div className="grid grid-cols-2 gap-x-2.5">
                    <ParamSlider
                      label="Attack"
                      value={vc.compressor.attackMs}
                      min={1}
                      max={60}
                      step={1}
                      defaultValue={WARM_ROBOTIC_LEAD_PARAMS.compressor.attackMs}
                      unit=" ms"
                      accent="neutral"
                      disabled={!vc.compressor.enabled}
                      onChange={(v) => patch('compressor', { attackMs: v })}
                    />
                    <ParamSlider
                      label="Release"
                      value={vc.compressor.releaseMs}
                      min={30}
                      max={400}
                      step={5}
                      defaultValue={WARM_ROBOTIC_LEAD_PARAMS.compressor.releaseMs}
                      unit=" ms"
                      accent="neutral"
                      disabled={!vc.compressor.enabled}
                      onChange={(v) => patch('compressor', { releaseMs: v })}
                    />
                  </div>
                  <ParamSlider
                    label="Knee"
                    value={vc.compressor.kneeDb}
                    min={0}
                    max={24}
                    step={1}
                    defaultValue={WARM_ROBOTIC_LEAD_PARAMS.compressor.kneeDb}
                    unit=" dB"
                    accent="neutral"
                    disabled={!vc.compressor.enabled}
                    onChange={(v) => patch('compressor', { kneeDb: v })}
                  />
                  <ParamSlider
                    label="Makeup Gain"
                    value={vc.compressor.makeupDb}
                    min={0}
                    max={14}
                    step={0.5}
                    defaultValue={WARM_ROBOTIC_LEAD_PARAMS.compressor.makeupDb}
                    formatValue={(v) => `+${v.toFixed(1)} dB`}
                    disabled={!vc.compressor.enabled}
                    onChange={(v) => patch('compressor', { makeupDb: v })}
                  />
                </div>
              </div>

              {/* Module 4: Warm Saturation + Reverb */}
              <div className="px-4 py-3 flex flex-col gap-3">
                <div className="flex flex-col gap-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-[#c7ccd6]">
                      Saturation
                    </span>
                    <PowerToggle
                      enabled={vc.saturation.enabled}
                      label="Toggle Saturation"
                      onClick={() => patch('saturation', { enabled: !vc.saturation.enabled })}
                    />
                  </div>
                  <ParamSlider
                    label="Drive"
                    value={vc.saturation.drive}
                    min={0}
                    max={100}
                    defaultValue={WARM_ROBOTIC_LEAD_PARAMS.saturation.drive}
                    unit="%"
                    disabled={!vc.saturation.enabled}
                    onChange={(v) => patch('saturation', { drive: v })}
                  />
                  <ParamSlider
                    label="Warmth"
                    value={vc.saturation.warmth}
                    min={0}
                    max={100}
                    defaultValue={WARM_ROBOTIC_LEAD_PARAMS.saturation.warmth}
                    unit="%"
                    accent="neutral"
                    disabled={!vc.saturation.enabled}
                    onChange={(v) => patch('saturation', { warmth: v })}
                  />
                  <ParamSlider
                    label="Sat Mix"
                    value={vc.saturation.mix}
                    min={0}
                    max={100}
                    defaultValue={WARM_ROBOTIC_LEAD_PARAMS.saturation.mix}
                    unit="%"
                    disabled={!vc.saturation.enabled}
                    onChange={(v) => patch('saturation', { mix: v })}
                  />
                </div>

                <div className="h-px bg-[#181b22]" />

                <div className="flex flex-col gap-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-[#c7ccd6]">
                      Reverb
                    </span>
                    <PowerToggle
                      enabled={vc.reverb.enabled}
                      label="Toggle Reverb"
                      onClick={() => patch('reverb', { enabled: !vc.reverb.enabled })}
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-x-2.5 gap-y-2">
                    <ParamSlider
                      label="Decay"
                      value={vc.reverb.decaySec}
                      min={0.3}
                      max={4.5}
                      step={0.05}
                      defaultValue={WARM_ROBOTIC_LEAD_PARAMS.reverb.decaySec}
                      formatValue={(v) => `${v.toFixed(2)} s`}
                      accent="neutral"
                      disabled={!vc.reverb.enabled}
                      onChange={(v) => patch('reverb', { decaySec: v })}
                    />
                    <ParamSlider
                      label="Pre-Delay"
                      value={vc.reverb.preDelayMs}
                      min={0}
                      max={80}
                      step={1}
                      defaultValue={WARM_ROBOTIC_LEAD_PARAMS.reverb.preDelayMs}
                      unit=" ms"
                      accent="neutral"
                      disabled={!vc.reverb.enabled}
                      onChange={(v) => patch('reverb', { preDelayMs: v })}
                    />
                    <ParamSlider
                      label="Damping"
                      value={vc.reverb.damping}
                      min={0}
                      max={100}
                      step={1}
                      defaultValue={WARM_ROBOTIC_LEAD_PARAMS.reverb.damping}
                      unit="%"
                      accent="neutral"
                      disabled={!vc.reverb.enabled}
                      onChange={(v) => patch('reverb', { damping: v })}
                    />
                    <ParamSlider
                      label="Mix"
                      value={vc.reverb.mix}
                      min={0}
                      max={75}
                      defaultValue={WARM_ROBOTIC_LEAD_PARAMS.reverb.mix}
                      unit="%"
                      disabled={!vc.reverb.enabled}
                      onChange={(v) => patch('reverb', { mix: v })}
                    />
                  </div>
                </div>
              </div>

              {/* Module 5: Tempo Delay */}
              <div className="px-4 py-3 flex flex-col gap-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-[#c7ccd6]">
                    Delay
                  </span>
                  <PowerToggle
                    enabled={vc.delay.enabled}
                    label="Toggle Delay"
                    onClick={() => patch('delay', { enabled: !vc.delay.enabled })}
                  />
                </div>

                <label className="flex flex-col gap-1">
                  <span className="text-[10px] text-[#7b8290]">Sync ({bpm} BPM)</span>
                  <select
                    value={vc.delay.division}
                    onChange={(e) =>
                      patch('delay', { division: e.target.value as DelayDivision })
                    }
                    className="h-6 bg-[#13161c] rounded px-2 text-[11px] font-mono text-[#eceef2] focus:outline-none focus:ring-1 focus:ring-[#e8a33a]"
                  >
                    {DELAY_DIVISIONS.map((d) => (
                      <option key={d.value} value={d.value}>
                        {d.label}
                      </option>
                    ))}
                  </select>
                </label>

                <ParamSlider
                  label="Feedback"
                  value={vc.delay.feedback}
                  min={0}
                  max={72}
                  defaultValue={WARM_ROBOTIC_LEAD_PARAMS.delay.feedback}
                  unit="%"
                  accent="neutral"
                  disabled={!vc.delay.enabled}
                  onChange={(v) => patch('delay', { feedback: v })}
                />
                <ParamSlider
                  label="Tone"
                  value={vc.delay.tone}
                  min={0}
                  max={100}
                  defaultValue={WARM_ROBOTIC_LEAD_PARAMS.delay.tone}
                  unit="%"
                  accent="neutral"
                  disabled={!vc.delay.enabled}
                  onChange={(v) => patch('delay', { tone: v })}
                />
                <ParamSlider
                  label="Delay Mix"
                  value={vc.delay.mix}
                  min={0}
                  max={75}
                  defaultValue={WARM_ROBOTIC_LEAD_PARAMS.delay.mix}
                  unit="%"
                  disabled={!vc.delay.enabled}
                  onChange={(v) => patch('delay', { mix: v })}
                />

                <button
                  type="button"
                  onClick={() => patch('delay', { pingPong: !vc.delay.pingPong })}
                  className={`mt-auto h-6 rounded text-[11px] font-medium transition-colors cursor-pointer ${
                    vc.delay.pingPong
                      ? 'bg-[#e8a33a]/15 text-[#f3be66]'
                      : 'bg-[#13161c] text-[#7b8290] hover:text-[#eceef2]'
                  }`}
                >
                  Ping-Pong: {vc.delay.pingPong ? 'On' : 'Off'}
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div className="px-5 py-3 text-[12px] text-[#7b8290]">
            Select a vocal track to edit Pitch Correction, Formant Preservation, Saturation, Gate,
            De-Esser, EQ, Compressor, Reverb, and Delay.
          </div>
        ))}
    </section>
  );
};
