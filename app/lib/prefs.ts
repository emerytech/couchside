/**
 * App-wide scalar preferences, persisted as a single JSON blob.
 *
 * This complements the single-boolean external stores (haptics.ts, keepAwake.ts):
 * rather than a separate module per small enum/number setting, the handful added
 * here live together. Same external-store shape so a `<Switch>` or segmented
 * control can read/write a field and re-render live via usePref(); non-React
 * code reads getPref(). Unknown/missing/invalid fields fall back to DEFAULTS on
 * load, so older stored blobs and new keys both work.
 */
import * as SecureStore from 'expo-secure-store';
import { useSyncExternalStore } from 'react';
import { Platform } from 'react-native';

import { normalizeCollapsed, type PrefSectionId } from './prefSections';

import { TV_STEPS, TV_STEP_DEFAULT, type TvStepPx } from './tvNav';
import {
  MEDIA_HOLD_SKIP_SECS,
  MEDIA_SKIP_SECS,
  type MediaHoldSkipSec,
  type MediaSkipSec,
} from './mediaSeek';
import { PadMode } from './settings';
import { isControllerThemePref, type ControllerThemePref } from './gameTheme';
import { isAuraVividness, type AuraVividness } from './auraLibrary';

/** Tabs the app can open on. Values are the expo-router route names ('index' is
 *  Console). Setup is deliberately not offered: nobody wants to land there, and
 *  first-run already forces it when no box is paired. */
export const LANDING_TABS = ['index', 'actions', 'pad', 'launch'] as const;
export type LandingTab = (typeof LANDING_TABS)[number];

