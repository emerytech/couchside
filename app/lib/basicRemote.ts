import type { PadMode } from './settings';

// Only offer these when the paired agent includes them in its current action list.
export const basicSessionActions: ReadonlySet<string> = new Set([
  'restart-session', 'switch-desktop', 'return-gamemode',
]);

// Portal manages the active box only. It does not grant access to other paired boxes.
export function canShowSetupTab(tab: string, basic: boolean): boolean {
  return !basic || tab === 'boxes' || tab === 'addons' || tab === 'account';
}

/** Resolve the live surface without writing over the box's saved layout. */
export function effectivePadMode(saved: PadMode, basic: boolean, keyboardMode: boolean): PadMode {
  if (basic) return 'trackpad';
  if (keyboardMode && (saved === 'gamepad' || saved === 'move')) return 'swipe';
  return saved;
}

/** A trial can end with several saved boxes. Keep the active one usable and
 * retain the other credentials for a later restore or purchase. */
export function usableBoxes<T extends { id: string }>(boxes: T[], activeId: string | null, basic: boolean): T[] {
  return basic ? boxes.filter(box => box.id === activeId) : boxes;
}

export class BoxLimitError extends Error {
  constructor() {
    super('Basic pairs one box at a time. Remove your current box in Setup to pair another, or keep both with Forever Unlock.');
  }
}

export function checkPairingLimit(basic: boolean, activeId: string | null, matchingId?: string) {
  if (basic && activeId !== null && matchingId !== activeId) throw new BoxLimitError();
}
