import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, X } from 'lucide-react';
import {
  AppView,
  AudioClip,
  AudioDeviceOption,
  AudioEngineSettings,
  ExportOptions,
  MeterLevels,
  MonitorMode,
  MonitoringDiagnostics,
  MusicalKey,
  MusicalScale,
  PitchTelemetry,
  ProjectData,
  StereoMeterLevels,
  Track,
  VocalBusSettings,
  VocalChainParams,
  VocalPreset,
} from './types/daw';
import {
  cloneVocalChain,
  DEFAULT_VOCAL_BUS,
  FACTORY_PRESETS,
  resolveVocalBus,
  WARM_ROBOTIC_LEAD_PARAMS,
} from './audio/presets';
import { audioEngine } from './audio/audioEngine';
import { nativeEngineClient, NativeEngineState } from './audio/nativeEngineClient';
import { normalizeAudioBuffer, computePeaks } from './audio/dspAlgorithms';
import {
  deleteOrphanAudioBuffers,
  deleteProjectFromDb,
  estimateStorageUsage,
  findOrphanAudioBuffers,
  getLastProjectId,
  listProjectsFromDb,
  loadAudioBufferFromDb,
  loadAudioSettings,
  loadUserPresets,
  OrphanBufferReport,
  saveAudioBufferToDb,
  saveAudioSettings,
  saveProjectToDb,
  saveUserPresets,
} from './storage/projectStorage';
import {
  exportProjectBackupZip,
  importProjectBackupFile,
} from './storage/projectBackup';
import { TopBar } from './components/TopBar';
import { TransportBar } from './components/TransportBar';
import { TimelineView } from './components/TimelineView';
import { VocalChainPanel } from './components/VocalChainPanel';
import { MixerView } from './components/MixerView';
import { DevicesView } from './components/DevicesView';
import { ProjectsView } from './components/ProjectsView';
import { ExportModal } from './components/ExportModal';
import { ShortcutModal } from './components/ShortcutModal';

const TRACK_COLORS = ['#e8a33a', '#d97a54', '#72b695', '#9d8df1', '#e06c8e'];

const EMPTY_METER: MeterLevels = { peak: 0, rms: 0, clipped: false };
const EMPTY_STEREO_METER: StereoMeterLevels = {
  left: { peak: 0, rms: 0, clipped: false },
  right: { peak: 0, rms: 0, clipped: false },
};
const DEFAULT_KEY_SYNC: { enabled: boolean; key: MusicalKey; scale: MusicalScale } = {
  enabled: false,
  key: 'C',
  scale: 'minor',
};

const EMPTY_PITCH: PitchTelemetry = {
  detectedHz: 0,
  targetHz: 0,
  detectedMidi: 0,
  targetMidi: 0,
  centsOff: 0,
  voiced: false,
  confidence: 0,
  peak: 0,
  rms: 0,
};

function makeId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

interface HistorySnapshot {
  tracks: Track[];
  clips: AudioClip[];
  bpm: number;
  loop: ProjectData['loop'];
  masterVolume: number;
  activePresetId: string;
  keyScaleSync?: ProjectData['keyScaleSync'];
  vocalBus?: VocalBusSettings;
  masterLimiterEnabled?: boolean;
  masterLimiterCeilingDb?: number;
}

const MAX_UNDO_STEPS = 50;

function makeSnapshot(p: ProjectData): HistorySnapshot {
  return {
    tracks: p.tracks.map((t) => ({
      ...t,
      vocalChain: cloneVocalChain(t.vocalChain),
      automation: t.automation
        ? {
            volume: t.automation.volume.map((pt) => ({ ...pt })),
            pan: t.automation.pan.map((pt) => ({ ...pt })),
          }
        : undefined,
    })),
    clips: p.clips.map((c) => ({ ...c })),
    bpm: p.bpm,
    loop: { ...p.loop },
    masterVolume: p.masterVolume,
    activePresetId: p.activePresetId,
    keyScaleSync: p.keyScaleSync ? { ...p.keyScaleSync } : { ...DEFAULT_KEY_SYNC },
    vocalBus: resolveVocalBus(p),
    masterLimiterEnabled: p.masterLimiterEnabled !== false,
    masterLimiterCeilingDb: p.masterLimiterCeilingDb ?? -0.8,
  };
}

function createDefaultProject(name = 'Vocal Session 1'): ProjectData {
  const now = Date.now();
  return {
    id: makeId('proj'),
    name,
    bpm: 120,
    timeSignature: [4, 4],
    sampleRate: 48000,
    createdAt: now,
    updatedAt: now,
    masterVolume: 0.92,
    activePresetId: 'warm-robotic-lead',
    keyScaleSync: { ...DEFAULT_KEY_SYNC },
    vocalBus: { ...DEFAULT_VOCAL_BUS },
    masterLimiterEnabled: true,
    masterLimiterCeilingDb: -0.8,
    loop: {
      enabled: false,
      start: 0,
      end: 16,
    },
    tracks: [
      {
        id: 'trk_beat',
        name: 'Instrumental',
        type: 'instrumental',
        color: '#4ea1f3',
        volume: 0.85,
        pan: 0,
        muted: false,
        solo: false,
        armed: false,
        fxEnabled: false,
        vocalChain: cloneVocalChain(WARM_ROBOTIC_LEAD_PARAMS),
      },
      {
        id: 'trk_lead',
        name: 'Lead Vocal',
        type: 'vocal',
        color: '#e8a33a',
        volume: 1.0,
        pan: 0,
        muted: false,
        solo: false,
        armed: true,
        fxEnabled: true,
        vocalChain: cloneVocalChain(WARM_ROBOTIC_LEAD_PARAMS),
      },
      {
        id: 'trk_double',
        name: 'Doubles / Ad-libs',
        type: 'vocal',
        color: '#d97a54',
        volume: 0.72,
        pan: 0.14,
        muted: false,
        solo: false,
        armed: false,
        fxEnabled: true,
        vocalChain: {
          ...cloneVocalChain(WARM_ROBOTIC_LEAD_PARAMS),
          reverb: {
            ...WARM_ROBOTIC_LEAD_PARAMS.reverb,
            mix: 34,
            decaySec: 1.9,
          },
          delay: {
            ...WARM_ROBOTIC_LEAD_PARAMS.delay,
            mix: 24,
          },
        },
      },
    ],
    clips: [],
  };
}

