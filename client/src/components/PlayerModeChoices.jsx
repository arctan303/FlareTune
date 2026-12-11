import { t } from '../i18n/index.js';
import React from 'react';
import { Check } from 'lucide-react';
import { AVAILABLE_PLAYER_MODES, PLAYER_MODE_META } from '../constants/playerModes.js';

export default function PlayerModeChoices({ currentMode, onSelect }) {
  return AVAILABLE_PLAYER_MODES.map((mode) => {
    const { icon: Icon, name } = PLAYER_MODE_META[mode];
    const selected = currentMode === mode;

    return (
      <button
        key={mode}
        type="button"
        role="menuitemradio"
        aria-checked={selected}
        data-player-mode-option={mode}
        data-active={selected}
        onClick={() => onSelect(mode)}
        className={`track-row__menu-item ${selected ? 'font-semibold' : ''}`}
      >
        <Icon size={17} strokeWidth={2} aria-hidden="true" />
        <span>{t(name)}</span>
        {selected && <Check size={16} className="ml-auto text-[var(--accent)]" aria-hidden="true" />}
      </button>
    );
  });
}
