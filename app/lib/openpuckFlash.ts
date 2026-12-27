// Actions and Setup can both be mounted. Reserve the inspected receiver before
// rebooting it so neither card can silently batch-flash it during the handoff.
// Keys are transient pairing IDs, not addresses or connection credentials.
export type PuckTarget = Readonly<{
  serial: string;
  stage: 'entering' | 'ready' | 'unconfirmed' | 'flashing';
}>;
const targets = new Map<string, PuckTarget>();
const listeners = new Set<() => void>();

export function subscribePuckTargets(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function puckTarget(box: string): PuckTarget | null {
  return targets.get(box) ?? null;
}

// Object identity ties a delayed response to its own request, even if a later
// update uses the very same serial. Never clear a new request on an old reply.
export function replacePuckTarget(box: string, previous: PuckTarget | null, next: PuckTarget | null) {
  if (puckTarget(box) !== previous) return false;
  if (next) targets.set(box, next);
  else targets.delete(box);
  for (const listener of listeners) listener();
  return true;
}
