import type { UpdateCheck } from './api';
import { isWindowsAgent } from './setupPhase.ts';

/** The first release-note sentence doubles as a preview. Keep the full changelog intact. */
export function updateHighlight(notes: string | null | undefined): string | null {
  if (typeof notes !== 'string') return null;
  const paragraph: string[] = [];
  for (const raw of notes.slice(0, 2048).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || /^#{1,6}\s|^[-*_]{3,}$/.test(line)) {
      if (paragraph.length) break;
      continue;
    }
    if (line.startsWith('<') || line.startsWith('~~~') || line.startsWith('```')) break;
    const item = /^(?:[-+*]|\d+[.)])\s+/;
    if (paragraph.length && item.test(line)) break;
    paragraph.push(line.replace(item, ''));
  }
  const text = paragraph.join(' ')
    .replace(/!?\[([^\]\n]+)\]\([^)\n]*\)/g, '$1')
    .replace(/\*\*|__|`/g, '')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/\s+/g, ' ').trim();
  if (!/[\p{L}\p{N}]/u.test(text)) return null;
  return text.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? text;
}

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
