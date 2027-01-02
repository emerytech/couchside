/**
 * Typed client for the Couchside agent API (contract v1).
 * Base URL: http://<host>:<port>  (default port 8787)
 */
import { Buffer } from 'buffer';
import type { SteamThemesState, SteamThemeSettings } from './steamThemes';
import { isPinMismatchError, isPinnedTimeoutError, pinnedRequest, type PinnedResponse } from './boxTransport.ts';
import { raceIpFirst, ttlMemo } from './boxRoute.ts';
import { connIsPinned } from './boxConn';
import { controllerBody, type ControllerAction } from './controllerOrder';
import type { ControllerCommand } from './virtualController';
import { portalRequest, type PortalCommand } from './portalAddon';
import { headlessRequest, type SetupCommand, type RequestGrant } from './portalHeadless';
import type { PanelCommand, PanelReply, PanelStatus } from './couchsidePlugin';
import { isDeclaredTooLarge, isUsableBodySize } from './responseCap';
import { ensureImageTicket, getImageTicket, mintUploadTicket } from './ticket.ts';
import { sendFile, parseUploadResult, type UploadResult } from './fileUpload.ts';
import type { InstallHealth } from './installHealth.ts';
import { Settings } from './settings';

/** The subset of Settings the API client actually needs. */
export type ConnSettings = Pick<
  Settings,
  'host' | 'port' | 'token' | 'lastIp' | 'secure' | 'tlsPort' | 'pinModulus'
>;

/**
 * A remote image source (uri + optional request headers). Structurally a subset
 * of React Native's ImageURISource, so it drops straight into <Image source>.
 */
export type ImageSource = { uri: string; headers?: Record<string, string> };

// ---------- Contract types ----------

export type Ping = {
  ok: boolean;
  app: string;
  version: string;
  /** The LAN IP the agent was reached on (agent >= 2.3); cached as Box.lastIp. */
  ip?: string | null;
  /** The agent's short hostname (agent >= 2.3); used to verify fallback identity. */
  host?: string | null;
  /** HTTPS listener port, present only while the agent is serving TLS
   *  (agent >= 2.9.88). Its ABSENCE on a box we hold a TLS pin for is the
   *  tell that the box fell back to plaintext. */
  tls_port?: number;
  /** Current certificate fingerprint. Only a pinned response can refresh a shared code. */
  tls_fp?: string;
  /** Present (and false) only when the box's config.json failed to load
   *  (agent >= 2.9.108) — the one state that also turns its HTTPS off. */
  config_ok?: boolean;
};

/** Agent families this app will talk to (current + prior product names). */
const AGENT_APPS = /^(couchside|couchpilot|rescue)-agent$/;

/**
 * Does this ping body identify OUR box? Requires the agent family, and (when
 * both sides know a hostname (box.host is an mDNS name and the agent reports
 * host, >= 2.3)) a hostname match. Guards the cached-IP fallback: a DHCP
 * lease that wandered to a different machine must never receive this box's
 * bearer token or count as "reachable".
 */
export function pingMatchesBox(body: unknown, expectedHost: string): boolean {
  if (!body || typeof body !== 'object') return false;
  const p = body as Record<string, unknown>;
  if (p.ok !== true || typeof p.app !== 'string' || !AGENT_APPS.test(p.app)) return false;
  const expected = expectedHost.toLowerCase().replace(/\.local\.?$/, '');
  if (expected !== expectedHost.toLowerCase() && typeof p.host === 'string' && p.host) {
    return p.host.toLowerCase() === expected;
  }
  return true;
}

export type DiskInfo = {
  mount: string;
  total_gb: number;
  used_gb: number;
  free_gb: number;
  pct: number;
};

/**
 * Primary-interface facts the agent reports (>= 2.6) for the app's power path:
 * the box's MAC (for a Wake-on-LAN magic packet), whether the link is wired
 * (WoL rarely works over WiFi), and whether magic-packet wake is armed. Any
 * field is null when the agent could not read it.
 */
export type NetInfo = {
  iface: string | null;
  mac: string | null;
  wired: boolean | null;
  wol_armed: boolean | null;
};

/**
 * Optional-feature summary a box reports on /api/status (agent >= 2.8.2). Lets
 * the app hide UI a box can't back — and skip the per-feature probe requests it
 * otherwise fires on connect (GET /api/tv, /api/media, /api/screen, ...) — from
 * the status poll it already makes, instead of N separate probe-and-appear
 * round-trips. A hint, not authority: a live op still confirms (e.g. gamepad
 * true but the controller node's perms broke). Absent on older agents — when
 * `caps` is undefined the app falls back to probing each feature individually.
 */
export type BoxCaps = {
  /** Virtual game controller (/dev/uinput on Linux, ViGEmBus on Windows). Gates the Pad tab. */
  gamepad: boolean;
  /** A Steam install is present. Gates the Launch tab: games, launch, downloads, cover art. */
  steam: boolean;
  /** Now-playing / transport (MPRIS on Linux, SMTC on Windows). Gates the media card. */
  media: boolean;
  /** A TV / volume backend (RS-232 panel, HDMI-CEC, or box soft-volume). Gates the TV strip. */
  tv: boolean;
  /** A screen-capture path for the live preview. Gates the preview card. */
  screen: boolean;
  /** Scheduled wake can be armed (RTC alarm on Linux, waitable timer on Windows). Gates the sleep/wake rows. */
  power_schedule: boolean;
  /**
   * Aerial screensaver (Steam-shortcut launched, Linux/gamescope boxes only).
   * Optional: absent on agents < 2.8.4, so undefined must read as "unknown,
   * probe" — only an explicit false skips the probe.
   */
  screensaver?: boolean;
  /**
   * Couch Mode: desktop->TV Game Mode handoff (SteamOS/Bazzite desktop with a
   * TV wired in, 2+ outputs). Optional: absent on agents < 2.9, so undefined
   * reads as "unknown, probe"; only an explicit false skips the probe.
   */
  couchmode?: boolean;
  /**
   * Couch Mode's DEGRADED tier (agent >= 2.9.70): this box has Steam but no
   * gamescope session, so the couch button opens Big Picture in the running
   * desktop instead of switching sessions. EXCLUSIVE with `couchmode` — the
   * agent never sets both, so the UI never has to choose.
   */
  bigpicture?: boolean;
  /**
   * Desktop nav: a SteamOS/Bazzite box currently in the Plasma DESKTOP session.
   * Gates the RemoteView desktop cluster (Start menu, pointer/trackpad, overview)
   * — session-aware, so it flips off once the box is in Game Mode. Optional:
   * absent on agents < 2.9, so undefined reads as "not a desktop box here".
   */
  desktop?: boolean;
  /**
   * Steam Remote Play (in-home streaming): the box has streamed from at least
   * one host, so there are games to offer. Gates the Launch tab's "Stream from
   * PC" section. Optional: absent on agents < 2.9.23, so undefined reads as
   * "unknown, probe" — only an explicit false skips the probe.
   */
  steamlink?: boolean;
  /**
   * Steam settings deep links (agent >= 2.9.31). Every slug the box offers was
   * confirmed on hardware — an unknown slug is NOT an error in Steam, it just
   * opens the default page, so the agent ships an allowlist rather than guesses.
   */
  steammenus?: boolean;
  /**
   * The BOX's own battery (agent >= 2.9.40) — a handheld or laptop, not a
   * controller. Linux-only: it reads /sys/class/power_supply.
   * Optional, so undefined reads as "unknown, probe" and only an explicit false
   * means "this machine runs on mains".
   */
  boxbattery?: boolean;
  /**
   * Gaming card: this box has Steam, so a "what's running now" card (GPU/game/
   * output/controllers/session) is worth showing. Gates the Console-tab card.
   * Optional: absent on agents < 2.9.25, so undefined reads as "unknown, probe"
   * — only an explicit false skips the probe.
   */
  gaming?: boolean;
  /**
   * Stream host (Steam Remote Play served BY this box). Gates the Console-tab
   * "Streaming to" card. Distinct from `steamlink`, which is the CLIENT
   * direction ("Stream from PC"). Optional: absent on agents < 2.9.26, so
   * undefined reads as "unknown, probe" — only an explicit false skips it.
   */
  streamhost?: boolean;
  /**
   * Any game launcher the box can drive — Steam, Epic, GOG Galaxy, or a custom
   * launcher (Windows agent >= 0.4.0-win). Gates the Launch tab in place of
   * `steam` alone, so an Epic/GOG/Game Pass box shows its games too. Optional:
   * absent on older agents and every Linux agent, so undefined falls back to
   * `steam` for the tab decision — never hides on a guess.
   */
  launchers?: boolean;
  /** Windows can accept mouse and keyboard sessions independently of ViGEm. */
  input_only?: boolean;
  /**
   * Phone->box file drop (POST /api/upload, agent >= 2.9.54). Gates the
   * Console-tab "Send a file to your box" card. Optional: absent on older
   * agents, so undefined reads as "unknown, probe" — only an explicit false
   * (drop dir not writable) hides the card.
   */
  file_upload?: boolean;
  /** Box can set which session it BOOTS into (agent >= 2.9.58). Four backends —
   *  steamosctl, or a conf-dir drop-in for sddm or plasmalogin, or greetd; see
   *  the `backend` union on SessionDefault below, which this comment used to
   *  contradict. Absent when none is usable, so the setting never appears on a
   *  box that cannot honour it. */
  session_default?: boolean;
  /**
   * Display + audio readout (agent >= 2.9.59): mode, panel identity, HDR/VRR,
   * default sink and source. Gates the Console-tab "DISPLAY & AUDIO" card.
   * Linux-only — every source behind it is DRM sysfs, a Wayland compositor, or
   * WirePlumber. Optional: absent on older agents and on Windows, so undefined
   * reads as "unknown, probe" and only an explicit false skips the request.
   */
  display_info?: boolean;
  /**
   * Couchside Player (agent >= 2.9.61): the streaming-service tile is deployed
   * AND the box has a Widevine-capable browser. Gates the Watch tab. False is a
   * real answer here, not a gap — a box with no Chrome reports false rather
   * than offering a control that would open a black window. Optional: absent on
   * older agents and on Windows, so undefined reads as "unknown, probe".
   */
  player?: boolean;
  /**
   * Install a game you OWN but have not downloaded (agent >= 2.9.73): the box can
   * enumerate the owned-but-uninstalled library from Steam's local art cache and
   * fire steam://install for one. Gates the Launch tab's "Not installed" section.
   * Linux-only — it reads appcache/librarycache off the Steam root. Optional:
   * absent on older agents and on Windows, so undefined reads as "unknown, probe"
   * and only an explicit false skips the request.
   */
  steaminstall?: boolean;
  /**
   * Setup → Utilities endpoint present (agent >= 2.9.74): one-click hardware/setup
   * helpers (flash an OpenPuck receiver, enable HDMI-CEC, …). Linux-only. The app
   * ALSO gates the section behind an opt-in pref, so a firmware-flashing surface is
   * never shown unless the user turns it on. Optional: undefined reads as "unknown,
   * probe"; only explicit false skips it.
   */
  utilities?: boolean;
  /**
   * Opt-in remote-desktop module present (agent + the couchside-portal helper on
   * its socket): the fullscreen desktop view uses the FLUID /ws/screen MJPEG
   * stream + tap-to-point (absolute pointer via xdg-desktop-portal) instead of the
   * still-frame poller + relative mouse. Linux/Wayland-desktop only, opt-in deps +
   * a per-session consent on the box. Optional: absent on agents without the module
   * and on Windows, so undefined reads as "unknown, probe"; only explicit false
   * skips the fluid path (the app then uses the P1 poller).
   */
  screenstream?: boolean;
  /**
   * P4b: the box has a VA H.264 encoder, so it can serve the /ws/h264 Annex-B
   * stream the app decodes with WebCodecs (VideoDecoder -> canvas in a WebView) —
   * 30–60fps hardware-decoded instead of MJPEG-over-<Image>. Linux/Wayland-desktop
   * only, opt-in. Optional + additive: absent on agents without it and on Windows,
   * so undefined reads as "unknown"; the app uses the H.264 tier when this is true
   * AND the WebView can decode, else it falls back to screenstream (MJPEG). (This
   * cap no longer implies libnice/webrtcbin — the WebCodecs path needs no WebRTC.)
   */
  screenstream_h264?: boolean;
  /**
   * Audio output switcher (agent >= 2.9.80): the box can enumerate its audio
   * sinks and set the default from the phone (TV/HDMI ↔ Bluetooth ↔ analog).
   * Linux-only — it drives pactl. Gates the Console-tab "AUDIO OUTPUT" card.
   * Optional: absent on older agents and on Windows, so undefined reads as
   * "unknown, probe" — only an explicit false (no pactl) hides the card.
   */
  audioswitch?: boolean;
  /**
   * Front light-bar / status-LED control (agent >= 2.9.81): the box can set an
   * RGB or mono LED's colour + brightness from the phone (via /sys/class/leds).
   * Linux-only. Gates the Console-tab "LIGHT" card. Optional: absent on older
   * agents and on Windows, so undefined reads as "unknown, probe" — and an
   * explicit false (no controllable/writable LED) hides the card. NOTE: on a
   * stock box the sysfs files are root-owned, so this is false until an
   * install-time udev grant makes an LED writable.
   */
  ledcontrol?: boolean;
  /**
   * Whole-system / addressable RGB via a local OpenRGB SDK server (agent >=
   * 2.9.84, cap `openrgb`). undefined = unknown/probe (older agent, Windows);
   * false = no OpenRGB server on the box. Gates the OpenRGB card + the real
   * multi-zone scanner.
   */
  openrgb?: boolean;
  /**
   * Box clipboard READ — "Paste from box" (agent >= 2.9.109, cap `wlclipboard`,
   * Linux/Wayland only). undefined = unknown/probe (older agent, Windows);
   * false = no wl-paste, or a Game Mode / multi-seat session where the clipboard
   * isn't reachable. Gates the "Paste from box" control on the note pad.
   */
  wlclipboard?: boolean;
  /**
   * Launch natively-installed media apps (Kodi/Plex/Jellyfin/Moonlight/VLC/
   * Spotify) from the phone (agent >= 2.9.110, cap `medialaunch`, Linux only).
   * undefined = unknown/probe (older agent, Windows); false = the box has none
   * of the curated apps. Gates the "Apps on the box" grid in Watch, independent
   * of the Couchside Player tile (cap `player`).
   */
  medialaunch?: boolean;
  /**
   * Arm a USB device as a wake source from the phone (agent >= 2.9.111, cap
   * `usbwake`, Linux only). undefined = unknown/probe (older agent, Windows);
   * false = no wake sources, or no helper new enough to arm them. Gates the
   * "Wake devices" control in the power menu.
   */
  usbwake?: boolean;
  /** Only agents shipping the paired controller service advertise this. */
  controller_menu?: boolean;
};

/** One Setup → Utilities helper + its live state, from GET /api/utilities.
 *  `state` is per-utility (openpuck: 'board_ready' | 'puck_present' | 'no_board';
 *  cec: 'enabled' | 'needs_enable' | 'no_adapter'). */
export type Utility = { id: string; state: string; label: string; description: string; serial_guard?: boolean };

/** GET /api/utilities/openpuck/latest — the OpenPuck fork's newest release vs the
 *  build the box pins, for the opt-in "check for newer firmware" control. Read-only;
 *  `available: false` means the box couldn't reach GitHub (an `error` string says
 *  why). `is_newer` gates whether the app offers a newer flash. */
export type OpenpuckLatest = {
  available: boolean;
  pinned_tag: string;
  tag?: string | null;
  name?: string | null;
  size?: number | null;
  is_newer?: boolean;
  error?: string;
};

// ---------- Decky manager (agent >= 2.9.105, docs/memory/project_decky-manager.md) ----------

/**
 * Loader state, in the agent's precedence order (spec §7). The union is OPEN
 * (`| string`): a newer agent may add a state, and an unknown one must still
 * render its raw name rather than crash a switch — the UtilitiesSection
 * `present()` fallback has always done exactly that for unknown utilities.
 */
export type DeckyLoaderState =
  | 'not_installed'
  | 'installing'
  | 'uninstalling'
  /** Installed but `plugin_loader` is inactive — the KI-004 shape. Never auto-restarted. */
  | 'installed_stopped'
  /** Something listens on 1337 but not as root — the agent refuses to talk to it. */
  | 'running_untrusted'
  /** Active, root, but /auth/token is silent. Repair is the fix. */
  | 'running_unreachable'
  /** Loader fine, Steam not running — neutral copy, nothing to do. */
  | 'running_no_steam'
  /** Steam running, no .cef-enable-remote-debugging flag — Repair writes it. */
  | 'installed_cef_flag_missing'
  /** Flag newer than Steam's process start: Steam must restart to show the menu. */
  | 'installed_steam_needs_restart'
  | 'running'
  | (string & {});

/** One loader op (install/repair or uninstall) as correlated to THIS request by
 *  the agent (spec §4.5): a result older than the request is never shown as its
 *  outcome, so `starting` is what you see until a fresh result or the lock appears. */
export type DeckyLoaderOp = {
  state: 'starting' | 'running' | 'done' | 'failed' | 'refused' | 'interrupted' | 'did_not_start';
  mode: 'install' | 'uninstall' | null;
  ok: boolean | null;
  /** The release tag the wrapper resolved (e.g. "v3.2.8"), once known. */
  tag: string | null;
  /** Unix seconds the result was written; null while starting/running. */
  at: number | null;
  detail?: string | null;
};

/** GET /api/decky/loader. 404 = no Steam root / non-Linux / old agent → the whole
 *  Decky surface (card, screen, utilities row) hides. Every field is add-only. */
export type DeckyLoader = {
  state: DeckyLoaderState;
  installed: boolean;
  active: boolean;
  api_reachable: boolean;
  loader_is_root: boolean;
  steam_running: boolean;
  /** Steam's SharedJSContext tab answers on :8080 — the Decky menu is live on the TV. */
  steam_ui_up: boolean;
  cef_flag_present: boolean;
  /** From services/.loader.version — "as recorded" by the installer, not the live binary. */
  version: string | null;
  /** Decky's own update channel from loader.json `branch`: 0 stable, 1 prerelease, 2 testing. */
  channel: 0 | 1 | 2 | null;
  /** The box opt-in marker (`couchside allow-decky on`) is present. */
  allowed: boolean;
  /** The root wrapper + oneshot unit template are installed (install.sh ran with them). */
  installer_ready: boolean;
  /** A privilege path exists: helper verb present, or the sudoers grant. */
  elevated: boolean;
  helper: 'present' | 'outdated' | 'absent' | 'unreachable';
  installed_by: 'install.sh' | 'plugin' | 'unknown';
  /** Whether the Couchside plugin folder exists under ~/homebrew/plugins. */
  panel: 'installed' | 'missing';
  /** Set when the loader stopped ITSELF (<60 s ago, Result=success) — a Steam crash loop. */
  stopped_reason: 'self_stop_recent' | null;
  loader_update: {
    current: string | null;
    remote: string | null;
    updatable: boolean;
    checked_at: number;
  } | null;
  op: DeckyLoaderOp | null;
  /** The injected Actions-tab entry to start a stopped loader, when it exists. */
  restart_action: 'restart-decky' | null;
  /** Live unit byte-equal to the pinned copy; false = Decky's updater rewrote it. */
  unit_pinned: boolean | null;
};

/** One installed plugin, listed from the filesystem (never a WS poll — spec §8). */
export type DeckyPlugin = {
  name: string;
  folder: string;
  version: string | null;
  author: string;
  /** plugin.json flags contains "root": the backend runs as root. */
  root: boolean;
  /** null when loader.json was unparsable this poll (`flags_available:false`). */
  disabled: boolean | null;
  hidden: boolean | null;
  frozen: boolean | null;
  /** null until the /proc fixture lands (KI-072); a bool only when `running_probe === "proc"`. */
  running: boolean | null;
  /** Protected from generic plugin operations. The Couchside panel has a separate signed updater. */
  protected: boolean;
  /** Store has a strictly newer semver; null when unknown or the store cache is cold. */
  update: { version: string; hash: string } | null;
};

export type DeckyPluginsList = {
  /** false when the loader is not installed (a 200, like /api/session/default). */
  available: boolean;
  source: 'fs';
  flags_available: boolean;
  running_probe: 'proc' | 'unknown';
  plugins: DeckyPlugin[];
  updates: number | null;
  store_checked_at: number | null;
  unreadable: number;
  job: DeckyJob | null;
};

/** How the agent classifies a store install against what is on disk (spec §10):
 *  Decky's own INSTALL(0)/REINSTALL(1)/UPDATE(2)/DOWNGRADE(3), presented honestly. */
export type DeckyInstallType = 'install' | 'update' | 'reinstall' | 'downgrade';

export type DeckyStoreEntry = {
  id: number;
  name: string;
  author: string;
  description: string;
  tags: string[];
  downloads: number;
  updated: string;
  /** Icon is cached/proxied on the box; the app never contacts the CDN. */
  has_icon: boolean;
  installed_version: string | null;
  update_available: boolean;
  install_type: DeckyInstallType | null;
  /** versions[0] is what an install uses; its hash is what Decky sha256-checks. */
  versions: { name: string; hash: string; created: string }[];
  /**
   * Not in the upstream store schema (plugin.json flags live inside the zip), so
   * an agent cannot know it before install. Declared optional so a future agent
   * that learns it (e.g. from an installed copy) lights the root warning.
   */
  root?: boolean;
};

export type DeckyStore = {
  /** Optional diagnostics from newer agents; older agents omit these fields. */
  error?: string | null;
  error_code?: 'loader_update_required' | null;
  available: boolean;
  /** A background fetch is running on the box — re-poll, never fetch on demand. */
  fetching: boolean;
  count?: number;
  fetched_at?: number | null;
  /** The last fetch failed; this is the previous copy. */
  stale?: boolean;
  plugins?: DeckyStoreEntry[];
};

/**
 * Extra fields on POST /api/utilities/decky/run's ActionResult. `started:true`
 * is confirmed by the agent (lock held or unit activating), never inferred from
 * `systemctl start`'s exit code — a condition-skipped unit also exits 0. Every
 * `ok:false` reason is a flag the UI maps to copy; `error` is the human string
 * an OLD app (no `?op=`) shows verbatim.
 */
export type DeckyRunResult = {
  started?: boolean;
  via?: 'helper' | 'sudo';
  log?: string;
  needs_installer?: boolean;
  needs_optin?: boolean;
  helper_outdated?: boolean;
  helper_unreachable?: boolean;
  retry?: boolean;
  busy?: boolean;
  what?: 'loader_op' | 'plugin_job' | string;
  did_not_start?: boolean;
  detail?: string;
  error?: string;
};

// No 'retry' outcome: the agent signals a retriable soft-failure as
// outcome:'failed' with the `retry` flag set (see DeckyJob.retry).
export type DeckyJobOutcome = 'done' | 'failed' | 'unknown' | 'interrupted';

/** GET /api/decky/jobs — read from the disk record, so an agent restart never
 *  turns a running job into null. */