export type Prefs = {
  /** App motion; the OS Reduce Motion setting always takes priority. */
  animationsEnabled: boolean;
  /** Ask before suspending the box (the Suspend button in the header). */
  confirmSuspend: boolean;
  /** Celebrate streak milestones (3, 7, 14, 30, 60, 100, 365 days in a row).
   *
   *  ON by default, but deliberately sparse: milestones only, never a daily
   *  popup. Off hides the celebration AND the badge — someone who opts out of
   *  gamification should not keep a scoreboard in their header. The streak
   *  itself keeps counting locally either way, so turning it back on does not
   *  start from zero. Nothing about it ever leaves the phone. */
  streakCelebrations: boolean;
  /** Look up per-game Steam Deck / ProtonDB compatibility.
   *
   *  OFF BY DEFAULT and opt-in, because it is the first thing in the app that
   *  talks to the public internet for library data. The BOX is not involved and
   *  keeps its LAN-only promise; these calls leave the phone. What is sent is an
   *  appid — no account, no Steam key, nothing identifying — but a list of
   *  appids still says something about what you own, so it is a switch the user
   *  throws rather than a default they discover later. */
  compatLookups: boolean;
  /** Background wishlist price-drop notifications (lib/wishlistAlertTask).
   *
   *  OFF by default and opt-in — it asks the OS for notification permission and
   *  registers a background task. Best-effort by nature: LAN-only (the phone
   *  must be home with the box up) and OS-throttled, so it complements, never
   *  replaces, the on-open Play-tab banner. Nothing leaves the phone or box. */
  wishlistNotify: boolean;
  /** Setup → Utilities: one-click hardware/setup helpers (flash an OpenPuck
   *  receiver, enable HDMI-CEC). OFF by default and opt-in, because these run
   *  firmware flashes / system changes on the box — a surface the user should
   *  turn on deliberately, not stumble into. */
  utilitiesEnabled: boolean;
  /** The one-time spotlight tour, shown after the first box is paired. On by
   *  default; turning it off before it has run means it never runs. */
  featureTour: boolean;
  /** Acknowledged in PAD/Help/the tour, or a usable landscape PAD was shown. */
  padRotationTipLearned: boolean;
  /** REMOTE-ONLY MODE: the app is just a smart-TV remote, no Couchside box.
   *
   *  For someone with a smart TV and no gaming machine. On, the box tabs
   *  (Console/Pad/Launch/Actions/Fleet) are hidden and a single Remote tab
   *  drives a TV the phone talks to DIRECTLY over the LAN — no agent involved,
   *  see lib/tvdirect/. Off is the shipped behaviour and stays the default;
   *  this is opt-in, and Setup turns it on by itself only when a TV is added
   *  while the box fleet is empty (a user with no box who just paired a TV is
   *  telling us which mode they want).
   *
   *  Deliberately a pref and not derived state: someone who owns both a box and
   *  a TV can flip to the plain remote when the box is off, and flipping it back
   *  must not depend on the box answering. */
  remoteOnlyMode: boolean;
  /** Which tab the app opens on.
   *
   *  Defaults to 'index' (Console) because that is what the app has ALWAYS
   *  actually done, whatever the layout claimed. `unstable_settings.
   *  initialRouteName = 'pad'` sits in app/(tabs)/_layout.tsx under a comment
   *  saying "Default screen = the swipe Remote (Pad)", but the index route wins
   *  on cold start and Console is what opens — verified in the harness, where
   *  loading "/" leaves Console as the active tab. Changing the default here
   *  would move every existing user's landing screen, so it stays on the
   *  observed behaviour and the choice becomes theirs. */
  landingTab: LandingTab;
  /** Raise the phone's keyboard when the BOX raises its own.
   *
   *  Steam's on-screen keyboard is a letter grid you drive with a d-pad. When
   *  it opens, you almost always want to type on the phone instead — so the
   *  agent reports the event and the app focuses its compose field. Default ON:
   *  it only fires at the exact moment a keyboard is already wanted. Agent
   *  >= 2.9.38; older agents never send the frame and this stays inert. */
  autoKeyboard: boolean;
  /** Drive the swipe/remote surfaces with KEYBOARD keys instead of a virtual
   *  gamepad.
   *
   *  Steam navigates identically from arrow keys, but the pad has a cost the
   *  keyboard does not: the agent creates a virtual controller on connect, so
   *  the PC announces "controller connected" every time the app foregrounds,
   *  and a game already running sees a SECOND controller that can steal player
   *  one. In keyboard mode the agent is asked not to create a pad at all.
   *
   *  Off by default — the pad is what the app has always sent, and the d-pad
   *  path is better tested. Needs agent >= 2.9.39; older agents ignore the
   *  request and keep creating a pad, so the app still works, just without the
   *  benefit. The dedicated PAD screen always sends gamepad frames regardless:
   *  a gamepad screen with no gamepad would be a lie. */
  keyboardMode: boolean;
  /** AUTO-DROP THE PAD while a real game is running.
   *
   *  Same problem `keyboardMode` fixes, but automatic and temporary. The app's
   *  virtual pad persists across tabs once created, so a phone kept in hand for
   *  nav/media registers as a SECOND controller and a running game can hand it
   *  player one instead of the real controller you're playing with. When this
   *  is on, the Pad screen treats "a game is running" exactly like keyboard
   *  mode — the box tears its virtual pad down for the duration of the game and
   *  recreates it the moment the game exits. Nothing persists: your keyboardMode
   *  pref is untouched, this only overrides while a game is actually up.
   *
   *  OFF by default and opt-in: someone who plays with the phone AS the
   *  controller must not have it yanked mid-game. Only useful to people who
   *  play with a real pad and hold the phone for the second screen. Detection is
   *  the same `/api/gaming` running-game probe the MOVE segment uses (agent
   *  >= 2.9.25); older agents never report a game, so the override never fires
   *  and the app behaves exactly as before. */
  autoDropPad: boolean;
  /** Input mode a newly paired box starts on. */
  /** Where the Steam search button sits on the keyboard bar, or 'off' to hide
   *  it entirely.
   *
   *  Defaults to LEFT: the bar's right end is where the thumb rests and where
   *  PASTE/HIDE appear once the bar opens, so a search button there is easy to
   *  hit by accident. Handedness varies, so side is a preference rather than a
   *  decision — and 'off' exists because a control you never use is still a
   *  control you can fat-finger. */
  searchButtonSide: 'left' | 'right' | 'off';
  /** Collapse the "Stream from PC" card on the Launch tab to just its header.
   *  Distinct from hiding it: a collapsed card still says the feature is there
   *  and reopens in one tap, which a hidden one cannot. Persisted, because a
   *  section you fold away should stay folded. */
  streamCollapsed: boolean;
  /** Fold the Console's CONTROLS & TOOLS cards (lights, display/audio, screen,
   *  units, file drop) behind one "More" row. Defaults to FOLDED — the focused
   *  default that answers "the UI is a little busy" (App Store review,
   *  2026-08-30): the console opens showing what is happening NOW (media, a
   *  stream, a game, vitals) and the tools are one tap away. Folding is not
   *  hiding: every card still exists and hold-to-edit still reorders/hides.
   *  Persisted, because a fold you opened should stay open. Driven by the fold
   *  itself, not a Setup toggle — no new switch to find. */
  consoleMoreCollapsed: boolean;
  /** Boxes section: open on fresh installs, remember explicit collapse. */
  fleetCollapsed: boolean;
  /** Preferences-tab sections the user folded shut, by id (lib/prefSections.ts —
   *  a frozen list, so unknown ids are dropped on load). Persisted, because a
   *  section you fold away should stay folded; driven by the section header
   *  itself, not a toggle. Default: nothing folded, so an existing user sees
   *  exactly what they saw before. A live search query overrides every fold. */
  prefsCollapsed: readonly PrefSectionId[];
  /**
   * The first-run flow (welcome -> which device -> how to set it up) has been
   * seen and exited. Set on ANY exit: either card, the skip link, or the Android
   * back button out of the first screen — a flow that reappears after a
   * deliberate back-out is a nag.
   *
   * NOT sufficient on its own to decide whether to show it: this defaults false
   * for every EXISTING install, so the trigger also requires an empty fleet and
   * no TVs. Someone who already has a box answered the question by having one.
   */
  onboardingDone: boolean;
  /** Retire the optional news card after dismissal or opening signup. Never reset with the tour. */
  newsletterInviteDismissed: boolean;
  /**
   * The one-time "there is a new setup walkthrough, want to see it?" offer has
   * been PUT TO the user — accepted or declined, both count.
   *
   * Deliberately NOT onboardingDone. Reusing that flag would make "I declined
   * the offer" indistinguishable from "I finished setup", and the Prefs replay
   * control would then re-offer the popup instead of replaying the flow.
   */
  whatsNewOffered: boolean;
  /** One-time update tip; also retired for fresh installs before pairing. */
  airMouseIntroDone: boolean;
  /** Hide the NOTE segment from the Pad's mode bar. Off by default (visible):
   *  note mode is a phone-side scratchpad for jotting a clue mid-game. On for
   *  people who don't want the extra segment. `hide` polarity to match the
   *  other hide* prefs. The note itself is never touched by this. */
  hideNoteMode: boolean;
  /** Show the occasional "check for an app update" reminder toast. On by
   *  default; the toast itself carries a "Don't show again" that flips this
   *  off. The update CHECK is always manual — this only governs the nudge. */
  appUpdateReminder: boolean;
  defaultPadMode: PadMode;
  /** How often the console/header polls the box for vitals (ms). */
  statusIntervalMs: number;
  /** Journal lines fetched per unit on the Logs tab. */
  journalLines: number;
  /** Swipe-surface sensitivity multiplier (higher = smaller step, more steps). */
  swipeSensitivity: number;
  /** Trackpad pointer-speed multiplier. */
  trackpadSensitivity: number;
  /** Invert two-finger scroll direction (macOS-style "natural" scrolling). */
  naturalScroll: boolean;
  // ---- Pad layout: every optional button row/view can be hidden ----
  /** L/M/R mouse-button row under the trackpad. */
  padMouseRow: boolean;
  /** STEAM + QAM (⋯) buttons in the trackpad button row. */
  padSteamRow: boolean;
  /** Desktop-nav cluster (Start/Overview/Esc…) + the D-pad↔trackpad toggle. */
  padDesktopNav: boolean;
  mutedRemoteDpad: boolean;
  /** Windows shortcut row (WIN/ALT+TAB/LOCK/TASK) on ViGEm boxes. */
  padWinShortcuts: boolean;
  /** The KEYBOARD bar at the bottom of the Pad tab. */
  padKeyboardBar: boolean;
  padShowControllers: boolean;
  /** Long-press the KEYBOARD bar to open the Combos panel (copy/paste, Kodi
   *  media shortcuts). Default OFF — an extra gesture on a load-bearing button,
   *  opt-in. */
  padCombosHold: boolean;
  /** Gesture hint text on the swipe/trackpad surfaces. */
  padHints: boolean;
  /** Controller theme picker: Off, Auto (match the running game), or a named
   *  theme key. Applied to the immersive controller only (MOVE / landscape
   *  pad). Default 'auto' keeps the game-detection behaviour. */
  controllerTheme: ControllerThemePref;
  /** GAME AURA vividness: how hard the curated library lift pushes a palette
   *  onto the diffused strip. 'faithful' = the raw palette; 'subtle' = a light
   *  value-floor lift; 'punchy' = every LED vivid, no muddy sections. Default
   *  'subtle' — several palettes carry a dark brand-accent stop that reads muddy
   *  on the bar even at full brightness, so a gentle floor is the better first
   *  impression. Applies ONLY to the aura library, never the box LED-theme
   *  catalog. See lib/auraLibrary.ts (vivify / auraToFrame). */
  auraVividness: AuraVividness;
  /** Collapse the pill + mode tabs + button/keyboard rows so the trackpad
   *  surface fills the pane for edge-to-edge scrolling. Trackpad mode only;
   *  a floating chip restores the chrome. */
  padTrackpadLarge: boolean;
  /** Show the corner chip on the trackpad that toggles large mode in one tap.
   *  Off hides the ENTER chip (large mode still shows the EXIT chip so you're
   *  never stranded); the Setup toggle always works. */
  padLargeToggle: boolean;
  /** When another phone joins a box you're controlling, ask before handing
      over (true) vs let it grab control immediately (false). Agent >= 2.9.2. */
  askToSwitchControl: boolean;
  /** Let the phone's hardware Vol +/- buttons drive the box/TV volume while the
      Remote screen is open. Default ON for Android; OFF for iOS, where the OS
      volume HUD can't be suppressed and repurposing the buttons is App-Review
      risky (opt-in, experimental). */
  volumeButtons: boolean;
  /** Drop hosts the box reports as offline from the Launch tab's "Stream from
      PC" list entirely, rather than dimming them. Off by default: the online
      check is conservative and does call a live host offline, so the row stays
      visible and tappable unless you ask for it gone. Agent >= 2.9.32. */
  hideOfflineStreamHosts: boolean;
  /** Drop the TV side of the Box/TV volume switch.
   *
   *  On a setup where the box's own volume already reaches the speakers -- CEC
   *  forwarding, an AVR, a soundbar over ARC -- the TV target adjusts the TV's
   *  internal speakers, which may be muted or unused. Reported by a user whose
   *  TV outputs to a soundbar: "Box" was right and "TV" moved a volume nothing
   *  was playing through. */
  hideTvVolume: boolean;
  // ---- Touch indicators: making a screen recording of this app legible ----
  /** Draw a ring wherever a finger lands. iOS exposes NO public API for
      system-wide touch events -- no equivalent of Android's "Show taps", and no
      screen recorder can draw touches from another app -- so the only process
      that can show what was pressed is this one. Off by default; the whole
      feature is inert until asked for. */
  showTaps: boolean;
  /** Also leave a trail of dots while a finger moves, which is what makes the
      swipe remote and the trackpad readable on video. Requires showTaps. Off by
      default: it emits a mark every 45ms, which is pure noise outside a
      recording. */
  traceDrags: boolean;
  /** How far the now-playing card's skip buttons jump on a TAP, in seconds.
   *
   *  Requested on r/SteamOS as "fast forwards media or goes back like 10+
   *  seconds". 10s is the podcast/video convention and the default; 30s suits
   *  people who mostly skip ad breaks and intros. */
  mediaSkipSec: MediaSkipSec;
  /** Whether HOLDING a skip button jumps by mediaHoldSkipSec instead.
   *
   *  On by default, but switchable: a hold-to-do-something-bigger gesture is
   *  invisible until discovered, and on a control you press repeatedly it can
   *  fire by accident when someone rests a thumb. Off makes the buttons
   *  strictly one-amount. */
  mediaHoldSkip: boolean;
  /** How far a HELD skip button jumps, in seconds. Ignored when mediaHoldSkip
   *  is off. */
  mediaHoldSkipSec: MediaHoldSkipSec;
  /** How far one TV-mode swipe step moves the pointer, in box pixels.
   *
   *  A preference rather than a constant because "one tile" is not a fixed
   *  distance: it depends on the service's grid density and the screen it is
   *  drawn on. Too small and a row takes many swipes; too large and it skips
   *  tiles. */
  tvStepPx: TvStepPx;
  /** Show the TV-navigation toggle on the swipe surface.
   *
   *  OFF by default, and deliberately so. TV nav drives the POINTER in jumps,
   *  and the premise was that this would feel like a d-pad. It does not: a
   *  d-pad moves a focus ring the app draws, whereas a cursor is just a cursor,
   *  and Netflix's web UI has no focus model for the jumps to land on. Reported
   *  from the couch as "it just moves the mouse cursor a bit and you can see the
   *  cursor" — which is an accurate description of what it is.
   *
   *  Kept because it is still useful on surfaces that DO have a focus model,
   *  and because hiding the cursor would be worse (with no focus ring, the
   *  cursor is the only feedback there is). Opt-in rather than removed. */
  tvNavEnabled: boolean;
  /** Show the WATCH segment on the Launch tab (streaming services on the box).
   *
   *  Default ON, unlike tvNavEnabled above: this one is finished, not a
   *  half-useful experiment. The switch exists because plenty of boxes are
   *  gaming-only — the owner may never want streaming on that machine — and a
   *  capability being present is not the same as wanting it offered. The box
   *  cap still gates it first: turning this on cannot make the segment appear
   *  on a box that has no player. */
  watchEnabled: boolean;
  /** Rotate the phone sideways on the Pad tab and (in the non-gamepad surfaces)
   *  it becomes a trackpad + mini-QWERTY "laptop", for driving the box's desktop.
   *
   *  Default ON: landscape is otherwise an unused gesture on those surfaces (they
   *  force portrait today). The switch exists because rotation must not silently
   *  change the interface for someone who turns the phone by accident or reads in
   *  bed — turning this off keeps every mode portrait-locked as before. The
   *  gamepad and move modes are unaffected: they keep their own landscape spreads. */
  landscapeLaptop: boolean;
  bg3MovePreset: boolean;
  bg3MoveCamera: boolean;
  airMouseEnabled: boolean;
  airMouseLargeCursor: boolean;
  airMouseSpeed: number;
  airMouseLinear: boolean;
  cursorFling: boolean;
  cursorFlingDistance: number;
  airMouseShake: boolean;
  airMouseCursorSize: number;
};

