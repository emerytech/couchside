import type { Launcher, RecoPick } from './api';

// Launch already reads the installed games from this PC. Keep only its most
// recent title index in memory, never write library or pairing data to disk.
const listeners = new Set<() => void>();
let library: { scope: string; names: Map<string, string> } | null = null;

// Setup can edit an existing box's address, or pair a new box at the same address.
export function titleScope(boxId: string | undefined, hostKey: string): string {
  return JSON.stringify([boxId, hostKey]);
}

// The agent response is raw JSON. Keep malformed rows out of both Launch
// (including its name search) and the Play title index.
export function validLaunchers(games: unknown): Launcher[] {
  if (!Array.isArray(games)) return [];
  return games.filter(game => typeof game?.id === 'string' && typeof game.label === 'string');
}

export function subscribeToTitles(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function rememberTitles(scope: string, games: readonly Launcher[]) {
  const names = new Map<string, string>();
  for (const game of games) {
    if (game.kind !== 'steam' || !game.appid) continue;
    const label = game.label.trim();
    if (label) names.set(String(game.appid), label);
  }
  library = { scope, names };
  listeners.forEach(listener => listener());
}

export function knownTitles(scope: string | null): ReadonlyMap<string, string> | undefined {
  return scope === library?.scope ? library?.names : undefined;
}

// Some agents can read a manifest title for Launch but return "App 620"
// from the separate Steam play-history index. Never change a real title,
// the recommendation order, or the ID used for the launch confirmation.
export function resolvePick(pick: RecoPick, names?: ReadonlyMap<string, string>): RecoPick {
  const title = typeof pick.name === 'string' ? pick.name.trim() : '';
  if (title && title !== pick.appid && title !== `App ${pick.appid}`) return pick;
  return { ...pick, name: names?.get(pick.appid) || title || `App ${pick.appid}` };
}
