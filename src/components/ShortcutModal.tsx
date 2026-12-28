import React, { useEffect } from 'react';
import { X } from 'lucide-react';

interface ShortcutModalProps {
  onClose: () => void;
}

const SHORTCUT_GROUPS: { title: string; items: { keys: string; desc: string }[] }[] = [
  {
    title: 'Transport & Monitoring',
    items: [
      { keys: 'Space', desc: 'Play / Pause' },
      { keys: 'R', desc: 'Start / Stop Recording' },
      { keys: 'Home', desc: 'Jump to Start' },
      { keys: 'Enter / End', desc: 'Jump to End' },
      { keys: 'L', desc: 'Toggle Loop Region' },
      { keys: 'C', desc: 'Toggle Metronome Click' },
      { keys: '1 / 2 / 3', desc: 'Monitor Off / Dry / FX' },
    ],
  },
  {
    title: 'Editing & Timeline',
    items: [
      { keys: 'S', desc: 'Split Clip at Playhead' },
      { keys: 'D', desc: 'Duplicate Selected Clip' },
      { keys: 'X', desc: 'Mute / Unmute Take (Comping)' },
      { keys: 'Delete / Backspace', desc: 'Delete Selected Clip' },
      { keys: 'Ctrl + Z', desc: 'Undo' },
      { keys: 'Ctrl + Y / Ctrl + Shift + Z', desc: 'Redo' },
      { keys: '+ / -', desc: 'Zoom Timeline In / Out' },
      { keys: 'Alt + Drag', desc: 'Bypass Snap-to-Grid' },
    ],
  },
  {
    title: 'Tracks & Session',
    items: [
      { keys: 'M', desc: 'Mute Selected Track' },
      { keys: 'Shift + M', desc: 'Solo Selected Track' },
      { keys: 'Ctrl + S', desc: 'Save Project Locally' },
      { keys: 'Esc', desc: 'Close Modal / Deselect / Stop Audition' },
      { keys: '?', desc: 'Toggle Shortcuts Help' },
    ],
  },
];

export const ShortcutModal: React.FC<ShortcutModalProps> = ({ onClose }) => {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 px-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="shortcuts-modal-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl bg-[#0e1014] border border-[#222630] rounded-lg shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-[#1c1f26]">
          <h2 id="shortcuts-modal-title" className="text-[14px] font-semibold text-[#eceef2]">
            Keyboard Shortcuts
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="text-[#7b8290] hover:text-white cursor-pointer"
            aria-label="Close shortcuts dialog"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 grid grid-cols-1 sm:grid-cols-2 gap-5 max-h-[70vh] overflow-y-auto">
          {SHORTCUT_GROUPS.map((group) => (
            <div key={group.title} className="flex flex-col gap-2">
              <h3 className="text-[10px] font-semibold uppercase tracking-wider text-[#e8a33a]">
                {group.title}
              </h3>
              <div className="flex flex-col gap-1">
                {group.items.map((item) => (
                  <div
                    key={item.keys}
                    className="flex items-center justify-between gap-3 py-1 border-b border-[#181b22] last:border-b-0"
                  >
                    <span className="text-[12px] text-[#b4bcc8]">{item.desc}</span>
                    <kbd className="px-1.5 py-0.5 rounded bg-[#151820] font-mono text-[10px] text-[#eceef2] whitespace-nowrap shrink-0">
                      {item.keys}
                    </kbd>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
