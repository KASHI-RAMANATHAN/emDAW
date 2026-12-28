import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { AudioClip, ProjectData } from '../types/daw';
import { computePeaks, encodeWav } from '../audio/dspAlgorithms';
import { loadAudioBufferFromDb, saveAudioBufferToDb } from './projectStorage';

const BACKUP_VERSION = 1;

interface BackupManifest {
  cadenceBackupVersion: number;
  exportedAt: number;
  project: ProjectData;
  audioFiles: Record<string, string>; // bufferId -> archive entry path
  missingBufferIds?: string[];
}

function makeBackupId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function sanitizeFilename(name: string): string {
  const cleaned = name.replace(/[^a-z0-9-_]+/gi, '_').replace(/^_+|_+$/g, '').toLowerCase();
  return cleaned || 'cadence_session';
}

function isValidProjectShape(value: unknown): value is ProjectData {
  if (!value || typeof value !== 'object') return false;
  const p = value as Partial<ProjectData>;
  return (
    typeof p.name === 'string' &&
    typeof p.bpm === 'number' &&
    Number.isFinite(p.bpm) &&
    p.bpm >= 30 &&
    p.bpm <= 300 &&
    Array.isArray(p.tracks) &&
    p.tracks.length > 0 &&
    Array.isArray(p.clips)
  );
}

/**
 * Exports a self-contained `.cadence.zip` archive containing `project.json`
 * and lossless 24-bit WAV files for every audio buffer referenced by the session.
 */
export async function exportProjectBackupZip(
  project: ProjectData,
  ctx: BaseAudioContext
): Promise<{ blob: Blob; filename: string; exportedAudioCount: number; missingAudioCount: number }> {
  const uniqueBufferIds = Array.from(
    new Set(project.clips.map((c) => c.bufferId).filter(Boolean))
  );

  const archiveEntries: Record<string, Uint8Array> = {};
  const audioFiles: Record<string, string> = {};
  const missingBufferIds: string[] = [];

  for (const bufferId of uniqueBufferIds) {
    const audioBuf = await loadAudioBufferFromDb(bufferId, ctx);
    if (!audioBuf) {
      missingBufferIds.push(bufferId);
      continue;
    }
    const wavBlob = encodeWav(audioBuf, 24);
    const wavBytes = new Uint8Array(await wavBlob.arrayBuffer());
    const entryPath = `audio/${bufferId.replace(/[^a-zA-Z0-9_-]/g, '_')}.wav`;
    archiveEntries[entryPath] = wavBytes;
    audioFiles[bufferId] = entryPath;
  }

  const manifest: BackupManifest = {
    cadenceBackupVersion: BACKUP_VERSION,
    exportedAt: Date.now(),
    project,
    audioFiles,
    missingBufferIds: missingBufferIds.length > 0 ? missingBufferIds : undefined,
  };

  archiveEntries['project.json'] = strToU8(JSON.stringify(manifest, null, 2));

  // Level 0 (store) keeps already-dense PCM WAV archives fast with minimal main-thread CPU
  const zipped = zipSync(archiveEntries, { level: 0 });
  const copy = new Uint8Array(zipped.byteLength);
  copy.set(zipped);

  return {
    blob: new Blob([copy.buffer], { type: 'application/zip' }),
    filename: `${sanitizeFilename(project.name)}.cadence.zip`,
    exportedAudioCount: Object.keys(audioFiles).length,
    missingAudioCount: missingBufferIds.length,
  };
}

export interface ImportedBackupResult {
  project: ProjectData;
  importedAudioCount: number;
  missingAudioCount: number;
}

/**
 * Imports either a full `.cadence.zip` backup (restoring audio assets with fresh non-colliding
 * bufferIds into IndexedDB) or a legacy metadata-only `.cadence.json` file.
 */
