import { normalizeCustomPresets, normalizePadPreset, type PadPreset } from './padPresets';
import { Platform } from 'react-native';
import { isValidLanIp } from './lanIp';
import * as SecureStore from 'expo-secure-store';

import type { BoxCaps } from './api';

/**
 * Input style for the Pad tab:
 *  - gamepad:  full on-screen Xbox controller
 *  - swipe:    Apple-TV-style d-pad swipe surface
 *  - trackpad: relative mouse + scroll surface (protocol v2)
 *  - remote:   traditional TV-remote layout (D-pad/OK, TV keys, Steam/QAM)
 *  - menus:    Steam settings shortcuts, one swipe past the remote
 *
 * `menus` is CONDITIONAL: it only exists when the box actually reports Steam
 * menus (agent >= 2.9.31). Pad filters it out otherwise rather than offering a
 * mode that would open an empty panel.
 */
export type PadMode = 'gamepad' | 'swipe' | 'trackpad' | 'remote' | 'menus' | 'tvnav' | 'move' | 'note';

/**
 * A single paired box (Bazzite media center, Steam Deck, ...). The app manages
 * a fleet of these and switches the "active" one like the Apple TV remote's
 * device picker.
 */
export type Box = {
  id: string;
  name: string;
  host: string;
  port: number;
  token: string;
  padMode: PadMode;
  /** Optional landscape PAD extension, stored only on this saved box. */
  controlPreset?: PadPreset;
  customPresets?: PadPreset[];
  /**
   * Last IP this box was actually reached on (learned from /api/ping's "ip"
   * field or the pairing QR's &ip= param). Used as an automatic fallback when
   * the .local hostname stops resolving. e.g. SteamOS Game Mode's WiFi
   * power-save breaks mDNS while plain HTTP to the IP keeps working.
   */
  lastIp?: string;
  /**
   * Box MAC address, learned from /api/status while the box is reachable and
   * kept so the app can send a Wake-on-LAN magic packet after the box suspends
   * and the agent is no longer answering.
   */
  mac?: string;
  /**
   * Which volume the header controls drive: 'box' (the box's own OS volume via
   * media keys, the default) or 'tv' (the panel/CEC backend). Per box.
   */
  volumeTarget?: 'box' | 'tv';
  /**
   * Optional-feature summary this box last reported on /api/status (agent >=
   * 2.8.2), learned + persisted like `mac`. Lets the tab bar hide gaming tabs
   * (Pad/Launch) on a server box immediately on launch, before the first live
   * poll. Undefined until first learned / on older agents.
   */
  caps?: BoxCaps;
  /**
   * Unix ms the app last reached this box (learned from a successful status
   * poll while reachable, throttled). Persisted so the unreachable banner and
   * the Fleet tile can show a real "last seen" after an app restart or box
   * switch, instead of "never" — usePoll's in-memory lastSuccess survives
   * neither. See lib/lastSeen.ts.
   */
  lastSeen?: number;
  /** Last time this phone saw a findable Steam Controller in this host's list. */
  steamControllerSeen?: number;
  /**
   * TLS (on-wire encryption, agent >= P4). Set at pairing ONLY when the box
   * advertised a `tls_port` AND the cert fetched over plaintext matched the `fp`
   * from the pairing QR (see lib/boxTls.resolveTlsPin). When `secure`, box traffic
   * routes through the modulus-pinned transport (lib/boxTls / lib/boxWs) on
   * `tlsPort`; `pinModulus` is the RSA key the live cert must present. Plaintext is
   * never removed — an unset/false `secure` keeps today's http/ws behaviour.
   */
  secure?: boolean;
  tlsPort?: number;
  /** DER-cert SHA-256 from the QR — the integrity anchor kept for reference. */
  fp?: string;
  /** Normalized RSA modulus the pinned transport compares against at connect. */
  pinModulus?: string;
  /**
   * The agent's own version string, learned from /api/status's `agent_version`
   * and persisted like `mac`/`caps` (see hooks/useCapsSync). Lets a tab tell a
   * Windows box (suffix `-win`) from a Linux one WITHOUT its own status poll —
   * e.g. the Launch tab's "adding is off" hint names the platform's real enable
   * step. Undefined until first learned / on a box never reached this session.
   */
  version?: string;
};

/**
 * Back-compat single-connection view of the active box. Consumers (api.ts,
 * gamepad.ts, the tab screens) still speak this shape via useSettings().
 */
