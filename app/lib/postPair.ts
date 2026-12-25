import { useSyncExternalStore } from 'react';

import type { Box } from './settings';

// Every pairing entry point reports success here. Only the tab layout knows
// which tabs are visible and whether the tour already owns navigation.
// Keep just the id in memory. Each scan (even a repeat) is a new request.
type PairRequest = { id: string };
let pending: PairRequest | null = null;
const listeners = new Set<() => void>();

function publish(request: PairRequest | null) {
  pending = request;
  for (const notify of listeners) notify();
}

export function navigateAfterPair(box: Box | undefined) {
  if (box) publish({ id: box.id });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
const snapshot = () => pending;

export function usePairRequest() {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

// Consume a request even when the tour wins. Dismissing the tour later must
// never replay a stale redirect or take the user back to a different box.
export function takePairDestination(request: PairRequest, view: {
  activeId: string | undefined;
  busy: boolean;
  remoteOnly: boolean;
  basic: boolean;
  hidePad: boolean;
  leaf: string;
}) {
  if (pending !== request) return null;
  publish(null);
  if (view.busy || request.id !== view.activeId) return null;
  // Unknown capabilities still get the Pad until the first status arrives.
  const target = view.remoteOnly ? 'remote' : !view.hidePad ? 'pad' : view.basic ? 'actions' : '(tabs)';
  if (view.leaf === target) return null;
  return target === '(tabs)' ? '/(tabs)' : `/(tabs)/${target}` as const;
}
