export const listeningPreferenceDefaults = Object.freeze({
  songClickAction: 'insert',
  showLyricInterludes: true,
});

export function isListeningPreference(field, value) {
  if (field === 'songClickAction') return value === 'insert' || value === 'replace';
  return field === 'showLyricInterludes' && typeof value === 'boolean';
}

export function normalizeListeningPreferences(value) {
  return Object.fromEntries(Object.entries(listeningPreferenceDefaults).map(([field, fallback]) => [
    field, isListeningPreference(field, value?.[field]) ? value[field] : fallback,
  ]));
}
