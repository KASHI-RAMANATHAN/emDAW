import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  AudioLines,
  Copy,
  Play,
  Plus,
  Redo2,
  Scissors,
  Trash2,
  Undo2,
  Upload,
  Volume2,
  VolumeX,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { AudioClip, LoopRegion, MeterLevels, SnapMode, Track } from '../types/daw';
import { formatDb } from '../audio/musicTheory';
import {
  normalizeAutomationPoints,
  removeAutomationPoint,
  upsertAutomationPoint,
} from '../audio/automation';
import { LevelMeter } from './StudioControls';

interface TimelineViewProps {
  tracks: Track[];
  clips: AudioClip[];
  selectedTrackId: string;
  selectedClipId: string | null;
  playheadSec: number;
  recordStartSec: number;
  bpm: number;
  timeSignature: [number, number];
  loop: LoopRegion;
  trackMeters: Record<string, MeterLevels>;
  isRecording: boolean;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onBeforeClipEdit: () => void;
  onSelectTrack: (trackId: string) => void;
  onSelectClip: (clipId: string | null) => void;
  onSeek: (sec: number) => void;
  onUpdateTrack: (trackId: string, patch: Partial<Track>) => void;
  onAddTrack: (type: 'vocal' | 'instrumental') => void;
  onDeleteTrack: (trackId: string) => void;
  onImportFiles: (files: File[], trackId: string) => void;
  onGeneratePracticeLoop: (trackId: string) => void;
  onUpdateClip: (clipId: string, patch: Partial<AudioClip>) => void;
  onSplitClipAtPlayhead: () => void;
  onDuplicateClip: (clipId: string) => void;
  onAuditionClip: (clipId: string) => void;
  onDeleteClip: (clipId: string) => void;
  onNormalizeClip: (clipId: string) => void;
  onUpdateLoop: (patch: Partial<LoopRegion>) => void;
  missingBufferIds: Set<string>;
  onRelinkClip: (clipId: string, file: File) => void;
  pxPerSec?: number;
  onZoomChange?: (px: number) => void;
  isPlaying?: boolean;
}

const TRACK_HEADER_WIDTH = 248;
const TRACK_HEIGHT = 96;
const RULER_HEIGHT = 32;

const WaveformCanvas: React.FC<{
  peaks: number[];
  trimStart: number;
  duration: number;
  sourceDuration: number;
  gainDb: number;
  fadeIn: number;
  fadeOut: number;
  color: string;
  widthPx: number;
  heightPx: number;
}> = ({
  peaks,
  trimStart,
  duration,
  sourceDuration,
  gainDb,
  fadeIn,
  fadeOut,
  color,
  widthPx,
  heightPx,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(4, Math.floor(widthPx));
    const h = Math.max(20, Math.floor(heightPx));
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    if (!peaks.length || sourceDuration <= 0 || duration <= 0) return;

    const midY = h / 2;
    const gainLin = Math.min(2.2, Math.pow(10, gainDb / 20));
    const startRatio = Math.max(0, Math.min(1, trimStart / sourceDuration));
    const endRatio = Math.max(startRatio, Math.min(1, (trimStart + duration) / sourceDuration));

    const startIdx = Math.floor(startRatio * peaks.length);
    const endIdx = Math.max(startIdx + 1, Math.ceil(endRatio * peaks.length));
    const sliceLen = endIdx - startIdx;

    // Center line
    ctx.fillStyle = 'rgba(255,255,255,0.08)';
    ctx.fillRect(0, midY - 0.5, w, 1);

    const effFadeIn = Math.min(Math.max(0, fadeIn), duration * 0.5);
    const effFadeOut = Math.min(Math.max(0, fadeOut), Math.max(0, duration - effFadeIn));

    ctx.fillStyle = color;
    const barStep = w >= 200 ? 2 : 1;
    for (let x = 0; x < w; x += barStep) {
      const tNorm = x / w;
      const pIdx = Math.min(peaks.length - 1, startIdx + Math.floor(tNorm * sliceLen));
      let amp = peaks[pIdx] * gainLin;

      const secIntoClip = tNorm * duration;
      if (effFadeIn > 0.005 && secIntoClip < effFadeIn) {
        amp *= secIntoClip / effFadeIn;
      }
      if (effFadeOut > 0.005 && secIntoClip > duration - effFadeOut) {
        amp *= Math.max(0, (duration - secIntoClip) / effFadeOut);
      }

      const barH = Math.max(1.5, Math.min(midY - 3, amp * (midY - 4)));
      ctx.fillRect(x, midY - barH, barStep === 2 ? 1.5 : 1, barH * 2);
    }

    // Subtle diagonal fade slope overlays for visual clarity
    if (effFadeIn > 0.02 && duration > 0) {
      const fiW = Math.min(w * 0.5, (effFadeIn / duration) * w);
      ctx.fillStyle = 'rgba(0,0,0,0.34)';
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(fiW, 0);
      ctx.lineTo(0, h);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.45)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, h);
      ctx.lineTo(fiW, 0);
      ctx.stroke();
    }
    if (effFadeOut > 0.02 && duration > 0) {
      const foW = Math.min(w * 0.5, (effFadeOut / duration) * w);
      ctx.fillStyle = 'rgba(0,0,0,0.34)';
      ctx.beginPath();
      ctx.moveTo(w, 0);
      ctx.lineTo(w - foW, 0);
      ctx.lineTo(w, h);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.45)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(w - foW, 0);
      ctx.lineTo(w, h);
      ctx.stroke();
    }
  }, [peaks, trimStart, duration, sourceDuration, gainDb, fadeIn, fadeOut, color, widthPx, heightPx]);

  return (
    <canvas
      ref={canvasRef}
      style={{ width: `${Math.max(4, Math.floor(widthPx))}px`, height: `${heightPx}px` }}
      className="block pointer-events-none"
    />
  );
};

