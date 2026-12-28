import { AudioEngineSettings, ProjectData, VocalPreset } from '../types/daw';

const DB_NAME = 'cadence_studio_local_db';
const DB_VERSION = 1;
const STORE_PROJECTS = 'projects';
const STORE_BUFFERS = 'audioBuffers';

const LS_PRESETS_KEY = 'cadence_studio_user_presets_v1';
const LS_SETTINGS_KEY = 'cadence_studio_audio_settings_v1';
const LS_LAST_PROJECT_KEY = 'cadence_studio_last_project_id_v1';

interface StoredAudioBuffer {
  id: string;
  sampleRate: number;
  numberOfChannels: number;
  length: number;
  /** Raw Float32Array per channel encoded as ArrayBuffer */
  channels: ArrayBuffer[];
  createdAt: number;
}

export const DEFAULT_AUDIO_SETTINGS: AudioEngineSettings = {
  inputDeviceId: '',
  outputDeviceId: '',
  latencyProfile: 'interactive',
  echoCancellation: false,
  noiseSuppression: false,
  autoGainControl: false,
  monitorMode: 'wet',
  recordDry: true,
  inputOffsetMs: 0,
  metronomeEnabled: false,
  metronomeVolume: 0.45,
  countInBars: 0,
  inputGainDb: 0,
};

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_PROJECTS)) {
        db.createObjectStore(STORE_PROJECTS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_BUFFERS)) {
        db.createObjectStore(STORE_BUFFERS, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

export async function saveProjectToDb(project: ProjectData): Promise<void> {
  const db = await openDb();
  const payload: ProjectData = { ...project, updatedAt: Date.now() };
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_PROJECTS, 'readwrite');
    tx.objectStore(STORE_PROJECTS).put(payload);
    tx.oncomplete = () => {
      try {
        localStorage.setItem(LS_LAST_PROJECT_KEY, payload.id);
      } catch {
        // Ignore quota or private-mode restrictions
      }
      resolve();
    };
    tx.onerror = () => reject(tx.error);
  });
}

export async function listProjectsFromDb(): Promise<ProjectData[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_PROJECTS, 'readonly');
    const req = tx.objectStore(STORE_PROJECTS).getAll();
    req.onsuccess = () => {
      const items = (req.result as ProjectData[]) || [];
      items.sort((a, b) => b.updatedAt - a.updatedAt);
      resolve(items);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function loadProjectFromDb(id: string): Promise<ProjectData | null> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_PROJECTS, 'readonly');
    const req = tx.objectStore(STORE_PROJECTS).get(id);
    req.onsuccess = () => resolve((req.result as ProjectData) || null);
    req.onerror = () => reject(req.error);
  });
}

export async function deleteProjectFromDb(id: string): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_PROJECTS, 'readwrite');
    tx.objectStore(STORE_PROJECTS).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function saveAudioBufferToDb(id: string, buffer: AudioBuffer): Promise<void> {
  const db = await openDb();
  const channels: ArrayBuffer[] = [];
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const data = buffer.getChannelData(c);
    const copy = new Float32Array(data.length);
    copy.set(data);
    channels.push(copy.buffer);
  }
  const record: StoredAudioBuffer = {
    id,
    sampleRate: buffer.sampleRate,
    numberOfChannels: buffer.numberOfChannels,
    length: buffer.length,
    channels,
    createdAt: Date.now(),
  };

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_BUFFERS, 'readwrite');
    tx.objectStore(STORE_BUFFERS).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function loadAudioBufferFromDb(
  id: string,
  ctx: BaseAudioContext
): Promise<AudioBuffer | null> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_BUFFERS, 'readonly');
    const req = tx.objectStore(STORE_BUFFERS).get(id);
    req.onsuccess = () => {
      const rec = req.result as StoredAudioBuffer | undefined;
      if (
        !rec ||
        !Array.isArray(rec.channels) ||
        !Number.isFinite(rec.numberOfChannels) ||
        rec.numberOfChannels < 1 ||
        rec.channels.length < rec.numberOfChannels ||
        !Number.isFinite(rec.length) ||
        rec.length <= 0 ||
        !Number.isFinite(rec.sampleRate) ||
        rec.sampleRate <= 0
      ) {
        resolve(null);
        return;
      }
      try {
        const audioBuf = ctx.createBuffer(
          rec.numberOfChannels,
          rec.length,
          rec.sampleRate
        );
        for (let c = 0; c < rec.numberOfChannels; c++) {
          const rawBuf = rec.channels[c];
          if (!(rawBuf instanceof ArrayBuffer) || rawBuf.byteLength < rec.length * 4) {
            resolve(null);
            return;
          }
          const view = new Float32Array(rawBuf);
          audioBuf.copyToChannel(view, c);
        }
        resolve(audioBuf);
      } catch {
        resolve(null);
      }
    };
    req.onerror = () => reject(req.error);
  });
}