export type DeckyJob = {
  kind: 'install' | 'update' | 'uninstall' | 'reload';
  name: string;
  version: string | null;
  store_id: number | null;
  phase: string;
  started_at: number;
  done: boolean;
  ok: boolean | null;
  outcome: DeckyJobOutcome | null;
  error: string | null;
  /** Always false by design: the agent never restarts the loader inside a job. */
  restarted_loader: boolean;
  log: string[];
  /** A failed UPDATE whose old copy Decky already removed: offer one-tap Reinstall. */
  reinstall_id?: number | null;
  /** Uninstall: folder gone; reload: null (queued). */
  verified?: boolean | null;
  steam_ui_up?: boolean;
  /** A soft failure the phone should offer to retry — a prompt timeout (the
   *  confirm may be on the TV) or a socket that never reached Decky. The agent
   *  signals it as `outcome:'failed', retry:true`, NOT a distinct outcome. */
  retry?: boolean;
};

/** One owned-but-uninstalled entry from GET /api/steam/installable. name/type are
 *  present when the agent (>= 2.9.76) parsed them offline from appinfo.vdf; type
 *  is lowercased ('game' | 'dlc' | 'tool' | …) and drives the app's game filter. */
export type InstallableGame = { appid: number; name?: string; type?: string };

/**
 * Couchside Player state, from GET /api/player.
 *
 * `services` and `service_urls` both come from the TILE on the box, never from
 * a table in this app. That is deliberate: the tile is what enforces the
 * allowlist, so a copy here would be the copy furthest from enforcement and the
 * first to drift. `service_urls` exists so a pasted or shared link can be split
 * into (service, path) using the box's own hosts.
 */
export type PlayerCatalog = {
  id: string;
  name: string;
  type: 'movie';
  metas: { id: string; type: 'movie'; name: string; description: string; credit: string; license: string }[];
};

export type PlayerState = {
  /** Optional: old boxes simply omit the sample catalog. */
  catalog?: PlayerCatalog;
  catalog_video?: PlayerCatalog["metas"][number] | null;
  available: boolean;
  running: boolean;
  /** Service id the tile is pointed at ('' before anything has been opened). */
  service: string;
  /** Deep-link path, '' when the service was opened at its home page. */
  path: string;
  services: string[];
  /** {service id -> home URL}. Absent on the first agents that shipped `player`. */
  service_urls?: Record<string, string>;
  /**
   * Live <video> state, read over CDP. Null when nothing is playing or the
   * browser can't be reached — degrade closed, so the transport hides rather
   * than showing a dead scrubber. MPRIS is NOT the source here: measured, it
   * reports zero players while a streaming site is open but idle.
   */
  playback?: PlayerPlayback | null;
  /** Skip offsets this box allows. The app offers these, never its own. */
  seek_secs?: number[];
  /**
   * Services with a VERIFIED search URL — a subset of `services`. Searching
   * opens that service's own results page on the box, so nobody types a title
   * on a TV. Absent on agents before search shipped.
   */
  searchable?: string[];
  /** Query the tile is currently showing results for, '' otherwise. */
  query?: string;
  /**
   * True only when the box owner opted into the free-URL tier
   * (config.json player.custom_url). Absent/false on every box that has not —
   * so the app offers "open any web page" only where the box allows it.
   */
  open_url?: boolean;
  /**
   * Spatial focus steps this agent accepts (e.g. ['navdown','navup'], agent
   * >= 2.9.95). Absent on older boxes, where the d-pad's up/down falls back to
   * plain arrow keys — which only scroll on the streaming sites, so the fallback
   * cannot move between rows. Feature-detect; never assume.
   */
  nav_ops?: string[];
  /** OK/Back the box delivers as trusted CDP keys (focus-independent, agent
   *  >= 2.9.96). Absent on older boxes -> the d-pad falls back to uinput. */
  key_ops?: string[];
  /** Effective TV zoom ('2') and the frozen set the box accepts (agent >=
   *  2.9.95). Absent on older boxes — hide the zoom control there. */
  ui_scale?: string;
  ui_scales?: string[];
  /**
   * {service -> extra hosts it is reachable on}, for LINK MATCHING only.
   * Measured: play.max.com redirects to play.hbomax.com and shared Max links
   * use the latter, so matching only the canonical host rejected the one
   * service whose deep-link pattern is verified. Never used to decide what may
   * be opened — the box still re-validates.
   */
  service_hosts?: Record<string, string[]>;
};

/** A natively-installed media app the box can launch (GET /api/player/media,
    cap `medialaunch`). `actions` are optional TV/fullscreen variants (e.g. Kodi
    exposes an "Open in fullscreen"). The box never sends the launch command —
    only ids and names; the launch is by id (see api.launchMediaApp). */
export type MediaApp = {
  id: string;
  name: string;
  actions: { id: string; name: string }[];
};

/** GET /api/player/media: the native media apps the box can launch.
    `available: false` = no curated app on this box (the grid hides). */
export type MediaAppsState = {
  available: boolean;
  apps: MediaApp[];
};

/** A USB device that can be a wake source (GET /api/usb-wake, cap `usbwake`).
    `armed` is the current state; `transient` = a leaf device that may power itself
    off (arming it can cause spurious wakes — a UX warning, never a gate);
    `writable` = the box could arm it even by root (a false here means it can't be
    changed at all). */
export type UsbWakeDevice = {
  id: string;
  vendor: string;
  product_id: string;
  name: string;
  wake: string;
  armed: boolean;
  root_hub: boolean;
  hub: boolean;
  transient: boolean;
  writable: boolean;
};

/** GET /api/usb-wake: the wake sources this box can arm. */
export type UsbWakeState = { devices: UsbWakeDevice[] };

export type PlayerPlayback = {
  playing: boolean;
  /** Seconds. */
  position: number;
  /** Seconds; 0 for a live stream or before metadata loads. */
  duration: number;
  muted: boolean;
  title: string;
  /** Optional on older agents. A media error must not appear as playing. */
  error?: { code: number; message: string } | null;
  ready?: number;
  seeking?: boolean;
  decodedFrames?: number;
};

/** Transport ops the box accepts. Anything else is refused with a 404. */
export type PlayerOp =
  | 'open' | 'close' | 'hub'
  | 'play' | 'pause' | 'playpause' | 'mute' | 'seek'
  /** Spatial focus steps for the d-pad (agent >= 2.9.95). Move the page's focus
   *  to the nearest element above/below — Tab only walks ALONG a row of tiles,
   *  and arrow keys just scroll on the streaming sites. Gated on
   *  PlayerState.nav_ops; an older agent answers 400. */
  | 'navup' | 'navdown' | 'navleft' | 'navright'
  | 'ok' | 'back'
  /** TV zoom: value must be a member of PlayerState.ui_scales (agent >= 2.9.95). */
  | 'scale';

/** One connected display, from GET /api/displays. */
export type Display = {
  name: string;
  /** True for a built-in panel (eDP/LVDS/DSI); false = an external monitor/TV. */
  internal: boolean;
};

/** GET /api/displays state (agent >= 2.9): the box's outputs for Couch Mode. */
export type Displays = {
  available: boolean;
  outputs: Display[];
  /** External output names to offer as the game display (default = first). */
  game_outputs: string[];
  /** Current session: 'gamescope' when already in Game Mode, else 'desktop'. */
  session: 'gamescope' | 'desktop';
  /** Whether the box's session honors the chosen output (Bazzite: yes; SteamOS
      hardcodes its preference: no). false hides the picker — a dead control is
      worse than none. undefined (older agent) keeps the picker visible. */
  output_forcing?: boolean;
};

/**
 * One display mode. `refresh_hz` is absent whenever the agent could read the
 * SIZE but not the rate — the two come from different sources on the box, so
 * they are independently optional rather than one object that is all-or-nothing.
 */
export type DisplayMode = {
  width: number;
  height: number;
  refresh_hz?: number;
};

/**
 * GET /api/display-info (agent >= 2.9.59): what the box is actually driving —
 * mode, panel identity, HDR/VRR, and the default audio devices.
 *
 * EVERY FIELD IS INDEPENDENTLY OPTIONAL, and that is the whole contract. There
 * is no single source on a Linux box that answers all of this: the current mode
 * comes from the compositor (Game Mode only), the panel name and preferred mode
 * come from EDID in sysfs (any session), and the audio devices come from
 * WirePlumber. The agent OMITS what it could not read rather than guessing, so
 * an absent key means "couldn't tell", never "no" — the UI must render it as a
 * dash, never as a value. Degrading closed is the point (CLAUDE.md §3.7).
 *
 * The distinction that matters most: `mode` is what is being scanned out RIGHT
 * NOW; `preferred_mode` is what the panel's EDID says it would LIKE, which is a
 * capability and identical whether the box is driving it or is blanked. They
 * are separate keys — never back-fill one from the other — because on most
 * boxes they happen to be equal, so conflating them looks correct everywhere
 * except the box where it is wrong.
 */
export type DisplayInfo = {
  /** False when nothing at all could be read; the card hides. */
  available: boolean;
  display?: {
    /** DRM connector, e.g. "DP-1" / "HDMI-A-1". */
    connector?: string;
    /** DRM status: true = a panel is plugged in and awake. */
    connected?: boolean;
    /** True for a built-in panel (eDP/LVDS/DSI); false = external monitor/TV. */
    internal?: boolean;
    /** EDID product name (0xFC descriptor), e.g. "TIO24Gen3T". */
    monitor?: string;
    /** EDID manufacturer, e.g. "Lenovo Group Limited". Shown only when there
        is no `monitor` — together they are far too long for one row. */
    make?: string;
    /** The mode being scanned out now. Compositor-sourced; absent on any box
        where the agent could not ask one (no session, desktop path unread). */
    mode?: DisplayMode;
    /** The panel's preferred mode from EDID. A CAPABILITY — the card labels it
        "preferred" and never prints it as the current mode. */
    preferred_mode?: DisplayMode;
    /** Rates the compositor reports as valid for this panel. A SUPPORTED list,
        not the current rate: a 60-only panel reports [60] whether it is lit or
        dark. Labelled "supported" wherever it is shown. */
    refresh_rates_hz?: number[];
    /** `supported` from EDID/compositor capability; `enabled` is the live
        state and is absent when the box exposes no honest read of it — which
        is the normal case in Game Mode. Absent `enabled` must render as
        "supported", never as "off". */
    hdr?: { supported?: boolean; enabled?: boolean };
    /** Same split as `hdr`: capability vs. live state, each optional. */
    vrr?: { supported?: boolean; active?: boolean };
  };
  audio?: {
    /** Default sink description ("Built-in Audio Analog Stereo"). */
    output?: string;
    /** Default source description. Frequently a DIFFERENT device from the
        sink, so the two are separate fields and both are shown. */
    input?: string;
  };
};

/** One audio output the box can play through, from GET /api/audio (agent >= 2.9.80,
    cap `audioswitch`). `name` is the pactl node id the switch POSTs back verbatim;
    `desc` is the human label shown in the row. */
export type AudioSink = {
  name: string;
  desc: string;
  hdmi: boolean;
  available: boolean;
  /** True for the sink pactl currently reports as the default. */
  default: boolean;
};

/** GET /api/audio: the box's audio outputs + which is the current default.
    `available: false` = no pactl on this box (the card hides). */
export type AudioState = {
  available: boolean;
  default: string | null;
  sinks: AudioSink[];
};

/** GET /api/clipboard: the box's current clipboard text, for "Paste from box"
    (cap `wlclipboard`). `available: false` = no wl-paste / unreachable session
    (the control hides); `text: ''` = the box clipboard is empty. */
export type ClipboardState = {
  available: boolean;
  text: string | null;
};

/** An 8-bit RGB colour, as the app and agent both speak it (0–255 per channel,
    device-independent — the agent scales to the LED's own range). */
export type Rgb = { r: number; g: number; b: number };

/** A built-in strip theme the box advertises (GET /api/leds/themes, agent >=
 *  2.9.97). `accent` is a representative colour for the picker chip. */
export type LedTheme = { id: string; label: string; accent?: Rgb | null };

/** One controllable LED from GET /api/leds (agent >= 2.9.81, cap `ledcontrol`).
    `name` is the /sys/class/leds node id the setter POSTs back verbatim. */
export type LedInfo = {
  /** Optional device-specific restrictions; older agents use global capabilities. */
  effects?: LedEffect[];
  shape?: boolean;
  /** Driver controls both joystick rings as one device. */
  ring_control?: 'linked';
  ring_scenes?: boolean;
  /** Bounded, explicitly requested motion test; absent until hardware is verified. */
  ring_motion_preview?: boolean;
  name: string;
  desc: string;
  /** True for a multicolour LED (has colour swatches); false = brightness only. */
  rgb: boolean;
  /** Presentation hint from the agent: a front/status/RGB light vs a keyboard
      indicator. The app renders only notable LEDs. */
  notable: boolean;
  /** The agent can write this LED as the desktop user (else it isn't returned). */
  writable: boolean;
  max_brightness: number;
  brightness: number;
  /** 0–100, so the app can light the matching level button. */
  brightness_pct: number;
  /** Current colour for an rgb LED, or null (mono, or the box couldn't tell). */
  color: Rgb | null;
};

/** The animated LED effects the agent supports (agent >= 2.9.84). `solid` and
    `off` are one-shot (no animation); the rest run on the box until changed.
    `scanner` is the KITT sweep — real across multiple LEDs (OpenRGB), a
    bounce-pulse on a single kernel LED. */
export type RingProgram = {
  scene: 'aurora' | 'ember' | 'ocean' | 'cyberpunk';
  brightness: number;
  period: number;
  night: { enabled: boolean; start: number; end: number; brightness: number };
};
export type RingProgramState = { program: RingProgram | null; error: string | null; timezone: string };

/** Temporary LampArray test. The box restores its previous lighting after 10s. */
export type RingMotionPreview = {
  effect: 'ball' | 'comet' | 'bounce';
  direction: 'clockwise' | 'counterclockwise';
  color: Rgb;
  colorShift: boolean;
  trail: number;
  period: number;
  brightness: number;
};
export type RingMotionState = {
  available: boolean;
  active: boolean;
  error: string | null;
  remaining_ms: number;
};

export type LedEffect =
  | 'solid' | 'off' | 'breathe' | 'pulse' | 'rainbow' | 'strobe' | 'scanner'
  // `manual` = a per-LED painted pattern on a strip (agent >= 2.9.85); the
  // colours stick because the agent puts each node in the driver's manual mode.
  | 'manual'
  // Agent-rendered strip animations (agent >= 2.9.90): the box renders them per-LED,
  // so they survive the phone closing like the firmware effects. `circle` = a dot
  // that wraps; `comet` = a long fading trail; `wipe` = fill one way then clear;
  // `twinkle` = random sparkle in the picked colour.
  | 'circle' | 'comet' | 'wipe' | 'twinkle'
  // Reactive meters (agents that advertise a `reactive` block): the strip renders
  // LIVE telemetry — `meter_cpu` = CPU load bar coloured by temperature;
  // `meter_battery` = charge gauge. Strip-only.
  | 'meter_cpu' | 'meter_battery'
  // Playtime countdown (agents that advertise `reactive.playtime`): the strip starts
  // full and drains as a personal timer runs down. Strip-only.
  | 'playtime'
  // Game Aura (agents that advertise `aura: true`): a STATIC per-LED palette the
  // app paints from a game's cover art via POST /api/leds/aura. Strip-only; carries
  // its colours in `colors`, not a single `color`.
  | 'aura';

/** Config for a reactive meter (SignalBar-style). All optional with box defaults. */
export type MeterSmooth = 'responsive' | 'balanced' | 'smooth';
export type MeterLayout = 'linear' | 'mirrored';
export type MeterCfg = {
  layout?: MeterLayout;
  smooth?: MeterSmooth;
  cool?: number;   // meter_cpu: temperature (°C) at the cool end of the colour ramp
  hot?: number;    // meter_cpu: temperature (°C) at the hot end
  low?: number;    // meter_battery: the low-battery threshold %
};

/** Config for the playtime countdown. The box stamps a `deadline` (unix seconds)
    and echoes it back; the app reads it to show remaining time. */
export type PlaytimeCfg = {
  minutes?: number;          // timer length, 5–240
  scale?: number;            // 0 = timer-length bar; 1–4 = fixed N-hour full bar
  layout?: MeterLayout;
  color?: Rgb;               // start colour (before the amber/red warning stages)
  deadline?: number;         // box-stamped unix-seconds deadline (read-only to the app)
};

/** The effect currently running on an LED (from GET /api/leds `active`). Absent
    for an LED showing a plain solid colour (that's read from LedInfo instead). */
export type LedActive = {
  effect: LedEffect;
  color: Rgb | null;
  speed: number;
  brightness: number;
  /** Reactive-meter config, present only for meter_* effects. */
  meter?: MeterCfg;
  /** Playtime countdown config (incl. the box-stamped deadline), present only for `playtime`. */
  playtime?: PlaytimeCfg;
  /** The painted per-LED palette, present only for `aura` (one entry per strip LED). */
  colors?: Rgb[];
  // Envelope shape (agents that advertise `shape:true`), single-LED software renderer only:
  // `attack` = rise fraction of a breathe/pulse cycle (0-100); `duty` = a
  // strobe's on-time % (1-99). Absent on older agents / other effects.
  attack?: number;
  duty?: number;
};

/** An addressable STRIP the agent groups from `prefix[N]` LED nodes (agent >=
    2.9.85), e.g. a Steam Machine's 17 `valve-leds`. `hw_effects` are the firmware
    effect names the driver runs on the box itself (patrol/breath/rainbow/…), so
    the animation survives the app closing. */
export type StripInfo = {
  prefix: string;
  count: number;
  rgb: boolean;
  hw_effects: string[];
};

/** GET /api/leds: the writable LEDs the box exposes + their state.
    `available: false` = nothing controllable here (the card hides). */
export type LedsState = {
  available: boolean;
  leds: LedInfo[];
  /** Supported effect ids (agent >= 2.9.84); absent on an older agent, in which
      case the app shows colour/brightness only and hides the effect controls. */
  effects?: LedEffect[];
  /** Per-LED (and per-strip, keyed `strip:<prefix>`) running effect (agent >= 2.9.84). */
  active?: Record<string, LedActive>;
  /** True when the single-LED renderer honours envelope shape params (breathe/pulse
      `attack`, strobe `duty`; gated on this flag, not a version). Absent → the app hides SHAPE. */
  shape?: boolean;
  /** Addressable strips the agent can drive as a whole (agent >= 2.9.85). Absent
      on older agents → the app falls back to driving the sweep itself. */
  strips?: StripInfo[];
  /** True when the box has POST /api/leds/aura AND a strip to paint — the app may
      offer "paint the strip from game artwork" (Game Aura). Additive probe-and-
      appear flag; absent on older agents → the app hides the control. */
  aura?: boolean;
  /** Reactive meters this box can drive RIGHT NOW (probe-and-appear). `meters` is
      the offered meter effect ids (only those whose signal reads + a strip exists);
      `signals` says which live inputs are present. Absent → the agent has no
      reactive support and the app hides the REACTIVE section. */
  reactive?: {
    meters: LedEffect[];
    /** True when the agent can drive the playtime countdown (agent advertises it). */
    playtime?: boolean;
    signals: Record<string, boolean>;
  };
};

/** One OpenRGB controller from GET /api/openrgb (agent >= 2.9.84, cap `openrgb`).
    `index` is what the setter POSTs back; `led_count` is the sum of its zones. */
export type OpenRgbController = {
  index: number;
  name: string;
  led_count: number;
  zones: { name: string; leds: number }[];
};

/** GET /api/openrgb: the OpenRGB controllers the box exposes + their running
    effect. `available: false` = no OpenRGB server on the box (card hides). */
export type OpenRgbState = {
  available: boolean;
  /** "host:port" of the OpenRGB SDK server, or null when unavailable. */
  server: string | null;
  controllers: OpenRgbController[];
  effects?: LedEffect[];
  /** Per-device running animation, keyed by device index (as a string). */
  active?: Record<string, LedActive>;
};

/** One stage of the Couch Mode ceremony (GET /api/couch-mode/status, agent
    >= 2.9.19). */
export type CeremonyStage = {
  key: 'tv_power_on' | 'tv_input' | 'output' | 'session' | 'audio';
  label: string;
  state: 'pending' | 'running' | 'ok' | 'skipped' | 'failed';
  /** Why it was skipped/failed (SteamOS ignores the picker; the TV's HDMI sink
      never woke; no TV backend…). */
  reason?: string;
  /** Only the session switch is fatal. A non-fatal `failed` (e.g. audio) is a
      warning the UI renders amber, not red — Game Mode still came up. */
  fatal?: boolean;
};

/** The Couch Mode ceremony job. Full array every poll, so a phone joining
    mid-run catches up for free. */
export type CeremonyStatus = {
  id: number;
  state: 'idle' | 'running' | 'done' | 'failed';
  output?: string;
  hdr?: boolean;
  /** The VERIFIED session at a terminal state (not a fake-green assumption). */
  session?: 'gamescope' | 'desktop' | null;
  started_at?: number;
  stages: CeremonyStage[];
  // A new agent's POST response also carries legacy {ok, steps}; the new app
  // ignores them and drives the UI from `stages`.
};

/** POST /api/couch-mode returns the initial ceremony job (agent >= 2.9.19) OR
    the old synchronous {ok, ...} (older agent). The sheet feature-detects on
    the presence of a `stages` array. */
export type CouchModeStartResult = CeremonyStatus | { ok: boolean };

/** GET/POST /api/screensaver state (agent >= 2.8.4). */
export type Screensaver = {
  available: boolean;
  running: boolean;
  /** Current theme ("all" or comma list, e.g. "space,underwater"). */
  theme: string;
  tier: string;
  themes: string[];
  tiers: string[];
};

/**
 * Recent-vitals ring (agent >= 2.8.3): parallel arrays, oldest first, sampled
 * on the status poll itself (>=10s apart, ~30 samples ≈ 5 min). Entries may be
 * null when the box couldn't read a value — gap the sparkline, don't draw 0.
 */
export type StatusHistory = {
  t: number[];
  temp: (number | null)[];
  load: (number | null)[];
  mem_pct: (number | null)[];
};