export const DEFAULTS: Prefs = {
  animationsEnabled: true,
  confirmSuspend: true,
  streakCelebrations: true,
  compatLookups: false,
  wishlistNotify: false,
  utilitiesEnabled: false,
  featureTour: true,
  padRotationTipLearned: false,
  remoteOnlyMode: false,
  landingTab: 'index',
  autoKeyboard: true,
  keyboardMode: false,
  autoDropPad: false,
  searchButtonSide: 'left',
  streamCollapsed: false,
  consoleMoreCollapsed: true,
  fleetCollapsed: false,
  prefsCollapsed: [],
  onboardingDone: false,
  newsletterInviteDismissed: false,
  whatsNewOffered: false,
  airMouseIntroDone: false,
  hideNoteMode: false,
  appUpdateReminder: true,
  defaultPadMode: 'swipe',
  statusIntervalMs: 5000,
  journalLines: 100,
  swipeSensitivity: 1,
  trackpadSensitivity: 1,
  naturalScroll: false,
  padMouseRow: true,
  padSteamRow: true,
  padDesktopNav: true,
  mutedRemoteDpad: true,
  padWinShortcuts: true,
  padKeyboardBar: true,
  padShowControllers: true,
  padCombosHold: false,
  padHints: true,
  controllerTheme: 'auto',
  auraVividness: 'subtle',
  padTrackpadLarge: false,
  padLargeToggle: true,
  askToSwitchControl: true,
  // Android intercepts the keycode cleanly (no HUD); iOS can't, so it stays off
  // until the user opts in.
  volumeButtons: Platform.OS === 'android',
  hideOfflineStreamHosts: false,
  hideTvVolume: false,
  showTaps: false,
  traceDrags: false,
  mediaSkipSec: 10,
  mediaHoldSkip: true,
  mediaHoldSkipSec: 30,
  tvStepPx: TV_STEP_DEFAULT,
  tvNavEnabled: false,
  watchEnabled: true,
  landscapeLaptop: true,
  bg3MovePreset: false,
  bg3MoveCamera: true,
  airMouseEnabled: false,
  airMouseLargeCursor: true,
  airMouseSpeed: 1,
  airMouseLinear: true,
  cursorFling: false,
  cursorFlingDistance: 2,
  airMouseShake: true,
  airMouseCursorSize: 192,
};

