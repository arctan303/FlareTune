export const SHELL_FONT_SANS = "'Inter', 'Noto Sans SC', -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif";

export const SHELL_THEME = {
  id: 'fluid',
  modes: {
    light: {
      page: '#ffffff',
      surface: '#f4f4f5',
      'surface-raised': '#ffffff',
      ink: '#18181b',
      muted: '#4b4b53',
      faint: '#52525b',
      line: 'rgba(0, 0, 0, 0.08)',
      'soft-line': 'rgba(0, 0, 0, 0.04)',
      accent: '#0284c7',
      'accent-strong': '#0369a1',
      'accent-fill': '#0369a1',
      'accent-fill-hover': '#075985',
      'accent-contrast': '#ffffff',
      swatch: '#0284c7',
      danger: '#dc2626',
      'player-bg': 'rgba(255, 255, 255, 0.76)',
      'player-line': 'rgba(0, 0, 0, 0.08)',
      'player-shadow': '0 14px 36px -6px rgba(0, 0, 0, 0.14), 0 4px 12px -2px rgba(0, 0, 0, 0.06)',
      'drawer-bg': '#fafafa',
      'drawer-line': 'rgba(255, 255, 255, 0.60)',
      'drawer-shadow': '-16px 0 48px -4px rgba(0, 0, 0, 0.10)',
    },
    dark: {
      page: '#09090b',
      surface: '#18181b',
      'surface-raised': '#27272a',
      ink: '#fafafa',
      muted: '#e4e4e7',
      faint: '#b4b4bd',
      line: 'rgba(255, 255, 255, 0.10)',
      'soft-line': 'rgba(255, 255, 255, 0.05)',
      accent: '#38bdf8',
      'accent-strong': '#7dd3fc',
      'accent-fill': '#38bdf8',
      'accent-fill-hover': '#7dd3fc',
      'accent-contrast': '#082f49',
      swatch: '#38bdf8',
      danger: '#f87171',
      'player-bg': 'rgba(24, 24, 28, 0.76)',
      'player-line': 'rgba(255, 255, 255, 0.14)',
      'player-shadow': '0 18px 44px -8px rgba(0, 0, 0, 0.56), 0 4px 16px rgba(0, 0, 0, 0.32)',
      'drawer-bg': '#18181b',
      'drawer-line': 'rgba(255, 255, 255, 0.10)',
      'drawer-shadow': '-24px 0 56px -8px rgba(0, 0, 0, 0.60)',
    },
  },
};

export const getShellThemeStyle = (theme = SHELL_THEME, isDark) => {
  const targetTheme = theme || SHELL_THEME;
  const mode = targetTheme.modes[isDark ? 'dark' : 'light'];
  return {
    '--font-sans': SHELL_FONT_SANS,
    ...Object.fromEntries(
      Object.entries(mode).map(([name, value]) => [`--${name}`, value]),
    ),
    ...Object.fromEntries(
      Object.entries(targetTheme.modes.dark).map(([name, value]) => [`--${name}-dark`, value]),
    ),
  };
};
