import type { UpdateCheck } from './api';
import { isWindowsAgent } from './setupPhase.ts';

export function updateSummary(status?: UpdateCheck | null): string {
  if (!status) return 'Service updates';
  if (status.disabled) return 'Update checks are off on this computer.';
  if (status.error || !status.latest) return 'Couldn’t check for service updates.';
  return status.available
    ? `Update available — service ${status.latest}`
    : `Up to date — service ${status.installed}`;
}

export function canStartUpdate(check?: UpdateCheck | null): boolean {
  return !!(check?.available && check.latest && check.apply_enabled && !check.apply_blocked &&
    !check.disabled && !check.error && !['running', 'launched', 'completed'].includes(check.apply_state?.state ?? ''));
}

export function manualUpdateHint(check: UpdateCheck): string {
  if (!isWindowsAgent(check.installed)) return 'Run `couchside update` on the box.';
  const state = check.apply_state?.state;
  if (state === 'running' || state === 'launched' || state === 'completed') {
    return 'Check the installer on your Windows PC, then check the service version again.';
  }
  const why = check.apply_blocked ? 'This build requires a manual update. ' : '';
  return why + 'On your Windows PC, open couchside.tv/windows/ and run the latest Couchside installer.';
}