/** The choices each select-style pref offers (kept next to the store it feeds). */
export const STATUS_INTERVAL_OPTIONS = [2000, 5000, 15000, 30000] as const;
export const JOURNAL_LINE_OPTIONS = [50, 100, 250, 500] as const;
export const SENSITIVITY_OPTIONS = [0.6, 1, 1.6] as const;

const KEY = 'couchside.prefs.v1';

// ---------- persistence (SecureStore native / localStorage web) ----------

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
      // storage unavailable (private mode): prefs live in memory this session
    }
    return;
  }
  await SecureStore.setItemAsync(key, value);
}

// ---------- external store ----------

let prefs: Prefs = { ...DEFAULTS };
const listeners = new Set<() => void>();

function emitChange(): void {
  for (const l of listeners) l();
}

/** Coerce a parsed blob into a valid Prefs, filling anything missing/invalid. */
function normalize(raw: unknown): Prefs {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const num = (v: unknown, allowed: readonly number[], fallback: number): number =>
    typeof v === 'number' && allowed.includes(v) ? v : fallback;
  const bool = (v: unknown, fallback: boolean): boolean =>
    typeof v === 'boolean' ? v : fallback;
  const padMode: PadMode =
    o.defaultPadMode === 'gamepad' ||
    o.defaultPadMode === 'trackpad' ||
    o.defaultPadMode === 'remote'
      ? o.defaultPadMode
      : 'swipe';
  const streamCollapsed = bool(o.streamCollapsed, DEFAULTS.streamCollapsed);
  const consoleMoreCollapsed = bool(o.consoleMoreCollapsed, DEFAULTS.consoleMoreCollapsed);
  const prefsCollapsed = normalizeCollapsed(o.prefsCollapsed);
  const onboardingDone = bool(o.onboardingDone, DEFAULTS.onboardingDone);
  const whatsNewOffered = bool(o.whatsNewOffered, DEFAULTS.whatsNewOffered);
  const hideNoteMode = bool(o.hideNoteMode, DEFAULTS.hideNoteMode);
  const appUpdateReminder = bool(o.appUpdateReminder, DEFAULTS.appUpdateReminder);
  const searchSide: 'left' | 'right' | 'off' =
    o.searchButtonSide === 'right' || o.searchButtonSide === 'off'
      ? o.searchButtonSide
      : 'left';
  const landingTab: LandingTab = LANDING_TABS.includes(o.landingTab as LandingTab)
    ? (o.landingTab as LandingTab)
    : DEFAULTS.landingTab;
  return {
    searchButtonSide: searchSide,
    streamCollapsed,
    consoleMoreCollapsed,
    fleetCollapsed: bool(o.fleetCollapsed, DEFAULTS.fleetCollapsed),
    prefsCollapsed,
    onboardingDone,
    newsletterInviteDismissed: bool(o.newsletterInviteDismissed, DEFAULTS.newsletterInviteDismissed),
    whatsNewOffered,
    airMouseIntroDone: bool(o.airMouseIntroDone, DEFAULTS.airMouseIntroDone),
    hideNoteMode,
    appUpdateReminder,
    animationsEnabled: bool(o.animationsEnabled, DEFAULTS.animationsEnabled),
    confirmSuspend:
      typeof o.confirmSuspend === 'boolean' ? o.confirmSuspend : DEFAULTS.confirmSuspend,
    streakCelebrations: bool(o.streakCelebrations, DEFAULTS.streakCelebrations),
    compatLookups: bool(o.compatLookups, DEFAULTS.compatLookups),
    wishlistNotify: bool(o.wishlistNotify, DEFAULTS.wishlistNotify),
    utilitiesEnabled: bool(o.utilitiesEnabled, DEFAULTS.utilitiesEnabled),
    featureTour: bool(o.featureTour, DEFAULTS.featureTour),
    padRotationTipLearned: bool(o.padRotationTipLearned, false),
    remoteOnlyMode: bool(o.remoteOnlyMode, DEFAULTS.remoteOnlyMode),
    landingTab,
    autoKeyboard: bool(o.autoKeyboard, DEFAULTS.autoKeyboard),
    keyboardMode: bool(o.keyboardMode, DEFAULTS.keyboardMode),
    autoDropPad: bool(o.autoDropPad, DEFAULTS.autoDropPad),
    defaultPadMode: padMode,
    statusIntervalMs: num(o.statusIntervalMs, STATUS_INTERVAL_OPTIONS, DEFAULTS.statusIntervalMs),
    journalLines: num(o.journalLines, JOURNAL_LINE_OPTIONS, DEFAULTS.journalLines),
    swipeSensitivity: num(o.swipeSensitivity, SENSITIVITY_OPTIONS, DEFAULTS.swipeSensitivity),
    trackpadSensitivity: num(o.trackpadSensitivity, SENSITIVITY_OPTIONS, DEFAULTS.trackpadSensitivity),
    naturalScroll: bool(o.naturalScroll, DEFAULTS.naturalScroll),
    padMouseRow: bool(o.padMouseRow, DEFAULTS.padMouseRow),
    padSteamRow: bool(o.padSteamRow, DEFAULTS.padSteamRow),
    mutedRemoteDpad: bool(o.mutedRemoteDpad, DEFAULTS.mutedRemoteDpad),
    padDesktopNav: bool(o.padDesktopNav, DEFAULTS.padDesktopNav),
    padWinShortcuts: bool(o.padWinShortcuts, DEFAULTS.padWinShortcuts),
    padKeyboardBar: bool(o.padKeyboardBar, DEFAULTS.padKeyboardBar),
    padShowControllers: bool(o.padShowControllers, DEFAULTS.padShowControllers),
    padCombosHold: bool(o.padCombosHold, DEFAULTS.padCombosHold),
    padHints: bool(o.padHints, DEFAULTS.padHints),
    controllerTheme: isControllerThemePref(o.controllerTheme)
      ? o.controllerTheme
      : DEFAULTS.controllerTheme,
    auraVividness: isAuraVividness(o.auraVividness)
      ? o.auraVividness
      : DEFAULTS.auraVividness,
    padTrackpadLarge: bool(o.padTrackpadLarge, DEFAULTS.padTrackpadLarge),
    padLargeToggle: bool(o.padLargeToggle, DEFAULTS.padLargeToggle),
    askToSwitchControl: bool(o.askToSwitchControl, DEFAULTS.askToSwitchControl),
    volumeButtons: bool(o.volumeButtons, DEFAULTS.volumeButtons),
    hideOfflineStreamHosts: bool(o.hideOfflineStreamHosts, DEFAULTS.hideOfflineStreamHosts),
    hideTvVolume: bool(o.hideTvVolume, DEFAULTS.hideTvVolume),
    showTaps: bool(o.showTaps, DEFAULTS.showTaps),
    traceDrags: bool(o.traceDrags, DEFAULTS.traceDrags),
    // Validated against the offered sets, not clamped: these become a
    // position_ms the agent is asked to seek to, so a corrupted blob must fall
    // back to a known-good amount rather than invent one.
    mediaSkipSec: num(o.mediaSkipSec, MEDIA_SKIP_SECS, DEFAULTS.mediaSkipSec) as MediaSkipSec,
    mediaHoldSkip: bool(o.mediaHoldSkip, DEFAULTS.mediaHoldSkip),
    mediaHoldSkipSec: num(
      o.mediaHoldSkipSec,
      MEDIA_HOLD_SKIP_SECS,
      DEFAULTS.mediaHoldSkipSec,
    ) as MediaHoldSkipSec,
    tvStepPx: num(o.tvStepPx, TV_STEPS, DEFAULTS.tvStepPx) as TvStepPx,
    tvNavEnabled: bool(o.tvNavEnabled, DEFAULTS.tvNavEnabled),
    watchEnabled: bool(o.watchEnabled, DEFAULTS.watchEnabled),
    landscapeLaptop: bool(o.landscapeLaptop, DEFAULTS.landscapeLaptop),
    bg3MovePreset: bool(o.bg3MovePreset, DEFAULTS.bg3MovePreset),
    bg3MoveCamera: bool(o.bg3MoveCamera, DEFAULTS.bg3MoveCamera),
    airMouseEnabled: bool(o.airMouseEnabled, DEFAULTS.airMouseEnabled),
    airMouseLargeCursor: bool(o.airMouseLargeCursor, DEFAULTS.airMouseLargeCursor),
    airMouseSpeed: num(o.airMouseSpeed, [.25, 1, 1.5], DEFAULTS.airMouseSpeed),
    airMouseLinear: bool(o.airMouseLinear, DEFAULTS.airMouseLinear),
    cursorFling: bool(o.cursorFling, DEFAULTS.cursorFling),
    cursorFlingDistance: num(o.cursorFlingDistance,[1,2,4],DEFAULTS.cursorFlingDistance),
    airMouseShake: bool(o.airMouseShake, DEFAULTS.airMouseShake),
    airMouseCursorSize: num(o.airMouseCursorSize, [128,192,256], DEFAULTS.airMouseCursorSize),
  };
}