export type Settings = {
  host: string;
  port: number;
  token: string;
  padMode: PadMode;
  /** Cached fallback IP of the active box (see Box.lastIp). */
  lastIp?: string;
  /** Cached MAC of the active box for Wake-on-LAN (see Box.mac). */
  mac?: string;
  /** Volume target of the active box (see Box.volumeTarget). */
  volumeTarget?: 'box' | 'tv';
  /** Capability summary of the active box (see Box.caps). */
  caps?: BoxCaps;
  /** Unix ms the active box was last reached (see Box.lastSeen). */
  lastSeen?: number;
  /** TLS pin of the active box (see Box.secure/tlsPort/fp/pinModulus). */
  secure?: boolean;
  tlsPort?: number;
  fp?: string;
  pinModulus?: string;
  /** Agent version of the active box (see Box.version). */
  version?: string;
};

/** Safe placeholder used when no box is active (nothing paired yet). */
export const EMPTY_SETTINGS: Settings = {
  host: '',
  port: 8787,
  token: '',
  padMode: 'swipe',
};

/** Kept for back-compat with older imports. */
export const DEFAULT_SETTINGS: Settings = EMPTY_SETTINGS;

/** Default padMode for a newly paired box: the swipe remote is the headline UX. */
export const DEFAULT_PAD_MODE: PadMode = 'swipe';
export const DEFAULT_PORT = 8787;

/** Persisted fleet shape (v2). */
export type BoxesState = {
  boxes: Box[];
  activeBoxId: string | null;
};

const BOXES_KEY = 'couchpilot.boxes.v1';
/** Legacy single-settings key, migrated on first load. */
const LEGACY_KEY = 'rescue-remote.settings.v1';

/**
 * Persistence wrapper: expo-secure-store on native, localStorage on web.
 */
async function storageGet(key: string): Promise<string | null> {
  if (Platform.OS === 'web') {
    try {
      return typeof window !== 'undefined' && window.localStorage
        ? window.localStorage.getItem(key)
        : null;
    } catch {
      return null;
    }
  }
  return SecureStore.getItemAsync(key);
}

async function storageSet(key: string, value: string): Promise<void> {
  if (Platform.OS === 'web') {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(key, value);
      }
    } catch {
      // storage unavailable (private mode); state lives in memory only
    }
    return;
  }
  await SecureStore.setItemAsync(key, value);
}

// ---------- id generation ----------

/**
 * Monotonic counter for box ids. Seeded from existing ids on load so a fresh
 * process never collides with persisted ids. Avoids Math.random()/Date.now()
 * at module scope; ids only need to be unique within the list.
 */
let idCounter = 0;

function seedCounterFrom(boxes: Box[]): void {
  for (const b of boxes) {
    const m = /^box-(\d+)$/.exec(b.id);
    if (m) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n >= idCounter) idCounter = n + 1;
    }
  }
}

/** Stable, crypto-free unique id within the fleet. */
export function nextBoxId(): string {
  const id = `box-${idCounter}`;
  idCounter += 1;
  return id;
}

// ---------- normalization ----------

/**
 * Conservative validator for cached fallback IPs (Box.lastIp).
 *
 * Re-exported from lib/lanIp.ts rather than defined here: this module imports
 * react-native and expo-secure-store, so it cannot be loaded by the bare-Node
 * test runner, and this rule shipped untested long enough to grow a hole
 * (KI-033 — a leading-zero octet read as decimal by JS and octal by the OS).
 * The re-export keeps the existing importers working; lib/lanIp.ts holds the
 * rule and the reasoning, and lib/__tests__/lanIp.test.ts holds the corpus.
 */
export { isValidLanIp };

/** A canonical "aa:bb:cc:dd:ee:ff" MAC, or null. Accepts ':' or '-' separators
 * and lowercases the result. Rejects the all-zero address, which no NIC uses
 * and which would broadcast a useless magic packet. */
