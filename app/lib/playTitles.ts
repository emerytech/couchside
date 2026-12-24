import type { Launcher, RecoPick } from './api';

// Launch already reads the installed games from this PC. Keep only its most
// recent title index in memory, never write library or pairing data to disk.
const listeners = new Set<() => void>();
let library: { scope: string; names: Map<string, string> } | null = null;

export function subscribeToTitles(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function rememberTitles(scope: string, games: readonly Launcher[]) {
  const names = new Map<string, string>();
  for (const game of games) {
    if (game.kind !== 'steam' || !game.appid || !game.label.trim()) continue;
    names.set(String(game.appid), game.label.trim());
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
  const title = pick.name?.trim();
  if (title && title !== pick.appid && title !== `App ${pick.appid}`) return pick;
  return { ...pick, name: names?.get(pick.appid) || title || `App ${pick.appid}` };
}