export async function importProjectBackupFile(
  file: File,
  ctx: BaseAudioContext
): Promise<ImportedBackupResult> {
  const lower = file.name.toLowerCase();

  if (lower.endsWith('.json')) {
    const text = await file.text();
    const parsed = JSON.parse(text) as unknown;
    const rawProject =
      parsed && typeof parsed === 'object' && 'project' in parsed
        ? (parsed as { project: unknown }).project
        : parsed;

    if (!isValidProjectShape(rawProject)) {
      throw new Error('Invalid Cadence project JSON format.');
    }

    const now = Date.now();
    const project: ProjectData = {
      ...rawProject,
      id: makeBackupId('proj'),
      name: `${rawProject.name} (Imported)`,
      createdAt: now,
      updatedAt: now,
    };

    // Check which buffers already exist locally
    let missingCount = 0;
    const checked = new Set<string>();
    for (const clip of project.clips) {
      if (checked.has(clip.bufferId)) continue;
      checked.add(clip.bufferId);
      const exists = await loadAudioBufferFromDb(clip.bufferId, ctx);
      if (!exists) missingCount++;
    }

    return {
      project,
      importedAudioCount: 0,
      missingAudioCount: missingCount,
    };
  }

  // Full .cadence.zip archive
  const bytes = new Uint8Array(await file.arrayBuffer());
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(bytes);
  } catch {
    throw new Error('Could not read ZIP backup archive (file may be corrupt).');
  }

  const manifestBytes = entries['project.json'];
  if (!manifestBytes) {
    throw new Error('Backup archive is missing project.json.');
  }

  let parsedManifest: unknown;
  try {
    parsedManifest = JSON.parse(strFromU8(manifestBytes));
  } catch {
    throw new Error('project.json inside backup archive is invalid JSON.');
  }

  const isWrapped =
    parsedManifest &&
    typeof parsedManifest === 'object' &&
    'project' in parsedManifest;
  const rawProject = isWrapped
    ? (parsedManifest as BackupManifest).project
    : parsedManifest;
  const audioMap: Record<string, string> = isWrapped
    ? (parsedManifest as BackupManifest).audioFiles || {}
    : {};

  if (!isValidProjectShape(rawProject)) {
    throw new Error('Backup archive contains an invalid project definition.');
  }

  const oldToNewBufferId = new Map<string, string>();
  const newPeaksMap = new Map<string, number[]>();
  const uniqueBufferIds = Array.from(
    new Set(rawProject.clips.map((c) => c.bufferId).filter(Boolean))
  );

  let importedAudioCount = 0;
  let missingAudioCount = 0;

  for (const oldId of uniqueBufferIds) {
    const entryPath = audioMap[oldId] || `audio/${oldId}.wav`;
    const wavBytes = entries[entryPath];
    if (!wavBytes) {
      missingAudioCount++;
      continue;
    }

    try {
      const arrayBuf = wavBytes.buffer.slice(
        wavBytes.byteOffset,
        wavBytes.byteOffset + wavBytes.byteLength
      ) as ArrayBuffer;
      const decoded = await ctx.decodeAudioData(arrayBuf);
      const newBufferId = makeBackupId('imp');
      await saveAudioBufferToDb(newBufferId, decoded);
      oldToNewBufferId.set(oldId, newBufferId);
      newPeaksMap.set(oldId, computePeaks(decoded, 800));
      importedAudioCount++;
    } catch {
      missingAudioCount++;
    }
  }

  const now = Date.now();
  const remappedClips: AudioClip[] = rawProject.clips.map((clip) => {
    const newBufId = oldToNewBufferId.get(clip.bufferId);
    if (!newBufId) return clip;
    return {
      ...clip,
      bufferId: newBufId,
      peaks: clip.peaks && clip.peaks.length > 0 ? clip.peaks : newPeaksMap.get(clip.bufferId) || [],
    };
  });

  const project: ProjectData = {
    ...rawProject,
    id: makeBackupId('proj'),
    name: `${rawProject.name} (Imported)`,
    clips: remappedClips,
    createdAt: now,
    updatedAt: now,
  };

  return {
    project,
    importedAudioCount,
    missingAudioCount,
  };
}
