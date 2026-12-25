/**
 * WebSocket client for the Couchside agent virtual gamepad (protocol v2).
 *
 * Endpoint: ws://<host>:<port>/ws/gamepad?token=<token>
 * The session creates a virtual Xbox 360 pad on connect; mouse + keyboard
 * uinput devices are created lazily on the server on first use and torn down
 * with the pad on disconnect.
 *
 * Client -> server (one JSON object per text frame):
 *   -- gamepad (v1) --
 *   {"t":"b","k":K,"v":0|1}            button
 *   {"t":"t","k":"lt"|"rt","v":0..255} analog trigger
 *   {"t":"s","k":"l"|"r","x":F,"y":F}  stick, -1..1, +y DOWN
 *   {"t":"ping"}                       keepalive
 *   -- mouse (v2) --
 *   {"t":"m","dx":I,"dy":I}            relative move (REL_X/REL_Y)
 *   {"t":"mb","k":"l"|"r"|"m","v":0|1} button (BTN_LEFT/RIGHT/MIDDLE)
 *   {"t":"mw","dy":I}                  vertical wheel (dy>0 = scroll up)
 *   -- absolute pointer (remote-desktop P2, opt-in portal module) --
 *   {"t":"ma","x":F,"y":F}             absolute move, x/y normalized 0..1 of the
 *                                      frame (xdg-desktop-portal NotifyPointer-
 *                                      MotionAbsolute). Additive: an agent/box
 *                                      without the module drops it (no-op).
 *   {"t":"mbp","k":"l"|"r"|"m","v":0|1} portal pointer button (NotifyPointerButton)
 *   -- keyboard (v2) --
 *   {"t":"kt","text":S}                type a string
 *   {"t":"k","key":NAME}              a single special key
 * Server -> client: {"t":"hello","dev":...,"text":"unicode"|"ascii"} |
 *   {"t":"pong"} | {"t":"err","msg":...}
 *   The hello `text` field advertises how much of a typed string the agent can
 *   deliver; sendText() strips non-typeable chars when it is not "unicode".
 */
import { openBoxSocket, type BoxSocketLike } from './boxTransport.ts';
import type { Settings } from './settings';

export type GamepadStatus =
  | 'connecting'
  | 'connected'
  | 'error'
  | 'closed'
  /** Another device took the controller (old agent 2.9.1 sends code=replaced).
      Deliberately NOT auto-reconnected — that caused two paired phones to kick
      each other in an endless war. The user takes back control explicitly. */
  | 'replaced'
  /** Connected but WAITING for the current holder to pass control (agent >=
      2.9.2, our handoff pref = ask). Socket stays open; can force after a
      timeout. `dev` carries the holder's name. */
  | 'waiting'
  /** We held control and it was passed/taken (agent >= 2.9.2). Socket stays
      open; can request it back. `dev` carries the new holder's name. */
  | 'released';

export type ButtonKey =
  | 'a'
  | 'b'
  | 'x'
  | 'y'
  | 'lb'
  | 'rb'
  | 'l3'
  | 'r3'
  | 'start'
  | 'select'
  | 'guide'
  | 'dl'
  | 'dr'
  | 'du'
  | 'dd';

/** Windows desktop system shortcuts (one-shot chords the agent expands). */
export type SystemChord = 'win' | 'alt-tab' | 'lock' | 'taskmgr';

/**
 * SteamOS/Bazzite (KDE Plasma) desktop actions the Linux agent maps on the
 * {t:'k'} channel: 'meta' taps Super (opens the Kickoff "start menu"),
 * 'overview' fires the KWin overview chord (Meta+W). Gated in the UI on
 * caps.desktop; an agent that doesn't know the name drops the frame.
 */
export type DesktopKey = 'meta' | 'overview';

export type TriggerKey = 'lt' | 'rt';
export type StickKey = 'l' | 'r';

/** Mouse button keys (BTN_LEFT/RIGHT/MIDDLE). */
export type MouseButton = 'l' | 'r' | 'm';

/** Special keys the server maps to KEY_* codes (see protocol v2). */
/**
 * Key names every agent has accepted since the protocol's original set. Used to
 * answer supportsKey() for an agent too old to advertise hello.keys — anything
 * outside this set is assumed unsupported there.
 */
const LEGACY_KEYS: ReadonlySet<string> = new Set([
  'backspace', 'enter', 'tab', 'esc', 'space',
  'up', 'down', 'left', 'right', 'home', 'end',
]);

export type SpecialKey =
  | 'backspace'
  | 'enter'
  | 'tab'
  | 'esc'
  | 'space'
  | 'up'
  | 'down'
  | 'left'
  | 'right'
  | 'home'
  | 'end'
  /** Shift+Tab — walks a web page's focus ring BACKWARDS (agent >= 2.9.95).
   *  Only send it when the agent advertises it in hello.keys: an agent that
   *  does not know a name replies {t:'err'} and CLOSES the session. */
  | 'shifttab';

/**
 * Named key COMBINATIONS the combo panel fires (agent >= 2.9.100, expanded from
 * COMBO_CHORDS). Ride the SAME {t:'k'} channel as SpecialKey, so the same
 * unknown-name-closes-the-session rule applies — always gate on supportsCombo().
 */
export type KeyCombo =
  | 'copy'
  | 'paste'
  | 'cut'
  | 'undo'
  | 'selectall'
  | 'find'
  | 'closetab'
  | 'closewin';

export const BUTTON_KEYS: ButtonKey[] = [
  'a',
  'b',
  'x',
  'y',
  'lb',
  'rb',
  'l3',
  'r3',
  'start',
  'select',
  'guide',
  'dl',
  'dr',
  'du',
  'dd',
];

/**
 * Keepalive ping cadence. 5s (was 20s) doubles as a radio-wake trickle for
 * SteamOS handhelds: their WiFi power-save lets the radio doze between sparse
 * packets, adding 20–90ms of jitter to the first inputs after an idle gap
 * (measured on a Legion Go — WS RTT p50 was LOWER under load than idle).
 * ~30 bytes every 5s is free; the phone's radio is already up (screen on).
 */
const PING_INTERVAL_MS = 5_000;

// ---------- d-pad input trace (diagnostic) ---------------------------------
/**
 * Rolling record of every BUTTON frame this app tried to send, and whether it
 * actually left the socket.
 *
 * Exists because the "swipe sticks and keeps going" bug is intermittent and
 * therefore not reproducible on demand. The agent's d-pad is a LATCHED
 * absolute axis, so ONE lost `v:0` pins it forever — and sendRaw() has two
 * paths that drop a frame with no error at all (socket not OPEN, and a throw
 * mid-send). Without this, a stuck episode leaves zero evidence.
 *
 * Reading a captured trace after an episode:
 *   last entry is `v:1`            -> the release was never even ATTEMPTED,
 *                                     i.e. the JS thread stalled and the timer
 *                                     never ran. (Look for a time gap.)
 *   last entry is `v:0 sent`       -> the client sent the release and it died
 *                                     downstream (wire or agent).
 *   last entry is `v:0 drop:...`   -> the release was attempted while the
 *                                     socket was not OPEN, and vanished here.
 *
 * MODULE level on purpose: a GamepadClient is recreated on reconnect, so
 * instance state would be wiped by the very disconnect worth investigating.
 */
export type InputTraceEntry = { at: number; k: string; v: number; how: string };
const TRACE_MAX = 60;
const inputTrace: InputTraceEntry[] = [];

function wsStateName(ws: { readyState?: number } | null | undefined): string {
  if (!ws) return 'none';
  return ['connecting', 'open', 'closing', 'closed'][ws.readyState ?? 3] ?? 'unknown';
}

function traceButton(k: string | undefined, v: number | undefined, how: string): void {
  if (!k) return;
  inputTrace.push({ at: Date.now(), k, v: v ?? -1, how });
  if (inputTrace.length > TRACE_MAX) inputTrace.shift();
}