export type Status = {
  hostname: string;
  time: number;
  uptime_s: number;
  load: [number, number, number];
  cpu_temp_c: number | null;
  mem: {
    total_mb: number;
    used_mb: number;
    available_mb: number;
    /** Swap in use (agent >= 2.9.43); absent when the box has no swap. */
    swap_total_mb?: number;
    swap_used_mb?: number;
    /** Linux PSI memory pressure (agent >= 2.9.43): the share of time work was
     *  STALLED waiting on memory, which is what you actually feel — a used
     *  percentage says how much is spoken for, not whether anything hurts.
     *  `some` = at least one task stalled, `full` = everything stalled.
     *  ABSENT (not zero) on kernels without CONFIG_PSI: "no pressure" and
     *  "cannot tell" must not render the same. */
    pressure?: { some10?: number; some60?: number; full10?: number; full60?: number };
  };
  disks: DiskInfo[];
  /** Network facts for the power/Wake-on-LAN path (agent >= 2.6). */
  net?: NetInfo;
  /** The LAN IP the phone reached the box on (agent >= 2.9.22). The app learns
      it into the box's lastIp every poll, so the cached-IP fallback stays fresh
      and works for boxes added by hostname. */
  ip?: string;
  agent_version: string;
  /** Which OS the box runs (agent >= 2.9.34). Absent on older agents and on any
   *  box whose /etc/os-release could not be read — omission, never a null.
   *  Shapes differ by distro: a rolling release (CachyOS) has no VERSION_ID and
   *  reports `version` from BUILD_ID with no separate `build`; a point release
   *  (Bazzite, SteamOS) sends both. */
  os?: {
    /** PRETTY_NAME, falling back to NAME. e.g. "Bazzite", "CachyOS". */
    name?: string;
    /** VERSION_ID, falling back to BUILD_ID. e.g. "43", "rolling", "3.8.21". */
    version?: string;
    /** BUILD_ID when it differs from `version`. e.g. "Stable (F43.20260420)". */
    build?: string;
    /** uname release — the single most useful line in a handheld bug report. */
    kernel?: string;
  };
  /** Optional-feature summary (agent >= 2.8.2); undefined on older agents. See BoxCaps. */
  caps?: BoxCaps;
  /** Recent-vitals ring for sparklines (agent >= 2.8.3); undefined on older agents. */
  history?: StatusHistory;
  /** The BOX's own battery (agent >= 2.9.40). ABSENT on a mains desktop and on
      older agents alike — the agent omits the key entirely rather than sending
      zeroes, so "no battery card" needs no separate flag. `minutes` is present
      only while discharging: on AC the same counter measures the CHARGE rate,
      and reporting it as time-remaining would be confidently wrong. */
  battery?: {
    pct: number;
    status: string;
    on_ac?: boolean;
    minutes?: number;
    /** Instantaneous power flow in watts (agent >= 2.9.43). The SIGN is
        `status`, not the number: while charging this is the CHARGE rate, so
        never label it "discharge" without checking. Absent when the gauge
        reports nothing — a box drawing 0 W does not exist. */
    watts?: number;
    /** Minutes until the battery is FULL, while charging (agent >= 2.9.43).
        Deliberately separate from `minutes`, which means "runtime left on
        battery" — folding them together would make an older app report
        "42m left" while the box is plugged in and filling up. */
    minutes_to_full?: number;
    /** ACPI platform profile, verbatim (agent >= 2.9.43). NOT guaranteed to be
        one of the usual low-power/balanced/performance values: a Legion Go S
        reported "custom" because Steam's TDP control set one. Render whatever
        arrives; do not switch on a fixed set. */
    profile?: string;
    /** Full-charge capacity as a percent of DESIGN capacity (agent >= 2.9.107).
        A pack's wear: 100 is factory-fresh, lower is worn. Absent on older agents
        and on gauges that do not expose design capacity — never assume 100. May
        exceed 100 on a fresh pack (reported as-is, not clamped). */
    health_pct?: number;
    /** Charge cycles the pack has been through (agent >= 2.9.107). 0 is a new
        pack, not "unknown"; absent means the gauge does not report it. */
    cycle_count?: number;
    /** Kernel capacity bucket — Full/Normal/Low/Critical (agent >= 2.9.107),
        verbatim. Absent when the driver does not provide it. */
    capacity_level?: string;
  };
  /** CPU frequency scaling (agent >= 2.9.107). ABSENT on a box with no cpufreq
      (a VM) and on older agents. On amd-pstate-epp handhelds `governor` is
      permanently "powersave" and `epp` carries the real intent, so show both.
      Every inner field is independently optional. */
  cpu?: {
    governor: string;
    /** Highest live core clock in MHz — what the busiest core is doing now. */
    cur_mhz?: number;
    max_mhz?: number;
    /** energy_performance_preference, verbatim (e.g. "balance_performance"). */
    epp?: string;
  };
  /** Live network throughput in BYTES/sec (agent >= 2.9.109), sampled as a delta
      between status polls. Siblings of `net` (the WoL fact block), not inside it.
      ABSENT on older agents, on the very first poll (no prior sample to diff),
      and on a counter reset — omission, never a zero-for-unknown. A genuinely
      idle link still reports 0. */
  net_rx_bps?: number;
  net_tx_bps?: number;
  /** Is the root-owned footprint the installer laid down still there (agent >=
      2.9.116)? ABSENT on older agents — show nothing. A SteamOS image update can
      take back part of /etc (it dropped /etc/couchside and the udev rules on a
      real Deck). `ok` is false for a piece that could not be CHECKED too, so the
      banner keys off a non-empty `missing`, never `ok` alone — see
      lib/installHealth.ts (damagedPieces). */
  install_health?: InstallHealth;
};

export type UnitScope = 'system' | 'user';

export type Unit = {
  name: string;
  scope: UnitScope;
  active: string;
  sub: string;
  description: string;
  /**
   * A LOG SOURCE, not a real service (Windows agent >= 0.4.4). The agent's own
   * log is in the watchlist so it reaches the Logs picker; it has no Windows
   * service behind it, so showing it in the units card meant a permanent
   * "inactive/not-found" warning. Absent on every other agent — treat undefined
   * as "a real unit", which is what it has always been.
   */
  log_only?: boolean;
};

export type Danger = 'low' | 'medium' | 'high';

export type ActionInfo = {
  id: string;
  label: string;
  description: string;
  danger: Danger;
};

export type ActionResult = {
  ok: boolean;
  exit_code: number;
  stdout: string;
  stderr: string;
  duration_ms: number;
  /** New mute state, returned by the mute op (agent >= 2.6.5). */
  muted?: boolean | null;
  /** Machine-readable hint the app maps to a specific message. Currently
      "roku_control_disabled" — a reachable Roku that 403s control because its
      "Control by mobile apps" network access isn't permissive. */
  hint?: string;
};

export type Journal = {
  unit: string;
  scope: string;
  lines: string[];
};

/**
 * A launcher tile. Steam games are auto-discovered by the agent (kind
 * "steam", carrying the numeric appid used for cover art); "custom" launchers
 * are user-defined argv commands the app can add/delete.
 */
export type Launcher = {
  /** Per-game uninstall UI offer. Absent on older agents and non-Steam entries. */
  uninstall?: 'steam' | 'busy';
  id: string;
  label: string;
  /** "shortcut" = a non-Steam shortcut from Steam's shortcuts.vdf (agent
   *  >= 2.9.57). On SteamOS that is how Netflix/Hulu/Disney+/EmuDeck and the
   *  rest reach the TV. It is deliberately not "custom": custom launchers come
   *  from the agent's own config and offer a delete control, which would do
   *  nothing for a shortcut that lives in Steam's file. An older app build
   *  receiving this value degrades cleanly — it renders the generic rocket
   *  tile and offers no delete, which is exactly right. */
  kind: 'steam' | 'custom' | 'shortcut';
  /** Steam appid, present for kind "steam": used for library cover art. */
  appid?: number;
  /**
   * Install size in bytes, from Steam's own appmanifest (agent >= 2.9.72).
   *
   * ABSENT means Steam did not state a size — a game mid-download, or one it
   * has not measured. The agent never sends an invented zero, because "0 GB"
   * reads as free space that is not free.
   */
  size_bytes?: number;
  /**
   * Minutes played, from Steam's own localconfig.vdf on the box (agent
   * >= 2.9.71). LOCAL — no Steam Web API key, no public profile, no network.
   *
   * ABSENT means Steam has no record, which is exactly the "never played"
   * signal; the agent deliberately does not send a zero it had to invent. A
   * real 0 (installed, launched, quit immediately) IS sent as 0, so
   * `playtime_min === 0` and `playtime_min === undefined` mean different
   * things and the filter must not conflate them.
   */
  playtime_min?: number;
  /** Unix seconds Steam last saw this game launched (agent >= 2.9.71). Absent
   *  when never launched. */
  last_played?: number;
  /** Which SHAPE of cover art the box has locally (agent >= 2.9.41).
   *  "portrait" = a 600x900 capsule that fills a tile; "header" = a 460x215
   *  banner that does NOT and needs its own layout. Absent means no local art
   *  (or an older agent), which renders the text card either way — so an old
   *  agent behaves exactly as it does today. */
  art?: 'portrait' | 'header';
};

/** State of an in-progress Steam operation. Unknown values render as 'updating'. */
export type SteamDownloadState =
  | 'downloading'
  | 'paused'
  | 'queued'
  | 'validating'
  | 'finalizing'
  | 'updating';

/** One Steam app with a download/update/validation operation. */
export type SteamDownload = {
  appid: number;
  name: string;
  state: SteamDownloadState;
  /**
   * True when bytes/install work are ACTUALLY moving right now (agent >= 2.9.4),
   * vs a queued/pending update Steam hasn't started. Absent on older agents —
   * treat undefined as active so their behavior is unchanged.
   */
  active?: boolean;
  bytes_total: number;
  bytes_downloaded: number;
  percent: number;
};

/** True when this entry is genuinely transferring/installing (not just queued). */
export function isActiveDownload(d: SteamDownload): boolean {
  return d.active !== false && d.state !== 'queued';
}

export type Downloads = { downloads: SteamDownload[] };

/**
 * Steam Remote Play (in-home streaming), agent >= 2.9.23. A host is another
 * Steam machine on the LAN (your gaming PC / another Deck) the box has streamed
 * from; `games` are the titles it offers. Launch one with
 * `api.launch(settings, `stream:${appid}`)` — Steam streams it natively, no
 * Steam Link app to install. Probe-and-appear: 404 -> null hides the surface.
 */
export type StreamGame = { appid: number; label: string };
export type StreamHost = {
  host: string;
  /** Unix seconds the box last saw this host (newest first in the list). */
  last: number;
  games: StreamGame[];
  /**
   * Whether the host looks reachable right now (agent >= 2.9.32). Absent on
   * older agents — treat undefined as "unknown", NOT offline, so they render
   * exactly as before. Deliberately conservative: ambiguity resolves to false,
   * so a false here is advisory (dim + explain), never a reason to disable the
   * row. Streaming from an off host is what makes Steam fall back to "play
   * locally" and offer a multi-GB install, which reads as a Couchside bug.
   */
  online?: boolean;
  /** Short, already user-facing explanation of `online` ("no response in 66m"). */
  reason?: string;
  /** Unix seconds Steam itself last saw the host; 0 when it never has. */
  last_seen?: number;
};
export type SteamLink = { available: boolean; hosts: StreamHost[] };

/**
 * Live gaming card payload (agent >= 2.9.25). EVERY field is independently
 * optional — the agent omits what it cannot read, so a box with no discrete GPU
 * (Intel i915) has no `gpu` key at all. `session` is the only field always
 * present. Cover art for `game.appid` via steamCoverSource (box cache, LAN-only).
 */
/** One Steam settings panel the box can jump to (agent >= 2.9.31). */
export type SteamMenu = { id: string; label: string };

/** One "what to play next" pick from GET /api/recommend (agent >= 2.9.63). All
 *  fields come from the box's LOCAL Steam data. `bucket` is the reason category
 *  (streak/unfinished/rediscover/comfort/fresh/backlog); `reason` is a human line. */
export type RecoPick = {
  appid: string;
  name: string;
  hours: number;
  days_since: number | null;
  installed: boolean;
  bucket: string;
  tag: string;
  reason: string;
  score: number;
};
/** GET /api/recommend body. `persona` (agent >= 2.9.118) is the box's most-recent
 *  Steam account name, read locally — present only when readable (probe-and-appear),
 *  used for a greeting; older agents simply omit it. */
export type Recommendation = {
  available: boolean;
  generated: number;
  primary: RecoPick | null;
  alternates: RecoPick[];
  counts: Record<string, number>;
  persona?: string;
};

/** GET /api/steam/webapi — the OPT-IN Steam Web API status (agent >= 2.9.119).
 *  The full key NEVER reaches the app; `apikey_masked` shows only the last 4.
 *  `connected` is a live check against Steam. null (probe-and-appear) on an agent
 *  without the feature, so the Advanced card only appears where it works. */
export type SteamWebApiStatus = {
  configured: boolean;
  steamid64?: string;
  apikey_masked?: string;
  connected?: boolean;
  persona?: string;
  avatar?: string;
};

/** GET /api/steam/profile (agent >= 2.9.120) — the owner's live Steam profile.
 *  `configured` false without a key; `connected` false when Steam is unreachable.
 *  Reads only the user's own public profile; the key never reaches the app. */
export type SteamProfile = {
  configured: boolean;
  connected?: boolean;
  persona?: string;
  avatar?: string;
  state?: string;
  state_code?: number;
  playing?: string;
  gameid?: string;
  level?: number;
  profileurl?: string;
};
/** One game in the library rail. */
export type SteamGameBrief = { appid: string; name: string; hours: number };
/** GET /api/steam/library (agent >= 2.9.120) — whole-library aggregates. */
export type SteamLibrary = {
  configured: boolean;
  connected?: boolean;
  count?: number;
  played?: number;
  backlog?: number;
  total_hours?: number;
  hours_2weeks?: number;
  /** Lifetime hours played in the last 7 / 30 days, from the agent's daily
   *  snapshot. null until an old-enough snapshot exists (first ~week/month). */
  played_7d?: number | null;
  played_30d?: number | null;
  top?: SteamGameBrief;
  recent?: SteamGameBrief[];
};

/** One on-sale game. `final`/`original` are the discounted/list price in the
 *  currency's minor units (cents). */
export type SteamDeal = {
  appid: string;
  name: string;
  discount_percent: number;
  final: number;
  original: number;
  currency: string;
};
/** GET /api/steam/deals (agent >= 2.9.121) — current Steam specials, keyless from
 *  the public Storefront, shown only while the Steam integration is on. */
export type SteamDeals = {
  configured: boolean;
  connected?: boolean;
  region?: string;
  items?: SteamDeal[];
};

/** GET /api/steam/achievements?appid= (agent >= 2.9.122) — the owner's progress in
 *  one game + the rarest achievement they've unlocked (global unlock %). */
export type SteamAchievements = {
  configured: boolean;
  connected?: boolean;
  appid?: string;
  has_achievements?: boolean;
  unlocked?: number;
  total?: number;
  percent?: number;
  rarest?: { name: string; global_pct: number };
};

/** GET /api/steam/wishlist (agent >= 2.9.123) — the owner's wishlist size + which
 *  of those games are discounted now (same shape as a deal). */
export type SteamWishlist = {
  configured: boolean;
  connected?: boolean;
  count?: number;
  on_sale?: SteamDeal[];
};

/** One wishlist game flagged by the price-drop watcher. `final`/`original`/`prev_final`
 *  are cents. `at_low` = at/below its ITAD all-time low. */
export type SteamWishlistAlert = SteamDeal & { prev_final?: number; at_low?: boolean };
/** GET /api/steam/wishlist/alerts (agent >= 2.9.127) — wishlist games that dropped
 *  since you last looked. `primed` false the first time (seed the baseline, no alert). */
export type SteamWishlistAlerts = {
  configured: boolean;
  connected?: boolean;
  primed?: boolean;
  alerts?: SteamWishlistAlert[];
  count?: number;
  count_low?: number;
};
/** GET /api/itad (agent >= 2.9.125) — opt-in IsThereAnyDeal status. A SEPARATE
 *  opt-in from Steam. The full key never reaches the app; `apikey_masked` shows
 *  only the last 4. null (probe-and-appear) on an older agent. */
export type ItadStatus = {
  configured: boolean;
  apikey_masked?: string;
};
/** One game's all-time-low. NOTE `amount` is a MAJOR-unit float (e.g. 4.99),
 *  unlike SteamDeal.final/original which are minor units (cents). */
export type ItadLow = { amount: number; currency: string; shop?: string; date?: string };
/** GET /api/itad/lows?appids= (agent >= 2.9.125) — all-time-low per Steam appid,
 *  keyed by appid. Only appids ITAD has a low for are present. */
export type ItadLows = {
  configured: boolean;
  connected?: boolean;
  region?: string;
  lows?: Record<string, ItadLow>;
};
export type SteamMenus = { menus: SteamMenu[] };

/** One GPU as the box reports it (agent >= 2.9.43; `card` >= 2.9.67). */
export type GpuInfo = {
  name: string;
  /** DRM card the reading came from, e.g. "card1" (agent >= 2.9.67). The only
   *  stable way to tell two GPUs apart in the UI. */
  card?: string;
  temp_c?: number;
  vram_used_mb?: number;
  vram_total_mb?: number;
  /** System memory the GPU may use (agent >= 2.9.43). On an APU this is the
   *  number that matters: a Legion Go S carves out 512 MB of "VRAM" that sits
   *  at 89% while 15.3 GB of GTT is barely touched, so VRAM alone made a 32 GB
   *  handheld look like a full 0.5 GB graphics card. */
  gtt_used_mb?: number;
  gtt_total_mb?: number;
  /** How hard the GPU is actually working, 0-100 (agent >= 2.9.43). A memory
   *  bar says what is allocated, not whether anything is happening. */
  busy_pct?: number;
  /** Package power draw in watts (agent >= 2.9.107): power1_average, or
   *  power1_input on newer ASICs. Absent when the gauge reports nothing. */
  power_w?: number;
  /** Core (sclk) clock in MHz (agent >= 2.9.107), from freq1_input. Absent when
   *  the card does not expose it. */
  clock_mhz?: number;
};

export type Gaming = {
  /** The primary GPU — the discrete card when a box has one. Unchanged field,
   *  still sent by every agent, so older app code keeps working. */
  gpu?: GpuInfo;
  /** EVERY GPU the box can read, in DRM card order (agent >= 2.9.67). A
   *  dual-GPU laptop reports its integrated and discrete cards separately;
   *  before this, only the first was sent and it was usually the iGPU. */
  gpus?: GpuInfo[];
  game?: {
    appid: number;
    label?: string;
    /** Seconds the game has been running (agent >= 2.9.43). From the process
        start time in /proc, compared against uptime rather than wall time, so a
        clock change cannot make it look like the game started tomorrow. */
    running_s?: number;
    pid?: number;
  };
  output?: { name: string; internal: boolean };
  controllers?: {
    uniq: string;
    name: string;
    battery_pct?: number;
    battery_status?: string;
  }[];
  session: string;
};

/**
 * Steam Remote Play served BY this box (agent >= 2.9.26, phase 4a detect-only).
 * `active` means a peer is streaming from the box right now; the card renders
 * only then. Probe-and-appear: 404 -> null. The OPPOSITE direction from
 * SteamLink ("Stream from PC").
 */
export type HostSession = {
  available: boolean;
  /** Steam is listening on the Remote Play port — the box can host. */
  listening: boolean;
  active: boolean;
  /** The client platform Steam reported (e.g. "macOS"), when the log named it. */
  client?: string;
  /** Unix seconds the session started (from the log's own timestamp). */
  since?: number;
};

/**
 * Box-side update check (agent >= 2.9.5), read over the LAN. The BOX contacts
 * GitHub (it already does that to update itself) and caches the result; the app
 * only ever talks to the box, so the app itself never leaves your network. See
 * the agent's /api/update/check for the privacy rationale. Absent on older
 * agents (404 -> null -> no banner).
 */
/** GET/POST /api/update/flatpak (agent >= 2.9.46). */
/** GET /api/update/os (agent >= 2.9.47). */
export type OsStatus = {
  /** "rpm-ostree" | "steamos" — which atomic updater the box has. */
  kind: string | null;
  /** Opted in via `couchside allow-system-updates on`. */
  elevated: boolean;
  /** Booted OS version. */
  current: string | null;
  /** An update is downloaded and applies on the NEXT reboot. */
  staged: boolean;
};

export type FlatpakStatus = {
  available: boolean;
  count: number;
  /** "app-id\tversion" lines from the box's remote-ls. */
  updates: string[];
  /**
   * Whether SYSTEM flatpaks can be updated — i.e. the box owner ran
   * `couchside allow-system-updates on`. False means only --user apps update,
   * and the card should point at the opt-in instead of pretending.
   */
  elevated: boolean;
  /**
   * Whether the box's flatpak-update process is still running (agent >= 2.9.59).
   * This is the completion signal to poll — NOT `count === 0`. An end-of-life
   * runtime that `flatpak update` cannot apply keeps `count` above zero forever
   * (KI-036), so waiting for zero hangs; waiting for `running` to go false does
   * not. Absent on older agents — callers must fall back to `count === 0` then.
   */
  running?: boolean;
};

/**
 * What POST /api/update/flatpak says about the launch. `started:false` carries
 * the agent's diagnostics — an `error` when the process could not be spawned,
 * or `exit_code` + the transcript tail in `lines` when it died within ~400ms
 * (a permission failure with --noninteractive dies at once). The card MUST show
 * one of these: for a long time it discarded them and just reverted the row,
 * which users reported as "I press update and nothing happens".
 */
export type FlatpakStartResult = {
  started: boolean;
  /** Ran the root wrapper (true) or only `flatpak update --user` (false). */
  elevated?: boolean;
  error?: string;
  exit_code?: number;
  lines?: string[];
};

/** POST /api/update/os — same launch contract as FlatpakStartResult, plus the
 *  box's opt-in refusal. `exit_code` + `lines` arrive when the updater died
 *  within ~400ms; the card must show them (same silent-failure class). */
export type OsStartResult = {
  started: boolean;
  needs_optin?: boolean;
  error?: string;
  exit_code?: number;
  lines?: string[];
};

export type UpdateCheck = {
  available: boolean;
  installed: string;
  latest: string | null;
  tag: string | null;
  notes: string | null;
  checked_at: number;
  /**
   * True only if the box was opted in (on the box: `couchside allow-updates on`)
   * to let the app trigger an update via applyUpdate(). Off by default, so the
   * app shows a working [Update] button only where the owner enabled it.
   */
  apply_enabled?: boolean;
  disabled?: boolean;
  apply_blocked?: string;
  apply_state?: { state: string; error?: string };
  error?: string;
};

/** MPRIS transport op, POSTed as /api/media/<player>/<op>. */
export type MediaOp = 'play' | 'pause' | 'play_pause' | 'next' | 'previous' | 'stop' | 'seek';

/** One MPRIS media player's now-playing snapshot. */
export type MediaPlayer = {
  id: string;
  identity: string;
  status: 'Playing' | 'Paused' | 'Stopped';
  title: string;
  artist: string;
  album: string;
  position_ms: number;
  length_ms: number;
  rate: number;
  can_seek: boolean;
  can_go_next: boolean;
  can_go_previous: boolean;
  can_play: boolean;
  can_pause: boolean;
  /** True when the agent can serve the art bytes (a file:// the player advertised). */
  art: boolean;
  /** Cache-buster for the art fetch; changes when the track changes. */
  art_key: string;
};

export type Media = { available: boolean; players: MediaPlayer[] };

/** Screen-capture capability of the box (probe-and-appear). */
export type ScreenInfo = {
  available: boolean;
  session: 'gamescope' | 'desktop' | 'mock' | null;
  backends: string[];
  formats: string[];
};

