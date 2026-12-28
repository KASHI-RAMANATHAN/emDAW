import React from 'react';
import {
  Circle,
  Headphones,
  Mic,
  MicOff,
  Pause,
  Play,
  Repeat,
  Save,
  SkipBack,
  Square,
  Timer,
} from 'lucide-react';
import { MeterLevels, MonitorMode, MusicalKey, MusicalScale } from '../types/daw';
import {
  formatBarBeat,
  formatTimecode,
  MUSICAL_KEYS,
  SCALE_DEFINITIONS,
  SCALE_LIST,
} from '../audio/musicTheory';
import { LevelMeter } from './StudioControls';

interface TransportBarProps {
  projectName: string;
  isPlaying: boolean;
  isRecording: boolean;
  isCountingIn?: boolean;
  playheadSec: number;
  bpm: number;
  timeSignature: [number, number];
  loopEnabled: boolean;
  metronomeEnabled: boolean;
  monitorMode: MonitorMode;
  micActive: boolean;
  dirty: boolean;
  inputMeter: MeterLevels;
  masterMeter: MeterLevels;
  keyScaleSync: { enabled: boolean; key: MusicalKey; scale: MusicalScale };
  onPlayPause: () => void;
  onStop: () => void;
  onRecordToggle: () => void;
  onReturnZero: () => void;
  onBpmChange: (bpm: number) => void;
  onLoopToggle: () => void;
  onMetronomeToggle: () => void;
  onMonitorModeChange: (mode: MonitorMode) => void;
  onKeyScaleSyncChange: (patch: Partial<{ enabled: boolean; key: MusicalKey; scale: MusicalScale }>) => void;
  onMicToggle: () => void;
  onSaveProject: () => void;
}

