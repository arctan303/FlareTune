export function placeSubmenu(parent, trigger, child, viewport, preferInline = viewport.width < 640) {
  const margin = 8;
  const gap = 4;
  const right = parent.right + gap;
  const left = parent.left - child.width - gap;
  const side = preferInline ? 'inline'
    : right + child.width <= viewport.width - margin ? 'right'
    : left >= margin ? 'left' : 'inline';
  return {
    side,
    left: side === 'right' ? right : side === 'left' ? left
      : Math.max(margin, Math.min(parent.left, viewport.width - child.width - margin)),
    top: Math.max(margin, Math.min(side === 'inline' ? parent.top : trigger.top,
      viewport.height - child.height - margin)),
  };
}

export function pointerAimsAtSubmenu(start, pointer, child, side) {
  if (side === 'inline') return false;
  const edge = side === 'right' ? child.left : child.right;
  const distance = edge - start.x;
  const progress = (pointer.x - start.x) / distance;
  if (!Number.isFinite(progress) || progress < 0 || progress > 1) return false;
  const upper = start.y + (child.top - 6 - start.y) * progress;
  const lower = start.y + (child.bottom + 6 - start.y) * progress;
  return pointer.y >= upper && pointer.y <= lower;
}
