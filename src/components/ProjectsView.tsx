import React, { useRef, useState } from 'react';
import { Archive, Brush, Copy, Download, FolderOpen, Plus, Trash2, Upload } from 'lucide-react';
import { ProjectData } from '../types/daw';
import { OrphanBufferReport } from '../storage/projectStorage';

interface ProjectsViewProps {
  projects: ProjectData[];
  currentProjectId: string;
  storageInfo: { usedMb: number; quotaMb: number };
  orphanInfo: OrphanBufferReport;
  busyBackup: boolean;
  userPresetCount: number;
  onCreateProject: (name: string) => void;
  onOpenProject: (projectId: string) => void;
  onRenameProject: (projectId: string, name: string) => void;
  onDuplicateProject: (projectId: string) => void;
  onDeleteProject: (projectId: string) => void;
  onExportSessionJson: (project: ProjectData) => void;
  onExportProjectBackup: (project: ProjectData) => void;
  onImportProjectFile: (file: File) => void;
  onCleanOrphanBuffers: () => void;
  onExportPresets: () => void;
  onImportPresets: (file: File) => void;
}

function formatDate(ts: number): string {
  return new Date(ts).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const ProjectsView: React.FC<ProjectsViewProps> = ({
  projects,
  currentProjectId,
  storageInfo,
  orphanInfo,
  busyBackup,
  userPresetCount,
  onCreateProject,
  onOpenProject,
  onRenameProject,
  onDuplicateProject,
  onDeleteProject,
  onExportSessionJson,
  onExportProjectBackup,
  onImportProjectFile,
  onCleanOrphanBuffers,
  onExportPresets,
  onImportPresets,
}) => {
  const [newName, setNewName] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const presetInputRef = useRef<HTMLInputElement | null>(null);

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    const title = newName.trim() || `Session ${projects.length + 1}`;
    onCreateProject(title);
    setNewName('');
  };

  return (
    <div className="flex-1 min-h-0 overflow-y-auto bg-[#090a0c]">
      <div className="max-w-5xl mx-auto px-6 py-7 flex flex-col gap-6">
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#1c1f26] pb-4">
          <div>
            <h1 className="text-[18px] font-semibold text-[#eceef2]">Local Projects</h1>
            <p className="text-[12px] text-[#7b8290] mt-0.5">
              Sessions and vocal recordings are stored locally in browser storage.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <div className="text-[11px] font-mono tabular-nums text-[#7b8290]">
              {storageInfo.usedMb.toFixed(1)} MB used
              {storageInfo.quotaMb > 0 ? ` · ${(storageInfo.quotaMb / 1024).toFixed(1)} GB free` : ''}
            </div>
            <button
              type="button"
              onClick={onCleanOrphanBuffers}
              disabled={orphanInfo.count === 0 || busyBackup}
              title="Delete audio buffers no longer referenced by any saved project, current session, or undo history"
              className="h-7 px-2.5 flex items-center gap-1.5 rounded bg-[#14171d] hover:bg-[#1c2028] text-[11px] font-medium text-[#c7ccd6] disabled:opacity-35 disabled:pointer-events-none cursor-pointer"
            >
              <Brush className="w-3 h-3 text-[#e8a33a]" />
              <span>
                {orphanInfo.count > 0
                  ? `Clean Unused (${orphanInfo.count} · ${(orphanInfo.bytes / (1024 * 1024)).toFixed(1)} MB)`
                  : 'No Unused Audio'}
              </span>
            </button>
          </div>
        </div>

        {/* Create new project & Import backup row */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <form onSubmit={handleCreate} className="flex items-center gap-2 flex-1 min-w-[260px]">
            <input
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="New session name..."
              className="flex-1 max-w-sm h-8 bg-[#0f1116] border border-[#1f232c] rounded px-3 text-[12px] text-[#eceef2] placeholder:text-[#59606c] focus:outline-none focus:border-[#e8a33a]"
            />
            <button
              type="submit"
              className="h-8 px-3.5 flex items-center gap-1.5 rounded bg-[#e8a33a] hover:bg-[#f0b24f] text-[#0c0d10] text-[12px] font-semibold cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>New Project</span>
            </button>
          </form>

          <input
            ref={importInputRef}
            type="file"
            accept=".zip,.json,application/zip,application/json"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) onImportProjectFile(file);
              e.target.value = '';
            }}
          />
          <div className="flex flex-wrap items-center gap-1.5">
            <input
              ref={presetInputRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) onImportPresets(file);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={onExportPresets}
              disabled={userPresetCount === 0}
              title="Export saved custom vocal chain presets as JSON"
              className="h-8 px-2.5 flex items-center gap-1.5 rounded bg-[#14171d] hover:bg-[#1c2028] text-[11px] font-medium text-[#c7ccd6] disabled:opacity-35 cursor-pointer"
            >
              <Download className="w-3 h-3 text-[#e8a33a]" />
              <span>Export Presets ({userPresetCount})</span>
            </button>
            <button
              type="button"
              onClick={() => presetInputRef.current?.click()}
              title="Import custom vocal chain presets from JSON"
              className="h-8 px-2.5 flex items-center gap-1.5 rounded bg-[#14171d] hover:bg-[#1c2028] text-[11px] font-medium text-[#c7ccd6] cursor-pointer"
            >
              <Upload className="w-3 h-3 text-[#72b695]" />
              <span>Import Presets</span>
            </button>
            <button
              type="button"
              disabled={busyBackup}
              onClick={() => importInputRef.current?.click()}
              className="h-8 px-3 flex items-center gap-1.5 rounded bg-[#14171d] hover:bg-[#1c2028] text-[11px] font-medium text-[#eceef2] disabled:opacity-50 cursor-pointer"
            >
              <Upload className="w-3 h-3 text-[#4ea1f3]" />
              <span>{busyBackup ? 'Working...' : 'Import Backup (.zip / .json)'}</span>
            </button>
          </div>
        </div>

        {/* Project table */}
        <div className="bg-[#0d0f13] border border-[#1c1f26] rounded-md overflow-hidden">
          <div className="grid grid-cols-[1.6fr_0.7fr_0.7fr_1fr_auto] gap-4 px-4 py-2.5 border-b border-[#181b22] text-[11px] font-medium text-[#6d7482]">
            <span>Project</span>
            <span>Tempo</span>
            <span>Audio</span>
            <span>Saved</span>
            <span className="text-right">Actions</span>
          </div>

          {projects.length === 0 ? (
            <div className="px-4 py-10 text-center text-[12px] text-[#7b8290]">
              No saved sessions yet. Create a project above or click Save in the transport bar.
            </div>
          ) : (
            projects.map((p) => {
              const isCurrent = p.id === currentProjectId;
              const isEditing = editingId === p.id;
              return (
                <div
                  key={p.id}
                  className={`grid grid-cols-[1.6fr_0.7fr_0.7fr_1fr_auto] gap-4 items-center px-4 py-2.5 border-b last:border-b-0 border-[#161920] ${
                    isCurrent ? 'bg-[#13161c]' : 'hover:bg-[#101318]'
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    {isEditing ? (
                      <input
                        type="text"
                        value={editingName}
                        autoFocus
                        onChange={(e) => setEditingName(e.target.value)}
                        onBlur={() => {
                          if (editingName.trim()) onRenameProject(p.id, editingName.trim());
                          setEditingId(null);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            if (editingName.trim()) onRenameProject(p.id, editingName.trim());
                            setEditingId(null);
                          }
                          if (e.key === 'Escape') setEditingId(null);
                        }}
                        className="h-6 bg-[#090a0c] ring-1 ring-[#e8a33a] rounded px-2 text-[12px] text-[#eceef2] w-full focus:outline-none"
                      />
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setEditingId(p.id);
                          setEditingName(p.name);
                        }}
                        title="Click to rename"
                        className="text-left text-[12px] font-medium text-[#eceef2] truncate hover:underline cursor-pointer"
                      >
                        {p.name}
                      </button>
                    )}
                    {isCurrent && (
                      <span className="text-[10px] font-mono text-[#e8a33a] shrink-0">
                        Open
                      </span>
                    )}
                  </div>

                  <span className="font-mono tabular-nums text-[11px] text-[#9aa2ae]">
                    {p.bpm} BPM
                  </span>
                  <span className="font-mono tabular-nums text-[11px] text-[#9aa2ae]">
                    {p.clips.length} clips · {p.tracks.length} trk
                  </span>
                  <span className="font-mono tabular-nums text-[11px] text-[#7b8290]">
                    {formatDate(p.updatedAt)}
                  </span>

                  <div className="flex items-center justify-end gap-1">
                    {!isCurrent && (
                      <button
                        type="button"
                        onClick={() => onOpenProject(p.id)}
                        className="h-6 px-2 flex items-center gap-1 rounded bg-[#151820] hover:bg-[#1e222d] text-[11px] font-medium text-[#eceef2] cursor-pointer"
                      >
                        <FolderOpen className="w-3 h-3" />
                        <span>Open</span>
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={busyBackup}
                      onClick={() => onExportProjectBackup(p)}
                      title="Export full backup bundle (.cadence.zip with WAV audio assets)"
                      className="h-6 px-2 flex items-center gap-1 rounded text-[#c7ccd6] hover:text-white hover:bg-[#151820] text-[11px] font-medium disabled:opacity-40 cursor-pointer"
                    >
                      <Archive className="w-3 h-3 text-[#e8a33a]" />
                      <span className="hidden sm:inline">Backup</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onDuplicateProject(p.id)}
                      title="Duplicate project"
                      className="h-6 w-6 flex items-center justify-center rounded text-[#7b8290] hover:text-white hover:bg-[#151820] cursor-pointer"
                    >
                      <Copy className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onExportSessionJson(p)}
                      title="Export session metadata JSON only (no audio)"
                      className="h-6 w-6 flex items-center justify-center rounded text-[#7b8290] hover:text-white hover:bg-[#151820] cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteProject(p.id)}
                      disabled={projects.length <= 1}
                      title="Delete project"
                      className="h-6 w-6 flex items-center justify-center rounded text-[#7b8290] hover:text-[#e04f4f] hover:bg-[#221618] disabled:opacity-25 disabled:pointer-events-none cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