export function normalizeMac(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const m = v.trim().toLowerCase();
  if (!/^([0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/.test(m)) return null;
  const canon = m.replace(/-/g, ':');
  return canon === '00:00:00:00:00:00' ? null : canon;
}

function normalizeVolumeTarget(v: unknown): 'box' | 'tv' | undefined {
  return v === 'tv' ? 'tv' : v === 'box' ? 'box' : undefined;
}

function normalizePadMode(v: unknown): PadMode {
  if (v === 'gamepad') return 'gamepad';
  if (v === 'trackpad') return 'trackpad';
  if (v === 'remote') return 'remote';
  // A box persisted on 'menus' that later loses the capability is bounced back
  // by the Pad screen; accepting it here keeps the round-trip lossless.
  if (v === 'menus') return 'menus';
  // TV mode: swipe drives the POINTER in tile-sized jumps, for browser-based
  // streaming apps where arrow keys only scroll. Accepted here so a box saved
  // on it round-trips losslessly, same as 'menus'.
  if (v === 'tvnav') return 'tvnav';
  // Movement mode (Vampire-Survivors-likes): a real mode since 2.9.39, so a
  // box saved on it round-trips losslessly like the others.
  if (v === 'move') return 'move';
  return 'swipe';
}

/** Coerce a parsed value into a BoxCaps, or undefined unless all six flags are
 *  present as booleans (a partial/garbage blob is dropped, not half-trusted). */
function normalizeCaps(raw: unknown): BoxCaps | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const o = raw as Record<string, unknown>;
  const bool = (k: string): boolean | undefined =>
    typeof o[k] === 'boolean' ? (o[k] as boolean) : undefined;
  const gamepad = bool('gamepad');
  const steam = bool('steam');
  const media = bool('media');
  const tv = bool('tv');
  const screen = bool('screen');
  const power_schedule = bool('power_schedule');
  if (
    gamepad === undefined || steam === undefined || media === undefined ||
    tv === undefined || screen === undefined || power_schedule === undefined
  ) {
    return undefined;
  }
  // screensaver arrived later (agent 2.8.4): optional, so caps persisted from
  // a 2.8.2/2.8.3 box still round-trip. undefined = unknown -> the app probes.
  const screensaver = bool('screensaver');
  // couchmode/desktop are declared on BoxCaps but were being dropped here, so
  // they never survived a persist/reload and the app re-probed every launch.
  // Optional like screensaver: absent stays undefined = unknown, never false.
  const couchmode = bool('couchmode');
  // bigpicture arrived with agent 2.9.70 (the degraded couch tier) — same
  // optional-cap drop trap as every key around it: omit it here (or from
  // capsEqual) and the cap never persists, so the Watch/couch control
  // re-probes on every launch.
  const bigpicture = bool('bigpicture');
  const desktop = bool('desktop');
  // steamlink arrived with agent 2.9.23 and had the SAME drop bug — add it here
  // (and to capsEqual) or the "Stream from PC" cap never persists. Optional:
  // absent stays undefined = unknown, so the app probes.
  const steamlink = bool('steamlink');
  // session_default arrived with agent 2.9.58 (choose the boot session).
  // Optional like the rest: absent stays undefined = unknown, so the app
  // probes rather than assuming a box cannot do it.
  const session_default = bool('session_default');
  // gaming arrived with agent 2.9.25 — same optional-cap drop trap; add it here
  // AND to capsEqual or the cap never persists and the card re-probes on launch.
  const gaming = bool('gaming');
  // streamhost arrived with agent 2.9.26 — same optional-cap drop trap.
  const streamhost = bool('streamhost');
  // steammenus arrived with agent 2.9.31 — same optional-cap drop trap as every
  // key above it: omit it here and the cap never persists, so the app re-probes
  // /api/steam/menus on every launch.
  const steammenus = bool('steammenus');
  // boxbattery arrived with agent 2.9.40 — same optional-cap drop trap. A box
  // with no battery reports false, which is a real answer, not "unknown".
  const boxbattery = bool('boxbattery');
  // launchers arrived with the Windows agent 0.4.0-win (multi-launcher: Epic/
  // GOG/Xbox) — same optional-cap drop trap: omit it here (and from capsEqual)
  // and the cap never persists, so the Launch tab re-decides from `steam` every
  // launch. undefined stays undefined = "fall back to steam".
  const launchers = bool('launchers');
  const input_only = bool('input_only');
  // file_upload arrived with agent 2.9.54 — same optional-cap drop trap: omit it
  // here (and from capsEqual) and the cap never persists, so the "Send a file"
  // card re-probes every launch.
  const file_upload = bool('file_upload');
  // display_info arrived with agent 2.9.59 — same optional-cap drop trap: omit
  // it here (and from capsEqual) and the cap never persists, so the Console
  // "DISPLAY & AUDIO" card re-probes /api/display-info on every launch.
  const display_info = bool('display_info');
  // player arrived with agent 2.9.61 (the Couchside Player tile) — same
  // optional-cap drop trap as every key above it: omit it here (and from
  // capsEqual) and the cap never persists, so the Watch tab re-probes
  // /api/player on every launch.
  const player = bool('player');
  // steaminstall arrived with agent 2.9.73 (install a game you own but haven't
  // downloaded) — same optional-cap drop trap as every key above it: omit it here
  // (and from capsEqual) and the cap never persists, so the Launch "Not installed"
  // section re-probes /api/steam/installable on every launch.
  const steaminstall = bool('steaminstall');
  // utilities arrived with agent 2.9.74 (Setup → Utilities) — same optional-cap drop
  // trap: omit it here (and from capsEqual) and the cap never persists, so the
  // Utilities section re-probes on every launch.
  const utilities = bool('utilities');
  // screenstream = the opt-in remote-desktop module (fluid /ws/screen + tap-to-point).
  // Same optional-cap drop trap: omit it from the RETURN object below (or from
  // capsEqual) and the cap never persists, so the desktop view can never latch onto
  // the fluid stream and re-probes forever.
  const screenstream = bool('screenstream');
  // P4b: same module, its H.264/WebRTC tier. Same optional-cap drop trap — it MUST
  // appear in the RETURN object below or it never persists and the app re-probes.
  const screenstream_h264 = bool('screenstream_h264');
  // audioswitch = the audio output switcher (agent >= 2.9.80). Same optional-cap
  // drop trap: omit it from the RETURN object below (or from capsEqual) and the
  // cap never persists, so the AUDIO OUTPUT card re-probes /api/audio every launch.
  const audioswitch = bool('audioswitch');
  // ledcontrol = the front light-bar / status-LED control (agent >= 2.9.81). Same
  // optional-cap drop trap: omit it from the RETURN object below (or from
  // capsEqual) and the cap never persists, so the LIGHT card re-probes /api/leds
  // every launch.
  const ledcontrol = bool('ledcontrol');
  // openrgb = whole-system / addressable RGB via a local OpenRGB server (agent >=
  // 2.9.84). Same optional-cap drop trap: omit it from the RETURN object below (or
  // from capsEqual) and the cap never persists, so the OpenRGB card re-probes
  // /api/openrgb every launch.
  const openrgb = bool('openrgb');
  // wlclipboard = read the box clipboard back to the phone (agent >= 2.9.109).
  // Same optional-cap drop trap: omit it from the RETURN object below (or from
  // capsEqual) and the cap never persists, so "Paste from box" re-probes
  // /api/clipboard every launch.
  const wlclipboard = bool('wlclipboard');
  // medialaunch = launch native media apps via curated .desktop (agent >= 2.9.110).
  // Same optional-cap drop trap: omit it from the RETURN object below (or from
  // capsEqual) and the cap never persists, so the "Apps on the box" grid
  // re-probes /api/player/media every launch.
  const medialaunch = bool('medialaunch');
  // usbwake = arm a USB device as a wake source (agent >= 2.9.111). Same
  // optional-cap drop trap: omit it from the RETURN object below (or from
  // capsEqual) and the cap never persists, so the wake-devices control re-probes
  // every launch.
  const usbwake = bool('usbwake');
  const controller_menu = bool('controller_menu');
  return {
    gamepad, steam, media, tv, screen, power_schedule,
    screensaver, couchmode, bigpicture, desktop, steamlink, gaming, streamhost,
    steammenus,
    boxbattery, launchers, input_only, file_upload, session_default, display_info, player,
    steaminstall, utilities, screenstream, screenstream_h264, audioswitch,
    ledcontrol, openrgb, wlclipboard, medialaunch, usbwake, controller_menu,
  };
}

/** Coerce an arbitrary parsed value into a valid Box, or null if unusable. */
function normalizeBox(raw: unknown): Box | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const host = typeof o.host === 'string' ? o.host : '';
  if (!host) return null;
  const port =
    typeof o.port === 'number' && Number.isFinite(o.port) ? o.port : DEFAULT_PORT;
  const token = typeof o.token === 'string' ? o.token : '';
  const id = typeof o.id === 'string' && o.id ? o.id : nextBoxId();
  const name =
    typeof o.name === 'string' && o.name.trim() ? o.name.trim() : host;
  const lastIp =
    typeof o.lastIp === 'string' && isValidLanIp(o.lastIp) ? o.lastIp : undefined;
  const mac = normalizeMac(o.mac) ?? undefined;
  const volumeTarget = normalizeVolumeTarget(o.volumeTarget);
  const caps = normalizeCaps(o.caps);
  const lastSeen =
    typeof o.lastSeen === 'number' && Number.isFinite(o.lastSeen) && o.lastSeen > 0
      ? o.lastSeen
      : undefined;
  // TLS pin fields. `secure` is honoured ONLY with a valid tlsPort AND pinModulus
  // (a secure box that can't be reached/verified would be a dead box), so a
  // corrupt/partial persist degrades to plaintext rather than a stuck connection.
  const tlsPort =
    typeof o.tlsPort === 'number' && Number.isInteger(o.tlsPort) && o.tlsPort >= 1 && o.tlsPort <= 65535
      ? o.tlsPort
      : undefined;
  const fp = typeof o.fp === 'string' && /^[0-9a-f]{64}$/i.test(o.fp) ? o.fp.toLowerCase() : undefined;
  const pinModulus =
    typeof o.pinModulus === 'string' && /^[0-9a-f]+$/i.test(o.pinModulus) && o.pinModulus.length >= 64
      ? o.pinModulus.toLowerCase()
      : undefined;
  const secure = o.secure === true && tlsPort !== undefined && !!pinModulus ? true : undefined;
  // Service version (learned from /api/status.agent_version). Keep ANY non-empty
  // string verbatim — useCapsSync compares the raw agent_version against this, so
  // trimming or reformatting here would make the two disagree and bring back the
  // once-per-launch write (and new `settings` object) this field exists to avoid.
  // Reject-don't-sanitise, like the fields above: a non-string / empty value is
  // dropped to undefined ("not learned"), never coerced.
  const version = typeof o.version === 'string' && o.version ? o.version : undefined;
  return {
    id, name, host, port, token, padMode: normalizePadMode(o.padMode),
    controlPreset: normalizePadPreset(o.controlPreset),
    customPresets: normalizeCustomPresets(o.customPresets),
    lastIp, mac, volumeTarget, caps, lastSeen,
    ...(typeof o.steamControllerSeen === 'number' && Number.isSafeInteger(o.steamControllerSeen)
      && o.steamControllerSeen > 0 && o.steamControllerSeen <= Date.now()
      ? { steamControllerSeen: o.steamControllerSeen } : {}),
    secure, tlsPort, fp, pinModulus, version,
  };
}

