const guards = new Set();

export function registerNavigationLeaveGuard(guard) {
  guards.add(guard);
  return () => guards.delete(guard);
}

export function approveNavigation(destination) {
  for (const guard of [...guards]) if (guard(destination) === false) return false;
  return true;
}