let loadStarted = false;
let prefsReady = false;
/** Load the persisted prefs once. Safe to call repeatedly. */
export async function loadPrefs(): Promise<void> {
  if (loadStarted) return;
  loadStarted = true;
  try {
    const raw = await storageGet(KEY);
    if (raw == null) return;
    const next = normalize(JSON.parse(raw));
    prefs = next;
  } catch {
    // malformed blob: keep defaults
  } finally {
    prefsReady = true;
    emitChange();
  }
}
// Kick the load off at import so values are ready by first interaction.
void loadPrefs();

export function getPref<K extends keyof Prefs>(key: K): Prefs[K] {
  return prefs[key];
}

export async function setPref<K extends keyof Prefs>(key: K, value: Prefs[K]): Promise<void> {
  if (prefs[key] === value) return;
  prefs = { ...prefs, [key]: value };
  emitChange();
  await storageSet(KEY, JSON.stringify(prefs));
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

/** React hook: live value of a single preference (for a Switch/segmented control). */
export function usePref<K extends keyof Prefs>(key: K): Prefs[K] {
  return useSyncExternalStore(
    subscribe,
    () => prefs[key],
    // Match the static web export during hydration, even if storage loaded first.
    () => DEFAULTS[key],
  );
}

/** Prevent first-use hints flashing while the saved dismissal is loading. */
export function usePrefsReady(): boolean {
  return useSyncExternalStore(subscribe, () => prefsReady, () => false);
}
