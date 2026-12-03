import React from 'react';
import { InfoTip } from './SettingsControls.jsx';

export const inputClass = 'settings-field';
export const buttonClass = 'settings-button settings-button--primary primary-button';

export function Field({ label, hint, info, children }) {
  const generatedId = React.useId();
  const content = React.Children.toArray(children);
  const control = content.find(React.isValidElement);
  const id = control?.props.id || generatedId;
  const hintId = `${generatedId}-hint`;
  return (
    <div className="block space-y-1.5 text-sm text-[var(--ink)]">
      <span className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[var(--ink)]">
        <label htmlFor={id}>{label}</label>
        {info && <InfoTip text={info} />}
      </span>
      {content.map(child => child === control ? React.cloneElement(child, {
        id, 'aria-describedby': [child.props['aria-describedby'], hint ? hintId : null].filter(Boolean).join(' ') || undefined,
      }) : child)}
      {hint && <span id={hintId} className="block text-xs text-[var(--muted)] leading-relaxed">{hint}</span>}
    </div>
  );
}
