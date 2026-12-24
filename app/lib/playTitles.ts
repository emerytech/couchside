import type { Launcher, Recommendation, RecoPick } from './api';

// Launch shares its latest installed titles with Play. The process-local
// pairing key changes on re-pair, even if the address and PC name are reused.
const listeners = new Set<() => void>();
let library: { scope: string; names: ReadonlyMap<string, string> } | null = null;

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

function hasTitle(name: unknown, id: string): name is string {
  if (typeof name !== 'string') return false;
  const title = name.trim();
  return !!title && title !== id && title.toLowerCase() !== `app ${id}`;
}

export function indexTitles(games: readonly Launcher[]): ReadonlyMap<string, string> {
  const names = new Map<string, string>();
  for (const game of games) {
    if (game.kind !== 'steam' || !game.appid) continue;
    const id = String(game.appid);
    if (hasTitle(game.label, id)) names.set(id, game.label.trim());
  }
  return names;
}

export function rememberTitles(scope: string, games: readonly Launcher[]) {
  library = { scope, names: indexTitles(games) };
  listeners.forEach(listener => listener());
}

export function knownTitles(scope: string | null): ReadonlyMap<string, string> | undefined {
  return scope === library?.scope ? library?.names : undefined;
}

// Some agents return "App 620" from /api/recommend even when the installed
// manifest has a title. Check the whole rail before requesting /api/launchers.
export function needsTitles(data: Recommendation | null, names?: ReadonlyMap<string, string>): boolean {
  if (!data?.available || !data.primary) return false;
  return [data.primary, ...(data.alternates ?? [])].some(pick => {
    const id = String(pick.appid);
    return !hasTitle(pick.name, id) && !names?.has(id);
  });
}

// Keep the recommendation order, launch ID and any title supplied by Steam.
export function resolvePick(
  pick: RecoPick, names?: ReadonlyMap<string, string>, fallback?: ReadonlyMap<string, string>,
): RecoPick {
  const id = String(pick.appid);
  if (hasTitle(pick.name, id)) return pick;
  return { ...pick, name: names?.get(id) ?? fallback?.get(id) ?? `App ${id}` };
}