export default function App() {
  const [activeView, setActiveView] = useState<AppView>('studio');
  const [project, setProject] = useState<ProjectData>(() => createDefaultProject());
  const [projects, setProjects] = useState<ProjectData[]>([]);
  const [dirty, setDirty] = useState(false);

  const [selectedTrackId, setSelectedTrackId] = useState<string>('trk_lead');
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);

  const [settings, setSettings] = useState<AudioEngineSettings>(() => loadAudioSettings());
  const [userPresets, setUserPresets] = useState<VocalPreset[]>(() => loadUserPresets());
  const [inputs, setInputs] = useState<AudioDeviceOption[]>([]);
  const [outputs, setOutputs] = useState<AudioDeviceOption[]>([]);
  const [storageInfo, setStorageInfo] = useState({ usedMb: 0, quotaMb: 0 });
  const [orphanInfo, setOrphanInfo] = useState<OrphanBufferReport>({ count: 0, bytes: 0, ids: [] });
  const [busyBackup, setBusyBackup] = useState(false);
  const [missingBufferIds, setMissingBufferIds] = useState<string[]>([]);

  // Live audio telemetry
  const [isPlaying, setIsPlaying] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [isCountingIn, setIsCountingIn] = useState(false);
  const [recordStartSec, setRecordStartSec] = useState(0);
  const [micActive, setMicActive] = useState(false);
  const [playheadSec, setPlayheadSec] = useState(0);
  const [timelinePxPerSec, setTimelinePxPerSec] = useState(46);
  const [inputMeter, setInputMeter] = useState<MeterLevels>(EMPTY_METER);
  const [masterMeter, setMasterMeter] = useState<MeterLevels>(EMPTY_METER);
  const [masterStereoMeter, setMasterStereoMeter] = useState<StereoMeterLevels>(EMPTY_STEREO_METER);
  const [trackMeters, setTrackMeters] = useState<Record<string, MeterLevels>>({});
  const [trackStereoMeters, setTrackStereoMeters] = useState<Record<string, StereoMeterLevels>>({});
  const [pitchTelemetry, setPitchTelemetry] = useState<PitchTelemetry>(EMPTY_PITCH);
  const [compReductionDb, setCompReductionDb] = useState(0);
  const [diagnostics, setDiagnostics] = useState<MonitoringDiagnostics>(() =>
    audioEngine.getDiagnostics()
  );
  const [nativeState, setNativeState] = useState<NativeEngineState>(() =>
    nativeEngineClient.getState()
  );
  const [notice, setNotice] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  // Undo / Redo state
  const pastRef = useRef<HistorySnapshot[]>([]);
  const futureRef = useRef<HistorySnapshot[]>([]);
  const lastUndoKeyRef = useRef<{ key: string; ts: number }>({ key: '', ts: 0 });
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);

  // Export & shortcuts modal state
  const [exportOpen, setExportOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState(0);
  const [exportError, setExportError] = useState<string | null>(null);

  const projectRef = useRef(project);
  projectRef.current = project;

  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;

  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  const showNotice = useCallback((msg: string) => {
    setNotice(msg);
    window.setTimeout(() => {
      setNotice((prev) => (prev === msg ? null : prev));
    }, 2800);
  }, []);

  const refreshDevices = useCallback(async () => {
    try {
      const dev = await audioEngine.enumerateDevices();
      setInputs(dev.inputs);
      setOutputs(dev.outputs);
    } catch {
      // Ignore permission errors before first mic connect
    }
  }, []);

  const collectProtectedBufferIds = useCallback((): Set<string> => {
    const ids = new Set<string>();
    for (const c of projectRef.current.clips) {
      if (c.bufferId) ids.add(c.bufferId);
    }
    for (const snap of pastRef.current) {
      for (const c of snap.clips) if (c.bufferId) ids.add(c.bufferId);
    }
    for (const snap of futureRef.current) {
      for (const c of snap.clips) if (c.bufferId) ids.add(c.bufferId);
    }
    return ids;
  }, []);

  const refreshProjectsList = useCallback(async () => {
    try {
      const list = await listProjectsFromDb();
      setProjects(list);
      const est = await estimateStorageUsage();
      setStorageInfo(est);
      const orphans = await findOrphanAudioBuffers(collectProtectedBufferIds());
      setOrphanInfo(orphans);
    } catch {
      // Ignore IndexedDB error in restricted private browsing
    }
  }, [collectProtectedBufferIds]);

  // Initial load from IndexedDB + device scan
  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const list = await listProjectsFromDb();
        if (!mounted) return;
        if (list.length > 0) {
          const lastId = getLastProjectId();
          const chosen = list.find((p) => p.id === lastId) || list[0];
          setProject(chosen);
          const firstVocal = chosen.tracks.find((t) => t.type === 'vocal') || chosen.tracks[0];
          if (firstVocal) setSelectedTrackId(firstVocal.id);
          setProjects(list);
          audioEngine.syncProjectGraph(chosen);
          const missing = await audioEngine.ensureClipBuffersLoaded(chosen);
          if (mounted) setMissingBufferIds(missing);
        } else {
          const initial = createDefaultProject('Vocal Session 1');
          await saveProjectToDb(initial);
          if (!mounted) return;
          setProject(initial);
          setProjects([initial]);
          audioEngine.syncProjectGraph(initial);
        }
        const est = await estimateStorageUsage();
        const orphans = await findOrphanAudioBuffers(collectProtectedBufferIds());
        if (mounted) {
          setStorageInfo(est);
          setOrphanInfo(orphans);
        }
      } catch {
        // Fallback to in-memory default project
      }
      await refreshDevices();
    })();

    const unsub = audioEngine.onStateChange(() => {
      setIsPlaying(audioEngine.isPlaying());
      setIsRecording(audioEngine.isRecording());
      setIsCountingIn(audioEngine.isCountingIn());
      setMicActive(audioEngine.isMicActive());
      const err = audioEngine.getLastError();
      if (err) setErrorBanner(err);
    });

    const unsubNative = nativeEngineClient.onStateChange(() => {
      setNativeState(nativeEngineClient.getState());
    });

    const onDevChange = () => void refreshDevices();
    navigator.mediaDevices?.addEventListener?.('devicechange', onDevChange);

    return () => {
      mounted = false;
      unsub();
      unsubNative();
      navigator.mediaDevices?.removeEventListener?.('devicechange', onDevChange);
    };
  }, [refreshDevices]);

  // Sync project updates into Web Audio engine
  useEffect(() => {
    audioEngine.syncProjectGraph(project);
  }, [project]);

  // Keep live playback tuner locked to the currently selected vocal track
  useEffect(() => {
    audioEngine.setSelectedVocalTrackId(selectedTrackId);
  }, [selectedTrackId]);

  // Sync audio settings into engine
  useEffect(() => {
    saveAudioSettings(settings);
    void audioEngine.applySettings(settings);
  }, [settings]);

  const armedVocalTrack = useMemo(
    () =>
      project.tracks.find((t) => t.type === 'vocal' && t.armed) ||
      project.tracks.find((t) => t.type === 'vocal') ||
      null,
    [project.tracks]
  );

  const prevNativeConnectedRef = useRef(false);

  // Guard against double-monitoring when native JUCE engine connects
  useEffect(() => {
    const isConnected = nativeState.status === 'connected';
    audioEngine.setExternalMonitoringActive(isConnected);
    if (isConnected && !prevNativeConnectedRef.current && audioEngine.isMicActive()) {
      showNotice(
        'Native Engine connected — browser mic monitoring muted to prevent double-monitoring'
      );
    }
    prevNativeConnectedRef.current = isConnected;
  }, [nativeState.status, showNotice]);

  // Forward live monitoring routing to the native JUCE backend when connected
  useEffect(() => {
    if (nativeState.status !== 'connected') return;
    nativeEngineClient.setMonitor(
      settings.monitorMode,
      armedVocalTrack ? armedVocalTrack.volume : 1,
      project.masterVolume
    );
  }, [
    nativeState.status,
    settings.monitorMode,
    armedVocalTrack?.volume,
    project.masterVolume,
  ]);

  // Forward active vocal chain & tempo to the native JUCE backend when connected
  useEffect(() => {
    if (nativeState.status !== 'connected' || !armedVocalTrack) return;
    nativeEngineClient.syncVocalChain(
      armedVocalTrack.vocalChain,
      armedVocalTrack.fxEnabled,
      project.bpm
    );
  }, [
    nativeState.status,
    armedVocalTrack?.vocalChain,
    armedVocalTrack?.fxEnabled,
    project.bpm,
  ]);

  const activeViewRef = useRef(activeView);
  activeViewRef.current = activeView;

  // Animation loop for meters, playhead, live pitch readout & compressor GR
  // Skips unnecessary React state updates when stopped & mic disconnected
  useEffect(() => {
    let rafId = 0;
    let frameCount = 0;
    let wasActive = false;
    const tick = () => {
      frameCount++;
      const playing = audioEngine.isPlaying();
      const recording = audioEngine.isRecording();
      const micOn = audioEngine.isMicActive();
      const isActive = playing || recording || micOn;

      if (playing || recording) {
        setPlayheadSec(audioEngine.getPlayhead());
      }

      if (isActive || wasActive) {
        setInputMeter(audioEngine.getInputMeter());
        const mStereo = audioEngine.getMasterStereoMeter();
        setMasterStereoMeter(mStereo);
        setMasterMeter({
          peak: Math.max(mStereo.left.peak, mStereo.right.peak),
          rms: Math.max(mStereo.left.rms, mStereo.right.rms),
          clipped: mStereo.left.clipped || mStereo.right.clipped,
        });
        setPitchTelemetry(audioEngine.getPitchTelemetry());
        setCompReductionDb(audioEngine.getMonitorCompReductionDb());

        if (frameCount % 2 === 0 && (playing || recording || wasActive)) {
          const nextMeters: Record<string, MeterLevels> = {};
          const nextStereo: Record<string, StereoMeterLevels> = {};
          for (const t of projectRef.current.tracks) {
            const st = audioEngine.getTrackStereoMeter(t.id);
            nextStereo[t.id] = st;
            nextMeters[t.id] = {
              peak: Math.max(st.left.peak, st.right.peak),
              rms: Math.max(st.left.rms, st.right.rms),
              clipped: st.left.clipped || st.right.clipped,
            };
          }
          setTrackStereoMeters(nextStereo);
          setTrackMeters(nextMeters);
        }
      }

      // Refresh diagnostics at ~4 Hz while viewing Devices tab
      if (activeViewRef.current === 'devices' && frameCount % 15 === 0) {
        setDiagnostics(audioEngine.getDiagnostics());
      }

      wasActive = isActive;
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, []);

  const allPresets = useMemo(
    () => [...FACTORY_PRESETS, ...userPresets],
    [userPresets]
  );

  const selectedTrack = useMemo(
    () => project.tracks.find((t) => t.id === selectedTrackId) || project.tracks[0] || null,
    [project.tracks, selectedTrackId]
  );

  const persistNow = useCallback(
    async (proj: ProjectData) => {
      const sr = audioEngine.getSampleRate();
      const payload = sr > 0 ? { ...proj, sampleRate: sr } : proj;
      await saveProjectToDb(payload);
      setDirty(false);
      void refreshProjectsList();
    },
    [refreshProjectsList]
  );

  const clearHistory = useCallback(() => {
    pastRef.current = [];
    futureRef.current = [];
    lastUndoKeyRef.current = { key: '', ts: 0 };
    setCanUndo(false);
    setCanRedo(false);
  }, []);

  const pushUndoSnapshot = useCallback(() => {
    const snap = makeSnapshot(projectRef.current);
    pastRef.current = [...pastRef.current.slice(-(MAX_UNDO_STEPS - 1)), snap];
    futureRef.current = [];
    lastUndoKeyRef.current = { key: '', ts: 0 };
    setCanUndo(true);
    setCanRedo(false);
  }, []);

  const pushUndoSnapshotCoalesced = useCallback(
    (key: string) => {
      const now = Date.now();
      if (lastUndoKeyRef.current.key !== key || now - lastUndoKeyRef.current.ts > 700) {
        pushUndoSnapshot();
      }
      lastUndoKeyRef.current = { key, ts: now };
    },
    [pushUndoSnapshot]
  );

  const handleSaveProject = useCallback(async () => {
    try {
      await persistNow(projectRef.current);
      showNotice(`Saved "${projectRef.current.name}" locally`);
    } catch (err) {
      setErrorBanner(`Failed to save project: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [persistNow, showNotice]);

  // Auto-save debounced slightly when dirty + flush on tab close
  useEffect(() => {
    if (!dirty) return;
    const timer = window.setTimeout(() => {
      void persistNow(projectRef.current);
    }, 2500);
    return () => window.clearTimeout(timer);
  }, [dirty, project, persistNow]);

  useEffect(() => {
    const handleBeforeUnload = () => {
      if (dirtyRef.current) {
        void saveProjectToDb(projectRef.current);
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, []);

  const mutateProject = useCallback((updater: (prev: ProjectData) => ProjectData) => {
    setProject((prev) => updater(prev));
    setDirty(true);
  }, []);

  const handleUndo = useCallback(() => {
    const prevSnap = pastRef.current.pop();
    if (!prevSnap) return;
    futureRef.current.push(makeSnapshot(projectRef.current));
    lastUndoKeyRef.current = { key: '', ts: 0 };
    setCanUndo(pastRef.current.length > 0);
    setCanRedo(futureRef.current.length > 0);
    mutateProject((p) => ({
      ...p,
      tracks: prevSnap.tracks,
      clips: prevSnap.clips,
      bpm: prevSnap.bpm,
      loop: prevSnap.loop,
      masterVolume: prevSnap.masterVolume,
      activePresetId: prevSnap.activePresetId,
      keyScaleSync: prevSnap.keyScaleSync ?? p.keyScaleSync,
      vocalBus: prevSnap.vocalBus ?? p.vocalBus,
      masterLimiterEnabled: prevSnap.masterLimiterEnabled ?? p.masterLimiterEnabled,
      masterLimiterCeilingDb: prevSnap.masterLimiterCeilingDb ?? p.masterLimiterCeilingDb,
    }));
    showNotice('Undid last edit');
  }, [mutateProject, showNotice]);

  const handleRedo = useCallback(() => {
    const nextSnap = futureRef.current.pop();
    if (!nextSnap) return;
    pastRef.current.push(makeSnapshot(projectRef.current));
    lastUndoKeyRef.current = { key: '', ts: 0 };
    setCanUndo(pastRef.current.length > 0);
    setCanRedo(futureRef.current.length > 0);
    mutateProject((p) => ({
      ...p,
      tracks: nextSnap.tracks,
      clips: nextSnap.clips,
      bpm: nextSnap.bpm,
      loop: nextSnap.loop,
      masterVolume: nextSnap.masterVolume,
      activePresetId: nextSnap.activePresetId,
      keyScaleSync: nextSnap.keyScaleSync ?? p.keyScaleSync,
      vocalBus: nextSnap.vocalBus ?? p.vocalBus,
      masterLimiterEnabled: nextSnap.masterLimiterEnabled ?? p.masterLimiterEnabled,
      masterLimiterCeilingDb: nextSnap.masterLimiterCeilingDb ?? p.masterLimiterCeilingDb,
    }));
    showNotice('Redid edit');
  }, [mutateProject, showNotice]);

  // Recover partial take automatically if USB mic unplugs mid-recording
  useEffect(() => {
    audioEngine.setUnexpectedRecordingStopHandler((savedClip, reason) => {
      setErrorBanner(reason);
      if (savedClip) {
        pushUndoSnapshot();
        const updated: ProjectData = {
          ...projectRef.current,
          clips: [...projectRef.current.clips, savedClip],
          sampleRate: audioEngine.getSampleRate(),
        };
        setProject(updated);
        setSelectedClipId(savedClip.id);
        void persistNow(updated);
        showNotice(`Saved partial take "${savedClip.name}"`);
      }
    });
    return () => audioEngine.setUnexpectedRecordingStopHandler(null);
  }, [pushUndoSnapshot, persistNow, showNotice]);

  const handleUpdateTrack = useCallback(
    (trackId: string, patch: Partial<Track>) => {
      pushUndoSnapshotCoalesced(`track:${trackId}:${Object.keys(patch).sort().join(',')}`);
      mutateProject((prev) => ({
        ...prev,
        tracks: prev.tracks.map((t) => {
          if (t.id === trackId) return { ...t, ...patch };
          // Keep single vocal track armed when user arms a vocal track
          if (patch.armed === true && t.type === 'vocal') {
            return { ...t, armed: false };
          }
          return t;
        }),
      }));
    },
    [pushUndoSnapshotCoalesced, mutateProject]
  );

  const handleUpdateVocalChain = useCallback(
    (trackId: string, next: VocalChainParams) => {
      pushUndoSnapshotCoalesced(`vc:${trackId}`);
      mutateProject((prev) => {
        const sync = prev.keyScaleSync;
        const targetPrev = prev.tracks.find((t) => t.id === trackId);
        const keyScaleChanged =
          Boolean(sync?.enabled) &&
          targetPrev &&
          (next.pitch.key !== targetPrev.vocalChain.pitch.key ||
            next.pitch.scale !== targetPrev.vocalChain.pitch.scale);

        return {
          ...prev,
          keyScaleSync:
            keyScaleChanged && sync
              ? { ...sync, key: next.pitch.key, scale: next.pitch.scale }
              : prev.keyScaleSync,
          tracks: prev.tracks.map((t) => {
            if (t.id === trackId) return { ...t, vocalChain: next };
            if (keyScaleChanged && t.type === 'vocal') {
              return {
                ...t,
                vocalChain: {
                  ...t.vocalChain,
                  pitch: {
                    ...t.vocalChain.pitch,
                    key: next.pitch.key,
                    scale: next.pitch.scale,
                  },
                },
              };
            }
            return t;
          }),
        };
      });
    },
    [pushUndoSnapshotCoalesced, mutateProject]
  );

  const handleKeyScaleSyncChange = useCallback(
    (patch: Partial<{ enabled: boolean; key: MusicalKey; scale: MusicalScale }>) => {
      pushUndoSnapshotCoalesced('keyScaleSync');
      mutateProject((prev) => {
        const cur = prev.keyScaleSync ?? DEFAULT_KEY_SYNC;
        const nextSync = { ...cur, ...patch };
        return {
          ...prev,
          keyScaleSync: nextSync,
          tracks: nextSync.enabled
            ? prev.tracks.map((t) =>
                t.type === 'vocal'
                  ? {
                      ...t,
                      vocalChain: {
                        ...t.vocalChain,
                        pitch: {
                          ...t.vocalChain.pitch,
                          key: nextSync.key,
                          scale: nextSync.scale,
                        },
                      },
                    }
                  : t
              )
            : prev.tracks,
        };
      });
    },
    [pushUndoSnapshotCoalesced, mutateProject]
  );

  const handleApplyPreset = useCallback(
    (preset: VocalPreset) => {
      const targetId = selectedTrack?.type === 'vocal'
        ? selectedTrack.id
        : project.tracks.find((t) => t.type === 'vocal')?.id;
      if (!targetId) return;
      pushUndoSnapshot();
      mutateProject((prev) => {
        const nextParams = cloneVocalChain(preset.params);
        if (prev.keyScaleSync?.enabled) {
          nextParams.pitch.key = prev.keyScaleSync.key;
          nextParams.pitch.scale = prev.keyScaleSync.scale;
        }
        return {
          ...prev,
          activePresetId: preset.id,
          tracks: prev.tracks.map((t) =>
            t.id === targetId
              ? {
                  ...t,
                  fxEnabled: true,
                  activePresetId: preset.id,
                  vocalChain: nextParams,
                }
              : t
          ),
        };
      });
      showNotice(`Loaded preset "${preset.name}"`);
    },
    [selectedTrack, project.tracks, pushUndoSnapshot, mutateProject, showNotice]
  );

  const handleSaveUserPreset = useCallback(
    (name: string) => {
      if (!selectedTrack) return;
      const newPreset: VocalPreset = {
        id: makeId('preset'),
        name,
        description: 'Custom saved vocal chain preset',
        isFactory: false,
        params: cloneVocalChain(selectedTrack.vocalChain),
      };
      const next = [...userPresets, newPreset];
      setUserPresets(next);
      saveUserPresets(next);
      mutateProject((prev) => ({
        ...prev,
        activePresetId: newPreset.id,
        tracks: prev.tracks.map((t) =>
          t.id === selectedTrack.id ? { ...t, activePresetId: newPreset.id } : t
        ),
      }));
      showNotice(`Saved preset "${name}"`);
    },
    [selectedTrack, userPresets, mutateProject, showNotice]
  );

  const handleDeleteUserPreset = useCallback(
    (presetId: string) => {
      const next = userPresets.filter((p) => p.id !== presetId);
      setUserPresets(next);
      saveUserPresets(next);
      mutateProject((prev) => ({
        ...prev,
        activePresetId:
          prev.activePresetId === presetId ? 'warm-robotic-lead' : prev.activePresetId,
        tracks: prev.tracks.map((t) =>
          t.activePresetId === presetId ? { ...t, activePresetId: 'warm-robotic-lead' } : t
        ),
      }));
    },
    [userPresets, mutateProject]
  );

  const handleExportPresets = useCallback(() => {
    const payload = {
      format: 'cadence-presets-v1',
      exportedAt: new Date().toISOString(),
      presets: userPresets,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `cadence_presets_${Date.now()}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(url), 3000);
    showNotice(`Exported ${userPresets.length} custom preset(s)`);
  }, [userPresets, showNotice]);

  const handleImportPresets = useCallback(
    async (file: File) => {
      try {
        const text = await file.text();
        const parsed = JSON.parse(text);
        const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.presets) ? parsed.presets : null;
        if (!list) {
          throw new Error('Invalid preset file format.');
        }
        const valid: VocalPreset[] = list
          .filter(
            (item: unknown): item is VocalPreset =>
              Boolean(item) &&
              typeof item === 'object' &&
              typeof (item as VocalPreset).name === 'string' &&
              Boolean((item as VocalPreset).params?.pitch) &&
              Boolean((item as VocalPreset).params?.eq) &&
              Boolean((item as VocalPreset).params?.compressor)
          )
          .map((item: VocalPreset) => ({
            id: makeId('preset'),
            name: item.name.trim().slice(0, 48) || 'Imported Preset',
            description:
              typeof item.description === 'string' ? item.description.slice(0, 120) : 'Imported preset',
            isFactory: false,
            params: cloneVocalChain(item.params),
          }));

        if (valid.length === 0) {
          throw new Error('No valid vocal chain presets found in file.');
        }
        const next = [...userPresets, ...valid];
        setUserPresets(next);
        saveUserPresets(next);
        showNotice(`Imported ${valid.length} custom preset(s)`);
      } catch (err) {
        setErrorBanner(
          `Preset import failed: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    },
    [userPresets, showNotice]
  );

  const handleAddTrack = useCallback(
    (type: 'vocal' | 'instrumental') => {
      pushUndoSnapshot();
      const count = project.tracks.filter((t) => t.type === type).length + 1;
      const color =
        type === 'instrumental'
          ? '#4ea1f3'
          : TRACK_COLORS[count % TRACK_COLORS.length];
      const newTrack: Track = {
        id: makeId('trk'),
        name: type === 'vocal' ? `Vocal ${count}` : `Audio ${count}`,
        type,
        color,
        volume: type === 'vocal' ? 0.9 : 0.8,
        pan: 0,
        muted: false,
        solo: false,
        armed: false,
        fxEnabled: type === 'vocal',
        vocalChain: cloneVocalChain(WARM_ROBOTIC_LEAD_PARAMS),
      };
      mutateProject((prev) => ({ ...prev, tracks: [...prev.tracks, newTrack] }));
      setSelectedTrackId(newTrack.id);
    },
    [project.tracks, pushUndoSnapshot, mutateProject]
  );

  const handleDeleteTrack = useCallback(
    (trackId: string) => {
      if (projectRef.current.tracks.length <= 1) return;
      pushUndoSnapshot();
      // Preserve audio buffers in IndexedDB so Undo and duplicated sessions stay intact
      mutateProject((prev) => {
        if (prev.tracks.length <= 1) return prev;
        const remainingTracks = prev.tracks.filter((t) => t.id !== trackId);
        const remainingClips = prev.clips.filter((c) => c.trackId !== trackId);
        if (selectedTrackId === trackId && remainingTracks[0]) {
          setSelectedTrackId(remainingTracks[0].id);
        }
        if (selectedClipId && prev.clips.some((c) => c.id === selectedClipId && c.trackId === trackId)) {
          setSelectedClipId(null);
        }
        return {
          ...prev,
          tracks: remainingTracks,
          clips: remainingClips,
        };
      });
    },
    [pushUndoSnapshot, mutateProject, selectedTrackId, selectedClipId]
  );

  const handleImportFiles = useCallback(
    async (files: File[], trackId: string) => {
      if (files.length === 0) return;
      try {
        const imported: AudioClip[] = [];
        const existingOnTrack = projectRef.current.clips.filter((c) => c.trackId === trackId);
        let insertAt =
          files.length > 1 && existingOnTrack.length > 0
            ? Math.max(...existingOnTrack.map((c) => c.startTime + c.duration)) + 0.25
            : 0;
        for (const file of files) {
          const clip = await audioEngine.importAudioFile(file, trackId, insertAt);
          imported.push(clip);
          insertAt += clip.duration + 0.25;
        }
        pushUndoSnapshot();
        const prev = projectRef.current;
        const firstClip = imported[0];
        const updated: ProjectData = {
          ...prev,
          sampleRate: audioEngine.getSampleRate(),
          clips: [...prev.clips, ...imported],
          loop:
            prev.clips.length === 0 && firstClip
              ? { ...prev.loop, start: 0, end: Math.min(32, firstClip.duration) }
              : prev.loop,
        };
        setProject(updated);
        if (firstClip) setSelectedClipId(firstClip.id);
        setSelectedTrackId(trackId);
        await persistNow(updated);
        showNotice(
          imported.length === 1
            ? `Imported "${firstClip.name}"`
            : `Imported ${imported.length} audio files`
        );
      } catch (err) {
        setErrorBanner(
          `Could not decode audio file: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    },
    [pushUndoSnapshot, persistNow, showNotice]
  );

  const handleGeneratePracticeLoop = useCallback(
    async (trackId: string) => {
      try {
        const clip = await audioEngine.createPracticeInstrumental(trackId, project.bpm);
        pushUndoSnapshot();
        const updated: ProjectData = {
          ...projectRef.current,
          sampleRate: audioEngine.getSampleRate(),
          clips: [...projectRef.current.clips, clip],
          loop: { start: 0, end: clip.duration, enabled: true },
        };
        setProject(updated);
        setSelectedClipId(clip.id);
        await persistNow(updated);
        showNotice(`Created ${project.bpm} BPM C minor practice loop`);
      } catch (err) {
        setErrorBanner(`Failed to generate loop: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [project.bpm, pushUndoSnapshot, persistNow, showNotice]
  );

  const handleUpdateClip = useCallback(
    (clipId: string, patch: Partial<AudioClip>) => {
      mutateProject((prev) => ({
        ...prev,
        clips: prev.clips.map((c) => (c.id === clipId ? { ...c, ...patch } : c)),
      }));
    },
    [mutateProject]
  );

  const handleSplitClipAtPlayhead = useCallback(() => {
    if (!selectedClipId) return;
    const pos = audioEngine.getPlayhead();
    const clip = projectRef.current.clips.find((c) => c.id === selectedClipId);
    if (!clip) return;
    if (pos <= clip.startTime + 0.08 || pos >= clip.startTime + clip.duration - 0.08) {
      showNotice('Move playhead inside the selected clip to split');
      return;
    }

    pushUndoSnapshot();
    const leftDur = pos - clip.startTime;
    const rightDur = clip.duration - leftDur;
    // Enforce >= 8ms micro-fades at the cut boundary to avoid clicks
    const leftClip: AudioClip = {
      ...clip,
      duration: leftDur,
      fadeIn: Math.min(clip.fadeIn, leftDur * 0.5),
      fadeOut: Math.max(0.008, Math.min(clip.fadeOut > 0.008 ? clip.fadeOut : 0.012, 0.02)),
    };
    const rightTrim = Math.min(clip.sourceDuration, clip.trimStart + leftDur);
    const maxRightDur = Math.max(0.05, clip.sourceDuration - rightTrim);
    const clampedRightDur = Math.min(rightDur, maxRightDur);
    const rightClip: AudioClip = {
      ...clip,
      id: makeId('clip'),
      name: `${clip.name} (2)`,
      startTime: pos,
      trimStart: rightTrim,
      duration: clampedRightDur,
      fadeIn: Math.max(0.008, Math.min(clip.fadeIn > 0.008 ? clip.fadeIn : 0.012, 0.02)),
      fadeOut: Math.min(clip.fadeOut, clampedRightDur * 0.5),
    };

    mutateProject((prev) => ({
      ...prev,
      clips: prev.clips.flatMap((c) => (c.id === clip.id ? [leftClip, rightClip] : [c])),
    }));
    setSelectedClipId(rightClip.id);
    showNotice('Clip split at playhead');
  }, [selectedClipId, pushUndoSnapshot, mutateProject, showNotice]);

  const handleDuplicateClip = useCallback(
    (clipId: string) => {
      const clip = projectRef.current.clips.find((c) => c.id === clipId);
      if (!clip) return;
      pushUndoSnapshot();
      const copy: AudioClip = {
        ...clip,
        id: makeId('clip'),
        name: `${clip.name} Copy`,
        startTime: clip.startTime + clip.duration + 0.05,
      };
      mutateProject((prev) => ({ ...prev, clips: [...prev.clips, copy] }));
      setSelectedClipId(copy.id);
      showNotice(`Duplicated "${clip.name}"`);
    },
    [pushUndoSnapshot, mutateProject, showNotice]
  );

  const handleAuditionClip = useCallback(
    async (clipId: string) => {
      const clip = projectRef.current.clips.find((c) => c.id === clipId);
      if (!clip) return;
      const ok = await audioEngine.auditionClip(clip);
      if (ok) {
        showNotice(`Auditioning "${clip.name}"`);
      } else {
        setErrorBanner(`Could not load audio for "${clip.name}".`);
      }
    },
    [showNotice]
  );

  const handleDeleteClip = useCallback(
    (clipId: string) => {
      pushUndoSnapshot();
      mutateProject((prev) => ({
        ...prev,
        clips: prev.clips.filter((c) => c.id !== clipId),
      }));
      setSelectedClipId((cur) => (cur === clipId ? null : cur));
    },
    [pushUndoSnapshot, mutateProject]
  );

  const handleNormalizeClip = useCallback(
    async (clipId: string) => {
      const clip = projectRef.current.clips.find((c) => c.id === clipId);
      if (!clip) return;
      try {
        const ctx = await audioEngine.ensureContext();
        const buf = await loadAudioBufferFromDb(clip.bufferId, ctx);
        if (!buf) return;
        // Non-destructive: write normalized audio to a brand-new bufferId so the original recording is preserved
        normalizeAudioBuffer(buf, -1.0);
        const newBufferId = makeId('norm');
        audioEngine.setBuffer(newBufferId, buf);
        await saveAudioBufferToDb(newBufferId, buf);
        const newPeaks = computePeaks(buf, 800);
        pushUndoSnapshot();
        handleUpdateClip(clipId, { bufferId: newBufferId, peaks: newPeaks, gainDb: 0 });
        showNotice(`Normalized copy created for "${clip.name}" (-1.0 dBFS)`);
      } catch (err) {
        setErrorBanner(`Normalize failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [pushUndoSnapshot, handleUpdateClip, showNotice]
  );

  const saveRecordedTake = useCallback(
    async (clip: AudioClip | null) => {
      if (!clip) return;
      pushUndoSnapshot();
      const updated: ProjectData = {
        ...projectRef.current,
        sampleRate: audioEngine.getSampleRate(),
        clips: [...projectRef.current.clips, clip],
      };
      setProject(updated);
      setSelectedClipId(clip.id);
      await persistNow(updated);
      showNotice(`Saved take "${clip.name}"`);
    },
    [pushUndoSnapshot, persistNow, showNotice]
  );

  const handlePlayPause = useCallback(async () => {
    if (audioEngine.isRecording()) {
      const clip = await audioEngine.stopRecording();
      await saveRecordedTake(clip);
      return;
    }
    if (audioEngine.isPlaying()) {
      audioEngine.pause();
    } else {
      await audioEngine.play();
    }
  }, [saveRecordedTake]);

  const handleStop = useCallback(async () => {
    if (audioEngine.isCountingIn()) {
      await audioEngine.stopRecording();
      audioEngine.stop();
      return;
    }
    if (audioEngine.isRecording()) {
      const clip = await audioEngine.stopRecording();
      await saveRecordedTake(clip);
    }
    audioEngine.stop();
    setPlayheadSec(0);
  }, [saveRecordedTake]);

  const handleRecordToggle = useCallback(async () => {
    if (audioEngine.isCountingIn()) {
      await audioEngine.stopRecording();
      showNotice('Count-in cancelled');
      return;
    }
    if (audioEngine.isRecording()) {
      const clip = await audioEngine.stopRecording();
      await saveRecordedTake(clip);
      return;
    }
    // Resolve target vocal track synchronously so async React state never causes an arming race
    let targetTrack = projectRef.current.tracks.find((t) => t.type === 'vocal' && t.armed);
    if (!targetTrack) {
      targetTrack = projectRef.current.tracks.find((t) => t.type === 'vocal');
      if (targetTrack) {
        handleUpdateTrack(targetTrack.id, { armed: true });
      }
    }
    setRecordStartSec(audioEngine.getPlayhead());
    await audioEngine.startRecording(targetTrack?.id);
    setRecordStartSec(audioEngine.getRecordStartSec());
    await refreshDevices();
  }, [saveRecordedTake, handleUpdateTrack, refreshDevices, showNotice]);

  const handleMicToggle = useCallback(async () => {
    if (audioEngine.isMicActive()) {
      audioEngine.disconnectMicrophone();
      showNotice('Microphone disconnected');
    } else {
      const ok = await audioEngine.connectMicrophone(settingsRef.current);
      if (ok) {
        await refreshDevices();
        showNotice('Microphone connected — wearing headphones recommended');
      }
    }
  }, [refreshDevices, showNotice]);

  const handleMonitorModeChange = useCallback((mode: MonitorMode) => {
    setSettings((prev) => ({ ...prev, monitorMode: mode }));
  }, []);

  const handleUpdateSettings = useCallback((patch: Partial<AudioEngineSettings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
  }, []);

  const handleClearTrackClip = useCallback((trackId: string) => {
    audioEngine.clearTrackClip(trackId);
    setTrackStereoMeters((prev) => {
      const cur = prev[trackId] ?? EMPTY_STEREO_METER;
      return {
        ...prev,
        [trackId]: {
          left: { ...cur.left, clipped: false },
          right: { ...cur.right, clipped: false },
        },
      };
    });
    setTrackMeters((prev) => ({
      ...prev,
      [trackId]: { ...(prev[trackId] ?? EMPTY_METER), clipped: false },
    }));
  }, []);

  const handleClearMasterClip = useCallback(() => {
    audioEngine.clearMasterClip();
    setMasterStereoMeter((prev) => ({
      left: { ...prev.left, clipped: false },
      right: { ...prev.right, clipped: false },
    }));
    setMasterMeter((prev) => ({ ...prev, clipped: false }));
  }, []);

  const handleExportWav = useCallback(
    async (options: ExportOptions) => {
      setIsExporting(true);
      setExportProgress(0.05);
      setExportError(null);
      try {
        const safeName = projectRef.current.name.replace(/[^a-z0-9-_]+/gi, '_').toLowerCase();
        const chTag = options.channels === 'mono' ? '_mono' : '';
        const isStems = options.mode === 'stems';
        const blob = isStems
          ? await audioEngine.exportStemsZip(options, (p) => setExportProgress(p))
          : await audioEngine.exportWav(options, (p) => setExportProgress(p));
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = isStems
          ? `${safeName || 'cadence'}_stems_${options.sampleRate}hz_${options.bitDepth}bit.zip`
          : `${safeName || 'cadence_mix'}_${options.sampleRate}hz_${options.bitDepth}bit${chTag}.wav`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        window.setTimeout(() => URL.revokeObjectURL(url), 4000);
        setExportOpen(false);
        showNotice(
          isStems
            ? 'Exported multitrack stems ZIP'
            : `Exported ${options.channels === 'mono' ? 'mono' : 'stereo'} WAV mixdown`
        );
      } catch (err) {
        setExportError(err instanceof Error ? err.message : 'Export failed.');
      } finally {
        setIsExporting(false);
      }
    },
    [showNotice]
  );

  // Project management handlers
  const handleCreateProject = useCallback(
    async (name: string) => {
      audioEngine.stop();
      await saveProjectToDb(projectRef.current);
      const next = createDefaultProject(name);
      next.sampleRate = audioEngine.getSampleRate();
      await saveProjectToDb(next);
      clearHistory();
      setProject(next);
      setPlayheadSec(0);
      setSelectedClipId(null);
      setSelectedTrackId(next.tracks.find((t) => t.type === 'vocal')?.id || next.tracks[0].id);
      setDirty(false);
      await refreshProjectsList();
      setActiveView('studio');
      showNotice(`Created "${name}"`);
    },
    [clearHistory, refreshProjectsList, showNotice]
  );

  const handleOpenProject = useCallback(
    async (projectId: string) => {
      audioEngine.stop();
      const target = projects.find((p) => p.id === projectId);
      if (!target) return;
      await saveProjectToDb(projectRef.current);
      clearHistory();
      setProject(target);
      setPlayheadSec(0);
      setSelectedClipId(null);
      setSelectedTrackId(target.tracks.find((t) => t.type === 'vocal')?.id || target.tracks[0].id);
      const missing = await audioEngine.ensureClipBuffersLoaded(target);
      setMissingBufferIds(missing);
      if (missing.length > 0) {
        setErrorBanner(
          `${missing.length} audio file(s) missing for "${target.name}". Select the clip and click Relink Missing Audio.`
        );
      }
      setDirty(false);
      setActiveView('studio');
      showNotice(`Opened "${target.name}"`);
    },
    [projects, clearHistory, showNotice]
  );

  const handleRenameProject = useCallback(
    async (projectId: string, name: string) => {
      if (projectId === projectRef.current.id) {
        const updated = { ...projectRef.current, name };
        setProject(updated);
        await saveProjectToDb(updated);
      } else {
        const target = projects.find((p) => p.id === projectId);
        if (target) {
          await saveProjectToDb({ ...target, name });
        }
      }
      await refreshProjectsList();
    },
    [projects, refreshProjectsList]
  );

  const handleDuplicateProject = useCallback(
    async (projectId: string) => {
      const target = projects.find((p) => p.id === projectId);
      if (!target) return;
      const now = Date.now();
      const copy: ProjectData = {
        ...target,
        id: makeId('proj'),
        name: `${target.name} (Copy)`,
        createdAt: now,
        updatedAt: now,
      };
      await saveProjectToDb(copy);
      await refreshProjectsList();
      showNotice(`Duplicated "${target.name}"`);
    },
    [projects, refreshProjectsList, showNotice]
  );

  const handleDeleteProject = useCallback(
    async (projectId: string) => {
      if (projects.length <= 1) return;
      await deleteProjectFromDb(projectId);
      const remaining = projects.filter((p) => p.id !== projectId);
      setProjects(remaining);
      if (projectId === projectRef.current.id && remaining[0]) {
        audioEngine.stop();
        clearHistory();
        const fallback = remaining[0];
        setProject(fallback);
        setPlayheadSec(0);
        setSelectedClipId(null);
        setSelectedTrackId(fallback.tracks.find((t) => t.type === 'vocal')?.id || fallback.tracks[0]?.id || '');
        const missing = await audioEngine.ensureClipBuffersLoaded(fallback);
        setMissingBufferIds(missing);
        setDirty(false);
      }
      await refreshProjectsList();
    },
    [projects, clearHistory, refreshProjectsList]
  );

  const handleExportSessionJson = useCallback((p: ProjectData) => {
    const blob = new Blob([JSON.stringify(p, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${p.name.replace(/[^a-z0-9-_]+/gi, '_').toLowerCase()}.cadence.json`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 3000);
  }, []);

  const handleExportProjectBackup = useCallback(
    async (p: ProjectData) => {
      setBusyBackup(true);
      try {
        const ctx = await audioEngine.ensureContext();
        const result = await exportProjectBackupZip(p, ctx);
        const url = URL.createObjectURL(result.blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = result.filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        window.setTimeout(() => URL.revokeObjectURL(url), 4000);
        if (result.missingAudioCount > 0) {
          showNotice(
            `Exported backup with ${result.exportedAudioCount} WAV file(s) (${result.missingAudioCount} missing locally)`
          );
        } else {
          showNotice(`Exported full backup "${result.filename}" (${result.exportedAudioCount} WAV files)`);
        }
      } catch (err) {
        setErrorBanner(
          `Backup export failed: ${err instanceof Error ? err.message : String(err)}`
        );
      } finally {
        setBusyBackup(false);
      }
    },
    [showNotice]
  );

  const handleImportProjectFile = useCallback(
    async (file: File) => {
      setBusyBackup(true);
      try {
        const ctx = await audioEngine.ensureContext();
        const res = await importProjectBackupFile(file, ctx);
        await saveProjectToDb(res.project);
        audioEngine.stop();
        clearHistory();
        setProject(res.project);
        setPlayheadSec(0);
        setSelectedClipId(null);
        setSelectedTrackId(
          res.project.tracks.find((t) => t.type === 'vocal')?.id ||
            res.project.tracks[0]?.id ||
            ''
        );
        const missing = await audioEngine.ensureClipBuffersLoaded(res.project);
        setMissingBufferIds(missing);
        setDirty(false);
        await refreshProjectsList();
        setActiveView('studio');
        if (res.missingAudioCount > 0 || missing.length > 0) {
          setErrorBanner(
            `Imported "${res.project.name}" with ${missing.length} missing audio file(s). Select affected clips to relink.`
          );
        } else {
          showNotice(
            `Imported "${res.project.name}" (${res.importedAudioCount} audio file(s) restored)`
          );
        }
      } catch (err) {
        setErrorBanner(
          `Backup import failed: ${err instanceof Error ? err.message : String(err)}`
        );
      } finally {
        setBusyBackup(false);
      }
    },
    [clearHistory, refreshProjectsList, showNotice]
  );

  const handleCleanOrphanBuffers = useCallback(async () => {
    setBusyBackup(true);
    try {
      const removed = await deleteOrphanAudioBuffers(collectProtectedBufferIds());
      await refreshProjectsList();
      if (removed.count > 0) {
        showNotice(
          `Cleaned ${removed.count} unused audio buffer(s), reclaimed ${(removed.bytes / (1024 * 1024)).toFixed(1)} MB`
        );
      } else {
        showNotice('No unused audio buffers found');
      }
    } catch (err) {
      setErrorBanner(
        `Storage cleanup failed: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setBusyBackup(false);
    }
  }, [collectProtectedBufferIds, refreshProjectsList, showNotice]);

  const handleRelinkClip = useCallback(
    async (clipId: string, file: File) => {
      const targetClip = projectRef.current.clips.find((c) => c.id === clipId);
      if (!targetClip) return;
      try {
        const ctx = await audioEngine.ensureContext();
        const arrayBuf = await file.arrayBuffer();
        const decoded = await ctx.decodeAudioData(arrayBuf);
        const newBufferId = makeId('relink');
        audioEngine.setBuffer(newBufferId, decoded);
        await saveAudioBufferToDb(newBufferId, decoded);
        const peaks = computePeaks(decoded, 800);
        pushUndoSnapshot();
        const nextClips = projectRef.current.clips.map((c) =>
          c.bufferId === targetClip.bufferId
            ? {
                ...c,
                bufferId: newBufferId,
                sourceDuration: decoded.duration,
                duration: Math.min(c.duration, Math.max(0.1, decoded.duration - c.trimStart)),
                peaks,
              }
            : c
        );
        const updated: ProjectData = { ...projectRef.current, clips: nextClips };
        setProject(updated);
        await persistNow(updated);
        const missing = await audioEngine.ensureClipBuffersLoaded(updated);
        setMissingBufferIds(missing);
        showNotice(`Relinked audio for "${targetClip.name}"`);
      } catch (err) {
        setErrorBanner(
          `Failed to relink audio: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    },
    [pushUndoSnapshot, persistNow, showNotice]
  );

  // Global studio keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (e.key === 'Escape') {
        if (shortcutsOpen) {
          setShortcutsOpen(false);
        } else if (exportOpen && !isExporting) {
          setExportOpen(false);
        } else {
          audioEngine.stopAudition();
          setSelectedClipId(null);
        }
        return;
      }

      if (e.key === '?' || (e.shiftKey && e.key === '/')) {
        e.preventDefault();
        setShortcutsOpen((prev) => !prev);
        return;
      }

      if (e.code === 'Space') {
        e.preventDefault();
        void handlePlayPause();
      } else if ((e.key === 'r' || e.key === 'R') && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        void handleRecordToggle();
      } else if (e.key === 's' || e.key === 'S') {
        if (e.ctrlKey || e.metaKey) {
          e.preventDefault();
          void handleSaveProject();
        } else {
          e.preventDefault();
          handleSplitClipAtPlayhead();
        }
      } else if ((e.key === 'd' || e.key === 'D') && !e.ctrlKey && !e.metaKey) {
        if (selectedClipId) {
          e.preventDefault();
          handleDuplicateClip(selectedClipId);
        }
      } else if ((e.key === 'm' || e.key === 'M') && !e.ctrlKey && !e.metaKey) {
        if (selectedTrack) {
          e.preventDefault();
          if (e.shiftKey) {
            handleUpdateTrack(selectedTrack.id, { solo: !selectedTrack.solo });
          } else {
            handleUpdateTrack(selectedTrack.id, { muted: !selectedTrack.muted });
          }
        }
      } else if ((e.key === 'l' || e.key === 'L') && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        pushUndoSnapshot();
        mutateProject((prev) => ({
          ...prev,
          loop: {
            ...prev.loop,
            enabled: !prev.loop.enabled,
            end: prev.loop.end > prev.loop.start + 0.5 ? prev.loop.end : 16,
          },
        }));
      } else if ((e.key === 'c' || e.key === 'C') && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        handleUpdateSettings({ metronomeEnabled: !settingsRef.current.metronomeEnabled });
      } else if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === '1' || e.key === '2' || e.key === '3')) {
        e.preventDefault();
        const mode: MonitorMode = e.key === '1' ? 'off' : e.key === '2' ? 'dry' : 'wet';
        handleMonitorModeChange(mode);
      } else if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        setTimelinePxPerSec((px) => Math.min(180, px + 12));
      } else if (e.key === '-' || e.key === '_') {
        e.preventDefault();
        setTimelinePxPerSec((px) => Math.max(16, px - 12));
      } else if ((e.ctrlKey || e.metaKey) && (e.key === 'z' || e.key === 'Z')) {
        e.preventDefault();
        if (e.shiftKey) {
          handleRedo();
        } else {
          handleUndo();
        }
      } else if ((e.ctrlKey || e.metaKey) && (e.key === 'y' || e.key === 'Y')) {
        e.preventDefault();
        handleRedo();
      } else if ((e.key === 'x' || e.key === 'X') && !e.ctrlKey && !e.metaKey) {
        if (selectedClipId) {
          e.preventDefault();
          const targetClip = projectRef.current.clips.find((c) => c.id === selectedClipId);
          if (targetClip) {
            pushUndoSnapshot();
            handleUpdateClip(selectedClipId, { compMuted: !targetClip.compMuted });
            showNotice(targetClip.compMuted ? 'Take unmuted' : 'Take muted for comping');
          }
        }
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selectedClipId) {
          e.preventDefault();
          handleDeleteClip(selectedClipId);
        }
      } else if (e.key === 'Home') {
        e.preventDefault();
        audioEngine.seek(0);
        setPlayheadSec(0);
      } else if (e.key === 'End' || e.key === 'Enter') {
        e.preventDefault();
        const clipsEnd = projectRef.current.clips.reduce(
          (max, c) => Math.max(max, c.startTime + c.duration),
          0
        );
        const endSec = clipsEnd > 0 ? clipsEnd : projectRef.current.loop.end;
        audioEngine.seek(endSec);
        setPlayheadSec(endSec);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    shortcutsOpen,
    exportOpen,
    isExporting,
    handlePlayPause,
    handleRecordToggle,
    handleSaveProject,
    handleSplitClipAtPlayhead,
    handleDuplicateClip,
    handleUpdateTrack,
    handleUpdateSettings,
    handleMonitorModeChange,
    handleDeleteClip,
    handleUpdateClip,
    handleUndo,
    handleRedo,
    pushUndoSnapshot,
    mutateProject,
    showNotice,
    selectedClipId,
    selectedTrack,
  ]);

  return (
    <div className="h-screen w-screen flex flex-col bg-[#090a0c] text-[#eceef2] overflow-hidden">
      <TopBar
        activeView={activeView}
        onSelectView={setActiveView}
        onOpenExport={() => {
          setExportError(null);
          setExportOpen(true);
        }}
        onOpenShortcuts={() => setShortcutsOpen(true)}
      />

      <TransportBar
        projectName={project.name}
        isPlaying={isPlaying}
        isRecording={isRecording}
        isCountingIn={isCountingIn}
        playheadSec={playheadSec}
        bpm={project.bpm}
        timeSignature={project.timeSignature}
        loopEnabled={project.loop.enabled}
        metronomeEnabled={settings.metronomeEnabled}
        monitorMode={settings.monitorMode}
        micActive={micActive}
        dirty={dirty}
        inputMeter={inputMeter}
        masterMeter={masterMeter}
        keyScaleSync={project.keyScaleSync ?? DEFAULT_KEY_SYNC}
        onPlayPause={() => void handlePlayPause()}
        onStop={() => void handleStop()}
        onRecordToggle={() => void handleRecordToggle()}
        onReturnZero={() => {
          audioEngine.seek(0);
          setPlayheadSec(0);
        }}
        onBpmChange={(bpm) => {
          pushUndoSnapshotCoalesced('bpm');
          mutateProject((prev) => ({ ...prev, bpm }));
        }}
        onLoopToggle={() => {
          pushUndoSnapshot();
          mutateProject((prev) => ({
            ...prev,
            loop: {
              ...prev.loop,
              enabled: !prev.loop.enabled,
              end: prev.loop.end > prev.loop.start + 0.5 ? prev.loop.end : 16,
            },
          }));
        }}
        onMetronomeToggle={() =>
          handleUpdateSettings({ metronomeEnabled: !settings.metronomeEnabled })
        }
        onMonitorModeChange={handleMonitorModeChange}
        onKeyScaleSyncChange={handleKeyScaleSyncChange}
        onMicToggle={() => void handleMicToggle()}
        onSaveProject={() => void handleSaveProject()}
      />

      {errorBanner && (
        <div className="shrink-0 flex items-center justify-between gap-3 px-4 py-2 bg-[#201315] border-b border-[#522428] text-[12px] text-[#ffc0c0]">
          <div className="flex items-center gap-2 min-w-0">
            <AlertCircle className="w-4 h-4 shrink-0 text-[#e04f4f]" />
            <span className="truncate">{errorBanner}</span>
          </div>
          <button
            type="button"
            onClick={() => {
              setErrorBanner(null);
              audioEngine.clearError();
            }}
            className="text-[#ffc0c0] hover:text-white cursor-pointer"
            aria-label="Dismiss error"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Active Workspace View */}
      <main className="flex-1 min-h-0 flex flex-col overflow-hidden">
        {activeView === 'studio' && (
          <>
            <TimelineView
              tracks={project.tracks}
              clips={project.clips}
              selectedTrackId={selectedTrackId}
              selectedClipId={selectedClipId}
              playheadSec={playheadSec}
              recordStartSec={recordStartSec}
              bpm={project.bpm}
              timeSignature={project.timeSignature}
              loop={project.loop}
              trackMeters={trackMeters}
              isRecording={isRecording}
              canUndo={canUndo}
              canRedo={canRedo}
              onUndo={handleUndo}
              onRedo={handleRedo}
              onBeforeClipEdit={pushUndoSnapshot}
              onSelectTrack={setSelectedTrackId}
              onSelectClip={setSelectedClipId}
              onSeek={(sec) => {
                audioEngine.seek(sec);
                setPlayheadSec(sec);
              }}
              onUpdateTrack={handleUpdateTrack}
              onAddTrack={handleAddTrack}
              onDeleteTrack={handleDeleteTrack}
              onImportFiles={(files, trackId) => void handleImportFiles(files, trackId)}
              onGeneratePracticeLoop={(trackId) => void handleGeneratePracticeLoop(trackId)}
              onUpdateClip={handleUpdateClip}
              onSplitClipAtPlayhead={handleSplitClipAtPlayhead}
              onDuplicateClip={handleDuplicateClip}
              onAuditionClip={(clipId) => void handleAuditionClip(clipId)}
              onDeleteClip={handleDeleteClip}
              onNormalizeClip={(clipId) => void handleNormalizeClip(clipId)}
              onUpdateLoop={(patch) => {
                pushUndoSnapshotCoalesced('loop');
                mutateProject((prev) => ({ ...prev, loop: { ...prev.loop, ...patch } }));
              }}
              missingBufferIds={new Set(missingBufferIds)}
              onRelinkClip={(clipId, file) => void handleRelinkClip(clipId, file)}
              pxPerSec={timelinePxPerSec}
              onZoomChange={setTimelinePxPerSec}
              isPlaying={isPlaying}
            />
            <VocalChainPanel
              track={selectedTrack}
              presets={allPresets}
              activePresetId={project.activePresetId}
              pitchTelemetry={pitchTelemetry}
              compReductionDb={compReductionDb}
              bpm={project.bpm}
              keySyncEnabled={Boolean(project.keyScaleSync?.enabled)}
              onUpdateChain={handleUpdateVocalChain}
              onToggleTrackFx={(trackId, fxEnabled) =>
                handleUpdateTrack(trackId, { fxEnabled })
              }
              onApplyPreset={handleApplyPreset}
              onSaveUserPreset={handleSaveUserPreset}
              onDeleteUserPreset={handleDeleteUserPreset}
            />
          </>
        )}

        {activeView === 'mixer' && (
          <MixerView
            tracks={project.tracks}
            masterVolume={project.masterVolume}
            vocalBus={resolveVocalBus(project)}
            masterLimiterEnabled={project.masterLimiterEnabled !== false}
            masterLimiterCeilingDb={project.masterLimiterCeilingDb ?? -0.8}
            trackStereoMeters={trackStereoMeters}
            masterStereoMeter={masterStereoMeter}
            onUpdateTrack={handleUpdateTrack}
            onVocalBusChange={(patch) => {
              pushUndoSnapshotCoalesced('vocalBus');
              mutateProject((prev) => ({
                ...prev,
                vocalBus: { ...resolveVocalBus(prev), ...patch },
              }));
            }}
            onMasterVolumeChange={(masterVolume) => {
              pushUndoSnapshotCoalesced('masterVol');
              mutateProject((prev) => ({ ...prev, masterVolume }));
            }}
            onMasterLimiterChange={(patch) => {
              pushUndoSnapshotCoalesced('masterLimiter');
              mutateProject((prev) => ({
                ...prev,
                masterLimiterEnabled:
                  patch.enabled !== undefined ? patch.enabled : prev.masterLimiterEnabled !== false,
                masterLimiterCeilingDb:
                  patch.ceilingDb !== undefined
                    ? patch.ceilingDb
                    : (prev.masterLimiterCeilingDb ?? -0.8),
              }));
            }}
            onClearTrackClip={handleClearTrackClip}
            onClearMasterClip={handleClearMasterClip}
          />
        )}

        {activeView === 'devices' && (
          <DevicesView
            settings={settings}
            inputs={inputs}
            outputs={outputs}
            outputSelectionSupported={audioEngine.isOutputSelectionSupported()}
            micActive={micActive}
            sampleRate={audioEngine.getSampleRate()}
            latencyInfo={audioEngine.getEstimatedLatencyMs()}
            workletLoaded={audioEngine.getWorkletLoaded()}
            inputMeter={inputMeter}
            pitchTelemetry={pitchTelemetry}
            bridgeStatus={audioEngine.bridgeStatus}
            plugins={audioEngine.listAvailablePlugins()}
            diagnostics={diagnostics}
            nativeState={nativeState}
            onUpdateSettings={handleUpdateSettings}
            onRefreshDevices={() => void refreshDevices()}
            onMicToggle={() => void handleMicToggle()}
            onResetDiagnostics={() => {
              audioEngine.resetDiagnostics();
              setDiagnostics(audioEngine.getDiagnostics());
            }}
            onNativeConnect={() => void nativeEngineClient.connect()}
            onNativeDisconnect={() => nativeEngineClient.disconnect()}
            onNativeRefreshDevices={() => nativeEngineClient.refreshDevices()}
            onNativeSetDriver={(cfg) => nativeEngineClient.setDriver(cfg)}
            onNativeResetStats={() => nativeEngineClient.resetStats()}
          />
        )}

        {activeView === 'projects' && (
          <ProjectsView
            projects={projects}
            currentProjectId={project.id}
            storageInfo={storageInfo}
            orphanInfo={orphanInfo}
            busyBackup={busyBackup}
            userPresetCount={userPresets.length}
            onCreateProject={(name) => void handleCreateProject(name)}
            onOpenProject={(id) => void handleOpenProject(id)}
            onRenameProject={(id, name) => void handleRenameProject(id, name)}
            onDuplicateProject={(id) => void handleDuplicateProject(id)}
            onDeleteProject={(id) => void handleDeleteProject(id)}
            onExportSessionJson={handleExportSessionJson}
            onExportProjectBackup={(p) => void handleExportProjectBackup(p)}
            onImportProjectFile={(file) => void handleImportProjectFile(file)}
            onCleanOrphanBuffers={() => void handleCleanOrphanBuffers()}
            onExportPresets={handleExportPresets}
            onImportPresets={(file) => void handleImportPresets(file)}
          />
        )}
      </main>

      {/* Brief floating feedback toast */}
      {notice && (
        <div
          role="status"
          className="fixed bottom-4 right-4 z-40 px-3.5 py-2 rounded bg-[#14171d] border border-[#242934] text-[12px] text-[#eceef2] shadow-lg pointer-events-none"
        >
          {notice}
        </div>
      )}

      {exportOpen && (
        <ExportModal
          projectName={project.name}
          hasLoopRegion={project.loop.end > project.loop.start + 0.2}
          isExporting={isExporting}
          progress={exportProgress}
          error={exportError}
          onClose={() => setExportOpen(false)}
          onExport={(opts) => void handleExportWav(opts)}
        />
      )}

      {shortcutsOpen && <ShortcutModal onClose={() => setShortcutsOpen(false)} />}
    </div>
  );
}