export const TransportBar: React.FC<TransportBarProps> = ({
  projectName,
  isPlaying,
  isRecording,
  isCountingIn = false,
  playheadSec,
  bpm,
  timeSignature,
  loopEnabled,
  metronomeEnabled,
  monitorMode,
  micActive,
  dirty,
  inputMeter,
  masterMeter,
  keyScaleSync,
  onPlayPause,
  onStop,
  onRecordToggle,
  onReturnZero,
  onBpmChange,
  onLoopToggle,
  onMetronomeToggle,
  onMonitorModeChange,
  onKeyScaleSyncChange,
  onMicToggle,
  onSaveProject,
}) => {
  return (
    <div className="h-12 shrink-0 flex items-center justify-between gap-4 px-5 bg-[#0c0e11] border-b border-[#1c1f26] overflow-x-auto">
      {/* Left: Transport & Cycle Controls */}
      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={onReturnZero}
          title="Return to start (Home)"
          aria-label="Return to start"
          className="w-7 h-7 flex items-center justify-center rounded text-[#8b929e] hover:text-[#eceef2] hover:bg-[#161920] transition-colors cursor-pointer"
        >
          <SkipBack className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={onStop}
          title="Stop"
          aria-label="Stop"
          className="w-7 h-7 flex items-center justify-center rounded text-[#8b929e] hover:text-[#eceef2] hover:bg-[#161920] transition-colors cursor-pointer"
        >
          <Square className="w-3 h-3 fill-current" />
        </button>
        <button
          type="button"
          onClick={onPlayPause}
          title="Play / Pause (Space)"
          aria-label={isPlaying ? 'Pause' : 'Play'}
          className={`w-8 h-7 flex items-center justify-center rounded transition-colors cursor-pointer ${
            isPlaying
              ? 'bg-[#38b77e] text-[#09120d]'
              : 'text-[#eceef2] hover:bg-[#161920]'
          }`}
        >
          {isPlaying ? (
            <Pause className="w-3.5 h-3.5 fill-current" />
          ) : (
            <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
          )}
        </button>
        <button
          type="button"
          onClick={onRecordToggle}
          title={isCountingIn ? 'Cancel Count-In' : 'Record (R)'}
          aria-label={isCountingIn ? 'Cancel Count-In' : isRecording ? 'Stop Recording' : 'Record'}
          className={`h-7 px-2 flex items-center justify-center gap-1 rounded transition-colors cursor-pointer ${
            isRecording
              ? 'bg-[#e04f4f] text-white'
              : isCountingIn
                ? 'bg-[#e8a33a] text-[#111419]'
                : 'text-[#e04f4f] hover:bg-[#241618]'
          }`}
        >
          <Circle className="w-3 h-3 fill-current" />
          {isCountingIn && (
            <span className="text-[11px] font-medium whitespace-nowrap">Count-in</span>
          )}
        </button>

        <span className="h-4 w-px bg-[#1f232c] mx-1.5" />

        <button
          type="button"
          onClick={onLoopToggle}
          title="Toggle Loop Region"
          aria-label="Toggle Loop"
          className={`h-7 px-2 flex items-center gap-1.5 rounded text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
            loopEnabled
              ? 'bg-[#e8a33a]/15 text-[#f3be66]'
              : 'text-[#8b929e] hover:text-[#eceef2] hover:bg-[#15181e]'
          }`}
        >
          <Repeat className="w-3.5 h-3.5" />
          <span>Loop</span>
        </button>

        <button
          type="button"
          onClick={onMetronomeToggle}
          title="Toggle Click Metronome"
          aria-label="Toggle Metronome"
          className={`h-7 px-2 flex items-center gap-1.5 rounded text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
            metronomeEnabled
              ? 'bg-[#4ea1f3]/15 text-[#8cc4fb]'
              : 'text-[#8b929e] hover:text-[#eceef2] hover:bg-[#15181e]'
          }`}
        >
          <Timer className="w-3.5 h-3.5" />
          <span>Click</span>
        </button>
      </div>

      {/* Center: Inline Timecode, Tempo & Key Sync */}
      <div className="flex items-center gap-4 shrink-0">
        <div className="flex items-baseline gap-2.5">
          <span className="font-mono tabular-nums text-[15px] font-medium text-[#eceef2] tracking-tight">
            {formatTimecode(playheadSec)}
          </span>
          <span className="font-mono tabular-nums text-[11px] text-[#7b8290]">
            {formatBarBeat(playheadSec, bpm, timeSignature[0])}
          </span>
        </div>

        <span className="h-4 w-px bg-[#1f232c]" />

        <div className="flex items-center gap-2">
          <label className="flex items-center gap-1.5 text-[11px] text-[#7b8290]">
            <input
              type="number"
              min={50}
              max={220}
              value={bpm}
              aria-label="Tempo BPM"
              onChange={(e) => {
                const v = parseInt(e.target.value, 10);
                if (Number.isFinite(v) && v >= 50 && v <= 220) onBpmChange(v);
              }}
              className="w-11 bg-[#14171d] rounded px-1 py-0.5 text-[12px] font-mono tabular-nums text-[#eceef2] text-center focus:outline-none focus:ring-1 focus:ring-[#e8a33a]"
            />
            <span>BPM</span>
          </label>
          <span className="font-mono tabular-nums text-[11px] text-[#7b8290]">
            {timeSignature[0]}/{timeSignature[1]}
          </span>
        </div>

        <span className="h-4 w-px bg-[#1f232c] hidden lg:block" />

        <div
          className="hidden lg:flex items-center gap-1.5"
          title="Sync key and scale across all vocal tracks"
        >
          <button
            type="button"
            onClick={() => onKeyScaleSyncChange({ enabled: !keyScaleSync.enabled })}
            className={`h-6 px-2 rounded text-[10px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
              keyScaleSync.enabled
                ? 'bg-[#e8a33a]/15 text-[#f3be66]'
                : 'text-[#7b8290] hover:text-[#eceef2] hover:bg-[#15181e]'
            }`}
          >
            Key Sync
          </button>
          <select
            value={keyScaleSync.key}
            aria-label="Session key"
            onChange={(e) => onKeyScaleSyncChange({ key: e.target.value as MusicalKey })}
            className="h-6 bg-[#14171d] rounded px-1.5 text-[11px] font-mono text-[#dfe3ea] focus:outline-none focus:ring-1 focus:ring-[#e8a33a]"
          >
            {MUSICAL_KEYS.map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
          </select>
          <select
            value={keyScaleSync.scale}
            aria-label="Session scale"
            onChange={(e) => onKeyScaleSyncChange({ scale: e.target.value as MusicalScale })}
            className="h-6 bg-[#14171d] rounded px-1.5 text-[11px] text-[#dfe3ea] focus:outline-none focus:ring-1 focus:ring-[#e8a33a]"
          >
            {SCALE_LIST.map((s) => (
              <option key={s} value={s}>
                {SCALE_DEFINITIONS[s].label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Right: Mic, Monitor Mode, Compact Meters, Save */}
      <div className="flex items-center gap-2.5 shrink-0">
        <button
          type="button"
          onClick={onMicToggle}
          className={`h-7 px-2.5 flex items-center gap-1.5 rounded text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
            micActive
              ? 'bg-[#38b77e]/15 text-[#67d8a3]'
              : 'bg-[#15181e] text-[#c7ccd6] hover:bg-[#1c2028]'
          }`}
        >
          {micActive ? <Mic className="w-3.5 h-3.5" /> : <MicOff className="w-3.5 h-3.5" />}
          <span>{micActive ? 'Mic On' : 'Connect Mic'}</span>
        </button>

        <div className="flex items-center gap-0.5 bg-[#12151a] p-0.5 rounded">
          <Headphones className="w-3 h-3 text-[#6e7684] ml-1.5 mr-1 shrink-0" />
          {(['off', 'dry', 'wet'] as MonitorMode[]).map((mode) => (
            <button
              key={mode}
              type="button"
              onClick={() => onMonitorModeChange(mode)}
              className={`px-2 py-0.5 text-[11px] font-medium rounded-sm whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                monitorMode === mode
                  ? mode === 'wet'
                    ? 'bg-[#e8a33a] text-[#0c0d10]'
                    : 'bg-[#232832] text-[#eceef2]'
                  : 'text-[#7b8290] hover:text-[#eceef2]'
              }`}
            >
              {mode === 'off' ? 'Off' : mode === 'dry' ? 'Dry' : 'FX'}
            </button>
          ))}
        </div>

        <div className="hidden xl:flex flex-col gap-1 w-20 pl-1">
          <div className="flex items-center gap-1.5">
            <span className="text-[9px] font-mono text-[#6e7684] w-4">IN</span>
            <LevelMeter levels={inputMeter} className="flex-1" />
          </div>
          <div className="flex items-center gap-1.5">
            <span className="text-[9px] font-mono text-[#6e7684] w-4">OUT</span>
            <LevelMeter levels={masterMeter} className="flex-1" />
          </div>
        </div>

        <span className="h-4 w-px bg-[#1f232c] hidden sm:block" />

        <button
          type="button"
          onClick={onSaveProject}
          title={`Save ${projectName} locally`}
          className="h-7 px-2.5 flex items-center gap-1.5 rounded text-[11px] font-medium text-[#c7ccd6] hover:text-[#eceef2] hover:bg-[#161920] whitespace-nowrap shrink-0 transition-colors cursor-pointer"
        >
          <Save className="w-3.5 h-3.5" />
          <span>{dirty ? 'Save*' : 'Saved'}</span>
        </button>
      </div>
    </div>
  );
};
