import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { AppState, AppStateStatus } from 'react-native';

import { useEntitlement } from './EntitlementContext';
import { usableBoxes, checkPairingLimit } from './basicRemote';
import { pingMatchesBox } from './api';
import { forgetControllerState, pairingKey, patchBox } from './boxConn';
import { readTlsAdvert } from './boxDiscovery';
import { resolveTlsPin } from './boxTlsPair';
import { getPref } from './prefs';
import { isAllowedPairHost, PairLinkVerificationError } from './pairLink';
import {
  Box,
  BoxesState,
  EMPTY_SETTINGS,
  DEFAULT_PAD_MODE,
  DEFAULT_PORT,
  Settings,
  isValidLanIp,
  loadBoxes,
  nextBoxId,
  saveBoxes,
} from './settings';

// ---------- Boxes context ----------

/** Fields accepted when adding/pairing a box. */
export type AddBoxInput = {
  host: string;
  port?: number;
  token?: string;
  name?: string;
  padMode?: Box['padMode'];
  /** Fallback IP (e.g. from the pairing QR's &ip= param). */
  lastIp?: string;
  /**
   * A link advertising TLS must verify its certificate before saving any box
   * fields. Legacy links omit both values. Discovery has a separate trust model.
   */
  tlsPort?: number;
  fp?: string;
  /** Only the LAN discovery + PIN flow may supply an untrusted advert. */
  fromDiscovery?: true;
  /**
   * The user personally typed this host into the manual add form. ONLY that
   * form may set it. Every other producer of a host string is a machine
   * (a QR decode, a deep link, a discovery response) and machine input must
   * pass the pairing-host allowlist — see the gate in addBox. The manual form
   * is exempt because the user typing `mybox.fritz.box` into a form IS the
   * authority on their own network, and there is no attacker in that loop.
   */
  userTypedHost?: boolean;
};

type BoxesContextValue = {
  boxes: Box[];
  lockedBoxCount: number;
  boxLimitReached: boolean;
  activeBox: Box | null;
  activeBoxId: string | null;
  /** True once persisted fleet has been loaded. */
  ready: boolean;
  switchBox: (id: string) => void;
  /**
   * Add a box, or (dedupe by host+port) update the existing match's token/name.
   * Makes the resulting box active. Returns the resulting box.
   */
  addBox: (input: AddBoxInput) => Promise<Box>;
  updateBox: (id: string, patch: Partial<Omit<Box, 'id'>>, expectedKey?: string) => Promise<void>;
  removeBox: (id: string) => Promise<void>;
  renameBox: (id: string, name: string) => Promise<void>;
};

const BoxesContext = createContext<BoxesContextValue>({
  boxes: [],
  lockedBoxCount: 0,
  boxLimitReached: false,
  activeBox: null,
  activeBoxId: null,
  ready: false,
  switchBox: () => {},
  addBox: async () => ({
    id: '',
    name: '',
    host: '',
    port: DEFAULT_PORT,
    token: '',
    padMode: DEFAULT_PAD_MODE,
  }),
  updateBox: async () => {},
  removeBox: async () => {},
  renameBox: async () => {},
});

function sameTarget(box: Box, host: string, port: number): boolean {
  return box.host === host && box.port === port;
}

