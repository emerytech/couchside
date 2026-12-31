import type { PrefSectionId } from './prefSections';
import type { PadMode } from './settings';

// Only offer these when the paired agent includes them in its current action list.
export const basicSessionActions: ReadonlySet<string> = new Set([
  'restart-session', 'switch-desktop', 'return-gamemode',
]);

// Portal's beta is open even after the app trial expires. This never changes
// purchase state, the active-box limit, or the device's own approval rules.
export const PORTAL_FREE_BETA = true;

export function canOpenSetupPage(page: string, basic: boolean, freeBeta = PORTAL_FREE_BETA): boolean {
  if (page === 'portal') return freeBeta || !basic;
  return page === 'boxes' || page === 'prefs' || page === 'account' || (page === 'logs' && !basic);
}

export function canShowPrefSection(id: PrefSectionId, basic: boolean): boolean {
  return !basic || id === 'general' || id === 'appearance' || id === 'input' || id === 'touch';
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