export const TimelineView: React.FC<TimelineViewProps> = ({
  tracks,
  clips,
  selectedTrackId,
  selectedClipId,
  playheadSec,
  recordStartSec,
  bpm,
  timeSignature,
  loop,
  trackMeters,
  isRecording,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  onBeforeClipEdit,
  onSelectTrack,
  onSelectClip,
  onSeek,
  onUpdateTrack,
  onAddTrack,
  onDeleteTrack,
  onImportFiles,
  onGeneratePracticeLoop,
  onUpdateClip,
  onSplitClipAtPlayhead,
  onDuplicateClip,
  onAuditionClip,
  onDeleteClip,
  onNormalizeClip,
  onUpdateLoop,
  missingBufferIds,
  onRelinkClip,
  pxPerSec: controlledPxPerSec,
  onZoomChange,
  isPlaying = false,
}) => {
  const [internalPxPerSec, setInternalPxPerSec] = useState(46);
  const pxPerSec = controlledPxPerSec ?? internalPxPerSec;
  const setPxPerSec = (next: number | ((z: number) => number)) => {
    const val = typeof next === 'function' ? next(pxPerSec) : next;
    const clamped = Math.max(16, Math.min(180, val));
    if (onZoomChange) onZoomChange(clamped);
    else setInternalPxPerSec(clamped);
  };

  const [snapMode, setSnapMode] = useState<SnapMode>('beat');
  const [autoFollow, setAutoFollow] = useState(true);
  const [autoLanes, setAutoLanes] = useState<Record<string, 'off' | 'volume' | 'pan'>>({});
  const [isDragOverTrack, setIsDragOverTrack] = useState<string | null>(null);
  const [dragHoverTrackId, setDragHoverTrackId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const relinkInputRef = useRef<HTMLInputElement | null>(null);
  const pendingImportTrackRef = useRef<string>('');
  const pendingRelinkClipRef = useRef<string>('');
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const tracksContainerRef = useRef<HTMLDivElement | null>(null);

  const dragStateRef = useRef<
    | {
        type: 'move' | 'trimLeft' | 'trimRight';
        clipId: string;
        startClientX: number;
        startClientY: number;
        origStart: number;
        origTrimStart: number;
        origDuration: number;
        origTrackId: string;
        sourceDuration: number;
      }
    | {
        type: 'loopStart' | 'loopEnd' | 'loopMove';
        startClientX: number;
        origLoopStart: number;
        origLoopEnd: number;
      }
    | {
        type: 'autoPoint';
        trackId: string;
        param: 'volume' | 'pan';
        pointIndex: number;
        laneTopPx: number;
        laneHeightPx: number;
      }
    | null
  >(null);

  const selectedClip = useMemo(
    () => clips.find((c) => c.id === selectedClipId) || null,
    [clips, selectedClipId]
  );

  const totalTimelineSec = useMemo(() => {
    let maxEnd = 60;
    for (const c of clips) {
      maxEnd = Math.max(maxEnd, c.startTime + c.duration + 16);
    }
    return Math.max(maxEnd, playheadSec + 16, loop.end + 8);
  }, [clips, playheadSec, loop.end]);

  const timelineWidthPx = Math.ceil(totalTimelineSec * pxPerSec);
  const beatSec = 60 / Math.max(40, bpm || 120);
  const barSec = beatSec * (timeSignature[0] || 4);
  const barCount = Math.ceil(totalTimelineSec / barSec);

  const snapGridSec = useMemo(() => {
    if (snapMode === 'off') return 0;
    if (snapMode === 'bar') return barSec;
    if (snapMode === 'beat') return beatSec;
    if (snapMode === '1/8') return beatSec * 0.5;
    return beatSec * 0.25;
  }, [snapMode, barSec, beatSec]);

  const snapTime = (rawSec: number, excludeClipId?: string): number => {
    const clamped = Math.max(0, rawSec);
    if (snapMode === 'off') return clamped;
    const edgeTolSec = Math.max(0.03, 10 / pxPerSec);
    // Prioritize nearby clip edges for tight vocal comping/butt-edits
    let bestEdge = clamped;
    let bestEdgeDist = edgeTolSec;
    for (const c of clips) {
      if (c.id === excludeClipId) continue;
      for (const edge of [c.startTime, c.startTime + c.duration]) {
        const d = Math.abs(edge - clamped);
        if (d < bestEdgeDist) {
          bestEdgeDist = d;
          bestEdge = edge;
        }
      }
    }
    if (bestEdgeDist < edgeTolSec) return bestEdge;
    if (snapGridSec <= 0) return clamped;
    return Math.max(0, Math.round(clamped / snapGridSec) * snapGridSec);
  };

  // Auto-follow playhead smoothly during playback or recording
  useEffect(() => {
    if (!autoFollow || (!isPlaying && !isRecording)) return;
    const scroller = scrollRef.current;
    if (!scroller) return;
    const headX = playheadSec * pxPerSec;
    const viewLeft = scroller.scrollLeft;
    const viewRight = viewLeft + scroller.clientWidth;
    if (headX > viewRight - 64 || headX < viewLeft + 24) {
      scroller.scrollLeft = Math.max(0, headX - scroller.clientWidth * 0.2);
    }
  }, [playheadSec, pxPerSec, autoFollow, isPlaying, isRecording]);

  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      const ds = dragStateRef.current;
      if (!ds) return;

      if (ds.type === 'autoPoint') {
        const scroller = scrollRef.current;
        if (!scroller) return;
        const scrollerRect = scroller.getBoundingClientRect();
        const relX = e.clientX - scrollerRect.left + scroller.scrollLeft;
        const rawTime = Math.max(0, relX / pxPerSec);
        const timeSec = e.altKey ? rawTime : snapTime(rawTime);
        const pad = 8;
        const usableH = Math.max(12, ds.laneHeightPx - pad * 2);
        const ratio = Math.max(0, Math.min(1, 1 - (e.clientY - ds.laneTopPx - pad) / usableH));
        const value = ds.param === 'volume' ? ratio * 1.4 : ratio * 2 - 1;
        const trk = tracks.find((t) => t.id === ds.trackId);
        if (!trk) return;
        const existingAuto = trk.automation ?? { volume: [], pan: [] };
        const pts = [...existingAuto[ds.param]];
        if (!pts[ds.pointIndex]) return;
        pts[ds.pointIndex] = { timeSec, value };
        const minV = ds.param === 'volume' ? 0 : -1;
        const maxV = ds.param === 'volume' ? 1.4 : 1;
        const nextPts = normalizeAutomationPoints(pts, minV, maxV);
        const newIdx = nextPts.findIndex(
          (p) => Math.abs(p.timeSec - timeSec) < 0.006 && Math.abs(p.value - value) < 1e-4
        );
        if (newIdx >= 0) ds.pointIndex = newIdx;
        onUpdateTrack(ds.trackId, {
          automation: {
            ...existingAuto,
            [ds.param]: nextPts,
          },
        });
        return;
      }

      const dx = e.clientX - ds.startClientX;
      const dt = dx / pxPerSec;

      if (ds.type === 'loopStart') {
        const snapped = snapTime(Math.min(ds.origLoopEnd - 0.5, ds.origLoopStart + dt));
        onUpdateLoop({ start: Math.min(ds.origLoopEnd - 0.5, snapped) });
        return;
      }
      if (ds.type === 'loopEnd') {
        const snapped = snapTime(Math.max(ds.origLoopStart + 0.5, ds.origLoopEnd + dt));
        onUpdateLoop({ end: Math.max(ds.origLoopStart + 0.5, snapped) });
        return;
      }
      if (ds.type === 'loopMove') {
        const dur = ds.origLoopEnd - ds.origLoopStart;
        const nextStart = snapTime(Math.max(0, ds.origLoopStart + dt));
        onUpdateLoop({ start: nextStart, end: nextStart + dur });
        return;
      }

      if (ds.type === 'move') {
        const rawStart = Math.max(0, ds.origStart + dt);
        const nextStart = e.altKey ? rawStart : snapTime(rawStart, ds.clipId);
        let nextTrackId = ds.origTrackId;
        const lanesEl = tracksContainerRef.current;
        if (lanesEl) {
          const rect = lanesEl.getBoundingClientRect();
          const relY = e.clientY - rect.top;
          const idx = Math.floor(relY / TRACK_HEIGHT);
          if (idx >= 0 && idx < tracks.length) {
            nextTrackId = tracks[idx].id;
            setDragHoverTrackId(nextTrackId !== ds.origTrackId ? nextTrackId : null);
          }
        }
        onUpdateClip(ds.clipId, { startTime: nextStart, trackId: nextTrackId });
        if (nextTrackId !== ds.origTrackId) {
          onSelectTrack(nextTrackId);
        }
      } else if (ds.type === 'trimLeft') {
        const rawDt = dt;
        const targetStart = e.altKey
          ? ds.origStart + rawDt
          : snapTime(ds.origStart + rawDt, ds.clipId);
        const snappedDt = targetStart - ds.origStart;
        const clampedDt = Math.max(
          -ds.origTrimStart,
          -ds.origStart,
          Math.min(ds.origDuration - 0.1, snappedDt)
        );
        onUpdateClip(ds.clipId, {
          startTime: Math.max(0, ds.origStart + clampedDt),
          trimStart: Math.max(0, ds.origTrimStart + clampedDt),
          duration: Math.max(0.1, ds.origDuration - clampedDt),
        });
      } else if (ds.type === 'trimRight') {
        const maxDur = ds.sourceDuration - ds.origTrimStart;
        const rawEnd = ds.origStart + ds.origDuration + dt;
        const snappedEnd = e.altKey ? rawEnd : snapTime(rawEnd, ds.clipId);
        const nextDur = Math.max(0.1, Math.min(maxDur, snappedEnd - ds.origStart));
        onUpdateClip(ds.clipId, { duration: nextDur });
      }
    };

    const handleMouseUp = () => {
      dragStateRef.current = null;
      setDragHoverTrackId(null);
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [pxPerSec, onUpdateClip, onUpdateLoop, onSelectTrack, tracks, clips, snapMode, snapGridSec]);

  const triggerImportForTrack = (trackId: string) => {
    pendingImportTrackRef.current = trackId;
    fileInputRef.current?.click();
  };

  const handleRulerMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    onSeek(Math.max(0, x / pxPerSec));
  };

  const instrumentalTrack = tracks.find((t) => t.type === 'instrumental') || tracks[0];
  const hasInstrumentalClip = clips.some((c) => c.trackId === instrumentalTrack?.id);

  return (
    <div className="flex flex-col flex-1 min-h-0 bg-[#090a0c]">
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept="audio/*,.wav,.mp3,.m4a,.flac,.ogg,.aac"
        className="hidden"
        onChange={(e) => {
          const files = e.target.files ? Array.from(e.target.files) : [];
          const tId = pendingImportTrackRef.current || selectedTrackId || tracks[0]?.id;
          if (files.length > 0 && tId) {
            onImportFiles(files, tId);
          }
          e.target.value = '';
        }}
      />
      <input
        ref={relinkInputRef}
        type="file"
        accept="audio/*,.wav,.mp3,.m4a,.flac,.ogg,.aac"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          const clipId = pendingRelinkClipRef.current;
          if (file && clipId) {
            onRelinkClip(clipId, file);
          }
          e.target.value = '';
        }}
      />

      {/* Timeline toolbar */}
      <div className="h-9 shrink-0 flex items-center justify-between gap-4 px-3 bg-[#0b0d10] border-b border-[#1c1f26]">
        <div className="flex items-center gap-1 min-w-0">
          <button
            type="button"
            onClick={() => triggerImportForTrack(instrumentalTrack?.id || selectedTrackId)}
            className="h-6 px-2 flex items-center gap-1.5 rounded bg-[#141820] hover:bg-[#1b202b] text-[11px] font-medium text-[#dfe3ea] whitespace-nowrap shrink-0 transition-colors cursor-pointer"
          >
            <Upload className="w-3 h-3 text-[#4ea1f3]" />
            <span>Import Beat</span>
          </button>

          <button
            type="button"
            onClick={() => onAddTrack('vocal')}
            className="h-6 px-2 flex items-center gap-1 rounded text-[11px] font-medium text-[#9aa2ae] hover:text-[#eceef2] hover:bg-[#15181f] whitespace-nowrap shrink-0 transition-colors cursor-pointer"
          >
            <Plus className="w-3 h-3" />
            <span>Vocal Track</span>
          </button>

          <span className="h-3.5 w-px bg-[#1f232c] mx-1" />

          <button
            type="button"
            onClick={onUndo}
            disabled={!canUndo}
            title="Undo (Ctrl+Z)"
            aria-label="Undo"
            className="w-6 h-6 flex items-center justify-center rounded text-[#9aa2ae] hover:text-[#eceef2] hover:bg-[#15181f] disabled:opacity-25 disabled:pointer-events-none cursor-pointer"
          >
            <Undo2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onRedo}
            disabled={!canRedo}
            title="Redo (Ctrl+Y)"
            aria-label="Redo"
            className="w-6 h-6 flex items-center justify-center rounded text-[#9aa2ae] hover:text-[#eceef2] hover:bg-[#15181f] disabled:opacity-25 disabled:pointer-events-none cursor-pointer"
          >
            <Redo2 className="w-3.5 h-3.5" />
          </button>

          <span className="h-3.5 w-px bg-[#1f232c] mx-1" />

          <button
            type="button"
            onClick={onSplitClipAtPlayhead}
            disabled={!selectedClip}
            title="Split selected clip at playhead (S)"
            className="h-6 px-2 flex items-center gap-1 rounded text-[11px] font-medium text-[#9aa2ae] hover:text-[#eceef2] hover:bg-[#15181f] disabled:opacity-30 disabled:pointer-events-none whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Scissors className="w-3 h-3" />
            <span>Split</span>
          </button>
          <button
            type="button"
            onClick={() => selectedClip && onDuplicateClip(selectedClip.id)}
            disabled={!selectedClip}
            title="Duplicate selected take"
            className="h-6 px-2 flex items-center gap-1 rounded text-[11px] font-medium text-[#9aa2ae] hover:text-[#eceef2] hover:bg-[#15181f] disabled:opacity-30 disabled:pointer-events-none whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Copy className="w-3 h-3" />
            <span>Duplicate</span>
          </button>
          <button
            type="button"
            onClick={() => selectedClip && onAuditionClip(selectedClip.id)}
            disabled={!selectedClip}
            title="Audition selected take solo"
            className="h-6 px-2 flex items-center gap-1 rounded text-[11px] font-medium text-[#9aa2ae] hover:text-[#eceef2] hover:bg-[#15181f] disabled:opacity-30 disabled:pointer-events-none whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Play className="w-3 h-3 text-[#4ea1f3]" />
            <span>Audition</span>
          </button>
          <button
            type="button"
            onClick={() => selectedClip && onDeleteClip(selectedClip.id)}
            disabled={!selectedClip}
            title="Delete selected clip (Delete)"
            className="h-6 px-2 flex items-center gap-1 rounded text-[11px] font-medium text-[#9aa2ae] hover:text-[#f06e6e] hover:bg-[#221618] disabled:opacity-30 disabled:pointer-events-none whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Trash2 className="w-3 h-3" />
            <span>Delete</span>
          </button>
        </div>

        {/* Right: Snap, Auto-Follow & Zoom controls */}
        <div className="flex items-center gap-2 shrink-0">
          <label className="flex items-center gap-1.5 text-[11px] text-[#7b8290]">
            <span>Snap</span>
            <select
              value={snapMode}
              onChange={(e) => setSnapMode(e.target.value as SnapMode)}
              className="h-6 bg-[#13161c] rounded px-1.5 text-[11px] font-mono text-[#dfe3ea] focus:outline-none focus:ring-1 focus:ring-[#e8a33a]"
              title="Snap-to-grid (hold Alt while dragging to bypass)"
            >
              <option value="off">Off</option>
              <option value="bar">Bar</option>
              <option value="beat">Beat</option>
              <option value="1/8">1/8</option>
              <option value="1/16">1/16</option>
            </select>
          </label>

          <button
            type="button"
            onClick={() => setAutoFollow((f) => !f)}
            title="Auto-scroll timeline to follow playhead"
            className={`h-6 px-2 rounded text-[11px] font-medium transition-colors cursor-pointer ${
              autoFollow
                ? 'bg-[#e8a33a]/15 text-[#f3be66]'
                : 'text-[#7b8290] hover:text-[#eceef2] hover:bg-[#15181f]'
            }`}
          >
            Follow
          </button>

          <span className="h-3.5 w-px bg-[#1f232c]" />

          <button
            type="button"
            onClick={() => setPxPerSec((z) => Math.max(16, z - 12))}
            aria-label="Zoom out timeline"
            title="Zoom out (-)"
            className="w-6 h-6 flex items-center justify-center rounded text-[#7b8290] hover:text-[#eceef2] hover:bg-[#15181f] cursor-pointer"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <span className="text-[10px] font-mono tabular-nums text-[#7b8290] w-9 text-center">
            {pxPerSec}px
          </span>
          <button
            type="button"
            onClick={() => setPxPerSec((z) => Math.min(180, z + 12))}
            aria-label="Zoom in timeline"
            title="Zoom in (+)"
            className="w-6 h-6 flex items-center justify-center rounded text-[#7b8290] hover:text-[#eceef2] hover:bg-[#15181f] cursor-pointer"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Selected Take / Clip Inspector Strip */}
      {selectedClip && (
        <div className="h-8 shrink-0 flex items-center gap-3 px-3 bg-[#0d0f13] border-b border-[#1c1f26] text-[11px] text-[#8b929e] overflow-x-auto">
          <input
            type="text"
            value={selectedClip.name}
            aria-label="Take name"
            onFocus={onBeforeClipEdit}
            onChange={(e) => onUpdateClip(selectedClip.id, { name: e.target.value })}
            className="h-6 w-36 bg-[#13161c] focus:ring-1 focus:ring-[#e8a33a] rounded px-2 text-[11px] font-medium text-[#eceef2] focus:outline-none shrink-0"
          />

          <label className="flex items-center gap-1.5 whitespace-nowrap shrink-0">
            <span>Track</span>
            <select
              value={selectedClip.trackId}
              onChange={(e) => {
                onBeforeClipEdit();
                onUpdateClip(selectedClip.id, { trackId: e.target.value });
                onSelectTrack(e.target.value);
              }}
              className="h-6 bg-[#13161c] rounded px-1.5 text-[11px] text-[#eceef2] focus:outline-none focus:ring-1 focus:ring-[#e8a33a]"
            >
              {tracks.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </label>

          <span className="h-3 w-px bg-[#1f232c] shrink-0" />

          <label className="flex items-center gap-1.5 whitespace-nowrap shrink-0">
            <span>Gain</span>
            <input
              type="range"
              min={-18}
              max={12}
              step={0.5}
              value={selectedClip.gainDb}
              onMouseDown={onBeforeClipEdit}
              onChange={(e) =>
                onUpdateClip(selectedClip.id, { gainDb: parseFloat(e.target.value) })
              }
              className="studio-slider w-16"
            />
            <span className="font-mono tabular-nums text-[#dfe3ea] w-11">
              {selectedClip.gainDb > 0 ? '+' : ''}
              {selectedClip.gainDb.toFixed(1)}dB
            </span>
          </label>

          <label className="flex items-center gap-1.5 whitespace-nowrap shrink-0">
            <span>Fade In</span>
            <input
              type="range"
              min={0}
              max={Math.max(0, Math.min(3, selectedClip.duration - selectedClip.fadeOut))}
              step={0.01}
              value={selectedClip.fadeIn}
              onMouseDown={onBeforeClipEdit}
              onChange={(e) =>
                onUpdateClip(selectedClip.id, {
                  fadeIn: Math.min(
                    parseFloat(e.target.value),
                    Math.max(0, selectedClip.duration - selectedClip.fadeOut)
                  ),
                })
              }
              className="studio-slider w-14"
            />
            <span className="font-mono tabular-nums text-[#dfe3ea] w-9">
              {selectedClip.fadeIn.toFixed(2)}s
            </span>
          </label>

          <label className="flex items-center gap-1.5 whitespace-nowrap shrink-0">
            <span>Fade Out</span>
            <input
              type="range"
              min={0}
              max={Math.max(0, Math.min(3, selectedClip.duration - selectedClip.fadeIn))}
              step={0.01}
              value={selectedClip.fadeOut}
              onMouseDown={onBeforeClipEdit}
              onChange={(e) =>
                onUpdateClip(selectedClip.id, {
                  fadeOut: Math.min(
                    parseFloat(e.target.value),
                    Math.max(0, selectedClip.duration - selectedClip.fadeIn)
                  ),
                })
              }
              className="studio-slider w-14"
            />
            <span className="font-mono tabular-nums text-[#dfe3ea] w-9">
              {selectedClip.fadeOut.toFixed(2)}s
            </span>
          </label>

          <span className="font-mono tabular-nums text-[#676f7d] whitespace-nowrap shrink-0">
            {selectedClip.duration.toFixed(2)}s
          </span>

          <button
            type="button"
            onClick={() => {
              onBeforeClipEdit();
              onUpdateClip(selectedClip.id, { compMuted: !selectedClip.compMuted });
            }}
            title="Mute or activate this take for comping (X)"
            className={`h-6 px-2 rounded text-[11px] font-medium transition-colors cursor-pointer shrink-0 ${
              selectedClip.compMuted
                ? 'bg-[#e8a33a]/20 text-[#f3be66]'
                : 'bg-[#15181f] text-[#b4bcc8] hover:text-[#eceef2]'
            }`}
          >
            {selectedClip.compMuted ? 'Unmute Take' : 'Mute Take'}
          </button>

          {missingBufferIds.has(selectedClip.bufferId) && (
            <button
              type="button"
              onClick={() => {
                pendingRelinkClipRef.current = selectedClip.id;
                relinkInputRef.current?.click();
              }}
              className="h-6 px-2 flex items-center gap-1 rounded bg-[#e04f4f]/15 text-[11px] font-medium text-[#ffb4b4] hover:bg-[#e04f4f]/25 transition-colors cursor-pointer shrink-0 ml-auto"
            >
              <AlertTriangle className="w-3 h-3" />
              <span>Relink Missing Audio</span>
            </button>
          )}

          <button
            type="button"
            disabled={missingBufferIds.has(selectedClip.bufferId)}
            onClick={() => onNormalizeClip(selectedClip.id)}
            title="Create normalized copy (-1.0 dBFS); keeps original recording intact"
            className={`h-6 px-2 rounded bg-[#15181f] text-[11px] text-[#b4bcc8] hover:text-[#f2be66] transition-colors cursor-pointer disabled:opacity-35 disabled:pointer-events-none shrink-0 ${
              missingBufferIds.has(selectedClip.bufferId) ? '' : 'ml-auto'
            }`}
          >
            Normalize Copy
          </button>
        </div>
      )}

      {/* Scrollable Multitrack Grid */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* Sticky Left Track Headers */}
        <div
          style={{ width: `${TRACK_HEADER_WIDTH}px` }}
          className="shrink-0 flex flex-col bg-[#0c0e11] border-r border-[#1c1f26]"
        >
          {/* Corner cell above track headers */}
          <div
            style={{ height: `${RULER_HEIGHT}px` }}
            className="shrink-0 flex items-center justify-between px-3 border-b border-[#1c1f26] text-[11px] text-[#6d7482]"
          >
            <span>Tracks ({tracks.length})</span>
            <button
              type="button"
              onClick={() => onAddTrack('instrumental')}
              className="text-[11px] text-[#8b929e] hover:text-[#eceef2] cursor-pointer"
            >
              + Audio
            </button>
          </div>

          <div className="flex-1 overflow-y-auto overflow-x-hidden">
            {tracks.map((track) => {
              const isSelected = track.id === selectedTrackId;
              const meter = trackMeters[track.id] || { peak: 0, rms: 0, clipped: false };

              return (
                <div
                  key={track.id}
                  onClick={() => onSelectTrack(track.id)}
                  style={{ height: `${TRACK_HEIGHT}px` }}
                  className={`relative px-3 py-2 flex flex-col justify-between border-b border-[#181b22] transition-colors cursor-pointer ${
                    isSelected ? 'bg-[#13161c]' : 'bg-[#0c0e11] hover:bg-[#101318]'
                  }`}
                >
                  {/* Top row: Track color dot, name, delete */}
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className="w-2 h-2 rounded-full shrink-0"
                        style={{ backgroundColor: track.color }}
                      />
                      <input
                        type="text"
                        value={track.name}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => onUpdateTrack(track.id, { name: e.target.value })}
                        className="bg-transparent text-[12px] font-medium text-[#eceef2] w-full min-w-0 truncate focus:outline-none focus:bg-[#161920] focus:px-1 rounded"
                      />
                    </div>
                    {tracks.length > 1 && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onDeleteTrack(track.id);
                        }}
                        aria-label={`Delete ${track.name}`}
                        className="text-[#59606c] hover:text-[#e04f4f] p-0.5 shrink-0 cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    )}
                  </div>

                  {/* Middle row: M / S / Arm / FX */}
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onUpdateTrack(track.id, { muted: !track.muted });
                      }}
                      className={`h-5 w-6 text-[10px] font-semibold rounded transition-colors cursor-pointer ${
                        track.muted
                          ? 'bg-[#e8a33a] text-[#0c0d10]'
                          : 'bg-[#14171d] text-[#7b8290] hover:text-[#eceef2]'
                      }`}
                    >
                      M
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onUpdateTrack(track.id, { solo: !track.solo });
                      }}
                      className={`h-5 w-6 text-[10px] font-semibold rounded transition-colors cursor-pointer ${
                        track.solo
                          ? 'bg-[#4ea1f3] text-[#0a121a]'
                          : 'bg-[#14171d] text-[#7b8290] hover:text-[#eceef2]'
                      }`}
                    >
                      S
                    </button>
                    {track.type === 'vocal' && (
                      <>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onUpdateTrack(track.id, { armed: !track.armed });
                          }}
                          title="Arm track for vocal recording"
                          className={`h-5 px-1.5 text-[10px] font-semibold rounded transition-colors cursor-pointer ${
                            track.armed
                              ? 'bg-[#e04f4f] text-white'
                              : 'bg-[#14171d] text-[#a87575] hover:text-[#eceef2]'
                          }`}
                        >
                          Arm
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onUpdateTrack(track.id, { fxEnabled: !track.fxEnabled });
                          }}
                          title="Toggle vocal effects chain"
                          className={`h-5 px-1.5 text-[10px] font-semibold rounded transition-colors cursor-pointer ${
                            track.fxEnabled
                              ? 'bg-[#e8a33a]/15 text-[#f3be66]'
                              : 'bg-[#14171d] text-[#6d7482] hover:text-[#eceef2]'
                          }`}
                        >
                          FX
                        </button>
                      </>
                    )}
                    {track.type === 'instrumental' && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          triggerImportForTrack(track.id);
                        }}
                        className="h-5 px-2 text-[10px] font-medium rounded bg-[#14171d] text-[#8b929e] hover:text-[#eceef2] transition-colors cursor-pointer"
                      >
                        Load File
                      </button>
                    )}
                    {(() => {
                      const lane = autoLanes[track.id] ?? 'off';
                      const hasAuto = Boolean(
                        track.automation?.volume?.length || track.automation?.pan?.length
                      );
                      const nextLane =
                        lane === 'off' ? 'volume' : lane === 'volume' ? 'pan' : 'off';
                      return (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setAutoLanes((prev) => ({ ...prev, [track.id]: nextLane }));
                          }}
                          title="Cycle automation lane overlay (Off / Vol / Pan)"
                          className={`ml-auto h-5 px-1.5 text-[10px] font-medium rounded transition-colors cursor-pointer flex items-center gap-1 ${
                            lane !== 'off'
                              ? 'bg-[#4ea1f3]/15 text-[#9acbfd]'
                              : 'bg-[#14171d] text-[#6d7482] hover:text-[#eceef2]'
                          }`}
                        >
                          {lane === 'volume' ? 'Vol' : lane === 'pan' ? 'Pan' : 'Auto'}
                          {lane === 'off' && hasAuto && (
                            <span className="w-1.5 h-1.5 rounded-full bg-[#e8a33a]" />
                          )}
                        </button>
                      );
                    })()}
                  </div>

                  {/* Bottom row: Volume slider + dB readout + mini level meter */}
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onUpdateTrack(track.id, { muted: !track.muted });
                      }}
                      className="text-[#6d7482] hover:text-[#eceef2] cursor-pointer"
                      aria-label="Toggle mute"
                    >
                      {track.muted ? (
                        <VolumeX className="w-3 h-3 text-[#e8a33a]" />
                      ) : (
                        <Volume2 className="w-3 h-3" />
                      )}
                    </button>
                    <input
                      type="range"
                      min={0}
                      max={1.4}
                      step={0.01}
                      value={track.volume}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) =>
                        onUpdateTrack(track.id, { volume: parseFloat(e.target.value) })
                      }
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        onUpdateTrack(track.id, { volume: 1.0 });
                      }}
                      className="studio-slider flex-1"
                    />
                    <span className="font-mono tabular-nums text-[10px] text-[#8b929e] w-9 text-right">
                      {formatDb(track.volume)}
                    </span>
                    <LevelMeter levels={meter} className="w-9 shrink-0" />
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Scrollable Right Lanes + Time Ruler */}
        <div
          ref={scrollRef}
          className="flex-1 overflow-auto relative bg-[#090a0c]"
          onClick={() => onSelectClip(null)}
        >
          <div style={{ width: `${timelineWidthPx}px` }} className="relative min-h-full">
            {/* Time Ruler */}
            <div
              onMouseDown={handleRulerMouseDown}
              style={{ height: `${RULER_HEIGHT}px` }}
              className="sticky top-0 z-20 bg-[#0b0d10] border-b border-[#1c1f26] relative cursor-pointer select-none"
            >
              {/* Draggable Loop Region Bar + Start/End Handles on Ruler */}
              {loop.end > loop.start && (
                <div
                  onMouseDown={(e) => {
                    e.stopPropagation();
                    onBeforeClipEdit();
                    dragStateRef.current = {
                      type: 'loopMove',
                      startClientX: e.clientX,
                      origLoopStart: loop.start,
                      origLoopEnd: loop.end,
                    };
                  }}
                  className={`absolute top-0 h-[10px] z-10 cursor-grab active:cursor-grabbing ${
                    loop.enabled ? 'bg-[#e8a33a]/85' : 'bg-[#465063]/80'
                  }`}
                  style={{
                    left: `${loop.start * pxPerSec}px`,
                    width: `${Math.max(14, (loop.end - loop.start) * pxPerSec)}px`,
                  }}
                  title="Drag bar to move loop region, or drag edges to resize"
                >
                  <div
                    onMouseDown={(e) => {
                      e.stopPropagation();
                      onBeforeClipEdit();
                      dragStateRef.current = {
                        type: 'loopStart',
                        startClientX: e.clientX,
                        origLoopStart: loop.start,
                        origLoopEnd: loop.end,
                      };
                    }}
                    className="absolute left-0 top-0 bottom-0 w-2.5 bg-white/40 hover:bg-white/75 cursor-ew-resize"
                    title="Drag to resize loop start"
                  />
                  <div
                    onMouseDown={(e) => {
                      e.stopPropagation();
                      onBeforeClipEdit();
                      dragStateRef.current = {
                        type: 'loopEnd',
                        startClientX: e.clientX,
                        origLoopStart: loop.start,
                        origLoopEnd: loop.end,
                      };
                    }}
                    className="absolute right-0 top-0 bottom-0 w-2.5 bg-white/40 hover:bg-white/75 cursor-ew-resize"
                    title="Drag to resize loop end"
                  />
                </div>
              )}

              {Array.from({ length: barCount }).map((_, idx) => {
                const x = idx * barSec * pxPerSec;
                return (
                  <div
                    key={idx}
                    style={{ left: `${x}px` }}
                    className="absolute top-0 bottom-0 flex flex-col justify-end pointer-events-none"
                  >
                    <span className="text-[10px] font-mono tabular-nums text-[#8d97a7] pl-1.5 pb-1 leading-none">
                      {idx + 1}
                    </span>
                    <div className="w-px h-2 bg-[#394151]" />
                  </div>
                );
              })}

              {/* Quick Loop Set button anchored near loop end */}
              <button
                type="button"
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  onUpdateLoop({ start: 0, end: barSec * 8, enabled: !loop.enabled });
                }}
                className="sr-only"
              >
                Toggle 8 bar loop
              </button>
            </div>

            {/* Track Lanes */}
            <div ref={tracksContainerRef} className="relative">
            {tracks.map((track) => {
              const trackClips = clips.filter((c) => c.trackId === track.id);
              const isDropTarget = isDragOverTrack === track.id || dragHoverTrackId === track.id;

              return (
                <div
                  key={track.id}
                  style={{ height: `${TRACK_HEIGHT}px` }}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setIsDragOverTrack(track.id);
                  }}
                  onDragLeave={() => setIsDragOverTrack(null)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setIsDragOverTrack(null);
                    const files = e.dataTransfer.files ? Array.from(e.dataTransfer.files) : [];
                    if (files.length > 0) onImportFiles(files, track.id);
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelectTrack(track.id);
                    onSelectClip(null);
                  }}
                  className={`relative border-b border-[#161920] ${
                    track.id === selectedTrackId ? 'bg-[#0e1015]' : 'bg-[#090a0c]'
                  } ${isDropTarget ? 'ring-1 ring-inset ring-[#4ea1f3] bg-[#4ea1f3]/8' : ''}`}
                >
                  {/* Vertical Bar Grid Lines */}
                  {Array.from({ length: barCount }).map((_, idx) => (
                    <div
                      key={idx}
                      style={{ left: `${idx * barSec * pxPerSec}px` }}
                      className="absolute top-0 bottom-0 w-px bg-[#15181f] pointer-events-none"
                    />
                  ))}

                  {/* Loop Shade */}
                  {loop.enabled && loop.end > loop.start && (
                    <div
                      style={{
                        left: `${loop.start * pxPerSec}px`,
                        width: `${(loop.end - loop.start) * pxPerSec}px`,
                      }}
                      className="absolute top-0 bottom-0 bg-[#e8a33a]/[0.04] pointer-events-none"
                    />
                  )}

                  {/* Helpful empty-state action on instrumental track */}
                  {track.type === 'instrumental' &&
                    trackClips.length === 0 &&
                    !hasInstrumentalClip && (
                      <div className="sticky left-4 inline-flex items-center gap-3 h-full px-3">
                        <AudioLines className="w-4 h-4 text-[#4ea1f3]" />
                        <span className="text-[12px] text-[#7b8290]">
                          Drop an instrumental MP3 / WAV here
                        </span>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            triggerImportForTrack(track.id);
                          }}
                          className="px-2.5 py-1 rounded bg-[#141820] hover:bg-[#1c222d] text-[11px] font-medium text-[#eceef2] cursor-pointer"
                        >
                          Choose File
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onGeneratePracticeLoop(track.id);
                          }}
                          className="px-2.5 py-1 rounded bg-[#4ea1f3]/12 hover:bg-[#4ea1f3]/20 text-[11px] font-medium text-[#8ec6fb] cursor-pointer"
                        >
                          Generate Practice Loop
                        </button>
                      </div>
                    )}

                  {/* Live Recording placeholder strip */}
                  {isRecording && track.armed && track.type === 'vocal' && (
                    <div
                      style={{
                        left: `${Math.max(0, recordStartSec) * pxPerSec}px`,
                        width: `${Math.max(16, Math.max(0.15, playheadSec - recordStartSec) * pxPerSec)}px`,
                      }}
                      className="absolute top-2 bottom-2 rounded bg-[#e04f4f]/15 border border-[#e04f4f]/60 flex items-center px-2 pointer-events-none overflow-hidden"
                    >
                      <span className="text-[11px] font-medium text-[#ffb4b4] truncate">
                        Recording...
                      </span>
                    </div>
                  )}

                  {/* Audio Clips */}
                  {trackClips.map((clip) => {
                    const leftPx = clip.startTime * pxPerSec;
                    const widthPx = Math.max(18, clip.duration * pxPerSec);
                    const isClipSelected = clip.id === selectedClipId;
                    const isMissingAudio = missingBufferIds.has(clip.bufferId);

                    return (
                      <div
                        key={clip.id}
                        style={{
                          left: `${leftPx}px`,
                          width: `${widthPx}px`,
                          borderColor: isMissingAudio
                            ? '#e04f4f'
                            : isClipSelected
                              ? '#eceef2'
                              : `${track.color}55`,
                        }}
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectTrack(track.id);
                          onSelectClip(clip.id);
                        }}
                        onMouseDown={(e) => {
                          if ((e.target as HTMLElement).dataset.handle) return;
                          e.stopPropagation();
                          onSelectTrack(track.id);
                          onSelectClip(clip.id);
                          onBeforeClipEdit();
                          dragStateRef.current = {
                            type: 'move',
                            clipId: clip.id,
                            startClientX: e.clientX,
                            startClientY: e.clientY,
                            origStart: clip.startTime,
                            origTrimStart: clip.trimStart,
                            origDuration: clip.duration,
                            origTrackId: clip.trackId,
                            sourceDuration: clip.sourceDuration,
                          };
                        }}
                        className={`absolute top-1.5 bottom-1.5 rounded border overflow-hidden select-none cursor-grab active:cursor-grabbing ${
                          isClipSelected ? 'ring-1 ring-[#e8a33a]' : ''
                        } ${clip.compMuted ? 'opacity-35 grayscale' : ''}`}
                      >
                        {/* Background tint */}
                        <div
                          className="absolute inset-0 pointer-events-none"
                          style={{
                            backgroundColor: isMissingAudio ? '#e04f4f18' : `${track.color}14`,
                          }}
                        />

                        {/* Clip header strip */}
                        <div className="relative h-5 px-2 flex items-center justify-between gap-1 text-[10px] font-medium text-[#eceef2] bg-[#0c0e12]/70 border-b border-white/[0.06] pointer-events-none">
                          <span className="flex items-center gap-1.5 min-w-0">
                            <span
                              className="w-1.5 h-1.5 rounded-full shrink-0"
                              style={{ backgroundColor: isMissingAudio ? '#e04f4f' : track.color }}
                            />
                            <span className="truncate">{clip.name}</span>
                          </span>
                          {isMissingAudio ? (
                            <span className="flex items-center gap-0.5 font-mono text-[9px] text-[#ffb4b4] shrink-0">
                              <AlertTriangle className="w-2.5 h-2.5" />
                              MISSING
                            </span>
                          ) : clip.compMuted ? (
                            <span className="font-mono text-[9px] text-[#9aa2ae] shrink-0">
                              MUTED
                            </span>
                          ) : (
                            !clip.recordedDry && (
                              <span className="font-mono text-[9px] text-[#8b929e] shrink-0">
                                FX
                              </span>
                            )
                          )}
                        </div>

                        {/* Waveform Canvas */}
                        <div className="relative h-[calc(100%-20px)] flex items-center">
                          <WaveformCanvas
                            peaks={clip.peaks}
                            trimStart={clip.trimStart}
                            duration={clip.duration}
                            sourceDuration={clip.sourceDuration}
                            gainDb={clip.gainDb}
                            fadeIn={clip.fadeIn}
                            fadeOut={clip.fadeOut}
                            color={track.color}
                            widthPx={widthPx}
                            heightPx={TRACK_HEIGHT - 34}
                          />
                        </div>

                        {/* Left Trim Handle */}
                        <div
                          data-handle="left"
                          onMouseDown={(e) => {
                            e.stopPropagation();
                            onSelectClip(clip.id);
                            onBeforeClipEdit();
                            dragStateRef.current = {
                              type: 'trimLeft',
                              clipId: clip.id,
                              startClientX: e.clientX,
                              startClientY: e.clientY,
                              origStart: clip.startTime,
                              origTrimStart: clip.trimStart,
                              origDuration: clip.duration,
                              origTrackId: clip.trackId,
                              sourceDuration: clip.sourceDuration,
                            };
                          }}
                          className="absolute left-0 top-0 bottom-0 w-2 cursor-ew-resize hover:bg-white/30"
                        />

                        {/* Right Trim Handle */}
                        <div
                          data-handle="right"
                          onMouseDown={(e) => {
                            e.stopPropagation();
                            onSelectClip(clip.id);
                            onBeforeClipEdit();
                            dragStateRef.current = {
                              type: 'trimRight',
                              clipId: clip.id,
                              startClientX: e.clientX,
                              startClientY: e.clientY,
                              origStart: clip.startTime,
                              origTrimStart: clip.trimStart,
                              origDuration: clip.duration,
                              origTrackId: clip.trackId,
                              sourceDuration: clip.sourceDuration,
                            };
                          }}
                          className="absolute right-0 top-0 bottom-0 w-2 cursor-ew-resize hover:bg-white/30"
                        />
                      </div>
                    );
                  })}

                  {/* Interactive Volume / Pan Automation Overlay */}
                  {(() => {
                    const lane = autoLanes[track.id] ?? 'off';
                    if (lane === 'off') return null;
                    const param = lane;
                    const existingAuto = track.automation ?? { volume: [], pan: [] };
                    const pts = existingAuto[param];
                    const minV = param === 'volume' ? 0 : -1;
                    const maxV = param === 'volume' ? 1.4 : 1;
                    const fallbackVal = param === 'volume' ? track.volume : track.pan;
                    const strokeColor = param === 'volume' ? '#e8a33a' : '#4ea1f3';
                    const pad = 8;
                    const usableH = TRACK_HEIGHT - pad * 2;
                    const valToY = (v: number) =>
                      pad + (1 - Math.max(0, Math.min(1, (v - minV) / (maxV - minV)))) * usableH;

                    const polylinePts =
                      pts.length > 0
                        ? [
                            `0,${valToY(pts[0].value)}`,
                            ...pts.map((p) => `${p.timeSec * pxPerSec},${valToY(p.value)}`),
                            `${timelineWidthPx},${valToY(pts[pts.length - 1].value)}`,
                          ].join(' ')
                        : `0,${valToY(fallbackVal)} ${timelineWidthPx},${valToY(fallbackVal)}`;

                    return (
                      <div
                        className="absolute inset-0 z-20 cursor-crosshair bg-[#090c10]/45"
                        onClick={(e) => {
                          e.stopPropagation();
                          const rect = e.currentTarget.getBoundingClientRect();
                          const rawTime = Math.max(0, (e.clientX - rect.left) / pxPerSec);
                          const timeSec = e.altKey ? rawTime : snapTime(rawTime);
                          const ratio = Math.max(
                            0,
                            Math.min(1, 1 - (e.clientY - rect.top - pad) / usableH)
                          );
                          const value = minV + ratio * (maxV - minV);
                          onBeforeClipEdit();
                          const nextPts = upsertAutomationPoint(pts, timeSec, value, minV, maxV);
                          onUpdateTrack(track.id, {
                            automation: {
                              ...existingAuto,
                              [param]: nextPts,
                            },
                          });
                        }}
                      >
                        {/* Baseline label */}
                        <div className="absolute left-2 top-1 flex items-center gap-2 pointer-events-none text-[9px] font-mono uppercase tracking-wider text-[#d5dbe6]/80">
                          <span style={{ color: strokeColor }}>
                            {param === 'volume' ? 'Vol Automation' : 'Pan Automation'}
                          </span>
                          <span className="text-[#8d97a7]">Click add · Drag move · Dbl-click remove</span>
                        </div>
                        {pts.length > 0 && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onBeforeClipEdit();
                              onUpdateTrack(track.id, {
                                automation: {
                                  ...existingAuto,
                                  [param]: [],
                                },
                              });
                            }}
                            className="absolute right-2 top-1 px-1.5 py-0.5 rounded bg-[#14181f]/90 border border-[#2c3442] text-[9px] font-mono text-[#c5ccd8] hover:text-white cursor-pointer"
                          >
                            Clear
                          </button>
                        )}
                        <svg
                          width={timelineWidthPx}
                          height={TRACK_HEIGHT}
                          className="absolute inset-0 pointer-events-none"
                        >
                          {param === 'pan' && (
                            <line
                              x1={0}
                              y1={valToY(0)}
                              x2={timelineWidthPx}
                              y2={valToY(0)}
                              stroke="#4ea1f344"
                              strokeDasharray="4 4"
                            />
                          )}
                          <polyline
                            fill="none"
                            stroke={strokeColor}
                            strokeWidth={2}
                            points={polylinePts}
                            opacity={pts.length > 0 ? 0.95 : 0.5}
                          />
                        </svg>
                        {pts.map((pt, idx) => (
                          <div
                            key={`${idx}_${pt.timeSec.toFixed(3)}`}
                            style={{
                              left: `${pt.timeSec * pxPerSec}px`,
                              top: `${valToY(pt.value)}px`,
                              backgroundColor: strokeColor,
                            }}
                            title={
                              param === 'volume'
                                ? `${formatDb(pt.value)} dB @ ${pt.timeSec.toFixed(2)}s`
                                : `${Math.round(pt.value * 100)}% pan @ ${pt.timeSec.toFixed(2)}s`
                            }
                            onClick={(e) => e.stopPropagation()}
                            onDoubleClick={(e) => {
                              e.stopPropagation();
                              onBeforeClipEdit();
                              onUpdateTrack(track.id, {
                                automation: {
                                  ...existingAuto,
                                  [param]: removeAutomationPoint(pts, idx),
                                },
                              });
                            }}
                            onMouseDown={(e) => {
                              e.stopPropagation();
                              const laneRect = e.currentTarget.parentElement?.getBoundingClientRect();
                              if (!laneRect) return;
                              onBeforeClipEdit();
                              dragStateRef.current = {
                                type: 'autoPoint',
                                trackId: track.id,
                                param,
                                pointIndex: idx,
                                laneTopPx: laneRect.top,
                                laneHeightPx: laneRect.height,
                              };
                            }}
                            className="absolute w-3 h-3 -ml-1.5 -mt-1.5 rounded-full border border-[#0b0d11] shadow cursor-grab active:cursor-grabbing"
                          />
                        ))}
                      </div>
                    );
                  })()}
                </div>
              );
            })}
            </div>

            {/* Playhead Cursor Line */}
            <div
              style={{ left: `${playheadSec * pxPerSec}px` }}
              className={`absolute top-0 bottom-0 w-[1.5px] z-30 pointer-events-none ${
                isRecording ? 'bg-[#e04f4f]' : 'bg-[#e8a33a]'
              }`}
            >
              <div
                className={`w-2.5 h-2.5 -ml-[4px] rotate-45 -mt-1 ${
                  isRecording ? 'bg-[#e04f4f]' : 'bg-[#e8a33a]'
                }`}
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
