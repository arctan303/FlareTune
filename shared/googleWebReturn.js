// Only these settings entry points may be resumed after browser Google sign-in.
const settingsReturnPaths = new Set([
  '/settings',
  '/settings/appearance',
  '/settings/listening',
  '/settings/personal',
  '/settings/connections',
  '/settings/features/lyrics',
  '/settings/features/ai',
  '/settings/features/sources',
  '/settings/admin/catalog',
  '/settings/admin/catalog/new',
  '/settings/admin/accounts',
  '/settings/admin/system',
]);

export function googleWebReturnPath(path) {
  return settingsReturnPaths.has(path) ? path : undefined;
}