export async function deleteAudioBufferFromDb(id: string): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_BUFFERS, 'readwrite');
    tx.objectStore(STORE_BUFFERS).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export interface OrphanBufferReport {
  count: number;
  bytes: number;
  ids: string[];
}

export async function findOrphanAudioBuffers(
  protectedBufferIds: Iterable<string> = []
): Promise<OrphanBufferReport> {
  const db = await openDb();
  const referenced = new Set<string>(protectedBufferIds);

  const projects = await listProjectsFromDb();
  for (const p of projects) {
    for (const c of p.clips || []) {
      if (c.bufferId) referenced.add(c.bufferId);
    }
  }

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_BUFFERS, 'readonly');
    const req = tx.objectStore(STORE_BUFFERS).openCursor();
    const ids: string[] = [];
    let bytes = 0;

    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) {
        resolve({ count: ids.length, bytes, ids });
        return;
      }
      const rec = cursor.value as StoredAudioBuffer;
      if (rec && rec.id && !referenced.has(rec.id)) {
        ids.push(rec.id);
        if (Array.isArray(rec.channels)) {
          for (const ch of rec.channels) {
            if (ch instanceof ArrayBuffer) bytes += ch.byteLength;
          }
        }
      }
      cursor.continue();
    };
    req.onerror = () => reject(req.error);
  });
}

export async function deleteOrphanAudioBuffers(
  protectedBufferIds: Iterable<string> = []
): Promise<OrphanBufferReport> {
  const report = await findOrphanAudioBuffers(protectedBufferIds);
  if (report.ids.length === 0) return report;

  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_BUFFERS, 'readwrite');
    const store = tx.objectStore(STORE_BUFFERS);
    for (const id of report.ids) {
      store.delete(id);
    }
    tx.oncomplete = () => resolve(report);
    tx.onerror = () => reject(tx.error);
  });
}

export async function estimateStorageUsage(): Promise<{ usedMb: number; quotaMb: number }> {
  if (navigator.storage && navigator.storage.estimate) {
    const est = await navigator.storage.estimate();
    return {
      usedMb: (est.usage || 0) / (1024 * 1024),
      quotaMb: (est.quota || 0) / (1024 * 1024),
    };
  }
  return { usedMb: 0, quotaMb: 0 };
}

export function loadUserPresets(): VocalPreset[] {
  try {
    const raw = localStorage.getItem(LS_PRESETS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveUserPresets(presets: VocalPreset[]): void {
  localStorage.setItem(LS_PRESETS_KEY, JSON.stringify(presets));
}

export function loadAudioSettings(): AudioEngineSettings {
  try {
    const raw = localStorage.getItem(LS_SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_AUDIO_SETTINGS };
    return { ...DEFAULT_AUDIO_SETTINGS, ...JSON.parse(raw) };
  } catch {
    return { ...DEFAULT_AUDIO_SETTINGS };
  }
}

export function saveAudioSettings(settings: AudioEngineSettings): void {
  try {
    localStorage.setItem(LS_SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Ignore quota or private-mode restrictions
  }
}

export function getLastProjectId(): string | null {
  try {
    return localStorage.getItem(LS_LAST_PROJECT_KEY);
  } catch {
    return null;
  }
}