export function SettingsProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<BoxesState>({ boxes: [], activeBoxId: null });
  const [fleetReady, setReady] = useState(false);
  const { ready: entitlementReady, entitlement } = useEntitlement();
  const ready = fleetReady && entitlementReady;
  const basic = entitlement.state === 'expired';
  const access = useRef({ basic, ready });
  access.current = { basic, ready };
  const writes = useRef(Promise.resolve());
  // Authoritative copy for read-modify-write across rapid updates.
  const current = useRef<BoxesState>({ boxes: [], activeBoxId: null });

  const commit = useCallback(async (next: BoxesState): Promise<void> => {
    current.current = next;
    setState(next);
    const write = writes.current.then(() => saveBoxes(next));
    writes.current = write.catch(() => {});
    await write;
  }, []);

  useEffect(() => {
    let cancelled = false;
    loadBoxes().then((s) => {
      if (!cancelled) {
        current.current = s;
        setState(s);
        setReady(true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Restoring full access makes the saved fleet usable again.
  useEffect(() => {
    const cur = current.current;
    if (ready && !basic && cur.activeBoxId === null && cur.boxes.length) {
      void commit({ ...cur, activeBoxId: cur.boxes[0].id });
    }
  }, [ready, basic, commit]);

  const switchBox = useCallback((id: string) => {
    const cur = current.current;
    if (!access.current.ready || access.current.basic || !cur.boxes.some((b) => b.id === id)) return;
    if (cur.activeBoxId === id) return;
    const next: BoxesState = { ...cur, activeBoxId: id };
    // fire-and-forget persist; state update is synchronous-enough for UX
    void commit(next);
  }, [commit]);

  const addBox = useCallback(
    async (input: AddBoxInput): Promise<Box> => {
      const host = input.host.trim();
      // CHOKE POINT (CLAUDE.md §3): every machine-supplied host must pass the
      // pairing allowlist HERE, not only in the callers that remembered. The
      // QR scanner and DeepLink validate upstream (this is their second
      // check); discovery responses arrive UNVALIDATED from an unauthenticated
      // UDP/HTTP reply, and any future caller starts closed by default.
      if (!input.userTypedHost && !isAllowedPairHost(host)) {
        throw new Error('host refused: not a LAN address or local name');
      }
      const port =
        typeof input.port === 'number' && Number.isFinite(input.port)
          ? input.port
          : DEFAULT_PORT;
      const token = input.token ?? '';
      // Same validation as the ping learner: a QR/deep-link ip param must be
      // a plausible LAN address before it becomes a token destination.
      const inputIp =
        input.lastIp && isValidLanIp(input.lastIp) ? input.lastIp : undefined;

      // TLS pin (spec §2): when the QR advertised a tls_port + fp, fetch the cert
      // over plaintext, verify SHA-256(DER)==fp (the QR-delivered anchor), and
      // derive the modulus to pin. Refuse the entire link if this fails, including
      // changes to the saved token, address and active box on a re-pair.
      // Fetch the cert over the IP when we have one (a QR/discovery `ip=`): an
      // mDNS `.local` host may not resolve on the phone (observed on iOS), which
      // would prevent verification. The pin binds to the cert (its
      // modulus), not the address, so fetching by IP is equivalent + reliable.
      function checkTarget() {
        if (!access.current.ready) throw new Error('Pairing is loading. Try again in a moment.');
        const cur = current.current;
        const existing = cur.boxes.find(box => sameTarget(box, host, port));
        checkPairingLimit(access.current.basic, cur.activeBoxId, existing?.id);
        return { cur, existing };
      }
      checkTarget();
      const advertised = input.tlsPort !== undefined || input.fp !== undefined;
      const pin =
        typeof input.tlsPort === 'number' && Number.isInteger(input.tlsPort) &&
        input.tlsPort >= 1 && input.tlsPort <= 65535 &&
        typeof input.fp === 'string' && /^[0-9a-f]{64}$/i.test(input.fp)
          ? await resolveTlsPin(inputIp || host, port, input.tlsPort, input.fp)
          : null;
      if (advertised && !input.fromDiscovery && !pin) throw new PairLinkVerificationError();
      const pinFields = pin
        ? { secure: true as const, tlsPort: pin.tlsPort, fp: pin.fp, pinModulus: pin.pinModulus }
        : {};

      // A concurrent pairing or entitlement change can finish during TLS verification.
      const { cur, existing } = checkTarget();
      if (existing) {
        // Keep the saved ID, but a fresh pairing starts a new poll even if
        // the agent supplied the same token again.
        const updated: Box = {
          ...forgetControllerState(existing),
          token: token || existing.token,
          name: input.name?.trim() ? input.name.trim() : existing.name,
          padMode: input.padMode ?? existing.padMode,
          // A fresh pairing's IP is newer than whatever was cached.
          lastIp: inputIp || existing.lastIp,
          // Re-pairing with a verified TLS advert refreshes the pin (covers a box
          // that re-signed its cert); a link without one leaves the pin untouched.
          ...pinFields,
        };
        const boxes = cur.boxes.map((b) => (b.id === existing.id ? updated : b));
        await commit({ boxes, activeBoxId: existing.id });
        return updated;
      }

      const box: Box = {
        id: nextBoxId(),
        name: input.name?.trim() ? input.name.trim() : host || 'New box',
        host,
        port,
        token,
        // A newly paired box starts on the user's preferred input mode.
        padMode: input.padMode ?? getPref('defaultPadMode'),
        lastIp: inputIp,
        ...pinFields,
      };
      await commit({
        boxes: [...cur.boxes, box],
        activeBoxId: box.id,
      });
      return box;
    },
    [commit],
  );

  const updateBox = useCallback(
    async (id: string, patch: Partial<Omit<Box, 'id'>>, expectedKey?: string): Promise<void> => {
      const cur = current.current;
      if (!access.current.ready || (access.current.basic && cur.activeBoxId !== id)) return;
      const box = cur.boxes.find(b => b.id === id);
      if (!box) return;
      if ((patch.host !== undefined || patch.port !== undefined) && cur.boxes.some(
        b => b.id !== id && sameTarget(b, patch.host ?? box.host, patch.port ?? box.port),
      )) throw new Error('Another saved box already uses this address and port.');
      // A response may finish between a re-pair and the next React commit.
      const updated = patchBox(box, patch, expectedKey);
      if (!updated) return;
      const boxes = cur.boxes.map((b) => (b.id === id ? updated : b));
      await commit({ ...cur, boxes });
    },
    [commit],
  );

  const removeBox = useCallback(
    async (id: string): Promise<void> => {
      const cur = current.current;
      if (!access.current.ready || (access.current.basic && cur.activeBoxId !== id)) return;
      const boxes = cur.boxes.filter((b) => b.id !== id);
      let activeBoxId = cur.activeBoxId;
      if (activeBoxId === id) {
        activeBoxId = access.current.basic ? null : boxes[0]?.id ?? null;
      }
      await commit({ boxes, activeBoxId });
    },
    [commit],
  );

  const renameBox = useCallback(
    async (id: string, name: string): Promise<void> => {
      const trimmed = name.trim();
      if (!trimmed) return;
      await updateBox(id, { name: trimmed });
    },
    [updateBox],
  );

  const activeBox = useMemo(
    () => state.boxes.find((b) => b.id === state.activeBoxId) ?? null,
    [state.boxes, state.activeBoxId],
  );

  const visibleBoxes = useMemo(() => ready ? usableBoxes(state.boxes, state.activeBoxId, basic) : [],
    [ready, basic, state.boxes, state.activeBoxId]);
  const value = useMemo<BoxesContextValue>(
    () => ({
      boxes: visibleBoxes,
      boxLimitReached: basic && activeBox !== null,
      lockedBoxCount: ready ? state.boxes.length - visibleBoxes.length : 0,
      activeBox: ready ? activeBox : null,
      activeBoxId: state.activeBoxId,
      ready,
      switchBox,
      addBox,
      updateBox,
      removeBox,
      renameBox,
    }),
    [visibleBoxes, basic, state.boxes.length, state.activeBoxId, activeBox, ready, switchBox, addBox, updateBox, removeBox, renameBox],
  );

  return <BoxesContext.Provider value={value}>{children}</BoxesContext.Provider>;
}

export function useBoxes(): BoxesContextValue {
  return useContext(BoxesContext);
}

// ---------- Back-compat single-settings hook ----------

type SettingsContextValue = {
  /** The active box projected as flat Settings, or a safe empty shape. */
  settings: Settings;
  boxKey: string;
  ready: boolean;
  /** Apply a patch (e.g. padMode) to the active box. No-op if none active. */
  update: (patch: Partial<Settings>, expectedKey?: string) => Promise<void>;
};

/**
 * Back-compat shim so existing tabs / api.ts / gamepad.ts keep working with the
 * flat Settings shape. Reads the active box; writes patch it.
 */
export function useSettings(): SettingsContextValue {
  const { activeBox, ready, updateBox } = useBoxes();

  const settings: Settings = useMemo(() => {
    if (!activeBox) return { ...EMPTY_SETTINGS };
    return {
      host: activeBox.host,
      port: activeBox.port,
      token: activeBox.token,
      padMode: activeBox.padMode,
      lastIp: activeBox.lastIp,
      mac: activeBox.mac,
      volumeTarget: activeBox.volumeTarget,
      caps: activeBox.caps,
      lastSeen: activeBox.lastSeen,
      // TLS pin — without these the pinned transport never engages: the poll,
      // gamepad and screen all read settings from HERE. This projection used to
      // have a twin (lib/settings.ts activeSettings), and a field added to Box
      // that reached only one of them silently disabled the pinned transport.
      // The twin was dead and is gone (2026-08-16); this is now the only copy,
      // so any new Box field belongs here.
      secure: activeBox.secure,
      tlsPort: activeBox.tlsPort,
      fp: activeBox.fp,
      pinModulus: activeBox.pinModulus,
      version: activeBox.version,
    };
  }, [activeBox]);

  const activeId = activeBox?.id ?? null;
  const update = useCallback(
    async (patch: Partial<Settings>, expectedKey?: string): Promise<void> => {
      if (!activeId) return;
      await updateBox(activeId, patch, expectedKey);
    },
    [activeId, updateBox],
  );

  return { settings, ready, update, boxKey: activeBox ? pairingKey(activeBox) : '' };
}

// ---------- Per-box online status (ping) ----------

export type BoxReachability = 'reachable' | 'offline' | 'unknown';

type OnlineStatusMap = Record<string, BoxReachability>;

type PingProbe = {
  ok: boolean;
  /** LAN IP reported by the agent (>= 2.3), for the Box.lastIp cache. */
  ip: string | null;
  /**
   * Advertised TLS pin fields (agent >= 2.9.85 with TLS on), for the auto-upgrade
   * that pins a known plaintext box in place the moment it starts advertising
   * TLS — no re-pair. `tls_fp` from a ping is a TOFU anchor (LAN, stops passive
   * sniffing); the QR's fp is the stronger physical-presence one.
   */
  tls?: { tlsPort: number; fp: string };
};

/**
 * One unauthenticated /api/ping probe against a specific host, hard timeout.
 * `expectedHost` enables the identity check (pingMatchesBox). Pass it on the
 * cached-IP fallback leg so a DHCP lease that wandered to a different machine
 * doesn't count as "this box is reachable".
 */
async function pingHost(
  host: string,
  port: number,
  timeoutMs: number,
  expectedHost?: string,
): Promise<PingProbe> {
  if (!host) return { ok: false, ip: null };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`http://${host}:${port}/api/ping`, {
      method: 'GET',
      signal: controller.signal,
    });
    if (!res.ok) return { ok: false, ip: null };
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      // pre-2.3 agent with a non-JSON body: reachable is all we learn
    }
    if (expectedHost != null && !pingMatchesBox(body, expectedHost)) {
      return { ok: false, ip: null };
    }
    const ip = body && typeof (body as { ip?: unknown }).ip === 'string'
      ? ((body as { ip: string }).ip || null)
      : null;
    const advert = body && typeof body === 'object'
      ? readTlsAdvert(body as Record<string, unknown>)
      : {};
    const tls =
      typeof advert.tlsPort === 'number' && advert.fp
        ? { tlsPort: advert.tlsPort, fp: advert.fp }
        : undefined;
    return { ok: true, ip, tls };
  } catch {
    return { ok: false, ip: null };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Probe a box: its hostname first, then the cached lastIp fallback. This is
 * the same fallback the API client uses: a box whose .local name has gone
 * dark (SteamOS Game Mode mDNS) still reports reachable via its cached IP,
 * but only if the responder proves it IS this box.
 */
async function pingBox(box: Box, timeoutMs: number): Promise<PingProbe> {
  const primary = await pingHost(box.host, box.port, timeoutMs);
  if (primary.ok) return primary;
  if (box.lastIp && box.lastIp !== box.host) {
    return pingHost(box.lastIp, box.port, timeoutMs, box.host);
  }
  return primary;
}

/** Min gap between TLS auto-upgrade attempts for a box that advertises TLS but
 *  hasn't verified yet (a verified box flips to secure and is skipped). */
const TLS_UPGRADE_COOLDOWN_MS = 60_000;

/**
 * Periodically pings every box's /api/ping and reports reachable per id.
 *
 * - `active` gates polling (e.g. only while a switcher is open). When false,
 *   the interval is torn down (statuses retain their last value).
 * - One in-flight ping per box (a slow box never stacks requests).
 * - Pauses while the app is backgrounded (AppState) and resumes on foreground.
 * - Cleans up interval + AppState subscription on unmount.
 */
export function useBoxOnlineStatus(
  boxes: Box[],
  opts: { active?: boolean; intervalMs?: number; timeoutMs?: number } = {},
): OnlineStatusMap {
  const { active = true, intervalMs = 10_000, timeoutMs = 3000 } = opts;
  const [byTarget, setByTarget] = useState<OnlineStatusMap>({});
  // For persisting freshly-learned box IPs (Box.lastIp) from ping responses.
  const { updateBox } = useBoxes();

  // Keep a stable, current view of the boxes for the interval closure.
  const boxesRef = useRef<Box[]>(boxes);
  boxesRef.current = boxes;

  // Per-target in-flight guard so a slow box doesn't stack pings.
  const inFlight = useRef<Set<string>>(new Set());
  // Last TLS auto-upgrade attempt per box id, so a box that advertises TLS but
  // won't verify isn't re-resolved every tick (a box that verifies flips to
  // secure and is skipped thereafter).
  const upgradeAt = useRef<Map<string, number>>(new Map());
  const mounted = useRef(true);

  // Re-probe immediately on a switch or address edit. Metadata writes (e.g.
  // lastSeen) leave targetsKey unchanged and cannot restart the interval.
  const targetsKey = boxes.map(pairingKey).join(',');
  useEffect(() => {
    setByTarget((prev) => {
      const ids = new Set(boxesRef.current.map(pairingKey));
      let changed = false;
      const next: OnlineStatusMap = {};
      for (const [id, v] of Object.entries(prev)) {
        if (ids.has(id)) next[id] = v;
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [targetsKey]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (!active) return;

    let appActive = AppState.currentState === 'active' || AppState.currentState == null;
    let interval: ReturnType<typeof setInterval> | null = null;

    const tick = () => {
      if (!appActive) return;
      for (const box of boxesRef.current) {
        const target = pairingKey(box);
        if (inFlight.current.has(target)) continue;
        inFlight.current.add(target);
        void pingBox(box, timeoutMs)
          .then((probe) => {
            if (!mounted.current || !boxesRef.current.some((b) => pairingKey(b) === target)) return;
            setByTarget((prev) => {
              const nextVal: BoxReachability = probe.ok ? 'reachable' : 'offline';
              if (prev[target] === nextVal) return prev;
              return { ...prev, [target]: nextVal };
            });
            // Cache the IP the box was actually reached on so the app can
            // fall back to it when the hostname stops resolving.
            //  - isValidLanIp: never persist a non-LAN string from an
            //    unauthenticated response as a future token destination.
            //  - re-read the CURRENT box: if the user re-targeted it (host/
            //    port edit) while this probe was in flight, the old
            //    machine's IP must not be written onto the new target.
            if (probe.ok && probe.ip && isValidLanIp(probe.ip)) {
              const cur = boxesRef.current.find((b) => b.id === box.id);
              if (
                cur &&
                pairingKey(cur) === target &&
                cur.lastIp !== probe.ip
              ) {
                void updateBox(box.id, { lastIp: probe.ip }, target);
              }
            }
            // TLS AUTO-UPGRADE (turnkey): a KNOWN plaintext box that starts
            // advertising TLS is pinned IN PLACE — no re-pair. Resolve the pin
            // from the advertised fp (fetch cert over plaintext, verify
            // SHA-256(DER)==fp, derive the modulus); on success store
            // secure/tlsPort/fp/pinModulus so every request switches to the pinned
            // transport and the lock turns green. Skipped once secure; throttled so
            // a box that advertises TLS but won't verify isn't re-resolved each tick.
            if (probe.ok && probe.tls && !box.secure) {
              const now = Date.now();
              if (now - (upgradeAt.current.get(box.id) ?? 0) >= TLS_UPGRADE_COOLDOWN_MS) {
                upgradeAt.current.set(box.id, now);
                const addr = probe.ip && isValidLanIp(probe.ip) ? probe.ip : box.host;
                void resolveTlsPin(addr, box.port, probe.tls.tlsPort, probe.tls.fp)
                  .then((pin) => {
                    if (!mounted.current || !pin) return;
                    const cur = boxesRef.current.find((b) => b.id === box.id);
                    // Re-read: don't pin onto a box the user re-targeted mid-flight,
                    // and don't clobber a pin that landed by another path.
                    if (cur && !cur.secure && pairingKey(cur) === target) {
                      void updateBox(box.id, {
                        secure: true,
                        tlsPort: pin.tlsPort,
                        fp: pin.fp,
                        pinModulus: pin.pinModulus,
                      }, target);
                    }
                  })
                  .catch(() => {});
              }
            }
          })
          .finally(() => {
            inFlight.current.delete(target);
          });
      }
    };

    const start = () => {
      if (interval != null) return;
      tick(); // immediate probe on (re)start
      interval = setInterval(tick, intervalMs);
    };
    const stop = () => {
      if (interval != null) {
        clearInterval(interval);
        interval = null;
      }
    };

    const onAppState = (s: AppStateStatus) => {
      const nowActive = s === 'active';
      if (nowActive === appActive) return;
      appActive = nowActive;
      if (appActive) start();
      else stop();
    };

    const sub = AppState.addEventListener('change', onAppState);
    if (appActive) start();

    return () => {
      stop();
      sub.remove();
    };
  }, [active, intervalMs, timeoutMs, updateBox, targetsKey]);

  return Object.fromEntries(boxes.map((box) => [box.id, byTarget[pairingKey(box)] ?? 'unknown']));
}
