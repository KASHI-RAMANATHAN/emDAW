import React from 'react';
import { BusGroup, StereoMeterLevels, Track, VocalBusSettings } from '../types/daw';
import { formatDb } from '../audio/musicTheory';
import { LevelMeter } from './StudioControls';

const EMPTY_STEREO: StereoMeterLevels = {
  left: { peak: 0, rms: 0, clipped: false },
  right: { peak: 0, rms: 0, clipped: false },
};

interface MixerViewProps {
  tracks: Track[];
  masterVolume: number;
  vocalBus: VocalBusSettings;
  masterLimiterEnabled: boolean;
  masterLimiterCeilingDb: number;
  trackStereoMeters: Record<string, StereoMeterLevels>;
  masterStereoMeter: StereoMeterLevels;
  onUpdateTrack: (trackId: string, patch: Partial<Track>) => void;
  onVocalBusChange: (patch: Partial<VocalBusSettings>) => void;
  onMasterVolumeChange: (vol: number) => void;
  onMasterLimiterChange: (patch: { enabled?: boolean; ceilingDb?: number }) => void;
  onClearTrackClip: (trackId: string) => void;
  onClearMasterClip: () => void;
}

export const MixerView: React.FC<MixerViewProps> = ({
  tracks,
  masterVolume,
  vocalBus,
  masterLimiterEnabled,
  masterLimiterCeilingDb,
  trackStereoMeters,
  masterStereoMeter,
  onUpdateTrack,
  onVocalBusChange,
  onMasterVolumeChange,
  onMasterLimiterChange,
  onClearTrackClip,
  onClearMasterClip,
}) => {
  return (
    <div className="flex-1 min-h-0 flex flex-col bg-[#090a0c] overflow-hidden">
      <div className="px-6 py-4 border-b border-[#1c1f26] flex items-baseline justify-between gap-4">
        <h1 className="text-[16px] font-semibold text-[#eceef2]">Mixer</h1>
        <span className="text-[11px] font-mono tabular-nums text-[#7b8290]">
          {tracks.length} Channels ·{' '}
          {masterLimiterEnabled
            ? `Limiter ${masterLimiterCeilingDb.toFixed(1)} dBTP`
            : 'Limiter Off'}
        </span>
      </div>

      <div className="flex-1 overflow-auto">
        <div className="flex items-stretch min-w-max h-full divide-x divide-[#181b22]">
          {tracks.map((track) => {
            const stereo = trackStereoMeters[track.id] || EMPTY_STEREO;
            return (
              <div
                key={track.id}
                className="w-[144px] bg-[#0b0d10] px-3 py-4 flex flex-col gap-3"
              >
                {/* Channel header */}
                <div className="flex flex-col gap-0.5">
                  <div className="flex items-center gap-2">
                    <span
                      className="w-2 h-2 rounded-full shrink-0"
                      style={{ backgroundColor: track.color }}
                    />
                    <span className="text-[12px] font-medium text-[#eceef2] truncate">
                      {track.name}
                    </span>
                  </div>
                  <span className="text-[10px] text-[#6d7482] capitalize pl-4">
                    {track.type}
                  </span>
                </div>

                {/* Bus routing selector */}
                <select
                  aria-label={`${track.name} output bus`}
                  value={track.busGroup ?? (track.type === 'vocal' ? 'vocals' : 'master')}
                  onChange={(e) =>
                    onUpdateTrack(track.id, { busGroup: e.target.value as BusGroup })
                  }
                  className="h-6 rounded bg-[#13161c] px-1.5 text-[10px] font-mono text-[#c7ccd6] focus:outline-none focus:ring-1 focus:ring-[#e8a33a]"
                >
                  <option value="vocals">Out: Vocal Bus</option>
                  <option value="master">Out: Master</option>
                </select>

                {/* FX summary */}
                {track.type === 'vocal' ? (
                  <button
                    type="button"
                    onClick={() => onUpdateTrack(track.id, { fxEnabled: !track.fxEnabled })}
                    className={`h-6 rounded text-[11px] font-medium transition-colors cursor-pointer ${
                      track.fxEnabled
                        ? 'bg-[#e8a33a]/15 text-[#f3be66]'
                        : 'bg-[#13161c] text-[#6d7482] hover:text-[#eceef2]'
                    }`}
                  >
                    FX: {track.fxEnabled ? 'On' : 'Off'}
                  </button>
                ) : (
                  <div className="h-6 rounded bg-[#101217] flex items-center justify-center text-[10px] text-[#5c6370]">
                    Direct
                  </div>
                )}

                {/* Pan control */}
                <div className="flex flex-col gap-1">
                  <div className="flex items-center justify-between text-[10px] font-mono tabular-nums text-[#7b8290]">
                    <span>Pan</span>
                    <span>
                      {Math.abs(track.pan) < 0.03
                        ? 'C'
                        : track.pan < 0
                        ? `L${Math.round(Math.abs(track.pan) * 100)}`
                        : `R${Math.round(track.pan * 100)}`}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={-1}
                    max={1}
                    step={0.02}
                    value={track.pan}
                    onChange={(e) =>
                      onUpdateTrack(track.id, { pan: parseFloat(e.target.value) })
                    }
                    onDoubleClick={() => onUpdateTrack(track.id, { pan: 0 })}
                    className="studio-slider w-full"
                  />
                </div>

                {/* Mute / Solo / Arm */}
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => onUpdateTrack(track.id, { muted: !track.muted })}
                    className={`flex-1 h-6 rounded text-[10px] font-semibold cursor-pointer transition-colors ${
                      track.muted
                        ? 'bg-[#e8a33a] text-[#0c0d10]'
                        : 'bg-[#14171d] text-[#7b8290] hover:text-[#eceef2]'
                    }`}
                  >
                    M
                  </button>
                  <button
                    type="button"
                    onClick={() => onUpdateTrack(track.id, { solo: !track.solo })}
                    className={`flex-1 h-6 rounded text-[10px] font-semibold cursor-pointer transition-colors ${
                      track.solo
                        ? 'bg-[#4ea1f3] text-[#0a121a]'
                        : 'bg-[#14171d] text-[#7b8290] hover:text-[#eceef2]'
                    }`}
                  >
                    S
                  </button>
                  {track.type === 'vocal' && (
                    <button
                      type="button"
                      onClick={() => onUpdateTrack(track.id, { armed: !track.armed })}
                      className={`flex-1 h-6 rounded text-[10px] font-semibold cursor-pointer transition-colors ${
                        track.armed
                          ? 'bg-[#e04f4f] text-white'
                          : 'bg-[#14171d] text-[#a87575] hover:text-[#eceef2]'
                      }`}
                    >
                      R
                    </button>
                  )}
                </div>

                {/* Vertical Fader + Meter */}
                <div className="flex-1 min-h-[180px] max-h-[340px] flex items-center justify-center gap-5 py-2">
                  <input
                    type="range"
                    min={0}
                    max={1.4}
                    step={0.01}
                    value={track.volume}
                    onChange={(e) =>
                      onUpdateTrack(track.id, { volume: parseFloat(e.target.value) })
                    }
                    onDoubleClick={() => onUpdateTrack(track.id, { volume: 1.0 })}
                    aria-label={`${track.name} volume`}
                    className="fader-vertical h-full accent-[#e8a33a] cursor-pointer"
                  />
                  <div className="flex flex-col items-center gap-1 h-full">
                    <div className="flex items-stretch gap-1 flex-1">
                      <LevelMeter
                        levels={stereo.left}
                        orientation="vertical"
                        className="h-full"
                        onClearClip={() => onClearTrackClip(track.id)}
                      />
                      <LevelMeter
                        levels={stereo.right}
                        orientation="vertical"
                        className="h-full"
                        onClearClip={() => onClearTrackClip(track.id)}
                      />
                    </div>
                    <div className="flex items-center gap-2 text-[9px] font-mono text-[#6d7482]">
                      <span>L</span>
                      <span>R</span>
                    </div>
                  </div>
                </div>

                {/* dB Readout */}
                <div className="h-6 rounded bg-[#111419] flex items-center justify-center font-mono tabular-nums text-[11px] text-[#dfe3ea]">
                  {formatDb(track.volume)} dB
                </div>
              </div>
            );
          })}

          {/* Vocal Group Bus Strip */}
          <div className="w-[152px] bg-[#0d0f13] px-3 py-4 flex flex-col gap-3">
            <div className="flex flex-col gap-0.5">
              <div className="flex items-center gap-2">
                <span className="w-2 h-2 rounded-full bg-[#d97a54] shrink-0" />
                <span className="text-[12px] font-medium text-[#eceef2]">Vocal Bus</span>
              </div>
              <span className="text-[10px] text-[#6d7482] pl-4">Group · Glue</span>
            </div>

            <button
              type="button"
              onClick={() => onVocalBusChange({ compEnabled: !vocalBus.compEnabled })}
              className={`h-6 rounded text-[11px] font-medium transition-colors cursor-pointer ${
                vocalBus.compEnabled
                  ? 'bg-[#d97a54]/15 text-[#f7b99c]'
                  : 'bg-[#13161c] text-[#6d7482] hover:text-[#eceef2]'
              }`}
            >
              Glue: {vocalBus.compEnabled ? 'On' : 'Off'}
            </button>

            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between text-[10px] font-mono tabular-nums text-[#7b8290]">
                <span>Thresh</span>
                <span>{vocalBus.compThresholdDb.toFixed(0)} dB</span>
              </div>
              <input
                type="range"
                min={-36}
                max={0}
                step={1}
                disabled={!vocalBus.compEnabled}
                value={vocalBus.compThresholdDb}
                onChange={(e) => onVocalBusChange({ compThresholdDb: parseFloat(e.target.value) })}
                className="studio-slider w-full disabled:opacity-40"
              />
              <div className="flex items-center justify-between text-[10px] font-mono tabular-nums text-[#7b8290] mt-0.5">
                <span>Ratio</span>
                <span>{vocalBus.compRatio.toFixed(1)}:1</span>
              </div>
              <input
                type="range"
                min={1.2}
                max={6}
                step={0.1}
                disabled={!vocalBus.compEnabled}
                value={vocalBus.compRatio}
                onChange={(e) => onVocalBusChange({ compRatio: parseFloat(e.target.value) })}
                className="studio-slider w-full disabled:opacity-40"
              />
            </div>

            <button
              type="button"
              onClick={() => onVocalBusChange({ muted: !vocalBus.muted })}
              className={`h-6 rounded text-[11px] font-semibold cursor-pointer transition-colors ${
                vocalBus.muted
                  ? 'bg-[#e8a33a] text-[#0c0d10]'
                  : 'bg-[#14171d] text-[#7b8290] hover:text-[#eceef2]'
              }`}
            >
              {vocalBus.muted ? 'Bus Muted' : 'Mute Bus'}
            </button>

            <div className="flex-1 min-h-[150px] max-h-[340px] flex items-center justify-center py-2">
              <input
                type="range"
                min={0}
                max={1.4}
                step={0.01}
                value={vocalBus.volume}
                onChange={(e) => onVocalBusChange({ volume: parseFloat(e.target.value) })}
                onDoubleClick={() => onVocalBusChange({ volume: 1.0 })}
                aria-label="Vocal bus volume"
                className="fader-vertical h-full accent-[#d97a54] cursor-pointer"
              />
            </div>

            <div className="h-6 rounded bg-[#111419] flex items-center justify-center font-mono tabular-nums text-[11px] font-medium text-[#f3be66]">
              {formatDb(vocalBus.volume)} dB
            </div>
          </div>

          {/* Master Bus Strip */}
          <div className="w-[158px] bg-[#0f1116] px-3 py-4 flex flex-col gap-3">
            <div className="flex flex-col gap-0.5">
              <div className="flex items-center gap-2">
                <span className="w-2 h-2 rounded-full bg-[#e8a33a] shrink-0" />
                <span className="text-[12px] font-medium text-[#eceef2]">Master Out</span>
              </div>
              <span className="text-[10px] text-[#6d7482] pl-4">Main</span>
            </div>

            <button
              type="button"
              onClick={() => onMasterLimiterChange({ enabled: !masterLimiterEnabled })}
              className={`h-6 rounded text-[11px] font-medium transition-colors cursor-pointer ${
                masterLimiterEnabled
                  ? 'bg-[#e8a33a]/15 text-[#f3be66]'
                  : 'bg-[#13161c] text-[#6d7482] hover:text-[#eceef2]'
              }`}
            >
              Limiter: {masterLimiterEnabled ? 'On' : 'Off'}
            </button>

            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between text-[10px] font-mono tabular-nums text-[#7b8290]">
                <span>Ceiling</span>
                <span>{masterLimiterCeilingDb.toFixed(1)} dB</span>
              </div>
              <input
                type="range"
                min={-6}
                max={-0.1}
                step={0.1}
                disabled={!masterLimiterEnabled}
                value={masterLimiterCeilingDb}
                onChange={(e) =>
                  onMasterLimiterChange({ ceilingDb: parseFloat(e.target.value) })
                }
                className="studio-slider w-full disabled:opacity-40"
              />
            </div>

            <div className="flex-1 min-h-[180px] max-h-[340px] flex items-center justify-center gap-5 py-2">
              <input
                type="range"
                min={0}
                max={1.2}
                step={0.01}
                value={masterVolume}
                onChange={(e) => onMasterVolumeChange(parseFloat(e.target.value))}
                onDoubleClick={() => onMasterVolumeChange(0.92)}
                aria-label="Master volume"
                className="fader-vertical h-full accent-[#e8a33a] cursor-pointer"
              />
              <div className="flex flex-col items-center gap-1 h-full">
                <div className="flex items-stretch gap-1.5 flex-1">
                  <LevelMeter
                    levels={masterStereoMeter.left}
                    orientation="vertical"
                    className="h-full w-2"
                    onClearClip={onClearMasterClip}
                  />
                  <LevelMeter
                    levels={masterStereoMeter.right}
                    orientation="vertical"
                    className="h-full w-2"
                    onClearClip={onClearMasterClip}
                  />
                </div>
                <div className="flex items-center gap-2.5 text-[9px] font-mono text-[#6d7482]">
                  <span>L</span>
                  <span>R</span>
                </div>
              </div>
            </div>

            <div className="h-6 rounded bg-[#14171d] flex items-center justify-center font-mono tabular-nums text-[11px] font-semibold text-[#f3be66]">
              {formatDb(masterVolume)} dB
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