// ---------- load / save ----------

const EMPTY_STATE: BoxesState = { boxes: [], activeBoxId: null };

/**
 * Load the fleet. Migrates a legacy single-settings user into one active box.
 * Never throws: malformed storage falls back to an empty fleet.
 */
export async function loadBoxes(): Promise<BoxesState> {
  // Preferred: the v2 fleet key.
  try {
    const raw = await storageGet(BOXES_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === 'object') {
        const o = parsed as Record<string, unknown>;
        const boxesRaw = Array.isArray(o.boxes) ? o.boxes : [];
        const boxes: Box[] = [];
        for (const b of boxesRaw) {
          const nb = normalizeBox(b);
          if (nb) boxes.push(nb);
        }
        seedCounterFrom(boxes);
        // An explicit null leaves Basic free to pair a replacement even when
        // other trial-era boxes are still saved. Repair missing or stale IDs.
        const activeBoxId = o.activeBoxId === null ? null
          : boxes.find(box => box.id === o.activeBoxId)?.id ?? boxes[0]?.id ?? null;
        return { boxes, activeBoxId };
      }
    }
  } catch {
    // fall through to migration / empty
  }

  // Migration: wrap a legacy single-settings blob into one box.
  try {
    const legacy = await storageGet(LEGACY_KEY);
    if (legacy) {
      const parsed = JSON.parse(legacy) as Record<string, unknown>;
      const host = typeof parsed.host === 'string' ? parsed.host : '';
      if (host) {
        const box: Box = {
          id: nextBoxId(),
          name: host || 'My box',
          host,
          port:
            typeof parsed.port === 'number' && Number.isFinite(parsed.port)
              ? parsed.port
              : DEFAULT_PORT,
          token: typeof parsed.token === 'string' ? parsed.token : '',
          // Preserve the migrated user's saved padMode (default gamepad legacy).
          padMode: parsed.padMode === 'swipe' ? 'swipe' : 'gamepad',
        };
        const state: BoxesState = { boxes: [box], activeBoxId: box.id };
        // Persist under the new key so migration runs once.
        await saveBoxes(state).catch(() => {});
        return state;
      }
    }
  } catch {
    // malformed legacy blob; fall through to empty
  }

  return { boxes: [], activeBoxId: null };
}

export async function saveBoxes(state: BoxesState): Promise<void> {
  await storageSet(BOXES_KEY, JSON.stringify(state));
}

// The back-compat pair activeSettings()/loadSettings() lived here until
// 2026-08-16. Both were dead: loadSettings had no callers anywhere (app,
// components, hooks or tests) and was activeSettings's only caller.
//
// Worth deleting rather than leaving inert. activeSettings was a SECOND
// hand-maintained Box -> Settings projection, duplicating the one in
// SettingsContext (see the note at its useMemo), and the two had already
// drifted once: fields added to Box reached only one copy, which silently
// stopped the pinned TLS transport engaging. A projection nothing calls is a
// standing invitation to fix the wrong copy.

const _EMPTY = EMPTY_STATE;
export { _EMPTY as EMPTY_BOXES_STATE };