/** Delayed suspend/poweroff timer (in-process on the box; cleared by a restart). */
export type PowerSleep = { action: 'suspend' | 'poweroff'; fire_at: number; remaining_s: number };
/** Scheduled RTC wake alarm. */
export type PowerWake = { fire_at: number; remaining_s: number };
/** Sleep timer + wake schedule state (GET /api/power/schedule). */
export type PowerSchedule = {
  sleep: PowerSleep | null;
  wake: PowerWake | null;
  wake_available: boolean;
  limits: { sleep_min_s: number; sleep_max_s: number; wake_min_s: number; wake_max_s: number };
};

export type LaunchResult = {
  ok: boolean;
  /** Present when ok is false. */
  error?: string;
};

/**
 * Which TV-control backend the agent is using (agent >= 2.5). "panel" (RS-232)
 * and "cec" (HDMI-CEC) drive the TV; "soft" (agent >= 2.6) drives the box's own
 * audio sink and does volume/mute only, with no power.
 */
export type TvBackend =
  | 'panel'
  | 'cec'
  | 'soft'
  | 'webos'
  | 'samsung'
  | 'roku'
  | 'androidtv'
  | 'vidaa'
  // LG's signage line over plain TCP 9761 (no pairing, no TLS). Distinct from
  // "webos": these panels do not speak consumer webOS at all.
  | 'lgcom';

/**
 * A TV the box found on the LAN (GET /api/tv/discover, agent >= 2.9.12). `brand`
 * is one of the pairable network backends; `host` feeds the existing pair flow.
 */
export type DiscoveredTv = {
  brand: 'webos' | 'samsung' | 'roku' | 'androidtv';
  name: string;
  host: string;
};

/**
 * What the box found at one address (POST /api/tv/identify, agent >= 2.9.32).
 * `brand` widens past the pairable backends because the point is to name the
 * devices we do NOT support: an LG commercial/signage panel opens the same
 * port 3001 as a consumer webOS TV and then never completes TLS, which is how
 * "pair" on one produced a raw `_ssl.c: handshake operation timed out`.
 * `reason` is already user-facing prose — render it verbatim.
 */
export type TvIdentifyResult = {
  brand: 'webos' | 'samsung' | 'roku' | 'androidtv' | 'vidaa' | 'lg_commercial' | null;
  label: string;
  supported: boolean;
  reason: string;
};

/**
 * One physical controller the box can see. Emulated pads (the box's own virtual
 * gamepad, Steam Input's) are filtered out agent-side and never appear here.
 * `uniq` is the pad's own MAC and is stable across Bluetooth reconnects, so it
 * is the identity used to pin the trigger to one controller; `readable` is false
 * when the agent can see the pad but lacks permission to read its events.
 */
export type GuideController = {
  uniq: string;
  phys: string;
  name: string;
  readable: boolean;
  /** Why the pad is unreadable (agent >= 2.9.41); absent when readable, and
   *  absent on older agents.
   *  - "masked": the node's mode is 000 — Steam / InputPlumber hid it on
   *    purpose and presents its own composite device. Re-running install.sh
   *    CANNOT fix this, so the app must not suggest it.
   *  - "permission": an ordinary mode this user lacks; that one is
   *    install-fixable. */
  reason?: 'masked' | 'permission';
};

/**
 * Guide-hold trigger state (GET /api/guide-hold, agent >= 2.9.14). The route
 * 404s when the box can't do the Couch Mode handoff or can't read evdev.
 */
export type GuideHold = {
  available: boolean;
  enabled: boolean;
  hold_ms: number;
  /** Empty = any real controller; otherwise the pinned pad's MAC. */
  uniq: string;
  /** True when a pinned pad is set AND currently connected. */
  uniq_present: boolean;
  session: 'gamescope' | 'desktop';
  controllers: GuideController[];
};

/** TV-control probe result. The route 404s when no backend is available. */
export type Tv = {
  pointer_backends?: TvBackend[];
  pointer_stream?: boolean;
  available: boolean;
  /** The active backend: "panel" (RS-232), "cec" (HDMI-CEC), or "soft" (box audio). */
  backend: TvBackend;
  /** Human description, e.g. "Newline RS-232 (/dev/ttyUSB0 @ 19200)". */
  adapter: string;
  /**
   * The ops this backend supports (agent >= 2.6). The "soft" backend omits the
   * power ops, so the app hides the power button. Absent on older agents, which
   * the app treats as the full op set.
   */
  ops?: TvOp[];
  /** Box's own OS volume (media keys) is available (agent >= 2.6.2). */
  box_volume?: boolean;
  /** An external TV backend (panel/CEC) can drive volume (agent >= 2.6.2). */
  tv_volume?: boolean;
  /** An external TV backend (panel/CEC) can drive power (agent >= 2.6.2). */
  tv_power?: boolean;
  /** Current box mute state at probe time (agent >= 2.6.5), or null if unknown. */
  muted?: boolean | null;
  /**
   * Jump the display to this box: RS-232 input selection or CEC One Touch Play
   * on supported kernel adapters. Older agents may report this for panels only.
   */
  source_box?: boolean;
  /**
   * The panel can blank/unblank the screen without cutting power (agent >=
   * 2.6.8), so the box keeps running when an OPS display would otherwise power
   * it off in standby. RS-232 panel only — CEC/soft boxes never report it.
   */
  screen_toggle?: boolean;
  /**
   * Panel inputs or devices discovered on a supported CEC adapter. CEC cannot
   * enumerate every empty/non-CEC TV port. IDs are server-issued allowlist keys.
   */
  sources?: { id: string; label: string; is_box?: boolean }[];
  /** Detected CEC inputs are cached; scanning never blocks the control poll. */
  source_picker?: boolean;
  sources_loading?: boolean;
  sources_error?: string | null;
  sources_backend?: 'panel' | 'cec';
  /**
   * Factory-remote / nav key emulation via POST /api/tv/key/<k> (agent >=
   * 2.7.0 for the RS-232 panel; agent >= 2.9.7 also for the network smart-TV
   * backends webOS/Samsung/Roku): arrows / ok / menu / home / back.
   */
  keys?: boolean;
  /** Explicit key-only remote choices; power and volume keep their own backend. */
  key_backends?: TvBackend[];
  /**
   * A `source` key (POST /api/tv/key/source) opens the TV's input picker (agent
   * >= 2.9.12). Set by Android/Google TV (KEYCODE_TV_INPUT) and Samsung
   * (KEY_SOURCE); the RS-232 panel uses its explicit `sources` list instead.
   */
  source_key?: boolean;
  /**
   * Text entry into a focused on-TV field via POST /api/tv/text (agent >=
   * 2.9.7). Set by the network smart-TV backends (webOS IME, Samsung
   * SendInputString, Roku Lit_ keys); never by panel/CEC.
   */
  text?: boolean;
  /**
   * Backend PUSHES a focus signal (agent >= 2.9.12) when an on-TV text field
   * opens/closes, delivered as a {t:'input_focus'} frame on /ws/gamepad. Only
   * webOS reports it today (registerRemoteKeyboard); when set, the app auto-
   * raises its text sheet on focus and dismisses it on blur. Absent on every
   * other backend, which keep the manual text button unchanged.
   */
  text_focus_push?: boolean;
  /**
   * Every backend this box can actually drive (agent >= 2.9.13), which the app
   * lists as a TV picker. Older agents resolved exactly one backend by a fixed
   * priority chain and sent no roster — that chain is why pairing a second TV
   * reported success and then drove nothing. Kept as plain strings so a backend
   * added agent-side later renders (by id) instead of being mistyped.
   */
  backends?: string[];
  /**
   * The user's stored choice, or null meaning "fall back to the priority
   * chain" (agent >= 2.9.13). NOT the same as `backend`: the agent re-validates
   * the choice against live availability every call, so a chosen TV whose
   * config vanished falls back. `backend` is the one actually driving — show
   * that one as the truth.
   */
  tv_active?: string | null;
  /** Current box OS volume 0-100 (agent >= 2.7.0), or null when unreadable. */
  box_volume_level?: number | null;
  /**
   * Current panel speaker volume 0-100 (agent >= 2.7.0), or null. NOTE: on
   * some panels this register stops tracking after source switches — treat as
   * advisory; the box level is the reliable one.
   */
  tv_volume_level?: number | null;
};

/** Factory-remote keys the agent accepts at POST /api/tv/key/<k>. */
export type TvKey =
  | 'up'
  | 'down'
  | 'left'
  | 'right'
  | 'ok'
  | 'menu'
  | 'home'
  | 'back'
  | 'settings'
  | 'source'
  | 'bright_up'
  | 'bright_down';

/** Where volume goes: the box's own OS volume, or the TV/panel over CEC/RS-232. */
export type VolumeTarget = 'box' | 'tv';

/** The unified TV ops the agent accepts at POST /api/tv/<op>. */
export type TvOp = 'power_on' | 'power_off' | 'volume_up' | 'volume_down' | 'mute';

/**
 * Result of a smart-TV pair/add call (webOS/Samsung pair, Roku add). `ok` is
 * false with a human `error` when the TV rejected or was unreachable.
 */
export type TvPairResult = {
  ok: boolean;
  paired?: boolean;
  added?: boolean;
  backend?: TvBackend;
  host?: string;
  name?: string;
  error?: string;
};

// ---------- Errors ----------

export type ApiErrorKind = 'unreachable' | 'unauthorized' | 'http' | 'timeout';

export class ApiError extends Error {
  kind: ApiErrorKind;
  /**
   * HTTP status code, set only when kind === 'http'. Lets probe methods map an
   * exact 404 (route/feature absent on this agent) to "feature not present"
   * without also swallowing transient 5xx. See probeOrNull().
   */
  status?: number;
  /**
   * The parsed JSON error body, when the agent sent one (kind === 'http').
   * Added for the Decky routes (agent >= 2.9.105), whose refusals carry MORE
   * than `error`: a 409 says `{busy:true, what:"loader_op"|"plugin_job"}` or
   * `{error:"loader_stopped", restart_action, repair, stopped_reason}`, a 503
   * says `{error:"loader_down", repair:true}`. The message string keeps only
   * `error`, so without this the UI could not offer the named restart action
   * or tell "busy with a loader op" from "busy with a plugin job". Untyped on
   * purpose — every reader narrows it (see lib/deckyPlugins.ts apiErrorHint).
   */
  body?: unknown;
  /**
   * What the UI can OFFER, when the failure has a known remedy. App-internal
   * and optional; readers match on this, never on the message text.
   * - 'repair': the box's pinned key changed — only a re-pair reconnects.
   * - 'secure_down': the box is up on plaintext with encryption off (a broken
   *   config.json does this); re-pairing or fixing the box reconnects.
   */
  hint?: 'repair' | 'secure_down';

  constructor(
    kind: ApiErrorKind,
    message: string,
    status?: number,
    body?: unknown,
    hint?: 'repair' | 'secure_down',
  ) {
    super(message);
    this.name = 'ApiError';
    this.kind = kind;
    this.status = status;
    this.body = body;
    this.hint = hint;
  }
}

/**
 * House pattern for probe-and-appear methods added from v2.8 on (downloads,
 * screenInfo, media, power, powerSchedule): a 404 means the agent is too old
 * or the feature is absent, so resolve `null` and let the UI stay hidden while
 * usePoll keeps its slow cadence. EXACTLY 404 — a transient 500 still throws,
 * so a momentarily unhealthy agent does NOT read as "feature vanished".
 * Deliberately NOT retrofitted onto api.tv() (its throw-on-404 is shipped).
 */
async function probeOrNull<T>(p: Promise<T>): Promise<T | null> {
  try {
    return await p;
  } catch (e: unknown) {
    if (e instanceof ApiError && e.kind === 'http' && e.status === 404) return null;
    throw e;
  }
}

/**
 * Gate an optional-feature probe on the box's advertised caps (Status.caps).
 * When `cap` is explicitly false the feature is absent, so resolve null WITHOUT
 * a request — the round-trip the caps summary exists to save. When `cap` is
 * undefined (older agent that doesn't report caps) we still run the probe, so
 * behaviour is unchanged against agents < 2.8.2. A 404 from the probe itself is
 * handled by probeOrNull, so this stays correct even if caps disagrees.
 */
function probeGated<T>(
  cap: boolean | undefined,
  probe: () => Promise<T | null>,
): Promise<T | null> {
  if (cap === false) return Promise.resolve(null);
  return probe();
}

// ---------- Client ----------

const TIMEOUT_MS = 4000;

function baseUrl(settings: Pick<Settings, 'host' | 'port'>): string {
  return `http://${settings.host}:${settings.port}`;
}

// §3b resolved-host: the host that last served each box (keyed host:port).
// Binary fetches (album art, later screen frames) must hit the SAME host the
// JSON API proved reachable, not a blind settings.host that mDNS may have
// stopped resolving under SteamOS Game Mode WiFi power-save.
const lastGoodHost = new Map<string, string>();
/** Stable identity of a poll/connection target ("host:port"). Exported as the
 *  canonical `resetKey` for usePoll: every active-box poll passes it so a box
 *  switch clears stale data instead of briefly showing the previous box's. */
export function hostKey(s: Pick<Settings, 'host' | 'port'>): string {
  return `${s.host}:${s.port}`;
}
export function resolveEffectiveHost(settings: ConnSettings): string {
  return lastGoodHost.get(hostKey(settings)) ?? settings.host;
}

// Latest capability summary each box reported on /api/status (keyed host:port),
// so the optional-feature probes can skip a request the box has said it can't
// answer without every caller threading caps down. Populated by api.status();
// empty until the first status poll of a box returns (and always empty for
// agents < 2.8.2 that don't report caps), in which case the probes fall back to
// probing — never a false skip. Mirrors the lastGoodHost cache above.
const lastCaps = new Map<string, BoxCaps>();
function cachedCaps(settings: Pick<Settings, 'host' | 'port'>): BoxCaps | undefined {
  return lastCaps.get(hostKey(settings));
}

/** Value-equality for BoxCaps (either may be undefined). Lets callers persist
 *  caps onto a box only when it actually changed, avoiding write churn. */
export function capsEqual(a?: BoxCaps, b?: BoxCaps): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.gamepad === b.gamepad &&
    a.steam === b.steam &&
    a.media === b.media &&
    a.tv === b.tv &&
    a.screen === b.screen &&
    a.power_schedule === b.power_schedule &&
    a.screensaver === b.screensaver &&
    a.couchmode === b.couchmode &&
    a.bigpicture === b.bigpicture &&
    a.desktop === b.desktop &&
    a.steamlink === b.steamlink &&
    a.gaming === b.gaming &&
    a.streamhost === b.streamhost &&
    a.steammenus === b.steammenus &&
    a.boxbattery === b.boxbattery &&
    a.launchers === b.launchers &&
    a.input_only === b.input_only &&
    a.file_upload === b.file_upload &&
    a.session_default === b.session_default &&
    a.display_info === b.display_info &&
    a.player === b.player &&
    a.steaminstall === b.steaminstall &&
    a.utilities === b.utilities &&
    a.screenstream === b.screenstream &&
    a.screenstream_h264 === b.screenstream_h264 &&
    a.audioswitch === b.audioswitch &&
    a.ledcontrol === b.ledcontrol &&
    a.openrgb === b.openrgb &&
    a.wlclipboard === b.wlclipboard &&
    a.medialaunch === b.medialaunch &&
    a.usbwake === b.usbwake &&
    a.controller_menu === b.controller_menu
  );
}

/** Which session the box boots into. "last" is a Couchside mode, not an OS one:
 *  SDDM records the last session but the autologin override defeats it, so the
 *  agent points the override at whatever is running. */
export type SessionDefaultMode = 'game' | 'desktop' | 'last';
export type SessionDefault = {
  available: boolean;
  /** What the agent detected: 'greetd' since 2.9.58 (custom Steam machines),
   *  'plasmalogin' since 2.9.66 (KDE's SDDM successor — CachyOS deckify today,
   *  Bazzite eventually). The card never branches on this, so an unknown
   *  string from a NEWER agent must stay representable — hence the open
   *  fallback arm. */
  backend: 'steamosctl' | 'sddm' | 'plasmalogin' | 'greetd' | (string & {}) | null;
  mode: 'game' | 'desktop' | 'unknown';
};

/** Result of a successful POST /api/upload (agent >= 2.9.54). */
export type { UploadResult } from './fileUpload.ts';

/** Result of POST /api/upload/reveal (agent >= 2.9.55). `opened` is false with a
 *  human-readable `reason` when the box can't raise a file manager (Game Mode). */
export type RevealResult = { opened: boolean; path?: string; reason?: string };

/**
 * Upload a local file to the box's drop dir (POST /api/upload, agent >= 2.9.54).
 *
 * Streams from disk via pinned native HTTPS (legacy HTTP uses Expo) — the
 * bytes never pass through JS memory, so a multi-GB game is fine — and reports
 * progress as a 0..1 fraction. `name` is sent as a query param; the agent
 * REJECTS anything that isn't a bare, contained filename, so pass a basename.
 *
 * Native adapters are lazy imports; policy and receipt validation are pure and
 * covered by fileUpload.test.ts without loading Expo in the test harness.
 */
export async function uploadFile(
  settings: ConnSettings,
  fileUri: string,
  name: string,
  onProgress?: (fraction: number) => void,
): Promise<UploadResult> {
  const host = resolveEffectiveHost(settings);
  const res = await sendFile({ ...settings, host }, fileUri, name, {
    mintTicket: () => mintUploadTicket(settings, host),
    secure: async (options, progress) => {
      const { uploadPinnedFile } = await import('./fileUploadNative');
      return uploadPinnedFile(options, progress);
    },
    legacy: async (url, uri, token, progress) => {
      const { uploadLegacyFile } = await import('./fileUploadNative');
      return uploadLegacyFile(url, uri, token, progress);
    },
  }, onProgress);
  if (!res || res.status < 200 || res.status >= 300) {
    throw new ApiError('http', `Upload failed (HTTP ${res?.status ?? '?'})`, res?.status);
  }
  return parseUploadResult(res.body);
}

/** base64-encode raw bytes for the /ws/screen stream client, which turns each
 *  binary WS JPEG frame into a data: URI for <Image>. Uses the `buffer` lib
 *  (base64-js under the hood): chunked typed-array work, no per-char string
 *  concat — meaningfully faster than a hand loop on the per-frame MJPEG path,
 *  which trims app-side video latency. */
export function base64FromArrayBuffer(buf: ArrayBuffer): string {
  return Buffer.from(buf).toString('base64');
}

/**
 * GET a binary body (cover art, screen frames) with bearer auth. On a `secure`
 * box the token AND the bytes ride the modulus-pinned TLS socket (never cleartext
 * header/query); plaintext http otherwise. Returns content-type + the declared
 * length (for the caller's pre-decode cap) + the raw bytes, or null on non-2xx /
 * transport error. NOTE: over the pinned path the whole body is read before this
 * returns, so the Content-Length pre-read refusal is advisory there — a paired
 * (trusted) box only; a hard read cap on pinnedRequest is a follow-up.
 */
async function binaryGet(
  settings: ConnSettings,
  path: string,
  signal?: AbortSignal,
): Promise<{ contentType: string; declaredLen: string | null; bytes: Uint8Array } | null> {
  const host = resolveEffectiveHost(settings);
  try {
    if (settings.secure && settings.pinModulus && settings.tlsPort) {
      const pr = await pinnedRequest(host, settings.tlsPort, settings.pinModulus, {
        method: 'GET',
        path,
        token: settings.token,
      });
      if (pr.status < 200 || pr.status >= 300) return null;
      return {
        contentType: pr.headers['content-type'] || 'image/jpeg',
        declaredLen: pr.headers['content-length'] ?? null,
        bytes: pr.bodyBytes,
      };
    }
    const res = await fetch(`http://${host}:${settings.port}${path}`, {
      headers: { Authorization: `Bearer ${settings.token}` },
      signal,
    });
    if (!res.ok) return null;
    return {
      contentType: res.headers.get('Content-Type') || 'image/jpeg',
      declaredLen: res.headers.get('Content-Length'),
      bytes: new Uint8Array(await res.arrayBuffer()),
    };
  } catch {
    return null;
  }
}

/**
 * Album art for a player's current track, as a base64 `data:` URI for <Image>.
 * Fetches from the resolved host (§3b) with the bearer token (an <Image> URL
 * can't carry Authorization) and inlines the bytes, so nothing sensitive lands
 * in Fresco's disk cache. Resolves null on any failure / 404 (no art).
 */
export async function mediaArtSource(
  settings: ConnSettings,
  player: string,
  artKey: string,
): Promise<string | null> {
  const path = `/api/media/art?player=${encodeURIComponent(player)}&k=${encodeURIComponent(artKey)}`;
  const r = await binaryGet(settings, path);
  if (!r) return null;
  // Refuse an oversized body (plaintext: before reading; see binaryGet's note).
  if (isDeclaredTooLarge(r.declaredLen)) return null;
  // Backstop for a missing/dishonest Content-Length: stop rather than base64-
  // amplifying it ~1.33x and handing a giant string to <Image>.
  if (!isUsableBodySize(r.bytes.byteLength)) return null;
  return `data:${r.contentType};base64,${Buffer.from(r.bytes).toString('base64')}`;
}

/**
 * Fetch a Steam game's cover art as RAW BYTES (for Game Aura's app-side decode).
 * Same source as steamCoverSource — the box's OWN local Steam cache, so the phone
 * never contacts Steam or a CDN — but returns the bytes + content-type so the
 * caller can decode + sample them (lib/auraArt) rather than hand a URL to <Image>.
 * Bearer/ticket auth and the secure-vs-plaintext split are handled by binaryGet.
 * Resolves null on 404 (art not cached / older agent), an oversized body, or any
 * transport error, so the caller degrades to "no aura".
 */
export async function steamCoverBytes(
  settings: ConnSettings,
  appid: number,
  signal?: AbortSignal,
): Promise<{ contentType: string; bytes: Uint8Array } | null> {
  const path = `/api/steam/${encodeURIComponent(String(appid))}/cover`;
  const r = await binaryGet(settings, path, signal);
  if (!r) return null;
  if (isDeclaredTooLarge(r.declaredLen)) return null;
  if (!isUsableBodySize(r.bytes.byteLength)) return null;
  return { contentType: r.contentType, bytes: r.bytes };
}

/**
 * Fetch one live screen-preview frame from the resolved host (§3b) with bearer
 * auth, as a base64 data: URI for <Image>. Inlined (never a raw <Image> URL)
 * because the URL can't carry the token and frames are no-store — a frame may
 * show a password prompt, so nothing is written to Fresco's disk cache. null on
 * failure or 503 (capture failed). `t` cache-busts each frame.
 */
export async function screenFrameSource(
  settings: ConnSettings, signal?: AbortSignal,
): Promise<string | null> {
  const path = `/api/screen/frame?t=${Date.now()}`;
  const r = await binaryGet(settings, path, signal);
  if (!r) return null;
  // Same cap as album art, and it matters more here: the preview POLLS, so an
  // oversized frame gets a fresh chance at the phone's memory every tick.
  if (isDeclaredTooLarge(r.declaredLen)) return null;
  if (!isUsableBodySize(r.bytes.byteLength)) return null;
  return `data:${r.contentType};base64,${Buffer.from(r.bytes).toString('base64')}`;
}