/**
 * Keepalive instrumentation.
 *
 * The agent reaps any gamepad socket that receives NOTHING for 12s
 * (GAMEPAD_IDLE_TIMEOUT_S), which is safe only if this client's 5s ping is
 * actually arriving. Measured on a live box: sessions survived 22-25s while the
 * user was touching the screen (input frames feed the same timer) and then died
 * at exactly 12.1s once idle — while HTTP polling kept succeeding throughout. A
 * synthetic client on the box pinging every 5s survived 40s, and the same client
 * with pings disabled died at 12.1s. So the agent is fine and this side's ping
 * is not landing.
 *
 * What that leaves is two candidates these counters separate, which reading the
 * code cannot: the interval stops firing, or the send is swallowed. sendRaw has
 * two silent-drop paths (socket not OPEN, and send() throwing) that were traced
 * ONLY for button frames — a dropped ping went completely unrecorded.
 *
 * Module level, like inputTrace above: the client is recreated on reconnect, so
 * instance state would be wiped by the very disconnect worth investigating.
 */
export const wsTrace = {
  /** Interval callback entered. If this stops climbing, the timer died. */
  timerFires: 0,
  /** ws.send() returned without throwing. */
  pingsSent: 0,
  /** Socket was not OPEN at send time (silent drop #1). */
  pingsDroppedNotOpen: 0,
  /** send() threw (silent drop #2). */
  pingsThrew: 0,
  /** Watchdog decided the pipe was dead and tore down. */
  watchdogTeardowns: 0,
  lastPingAt: 0,
  lastInboundAt: 0,
  lastSocketState: 'none',
  lastError: '' as string,

  // --- the counters that tell the "green pill, dead mouse" cases apart -------
  // After a Couch-Mode switch the trackpad can die while the pill stays green,
  // and READING the code cannot say which of three things is happening. Each
  // counter isolates one; they are only meaningful read together:
  //
  //   inputSends climbing while the cursor is dead -> frames ARE leaving the
  //              phone, so the fault is downstream (mute socket / the box).
  //   inputSends flat while the user swipes        -> sendRaw is never reached:
  //              the touch path is frozen, not the socket.
  //   recoveries climbing but nothing improves     -> the input-driven recovery
  //              fires and the REBUILT socket is mute too.
  //   recoveries flat while inbound is stale       -> the recovery CONDITION is
  //              wrong (e.g. status is not 'connected' when we assume it is).
  /** Input (non-ping) frames handed to ws.send() without throwing. */
  inputSends: 0,
  /** Input frames dropped because the socket was not OPEN. */
  inputDropped: 0,
  /** Times the input-driven zombie recovery rebuilt the socket. */
  recoveries: 0,
  /** Times open() dialed a socket — a reconnect of any origin. */
  opens: 0,
};
if (typeof globalThis !== 'undefined') {
  (globalThis as Record<string, unknown>).__wsTrace = wsTrace;
}

/** Snapshot for the on-device panel — a device build has no JS console. */
export function getWsTrace(): typeof wsTrace & { inboundAgeMs: number; pingAgeMs: number } {
  const now = Date.now();
  return {
    ...wsTrace,
    inboundAgeMs: wsTrace.lastInboundAt ? now - wsTrace.lastInboundAt : -1,
    pingAgeMs: wsTrace.lastPingAt ? now - wsTrace.lastPingAt : -1,
  };
}

/** Newest last. Copy, so callers can't mutate the buffer. */
export function getInputTrace(): InputTraceEntry[] {
  return inputTrace.slice();
}

export function clearInputTrace(): void {
  inputTrace.length = 0;
}
/** Per-stick send throttle: ~50 Hz. */
const STICK_INTERVAL_MS = 20;
/**
 * Mouse-move send throttle: ~90 Hz. Deltas that arrive between sends are
 * accumulated (coalesced) and flushed as one {"t":"m"} frame, so a burst of
 * PanResponder callbacks never floods the socket yet no motion is lost.
 */
const MOUSE_MOVE_INTERVAL_MS = 11;
/**
 * Guide+A "Quick Access Menu" chord hold. Steam needs A to register while Guide
 * is still held; 120ms sits in the reliable 80-150ms window for SteamOS.
 */
const QAM_CHORD_HOLD_MS = 120;
/**
 * Head start for Guide before A in the QAM chord. Sending both in the same tick
 * often reads as a bare Guide press (which opens the Steam menu, not the QAM),
 * so hold Guide alone briefly first.
 */
const QAM_GUIDE_LEAD_MS = 60;
/**
 * First retry is near-immediate: a WS drop is usually a WiFi blip or an agent
 * restart, and a 150ms retry against the cached IP reconnects before the user
 * notices. Later steps back off normally for a genuinely-down box.
 */
const BACKOFF_MS = [150, 1000, 2000, 4000];
/**
 * Abort a socket stuck in CONNECTING. React Native's WebSocket has no connect
 * timeout of its own: dialing a stale cached IP (DHCP moved the box) emits no
 * error until the OS gives up (30s+ of frozen "connecting…"). 4s comfortably
 * covers the slow path that actually works — mDNS resolution was measured at
 * ~1.6s on Android — while cutting dead-target hangs short so the reconnect
 * alternation can try the other address.
 */
const CONNECT_TIMEOUT_MS = 4000;
/**
 * Connect budget handed to the PINNED (secure-box) socket, kept BELOW
 * CONNECT_TIMEOUT_MS on purpose.
 *
 * A pinned connect is not just a TCP dial: connectPinned (boxTls) does the TLS
 * handshake AND polls getPeerCertificate() to verify the modulus, up to its own
 * cert-poll deadline. With that deadline at its 6 s default and this client's
 * connect watchdog at 4 s, a reconnect on a secure box kept getting ABORTED by the
 * watchdog at 4 s while the pin check was still polling — the socket never reached
 * OPEN, `attempt` never reset (it only reset on a server frame), and each aborted
 * dial stacked the backoff (150→1000→2000→4000 ≈ 8 s of dead cursor). Handing the
 * pinned socket a 3 s budget makes connectPinned's OWN timer fire FIRST on a
 * genuinely dead/slow target — a clean reject → onclose → one snappy backoff step —
 * so the socket is never left stuck in CONNECTING for the blunt watchdog to abort a
 * connect that was about to succeed. A healthy LAN cert-verify is a few ms, far
 * inside this. The 4 s watchdog stays as the backstop for a stalled WS upgrade.
 * Plaintext ws:// ignores it (no such option); it only shapes the secure path.
 */
const PINNED_CONNECT_TIMEOUT_MS = 3000;

export type GamepadStatusListener = (status: GamepadStatus, dev: string | null) => void;

type Conn = Pick<
  Settings,
  'host' | 'port' | 'token' | 'lastIp' | 'secure' | 'tlsPort' | 'pinModulus'
>;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Round to 3 decimals to keep frames small; precision beyond this is noise. */
function q(v: number): number {
  return Math.round(clamp(v, -1, 1) * 1000) / 1000;
}

/** Quantize an ABSOLUTE normalized coordinate to 0..1 (NOT -1..1 like q()).
 *  For {t:'ma'} portal moves; the agent multiplies by the stream dimensions. */
function q01(v: number): number {
  return Math.round(clamp(v, 0, 1) * 1000) / 1000;
}

