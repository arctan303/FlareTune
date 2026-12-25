import React from 'react';

export default function ActionCircleButton({
  icon: Icon,
  iconSize = 16,
  label,
  active = false,
  pressed,
  onClick,
  disabled = false,
  className = '',
  children,
}) {
  const classes = ['app-section-icon-btn', active ? 'is-active' : '', className].filter(Boolean).join(' ');
  return (
    <button
      type="button"
      className={classes}
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
      aria-pressed={typeof pressed === 'boolean' ? pressed : undefined}
    >
      {children || (Icon ? <Icon size={iconSize} strokeWidth={2.1} aria-hidden="true" /> : null)}
    </button>
  );
}