/** One fetch attempt against a specific host. Throws ApiError on transport failure. */
/**
 * Adapt a PinnedResponse to the subset of the fetch `Response` shape that
 * request() consumes (status, ok, json(), text()) — so the pinned-TLS path drops
 * into the existing host-selection + error-handling flow unchanged.
 */
function pinnedToResponse(pr: PinnedResponse): Response {
  return {
    status: pr.status,
    ok: pr.status >= 200 && pr.status < 300,
    json: async () => JSON.parse(pr.body || 'null'),
    text: async () => pr.body,
  } as unknown as Response;
}

async function attempt(
  host: string,
  settings: ConnSettings,
  path: string,
  opts: {
    method?: 'GET' | 'POST' | 'DELETE';
    auth?: boolean;
    timeoutMs?: number;
    current?: () => boolean;
    body?: unknown;
  },
): Promise<Response> {
  if (opts.current && !opts.current()) throw new Error('Input retired');
  const { method = 'GET', auth = true, timeoutMs = TIMEOUT_MS, body } = opts;
  const controller = new AbortController();
  const abortTimer = setTimeout(() => controller.abort(), timeoutMs);
  // Hard deadline INDEPENDENT of fetch + AbortController. On Android, a fetch
  // whose DNS is stuck resolving a `.local` mDNS name can ignore
  // controller.abort() and never settle its promise — which froze callers (the
  // Fleet tab stuck forever at "probing…", and raceGet's Promise.any waiting on
  // a hostname path that never rejects). This timer guarantees the JS promise
  // always settles, so a stuck lookup degrades to a clean timeout + retry.
  // On the pinned path it is only a backstop: pinnedRequest's own deadline is
  // `timeoutMs` from the same moment (it covers queue wait + connect), so the
  // pool always settles first and never writes a request this call gave up on.
  let hardTimer: ReturnType<typeof setTimeout> | undefined;
  const hardDeadline = new Promise<never>((_, reject) => {
    hardTimer = setTimeout(
      () => reject(new ApiError('timeout', `Timed out after ${timeoutMs / 1000}s`)),
      timeoutMs + 1000,
    );
  });
  try {
    // Secure box (spec §2/P5): the bearer token rides a modulus-pinned TLS
    // socket, never a cleartext header. FAIL CLOSED — there is deliberately no
    // http fallback here, because a blocked/spoofed TLS port must NOT be allowed
    // to downgrade the token back onto the wire. (The pair paths and plainPing
    // are plaintext: pre-auth, no token. probeTarget on a secure box rides this
    // pinned path, so the pin itself vouches for the cached IP.)
    if (settings.secure && settings.pinModulus && settings.tlsPort) {
      const pr = await Promise.race([
        pinnedRequest(host, settings.tlsPort, settings.pinModulus, {
          method,
          path,
          current: opts.current,
          token: auth ? settings.token : undefined,
          body: body !== undefined ? JSON.stringify(body) : undefined,
          timeoutMs,
        }),
        hardDeadline,
      ]);
      return pinnedToResponse(pr);
    }
    const headers: Record<string, string> = {};
    if (auth) headers.Authorization = `Bearer ${settings.token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const fetchPromise = fetch(`${baseUrl({ host, port: settings.port })}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    return await Promise.race([fetchPromise, hardDeadline]);
  } catch (e: unknown) {
    if (e instanceof ApiError) throw e; // hard-deadline timeout, already shaped
    if (isPinnedTimeoutError(e)) {
      // The pinned pool's own deadline (queue wait + connect + reply). If the
      // request was never WRITTEN (expired in the queue / during connect, sent
      // === false), it definitely did not land, so surface it as unreachable so a
      // POST is shown as retryable instead of "may have landed" — a never-sent
      // POST can be retried with no double-send. A request that WAS written keeps
      // the plaintext-AbortError meaning ("still working", let the poll decide).
      if ((e as { sent?: boolean }).sent === false) {
        throw new ApiError('unreachable', 'Not sent — the box was busy; try again');
      }
      throw new ApiError('timeout', `Timed out after ${timeoutMs / 1000}s`);
    }
    if (isPinMismatchError(e)) {
      // A secure box presented an unexpected cert. Fail closed, do NOT retry over
      // plaintext; surface as unreachable so the reconnect loop keeps trying the
      // pinned transport (a re-pair is the real fix). The Console banner shows
      // this text verbatim, so say what to DO — a user reported weeks of
      // "generate a new token" without ever learning why.
      throw new ApiError(
        'unreachable',
        'This box’s security key changed — re-pair it to reconnect',
        undefined,
        undefined,
        'repair',
      );
    }
    if (e instanceof Error && e.name === 'AbortError') {
      throw new ApiError('timeout', `Timed out after ${timeoutMs / 1000}s`);
    }
    if (settings.secure && settings.pinModulus && settings.tlsPort) {
      // A secure box whose PINNED TLS port did not answer — distinct from the pin
      // MISMATCH handled above. The common cause is the box mid-update: the agent
      // restarts and its HTTPS listener re-binds a moment later (the agent
      // self-heals its listener), so this recovers on its own without a re-pair.
      // Still fail CLOSED — never downgrade the token to plaintext — but say
      // something the user can act on instead of a bare "unreachable" loop.
      //
      // Tell "restarting" apart from "up, but encryption is OFF": one bounded,
      // token-free plaintext ping (host, then the cached IP). A box that answers
      // as itself WITHOUT tls_port will never bring the secure link back on its
      // own — the user has to fix it or re-pair — and config_ok:false says why.
      // lastIp is validated (isValidLanIp) by normalizeBox before it is ever
      // stored, so it is safe to try as-is. plainPing is memoized per host for
      // PLAIN_PING_TTL_MS, so a burst of failures is not a burst of pings.
      const plain =
        (await plainPing(settings.host, settings)) ??
        (settings.lastIp ? await plainPing(settings.lastIp, settings) : null);
      if (plain && !plain.tls_port) {
        throw new ApiError(
          'unreachable',
          plain.config_ok === false
            ? 'This box’s settings file is broken, so it turned encryption off — fix it on the box, or re-pair'
            : 'Box is up but encryption is off — run couchside tls status on the box, or re-pair',
          undefined,
          undefined,
          'secure_down',
        );
      }
      throw new ApiError('unreachable', 'Secure link down — the box may be restarting');
    }
    throw new ApiError('unreachable', 'Box unreachable: network error');
  } finally {
    clearTimeout(abortTimer);
    if (hardTimer) clearTimeout(hardTimer);
  }
}

const PROBE_TIMEOUT_MS = 2500;

/**
 * Head start given to the cached-IP path before the hostname attempt joins the
 * race (see raceGet). Android mDNS resolution was measured at ~1.6s, the
 * probe + request on a live cached IP at ~40ms — so when the IP is good the
 * hostname fetch never even starts.
 */
const GET_RACE_STAGGER_MS = 250;

/**
 * Happy-Eyeballs for idempotent GETs: race the cached IP (identity-probed
 * first, so the bearer token still never goes to an unproven address) against
 * the configured hostname, staggered so the fast path usually wins alone.
 * Once the IP probe has PROVEN the box, the hostname joins only if the IP
 * request itself fails (raceIpFirst in boxRoute.ts has the full rule and the
 * 2026-09-26 network that needed it).
 * Safe only for GETs — a double-send of a POST could run an action twice.
 * Returns the first success; if both fail, throws the hostname path's error
 * (it matches what the single-attempt flow would have reported).
 */
async function raceGet(
  settings: ConnSettings,
  path: string,
  opts: { method?: 'GET' | 'POST' | 'DELETE'; auth?: boolean; timeoutMs?: number; body?: unknown },
  fallbackIp: string,
): Promise<{ res: Response; usedHost: string }> {
  return raceIpFirst({
    staggerMs: GET_RACE_STAGGER_MS,
    // The pinned handshake verifies identity before sending any HTTP bytes.
    // A separate ping on that same serial socket doubles queued traffic and
    // can time out before an otherwise healthy status request even starts.
    // Plaintext connections still require the explicit identity probe.
    probeIp: () => connIsPinned(settings) ? Promise.resolve(true) : probeTarget(fallbackIp, settings),
    viaIp: async () => ({ res: await attempt(fallbackIp, settings, path, opts), usedHost: fallbackIp }),
    viaHost: async () => ({ res: await attempt(settings.host, settings, path, opts), usedHost: settings.host }),
  });
}

/**
 * Unauthenticated plaintext /api/ping to `host`, returned only if it answers AS
 * this box (pingMatchesBox). Never sends the bearer token. Null on any failure.
 *
 * Exists for ONE diagnosis: a box we hold a TLS pin for stops answering on its
 * HTTPS port. "Restarting" and "up, but encryption is off" look identical from
 * the pinned transport, and only the second needs the user to act — MEASURED:
 * an invalid config.json makes the agent come up plaintext-only, and the phone
 * used to say "may be restarting" indefinitely.
 */
async function plainPing(host: string, settings: ConnSettings): Promise<Ping | null> {
  return plainPingMemo(`${settings.host}|${host}:${settings.port}`, async () => {
    try {
      // PLAINTEXT, and it has to be: `secure: false` keeps attempt() off the
      // pinned path. Until 2026-09-26 this passed the secure settings through, so
      // the "plaintext" ping went over the pinned transport and, when that
      // failed, re-entered attempt()'s own secure-failure branch, which called
      // plainPing again: an unbounded connect loop against a host that refuses
      // (measured with a fake socket: a POST that never settled, ~35k hostname
      // connects in 1.5 s). auth:false, so the token is never on this request.
      const res = await attempt(host, { ...settings, secure: false }, '/api/ping', {
        auth: false,
        timeoutMs: PROBE_TIMEOUT_MS,
      });
      if (!res.ok) return null;
      const body: unknown = await res.json();
      return pingMatchesBox(body, settings.host) ? (body as Ping) : null;
    } catch {
      return null;
    }
  });
}

/** How long one plainPing answer (including "no answer") is reused per host. */
const PLAIN_PING_TTL_MS = 5000;
const plainPingMemo = ttlMemo<Ping | null>(PLAIN_PING_TTL_MS);

/**
 * Unauthenticated identity probe: does `host` answer /api/ping AS this box
 * (see pingMatchesBox)? Never sends the bearer token. False on any failure.
 */
async function probeTarget(host: string, settings: ConnSettings): Promise<boolean> {
  try {
    const res = await attempt(host, settings, '/api/ping', {
      auth: false,
      timeoutMs: PROBE_TIMEOUT_MS,
    });
    if (!res.ok) return false;
    return pingMatchesBox(await res.json(), settings.host);
  } catch {
    return false;
  }
}

async function request<T>(
  settings: ConnSettings,
  path: string,
  opts: {
    method?: 'GET' | 'POST' | 'DELETE';
    auth?: boolean;
    timeoutMs?: number;
    current?: () => boolean;
    body?: unknown;
    // Skip the probe-first dance and send ONE attempt straight to the
    // poll-proven host. For rapid, recoverable POSTs (TV nav keys) only —
    // see the branch below.
    fastPath?: boolean;
  } = {},
): Promise<T> {
  // Cached-IP fallback: keeps the app working when mDNS breaks (SteamOS Game
  // Mode) but the box is still up. The fallback target must first prove via
  // an unauthenticated ping that it IS this box (pingMatchesBox). A DHCP
  // lease that wandered to another machine gets neither the bearer token nor
  // a misleading 401.
  const method = opts.method ?? 'GET';
  const fallback =
    settings.lastIp && settings.lastIp !== settings.host ? settings.lastIp : undefined;

  let res: Response;
  let usedHost = settings.host;
  if (opts.fastPath) {
    // TV nav keys: the normal POST path pings the box to pick a target BEFORE
    // sending, because a POST can't be safely retried. That doubles the
    // round-trips on every D-pad press, which is why TV control felt sluggish
    // next to box control (a single WebSocket frame). A nav key is different
    // from a reboot: it is a single send to the host the poll already proved
    // reachable, and if that host went stale in the gap since the last poll the
    // worst case is one dropped press, recovered by the next one. So skip the
    // probe and send straight there.
    usedHost = resolveEffectiveHost(settings);
    res = await attempt(usedHost, settings, path, opts);
  } else if (method !== 'GET' && fallback && connIsPinned(settings)) {
    // TLS authenticates the destination before HTTP bytes are written. Send
    // once to the cached IPv4 address; don't probe an unusable mDNS/IPv6 route
    // before every control command. Never retry a possibly delivered POST.
    usedHost = fallback;
    res = await attempt(fallback, settings, path, opts);
  } else if (method === 'GET' && fallback) {
    // Idempotent + a cached IP known: race both addresses (IP-first, see
    // raceGet). Double-delivery is harmless for a GET, and this removes the
    // ~1.6s mDNS resolution from every status poll / list fetch.
    ({ res, usedHost } = await raceGet(settings, path, opts, fallback));
  } else if (method === 'GET' || !fallback) {
    // Single known address (or non-GET without a fallback): one plain attempt.
    // No retry here: React Native's fetch reports "connection lost after the
    // request was delivered" identically to "never connected", so a re-sent
    // POST could run an action (reboot!) twice.
    res = await attempt(settings.host, settings, path, opts);
  } else {
    // Non-idempotent (POST/DELETE): pick the working target FIRST with cheap
    // ping probes, then send the request EXACTLY ONCE, never retried.
    let target = settings.host;
    if (!(await probeTarget(settings.host, settings))) {
      if (await probeTarget(fallback, settings)) target = fallback;
      // else: send to the configured host anyway and surface its real error.
    }
    usedHost = target;
    res = await attempt(target, settings, path, opts);
  }

  // Remember which host actually answered (any HTTP status proves it IS this
  // box and is reachable), so binary fetches — Steam cover art, album art, later
  // screen frames — can target the SAME host instead of a blind settings.host
  // that mDNS may have stopped resolving. (§3b resolved-host.)
  lastGoodHost.set(hostKey(settings), usedHost);

  if (res.status === 401) {
    throw new ApiError('unauthorized', 'Unauthorized: check token');
  }
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    let errBody: unknown;
    try {
      const body = (await res.json()) as { error?: string };
      if (body && typeof body.error === 'string') detail = `${detail}: ${body.error}`;
      // Keep the whole object: some refusals (Decky 409/503) carry fields the
      // UI acts on beyond `error`. Only a parsed JSON OBJECT is kept.
      if (body && typeof body === 'object') errBody = body;
    } catch {
      // non-JSON body; keep the status line
    }
    throw new ApiError('http', detail, res.status, errBody);
  }

  try {
    return (await res.json()) as T;
  } catch {
    throw new ApiError('http', 'Invalid JSON in response');
  }
}

// ---------- PIN pairing (unauthenticated box enrollment) ----------

export type PairStartResult = { ok: boolean; ttl?: number; error?: string };
export type PairFinishResult = { ok: boolean; token?: string; port?: number; error?: string };

/**
 * Hit a box directly by ip:port with NO bearer token — the PIN-pairing routes
 * are the box's only unauthenticated POSTs (the phone has no token yet). Reads
 * the JSON body for both 200 and the 4xx error cases.
 */
