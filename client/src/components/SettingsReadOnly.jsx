import React from 'react';

// Opt-in presentation policy for shared configuration controls. Authorization
// remains the responsibility of the instance.
export const SettingsReadOnlyContext = React.createContext(false);
export const useSettingsReadOnly = () => React.useContext(SettingsReadOnlyContext);

export const SettingsInput = React.forwardRef(function SettingsInput({ allowInReadOnly = false, disabled, ...props }, ref) {
  const readOnly = useSettingsReadOnly();
  return <input {...props} ref={ref} disabled={disabled || (readOnly && !allowInReadOnly)} />;
});

export const SettingsTextarea = React.forwardRef(function SettingsTextarea({ disabled, ...props }, ref) {
  const readOnly = useSettingsReadOnly();
  return <textarea {...props} ref={ref} disabled={disabled || readOnly} />;
});

export const SettingsWriteButton = React.forwardRef(function SettingsWriteButton({ disabled, ...props }, ref) {
  const readOnly = useSettingsReadOnly();
  return <button {...props} ref={ref} disabled={disabled || readOnly} />;
});
