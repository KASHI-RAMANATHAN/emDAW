import React, { useEffect, useState } from 'react';
import { Download, X } from 'lucide-react';
import { ExportOptions } from '../types/daw';

interface ExportModalProps {
  projectName: string;
  hasLoopRegion: boolean;
  isExporting: boolean;
  progress: number;
  error: string | null;
  onClose: () => void;
  onExport: (options: ExportOptions) => void;
}

type ExportPresetId = 'master-24' | 'streaming-16' | 'dry-vocal' | 'wet-vocal';

export const ExportModal: React.FC<ExportModalProps> = ({
  projectName,
  hasLoopRegion,
  isExporting,
  progress,
  error,
  onClose,
  onExport,
}) => {
  const [mode, setMode] = useState<'mixdown' | 'stems'>('mixdown');
  const [stemFilter, setStemFilter] = useState<'all' | 'dry' | 'wet'>('all');
  const [sampleRate, setSampleRate] = useState<44100 | 48000>(48000);
  const [bitDepth, setBitDepth] = useState<16 | 24>(24);
  const [channels, setChannels] = useState<'stereo' | 'mono'>('stereo');
  const [normalize, setNormalize] = useState(true);
  const [dither, setDither] = useState(false);
  const [includeTail, setIncludeTail] = useState(true);
  const [rangeMode, setRangeMode] = useState<'full' | 'loop'>('full');

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isExporting) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isExporting, onClose]);

  const applyPreset = (id: ExportPresetId) => {
    if (id === 'master-24') {
      setMode('mixdown');
      setStemFilter('all');
      setSampleRate(48000);
      setBitDepth(24);
      setChannels('stereo');
      setNormalize(true);
      setDither(false);
      setIncludeTail(true);
    } else if (id === 'streaming-16') {
      setMode('mixdown');
      setStemFilter('all');
      setSampleRate(44100);
      setBitDepth(16);
      setChannels('stereo');
      setNormalize(true);
      setDither(true);
      setIncludeTail(true);
    } else if (id === 'dry-vocal') {
      setMode('stems');
      setStemFilter('dry');
      setSampleRate(48000);
      setBitDepth(24);
      setChannels('mono');
      setNormalize(false);
      setDither(false);
      setIncludeTail(false);
    } else if (id === 'wet-vocal') {
      setMode('stems');
      setStemFilter('wet');
      setSampleRate(48000);
      setBitDepth(24);
      setChannels('stereo');
      setNormalize(false);
      setDither(false);
      setIncludeTail(true);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 px-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="export-modal-title"
      onClick={() => {
        if (!isExporting) onClose();
      }}
    >
      <div
        className="w-full max-w-md bg-[#0e1014] border border-[#222630] rounded-lg shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-[#1c1f26]">
          <h2 id="export-modal-title" className="text-[14px] font-semibold text-[#eceef2]">
            Export Audio
          </h2>
          <button
            type="button"
            onClick={onClose}
            disabled={isExporting}
            className="text-[#7b8290] hover:text-white disabled:opacity-40 cursor-pointer"
            aria-label="Close export dialog"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 flex flex-col gap-3.5">
          {/* Quick Presets */}
          <div className="flex flex-col gap-1.5">
            <span className="text-[11px] text-[#7b8290]">Quick Presets</span>
            <div className="grid grid-cols-2 gap-1.5">
              {(
                [
                  ['master-24', '24-bit Master WAV'],
                  ['streaming-16', '16-bit Streaming (Dither)'],
                  ['dry-vocal', 'Dry Vocal Stem'],
                  ['wet-vocal', 'Wet Vocal Stem'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  disabled={isExporting}
                  onClick={() => applyPreset(id)}
                  className="h-7 px-2 rounded bg-[#14171d] hover:bg-[#1c2028] text-[11px] font-medium text-[#c7ccd6] hover:text-[#eceef2] cursor-pointer disabled:opacity-40"
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {/* Mode Toggle */}
          <div className="flex flex-col gap-1.5">
            <span className="text-[11px] text-[#7b8290]">Output Mode</span>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                disabled={isExporting}
                onClick={() => {
                  setMode('mixdown');
                  setStemFilter('all');
                }}
                className={`h-8 rounded text-[12px] font-medium cursor-pointer transition-colors ${
                  mode === 'mixdown'
                    ? 'bg-[#e8a33a]/15 text-[#f3be66] ring-1 ring-[#e8a33a]/50'
                    : 'bg-[#14171d] text-[#8b929e] hover:text-[#eceef2]'
                }`}
              >
                Mixdown (.wav)
              </button>
              <button
                type="button"
                disabled={isExporting}
                onClick={() => setMode('stems')}
                className={`h-8 rounded text-[12px] font-medium cursor-pointer transition-colors ${
                  mode === 'stems'
                    ? 'bg-[#e8a33a]/15 text-[#f3be66] ring-1 ring-[#e8a33a]/50'
                    : 'bg-[#14171d] text-[#8b929e] hover:text-[#eceef2]'
                }`}
              >
                Stems (.zip)
              </button>
            </div>
          </div>

          <p className="text-[11px] text-[#7b8290]">
            Renders <span className="text-[#eceef2] font-medium">{projectName}</span> offline with
            full vocal chain DSP.
          </p>

          <div className="grid grid-cols-3 gap-2">
            <label className="flex flex-col gap-1">
              <span className="text-[11px] text-[#7b8290]">Sample Rate</span>
              <select
                value={sampleRate}
                onChange={(e) => setSampleRate(Number(e.target.value) as 44100 | 48000)}
                disabled={isExporting}
                className="h-8 bg-[#14171d] rounded px-2 text-[12px] font-mono text-[#eceef2] focus:outline-none focus:ring-1 focus:ring-[#e8a33a]"
              >
                <option value={48000}>48 kHz</option>
                <option value={44100}>44.1 kHz</option>
              </select>
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-[11px] text-[#7b8290]">Bit Depth</span>
              <select
                value={bitDepth}
                onChange={(e) => {
                  const bd = Number(e.target.value) as 16 | 24;
                  setBitDepth(bd);
                  if (bd === 16) setDither(true);
                  else setDither(false);
                }}
                disabled={isExporting}
                className="h-8 bg-[#14171d] rounded px-2 text-[12px] font-mono text-[#eceef2] focus:outline-none focus:ring-1 focus:ring-[#e8a33a]"
              >
                <option value={24}>24-bit</option>
                <option value={16}>16-bit</option>
              </select>
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-[11px] text-[#7b8290]">Channels</span>
              <select
                value={channels}
                onChange={(e) => setChannels(e.target.value as 'stereo' | 'mono')}
                disabled={isExporting}
                className="h-8 bg-[#14171d] rounded px-2 text-[12px] text-[#eceef2] focus:outline-none focus:ring-1 focus:ring-[#e8a33a]"
              >
                <option value="stereo">Stereo</option>
                <option value="mono">Mono</option>
              </select>
            </label>
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="text-[11px] text-[#7b8290]">Range</span>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                disabled={isExporting}
                onClick={() => setRangeMode('full')}
                className={`h-8 rounded text-[12px] font-medium cursor-pointer transition-colors ${
                  rangeMode === 'full'
                    ? 'bg-[#e8a33a]/15 text-[#f3be66] ring-1 ring-[#e8a33a]/50'
                    : 'bg-[#14171d] text-[#8b929e] hover:text-[#eceef2]'
                }`}
              >
                Full Arrangement
              </button>
              <button
                type="button"
                disabled={isExporting || !hasLoopRegion}
                onClick={() => setRangeMode('loop')}
                className={`h-8 rounded text-[12px] font-medium cursor-pointer transition-colors disabled:opacity-30 disabled:pointer-events-none ${
                  rangeMode === 'loop'
                    ? 'bg-[#e8a33a]/15 text-[#f3be66] ring-1 ring-[#e8a33a]/50'
                    : 'bg-[#14171d] text-[#8b929e] hover:text-[#eceef2]'
                }`}
              >
                Loop Region
              </button>
            </div>
          </div>

          <div className="flex flex-col gap-2 pt-1">
            <label className="flex items-center justify-between gap-3 cursor-pointer">
              <span className="text-[12px] text-[#c7ccd6]">Normalize peak to -1.0 dBFS</span>
              <input
                type="checkbox"
                checked={normalize}
                disabled={isExporting}
                onChange={(e) => setNormalize(e.target.checked)}
                className="w-4 h-4 accent-[#e8a33a]"
              />
            </label>

            <label className="flex items-center justify-between gap-3 cursor-pointer">
              <span className="text-[12px] text-[#c7ccd6]">Include reverb & delay FX tail</span>
              <input
                type="checkbox"
                checked={includeTail}
                disabled={isExporting}
                onChange={(e) => setIncludeTail(e.target.checked)}
                className="w-4 h-4 accent-[#e8a33a]"
              />
            </label>

            <label
              className={`flex items-center justify-between gap-3 cursor-pointer ${
                bitDepth !== 16 ? 'opacity-40' : ''
              }`}
            >
              <span className="text-[12px] text-[#c7ccd6]">TPDF dither (16-bit PCM)</span>
              <input
                type="checkbox"
                checked={bitDepth === 16 ? dither : false}
                disabled={isExporting || bitDepth !== 16}
                onChange={(e) => setDither(e.target.checked)}
                className="w-4 h-4 accent-[#e8a33a]"
              />
            </label>
          </div>

          {isExporting && (
            <div className="flex flex-col gap-1.5 pt-1">
              <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-[#a8afb9]">
                <span>{mode === 'stems' ? 'Rendering stems ZIP...' : 'Rendering mixdown...'}</span>
                <span>{Math.round(progress * 100)}%</span>
              </div>
              <div className="h-1 bg-[#161920] rounded-full overflow-hidden">
                <div
                  className="h-full bg-[#e8a33a] transition-[width] duration-150"
                  style={{ width: `${Math.round(progress * 100)}%` }}
                />
              </div>
            </div>
          )}

          {error && (
            <div className="px-3 py-2 rounded bg-[#221618] text-[12px] text-[#ffb4b4]">
              {error}
            </div>
          )}
        </div>

        <div className="px-5 py-3 bg-[#0b0d10] border-t border-[#1c1f26] flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={isExporting}
            className="h-8 px-3 rounded text-[12px] font-medium text-[#8b929e] hover:text-white cursor-pointer disabled:opacity-40"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={isExporting}
            onClick={() =>
              onExport({
                sampleRate,
                bitDepth,
                channels,
                normalize,
                rangeMode,
                mode,
                dither: bitDepth === 16 ? dither : false,
                includeTail,
                stemFilter,
              })
            }
            className="h-8 px-4 flex items-center gap-1.5 rounded bg-[#e8a33a] hover:bg-[#f0b24f] text-[#0c0d10] text-[12px] font-semibold cursor-pointer disabled:opacity-60"
          >
            <Download className="w-3.5 h-3.5" />
            <span>
              {isExporting
                ? 'Rendering...'
                : mode === 'stems'
                  ? 'Export Stems ZIP'
                  : 'Render & Download'}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
};
