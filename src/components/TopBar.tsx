import React from 'react';
import { AppView } from '../types/daw';

interface TopBarProps {
  activeView: AppView;
  onSelectView: (view: AppView) => void;
  onOpenExport: () => void;
  onOpenShortcuts: () => void;
}

const NAV_ITEMS: { id: AppView; label: string }[] = [
  { id: 'studio', label: 'Studio' },
  { id: 'mixer', label: 'Mixer' },
  { id: 'devices', label: 'Devices' },
  { id: 'projects', label: 'Projects' },
];

export const TopBar: React.FC<TopBarProps> = ({
  activeView,
  onSelectView,
  onOpenExport,
  onOpenShortcuts,
}) => {
  return (
    <header className="h-11 shrink-0 flex items-center justify-between gap-8 px-5 bg-[#090a0c] border-b border-[#1c1f26]">
      <span className="text-[14px] font-semibold tracking-tight text-[#eceef2] whitespace-nowrap shrink-0">
        emDAW
      </span>

      <nav className="flex items-center gap-7" aria-label="Workspace views">
        {NAV_ITEMS.map((item) => {
          const isActive = activeView === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectView(item.id)}
              className={`relative py-2.5 text-[12px] font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                isActive ? 'text-[#eceef2]' : 'text-[#7b8290] hover:text-[#c7ccd6]'
              }`}
            >
              {item.label}
              {isActive && (
                <span className="absolute left-0 right-0 bottom-0 h-[1.5px] bg-[#e8a33a]" />
              )}
            </button>
          );
        })}
      </nav>

      <div className="flex items-center gap-3 shrink-0">
        <button
          type="button"
          onClick={onOpenShortcuts}
          title="Keyboard shortcuts (?)"
          aria-label="Keyboard shortcuts"
          className="w-7 h-7 flex items-center justify-center rounded text-[#7b8290] hover:text-[#eceef2] hover:bg-[#14171d] font-mono text-[12px] transition-colors cursor-pointer"
        >
          ?
        </button>
        <button
          type="button"
          onClick={onOpenExport}
          className="h-7 px-3 text-[12px] font-medium text-[#0c0d10] bg-[#e8a33a] hover:bg-[#f0b24f] rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          Export WAV
        </button>
      </div>
    </header>
  );
};