// Steam search focus walk. Counts are deliberately generous: an arrow at the
// edge of Steam's top bar is a no-op, so overshooting is free while
// undershooting lands on the wrong control. Both 3 and 5 UP presses were
// measured reaching the same place.
const SEARCH_UP_PRESSES = 4;
const SEARCH_LEFT_PRESSES = 10;
// Steam drops keys sent faster than its UI settles. 120ms was the interval that
// worked on hardware; the whole walk is then well under two seconds.
const SEARCH_KEY_GAP_MS = 120;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class GamepadClient {
  private ws: BoxSocketLike | null = null;
  private status: GamepadStatus = 'closed';
  private dev: string | null = null;
  /** Text capability from the hello frame ('unicode'|'ascii'); null until known. */
  private textCaps: 'unicode' | 'ascii' | null = null;
  /**
   * Named keys/chords this agent accepts, from hello.keys (agent >= 2.9.95).
   * null while unknown (older agent, or before hello).
   *
   * This exists because an unknown key name is not ignored by the agent — it
   * raises and CLOSES the session. So a newer app must feature-detect rather
   * than blind-fire a name an older box has never heard of.
   */
  private keyNames: Set<string> | null = null;
  private listener: GamepadStatusListener | null = null;

  // Input-injection paused state, signalled by the server (Windows agent):
  // input is refused while the box is locked / not the active desktop / an
  // elevated window has focus. The session stays connected; this just lets the
  // Pad tab hint at why nothing is moving.
  private inputBlocked = false;
  private blockedMsg: string | null = null;
  private blockedListener:
    | ((blocked: boolean, msg: string | null) => void)
    | null = null;

  // On-TV text-focus push (agent >= 2.9.12, webOS). The backend sends
  // input_focus{open,value} when a text field on the TV gains/loses focus, so
  // the app can auto-raise its keyboard. This is a transient EVENT, not a
  // persisted state — the listener fires only on receipt (no replay on
  // subscribe), so a freshly mounted view never re-pops a stale keyboard.
  private inputFocusListener:
    | ((open: boolean, value: string) => void)
    | null = null;

  // Controller handoff (agent >= 2.9.2). When this phone HOLDS control and
  // another asks for it, the agent sends control_request{name}; the UI prompts
  // Pass/Keep. controlRequest holds the pending requester name (or null).
  private controlRequest: string | null = null;
  private controlReqListener: ((name: string | null) => void) | null = null;
  /** Fires when the BOX raised its on-screen keyboard (agent >= 2.9.38). */
  private oskListener: (() => void) | null = null;
  /** Ask-to-pass vs grab-control, read from prefs at connect() time. */
  private handoffAsk = true;
  /** Ask the agent NOT to create a virtual gamepad for this session (agent
   *  >= 2.9.39). Set when the user has chosen keyboard mode: without it the
   *  agent creates a pad on connect and Steam announces a controller every
   *  time the app foregrounds. Older agents ignore the param. */
  private noPad = false;
  private noPadAcknowledged = false;
  private cameraKeys = false;
  /** This device's label, sent so the holder's prompt can name the requester. */
  private deviceName = 'A device';

  /** True between connect() and close(): reconnect on failure while set. */
  private active = false;
  private conn: Conn | null = null;
  private attempt = 0;
  /**
   * When true, open() dials the ALTERNATE address (the mDNS hostname) instead
   * of the primary (the cached IP). The cached IP is primary because it was
   * measured ~9ms to connect where Android mDNS resolution takes ~1.6s — with
   * hostname-first, every reconnect stalled the remote for that long. Failed
   * attempts alternate this so a box whose IP moved (DHCP) is still reached
   * via its .local name on the next try. Sticky while the target stays the
   * same, so a working path keeps being used.
   */
  private useFallback = false;

  private pingTimer: ReturnType<typeof setInterval> | null = null;
  /** Timestamp of the last frame RECEIVED on the current socket — the liveness
   *  signal the ping watchdog checks. Any inbound frame counts (pong, hello,
   *  waiting…): each one proves the pipe is genuinely two-way. */
  private lastInbound = 0;
  /** Wall-clock of the last INPUT frame we sent (mouse/button/key/stick — not a
   *  ping). Lets the watchdog react faster while the user is actively driving:
   *  a half-dead socket mid-drag (a Game-Mode Wi-Fi blip during a Couch Mode
   *  switch) should reconnect in ~one ping interval, not the full idle window,
   *  so the trackpad doesn't freeze for 12s. */
  private lastInputAt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  /** Aborts a socket stuck in CONNECTING (see CONNECT_TIMEOUT_MS). */
  private connectTimer: ReturnType<typeof setTimeout> | null = null;

  private stickLastSent: Record<StickKey, number> = { l: 0, r: 0 };
  private stickPending: Record<StickKey, { x: number; y: number } | null> = {
    l: null,
    r: null,
  };
  private stickTimer: Record<StickKey, ReturnType<typeof setTimeout> | null> = {
    l: null,
    r: null,
  };

  // Mouse-move coalescing: accumulate sub-throttle deltas and flush on a
  // trailing timer so fast drags don't storm the socket.
  private mouseLastSent = 0;
  private mousePending: { dx: number; dy: number } = { dx: 0, dy: 0 };
  private mouseTimer: ReturnType<typeof setTimeout> | null = null;

  /** Register the (single) status listener; fires immediately with current state. */
  onStatus(fn: GamepadStatusListener | null): void {
    this.listener = fn;
    if (fn) fn(this.status, this.dev);
  }

  /** Register the (single) control-request listener; fires immediately. Gets
   *  the requesting device's name while a handoff is pending, else null. */
  onControlRequest(fn: ((name: string | null) => void) | null): void {
    this.controlReqListener = fn;
    if (fn) fn(this.controlRequest);
  }

  private setControlRequest(name: string | null): void {
    if (this.controlRequest === name) return;
    this.controlRequest = name;
    if (this.controlReqListener) this.controlReqListener(name);
  }

  /**
   * Register the on-screen-keyboard listener (agent >= 2.9.38).
   *
   * Fires when the BOX raised its own keyboard, so the phone can raise its
   * keyboard and let you type or paste instead of thumb-picking letters on a
   * grid. An older agent simply never sends the frame, so this stays inert.
   */
  onOsk(fn: (() => void) | null): void {
    this.oskListener = fn;
  }

  /** Holder taps "Pass control": hand off to the waiting device. */
  grantControl(): void {
    this.sendRaw({ t: 'grant' });
    this.setControlRequest(null);
  }

  /** Holder taps "Keep control": refuse the pending request. */
  denyControl(): void {
    this.sendRaw({ t: 'deny' });
    this.setControlRequest(null);
  }

  /** Waiter/released device asks the current holder to pass control. */
  requestControl(): void {
    this.sendRaw({ t: 'request' });
  }

  /** Waiter takes control when the holder never answered (post-timeout). */
  forceControl(): void {
    this.sendRaw({ t: 'force' });
  }

  /**
   * Register the (single) input-blocked listener; fires immediately with the
   * current state. Fires with `true` when the server reports input injection
   * is paused (box locked / not the active desktop / elevated window focused)
   * and `false` when it resumes or the connection drops.
   */
  onInputBlocked(
    fn: ((blocked: boolean, msg: string | null) => void) | null,
  ): void {
    this.blockedListener = fn;
    if (fn) fn(this.inputBlocked, this.blockedMsg);
  }

  /**
   * Register the (single) on-TV text-focus listener. Unlike the state
   * listeners above it does NOT fire immediately: input_focus is an event, so
   * replaying a stale value on subscribe could pop the keyboard for a field the
   * user already left. Fires with (open, value) on each pushed transition.
   */
  onInputFocus(fn: ((open: boolean, value: string) => void) | null): void {
    this.inputFocusListener = fn;
  }

  private emitInputFocus(open: boolean, value: string): void {
    if (this.inputFocusListener) this.inputFocusListener(open, value);
  }

  getStatus(): GamepadStatus {
    return this.status;
  }

  /**
   * Live snapshot of THIS client's socket state, for the on-Pad diagnostics
   * panel.
   *
   * Separate from getWsTrace() on purpose: the module-level trace stamps
   * `lastInboundAt` from inside the ping interval, so when that interval is the
   * thing that froze, the trace's own idea of "last inbound" freezes with it.
   * These fields are read straight off the instance at call time, so they stay
   * true even when every timer is dead — which is exactly the state worth
   * inspecting.
   */
  getDiagnostics(): {
    status: GamepadStatus;
    active: boolean;
    socket: string;
    inboundAgeMs: number;
    inputAgeMs: number;
    pingTimerArmed: boolean;
    reconnectPending: boolean;
    staleByWatchdog: boolean;
  } {
    const now = Date.now();
    const inboundAge = this.lastInbound ? now - this.lastInbound : -1;
    return {
      status: this.status,
      active: this.active,
      socket: wsStateName(this.ws),
      inboundAgeMs: inboundAge,
      inputAgeMs: this.lastInputAt ? now - this.lastInputAt : -1,
      pingTimerArmed: this.pingTimer != null,
      reconnectPending: this.reconnectTimer != null,
      // The exact predicate the input-driven recovery gates on, so the panel
      // shows whether that recovery COULD fire instead of leaving us to guess.
      staleByWatchdog:
        this.status === 'connected' && inboundAge > PING_INTERVAL_MS * 2.5,
    };
  }

  /**
   * Open (or re-open) the connection. Idempotent: calling it again with the
   * same target while already connecting/connected is a no-op, so re-renders,
   * StrictMode double-invokes, and repeated focus events can't tear down a
   * healthy socket.
   */
  connect(conn: Conn, opts?: { handoffAsk?: boolean; deviceName?: string; noPad?: boolean }): void {
    if (opts?.handoffAsk != null) this.handoffAsk = opts.handoffAsk;
    if (opts?.noPad != null && opts.noPad !== this.noPad) {
      // The flag is read at HANDSHAKE time, so a change only takes effect on a
      // new socket. Drop the current one so toggling the pref applies now
      // rather than at the next accidental reconnect.
      this.noPad = opts.noPad;
      this.teardownSocket(false);
    }
    if (opts?.deviceName) this.deviceName = opts.deviceName;
    const same =
      this.conn != null &&
      this.conn.host === conn.host &&
      this.conn.port === conn.port &&
      this.conn.token === conn.token;
    // Always take the latest conn (a refreshed lastIp must be visible to
    // future reconnects), but never tear down a healthy socket for it.
    this.conn = conn;
    // A latched 'connected'/'connecting' status is NOT proof of a usable socket.
    // teardownSocket(false) nulls this.ws WITHOUT resetting status (the noPad
    // branch above does exactly this), and a missed/coalesced background event
    // can leave status stuck 'connected' over a socket that has since closed.
    // If we no-op on status alone we strand a zombie: null socket, ping stopped,
    // nothing scheduled to reconnect, every input frame silently dropped, and
    // only a force-quit recovers. So only no-op when the socket is genuinely
    // still CONNECTING or OPEN; otherwise fall through to open() and rebuild it.
    // A socket that merely reads OPEN is not proof of a usable pipe: the box now
    // keepalives the TCP (its WS PING draws an OS-level auto-PONG that rides no
    // JS timer), so a socket orphaned by a foreground JS freeze stays OPEN yet
    // silent. Treat OPEN as alive only while it is also FRESH — an inbound frame
    // within the watchdog window — so the tab-focus listener, which fires
    // connect() WITHOUT ensureLive(), can't no-op over a stale zombie. A
    // CONNECTING socket is mid-dial and always left alone. Same liveness test as
    // ensureLive() so the two never disagree.
    const wsAlive =
      this.ws != null &&
      (this.ws.readyState === 0 /* CONNECTING — mid-dial, leave it */ ||
        (this.ws.readyState === 1 /* OPEN */ &&
          Date.now() - this.lastInbound < PING_INTERVAL_MS * 2.5));
    if (
      same &&
      this.active &&
      wsAlive &&
      (this.status === 'connected' || this.status === 'connecting')
    ) {
      return;
    }
    if (!same) this.useFallback = false;
    this.active = true;
    this.attempt = 0;
    this.clearReconnect();

    this.open();
  }

  /** Best-effort release of everything, then a clean close. Stops reconnecting. */
  close(): void {
    this.active = false;
    this.clearReconnect();
    this.releaseAll();
    this.teardownSocket(true);
    this.setStatus('closed', null);
  }

  /**
   * Force a live socket when the app returns to the foreground. The AppState
   * handler also calls connect(), but connect() is idempotent and (correctly)
   * will not rebuild a socket that is CONNECTING or OPEN. A socket can be OPEN
   * yet half-dead — iOS keeps buffering our sends without erroring after a
   * Wi-Fi blip or a backgrounded suspend, so every frame vanishes while
   * readyState still says OPEN. The pong watchdog only catches that after
   * ~2.5 idle intervals, and only while it is still running (a backgrounded
   * app freezes the timer). So on foreground: if the socket is not provably
   * live — null, not OPEN, or silent longer than the watchdog deadline —
   * reconnect NOW instead of waiting the watchdog out (or forever). A socket
   * still CONNECTING is left alone: a just-fired connect() is mid-dial, not
   * dead, and tearing it down here would double-open.
   */
  ensureLive(): void {
    if (!this.active) return;
    const ws = this.ws;
    const live =
      ws != null &&
      (ws.readyState === 0 /* CONNECTING — mid-dial, leave it */ ||
        (ws.readyState === 1 /* OPEN */ &&
          Date.now() - this.lastInbound < PING_INTERVAL_MS * 2.5));
    if (live) return;
    this.attempt = 0;
    this.clearReconnect();
    this.open(); // tears the stale socket down + sets status 'connecting'
  }

  /**
   * We believe we're 'connected', but no inbound frame (pong or server message)
   * has arrived for longer than ~1.3 ping intervals — a pong was missed, so the
   * pipe is probably half-dead even though readyState still says OPEN. Lets the
   * UI degrade the status pill from green to amber ("no response") BEFORE the
   * pong watchdog gives up (1.4–2.5 intervals), instead of showing a live-green
   * pill over a dead socket. The 1.3× floor stays above one whole interval so a
   * healthy socket between pongs is never flagged. Read on a poll — the client
   * does not push a frame for this.
   */
  isStale(): boolean {
    return (
      this.status === 'connected' &&
      this.ws != null &&
      Date.now() - this.lastInbound > PING_INTERVAL_MS * 1.3
    );
  }

  /**
   * Force a fresh socket now — the status pill's tap-to-retry when a 'connected'
   * socket has gone stale. Unlike ensureLive() (conservative, auto-fired on
   * foreground) this does not second-guess: an explicit user tap means rebuild,
   * even inside the watchdog's grace window. connect() alone can't do this — its
   * guard sees the still-OPEN socket and no-ops.
   */
  reconnect(): void {
    if (!this.active) return;
    this.attempt = 0;
    this.clearReconnect();
    this.open();
  }

  /**
   * The recovery the OWNER found by hand: switch to another box and back, which
   * restores a dead cursor INSTANTLY where the plain retry above does not.
   *
   * That difference is the whole reason this exists. `reconnect()` calls
   * `open()` and nothing else; switching boxes runs `close()` then
   * `connect(otherConn)` then `connect(thisConn)`, which additionally
   *
   *   1. releaseAll()s the PAD state (buttons/triggers/sticks — note it does
   *      NOT cover mouse buttons, so this method releases those explicitly: a
   *      pointer button left down turns every move into a drag, which reads as
   *      "the mouse does nothing"), and
   *   2. clears `useFallback`, because connect() sees a DIFFERENT conn — so the
   *      next dial goes back to the IP-first address instead of staying pinned
   *      to whichever alternate a past failure selected. This is the candidate
   *      that actually fits a MOUSE fault; the pad-release half does not.
   *
   * Neither is reachable from reconnect(), and both survive a socket rebuild —
   * which is exactly the shape of a bug that a force-quit or a box-switch cures
   * and a retry does not. So do the same thing the owner does, in one call,
   * without inventing a placeholder box to bounce off.
   *
   * Deliberately NOT automatic: this is the tap-to-retry escalation, and it is
   * still symptom treatment. The root cause is under investigation (KI-053) —
   * whatever it turns out to be, having the known-good recovery one tap away
   * beats making people navigate twice.
   */
  hardReset(): void {
    const conn = this.conn;
    if (conn == null) return;
    this.releaseAll();
    // releaseAll() is pad-only; a held pointer button would otherwise survive
    // the reset and keep dragging on the far side.
    for (const b of ['l', 'r', 'm'] as MouseButton[]) this.sendMouseButton(b, 0);
    this.useFallback = false;
    this.attempt = 0;
    this.clearReconnect();
    this.teardownSocket(true);
    this.active = true;
    this.open();
  }

  sendButton(k: ButtonKey, v: 0 | 1): void {
    this.sendRaw({ t: 'b', k, v });
  }

  /**
   * Fire the Steam Deck "Quick Access Menu" (⋯) chord. Steam maps Guide + A on
   * an Xbox pad to the QAM (the right-side panel where Decky and other plugins
   * live), while Guide alone opens the Steam menu. So press Guide, then A (Guide
   * first, so it is already held when A registers), hold briefly, then release A
   * before Guide. Auto-releases: one call = one momentary ⋯ press. A no-op while
   * disconnected (sendRaw drops frames when the socket is down), and releaseAll()
   * on blur/close covers a chord interrupted mid-hold.
   */
  private padReleaseGeneration = 0;

  qamChord(): void {
    const generation = this.padReleaseGeneration;
    this.sendButton('guide', 1);
    // Hold Guide alone first, then press A, so Steam reads a real Guide+A chord
    // (QAM) rather than a bare Guide press (Steam menu). Release A before Guide.
    setTimeout(() => {
      if (generation !== this.padReleaseGeneration) return;
      this.sendButton('a', 1);
      setTimeout(() => {
        if (generation !== this.padReleaseGeneration) return;
        this.sendButton('a', 0);
        this.sendButton('guide', 0);
      }, QAM_CHORD_HOLD_MS);
    }, QAM_GUIDE_LEAD_MS);
  }

  sendTrigger(k: TriggerKey, v: number): void {
    this.sendRaw({ t: 't', k, v: Math.round(clamp(v, 0, 255)) });
  }

  /**
   * Throttled to ~50 Hz per stick. The rest position (0,0) bypasses the
   * throttle and cancels any pending frame so release always lands last.
   */
  sendStick(k: StickKey, x: number, y: number): void {
    if (x === 0 && y === 0) {
      const timer = this.stickTimer[k];
      if (timer) {
        clearTimeout(timer);
        this.stickTimer[k] = null;
      }
      this.stickPending[k] = null;
      this.stickLastSent[k] = Date.now();
      this.sendRaw({ t: 's', k, x: 0, y: 0 });
      return;
    }

    const now = Date.now();
    const elapsed = now - this.stickLastSent[k];
    if (elapsed >= STICK_INTERVAL_MS && this.stickTimer[k] == null) {
      this.stickLastSent[k] = now;
      this.sendRaw({ t: 's', k, x: q(x), y: q(y) });
      return;
    }

    // Too soon: keep only the latest value and flush it on a trailing timer.
    this.stickPending[k] = { x, y };
    if (this.stickTimer[k] == null) {
      this.stickTimer[k] = setTimeout(
        () => {
          this.stickTimer[k] = null;
          const p = this.stickPending[k];
          this.stickPending[k] = null;
          if (p) {
            this.stickLastSent[k] = Date.now();
            this.sendRaw({ t: 's', k, x: q(p.x), y: q(p.y) });
          }
        },
        Math.max(1, STICK_INTERVAL_MS - elapsed),
      );
    }
  }

  /** All buttons up, triggers zeroed, sticks centered. Best-effort. */
  releaseAll(): void {
    // A delayed QAM press must not outlive the surface that started it.
    this.padReleaseGeneration += 1;
    for (const k of BUTTON_KEYS) this.sendButton(k, 0);
    this.sendTrigger('lt', 0);
    this.sendTrigger('rt', 0);
    this.sendStick('l', 0, 0);
    this.sendStick('r', 0, 0);
  }

  // ---------- mouse (v2) ----------

  /**
   * Relative pointer move. Deltas are accumulated and sent at ~90 Hz; the
   * server creates the virtual mouse on the first frame. Zero-delta calls are
   * dropped so idle drags emit nothing.
   */
  sendMouseMove(dx: number, dy: number): void {
    const idx = Math.round(dx);
    const idy = Math.round(dy);
    if (idx === 0 && idy === 0) return;

    this.mousePending.dx += idx;
    this.mousePending.dy += idy;

    const now = Date.now();
    if (now - this.mouseLastSent >= MOUSE_MOVE_INTERVAL_MS && this.mouseTimer == null) {
      this.flushMouseMove();
      return;
    }
    if (this.mouseTimer == null) {
      const wait = Math.max(1, MOUSE_MOVE_INTERVAL_MS - (now - this.mouseLastSent));
      this.mouseTimer = setTimeout(() => {
        this.mouseTimer = null;
        this.flushMouseMove();
      }, wait);
    }
  }

  /** Discard unsent relative motion when an Air Mouse hold/surface ends. */
  cancelMouseMove(): void {
    if (this.mouseTimer != null) clearTimeout(this.mouseTimer);
    this.mouseTimer = null;
    this.mousePending = { dx: 0, dy: 0 };
  }

  private flushMouseMove(): void {
    const { dx, dy } = this.mousePending;
    this.mousePending = { dx: 0, dy: 0 };
    this.mouseLastSent = Date.now();
    if (dx === 0 && dy === 0) return;
    this.sendRaw({ t: 'm', dx, dy });
  }

  private pointerFailure?: () => void;
  // TV errors have no request id. The agent handles frames sequentially and
  // pongs every ping. Count outstanding keepalives too, so an earlier pong
  // cannot mark the end of a gesture before the agent saw its stop.
  private pendingPongs = 0;
  private pointerStopPongs = 0;

  private resetPointerSession(): void {
    this.pointerFailure = undefined;
    this.pendingPongs = this.pointerStopPongs = 0;
  }

  /** Only call when /api/tv advertises pointer_stream; older agents reject unknown frames. */
  sendTvPointer(op: 'move' | 'click' | 'stop', dx = 0, dy = 0, onFailure?: () => void): void {
    if (op === 'move' && (!Number.isFinite(dx) || !Number.isFinite(dy))) return;
    this.pointerFailure = op === 'stop' ? undefined : onFailure;
    this.sendRaw({ t: 'tvp', op, ...(op === 'move' ? {
      dx: Math.max(-120, Math.min(120, Math.round(dx))),
      dy: Math.max(-120, Math.min(120, Math.round(dy))),
    } : {}) });
    if (op === 'stop') {
      this.sendRaw({ t: 'ping' });
      this.pointerStopPongs = this.pendingPongs;
    }
  }

  /** Mouse button press/release (BTN_LEFT/RIGHT/MIDDLE). */
  sendMouseButton(k: MouseButton, v: 0 | 1): void {
    this.sendRaw({ t: 'mb', k, v });
  }

  /** Vertical wheel scroll; dy>0 scrolls up. */
  sendWheel(dy: number): void {
    const idy = Math.round(dy);
    if (idy === 0) return;
    this.sendRaw({ t: 'mw', dy: idy });
  }

  // ---------- absolute pointer (remote-desktop P2, opt-in portal module) ----------

  /**
   * Absolute pointer move: x/y are normalized 0..1 of the frame (top-left
   * origin). Routed to the xdg-desktop-portal module; a box WITHOUT the module
   * drops it, so this is safe to send unconditionally. NOT quantized like the
   * stick's q() (that clamps -1..1) — a NEW 0..1 quantizer keeps the on-wire
   * value small without losing sub-pixel-irrelevant precision.
   */
  sendMouseAbs(x: number, y: number): void {
    this.sendRaw({ t: 'ma', x: q01(x), y: q01(y) });
  }

  /** Portal pointer button (BTN_LEFT/RIGHT/MIDDLE) for absolute tap-to-point.
   *  Distinct from sendMouseButton (which drives the uinput mouse); this rides
   *  the portal so the button lands at the absolute position. */
  sendMouseButtonPortal(k: MouseButton, v: 0 | 1): void {
    this.sendRaw({ t: 'mbp', k, v });
  }

  /** Absolute tap-to-point: move to (x,y) 0..1 then a momentary left click,
   *  both over the portal. One gesture = one call. */
  tapAbs(x: number, y: number): void {
    this.sendMouseAbs(x, y);
    this.sendMouseButtonPortal('l', 1);
    setTimeout(() => this.sendMouseButtonPortal('l', 0), 40);
  }

  /** GAME-MODE absolute pointer move: x/y normalized 0..1 of the frame. Routes to
   *  the {t:'gm'} verb, which drives gamescope's Xwayland via xdotool — the
   *  xdg-desktop-portal is absent in Game Mode. An agent without game-mode support
   *  drops it, so it is safe to send unconditionally. */
  sendGameMove(x: number, y: number): void {
    this.sendRaw({ t: 'gm', x: q01(x), y: q01(y) });
  }

  /** GAME-MODE tap-to-point: move to (x,y) 0..1 AND left-click, atomically, in a
   *  single {t:'gm'} frame (xdotool moves + clicks in one spawn — Game Mode has no
   *  separate button down/up, so a tap is the whole select gesture). */
  tapGame(x: number, y: number): void {
    this.sendRaw({ t: 'gm', x: q01(x), y: q01(y), click: true, k: 'l' });
  }

  // ---------- keyboard (v2) ----------

  /**
   * Type a string. Smart-quote / dash / ellipsis / NBSP autocorrect artifacts
   * are ALWAYS normalized to ASCII (they are never user intent, and this routes
   * the common case through the reliable per-key path on every agent version).
   * When the agent did not advertise unicode support, anything the ASCII keymap
   * cannot type is stripped, so an old agent never receives an unmappable char
   * (which previously dropped the whole WebSocket).
   */
  sendText(text: string): void {
    let s = text
      .replace(/[‘’]/g, "'") // smart single quotes
      .replace(/[“”]/g, '"') // smart double quotes
      .replace(/[–—]/g, '-') // en/em dash
      .replace(/…/g, '...') // ellipsis
      .replace(/\u00a0/g, ' '); // non-breaking space
    if (this.textCaps !== 'unicode') {
      // Keep printable ASCII plus tab/newline; drop everything else.
      s = s.replace(/[^\x20-\x7e\t\n]/g, '');
    }
    if (!s) return;
    this.sendRaw({ t: 'kt', text: s });
  }

  supportsKeyboardOnly(): boolean { return this.noPadAcknowledged; }
  supportsCameraKeys(): boolean { return this.cameraKeys; }
  sendCameraKey(key:'w'|'a'|'s'|'d', v:0|1): void {
    if(this.cameraKeys)this.sendRaw({t:'kh',key,v});
  }

  /** A single special key press+release (backspace, enter, arrows, …). */
  sendKey(key: SpecialKey): void {
    this.sendRaw({ t: 'k', key });
  }

  /**
   * Does the connected agent accept this key name?
   *
   * Only meaningful for names added after the original protocol set: an agent
   * that never advertised `keys` is assumed to know exactly the long-standing
   * names and nothing more. Answering false for an unknown-but-supported key
   * costs a disabled button; answering true for an unsupported one costs the
   * whole session (the agent errors and closes), so this errs to false.
   */
  supportsKey(key: SpecialKey): boolean {
    if (this.keyNames) return this.keyNames.has(key);
    return LEGACY_KEYS.has(key);
  }

  /**
   * Does the agent accept this combo? Combos are all newer than the advertised-
   * keys protocol, so an agent that never sent `keys` cannot have them: no
   * LEGACY_KEYS fallback (unlike supportsKey), it just answers false.
   */
  supportsCombo(name: KeyCombo): boolean {
    return this.keyNames ? this.keyNames.has(name) : false;
  }

  /**
   * Fire a key combination (Ctrl+C, Alt+F4, …). Rides the {t:'k'} channel; the
   * agent expands the name. GATED: sending a name the agent doesn't advertise
   * makes it close the session, so a combo the agent doesn't know is dropped
   * here rather than risking the socket.
   */
  sendCombo(name: KeyCombo): void {
    if (!this.supportsCombo(name)) return;
    this.sendRaw({ t: 'k', key: name });
  }

  /**
   * Walk Steam's focus to its global search field, then resolve.
   *
   * MEASURED on a Legion Go S in Game Mode, 2026-07-22, driven from a real
   * phone and watched through /api/screen/frame:
   *   - From Steam Home, UP then LEFT reaches the search field; typing lands in
   *     it and filters live ("dota" -> ALL 15 / LIBRARY 1, DOTA 2 in library).
   *   - OVERSHOOT IS SAFE and is why the counts are generous: an arrow at the
   *     edge of the bar is a no-op, so pressing more than needed costs nothing
   *     while pressing too few silently lands on the wrong control.
   *   - The caller must anchor the UI first (api.steamGoto). The identical
   *     sequence fired from the wrong screen opens Steam's SIDEBAR MENU instead
   *     of search — observed, not theorised.
   *
   * Steam's own on-screen keyboard does NOT open on this path; it takes the
   * keys directly. So the agent's {"t":"osk"} watcher never fires here and the
   * caller has to raise the phone's keyboard itself.
   */
  async focusSteamSearch(): Promise<void> {
    for (let i = 0; i < SEARCH_UP_PRESSES; i++) {
      this.sendKey('up');
      await sleep(SEARCH_KEY_GAP_MS);
    }
    for (let i = 0; i < SEARCH_LEFT_PRESSES; i++) {
      this.sendKey('left');
      await sleep(SEARCH_KEY_GAP_MS);
    }
  }

  /**
   * Fire a SteamOS/Bazzite (KDE Plasma) desktop action — the Start menu (Meta)
   * or Overview (Meta+W). Rides the same {t:'k'} channel; the Linux agent maps
   * the name to a key/chord and presses/releases it. Linux-desktop-only (the
   * buttons that call this render only when caps.desktop is set); another agent
   * rejects the unknown name and drops the frame.
   */
  sendDesktopKey(key: DesktopKey): void {
    this.sendRaw({ t: 'k', key });
  }

  /**
   * Fire a one-shot Windows system shortcut (Start / Alt+Tab / Lock / Task
   * Manager). Rides the same {t:'k'} channel — the agent maps the name to a
   * key-chord and presses/releases it. Windows-only (the buttons that call this
   * only render for a ViGEm box); a Linux agent rejects the unknown name and
   * drops the frame.
   */
  sendSystemChord(name: SystemChord): void {
    this.sendRaw({ t: 'k', key: name });
  }

  // ---------- internals ----------

  private open(): void {
    if (!this.conn) return;
    wsTrace.opens += 1;
    this.teardownSocket(false);
    this.setStatus('connecting', null);

    const { host, port, token, lastIp, secure, tlsPort, pinModulus } = this.conn;
    // Resolve to a NON-EMPTY host. `host` is blank when the box was paired by IP
    // before its mDNS name was learned (the settings default host is ''), and the
    // cached LAN IP is then the real address — the HTTP API falls back to it the
    // same way. This MUST never hand an empty host to the native WebSocket: okhttp
    // throws IllegalArgumentException("Invalid URL host: \"\"") on the native
    // modules thread (mqt_v_native), which the try/catch below CANNOT catch (it is
    // raised asynchronously, off the JS thread) and which crashes the whole app.
    const cleanHost = (host || '').trim();
    const cleanIp = (lastIp || '').trim();
    // IP-first: the cached LAN IP connects in ~9ms where Android mDNS takes
    // ~1.6s, so it is the primary; the hostname is the alternate for when the
    // IP goes stale. With a single known address there is nothing to alternate.
    const primary = cleanIp || cleanHost;
    const alternate = cleanIp && cleanHost && cleanHost !== cleanIp ? cleanHost : '';
    const target = this.useFallback && alternate ? alternate : primary;
    if (!target || !port) {
      // Nothing dialable yet (box not paired, no address). Stay quietly errored;
      // connect() re-runs when host/port/token change, so pairing recovers this.
      this.setStatus('error', null);
      return;
    }
    // On a secure box the token + query ride the ENCRYPTED, cert-pinned handshake
    // (openBoxSocket picks the tlsPort); plaintext ws:// on `target` otherwise. The
    // input-path lifecycle below is UNCHANGED — only the socket's construction is.
    const path =
      `/ws/gamepad?token=${encodeURIComponent(token)}` +
      `&handoff=${this.handoffAsk ? 'ask' : 'takeover'}` +
      `&name=${encodeURIComponent(this.deviceName)}` +
      (this.noPad ? '&nopad=1' : '');

    let ws: BoxSocketLike;
    try {
      ws = openBoxSocket(
        { host: target, port, secure, tlsPort, pinModulus },
        path,
        { timeoutMs: PINNED_CONNECT_TIMEOUT_MS },
      );
    } catch {
      this.setStatus('error', null);
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;

    // Connect watchdog: a dead target (stale cached IP) leaves the socket in
    // CONNECTING with no error for 30s+. Cut it short so scheduleReconnect can
    // flip to the alternate address. Cleared on onopen / teardown.
    this.clearConnectWatchdog();
    this.connectTimer = setTimeout(() => {
      this.connectTimer = null;
      if (ws !== this.ws || ws.readyState !== 0 /* CONNECTING */) return;
      this.teardownSocket(false);
      if (this.active) {
        this.setStatus('error', null);
        this.scheduleReconnect();
      }
    }, CONNECT_TIMEOUT_MS);

    ws.onopen = () => {
      if (ws !== this.ws) return;
      this.clearConnectWatchdog();
      // Reset the reconnect backoff the moment the socket is genuinely OPEN — a
      // completed WS upgrade (pin verified + 101 received on a secure box) is proof
      // of a working pipe, so the NEXT drop should retry in one fast step, not carry
      // a backoff stacked by earlier failed dials. `hello` also resets it, but that
      // is one server frame away and a drop between OPEN and hello would otherwise
      // keep the stacked backoff; resetting here makes the reset reliable and means
      // a fast re-drop right after connecting still recovers in ~one step.
      this.attempt = 0;
      // Start the keepalive HERE, on the socket opening, not on a server
      // message.
      //
      // It used to start only from onmessage, on 'hello' or 'waiting'. That is
      // one message away from never starting at all: onmessage returns early
      // when `ws !== this.ws`, so a reconnect that replaces the socket while
      // the previous one's callbacks are still pending can swallow the very
      // frame the timer depended on. The socket then sits open and silent, the
      // agent reaps it after GAMEPAD_IDLE_TIMEOUT_S (12s), the client
      // reconnects, and it can happen again — which is exactly the measured
      // behaviour: sessions dying at 12.1s while idle, but living 22-25s while
      // input frames were flowing and feeding the same timer.
      //
      // Pinging before 'hello' is safe by construction: the agent answers ping
      // BEFORE its holder gate (couchsided.py, `if t == "ping"` precedes
      // `if not entry.get("held")`), so a waiter or a not-yet-promoted session
      // is ponged just the same. startPing() is idempotent — it stops any
      // existing timer first — so the later hello/waiting calls are harmless.
      this.startPing();
    };

    ws.onmessage = (ev: { data: string | ArrayBuffer }) => {
      // A reconnect can replace this.ws while this socket's callbacks are still
      // pending, so ignore events from a socket we have already superseded.
      // (Same guard in onerror/onclose below.)
      if (ws !== this.ws) return;
      this.lastInbound = Date.now();
      wsTrace.lastInboundAt = this.lastInbound;
      let msg: {
        t?: string; dev?: string; msg?: string; text?: string;
        code?: string; name?: string; holder?: string; by?: string;
        open?: boolean; value?: string;
        /** hello: named keys/chords this agent accepts (agent >= 2.9.95). */
        keys?: unknown; no_pad?: boolean; camera_keys?: unknown;
      };
      try {
        msg = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      if (msg.t === 'pong') {
        if (this.pendingPongs > 0) this.pendingPongs--;
        if (this.pointerStopPongs > 0) this.pointerStopPongs--;
        return;
      }
      if (msg.t === 'tvp_error') {
        if (this.pointerStopPongs > 0) return;
        const notify = this.pointerFailure;
        this.pointerFailure = undefined;
        notify?.();
        return;
      }
      if (msg.t === 'hello') {
        this.noPadAcknowledged = msg.no_pad === true || msg.dev === 'keyboard only';
        this.cameraKeys = Array.isArray(msg.camera_keys) && ['w','a','s','d'].every(k=>(msg.camera_keys as unknown[]).includes(k));
        this.attempt = 0;
        this.setControlRequest(null); // any pending prompt is moot now
        this.dev = typeof msg.dev === 'string' ? msg.dev : null;
        // Text capability: an explicit hello field wins; otherwise default by
        // device — old Windows agents (ViGEm) already type full unicode via
        // KEYEVENTF_UNICODE, old Linux agents are ASCII-only.
        this.textCaps =
          msg.text === 'unicode' || msg.text === 'ascii'
            ? msg.text
            : this.dev === 'ViGEm X360 pad'
              ? 'unicode'
              : 'ascii';
        // Advertised key names (agent >= 2.9.95). Absent on older agents, which
        // leaves this null and makes supportsKey() answer false for anything
        // beyond the long-standing set — the safe direction, since a wrong
        // guess closes the socket.
        this.keyNames = Array.isArray(msg.keys)
          ? new Set(msg.keys.filter((k: unknown): k is string => typeof k === 'string'))
          : null;
        this.setStatus('connected', this.dev);
        this.startPing();
      } else if (msg.t === 'waiting') {
        // Agent >= 2.9.2: connected but a WAITER — another phone holds control
        // and we asked to take over. Socket stays open; the UI shows a wait +
        // force-after-timeout affordance. Do NOT reconnect.
        this.dev = typeof msg.holder === 'string' ? msg.holder : null;
        this.setStatus('waiting', this.dev);
        this.startPing();
      } else if (msg.t === 'osk') {
        // The box raised its keyboard. Purely advisory — nothing breaks if the
        // app ignores it, and an older agent never sends it.
        if (this.oskListener) this.oskListener();
      } else if (msg.t === 'control_request') {
        // We HOLD control and another device wants it — prompt Pass/Keep.
        this.setControlRequest(typeof msg.name === 'string' ? msg.name : 'A device');
      } else if (msg.t === 'released') {
        // We were the holder; control passed/taken away. Socket stays open so
        // we can request it back without reconnecting.
        this.dev = typeof msg.by === 'string' ? msg.by : null;
        this.setControlRequest(null);
        this.setStatus('released', this.dev);
      } else if (msg.t === 'denied') {
        // Our request to take control was refused — still a connected waiter.
        this.setStatus('waiting', this.dev);
      } else if (msg.t === 'err') {
        if (msg.code === 'replaced') {
          // Old agent (2.9.1) forced-takeover path: it closes the socket. STOP
          // reconnecting; the UI offers an explicit take-over (connect()).
          this.active = false;
          this.setStatus('replaced', null);
          return;
        }
        // Other server failures close the socket; onclose handles reconnect.
        this.setStatus('error', null);
      } else if (msg.t === 'blocked') {
        this.setInputBlocked(true, typeof msg.msg === 'string' ? msg.msg : null);
      } else if (msg.t === 'resumed') {
        this.setInputBlocked(false, null);
      } else if (msg.t === 'input_focus') {
        // A text field on the TV opened/closed (webOS). Relay to the view so it
        // can raise/dismiss the phone keyboard; value carries any current text.
        this.emitInputFocus(
          msg.open === true,
          typeof msg.value === 'string' ? msg.value : '',
        );
      }
    };

    ws.onerror = () => {
      if (ws !== this.ws) return;
      this.setStatus('error', null);
    };

    ws.onclose = () => {
      if (ws !== this.ws) return;
      this.ws = null;
      this.resetPointerSession();
      this.stopPing();
      this.setControlRequest(null);
      if (this.active) {
        this.setStatus('error', null);
        this.scheduleReconnect();
      } else if (this.status !== 'replaced') {
        // 'replaced' must survive the close that follows it — it carries the
        // take-over affordance in the UI.
        this.setStatus('closed', null);
      }
    };
  }

  private scheduleReconnect(): void {
    if (!this.active || this.reconnectTimer != null) return;
    // Alternate hostname <-> cached IP between attempts so whichever path is
    // alive gets tried within one backoff step.
    const c = this.conn;
    if (c?.lastIp && c.lastIp !== c.host) {
      this.useFallback = !this.useFallback;
    }
    const delay = BACKOFF_MS[Math.min(this.attempt, BACKOFF_MS.length - 1)];
    this.attempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.active) this.open();
    }, delay);
  }

  private clearReconnect(): void {
    if (this.reconnectTimer != null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private clearConnectWatchdog(): void {
    if (this.connectTimer != null) {
      clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
  }

  private startPing(): void {
    this.stopPing();
    this.lastInbound = Date.now();
    this.pingTimer = setInterval(() => {
      // Pong watchdog. A session-switch or Wi-Fi blip on the box can leave
      // this TCP half-dead: iOS keeps buffering our sends without erroring, so
      // pings AND input frames vanish silently while the socket still reports
      // OPEN — the user swipes a live-looking trackpad that moves nothing, and
      // the server reaps the mute session at its own 60s timeout. (Observed in
      // the field; HTTP kept working because every request is a fresh
      // connection.) The server answers every ping with a pong, so a healthy
      // pipe always has an inbound frame within one interval. Silence for
      // ~2.5 intervals means the pipe is gone: tear down and reconnect NOW
      // instead of waiting minutes for the OS to notice.
      // While the user is ACTIVELY driving (input sent within the last
      // interval), tighten that to ~1.4 intervals: a healthy socket still pongs
      // every interval, so >1.4 stale is genuinely dead — a frozen trackpad that
      // recovers in ~7s beats one frozen for ~13s. This is the Couch-Mode-switch
      // case: the mode change blips Wi-Fi, the socket half-dies mid-drag, and the
      // old 2.5-interval window left the pointer dead for 12s.
      // Counted BEFORE any early return, so "the interval stopped firing" and
      // "the interval fires but the send is swallowed" are distinguishable.
      wsTrace.timerFires += 1;
      wsTrace.lastInboundAt = this.lastInbound;
      const activelyDriving = Date.now() - this.lastInputAt < PING_INTERVAL_MS;
      const deadline = PING_INTERVAL_MS * (activelyDriving ? 1.4 : 2.5);
      if (Date.now() - this.lastInbound > deadline) {
        wsTrace.watchdogTeardowns += 1;
        this.teardownSocket(false);
        if (this.active) {
          this.setStatus('error', null);
          this.scheduleReconnect();
        }
        return;
      }
      // A ping that does not leave means this socket is already dead, whatever
      // readyState claims. Reconnect NOW rather than sitting through the
      // watchdog deadline: the agent reaps at 12s, so waiting out 12.5s of
      // silence guarantees the drop we are trying to avoid.
      const before = wsTrace.pingsSent;
      this.sendRaw({ t: 'ping' });
      if (wsTrace.pingsSent === before) {
        this.teardownSocket(false);
        if (this.active) {
          this.setStatus('error', null);
          this.scheduleReconnect();
        }
      }
    }, PING_INTERVAL_MS);
  }

  private stopPing(): void {
    if (this.pingTimer != null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private teardownSocket(sendClose: boolean): void {
    this.stopPing();
    this.clearConnectWatchdog();
    for (const k of ['l', 'r'] as StickKey[]) {
      const timer = this.stickTimer[k];
      if (timer) {
        clearTimeout(timer);
        this.stickTimer[k] = null;
      }
      this.stickPending[k] = null;
    }
    this.cancelMouseMove();
    this.resetPointerSession();
    const ws = this.ws;
    if (ws) {
      this.ws = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      try {
        if (sendClose) ws.close();
        else if (ws.readyState === 0 || ws.readyState === 1) ws.close();
      } catch {
        // already dead
      }
    }
  }

  private sendRaw(obj: object): void {
    const ws = this.ws;
    const f = obj as { t?: string; k?: string; v?: number };
    if (!ws || ws.readyState !== 1 /* OPEN */) {
      // SILENT DROP #1: the socket is not OPEN. A d-pad release lost here pins
      // the agent's latched hat axis forever, with nothing anywhere recording
      // that it happened. Trace it.
      if (f.t === 'b') traceButton(f.k, f.v, 'drop:' + wsStateName(ws));
      // A dropped PING was previously invisible here, and a ping that never
      // leaves is exactly what the agent reaps the socket for.
      if (f.t === 'ping') {
        wsTrace.pingsDroppedNotOpen += 1;
        wsTrace.lastSocketState = wsStateName(ws);
      } else {
        wsTrace.inputDropped += 1;
        wsTrace.lastSocketState = wsStateName(ws);
      }
      return;
    }
    // Input-driven zombie recovery. The user's gesture is the one liveness
    // signal that survives an iOS JS freeze: a FOREGROUND stall leaves the ping
    // timer AND the pong watchdog frozen, and — now that the box keepalives the
    // TCP — the socket never closes, so onclose/ensureLive never fire either
    // (AppState 'active' only catches a real background→foreground transition,
    // not a foreground stall). So when asked to send INPUT on a 'connected'
    // socket that has heard nothing back for longer than the watchdog window,
    // rebuild NOW instead of swiping into the void. This is the field case:
    // green pill, dead mouse, recoverable only by force-quit. Pings are exempt
    // (they must never trigger a rebuild), and a rebuilt/CONNECTING socket has
    // status !== 'connected', so this fires at most once per freeze — the very
    // next frame after the user resumes — not once per frame.
    if (
      f.t !== 'ping' &&
      this.status === 'connected' &&
      Date.now() - this.lastInbound > PING_INTERVAL_MS * 2.5
    ) {
      wsTrace.recoveries += 1;
      // reconnect(), NOT hardReset(): this runs INSIDE sendRaw, and hardReset
      // releases held inputs — which calls sendRaw again, once per key, each
      // re-entering this very branch. Tried it; three lifecycle tests caught the
      // recursion immediately. The heavier reset stays on the explicit user tap,
      // where nothing is mid-send.
      this.reconnect();
      return; // can't land on a dead socket; the rebuilt one carries the next frame
    }
    // Note real input (anything but our own keepalive ping) so the watchdog can
    // tighten its dead-socket deadline while the user is actively driving.
    if (f.t !== 'ping') this.lastInputAt = Date.now();
    try {
      ws.send(JSON.stringify(obj));
      if (f.t !== 'ping') wsTrace.inputSends += 1;
      if (f.t === 'b') traceButton(f.k, f.v, 'sent');
      if (f.t === 'ping') {
        this.pendingPongs++;
        wsTrace.pingsSent += 1;
        wsTrace.lastPingAt = Date.now();
        wsTrace.lastSocketState = 'open';
      }
    } catch (e) {
      // SILENT DROP #2: socket died mid-send; onclose will handle it.
      if (f.t === 'b') traceButton(f.k, f.v, 'throw');
      if (f.t === 'ping') {
        wsTrace.pingsThrew += 1;
        wsTrace.lastError = e instanceof Error ? e.message : String(e);
      }
    }
  }

  private setStatus(status: GamepadStatus, dev: string | null): void {
    this.status = status;
    this.dev = dev;
    // A blocked hint (and the negotiated text caps) only make sense while
    // connected; clear them otherwise so nothing stale outlives the connection.
    if (status !== 'connected') {
      this.setInputBlocked(false, null);
      this.textCaps = null;
      // Likewise the advertised key list: reconnecting may land on a DIFFERENT
      // box (the mDNS fallback, a switched box), and firing a key the new one
      // never advertised would close that session.
      this.keyNames = null;
    }
    if (this.listener) this.listener(status, dev);
  }

  private setInputBlocked(blocked: boolean, msg: string | null): void {
    const nextMsg = blocked ? msg : null;
    if (this.inputBlocked === blocked && this.blockedMsg === nextMsg) return;
    this.inputBlocked = blocked;
    this.blockedMsg = nextMsg;
    if (this.blockedListener) this.blockedListener(blocked, nextMsg);
  }
}
