import React from 'react';

export default function ShellEnvironment() {
  React.useEffect(() => {
    const handleVisibility = () => {
      document.documentElement.dataset.pageHidden = document.hidden ? 'true' : 'false';
    };
    handleVisibility();
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      delete document.documentElement.dataset.pageHidden;
    };
  }, []);

  return (
    <div
      className="shell-environment shell-environment--fluid"
      aria-hidden="true"
    />
  );
}