async function unauthPost<T>(
  ip: string,
  port: number,
  path: string,
  body: unknown,
  timeoutMs: number,
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`http://${ip}:${port}${path}`, {
      method: 'POST',
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    return (await res.json()) as T;
  } catch (e: unknown) {
    if (e instanceof Error && e.name === 'AbortError') {
      throw new ApiError('timeout', `Timed out after ${timeoutMs / 1000}s`);
    }
    throw new ApiError('unreachable', 'Box unreachable: network error');
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Start PIN pairing: the box mints a PIN and displays it on ITS OWN screen.
 * Returns the TTL; the PIN is never sent over the network. Agent >= 2.9.12.
 */
export function pairStart(ip: string, port: number): Promise<PairStartResult> {
  return unauthPost<PairStartResult>(ip, port, '/api/pair/start', undefined, 8000);
}

/**
 * Finish PIN pairing: submit the PIN shown on the box. On success returns the
 * box token (to store) and its port; on a wrong/expired/locked PIN, `ok:false`
 * with a reason.
 */
export function pairFinish(ip: string, port: number, pin: string): Promise<PairFinishResult> {
  return unauthPost<PairFinishResult>(ip, port, '/api/pair/finish', { pin }, 8000);
}

/**
 * Plugin-op routes, keyed by the op LITERAL. The app-side mirror of the agent's
 * `_DECKY_PLUGIN_OPS` dict (CLAUDE.md §3 rule 1): a caller can only ever pick
 * one of two fixed paths — nothing is interpolated into the URL.
 */
const DECKY_PLUGIN_OP_PATH = {
  uninstall: '/api/decky/plugins/uninstall',
  reload: '/api/decky/plugins/reload',
} as const;

// ---------- Couchside-Ports ----------

/** One entry in the Couchside-Ports catalogue (GET /api/ports). The agent holds
 *  the authoritative, frozen catalogue; this is its public, phone-facing view.
 *  Engines are redistributable; `requires_user_files` ports always have the
 *  player supply their own game dump (`user_files_prompt` says how). */
export type Port = {
  id: string;
  name: string;
  category: string;
  description: string;
  platforms: string[];
  arch: string;
  requires_user_files: boolean;
  user_files_prompt: string | null;
  setup_flow: string[];
  /** The port's installed_check path exists on the box right now. */
  installed: boolean;
};

/** The current (or last) port install/uninstall job the app polls for progress. */
export type PortInstallJob = {
  id: string;
  mode: 'install' | 'uninstall';
  running: boolean;
  started: number;
  finished: number | null;
  exit_code: number | null;
  /** null while running; true/false once finished. */
  ok: boolean | null;
  requires_user_files: boolean;
  user_files_prompt: string | null;
  /** Tail of the install transcript (newest last). */
  lines: string[];
};

export type PortsState = {
  ports: Port[];
  /** The on-box opt-in (`couchside allow-ports on`) is set — installs are allowed. */
  allowed: boolean;
  install: PortInstallJob | null;
};

/** POST /api/ports/install|uninstall result (additive; fields present per outcome). */
export type PortActionResult = {
  started?: boolean;
  id?: string;
  mode?: 'install' | 'uninstall';
  mock?: boolean;
  /** The box has not opted in yet (403) — surface the `allow-ports on` step. */
  needs_optin?: boolean;
  running?: boolean;
  requires_user_files?: boolean;
  user_files_prompt?: string | null;
  error?: string;
  exit_code?: number;
  log?: string;
  lines?: string[];
};

export const api = {
  controllers(settings: ConnSettings, command: ControllerAction | undefined,
    current: () => boolean): Promise<unknown> {
    if (!connIsPinned(settings) || !settings.token || !current()) throw new Error('Secure pairing required.');
    // A second read could invalidate the displayed choices. Send every request
    // once to the address proven by status, with no probe, fallback or retry.
    return request(settings, '/api/controllers', {
      method: command ? 'POST' : 'GET', body: command && controllerBody(command),
      current, timeoutMs: 8000, fastPath: true,
    });
  },

  portalAddon(settings: ConnSettings, command: PortalCommand | undefined,
    current: () => boolean): Promise<unknown> {
    if (!connIsPinned(settings) || !settings.token) throw new Error('Secure pairing required.');
    const { path, body } = portalRequest(command);
    // Keep requests and PIN verification on the address that answered status.
    // As with Virtual Controller, a write is never retried.
    return request(settings, path, {
      method: body ? 'POST' : 'GET', body, current, timeoutMs: 12000, fastPath: !!body,
    });
  },

  async portalHeadless(settings: ConnSettings, command: SetupCommand, current: () => boolean,
    grant?: RequestGrant): Promise<unknown> {
    const { path, body } = headlessRequest(settings, command, grant);
    // The pinned transport checks ownership again immediately before writing.
    // A pending cancellation can only end the original session after blur.
    const valid = command.action === 'authorize' ? current : command.action === 'cancel'
      ? () => current() && Date.now() < grant!.expires
      : () => current() && grant!.valid(settings);
    if (!valid()) throw new Error('Setup is no longer active.');
    return request(settings, path, { method: 'POST', body, current: valid, timeoutMs: 12000, fastPath: true });
  },

  virtualController(settings: ConnSettings, body: ControllerCommand | undefined,
    current: () => boolean): Promise<unknown> {
    if (!connIsPinned(settings) || !settings.token) throw new Error('Secure pairing required.');
    const timeoutMs = body?.action === 'prepare' ? 60000 : body?.action === 'pair' ? 30000 : 15000;
    return request(settings, '/api/virtual-controller', {
      // Use the address that answered Check, even if a saved IP is stale.
      // A write is sent once and always goes through the pinned connection.
      method: body ? 'POST' : 'GET', body, current, timeoutMs, fastPath: !!body,
    });
  },

  async tvPointer(settings: ConnSettings, op: 'move'|'click'|'stop', dx?: number, dy?: number, current?: () => boolean): Promise<void> {
    const r = await request<{ok:boolean}>(settings, '/api/tv/webos/pointer', {method:'POST',current,body:{op,dx:dx===undefined?undefined:Math.round(dx),dy:dy===undefined?undefined:Math.round(dy)}});
    if(!r.ok) throw new Error('TV pointer disconnected');
  },
  async airMouseCursor(settings: ConnSettings, enabled: boolean, lease: string, size = 192): Promise<void> {
    const r = await request<{ok: boolean}>(settings, '/api/air-mouse/cursor', { method: 'POST', body: { enabled, lease, size } });
    if (!r.ok) throw new Error('Large cursor unavailable');
  },
  airMouseShow(settings: ConnSettings): Promise<{ ok: boolean; requested: boolean }> {
    return request(settings, '/api/air-mouse/show', { method: 'POST' });
  },
  /** Stream a local file to the box's drop dir (POST /api/upload, agent >= 2.9.54). */
  uploadFile,
  /** Unauthenticated reachability probe. */
  ping(settings: ConnSettings): Promise<Ping> {
    return request<Ping>(settings, '/api/ping', { auth: false });
  },

  async status(settings: ConnSettings): Promise<Status> {
    const s = await request<Status>(settings, '/api/status');
    // Cache caps so the optional-feature probes can skip dead requests (see
    // lastCaps). Only overwrite when present, so a momentary old-agent reply
    // never clears a good entry.
    if (s.caps) lastCaps.set(hostKey(settings), s.caps);
    return s;
  },

  units(settings: ConnSettings): Promise<{ units: Unit[] }> {
    return request<{ units: Unit[] }>(settings, '/api/units');
  },

  journal(settings: ConnSettings, unit: string, scope: UnitScope, lines = 100): Promise<Journal> {
    const q = new URLSearchParams({
      unit,
      lines: String(lines),
      scope,
    });
    return request<Journal>(settings, `/api/journal?${q.toString()}`);
  },

  actions(settings: ConnSettings): Promise<{ actions: ActionInfo[] }> {
    return request<{ actions: ActionInfo[] }>(settings, '/api/actions');
  },

  runAction(settings: ConnSettings, id: string, current?: () => boolean): Promise<ActionResult> {
    // Actions block server-side for up to 15s (e.g. `systemctl restart sddm`);
    // outlive that so a slow-but-successful action isn't reported as a timeout.
    return request<ActionResult>(settings, `/api/actions/${encodeURIComponent(id)}`, {
      method: 'POST',
      current,
      timeoutMs: 20000,
    });
  },

  // ---------- launchers ----------

  steamUninstall(settings: ConnSettings, id: string): Promise<{ ok: boolean; state: 'requested'; id: string }> {
    return request(settings, '/api/steam/uninstall', { method: 'POST', body: { id, confirm: true } });
  },

  /** List discovered Steam games + user-defined custom launchers. */
  launchers(
    settings: ConnSettings,
  ): Promise<{ launchers: Launcher[]; create_enabled?: boolean }> {
    // create_enabled: may the phone POST /api/launchers to create a launcher?
    // Additive; agents before it omit the field (undefined), which the UI reads
    // as "unknown, leave Add enabled" -- only an explicit false hides it.
    return request<{ launchers: Launcher[]; create_enabled?: boolean }>(
      settings,
      '/api/launchers',
    );
  },

  /**
   * Owned-but-uninstalled Steam games (agent >= 2.9.73, gated by caps.steaminstall).
   * Since agent 2.9.76 each entry may carry name + type, parsed OFFLINE from
   * Steam's own appinfo.vdf on the box (measured 100% coverage of a real 1101-app
   * library) — the app seeds its details index from these so the whole library
   * renders instantly instead of trickling through the rate-limited store API
   * (~200/5min; an 1101-app library showed 88 games after days). The store lookup
   * remains as enrichment for what appinfo lacks (genres, release year). Older
   * agents send appids only; the store path still covers those. Art comes from
   * coverArt(appid). Probe-and-appear: null on 404 hides the section. To INSTALL
   * one, call launch(settings, `install:${appid}`) — the agent gates it against
   * this same set and hands steam://install to the client.
   */
  installable(
    settings: ConnSettings,
  ): Promise<{ games: InstallableGame[]; count: number } | null> {
    return probeOrNull(
      request<{ games: InstallableGame[]; count: number }>(
        settings, '/api/steam/installable'));
  },

  /**
   * Setup → Utilities: the box's one-click hardware/setup helpers + their live
   * state (agent >= 2.9.74, cap `utilities`). Read-only probe-and-appear: null on a
   * 404 hides the section. The app ALSO gates the section behind the opt-in
   * `utilitiesEnabled` pref, so a firmware-flashing surface never shows unasked.
   */
  utilities(settings: ConnSettings): Promise<{ utilities: Utility[] } | null> {
    return probeOrNull(request<{ utilities: Utility[] }>(settings, '/api/utilities'));
  },

  // ---------- Couchside-Ports ----------

  /**
   * The Couchside-Ports catalogue + on-box opt-in flag + the current/last
   * install job (agent >= 2.9.x). Probe-and-appear: null on a 404 (older agent)
   * hides the whole Ports surface. The AGENT owns the catalogue as its install
   * allowlist; the phone only ever sends a port `id` back to install/uninstall.
   * Polled fast while `install.running` so progress paints without a refresh.
   */
  ports(settings: ConnSettings): Promise<PortsState | null> {
    return probeOrNull(request<PortsState>(settings, '/api/ports'));
  },

  /**
   * Start a port install on the box (frozen id -> frozen bootstrap URL; the app
   * never names a URL or command). LONG timeout: the box fetches the small
   * bootstrap synchronously before it answers `started`, then the engine
   * AppImage downloads in a detached child the app watches via api.ports().
   * 403 `needs_optin` until the owner runs `couchside allow-ports on`; the port
   * ships the engine only, so the player still supplies their own game dump.
   */
  installPort(settings: ConnSettings, id: string): Promise<PortActionResult> {
    return request<PortActionResult>(
      settings, '/api/ports/install', { method: 'POST', body: { id }, timeoutMs: 60000 });
  },

  /** Remove an installed port (same frozen-id -> frozen uninstall-bootstrap path). */
  uninstallPort(settings: ConnSettings, id: string): Promise<PortActionResult> {
    return request<PortActionResult>(
      settings, '/api/ports/uninstall', { method: 'POST', body: { id }, timeoutMs: 60000 });
  },

  /**
   * Run a Utilities tenant's state-changing action (agent >= 2.9.75), e.g.
   * runUtility(settings, 'openpuck') to flash a plugged-in board. The id is
   * looked up in the agent's frozen run-allowlist; a non-runnable id (e.g. 'cec',
   * whose enable is an install-time step) 404s. Returns the standard ActionResult.
   *
   * LONG timeout on purpose: the OpenPuck flash blocks the response for the whole
   * UF2 write (the bootloader burns ~376KB to nRF flash, several seconds). The
   * default 4s timeout aborted the request mid-flash and reported "could not
   * reach the box" for a flash that SUCCEEDED (observed on hardware 2026-08-08)
   * — the worst kind of wrong.
   */
  runUtility(
    settings: ConnSettings,
    id: string,
    variant?: 'pinned' | 'latest',
    opts?: {
      /**
       * Decky tenant only (agent >= 2.9.105): which loader op to start. An enum the
       * agent checks against its frozen `_DECKY_LOADER_OPS`; the unit it starts is
       * looked up from that value, never built from it. Omitted for every other
       * tenant — agents that ignore the query are unaffected.
       */
      op?: 'install' | 'uninstall';
      /** Inspected OpenPuck only. This is a USB serial, never an image path. */
      expected_serial?: string;
    },
  ): Promise<ActionResult & DeckyRunResult & { verified_serial?: string }> {
    // `variant` is an allowlisted enum the agent validates (pinned | latest); it is
    // sent only for openpuck's opt-in "flash newer" and defaults to pinned server-
    // side when omitted, so old agents (which ignore the query) keep working.
    const params: string[] = [];
    if (variant) params.push(`variant=${encodeURIComponent(variant)}`);
    if (opts?.op) params.push(`op=${encodeURIComponent(opts.op)}`);
    if (opts?.expected_serial !== undefined) {
      if (id !== 'openpuck' || typeof opts.expected_serial !== 'string' || !/^[A-Z0-9]{1,16}$/.test(opts.expected_serial)) {
        throw new Error('Invalid receiver serial.');
      }
      params.push(`expected_serial=${encodeURIComponent(opts.expected_serial)}`);
    }
    const q = params.length ? `?${params.join('&')}` : '';
    return request<ActionResult & DeckyRunResult>(
      settings, `/api/utilities/${encodeURIComponent(id)}/run${q}`,
      { method: 'POST', timeoutMs: 60000 });
  },

  /**
   * Decky Loader state (agent >= 2.9.105). THE probe for the whole Decky
   * surface: null on 404 (no Steam root, non-Linux, or older agent) hides the
   * Setup card, the Utilities row and the /decky screen. Memoised box-side
   * (<500 ms) so the 2 s poll during a loader op is cheap.
   */
  steamThemes(settings: ConnSettings): Promise<SteamThemesState | null> {
    return probeOrNull(request<SteamThemesState>(settings, '/api/steam/themes'));
  },
  saveSteamTheme(settings: ConnSettings, value: Partial<SteamThemeSettings>): Promise<SteamThemesState> {
    return request<SteamThemesState>(settings, '/api/steam/themes', { method: 'POST', body: value });
  },

  deckyLoader(settings: ConnSettings): Promise<DeckyLoader | null> {
    return probeOrNull(request<DeckyLoader>(settings, '/api/decky/loader'));
  },

  /** Local status only. The device checks GitHub on explicit user request. */
  couchsidePlugin(settings: ConnSettings): Promise<PanelStatus | null> {
    return probeOrNull(request<PanelStatus>(settings, '/api/decky/couchside').then(status => {
      // Only HTTP 404 can identify a legacy service. Never offer a manual
      // installation because an agent returned a malformed success payload.
      if (!status || typeof status.pin_required !== 'boolean' || typeof status.busy !== 'boolean' ||
          (status.installed !== null && typeof status.installed !== 'string')) {
        throw new Error('Unexpected plugin status.');
      }
      return status;
    }));
  },

  couchsidePluginOp(settings: ConnSettings, body: PanelCommand, current: () => boolean): Promise<PanelReply> {
    return request<PanelReply>(settings, '/api/decky/couchside', {
      method: 'POST', body, current, timeoutMs: 25000,
    });
  },

  /** Tail of the loader install/uninstall transcript (constant box-side path).
   *  `n` is clamped 1..400 by the agent. [] on older agents / no run yet. */
  deckyLoaderLog(settings: ConnSettings, n = 80): Promise<string[]> {
    const lines = Math.max(1, Math.min(400, Math.floor(n)));
    return request<{ lines: string[] }>(settings, `/api/decky/loader/log?n=${lines}`)
      .then((r) => (Array.isArray(r?.lines) ? r.lines : []))
      .catch(() => []);
  },

  /**
   * Ask the box for Decky's own version info (one bounded WS call, cached 6 h
   * box-side). Marker-gated: 403 without `couchside allow-decky on`, 409 while
   * busy, 503 when the loader is down. Read-only — never updates anything;
   * Repair is the one update path (spec §11).
   */
  deckyLoaderCheck(settings: ConnSettings): Promise<DeckyLoader['loader_update']> {
    // The agent WRAPS it: POST /api/decky/loader/check answers
    // `{ok, loader_update:{...}, cached}` (spec §6), not the bare block. Unwrap
    // to loader_update so `.updatable`/`.remote`/`.current` are read from the
    // right object — reading them on the envelope made them all undefined and
    // the screen always said "up to date" even right after learning of an update.
    return request<{ ok?: boolean; loader_update: DeckyLoader['loader_update']; cached?: boolean }>(
      settings, '/api/decky/loader/check', { method: 'POST', timeoutMs: 8000 },
    ).then((r) => (r ? r.loader_update ?? null : null));
  },

  /**
   * Installed plugins, listed from the box's filesystem (agent >= 2.9.105,
   * Phase B). Null on 404 — a Phase A agent lacks this route and the Setup
   * card renders without its "N plugin updates" line, otherwise unchanged.
   */
  deckyPlugins(settings: ConnSettings): Promise<DeckyPluginsList | null> {
    return probeOrNull(request<DeckyPluginsList>(settings, '/api/decky/plugins'));
  },

  /**
   * The store catalogue as the BOX last fetched it (never fetched on demand —
   * a cold cache answers `{available:false, fetching:true}` and the app re-polls).
   * ~200 KB normalised list; search and sort happen on the phone
   * (lib/deckyPlugins.ts), so no free text ever reaches the box.
   */
  deckyStore(settings: ConnSettings): Promise<DeckyStore | null> {
    return probeOrNull(request<DeckyStore>(settings, '/api/decky/store', { timeoutMs: 8000 }));
  },

  /** Ask the box to re-fetch the store in the background (>= 60 s apart). Marker-gated. */
  deckyStoreRefresh(
    settings: ConnSettings,
  ): Promise<{ refreshed: boolean; fetching: boolean; fetched_at: number | null }> {
    return request<{ refreshed: boolean; fetching: boolean; fetched_at: number | null }>(
      settings, '/api/decky/store/refresh', { method: 'POST' });
  },

  /**
   * Image source for a store plugin's icon, proxied and cached by the BOX (the
   * phone never contacts the Decky CDN — README's "never talks to anything
   * except your service"). Same auth carriage as steamCoverSource: a TLS ticket
   * on a secure box, else the token in both the header and the query because
   * Android's <Image> drops source.headers (measured). `id` is the store id the
   * agent looked up in its own cache; the path segment is digits-only there.
   */
  deckyIconUrl(settings: ConnSettings, id: number): ImageSource {
    const host = resolveEffectiveHost(settings);
    const path = `/api/decky/store/icon/${Math.trunc(id)}`;
    if (settings.secure && settings.pinModulus && settings.tlsPort) {
      ensureImageTicket(settings, host);
      const t = getImageTicket(host, settings.port);
      const base = `http://${host}:${settings.port}${path}`;
      return { uri: t ? `${base}?ticket=${encodeURIComponent(t)}` : base };
    }
    const qs = `?token=${encodeURIComponent(settings.token)}`;
    return {
      uri: `${baseUrl({ host, port: settings.port })}${path}${qs}`,
      headers: { Authorization: `Bearer ${settings.token}` },
    };
  },

  /**
   * Install / update / reinstall / downgrade a STORE plugin by its store id —
   * the only thing the phone names. The agent resolves the entry in its own
   * cache, builds the artifact URL, computes install_type and hands Decky the
   * hash it will sha256-check. Returns the queued JOB (poll deckyJobs()): the
   * reply comes back before Decky finishes, so a client timeout here is never
   * a failure (the poll is the truth). 403 needs opt-in · 404 unknown id ·
   * 409 busy/protected/loader_stopped · 422 no verifiable hash · 503 loader_down
   * / store_unavailable — all readable via ApiError.body.
   */
  deckyInstall(
    settings: ConnSettings,
    id: number,
  ): Promise<{ ok: boolean; job: DeckyJob | null; steam_ui_up?: boolean }> {
    return request<{ ok: boolean; job: DeckyJob | null; steam_ui_up?: boolean }>(
      settings, '/api/decky/plugins/install', { method: 'POST', body: { id }, timeoutMs: 8000 });
  },

  /**
   * Uninstall or reload ONE installed plugin by its plugin.json name. The route
   * is chosen from a frozen map by the op literal (never interpolated); the name
   * must be a member of the agent's on-disk listing or it 404s with no socket
   * opened. Both are JOBS like install (Decky's stop can take 6 s, longer than
   * the 4 s request timeout — an inline reply would report a completed op as a
   * failure, the hardware-observed OpenPuck shape).
   */
  deckyPluginOp(
    settings: ConnSettings,
    op: 'uninstall' | 'reload',
    name: string,
  ): Promise<{ ok: boolean; job: DeckyJob | null; steam_ui_up?: boolean }> {
    const path = DECKY_PLUGIN_OP_PATH[op];
    return request<{ ok: boolean; job: DeckyJob | null; steam_ui_up?: boolean }>(
      settings, path, { method: 'POST', body: { name }, timeoutMs: 8000 });
  },

  /** The current/last plugin job from the box's disk record (null = none). */
  deckyJobs(settings: ConnSettings): Promise<{ job: DeckyJob | null } | null> {
    return probeOrNull(request<{ job: DeckyJob | null }>(settings, '/api/decky/jobs'));
  },

  /**
   * OPT-IN "check for newer OpenPuck firmware" (agent >= 2.9.77): the fork's newest
   * release vs the build the box pins. Read-only, cached box-side; resolves null on
   * a 404 so older agents simply don't show the control. Calling this NEVER flashes
   * anything — flashing a newer build is a separate, explicit
   * runUtility(settings, 'openpuck', 'latest').
   */
  openpuckDevice(settings: ConnSettings, op: 'inspect' | 'test' | 'prepare_pair' | 'pair' | 'bootloader' | 'pairings' | 'edit_pairing',
    body: { serial?: string; confirmation?: string } | (import('./openpuck').PairingEdit & { confirmation: string })): Promise<import('./openpuck').PuckResult | null> {
    return probeOrNull(request<import('./openpuck').PuckResult>(settings,
      `/api/utilities/openpuck/device/${op}`, { method: 'POST', body, timeoutMs: 75000 }));
  },

  openpuckLatest(settings: ConnSettings): Promise<OpenpuckLatest | null> {
    return probeOrNull(
      request<OpenpuckLatest>(settings, '/api/utilities/openpuck/latest'));
  },

  /**
   * In-progress Steam downloads/updates. Probe-and-appear: resolves null on a
   * 404 (agent < 2.8 or no route) so the Launch tab hides the section; a 200
   * with an empty list also means "nothing pending".
   */
  downloads(
    settings: ConnSettings,
    caps: BoxCaps | undefined = cachedCaps(settings),
  ): Promise<Downloads | null> {
    return probeGated(caps?.steam, () =>
      probeOrNull(request<Downloads>(settings, '/api/downloads')));
  },

  /**
   * Steam Remote Play host + game list (agent >= 2.9.23). Probe-and-appear:
   * null on a 404 (older agent, or the box has never streamed from a host) so
   * the Launch tab hides the "Stream from PC" section. Launch a game with
   * launch(settings, `stream:${appid}`).
   */
  /**
   * Steam's settings panels, as deep links (agent >= 2.9.31). Probe-and-appear:
   * null on a 404 (older agent, or a box with no Steam) so the section hides.
   */
  steamMenus(
    settings: ConnSettings,
    caps: BoxCaps | undefined = cachedCaps(settings),
  ): Promise<SteamMenus | null> {
    return probeGated(caps?.steammenus, () =>
      probeOrNull(request<SteamMenus>(settings, '/api/steam/menus')));
  },

  /** Open one Steam settings panel on the box's own screen. */
  openSteamMenu(settings: ConnSettings, id: string): Promise<{ ok: boolean }> {
    return request<{ ok: boolean }>(settings, '/api/steam/menus', {
      method: 'POST',
      // request() stringifies this itself — passing a string here double-
      // encodes it and the agent rejects the body as 'not a JSON object'.
      body: { id },
    });
  },

  /**
   * Navigate the Steam UI to a known destination (agent >= 2.9.42).
   *
   * Exists so the search button has a KNOWN starting screen before it walks a
   * fixed key path. MEASURED on a Legion Go S: the same key path fired from the
   * wrong screen opens Steam's sidebar menu instead of search, so anchoring is
   * not optional polish — it is what makes the feature work twice in a row.
   *
   * Resolves false on an older agent (404) rather than throwing, so the caller
   * can skip the key walk instead of blindly sending arrows.
   */
  /**
   * Tail of the box-side installer transcript (agent >= 2.9.43).
   *
   * The installer has always written this file; nothing read it, so the app sat
   * on a canned "this can take a minute" while the box knew exactly which step
   * it was on. Resolves [] on an older agent (404) or while the box is
   * restarting mid-update — both are expected, not errors.
   */
  updateLog(settings: ConnSettings): Promise<string[]> {
    return request<{ lines: string[] }>(settings, '/api/update/log')
      .then((r) => (Array.isArray(r?.lines) ? r.lines : []))
      .catch(() => []);
  },

  /**
   * Ask the running game to close (agent >= 2.9.43).
   *
   * Sends NO body on purpose: the agent resolves what is running itself. The
   * app cannot name a process, which is what stops this from being a remote
   * kill-anything primitive. Do not "helpfully" start passing the appid.
   *
   * Resolves false on 409 (nothing running) or on an older agent, so the caller
   * can just refresh rather than treat it as an error.
   */
  stopGame(settings: ConnSettings): Promise<boolean> {
    return request<{ stopped: boolean }>(settings, '/api/game/stop', { method: 'POST' })
      .then((r) => !!r?.stopped)
      .catch(() => false);
  },

  /**
   * Navigate the Steam UI to a known destination (agent >= 2.9.42).
   *
   * Resolves to the agent's `ok` on a 200, and THROWS on every failure — a
   * 404 (route missing, agent too old to support search) no differently from a
   * transient timeout/5xx. It deliberately does NOT `.catch(() => false)` any
   * more: that collapsed "agent can't do this" and "box was briefly
   * unreachable" into one `false`, so a single dropped Search tap hid the
   * button for the rest of the app session on every box. The caller tells the
   * two apart by `ApiError.status === 404` (see pad.tsx steamSearch).
   */
  steamGoto(settings: ConnSettings, id: 'home'): Promise<boolean> {
    return request<{ ok: boolean }>(settings, '/api/steam/goto', {
      method: 'POST',
      body: { id },
    }).then((r) => !!r?.ok);
  },

  steamlink(
    settings: ConnSettings,
    caps: BoxCaps | undefined = cachedCaps(settings),
  ): Promise<SteamLink | null> {
    return probeGated(caps?.steamlink, () =>
      probeOrNull(request<SteamLink>(settings, '/api/steamlink')));
  },

  /**
   * Live "what's running now" gaming card (agent >= 2.9.25). Probe-and-appear:
   * null on a 404 (older agent, or a box with no Steam) so the card hides. Every
   * payload field is independently optional — a box with no discrete GPU (Intel)
   * omits `gpu` entirely; render only what resolved. Cover art for `game.appid`
   * comes from the box's own cache via steamCoverSource (LAN-only).
   */
  gaming(
    settings: ConnSettings,
    caps: BoxCaps | undefined = cachedCaps(settings),
  ): Promise<Gaming | null> {
    return probeGated(caps?.gaming, () =>
      probeOrNull(request<Gaming>(settings, '/api/gaming')));
  },

  /** "What to play next" — ranked picks from the box's LOCAL Steam play history
   *  (agent >= 2.9.63, GET /api/recommend). Read-only; a pick launches via the
   *  existing steam path (`launch(settings, 'steam:'+appid)`). null on an older
   *  agent (404) or a box with no Steam — probe-and-appear, so the tab hides. */
  recommend(
    settings: ConnSettings,
    caps: BoxCaps | undefined = cachedCaps(settings),
  ): Promise<Recommendation | null> {
    return probeGated(caps?.gaming, () =>
      probeOrNull(request<Recommendation>(settings, '/api/recommend')));
  },

  /** OPT-IN Steam Web API status (agent >= 2.9.119). null on an older agent (404)
   *  so the Advanced card is probe-and-appear. The full key never comes back. */
  steamWebApi(settings: ConnSettings): Promise<SteamWebApiStatus | null> {
    return probeOrNull(request<SteamWebApiStatus>(settings, '/api/steam/webapi'));
  },

  /** Store the user's SteamID64 (or vanity name) + Steam Web API key on the box.
   *  The agent validates + TESTS against Steam and rejects a bad pair (throws with
   *  the reason). Returns the new status (masked). The key rides one authed POST. */
  steamWebApiConnect(
    settings: ConnSettings,
    payload: { steamid64?: string; vanity?: string; apikey: string },
  ): Promise<SteamWebApiStatus> {
    return request<SteamWebApiStatus>(settings, '/api/steam/webapi', {
      method: 'POST', body: payload,
    });
  },

  /** Forget the stored Steam key on the box. Idempotent. */
  steamWebApiDisconnect(settings: ConnSettings): Promise<SteamWebApiStatus> {
    return request<SteamWebApiStatus>(settings, '/api/steam/webapi/disconnect', {
      method: 'POST', body: {},
    });
  },

  /** The owner's live Steam profile (agent >= 2.9.120). null on an older agent
   *  (404); {configured:false} when no key is set — either way the card hides. */
  steamProfile(settings: ConnSettings): Promise<SteamProfile | null> {
    return probeOrNull(request<SteamProfile>(settings, '/api/steam/profile'));
  },

  /** Whole-library aggregates (agent >= 2.9.120). null / {configured:false} hide. */
  steamLibrary(settings: ConnSettings): Promise<SteamLibrary | null> {
    return probeOrNull(request<SteamLibrary>(settings, '/api/steam/library'));
  },

  /** Current Steam specials (agent >= 2.9.121). null / {configured:false} hide the
   *  row. Keyless on the box side; shown only while the integration is connected. */
  steamDeals(settings: ConnSettings): Promise<SteamDeals | null> {
    return probeOrNull(request<SteamDeals>(settings, '/api/steam/deals'));
  },

  /** Achievement progress for one game (agent >= 2.9.122). `appid` is validated
   *  server-side to digits. null / {configured:false} hide the display. */
  steamAchievements(settings: ConnSettings, appid: string): Promise<SteamAchievements | null> {
    return probeOrNull(request<SteamAchievements>(
      settings, `/api/steam/achievements?appid=${encodeURIComponent(appid)}`));
  },

  /** The owner's wishlist size + which games are on sale (agent >= 2.9.123). */
  steamWishlist(settings: ConnSettings): Promise<SteamWishlist | null> {
    return probeOrNull(request<SteamWishlist>(settings, '/api/steam/wishlist'));
  },

  /** Wishlist games that dropped since you last looked (agent >= 2.9.127). null /
   *  {configured:false} hide the banner. */
  steamWishlistAlerts(settings: ConnSettings): Promise<SteamWishlistAlerts | null> {
    return probeOrNull(request<SteamWishlistAlerts>(settings, '/api/steam/wishlist/alerts'));
  },

  /** Move the wishlist-alert baseline to the current prices (mark them seen). */
  steamWishlistAlertsAck(settings: ConnSettings): Promise<{ ok: boolean }> {
    return request<{ ok: boolean }>(settings, '/api/steam/wishlist/alerts/ack', { method: 'POST', body: {} });
  },

  /** Opt-in IsThereAnyDeal status (agent >= 2.9.125). null on an older agent (404).
   *  The full key never comes back. */
  itadStatus(settings: ConnSettings): Promise<ItadStatus | null> {
    return probeOrNull(request<ItadStatus>(settings, '/api/itad'));
  },

  /** Store the user's IsThereAnyDeal API key on the box. The agent validates +
   *  TESTS against ITAD and rejects a bad key (throws with the reason). Returns the
   *  new status (masked). */
  itadConnect(settings: ConnSettings, apikey: string): Promise<ItadStatus> {
    return request<ItadStatus>(settings, '/api/itad', { method: 'POST', body: { apikey } });
  },

  /** Forget the stored ITAD key on the box. Idempotent. */
  itadDisconnect(settings: ConnSettings): Promise<ItadStatus> {
    return request<ItadStatus>(settings, '/api/itad/disconnect', { method: 'POST', body: {} });
  },

  /** All-time-low price per Steam appid (agent >= 2.9.125). Pass the visible appids;
   *  the agent bounds the fan-out. null / {configured:false} hide the badges. */
  itadLows(settings: ConnSettings, appids: string[]): Promise<ItadLows | null> {
    if (!appids.length) return Promise.resolve(null);
    const q = appids.map((a) => encodeURIComponent(a)).join(',');
    return probeOrNull(request<ItadLows>(settings, `/api/itad/lows?appids=${q}`));
  },

  /**
   * Is a Steam Remote Play session being served BY this box (agent >= 2.9.26)?
   * Detect-only — nothing here changes the box's session or display.
   * Probe-and-appear: null on a 404 (older agent / no Steam) so the card hides.
   */
  streamHost(
    settings: ConnSettings,
    caps: BoxCaps | undefined = cachedCaps(settings),
  ): Promise<HostSession | null> {
    return probeGated(caps?.streamhost, () =>
      probeOrNull(request<HostSession>(settings, '/api/stream-host')));
  },

  /**
   * Box-side agent update check (agent >= 2.9.5). The box does the GitHub read
   * (cached); the app just reads the result over the LAN, so the app never
   * touches the internet. 404 -> null on older agents (no banner shown).
   */
  updateCheck(
    settings: ConnSettings,
    opts: { force?: boolean } = {},
  ): Promise<UpdateCheck | null> {
    // force=1 bypasses the box's ~6h cache for a manual "Check for updates" tap.
    const q = opts.force ? '?force=1' : '';
    return probeOrNull(request<UpdateCheck>(settings, `/api/update/check${q}`));
  },

  /**
   * Trigger a box-side agent update (agent >= 2.9.5, only when the box opted in
   * — 403 otherwise). The box runs the SIGNATURE-VERIFIED installer detached and
   * restarts, so the connection drops; poll ping/status for the new version.
   */
  applyUpdate(settings: ConnSettings): Promise<{ started: boolean; log?: string }> {
    return request<{ started: boolean; log?: string }>(settings, '/api/update/apply', {
      method: 'POST',
    });
  },

  /**
   * Pending flatpak updates on the box (agent >= 2.9.46). Null on older agents
   * or boxes without flatpak (404) — probe-and-appear, the card just hides.
   */
  flatpakStatus(settings: ConnSettings): Promise<FlatpakStatus | null> {
    return probeOrNull(request<FlatpakStatus>(settings, '/api/update/flatpak'));
  },

  /**
   * Fire the box-side flatpak update (agent >= 2.9.46). Detached on the box; the
   * response says only that it STARTED (plus whether it ran elevated). Progress
   * comes from flatpakLog(); completion from flatpakStatus() count going to 0.
   * Sends NO body: the agent runs one frozen command — the app cannot name a
   * package or a scope, which is what keeps the token from being a root shell.
   */
  flatpakUpdate(settings: ConnSettings): Promise<FlatpakStartResult> {
    return request<FlatpakStartResult>(settings, '/api/update/flatpak', { method: 'POST' });
  },

  /** Tail of the flatpak update transcript. [] on older agents / no run yet. */
  flatpakLog(settings: ConnSettings): Promise<string[]> {
    return request<{ lines: string[] }>(settings, '/api/update/flatpak/log')
      .then((r) => (Array.isArray(r?.lines) ? r.lines : []))
      .catch(() => []);
  },

  /**
   * Atomic OS state (agent >= 2.9.47). Null on a non-atomic box or older agent
   * (404). An atomic update STAGES for the next boot; `staged` tells the app to
   * prompt a reboot rather than offer another update.
   */
  osStatus(settings: ConnSettings): Promise<OsStatus | null> {
    return probeOrNull(request<OsStatus>(settings, '/api/update/os'));
  },

  /**
   * Stage an OS update (agent >= 2.9.47). Requires the opt-in — there is no
   * unprivileged fallback for an OS image, so the box returns needs_optin when
   * ungranted. Detached on the box; poll osStatus() for staged:true. No body.
   */
  osUpdate(settings: ConnSettings): Promise<OsStartResult> {
    return request<OsStartResult>(settings, '/api/update/os', { method: 'POST' });
  },

  /** Tail of the OS update transcript. [] on older agents / no run yet. */
  osLog(settings: ConnSettings): Promise<string[]> {
    return request<{ lines: string[] }>(settings, '/api/update/os/log')
      .then((r) => (Array.isArray(r?.lines) ? r.lines : []))
      .catch(() => []);
  },

  /**
   * Ask THIS (awake) box to broadcast a Wake-on-LAN magic packet for `mac`,
   * waking a different, sleeping box on the same LAN (agent >= 2.9.13).
   *
   * Needed because iOS blocks UDP for apps outright — broadcast AND unicast —
   * so the phone's own magic packet never leaves the device. An awake box does
   * it instead. 404s on older agents; callers fall back to the phone's own
   * broadcast (which does work on Android).
   */
  wolRelay(settings: ConnSettings, mac: string): Promise<ActionResult> {
    return request<ActionResult>(settings, '/api/wol', {
      method: 'POST',
      body: { mac },
    });
  },

  /**
   * Image source for a Steam game's library cover art (agent >= 2.7.1). The
   * agent serves the art from the box's OWN local Steam cache, so the phone
   * never contacts Steam or any CDN — the app stays LAN-only (see PRIVACY.md).
   *
   * Auth rides as a Bearer header, which React Native's Image sends on native;
   * web <img> can't carry it, so covers fall back to the text card there. Reuses
   * the address request() last reached this box on (§3b resolved-host) so covers
   * follow the cached-IP fallback in SteamOS Game Mode instead of a dead .local
   * name; if that target is unreachable, the agent is older, or the art isn't
   * cached yet, the request fails and the tile's onError shows the text card.
   */
  steamCoverSource(settings: ConnSettings, appid: number): ImageSource {
    const host = resolveEffectiveHost(settings);
    // Secure box: the token can't ride an un-pinnable <Image>, so authorize with a
    // short-lived TLS TICKET (minted over the pinned channel) instead. Until a
    // ticket is warm (the first ~second on a fresh secure box) the request 401s and
    // the tile shows its text fallback — never the token. Cover art is public, so
    // its bytes over http are not sensitive; only the token needed protecting.
    if (settings.secure && settings.pinModulus && settings.tlsPort) {
      ensureImageTicket(settings, host);
      const t = getImageTicket(host, settings.port);
      const base = `http://${host}:${settings.port}/api/steam/${appid}/cover`;
      return { uri: t ? `${base}?ticket=${encodeURIComponent(t)}` : base };
    }
    // The token goes in BOTH the header and the query, on purpose.
    //
    // MEASURED, not assumed: React Native's <Image> accepts source.headers, and
    // on Android they are DROPPED before the request leaves the phone.
    // Instrumenting the agent showed every cover request arriving as
    // `auth_header='' len=0  ua='okhttp/4.9.2'`, so cover art was blank on every
    // Android device while iOS was fine.
    //
    // The header stays because it is the better mechanism where it works. The
    // query is the fallback the image loader cannot strip. The agent's access
    // log already replaces any query string with "?<redacted>", so the token
    // does not reach the journal. Needs agent >= 2.9.43 for the query form;
    // older agents still honour the header, so iOS is unaffected either way.
    const qs = `?token=${encodeURIComponent(settings.token)}`;
    return {
      uri: `${baseUrl({ host, port: settings.port })}/api/steam/${appid}/cover${qs}`,
      headers: { Authorization: `Bearer ${settings.token}` },
    };
  },

  /** Launch a game/app by launcher id. */
  launch(settings: ConnSettings, id: string): Promise<LaunchResult> {
    return request<LaunchResult>(settings, `/api/launchers/${encodeURIComponent(id)}`, {
      method: 'POST',
      timeoutMs: 15000,
    });
  },

  /** Add a custom launcher (a label + argv command). Returns the created row. */
  addLauncher(
    settings: ConnSettings,
    input: { label: string; cmd: string[] },
  ): Promise<Launcher> {
    return request<Launcher>(settings, '/api/launchers', {
      method: 'POST',
      body: input,
    });
  },

  /** Delete a custom launcher by id. */
  deleteLauncher(settings: ConnSettings, id: string): Promise<{ ok: boolean }> {
    return request<{ ok: boolean }>(settings, `/api/launchers/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  // ---------- TV control (probe-and-appear) ----------

  /**
   * Probe for TV control. Resolves to the active backend + adapter when the
   * agent has one (RS-232 panel or HDMI-CEC); the route 404s (ApiError kind
   * "http") on boxes without any, which the caller treats as "no TV strip".
   */
  tv(settings: ConnSettings): Promise<Tv> {
    return request<Tv>(settings, '/api/tv');
  },

  /**
   * Choose WHICH paired TV drives the remote (agent >= 2.9.13); `null` clears
   * the choice and restores the priority chain. The agent rejects a backend the
   * box cannot drive with a 400 ("backend not available on this box") rather
   * than storing an unusable choice, so the ApiError message is worth showing.
   * The reply's `backend` is the RESOLVED one and can differ from the requested
   * `tv_active` — a chosen TV whose config vanished falls back.
   */
  tvSetActive(
    settings: ConnSettings,
    backend: string | null,
  ): Promise<{ ok: boolean; tv_active?: string | null; backend?: TvBackend; backends?: string[] }> {
    return request<{ ok: boolean; tv_active?: string | null; backend?: TvBackend; backends?: string[] }>(
      settings, '/api/tv/active', {
        method: 'POST',
        timeoutMs: 12000,
        body: { backend },
      });
  },

  /**
   * Send a one-shot TV command. Volume ops take an optional target: "box" (the
   * box's own OS volume, the default) or "tv" (the panel/CEC backend). Power
   * ops ignore it.
   */
  tvSend(settings: ConnSettings, op: TvOp, target?: VolumeTarget): Promise<ActionResult> {
    const q = target ? `?target=${target}` : '';
    return request<ActionResult>(settings, `/api/tv/${op}${q}`, {
      method: 'POST',
      timeoutMs: 12000,
    });
  },

  /**
   * Switch the panel's input to the box's OPS slot (RS-232 panel backend only;
   * gated behind Tv.source_box). Pulls the display back to the box from any
   * other source in one tap.
   */
  tvSource(settings: ConnSettings): Promise<ActionResult> {
    return request<ActionResult>(settings, '/api/tv/source_box', {
      method: 'POST',
      timeoutMs: 12000,
    });
  },

  /**
   * Toggle the panel backlight (screen dark / lit) without touching power, so
   * the box stays running (RS-232 panel backend only; gated behind
   * Tv.screen_toggle). Toggle-only — the panel reports no readable state.
   */
  tvScreenToggle(settings: ConnSettings): Promise<ActionResult> {
    return request<ActionResult>(settings, '/api/tv/screen_toggle', {
      method: 'POST',
      timeoutMs: 12000,
    });
  },

  /** Refresh the server's input inventory without blocking on a CEC bus scan. */
  tvRefreshSources(settings: ConnSettings): Promise<{ sources: NonNullable<Tv['sources']>; loading: boolean }> {
    return request(settings, '/api/tv/sources?refresh=1');
  },

  /** Request one listed input; CEC transmission is not a TV acknowledgement. */
  tvSelectSource(settings: ConnSettings, id: string): Promise<ActionResult> {
    return request<ActionResult>(settings, `/api/tv/source/${encodeURIComponent(id)}`, {
      method: 'POST',
      timeoutMs: 12000,
    });
  },

  /**
   * Set the absolute volume level (0-100). Box target converges via media-key
   * steps (Game Mode OSD shows); TV target uses the RS-232 closed loop. The
   * result carries the final `level` the agent landed on.
   */
  tvSetVolume(
    settings: ConnSettings,
    level: number,
    target: VolumeTarget,
  ): Promise<ActionResult & { level?: number | null }> {
    return request<ActionResult & { level?: number | null }>(settings, '/api/tv/volume', {
      method: 'POST',
      timeoutMs: 20000,
      body: { level, target },
    });
  },

  /** Send one factory-remote / nav key to the active backend (see Tv.keys). */
  tvKey(settings: ConnSettings, key: TvKey, backend?: TvBackend, current?: () => boolean): Promise<ActionResult> {
    return request<ActionResult>(settings, `/api/tv/key/${key}`, {
      current,
      method: 'POST',
      ...(backend ? { body: { backend } } : {}),
      timeoutMs: 12000,
      // Nav keys are rapid and recoverable, so skip the probe round-trip that
      // the normal POST path does before every send (that overhead is what made
      // TV control feel sluggish next to box control). See request().
      fastPath: true,
    });
  },

  /**
   * Type text into a focused on-TV field (network smart-TV backends only; gated
   * behind Tv.text). Routed to the active backend's text channel (webOS IME /
   * Samsung SendInputString / Roku Lit_ keys).
   */
  tvText(settings: ConnSettings, text: string): Promise<ActionResult> {
    return request<ActionResult>(settings, '/api/tv/text', {
      method: 'POST',
      timeoutMs: 12000,
      body: { text },
    });
  },

  /**
   * Pair with an LG webOS TV. The TV shows an Accept prompt; the agent blocks
   * until the user accepts (or ~60 s), then persists the granted key so later
   * connects are silent. `mac` (optional) enables Wake-on-LAN power-on. The
   * long timeout matches the on-TV accept wait.
   */
  tvPairWebos(
    settings: ConnSettings,
    host: string,
    mac?: string,
  ): Promise<TvPairResult> {
    return request<TvPairResult>(settings, '/api/tv/webos/pair', {
      method: 'POST',
      timeoutMs: 70000,
      body: mac ? { host, mac } : { host },
    });
  },

  /**
   * Pair with a Samsung Tizen TV. The TV shows an Allow prompt; on accept the
   * agent persists the granted token. `mac` (optional) enables Wake-on-LAN.
   */
  tvPairSamsung(
    settings: ConnSettings,
    host: string,
    mac?: string,
  ): Promise<TvPairResult> {
    return request<TvPairResult>(settings, '/api/tv/samsung/pair', {
      method: 'POST',
      timeoutMs: 70000,
      body: mac ? { host, mac } : { host },
    });
  },

  /**
   * Register a Roku by host. Roku needs no pairing — the agent just verifies it
   * answers ECP, captures its friendly name, and persists it.
   */
  tvAddRoku(settings: ConnSettings, host: string): Promise<TvPairResult> {
    return request<TvPairResult>(settings, '/api/tv/roku/add', {
      method: 'POST',
      timeoutMs: 12000,
      body: { host },
    });
  },

  /**
   * Register a Hisense VIDAA TV by host. No pairing — the agent verifies its
   * MQTT broker answers, then persists. `mac` (optional) enables Wake-on-LAN.
   */
  tvAddVidaa(settings: ConnSettings, host: string, mac?: string): Promise<TvPairResult> {
    return request<TvPairResult>(settings, '/api/tv/vidaa/add', {
      method: 'POST',
      timeoutMs: 12000,
      body: mac ? { host, mac } : { host },
    });
  },

  /**
   * Android TV / Google TV pairing, step 1: ask the agent to open the pairing
   * socket. On success a 6-digit code appears on the TV, and the agent holds
   * the socket open for the finish call. `code_shown: true` on success.
   */
  tvAndroidtvPairStart(
    settings: ConnSettings,
    host: string,
  ): Promise<TvPairResult & { code_shown?: boolean }> {
    return request<TvPairResult & { code_shown?: boolean }>(
      settings, '/api/tv/androidtv/pair/start', {
        method: 'POST',
        timeoutMs: 20000,
        body: { host },
      });
  },

  /**
   * Scan the LAN (from the box) for pairable TVs (agent >= 2.9.12). The box runs
   * a ~3s mDNS + SSDP sweep, so give it a generous budget. Always resolves (an
   * empty list means none found); a 404 means the agent predates discovery.
   */
  tvDiscover(settings: ConnSettings): Promise<{ tvs: DiscoveredTv[] }> {
    return request<{ tvs: DiscoveredTv[] }>(settings, '/api/tv/discover', {
      timeoutMs: 8000,
    });
  },

  /**
   * Ask the box what kind of device is at `host` (agent >= 2.9.32), so the app
   * can pick the pairing flow instead of making the user guess — and so a wrong
   * target lands as a sentence rather than a raw socket error. The box makes
   * several sequential TCP connects to that one address, each with its own
   * timeout, so this needs far more than the 4 s default. A 404 means the agent
   * predates identify: callers MUST fall back to pairing with the selected
   * brand, since most boxes in the field are older.
   */
  tvIdentify(settings: ConnSettings, host: string): Promise<TvIdentifyResult> {
    return request<TvIdentifyResult>(settings, '/api/tv/identify', {
      method: 'POST',
      timeoutMs: 15000,
      body: { host },
    });
  },

  /**
   * Register an LG commercial/signage panel by host (agent >= 2.9.32). Its 9761
   * control port is unauthenticated, so there is no pairing and no on-TV accept
   * prompt — the agent just confirms something answers there before persisting.
   */
  tvAddLgCommercial(
    settings: ConnSettings,
    host: string,
    name?: string,
  ): Promise<TvPairResult> {
    return request<TvPairResult>(settings, '/api/tv/lgcommercial/add', {
      method: 'POST',
      timeoutMs: 12000,
      body: name ? { host, name } : { host },
    });
  },

  /**
   * Android TV / Google TV pairing, step 2: send the 6-digit code from the TV.
   * The agent computes the secret on the held socket and persists the cert.
   * `mac` (optional) enables Wake-on-LAN power-on.
   */
  tvAndroidtvPairFinish(
    settings: ConnSettings,
    code: string,
    mac?: string,
  ): Promise<TvPairResult> {
    return request<TvPairResult>(settings, '/api/tv/androidtv/pair/finish', {
      method: 'POST',
      timeoutMs: 20000,
      body: mac ? { code, mac } : { code },
    });
  },

  /**
   * Now-playing / transport across MPRIS players. Probe-and-appear: resolves
   * null on 404 (agent < 2.8 or no session bus) so the card hides; 200 with an
   * empty list means "nothing playing". 8 s budget matches the agent's ceiling.
   */
  media(
    settings: ConnSettings,
    caps: BoxCaps | undefined = cachedCaps(settings),
  ): Promise<Media | null> {
    return probeGated(caps?.media, () =>
      probeOrNull(request<Media>(settings, '/api/media', { timeoutMs: 8000 })));
  },

  /**
   * Which session the box boots into (agent >= 2.9.58).
   *
   * null on 404 (older agent) so the card hides; a 200 can still carry
   * available:false when the box has no usable backend — no SteamOS D-Bus
   * interface AND no sudoers grant — which the card also treats as "hide".
   */
  sessionDefault(
    settings: ConnSettings,
    caps: BoxCaps | undefined = cachedCaps(settings),
  ): Promise<SessionDefault | null> {
    return probeGated(caps?.session_default, () =>
      probeOrNull(request<SessionDefault>(settings, '/api/session/default')));
  },

  /** Set the boot session. The mode is one of a closed set the agent re-checks. */
  setSessionDefault(
    settings: ConnSettings,
    mode: SessionDefaultMode,
  ): Promise<ActionResult> {
    return request<ActionResult>(settings, '/api/session/default', {
      method: 'POST',
      body: { mode },
    });
  },

  /** One transport op on a player; `seek` carries { position_ms }. */
  mediaOp(
    settings: ConnSettings,
    player: string,
    op: MediaOp,
    body?: { position_ms: number },
  ): Promise<ActionResult> {
    return request<ActionResult>(settings, `/api/media/${encodeURIComponent(player)}/${op}`, {
      method: 'POST',
      timeoutMs: 8000,
      body,
    });
  },

  /**
   * Screen-capture capability. Probe-and-appear: resolves null on 404 (agent
   * < 2.8 or no capture path) so the preview card hides. Frames come from
   * screenFrameSource(), not this method.
   */
  screenInfo(
    settings: ConnSettings,
    caps: BoxCaps | undefined = cachedCaps(settings),
  ): Promise<ScreenInfo | null> {
    return probeGated(caps?.screen, () =>
      probeOrNull(request<ScreenInfo>(settings, '/api/screen', { timeoutMs: 8000 })));
  },

  /**
   * Sleep timer + wake schedule. Probe-and-appear: resolves null ONLY on 404
   * (agent < 2.8.1) so the rows hide; a transient 500 still throws, never
   * reading as "timer vanished".
   */
  powerSchedule(
    settings: ConnSettings,
    caps: BoxCaps | undefined = cachedCaps(settings),
  ): Promise<PowerSchedule | null> {
    return probeGated(caps?.power_schedule, () =>
      probeOrNull(request<PowerSchedule>(settings, '/api/power/schedule')));
  },

  /**
   * Aerial screensaver state. Probe-and-appear: null on 404 (agent < 2.8.4 or
   * script not installed) so the row hides. caps.screensaver === false skips
   * the request outright; undefined (older agent) still probes.
   */
  screensaver(
    settings: ConnSettings,
    caps: BoxCaps | undefined = cachedCaps(settings),
  ): Promise<Screensaver | null> {
    return probeGated(caps?.screensaver, () =>
      probeOrNull(request<Screensaver>(settings, '/api/screensaver')));
  },

  /**
   * Couchside Player state (agent >= 2.9.61). Probe-and-appear: null on 404
   * (older agent, tile not installed, or no Widevine-capable browser) so the
   * Watch tab hides rather than offering a control that opens a black window.
   * caps.player === false skips the request; undefined still probes.
   *
   * `running` is OBSERVED state, not "what we last asked for": Steam relaunches
   * the registered tile by itself after a return to Game Mode (measured
   * 2026-07-27), so it can be true with no request behind it. Always re-read;
   * never assume the last op is still the truth.
   */
  player(
    settings: ConnSettings,
    caps: BoxCaps | undefined = cachedCaps(settings),
  ): Promise<PlayerState | null> {
    return probeGated(caps?.player, () =>
      probeOrNull(request<PlayerState>(settings, '/api/player')));
  },

  /**
   * The natively-installed media apps the box can launch (agent >= 2.9.110, cap
   * `medialaunch`, Linux only). Probe-and-appear: null on a 404 (older agent) so
   * the grid hides; an `available: false` payload (no curated app) reads as "no"
   * too. Independent of the Couchside Player tile (cap `player`).
   */
  mediaApps(
    settings: ConnSettings,
    caps: BoxCaps | undefined = cachedCaps(settings),
  ): Promise<MediaAppsState | null> {
    return probeGated(caps?.medialaunch, () =>
      probeOrNull(request<MediaAppsState>(settings, '/api/player/media')));
  },

  /**
   * Launch a native media app by id (optionally a named action like Kodi's
   * "Fullscreen"). The box looks both up in its own curated table — an unknown
   * app or action comes back 404 having launched nothing; the launch command
   * comes from the box's own .desktop file, never from here. Resolves false on
   * any failure; the caller re-reads state rather than trusting this return.
   */
  launchMediaApp(settings: ConnSettings, appId: string, actionId?: string): Promise<boolean> {
    return request<{ ok: boolean }>(settings, '/api/player/media', {
      method: 'POST',
      body: actionId ? { app_id: appId, action_id: actionId } : { app_id: appId },
    })
      .then((r) => !!r?.ok)
      .catch(() => false);
  },

  /**
   * The USB wake sources this box can arm (agent >= 2.9.111, cap `usbwake`,
   * Linux only). Probe-and-appear: null on a 404 (older agent / nothing armable)
   * so the control hides. Gated on `usbwake` — which requires a helper new enough
   * to actually arm, so the list is only fetched where arming will work.
   */
  usbWake(
    settings: ConnSettings,
    caps: BoxCaps | undefined = cachedCaps(settings),
  ): Promise<UsbWakeState | null> {
    return probeGated(caps?.usbwake, () =>
      probeOrNull(request<UsbWakeState>(settings, '/api/usb-wake')));
  },

  /**
   * Arm (or disarm) a USB device as a wake source by id. The box accepts only an
   * id its own enumeration returned — an unknown one comes back 404 having
   * written nothing; the root sysfs write is done by the box's privileged helper.
   * Resolves false on any failure; the caller re-reads usbWake() to show the REAL
   * state rather than trusting this return.
   */
  usbWakeArm(settings: ConnSettings, id: string, on: boolean): Promise<{ ok: boolean; persistent?: boolean }> {
    return request<{ ok: boolean; persistent?: boolean }>(settings, '/api/usb-wake/arm', {
      method: 'POST',
      body: { id, on },
      timeoutMs: 12000,
    });
  },

  /**
   * Open an allowlisted service (optionally at a deep-link path) or stop the
   * tile. The box is the authority on what is allowed: an unknown service or a
   * path that fails that service's pattern comes back 404 having written
   * nothing and launched nothing. The app does not pre-judge — it surfaces the
   * refusal.
   */
  playerCatalogOpen(settings: ConnSettings, videoId: string): Promise<{ ok: boolean }> {
    return request(settings, '/api/player', {
      method: 'POST', body: { op: 'catalog-open', video_id: videoId },
    });
  },

  playerOp(
    settings: ConnSettings,
    op: PlayerOp,
    opts: {
      service?: string;
      path?: string;
      /** Must be one of PlayerState.seek_secs — the box refuses anything else. */
      secs?: number;
      /** Free text. The box rejects it on structure and percent-encodes the
       *  rest; only services in PlayerState.searchable accept it. */
      query?: string;
      /** An arbitrary http(s) URL — the free-URL tier. Accepted ONLY when the
       *  box set player.custom_url (PlayerState.open_url); the box validates
       *  scheme/host/port and refuses the rest with 403/404. */
      url?: string;
      /** For op 'scale': must be a member of PlayerState.ui_scales. */
      value?: string;
    } = {},
  ): Promise<{ ok: boolean; running?: boolean; starting?: boolean; service?: string; url?: string }> {
    return request(settings, '/api/player', {
      method: 'POST',
      body: { op, ...opts },
    });
  },

  /**
   * The on-box quick panel (agent >= 2.9.113): Couchside's own vitals + quick
   * actions shown on the BOX's screen in Game Mode, without Decky. It rides the
   * Player tile's kiosk launch, so it needs caps.player and shares the Player's
   * open rate-limit; while it is up, /api/player reports running with an empty
   * service, and the Player's 'close' closes it too. The page URL is fixed on
   * the box — nothing is sent but the op. Older agents 404 (route absent); gate
   * the button on supportsBoxPanel(settings.version) rather than on the error.
   */
  panelOp(
    settings: ConnSettings,
    op: 'open' | 'close',
  ): Promise<{ ok: boolean; starting?: boolean; url?: string }> {
    return request(settings, '/api/panel', {
      method: 'POST',
      body: { op },
    });
  },

  /** Start the screensaver (optionally switching theme/tier) or stop it. */
  screensaverOp(
    settings: ConnSettings,
    op: 'start' | 'stop',
    opts: { theme?: string; tier?: string } = {},
  ): Promise<{ ok: boolean; running?: boolean; starting?: boolean }> {
    return request(settings, '/api/screensaver', {
      method: 'POST',
      body: { op, ...opts },
    });
  },

  /**
   * Couch Mode displays. Probe-and-appear: null on 404 (agent < 2.9 or box
   * can't do the handoff) so the control hides. caps.couchmode === false skips
   * the request outright; undefined (older agent) still probes.
   */
  displays(
    settings: ConnSettings,
    caps: BoxCaps | undefined = cachedCaps(settings),
  ): Promise<Displays | null> {
    return probeGated(caps?.couchmode, () =>
      probeOrNull(request<Displays>(settings, '/api/displays')));
  },

  /**
   * Display + audio readout for the Console card (agent >= 2.9.59). Distinct
   * from `displays()` above, which is the Couch Mode output PICKER: this one is
   * a read-only description of the panel currently attached, and it answers on
   * boxes that can't do the handoff at all.
   *
   * Probe-and-appear: null on a 404 (older agent) so the card hides, and every
   * field inside the payload is independently optional — see DisplayInfo.
   */
  displayInfo(
    settings: ConnSettings,
    caps: BoxCaps | undefined = cachedCaps(settings),
  ): Promise<DisplayInfo | null> {
    return probeGated(caps?.display_info, () =>
      probeOrNull(request<DisplayInfo>(settings, '/api/display-info')));
  },

  /**
   * The box's audio outputs + the current default (agent >= 2.9.80, cap
   * `audioswitch`). Probe-and-appear: null on a 404 (older agent) so the AUDIO
   * OUTPUT card hides; an `available: false` payload (no pactl) hides it too.
   */
  audio(
    settings: ConnSettings,
    caps: BoxCaps | undefined = cachedCaps(settings),
  ): Promise<AudioState | null> {
    return probeGated(caps?.audioswitch, () =>
      probeOrNull(request<AudioState>(settings, '/api/audio')));
  },

  /**
   * The box's current clipboard text (agent >= 2.9.109, cap `wlclipboard`,
   * Linux/Wayland only), for "Paste from box". Probe-and-appear: null on a 404
   * (older agent) so the control hides; an `available: false` payload (no
   * wl-paste, or an unreachable Game Mode / multi-seat session) reads as "no"
   * too. Read-only — this never changes the box's clipboard.
   */
  clipboard(
    settings: ConnSettings,
    caps: BoxCaps | undefined = cachedCaps(settings),
  ): Promise<ClipboardState | null> {
    return probeGated(caps?.wlclipboard, () =>
      probeOrNull(request<ClipboardState>(settings, '/api/clipboard')));
  },

  /**
   * Make `sink` the box's default output. `sink` is a `name` the box itself sent
   * in audio()'s sink list — the agent looks it up in its live set and 404s an
   * unknown one, so this can never point audio at something the box didn't offer.
   * Resolves false on any failure; the caller re-reads /api/audio to show the REAL
   * default rather than trusting this return (CLAUDE.md §11: observe the state).
   */
  setAudioDefault(settings: ConnSettings, sink: string): Promise<boolean> {
    return request<{ ok: boolean }>(settings, '/api/audio/default', {
      method: 'POST',
      body: { sink },
    })
      .then((r) => !!r?.ok)
      .catch(() => false);
  },

  /**
   * The box's controllable LEDs + their state (agent >= 2.9.81, cap
   * `ledcontrol`). Probe-and-appear: null on a 404 (older agent) so the LIGHT
   * card hides; an `available: false` payload (no writable LED) hides it too.
   */
  leds(
    settings: ConnSettings,
    caps: BoxCaps | undefined = cachedCaps(settings),
  ): Promise<LedsState | null> {
    return probeGated(caps?.ledcontrol, () =>
      probeOrNull(request<LedsState>(settings, '/api/leds')));
  },

  /**
   * Set an LED's colour and/or brightness. `led` is a `name` the box itself sent
   * in leds()'s list — the agent looks it up in its live /sys/class/leds set and
   * 404s an unknown one, so this can never aim a write anywhere the box didn't
   * offer. `brightness` is 0–100; `color` is 0–255 per channel. Resolves false on
   * any failure; the caller re-reads /api/leds to show the REAL state rather than
   * trusting this return (CLAUDE.md §11: observe the state).
   */
  setLed(
    settings: ConnSettings,
    led: string,
    patch: { brightness?: number; color?: Rgb },
  ): Promise<boolean> {
    return request<{ ok: boolean }>(settings, '/api/leds/set', {
      method: 'POST',
      body: { led, ...patch },
    })
      .then((r) => !!r?.ok)
      .catch(() => false);
  },

  /**
   * Start (or replace) an animated effect on an LED — or a `solid`/`off`
   * (agent >= 2.9.84). Same allowlist as setLed: `led` is a name the box sent,
   * looked up in its live /sys/class/leds set (404 otherwise). `effect` must be
   * one of the ids the box advertised in leds()'s `effects`; the agent
   * range-checks `speed` (1–100) and `brightness` (0–100) and rejects anything
   * else. The agent persists the choice so a reboot restores it. Resolves false
   * on any failure; the caller re-reads /api/leds for the real state (§11).
   */
  ringProgram(settings: ConnSettings): Promise<RingProgramState> {
    return request<RingProgramState>(settings, '/api/leds/ring-program');
  },
  setRingProgram(settings: ConnSettings, program: RingProgram | null): Promise<RingProgramState> {
    return request<RingProgramState>(settings, '/api/leds/ring-program', {
      method: 'POST', body: { program },
    });
  },
  ringMotion(settings: ConnSettings): Promise<RingMotionState> {
    return request<RingMotionState>(settings, '/api/leds/ring-motion');
  },
  setRingMotion(
    settings: ConnSettings,
    command: { preview: RingMotionPreview } | { stop: true },
  ): Promise<RingMotionState> {
    return request<RingMotionState>(settings, '/api/leds/ring-motion', {
      method: 'POST', body: command,
    });
  },

  setLedEffect(
    settings: ConnSettings,
    led: string,
    patch: {
      effect: LedEffect; color?: Rgb; speed?: number; brightness?: number;
      // Optional envelope shape (gated on GET /api/leds `shape:true`); ignored by older agents.
      attack?: number; duty?: number;
    },
  ): Promise<boolean> {
    return request<{ ok: boolean }>(settings, '/api/leds/effect', {
      method: 'POST',
      body: { led, ...patch },
    })
      .then((r) => !!r?.ok)
      .catch(() => false);
  },

  /**
   * Drive a whole addressable STRIP (agent >= 2.9.85) — the box runs the effect
   * in firmware (a real night-rider `scanner`, `rainbow`, `breathe`) so it keeps
   * going with the app closed. `strip` is a prefix the box sent in leds()'s
   * `strips`; the agent looks it up and 404s otherwise. Resolves false on failure.
   */
  setStripEffect(
    settings: ConnSettings,
    strip: string,
    patch: {
      effect: LedEffect; color?: Rgb; speed?: number; brightness?: number;
      // Reverse the sweep direction (agent-rendered circle/comet/wipe only;
      // agent >= 2.9.90). Ignored by firmware effects + older agents.
      reverse?: boolean;
      // Reactive-meter config (meter_cpu/meter_battery only); ignored otherwise.
      layout?: MeterLayout; smooth?: MeterSmooth; cool?: number; hot?: number; low?: number;
      // Playtime countdown config (playtime only); ignored otherwise.
      minutes?: number; scale?: number;
    },
  ): Promise<boolean> {
    return request<{ ok: boolean }>(settings, '/api/leds/effect', {
      method: 'POST',
      body: { strip, ...patch },
    })
      .then((r) => !!r?.ok)
      .catch(() => false);
  },

  /**
   * Play a custom TIMED sequence on a strip (agent >= 2.9.90): a list of per-LED
   * frames shown `holdMs` each, looping — what the alternate-colour feature and the
   * Police preset build. Agent-rendered, so it survives the phone closing. Older
   * agents 404/400 -> resolves false and the caller degrades.
   *
   * `holds` (agent >= 2.9.91) is an OPTIONAL per-frame duration list (one ms per
   * frame, len === frames): each frame can linger a different length of time. When
   * omitted every frame shows for the uniform `holdMs`. Agents that predate it
   * ignore `holds` and fall back to `holdMs`, so always send a sensible `holdMs`.
   */
  setStripSequence(
    settings: ConnSettings,
    strip: string,
    seq: {
      frames: (Rgb | null)[][]; holdMs: number; loop?: boolean;
      brightness?: number; holds?: number[];
    },
  ): Promise<boolean> {
    // Only forward `holds` when it is a clean per-frame list (one entry per frame);
    // otherwise let the box use the uniform holdMs.
    const holds = Array.isArray(seq.holds) && seq.holds.length === seq.frames.length
      ? seq.holds.map((h) => Math.round(h))
      : undefined;
    return request<{ ok: boolean }>(settings, '/api/leds/sequence', {
      method: 'POST',
      body: {
        strip, frames: seq.frames, hold_ms: Math.round(seq.holdMs),
        loop: seq.loop ?? true,
        ...(seq.brightness != null ? { brightness: Math.round(seq.brightness) } : {}),
        ...(holds ? { holds } : {}),
      },
    })
      .then((r) => !!r?.ok)
      .catch(() => false);
  },

  /**
   * Built-in strip THEMES served by the box (agent >= 2.9.97). The catalog lives
   * in the agent, so new themes ship with a box update and appear here without an
   * app resubmit. Probe-and-appear: null on a 404 (older agent) so the app falls
   * back to its own built-in preset seeds.
   */
  ledThemes(settings: ConnSettings): Promise<LedTheme[] | null> {
    return request<{ themes: LedTheme[] }>(settings, '/api/leds/themes')
      .then((r) => (Array.isArray(r?.themes) ? r.themes : []))
      .catch((e) => (e instanceof ApiError && e.status === 404 ? null : []));
  },

  /** Play a built-in theme (by id) on a strip — the box generates the frames
   *  sized to the strip. The id must be one the box advertised in ledThemes(). */
  applyLedTheme(
    settings: ConnSettings, strip: string, theme: string, brightness?: number,
  ): Promise<boolean> {
    return request<{ ok: boolean }>(settings, '/api/leds/theme', {
      method: 'POST',
      body: { strip, theme, ...(brightness != null ? { brightness: Math.round(brightness) } : {}) },
    })
      .then((r) => !!r?.ok)
      .catch(() => false);
  },

  /**
   * Game Aura (agent advertises `aura: true`): paint a STATIC per-LED palette
   * across a strip — one `{r,g,b}` per LED, sampled app-side from a game's cover
   * art (see lib/auraPalette + lib/auraArt). `strip` is a prefix the box sent in
   * leds()'s `strips`; the agent looks it up (404 otherwise) and REJECTS a frame
   * whose length ≠ the strip's LED count or whose channels fall outside 0-255, so
   * a bad frame paints nothing. `colors` must therefore already be exactly the
   * strip's LED count (the caller sizes the sample to it). The agent renders it on
   * its own thread and persists it, so it survives the app closing and a reboot.
   * Resolves false on any failure; the caller re-reads /api/leds for the real
   * state (§11). Older agents 404 → false, and the control was hidden anyway.
   */
  paintStripAura(
    settings: ConnSettings,
    strip: string,
    colors: Rgb[],
  ): Promise<boolean> {
    return request<{ ok: boolean }>(settings, '/api/leds/aura', {
      method: 'POST',
      body: { strip, colors },
    })
      .then((r) => !!r?.ok)
      .catch(() => false);
  },

  /**
   * OpenRGB controllers (whole-system / addressable RGB) + their state (agent >=
   * 2.9.84, cap `openrgb`). Probe-and-appear: null on a 404 (older agent) so the
   * OpenRGB card hides; an `available: false` payload (no OpenRGB server on the
   * box) hides it too.
   */
  openrgb(
    settings: ConnSettings,
    caps: BoxCaps | undefined = cachedCaps(settings),
  ): Promise<OpenRgbState | null> {
    return probeGated(caps?.openrgb, () =>
      probeOrNull(request<OpenRgbState>(settings, '/api/openrgb')));
  },

  /**
   * Set an OpenRGB device to a solid colour or an animated effect (the real
   * multi-zone scanner). `device` is an int index the box itself sent in
   * openrgb()'s list — the agent looks it up in its live controller list and
   * 404s an unknown one, so this can never aim at a device the box didn't offer.
   * Resolves false on any failure; the caller re-reads /api/openrgb (§11).
   */
  openrgbSet(
    settings: ConnSettings,
    device: number,
    patch: { effect: LedEffect; color?: Rgb; speed?: number; brightness?: number },
  ): Promise<boolean> {
    return request<{ ok: boolean }>(settings, '/api/openrgb/set', {
      method: 'POST',
      body: { device, ...patch },
    })
      .then((r) => !!r?.ok)
      .catch(() => false);
  },

  /** Enter Couch Mode: fling Game Mode onto `output` (HDR optional). */
  couchModeStart(
    settings: ConnSettings,
    output: string,
    hdr = false,
  ): Promise<CouchModeStartResult> {
    return request(settings, '/api/couch-mode', {
      method: 'POST',
      body: { output, hdr },
    });
  },

  /** Couch Mode ceremony status. Probe-and-appear: null on 404 (older agent, or
      the box can't do the handoff) so the sheet degrades to the synchronous
      path and never polls a route that isn't there. */
  /**
   * Big Picture — Couch Mode's degraded tier (agent >= 2.9.70), for a box with
   * Steam but no gamescope session. Its own endpoint rather than a couch-mode
   * option because that one returns a staged JOB and this is one synchronous
   * action; folding them would make one shape mean two things.
   *
   * NOTE there is deliberately no "is Big Picture showing" read: the agent
   * measured that unprobeable (steamwebhelper carries the -gamepadui flag
   * whether BPM is up or closed), so the UI offers both actions rather than
   * rendering a toggle that would lie about the box's state.
   */
  bigPicture(settings: ConnSettings, op: 'open' | 'close'): Promise<ActionResult> {
    // `body` is the RAW object: request() stringifies it. Passing a string
    // here double-encodes it ("{\"op\":\"open\"}") and the agent correctly
    // answers 400 — which is exactly what the box logged the first time this
    // button was pressed in the harness.
    return request(settings, '/api/big-picture', {
      method: 'POST',
      body: { op },
    });
  },

  couchModeStatus(settings: ConnSettings): Promise<CeremonyStatus | null> {
    return probeOrNull(
      request<CeremonyStatus>(settings, '/api/couch-mode/status'));
  },

  /** Exit Couch Mode: return the box to its desktop session. */
  desktopMode(settings: ConnSettings): Promise<{ ok: boolean }> {
    return request(settings, '/api/desktop-mode', { method: 'POST' });
  },

  /**
   * Open the box's drop dir in its file manager after a file drop
   * (agent >= 2.9.55). Desktop-only on the box side: in Game Mode it answers
   * 200 with {opened:false, reason} rather than pretending, so the caller can
   * show the reason instead of a lie. Takes no arguments — the agent opens its
   * OWN drop dir, nothing client-supplied.
   */
  revealDrop(settings: ConnSettings): Promise<RevealResult> {
    return request(settings, '/api/upload/reveal', { method: 'POST' });
  },

  /**
   * Guide-hold trigger settings, or null when the box can't do it (older agent,
   * no Couch Mode handoff, or an agent that can't read /dev/input). null means
   * "hide the row" — the same probe-and-appear shape as the screensaver.
   */
  guideHold(settings: ConnSettings): Promise<GuideHold | null> {
    return probeOrNull(request<GuideHold>(settings, '/api/guide-hold'));
  },

  /** Patch the guide-hold settings. Omitted fields keep their current value. */
  guideHoldSet(
    settings: ConnSettings,
    patch: { enabled?: boolean; hold_ms?: number; uniq?: string },
  ): Promise<GuideHold & { ok: boolean }> {
    return request(settings, '/api/guide-hold', { method: 'POST', body: patch });
  },

  /** Arm a delayed suspend/poweroff. */
  powerSleep(
    settings: ConnSettings,
    delay_s: number,
    action: 'suspend' | 'poweroff',
  ): Promise<{ sleep: PowerSleep | null }> {
    return request(settings, '/api/power/sleep', { method: 'POST', body: { delay_s, action } });
  },
  /** Cancel the armed sleep timer (idempotent). */
  powerSleepCancel(settings: ConnSettings): Promise<{ sleep: null }> {
    return request(settings, '/api/power/sleep', { method: 'DELETE' });
  },

  /** Set the RTC wake alarm to an absolute epoch. */
  powerWake(settings: ConnSettings, at: number): Promise<{ wake: PowerWake | null }> {
    return request(settings, '/api/power/wake', { method: 'POST', body: { at } });
  },
  /** Clear the RTC wake alarm (idempotent). */
  powerWakeCancel(settings: ConnSettings): Promise<{ wake: null }> {
    return request(settings, '/api/power/wake', { method: 'DELETE' });
  },
};

// ---------- Formatting helpers ----------

export function humanizeUptime(s: number): string {
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}
