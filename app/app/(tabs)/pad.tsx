import {Bg3MovePad} from '@/components/Bg3MovePad';
import { airMousePlacement } from '@/lib/airMousePlacement';
import { useInputLatency } from '@/hooks/useInputLatency';
import { airMouseIntent } from '@/lib/airMouseIntent';
import { stopCursorFlings } from '@/lib/cursorFling';
import { syntheticUsbRoute } from '@/lib/airMouseSynthetic';
import { AirMouseControls } from '@/components/AirMouseControls';
import { COMPACT_PAD_HEIGHT, portraitPadMetrics } from '@/lib/portraitPad';
import { CustomPresetPad } from '@/components/LandscapePad';
import { isGamePadId } from '@/lib/gamePadCatalog';
/**
 * Virtual gamepad + trackpad + keyboard. Emulates an Xbox 360 pad, a relative
 * mouse, and a keyboard on the box over the agent's /ws/gamepad WebSocket
 * (protocol v2). Connected only while this tab is focused and the app is
 * foregrounded; everything is released on the way out.
 *
 * The Pad tab is the one screen that allows landscape (see useLockOrientation);
 * in landscape the gamepad controls spread out like a real controller.
 */
import Ionicons from '@expo/vector-icons/Ionicons';

import { hapticLight, hapticSelection } from '@/lib/haptics';
import {
  getKeepAwakeEnabled,
  getKeepAwakeTimeoutMin,
  shouldHoldWakeLock,
  useKeepAwakeEnabled,
  useKeepAwakeTimeoutMin,
} from '@/lib/keepAwake';
import { getPref, setPref, usePref, usePrefsReady } from '@/lib/prefs';
import { planSteps, type StepState } from '@/lib/swipeSteps';
import { tvStepDelta } from '@/lib/tvNav';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { useNavigation, useRouter, useLocalSearchParams } from 'expo-router';
import React, { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  AppState,
  InputAccessoryView,
  Keyboard,
  Modal,
  PanResponder,
  Platform,
  ScrollView,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
  ViewStyle,
} from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { StatusBar } from 'expo-status-bar';

import { ComboPanel } from '@/components/ComboPanel';
import { isWidePad, keepsPadSurface } from '@/lib/remoteNavigation';
import { effectivePadMode } from '@/lib/basicRemote';
import { Gated } from '@/components/Gated';
import { LandscapeLaptop } from '@/components/LandscapeLaptop';
import { PadTouchSurface, PadTouchRow, useMeasuredPadControl } from '@/components/PadTouchSurface';
import type { PadAction } from '@/lib/padTouches';
import { CatalogPad, LandscapePad, LandscapePadTooSmall, MovePad, StardewPad } from '@/components/LandscapePad';
import { setImmersive } from '@/lib/immersive';
import { setRunningAppid } from '@/lib/gameTheme';
import { surfaceChanged, createSurfaceInputGate, type PadSurface } from '@/lib/padSurface';
import { moveLayout, padLayout, stardewLayout, vampireLayout, gamePresetLayout, verticalMoveLayout, portraitRotateFits, PORTRAIT_PAD_CHROME } from '@/lib/padLayout';
import { NotePad } from '@/components/NotePad';
import { SteamMenusPanel } from '@/components/SteamMenusPanel';
import { RemoteView } from '@/components/RemoteView';
import { PadDiagnostics } from '@/components/PadDiagnostics';
import { TabScreen } from '@/components/TabScreen';
import { TourAnchor } from '@/components/TourAnchor';
import { useLockOrientation } from '@/hooks/useLockOrientation';
import { usePoll } from '@/hooks/usePoll';
import type { Gaming, PlayerState, SteamMenus } from '@/lib/api';
import { useTrackpad } from '@/hooks/useTrackpad';
import { useVolumeButtons } from '@/hooks/useVolumeButtons';
import { ApiError, api, hostKey, Status } from '@/lib/api';
import { ButtonKey, DesktopKey, GamepadClient, GamepadStatus, getWsTrace, SpecialKey, StickKey, SystemChord, TriggerKey } from '@/lib/gamepad';
import { PadMode } from '@/lib/settings';
import { PadGuidanceContext } from '@/components/PadGuidanceContext';
import { PadRotationTip } from '@/components/PadRotationTip';
import { normalizePadPreset, shouldShowRotationTip, rotationTipFits } from '@/lib/padPresets';
import { isWindowsAgent } from '@/lib/setupPhase';
import ControllerOrder from '@/components/ControllerOrder';
import { pairingKey } from '@/lib/boxConn';
import { useBoxes, useSettings } from '@/lib/SettingsContext';
import { mono, useTheme, useThemedStyles } from '@/lib/theme';
import type { Palette } from '@/lib/theme';

const KEEP_AWAKE_TAG = 'rescue-remote-pad';

/**
 * How often the wake-lock timer re-checks for activity.
 *
 * Activity is read from wsTrace.inputSends rather than hooked into the touch
 * handlers ON PURPOSE: the input path is the most timing-sensitive code in the
 * app, and a counter that already increments on every outbound frame gives the
 * same signal for free. Polling a number costs nothing; adding work per touch
 * move does not. 10s only bounds how late the release can be — the shortest
 * selectable timeout is 5 minutes.
 */
const WAKE_POLL_MS = 10_000;

// All Pad haptics (swipe steps, taps, buttons, sticks, mode switch) route
// through the app-wide gated emitter so the Settings toggle governs them.
function haptic() {
  hapticSelection();
}

/** Stable no-op for momentary buttons whose action fires (and self-releases) on press. */
const NOOP = () => {};

// ---------- Buttons ----------

type PadButtonProps = {
  label: string;
  onDown: () => void;
  onUp: () => void;
  style?: ViewStyle | ViewStyle[];
  color?: string;
  fontSize?: number;
};

function PadButton({ label, onDown, onUp, style, color, fontSize }: PadButtonProps) {
  const styles = useThemedStyles(makeStyles);
  // This adapter is active only inside the portrait PAD provider.
  const actions: Record<string, PadAction> = {
    LT: { kind: 'trigger', key: 'lt' }, RT: { kind: 'trigger', key: 'rt' },
    LB: { kind: 'button', key: 'lb' }, RB: { kind: 'button', key: 'rb' },
    SELECT: { kind: 'button', key: 'select' }, STEAM: { kind: 'button', key: 'guide' }, START: { kind: 'button', key: 'start' },
    '▲': { kind: 'button', key: 'du' }, '▼': { kind: 'button', key: 'dd' }, '◀': { kind: 'button', key: 'dl' }, '▶': { kind: 'button', key: 'dr' },
    OK: { kind: 'button', key: 'a' }, A: { kind: 'button', key: 'a' }, B: { kind: 'button', key: 'b' }, X: { kind: 'button', key: 'x' }, Y: { kind: 'button', key: 'y' },
    L3: { kind: 'button', key: 'l3' }, R3: { kind: 'button', key: 'r3' },
  };
  const action = actions[label];
  const touch = useMeasuredPadControl(`portrait:${label}`, hit => label === '⋯'
    ? { id: `portrait:${label}`, hit, kind: 'command', command: 'qam' }
    : action ? { id: `portrait:${label}`, hit, kind: 'button', action } : null);
  if (touch.context) {
    const pressed = action && touch.context.visual.held.includes(`${action.kind}:${action.key}`);
    return <View ref={touch.ref} onLayout={touch.onLayout} collapsable={false}
      style={[styles.btn, style, pressed && styles.btnPressed]} accessible accessibilityRole="button" accessibilityLabel={label}
      onAccessibilityTap={() => { if (action) touch.context?.activate(action); else if (label === '⋯') touch.context?.command(); }}>
      <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.5} style={[styles.btnText, color != null && { color }, fontSize != null && { fontSize }]}>{label}</Text>
    </View>;
  }
  return (
    <Pressable
      onPressIn={() => {
        haptic();
        onDown();
      }}
      onPressOut={onUp}
      style={({ pressed }) => [styles.btn, style, pressed && styles.btnPressed]}>
      <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.5}
        style={[
          styles.btnText,
          color != null && { color },
          fontSize != null && { fontSize },
        ]}>
        {label}
      </Text>
    </Pressable>
  );
}

// ---------- Analog stick ----------

const STICK_SIZE = 132;
const NUB_SIZE = 56;

type StickProps = {
  side: StickKey;
  size?: number;
  onMove: (x: number, y: number) => void;
  onRelease: () => void;
};

function Stick({ side, size = STICK_SIZE, onMove, onRelease }: StickProps) {
  const radius = (size - NUB_SIZE) / 2;
  const radiusRef = useRef(radius); radiusRef.current = radius;
  const touch = useMeasuredPadControl(`portrait:${side}`, hit => ({ id: `portrait:${side}`, hit, kind: 'stick', stick: side,
    value(dx, dy) { const len = Math.hypot(dx, dy), scale = len > radiusRef.current ? radiusRef.current / len : 1; return { x: dx * scale / radiusRef.current, y: dy * scale / radiusRef.current }; } }));
  const pan = useRef(new Animated.ValueXY({ x: 0, y: 0 })).current;
  const cb = useRef({ onMove, onRelease });
  cb.current = { onMove, onRelease };

  const responder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderGrant: () => {
        haptic();
      },
      onPanResponderMove: (_evt, g) => {
        let dx = g.dx;
        let dy = g.dy;
        const len = Math.hypot(dx, dy);
        if (len > radiusRef.current) {
          dx = (dx / len) * radiusRef.current;
          dy = (dy / len) * radiusRef.current;
        }
        pan.setValue({ x: dx, y: dy });
        // +y down in screen coords matches the protocol directly.
        cb.current.onMove(dx / radiusRef.current, dy / radiusRef.current);
      },
      onPanResponderRelease: () => {
        Animated.spring(pan, {
          toValue: { x: 0, y: 0 },
          useNativeDriver: false,
          friction: 6,
        }).start();
        cb.current.onRelease();
      },
      onPanResponderTerminate: () => {
        Animated.spring(pan, {
          toValue: { x: 0, y: 0 },
          useNativeDriver: false,
          friction: 6,
        }).start();
        cb.current.onRelease();
      },
    }),
  ).current;

  const finger = touch.context?.visual.sticks[`portrait:${side}`];
  const nativeTouch = touch.context != null;
  useLayoutEffect(() => {
    if (!nativeTouch) return;
    pan.stopAnimation();
    if (finger) {
      const len = Math.hypot(finger.dx, finger.dy), scale = len > radiusRef.current ? radiusRef.current / len : 1;
      pan.setValue({ x: finger.dx * scale, y: finger.dy * scale });
    } else Animated.spring(pan, { toValue: { x: 0, y: 0 }, useNativeDriver: false, friction: 6 }).start();
    return () => { pan.stopAnimation(); };
  }, [nativeTouch, finger?.dx, finger?.dy, pan, radius]);
  const styles = useThemedStyles(makeStyles);
  if (touch.context) {
    return <View ref={touch.ref} collapsable={false} onLayout={touch.onLayout} style={[styles.stickPad, { width: size, height: size, borderRadius: size / 2 }]} accessibilityLabel={`${side === 'l' ? 'Left' : 'Right'} stick`}>
      <View style={styles.stickCross} pointerEvents="none" />
      <Animated.View pointerEvents="none" style={[styles.stickNub, { transform: pan.getTranslateTransform() }]} />
    </View>;
  }
  return (
    <View style={[styles.stickPad, { width: size, height: size, borderRadius: size / 2 }]} {...responder.panHandlers}>
      <View style={styles.stickCross} pointerEvents="none" />
      <Animated.View
        pointerEvents="none"
        style={[styles.stickNub, { transform: pan.getTranslateTransform() }]}
      />
    </View>
  );
}

// ---------- Swipe surface (Apple TV remote style) ----------

/** Pixels of travel per emitted d-pad step. */
/** Movement under this is still a tap. */
const TAP_SLOP = 12;
/** Touches longer than this aren't taps. */
const TAP_MS = 450;

// Steam needs a moment to finish drawing the anchored screen before it will
// accept focus movement. MEASURED: 1200ms worked 3/3 starting from a
// deliberately wrong screen (Settings > Audio), giving 3.2s tap-to-search; 3000
// also worked but made it 5.0s, which is a long time to stare at a button.
// 1500 keeps the proven value's margin without the extra second.
// The failure mode if this is ever too short is visible, not silent: the walk
// lands early and opens Steam's sidebar menu instead of search.
const STEAM_ANCHOR_SETTLE_MS = 1500;

type DpadKey = 'du' | 'dd' | 'dl' | 'dr';

// Keyboard-mode equivalent for the swipe surface. Arrow keys were measured
// driving Steam Game Mode on a Bazzite box (three DOWN taps moved the selection
// two rows and stopped at the list end; one UP moved it back; a Ctrl+9 control
// moved nothing).
const SWIPE_KEY: Record<DpadKey, SpecialKey> = {
  du: 'up',
  dd: 'down',
  dl: 'left',
  dr: 'right',
};

type SwipeSurfaceProps = {
  onStep: (k: DpadKey) => void;
  /** Gesture ended (lifted OR terminated) — release whatever is still held. */
  onStepEnd: () => void;
  onSelect: () => void;
};

/**
 * Trackpad-like surface: dragging emits d-pad steps along the dominant axis.
 * The FIRST step comes quickly and repeats need much more travel, so a flick
 * moves one item while a deliberate drag scrolls (see lib/swipeSteps.ts — a
 * flat threshold sent 3-4 presses per flick and overshot Steam's sidebar).
 * A quick tap is A/select.
 */
function SwipeSurface({ onStep, onStepEnd, onSelect }: SwipeSurfaceProps) {
  const cb = useRef({ onStep, onStepEnd, onSelect });
  cb.current = { onStep, onStepEnd, onSelect };
  const track = useRef({ consumedX: 0, consumedY: 0, stepped: false, moved: false, t0: 0 });
  // Sensitivity read into a ref so the once-created responder sees live changes.
  // Higher sensitivity = smaller step = more steps per swipe.
  const sens = usePref('swipeSensitivity');
  const sensRef = useRef(sens);
  sensRef.current = sens;

  const responder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderGrant: () => {
        track.current = { consumedX: 0, consumedY: 0, stepped: false, moved: false, t0: Date.now() };
      },
      onPanResponderMove: (_evt, g) => {
        const t = track.current;
        if (!t.moved && Math.hypot(g.dx, g.dy) > TAP_SLOP) t.moved = true;
        // First step is cheap, repeats are expensive — so a flick moves ONE
        // item and a deliberate drag still scrolls. See lib/swipeSteps.ts for
        // why (a flat 56px rule sent 3-4 presses per flick and overshot Steam's
        // sidebar). The planner is pure and unit-tested; this just applies it.
        const plan = planSteps(g.dx, g.dy, t as StepState, sensRef.current);
        t.consumedX = plan.next.consumedX;
        t.consumedY = plan.next.consumedY;
        t.stepped = plan.next.stepped;
        const stepped = plan.dirs.length > 0;
        for (const d of plan.dirs) cb.current.onStep(d);
        // ONE haptic per move event, never one per step. This loop is unbounded
        // — a fast swipe emits a burst — and on iOS each selectionAsync() hops
        // to the main queue with a fresh feedback generator, so a per-step tick
        // floods it. The trackpad surface already rate-limits this way
        // (tpHapticAcc). Cheap, and it removes the best-motivated suspect for
        // the JS stall that swallowed d-pad releases.
        if (stepped) haptic();
      },
      // Release AND terminate both end the gesture. Only Release fired before,
      // so an iOS gesture stolen mid-swipe (screen-edge back, a parent
      // responder) left the d-pad asserted with nothing to let it go — and the
      // agent latches that axis until something explicitly zeroes it.
      onPanResponderRelease: () => {
        const t = track.current;
        cb.current.onStepEnd();
        if (!t.moved && Date.now() - t.t0 < TAP_MS) cb.current.onSelect();
      },
      onPanResponderTerminate: () => {
        cb.current.onStepEnd();
      },
      // Keep the touch: both sibling surfaces already refuse termination
      // (useTrackpad, the stick). Without this the surface can lose a gesture
      // it is mid-way through emitting.
      onPanResponderTerminationRequest: () => false,
    }),
  ).current;

  const hints = usePref('padHints');
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.swipeSurface} {...responder.panHandlers}>
      {hints && <Text style={styles.swipeHint}>swipe to move · tap to select</Text>}
    </View>
  );
}

// ---------- Trackpad surface (relative mouse, protocol v2) ----------

/** Pointer travel (px) per haptic "texture" tick while dragging. */
const TP_HAPTIC_PX = 56;

type TrackpadProps = {
  flingAllowed?: boolean;
  onActiveChange?: (active: boolean) => void;
  onMove: (dx: number, dy: number) => void;
  onLeftClick: () => void;
  onRightClick: () => void;
  onScroll: (notches: number) => void;
  onDragStart: () => void;
  onDragEnd: () => void;
};

/**
 * Relative-mouse surface (gesture logic shared with the RemoteView nav circle
 * via useTrackpad):
 *  - 1-finger drag        -> sendMouseMove (with a light acceleration curve)
 *  - 1-finger tap         -> left click
 *  - 2-finger tap         -> right click
 *  - 2-finger drag        -> vertical scroll (wheel)
 *  - double-tap + drag    -> hold left button + drag = marquee select
 */
function Trackpad({
  flingAllowed,
  onActiveChange,
  onMove,
  onLeftClick,
  onRightClick,
  onScroll,
  onDragStart,
  onDragEnd,
}: TrackpadProps) {
  useEffect(() => () => onActiveChange?.(false), [onActiveChange]);
  const responder = useTrackpad({
    flingAllowed,
    onActiveChange,
    onMove,
    onLeftClick,
    onRightClick,
    onScroll,
    onDragStart,
    onDragEnd,
  });
  const hints = usePref('padHints');
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.trackpadSurface} {...responder.panHandlers}>
      {hints && (
        <Text style={styles.swipeHint}>
          drag = move · tap = click · two-finger tap = right-click · two-finger
          drag = scroll · double-tap-drag = select
        </Text>
      )}
    </View>
  );
}

// ---------- Keyboard bar (visible compose field -> protocol v2 keys) ----------

/**
 * What to send the box when the compose field goes from `prev` to `next`.
 *
 * The field used to be invisible and was wiped to '' on every change, which
 * streamed keystrokes fine but made PASTE impossible: iOS will not offer a
 * paste menu for a field you cannot long-press, and anything pasted would have
 * been erased on the next render anyway.
 *
 * Keeping the text on screen means the field can now differ from the box in any
 * way — mid-string edits, autocorrect replacements, a paste dropped into the
 * middle. Rather than special-case those, diff on the common prefix: erase back
 * to where the two agree, then type the rest. That is correct for every edit,
 * including the ordinary ones (a typed character is 0 backspaces + 1 char; a
 * paste is 0 backspaces + the whole chunk).
 *
 * Pure and exported so the risky half is testable with synthetic input — the
 * drag-trail bug shipped because its geometry could only be exercised on a
 * device. `__textDelta` exposes it for the harness.
 */
export function textDelta(prev: string, next: string): { backspaces: number; insert: string } {
  let c = 0;
  const max = Math.min(prev.length, next.length);
  while (c < max && prev[c] === next[c]) c += 1;
  return { backspaces: prev.length - c, insert: next.slice(c) };
}
if (typeof globalThis !== 'undefined') {
  (globalThis as Record<string, unknown>).__textDelta = textDelta;
}

// iOS accessory bar id: rides on TOP of the system keyboard so a Done button is
// always visible while typing (the in-layout bar below is hidden behind the
// raised keyboard, which left users no obvious way to dismiss it).
const KB_ACCESSORY_ID = 'couchside-kb-accessory';

type KeyboardBarProps = {
  /** Bumped when the BOX raised its own keyboard; each increment focuses this
      bar's field so the phone keyboard comes up too. A counter rather than a
      boolean so two opens in a row both register. */
  autoOpenSignal?: number;
  onText: (s: string) => void;
  onBackspace: () => void;
  onEnter: () => void;
  /** Horizontal swipe across the (closed) bar: cycle the input mode.
      +1 = swipe left (next mode), -1 = swipe right (previous). */
  onSwipeMode?: (dir: 1 | -1) => void;
  /** Tap the search button: anchor Steam, walk focus to its global search, and
      raise this keyboard. Absent on boxes that cannot do it, which hides the
      button entirely rather than offering a control that does nothing. */
  onSearch?: () => void;
  /** Called when the bar is dismissed. `typed` is true when the user actually
      entered something, which the caller needs: closing the box's search after
      a real query would throw away the results you just asked for. Deliberately
      NOT "always send Esc" either — Esc is back-navigation on Steam, so firing
      it when nothing is open moves the user. The caller decides. */
  onDismiss?: (typed: boolean) => void;
  /** Long-press the CLOSED keyboard button: open the combo panel. Absent (and
      the hint hidden) when the "hold keyboard for combos" pref is off. */
  onHoldForCombos?: () => void;
};

/**
 * A visible "keyboard" button that focuses a hidden TextInput to raise the iOS
 * keyboard. Printable characters are streamed via onText; Backspace and Enter
 * are surfaced as their own callbacks. The input is kept effectively empty so
 * each keystroke is captured individually rather than accumulating a value.
 *
 * Dismissal is made bulletproof: an explicit "Done" button, a swipe-DOWN drag
 * handle, and a subscription to the OS 'keyboardDidHide' event that resyncs the
 * bar's open/closed state so the affordance can never get stuck showing "open"
 * while the real keyboard is down (or vice-versa). `open` is mirrored into a ref
 * so callbacks always see the live value without stale closures.
 */
function KeyboardBar({ autoOpenSignal, onText, onBackspace, onEnter, onSwipeMode,
                       onSearch, onDismiss, onHoldForCombos }: KeyboardBarProps) {
  const inputRef = useRef<TextInput>(null);
  const [open, setOpen] = useState(false);
  // Live ref so the once-created swipe responder sees the current callback.
  const swipeModeRef = useRef(onSwipeMode);
  swipeModeRef.current = onSwipeMode;
  // Live mirror of `open` for use inside event callbacks/PanResponder, which
  // capture their closure once and would otherwise read a stale value.
  const openRef = useRef(false);
  const setOpenSynced = useCallback((v: boolean) => {
    openRef.current = v;
    setOpen(v);
  }, []);
  const [value, setValue] = useState('');
  // Measured height of the compose field, so the HIDE pill can sit clear of it.
  // MEASURED rather than a constant: the field grows with the OS text-size
  // setting, and a hardcoded 40 would re-bury the pill for anyone using large
  // text — which is exactly the bug this fixes, just for fewer people.
  const [composeH, setComposeH] = useState(40);
  const pal = useTheme();
  // Live mirror: onChangeText/onKeyPress are memoised, and a stale `value` in
  // their closure would diff against the wrong text and send garbage.
  const valueRef = useRef(value);
  // Native change events can arrive in a batch before React renders again.
  // Advance the diff baseline synchronously, including every clear path.
  const setValueSynced = useCallback((next: string) => {
    valueRef.current = next;
    setValue(next);
  }, []);

  // Belt-and-suspenders dismiss: hide the OS keyboard AND blur our input, so it
  // works no matter which one is actually holding focus.
  const dismiss = useCallback(() => {
    Keyboard.dismiss();
    inputRef.current?.blur();
    setOpenSynced(false);
    // Read BEFORE clearing — the caller keys off whether a query was entered.
    const typed = valueRef.current.length > 0;
    setValueSynced('');
    onDismiss?.(typed);
  }, [setOpenSynced, onDismiss, setValueSynced]);

  const focus = useCallback(() => {
    haptic();
    setOpenSynced(true);
    // Focus SYNCHRONOUSLY inside the tap handler. Deferring with
    // requestAnimationFrame pushed focus() into a later tick, outside the touch
    // event, which iOS can treat as non-interactive and refuse to raise the
    // keyboard. The input is always mounted, so the ref is ready here.
    inputRef.current?.focus();
  }, [setOpenSynced]);

  // The BOX raised its keyboard, so raise ours. Skips the first render: the
  // signal starts at 0 and only a real event increments it, otherwise every
  // mount would pop the keyboard unprompted.
  //
  // NOTE this is the one focus() path NOT inside a touch handler, which iOS can
  // legitimately refuse (see the comment above). Refusal is a no-op — the bar
  // simply stays closed — but it is the reason this needs a device check rather
  // than a harness one.
  const lastAutoOpen = useRef(autoOpenSignal ?? 0);
  useEffect(() => {
    const sig = autoOpenSignal ?? 0;
    if (sig === lastAutoOpen.current) return;
    lastAutoOpen.current = sig;
    if (sig > 0 && !openRef.current) focus();
  }, [autoOpenSignal, focus]);

  // Lift for the floating HIDE pill: measured, not framework-magic. The pill
  // is absolutely positioned inside the SCREEN container, but the keyboard's
  // frame is in WINDOW coordinates — and with SDK 57's edge-to-edge Android
  // the window doesn't resize (the keyboard overlays), while iOS's
  // KeyboardAvoidingView missed events when it mounted late. So: a zero-size
  // anchor marks the container's bottom in window coords; on keyboard-show,
  // lift = anchorY - keyboardTopY. Deterministic on both platforms.
  const [kbLift, setKbLift] = useState(0);
  const anchorRef = useRef<View>(null);
  useEffect(() => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const show = Keyboard.addListener(showEvent, (e) => {
      const kbTop = e.endCoordinates?.screenY;
      if (kbTop == null) return;
      anchorRef.current?.measureInWindow((_x, y) => {
        if (typeof y === 'number') setKbLift(Math.max(0, y - kbTop));
      });
    });
    const hide = Keyboard.addListener('keyboardDidHide', () => setKbLift(0));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);

  // Source of truth: whenever the OS reports the keyboard went down, mark the
  // bar closed. This catches every dismissal path (Done, swipe, the system
  // keyboard's own hide, app backgrounding) so state can't drift.
  useEffect(() => {
    const sub = Keyboard.addListener('keyboardDidHide', () => {
      openRef.current = false;
      setOpen(false);
      setValueSynced('');
    });
    return () => sub.remove();
  }, []);

  // Swipe-DOWN on the bar dismisses. A downward drag past a small threshold, or
  // a downward flick, closes the keyboard.
  const panResponder = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_e, g) =>
        g.dy > 6 && g.dy > Math.abs(g.dx),
      onPanResponderRelease: (_e, g) => {
        if (openRef.current && (g.dy > 24 || g.vy > 0.4)) dismiss();
      },
    }),
  ).current;

  // While CLOSED the bar doubles as a mode-switch rail: a horizontal swipe
  // cycles the input mode (a Pressable tap still opens the keyboard — this
  // responder only claims clearly-horizontal drags).
  const modeSwipeResponder = useRef(
    PanResponder.create({
      // CAPTURE phase: the bar's Pressable child otherwise wins the touch and
      // a horizontal swipe reads as a tap (opening the keyboard). Only clearly
      // horizontal drags are captured, so plain taps still reach the Pressable.
      onMoveShouldSetPanResponderCapture: (_e, g) =>
        Math.abs(g.dx) > 14 && Math.abs(g.dx) > Math.abs(g.dy) * 1.5,
      onPanResponderTerminationRequest: () => false,
      onPanResponderRelease: (_e, g) => {
        const fn = swipeModeRef.current;
        if (fn && (Math.abs(g.dx) > 48 || Math.abs(g.vx) > 0.5)) {
          fn(g.dx < 0 ? 1 : -1);
        }
      },
    }),
  ).current;

  const onChangeText = useCallback(
    (next: string) => {
      // The field KEEPS its text now, so what changed has to be worked out
      // rather than assumed to be an append — see textDelta. This is what makes
      // paste work: a pasted chunk is just a large insert.
      const { backspaces, insert } = textDelta(valueRef.current, next);
      setValueSynced(next);
      for (let i = 0; i < backspaces; i += 1) onBackspace();
      if (insert.length > 0) onText(insert);
    },
    [onText, onBackspace, setValueSynced],
  );

  /**
   * Paste the phone's clipboard into the box.
   *
   * Deliberately routed through onChangeText rather than sending the text
   * directly: that path already diffs against what is on screen (see
   * textDelta), so a paste behaves exactly like typing the same characters and
   * the compose field stays in sync with the box. Sending straight past it
   * would leave the field and the box disagreeing, and the next keystroke would
   * then diff against the wrong text.
   *
   * This exists because iOS's own paste menu needs a long-press on a field, and
   * on a TV remote you are usually pasting a password or a URL you have no
   * intention of retyping — one button beats a long-press hunt.
   */
  const pasteFromClipboard = useCallback(async () => {
    try {
      const text = await Clipboard.getStringAsync();
      if (!text) return;
      haptic();
      onChangeText(valueRef.current + text);
    } catch {
      // Clipboard unavailable (permission, web without a secure context):
      // silently do nothing rather than break the keyboard bar.
    }
  }, [onChangeText]);

  const onKeyPress = useCallback(
    (e: { nativeEvent: { key: string } }) => {
      const key = e.nativeEvent.key;
      // Backspace on an EMPTY field can't show up as a diff, but it is how you
      // delete text that is already on the box rather than in this field, so it
      // still has to be forwarded. A non-empty field is left to onChangeText,
      // or the deletion would be sent twice.
      if (key === 'Backspace') {
        if (valueRef.current.length === 0) onBackspace();
      }
    },
    // Return belongs to onSubmitEditing, avoiding duplicate native Enter events.
    [onBackspace],
  );

  const t = useTheme();
  const styles = useThemedStyles(makeStyles);
  const { width: windowWidth, fontScale } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const barWidth = windowWidth - insets.left - insets.right;
  const compactKeyboard = barWidth < 400 || barWidth / fontScale < 360;
  const searchSide = usePref('searchButtonSide');
  const searchBtn = (
    <Pressable
      onPress={onSearch}
      hitSlop={8}
      accessibilityLabel="Search Steam"
      style={({ pressed }) => [
        styles.kbSearchBtn,
        searchSide === 'left' ? styles.kbSearchBtnLeft : styles.kbSearchBtnRight,
        pressed && styles.btnPressed,
      ]}>
      <Ionicons name="search" size={17} color={t.blue} />
    </Pressable>
  );
  return (
    <>
      <View
        style={styles.kbBarRow}
        {...(open ? panResponder.panHandlers : onSwipeMode ? modeSwipeResponder.panHandlers : {})}>
        {/* Search: anchors Steam, walks focus to its global search field, and
            raises this keyboard, so you type a game name on the phone instead
            of picking letters off a grid with a d-pad. Only on the CLOSED bar,
            because that is where you are when you decide to look for a game.
            Side is a preference: the bar's right end is where the thumb rests
            and where PASTE/HIDE appear when open, so search there is easy to
            hit by accident -- but handedness varies, so it is not our call. */}
        {!open && onSearch && searchSide === 'left' && searchBtn}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={open ? "Close keyboard" : "Open keyboard"}
          accessibilityHint={!onSwipeMode ? undefined : onHoldForCombos ? "Swipe to switch input mode. Hold for combos." : "Swipe to switch input mode."}
          onPress={open ? dismiss : focus}
          onLongPress={!open && onHoldForCombos ? () => { haptic(); onHoldForCombos(); } : undefined}
          delayLongPress={450}
          style={({ pressed }) => [
            styles.kbBar,
            styles.kbBarFlex,
            open && styles.kbBarOpen,
            pressed && styles.btnPressed,
          ]}>
          {open && <View style={styles.kbDragHandle} pointerEvents="none" />}
          {/* Closed: edge chevrons advertise the horizontal mode-switch swipe. */}
          {!open && onSwipeMode && <Text style={styles.kbSwipeCue}>‹</Text>}
          <Text numberOfLines={1} adjustsFontSizeToFit style={[styles.kbBarText, { flexShrink: 1 }, open && styles.kbBarTextOpen]}>
            {open
              ? '⌨  type to send · swipe down or tap Done'
              : compactKeyboard || !onSwipeMode ? '⌨  KEYBOARD' : onHoldForCombos
                ? '⌨  KEYBOARD  ·  swipe = mode · hold = combos'
                : '⌨  KEYBOARD  ·  swipe to switch mode'}
          </Text>
          {!open && onSwipeMode && <Text style={styles.kbSwipeCue}>›</Text>}
        </Pressable>
        {!open && onSearch && searchSide === 'right' && searchBtn}
        {open && Platform.OS !== 'ios' && (
          <>
            {/* ANDROID ONLY. Android has no InputAccessoryView, so PASTE has to
                live here or half the users never get it.
                
                On iOS these are DUPLICATES of the InputAccessoryView below, and
                rendering them here actively hurt: this row sits in normal
                layout flow with no keyboard lift, so the raised keyboard covered
                it — reported from a device as "the keyboard covers up the paste
                button and something else I can't see". The user saw two pills
                sliced in half at the bottom of the screen and had no way to
                reach them, while the working PASTE/DONE sat on the accessory bar
                they could not see past the keyboard.
                
                iOS keeps its accessory (pinned to the keyboard's top edge, which
                is the whole reason it exists); Android keeps this row. Neither
                platform now renders a control it cannot reach. */}
            <Pressable
              onPress={pasteFromClipboard}
              hitSlop={8}
              style={({ pressed }) => [styles.kbDone, pressed && styles.btnPressed]}>
              <Text style={styles.kbDoneText}>PASTE</Text>
            </Pressable>
            <Pressable
              onPress={dismiss}
              hitSlop={8}
              style={({ pressed }) => [styles.kbDone, pressed && styles.btnPressed]}>
              <Text style={styles.kbDoneText}>DONE</Text>
            </Pressable>
          </>
        )}
      </View>
      {/* Zero-size anchor at the container's bottom edge — measured in window
          coordinates to compute the pill's keyboard lift (see kbLift above). */}
      <View ref={anchorRef} collapsable={false} style={styles.kbAnchor} />
      {/* Floating dismiss while typing: rides just ABOVE the keyboard,
          bottom-right (thumb range), lifted by the MEASURED keyboard overlap.
          Exists because the in-layout DONE gets covered by the raised keyboard
          and the InputAccessoryView Done bar stopped rendering under newer iOS
          SDKs (build 30), which left the keyboard stuck open.

          Sits ABOVE the compose field, not level with it. #195 gave the field
          the SAME `bottom: 10 + kbLift` as this pill, and the field is
          full-width, opaque (t.card) and one zIndex higher (61 vs 60) — so it
          painted straight over the pill, and iOS testers reported the HIDE
          button "missing". It was never missing; it was underneath. */}
      {open && (
        <View
          pointerEvents="box-none"
          style={[styles.kbFloatWrap, { bottom: 10 + kbLift + composeH + 8 }]}>
          <Pressable
            onPress={dismiss}
            hitSlop={10}
            style={({ pressed }) => [styles.kbFloatDone, pressed && styles.btnPressed]}>
            <Text style={styles.kbDoneText}>⌨ ✕ HIDE</Text>
          </Pressable>
        </View>
      )}
      {/* ONE input, restyled — not two.
          Closed it is the off-screen sliver it always was (iOS will not make a
          zero-size or fully transparent view first responder, which is why it
          cannot simply be unmounted). Open it becomes a real, touchable field
          above the keyboard, which is the entire point: iOS only offers Paste
          on a field you can long-press.

          Rendering a second visible input instead would not work — focus would
          stay on the hidden one that raised the keyboard, and the visible one
          would sit there inert. */}
      <TextInput
        ref={inputRef}
        value={value}
        onChangeText={onChangeText}
        onKeyPress={onKeyPress}
        onSubmitEditing={onEnter}
        onBlur={() => {
          setOpenSynced(false);
          setValueSynced('');
        }}
        style={open ? [styles.kbCompose, { bottom: 10 + kbLift }] : styles.hiddenInput}
        onLayout={(e) => setComposeH(e.nativeEvent.layout.height)}
        placeholder={open ? 'type or paste — sent as you go' : undefined}
        placeholderTextColor={pal.textFaint}
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="off"
        spellCheck={false}
        blurOnSubmit={false}
        keyboardAppearance="dark"
        caretHidden={!open}
        inputAccessoryViewID={Platform.OS === 'ios' ? KB_ACCESSORY_ID : undefined}
      />
      {/* Clear the field. Pinned INSIDE the compose field's right edge; the
          field carries a matching paddingRight so text can never run underneath
          it. That padding is the whole point -- an overlay without it is how
          the HIDE button ended up invisible under this same field (#206), and
          repeating that here would be careless. Only while there is something
          to clear. */}
      {open && value.length > 0 && (
        <Pressable
          onPress={() => {
            setValueSynced('');
            inputRef.current?.focus();
          }}
          hitSlop={10}
          accessibilityLabel="Clear text"
          style={[styles.kbClearBtn, { bottom: 10 + kbLift }]}>
          <Ionicons name="close-circle" size={19} color={pal.textFaint} />
        </Pressable>
      )}
      {/* Done bar pinned to the top of the iOS keyboard — always reachable,
          unlike the in-layout bar which the raised keyboard covers. */}
      {Platform.OS === 'ios' && (
        <InputAccessoryView nativeID={KB_ACCESSORY_ID}>
          <View style={styles.kbAccessory}>
            <Text style={styles.kbAccessoryHint}>⌨  type to send</Text>
            <Pressable
              onPress={pasteFromClipboard}
              hitSlop={10}
              style={({ pressed }) => [
                styles.kbDone,
                styles.kbAccessoryDone,
                pressed && styles.btnPressed,
              ]}>
              <Text style={styles.kbDoneText}>PASTE</Text>
            </Pressable>
            <Pressable
              onPress={dismiss}
              hitSlop={10}
              style={({ pressed }) => [
                styles.kbDone,
                styles.kbAccessoryDone,
                pressed && styles.btnPressed,
              ]}>
              <Text style={styles.kbDoneText}>DONE</Text>
            </Pressable>
          </View>
        </InputAccessoryView>
      )}
    </>
  );
}

// ---------- Status pill ----------

/** This phone's label sent to the box so the holder's "wants control" prompt
 *  can name it. A platform label (no native device-name dependency). */
const DEVICE_LABEL =
  Platform.OS === 'ios' ? 'iPhone' : Platform.OS === 'android' ? 'Android phone' : 'A device';

function statusLabel(status: GamepadStatus, dev: string | null): string {
  switch (status) {
    case 'connected':
      return dev ?? 'connected';
    case 'connecting':
      return 'connecting…';
    case 'replaced':
      return 'another device has control · tap to take over';
    case 'waiting':
      return dev ? `waiting for ${dev} to pass control` : 'waiting for control';
    case 'released':
      return dev ? `${dev} has control · tap to request` : 'tap to request control';
    default:
      return 'disconnected, tap to retry';
  }
}

// ---------- Screen ----------

export default function PadTab() {
  // The orientation policy lives in PadScreen, not here: it depends on the
  // current pad MODE, and only the gamepad has a landscape layout. See the
  // note there.
  return (
    <TabScreen>
      <Gated fallback={<PadScreen key="basic" basic />}>
        <PadScreen />
      </Gated>
    </TabScreen>
  );
}

const MODES: { key: PadMode; label: string }[] = [
  { key: 'gamepad', label: 'PAD' },
  { key: 'swipe', label: 'SWIPE' },
  // Movement mode: conditional — see `modes`. Only offered while a game is
  // actually RUNNING on the box (owner ask): the layout exists for in-game
  // steering, and a segment that opens a full-screen stick with nothing to
  // steer would be the dead control this app keeps hunting down.
  { key: 'move', label: 'MOVE' },
  // "MOUSE", not "TRACK": the surface IS a mouse — drag moves the pointer, tap
  // clicks. "Track" named the mechanism and left people guessing at the effect.
  { key: 'trackpad', label: 'MOUSE' },
  { key: 'remote', label: 'REMOTE' },
  // Sits AFTER remote on purpose: it is one swipe further from the surface you
  // reach for most. Conditional -- see `modes` below; a box without Steam menus
  // never sees this segment, because an empty panel is worse than no segment.
  { key: 'menus', label: 'STEAM' },
  // A phone-side text scratchpad, not a box control. Sits last (furthest swipe)
  // and is hideable via the hideNoteMode pref — see `modes` below.
  { key: 'note', label: 'NOTE' },
];

function PadScreen({ basic = false }: { basic?: boolean }) {
  const [airMouseTouch, setAirMouseTouch] = useState(false);
  const airMouseTouchRef=useRef(false);
  const onAirTouch=useCallback((active:boolean)=>{airMouseTouchRef.current=active;setAirMouseTouch(active);},[]);
  const [airMouseActive,setAirMouseActive]=useState(false);
  const t = useTheme();
  const styles = useThemedStyles(makeStyles);
  const STATUS_COLOR = useMemo<Record<GamepadStatus, string>>(
    () => ({
      connected: t.green,
      connecting: t.amber,
      error: t.red,
      closed: t.red,
      replaced: t.amber,
      waiting: t.amber,
      released: t.amber,
    }),
    [t],
  );
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const router = useRouter();
  const { width, height, fontScale } = useWindowDimensions();
  const [padHeight, setPadHeight] = useState<number>();
  const portrait = portraitPadMetrics(width - insets.left - insets.right - 2 * PORTRAIT_PAD_CHROME.padding, padHeight);
  const compactPad = padHeight !== undefined && padHeight < COMPACT_PAD_HEIGHT;
  const portraitButton = { width: portrait.button, height: portrait.button };
  const landscape = width > height;
  // The Duo's regular-width inner display ignores orientation locks.
  // Keep its portrait controls available until the window actually turns.
  const turnByHand = Platform.OS === 'ios' && !Platform.isPad && width >= 600 && !landscape;
  // Landscape "laptop mode" (opt-out pref, default on): the pointer/keyboard
  // surfaces — everything that is NOT the gamepad, move, or the phone-local note
  // — turn into a trackpad + mini-QWERTY when the phone is held sideways, instead
  // of force-locking to portrait. See the laptop derivation and early return below.
  const landscapeLaptopPref = usePref('landscapeLaptop');
  const airMouseEnabled = usePref('airMouseEnabled');
  const { settings: savedSettings, ready, update } = useSettings();
  const qaParams=useLocalSearchParams<{syntheticGyro?:string;syntheticUsb?:string}>();
  const usbQa=process.env.EXPO_PUBLIC_AIR_SYNTHETIC==='1' && qaParams.syntheticGyro==='1' && qaParams.syntheticUsb==='1';
  const settings=useMemo(()=>syntheticUsbRoute(savedSettings,usbQa && ready),[savedSettings,usbQa,ready]);
  const { activeBox, updateBox } = useBoxes();
  const preset = normalizePadPreset(activeBox?.controlPreset);
  const prefsReady = usePrefsReady();
  const tipLearned = usePref('padRotationTipLearned');
  const { busy: guidanceBusy, onRotationTipVisibility } = useContext(PadGuidanceContext);
  const remoteOnly = usePref('remoteOnlyMode');
  // Input mode lives on the active BOX record; with no box paired,
  // SettingsContext.update() is a silent no-op and the mode toggle looked
  // functional but did nothing. Local fallback keeps it switchable (session-
  // only) until a box exists — then the box's padMode takes over.
  // Keyboard instead of a virtual gamepad. Steam navigates identically from
  // arrow keys, and the pad has a cost the keyboard does not -- see the pref's
  // doc comment in lib/prefs.ts. Read here rather than inside the surfaces so
  // ONE value drives both the send path and which segments exist.
  const showControllers = usePref('padShowControllers');
  const keyboardModePref = usePref('keyboardMode');
  const bg3MovePreset = usePref('bg3MovePreset');
  // AUTO-DROP THE PAD (opt-in, see prefs.ts). A running game is folded into the
  // SAME "act as keys, not a pad" state the manual toggle drives, so the box
  // tears its virtual pad down while a game is up and recreates it on exit —
  // stopping the phone from stealing player one from a real controller. The
  // running-game probe (also the MOVE segment's source) is polled faster when
  // auto-drop is armed so the pad is yielded within a few seconds of launch,
  // not up to the idle 15 s the MOVE segment alone is happy with.
  const autoDropPad = usePref('autoDropPad');
  const gamingPoll = usePoll<Gaming | null>(
    () => api.gaming(settings), autoDropPad ? 5000 : 15000, !basic, hostKey(settings));
  const runningGame = gamingPoll.data?.game != null;
  // The EFFECTIVE keyboard-mode every surface below reads: the manual pref OR an
  // armed auto-drop with a game actually running. One value, one code path — so
  // segment list, connect noPad, and the send path all follow automatically.
  const keyboardMode = basic || keyboardModePref || (autoDropPad && runningGame);
  const [localMode, setLocalMode] = useState<PadMode>(getPref('defaultPadMode'));
  // EMPTY_SETTINGS hardcodes padMode:'swipe', so key off "is a box paired"
  // rather than ?? — otherwise the local fallback never engages.
  const rawMode: PadMode = settings.host.trim().length > 0
    ? settings.padMode ?? 'swipe'
    : localMode;
  // In keyboard mode the agent is asked NOT to create a pad, so the PAD screen
  // has nothing to drive. Fall back rather than render sticks that go nowhere.
  // Keyboard mode covers 'move' too: the movement zone drives the virtual
  // pad's left stick, which a no-pad handshake never creates.
  const bg3Move = !basic && bg3MovePreset && rawMode === 'move';
  const noPadSession = keyboardMode || bg3Move;
  const mode = effectivePadMode(rawMode, basic, keyboardMode && !bg3Move);
  /**
   * ONLY THE GAMEPAD ROTATES.
   *
   * This used to sit on the tab wrapper as a flat 'allow-landscape', which meant
   * every pad mode rotated — reported from a device. Swipe, Mouse, Remote and
   * the Steam menus are all portrait designs: a trackpad surface gains nothing
   * from landscape, and the remote's button column becomes a wide, short strip
   * with everything out of thumb reach. The gamepad is the one layout that
   * actually has a landscape form.
   *
   * Switching out of the gamepad while held sideways re-locks to portrait, which
   * is the intended behaviour: the mode you switched to has no landscape layout
   * to show you.
   */
  /** LOCK button: pin the orientation so a shift in grip doesn't drop you out. */
  const [padLock, setPadLock] = useState(false);
  /**
   * Set by the ✕ button. The phone is still PHYSICALLY sideways at that moment,
   * so without forcing portrait it would flip straight back in and the button
   * would look broken. Cleared as soon as portrait is actually observed, so a
   * later deliberate rotation re-enters play.
   */
  const [exited, setExited] = useState(false);
  useEffect(() => {
    if (exited && !landscape) setExited(false);
  }, [exited, landscape]);

  // LAPTOP MODE eligibility (opt-out pref, default on): the pointer/keyboard
  // surfaces — anything that is not the gamepad, move, or the phone-local note —
  // rotate into a trackpad + mini-QWERTY instead of force-locking to portrait.
  // `note` stays a portrait scratchpad; gamepad/move keep their own spreads.
  // Declared before useLockOrientation because the policy below reads it.
  const widePad = isWidePad(width, height);
  const [pickerOpen, setPickerOpen] = useState(false);
  const openModePicker = widePad && !basic ? () => setPickerOpen(true) : undefined;
  const [stayInMode, setStayInMode] = useState(false);
  useEffect(() => {
    if (!widePad || basic) {
      setStayInMode(false);
      setPickerOpen(false);
    }
  }, [widePad, basic]);
  const airWanted = airMouseIntent.resolve(hostKey(settings) + (mode === 'swipe' ? ':swipe' : ''), airMouseEnabled);
  const laptopEligible =
    !basic && !((mode === 'trackpad' || mode === 'swipe') && (airWanted || airMouseActive)) && !(mode === 'remote' && airMouseActive) && landscapeLaptopPref && mode !== 'gamepad' && mode !== 'move' && mode !== 'note';
  const keepSurface = keepsPadSurface(width, height, mode, stayInMode);
  const laptop = !keepSurface && laptopEligible && landscape && !exited;

  useLockOrientation(
    // MOVE is the one mode with layouts in BOTH orientations, so it never
    // forces portrait — LOCK pins whichever way the phone is currently held.
    mode === 'move'
      ? (padLock ? (landscape ? 'landscape-locked' : 'portrait-locked') : 'allow-landscape')
      : mode === 'gamepad'
        // Gamepad rotates unless the user tapped ✕ (exited); LOCK pins it.
        ? (exited ? 'portrait' : padLock ? 'landscape-locked' : 'allow-landscape')
        // Every other surface: allow rotation into laptop mode when the pref is on
        // (and the user hasn't just exited it), else stay portrait as before.
        : (keepSurface || laptopEligible) && !exited ? 'allow-landscape'
          : 'portrait',
  );

  /**
   * IMMERSIVE: the controller owns the whole screen — no tab bar, no box
   * picker, no status pill, no mode row. This is not only the owner's feature
   * request, it is half the bug fix: those four things are what ate the short
   * axis until the controller overflowed it.
   *
   * Published to a store rather than set imperatively (see lib/immersive.ts),
   * and reset on unmount so the app can never be left with no tab bar.
   */
  // Gamepad immerses in landscape only (rotating back is its exit).
  // MOVE immerses in BOTH orientations — portrait gets the one-handed
  // vertical table — so its only exits are ✕ and the mode switch.
  // Laptop mode is immersive too: it owns the whole screen (no tab bar / pill /
  // mode row), so the trackpad + keyboard get the short axis the chrome ate.
  const immersive = mode === 'move' || (landscape && mode === 'gamepad' && !exited) || laptop;
  /**
   * PUBLISHED ONLY WHILE THE PAD TAB IS FOCUSED.
   *
   * This screen stays mounted after its first visit, so the derived value
   * survives leaving the tab. That was harmless while every immersive state
   * required landscape: every other screen forces portrait, the rotation
   * flipped `landscape` here, and the flag cleared itself. MOVE has no
   * orientation dependency, so that self-heal is gone — and a programmatic
   * navigation off the Pad (the caps bounce in _layout when a box reports no
   * gamepad, the tour's replace on a cold start) would strand the whole app
   * with no tab bar, no BoxSwitcher and, because `gestureEnabled: !immersive`
   * pins the stack, no way back on iOS. Exactly the failure lib/immersive.ts
   * was written to make unrepresentable.
   */
  const [padFocused, setPadFocused] = useState(true);
  const immersiveLive = immersive && padFocused;
  // Laptop mode takes the whole screen like the gamepad immersion, but composes
  // the trackpad + keyboard rather than a controller — its own early return below.
  const laptopLive = laptop && padFocused;
  useEffect(() => {
    setImmersive(immersiveLive);
  }, [immersiveLive]);
  useEffect(() => () => setImmersive(false), []);

  /**
   * The landscape controller's geometry. Insets are subtracted exactly once,
   * HERE — nothing downstream may look at them again, which is what stops the
   * safe area being counted twice or counted on the wrong edge.
   */
  // Depend on the inset NUMBERS, not the object: useSafeAreaInsets can hand
  // back a fresh object on any re-render, which would rebuild the layout (and
  // every PanResponder keyed off it) constantly.
  // Which table: movement mode picks by orientation (portrait = the vertical
  // one-handed layout, landscape = the spread MovePad); the gamepad is the
  // full controller. Movement stopped being a pref in 2.9.39 — it is a real
  // PadMode now, persisted per-box like every other mode.
  const landGeom = useMemo(
    () => (mode === 'move'
      ? (landscape ? moveLayout : verticalMoveLayout)
      : isGamePadId(preset.id) && mode === 'gamepad'
        ? (win: { width: number; height: number }, safe: typeof insets) => gamePresetLayout(win, safe, preset.id as import('@/lib/gamePadCatalog').GamePadId, preset.hand)
      : preset.id === 'vampire' && mode === 'gamepad'
        ? (win: { width: number; height: number }, safe: typeof insets) => vampireLayout(win, safe, preset.hand)
      : preset.id === 'stardew' && mode === 'gamepad'
        ? (win: { width: number; height: number }, safe: typeof insets) => stardewLayout(win, safe, preset.size)
        : padLayout)({ width, height }, insets),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [width, height, insets.top, insets.right, insets.bottom, insets.left, mode, landscape, preset.id, preset.size, preset.hand],
  );
  /** ✕ in the LANDSCAPE GAMEPAD: force portrait and let rotation re-enter. */
  const exitLandscape = useCallback(() => {
    setPadLock(false);
    setExited(true);
  }, []);
  /** Last non-move mode, so ✕ in MOVE returns to the panel you came from. */
  const preMoveRef = useRef<PadMode>('swipe');
  useEffect(() => {
    if (mode !== 'move') preMoveRef.current = mode;
  }, [mode]);


  const [status, setStatus] = useState<GamepadStatus>('closed');
  // True when status is 'connected' but the socket has gone silent (half-dead):
  // polled from the client, it turns the pill amber + tap-to-retry live BEFORE
  // the pong watchdog acts, instead of showing a green pill over a dead pipe.
  const [stale, setStale] = useState(false);
  useInputLatency(padFocused && status === 'connected');
  const [dev, setDev] = useState<string | null>(null);
  // Non-null when the box is refusing input injection (locked / not the active
  // desktop / an elevated window has focus); the string is the hint to show.
  const [inputBlocked, setInputBlocked] = useState<string | null>(null);
  // Controller handoff (agent >= 2.9.2). askToSwitch: when another phone joins
  // a box we control, ask before passing (vs let it grab). controlReq: the
  // requesting device's name while a Pass/Keep prompt is up. canForce: a waiter
  // has waited long enough with no answer to force takeover.
  const askToSwitch = usePref('askToSwitchControl');
  const askToSwitchRef = useRef(askToSwitch);
  askToSwitchRef.current = askToSwitch;
  // The no-pad decision is made at HANDSHAKE time, so the live value has to be
  // reachable from the focus effect's connect(), not just from render.
  const keyboardModeRef = useRef(noPadSession);
  keyboardModeRef.current = noPadSession;

  // Hardware volume buttons -> box/TV volume across EVERY input mode (Pad,
  // Swipe, Track, Remote), mounted here on the always-present Pad screen rather
  // than inside RemoteView. Active while the user opted in and a box is
  // connected; the connection lifecycle is tied to tab focus, so leaving the
  // Pad tab restores the phone's own volume. Honors settings.volumeTarget.
  const volumeButtons = usePref('volumeButtons');
  const sendVol = useCallback(
    (op: 'volume_up' | 'volume_down') => {
      hapticLight();
      void api.tvSend(settings, op, settings.volumeTarget ?? 'box').catch(() => {});
    },
    [settings],
  );
  useVolumeButtons({
    enabled: !basic && volumeButtons && status === 'connected',
    onUp: () => sendVol('volume_up'),
    onDown: () => sendVol('volume_down'),
  });
  const [controlReq, setControlReq] = useState<string | null>(null);
  // WS diagnostics sheet (long-press the status pill). Lives here so it renders
  // OVER the Pad without unmounting it -- see PadDiagnostics for why that
  // matters (leaving the tab tears down the socket being investigated).
  const [controllersOpen, setControllersOpen] = useState(false);
  const pointerAvailable = !controllersOpen && status === 'connected' && !stale && inputBlocked == null;
  const [diagOpen, setDiagOpen] = useState(false);
  const [combosOpen, setCombosOpen] = useState(false);
  const [canForce, setCanForce] = useState(false);

  const clientRef = useRef<GamepadClient | null>(null);
  if (clientRef.current == null) {
    clientRef.current = new GamepadClient();
  }
  const client = clientRef.current;
  /**
   * RELEASE EVERYTHING when the surface under the fingers changes. Toggling
   * the layout variant, or leaving immersive mode (EXIT / rotate / mode
   * switch), unmounts the pad components — and an unmount mid-drag destroys
   * the responder WITHOUT firing its release. Nothing else zeroes the axis:
   * the socket stays healthy, the agent trusts the last frame, and the game
   * keeps walking in a direction nobody is pushing. Neutral frames on a
   * surface change are cheap (a handful of zero frames) and idempotent.
   */
  // `mounted` is the full pad-on-screen predicate, not just `immersive`: a
  // window can stay landscape-shaped while shrinking below the layout floors
  // (Stage Manager, Android freeform), which swaps the pad for the too-small
  // card — an unmount the immersive flag never sees. Found in review.
  // Chrome transitions retire the old fingers even if a native rotation
  // request is delayed or unavailable. A fresh mount needs a fresh gesture.
  const [padChromeEpoch, setPadChromeEpoch] = useState(0);
  const layoutIdentity = `${activeBox?.id ?? ''}:${width}:${height}:${insets.top}:${insets.right}:${insets.bottom}:${insets.left}:${mode === 'gamepad' ? `${JSON.stringify(preset)}` : 'current'}:${padChromeEpoch}`;
  const surface: PadSurface = { mounted: (immersiveLive && landGeom.ok) || (!immersiveLive && padFocused && mode === 'gamepad' && !keyboardMode && !remoteOnly && settings.caps?.gamepad !== false), mode, landscape, layout: layoutIdentity };
  const surfaceToken = useMemo(() => ({}), [surface.mounted, mode, landscape, layoutIdentity, status, inputBlocked, stale]);
  const inputGate = useMemo(() => createSurfaceInputGate(), []);
  const releasedFor = useRef(surface);
  useLayoutEffect(() => {
    if (surfaceChanged(releasedFor.current, surface)) {
      releasedFor.current = surface;
      client.releaseAll();
    }
    // The signature is rebuilt every render; compare by VALUE (surfaceChanged)
    // rather than listing it as a dep, which would fire on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [surface.mounted, surface.mode, surface.landscape, surface.layout, client]);
  useLayoutEffect(() => {
    if (surface.mounted && pointerAvailable) inputGate.activate(surfaceToken);
    else inputGate.revoke();
    return () => { inputGate.revoke(); client.releaseAll(); };
  }, [inputGate, surfaceToken, surface.mounted, pointerAvailable, client]);

  const releaseForPadChrome = useCallback(() => {
    inputGate.revoke();
    client.releaseAll();
    setPadChromeEpoch(n => n + 1);
  }, [inputGate, client]);
  const rotateToPad = useCallback(() => {
    releaseForPadChrome();
    setExited(false);
    // Existing LOCK/AUTO chrome restores sensor rotation. Leaving PAD still
    // releases the orientation policy on blur, as it does for manual LOCK.
    setPadLock(true);
  }, [releaseForPadChrome]);
  const padSettingsSequence = useRef(0);
  const openPadSettings = useCallback(() => {
    releaseForPadChrome();
    setImmersive(false);
    router.push({ pathname: '/setup', params: { tab: 'prefs', section: 'padLayout', padGallery: '1',
      padRequest: `${Date.now()}-${++padSettingsSequence.current}` } });
  }, [releaseForPadChrome, router]);

  // Rotation counts as learned only after a usable controller actually renders.
  const controllerAvailable = !keyboardMode && !remoteOnly && settings.caps?.gamepad !== false;
  useEffect(() => {
    if (prefsReady && !tipLearned && controllerAvailable && mode === 'gamepad' && landscape
      && immersiveLive && landGeom.ok && status === 'connected' && !stale
      && inputBlocked == null && controlReq == null && !guidanceBusy) {
      void setPref('padRotationTipLearned', true);
    }
  }, [prefsReady, tipLearned, controllerAvailable, mode, landscape, immersiveLive, landGeom.ok, status, stale, inputBlocked, controlReq, guidanceBusy]);

  // Latest settings for connect() calls. The lifecycle effect below keys on
  // the connection identity (host/port/token) only. A background patch to
  // the active box (the lastIp learner, a padMode toggle) must NOT tear down
  // a healthy socket mid-game via a `settings` object-identity change.
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  // Whether the Pad is currently connected/focused, so the keep-awake effect
  // below can (de)acquire the wake lock when the pref loads or is toggled.
  const focusedRef = useRef(false);
  const keepAwakeOn = useKeepAwakeEnabled();
  const keepAwakeTimeout = useKeepAwakeTimeoutMin();
  const tvNavEnabled = usePref('tvNavEnabled');
  const hideNoteMode = usePref('hideNoteMode');

  // Wake-lock state. wakeHeldRef mirrors what we last told expo-keep-awake so
  // the poll is a no-op in the steady state instead of re-issuing a native call
  // every 10s. lastSendsRef is the previous inputSends reading; a change in it
  // is what "activity" means here.
  const lastActivityRef = useRef(Date.now());
  const lastSendsRef = useRef(0);
  const wakeHeldRef = useRef(false);

  const noteActivity = useCallback(() => {
    lastActivityRef.current = Date.now();
  }, []);

  /** Acquire/release the lock, but only on an actual edge. */
  const applyWakeLock = useCallback((hold: boolean) => {
    if (Platform.OS === 'web') return;
    if (hold === wakeHeldRef.current) return;
    wakeHeldRef.current = hold;
    if (hold) activateKeepAwakeAsync(KEEP_AWAKE_TAG).catch(() => {});
    else deactivateKeepAwake(KEEP_AWAKE_TAG).catch(() => {});
  }, []);

  /** Ask the shared (tested) predicate what the lock should be, then apply it. */
  const evaluateWakeLock = useCallback(() => {
    applyWakeLock(
      shouldHoldWakeLock({
        enabled: getKeepAwakeEnabled(),
        timeoutMin: getKeepAwakeTimeoutMin(),
        focused: focusedRef.current,
        msSinceActivity: Date.now() - lastActivityRef.current,
      }),
    );
  }, [applyWakeLock]);

  // Manage the connection off the screen's mount lifecycle (reliable on web
  // and native) rather than useFocusEffect, whose callback-body timing is
  // unreliable on web. This screen mounts lazily on first visit to the Pad tab
  // and then stays mounted; connect() is idempotent, and an idle WS emits
  // nothing until a control is touched, so holding it open is harmless. Blur
  // releases everything (so inputs never leak to the box while you're on
  // another tab); focus and AppState-active re-open.
  useEffect(() => {
    if (!ready) return undefined;

    client.onStatus((s, d) => {
      setStatus(s);
      setDev(d);
      if (s !== 'waiting') setCanForce(false);
    });

    client.onInputBlocked((blocked, msg) => {
      setInputBlocked(blocked ? (msg ?? 'Input paused — unlock the box.') : null);
    });

    client.onControlRequest((name) => setControlReq(name));

    // Box raised its keyboard -> raise ours, unless the user turned it off.
    // Read through the ref so flipping the pref takes effect without
    // re-subscribing (and without tearing down the socket).
    client.onOsk(() => {
      if (autoKeyboardRef.current) setOskSignal((n) => n + 1);
    });

    const connect = () => {
      focusedRef.current = true;
      setPadFocused(true);
      client.connect(settingsRef.current, {
        handoffAsk: askToSwitchRef.current,
        deviceName: DEVICE_LABEL,
        noPad: keyboardModeRef.current,
      });
      // Arriving on the Pad IS activity: start the inactivity clock now, so a
      // stale timestamp from a previous visit can't release the lock instantly.
      noteActivity();
      evaluateWakeLock();
    };
    const disconnect = () => {
      onAirTouch(false);
      focusedRef.current = false;
      // Chrome comes back the moment the Pad loses focus — see immersiveLive.
      setPadFocused(false);
      client.close();
      // evaluateWakeLock would also release (focused=false), but call it
      // directly: leaving the Pad must never depend on the poll running.
      applyWakeLock(false);
    };

    const offFocus = navigation.addListener('focus', connect);
    const offBlur = navigation.addListener('blur', disconnect);
    const appSub = AppState.addEventListener('change', (state) => {
      if (state === 'active' && navigation.isFocused()) {
        connect();
        // connect() refreshes settings and rebuilds a null/closed socket, but a
        // socket left OPEN-but-half-dead (a backgrounded suspend or Wi-Fi blip)
        // still looks connected to it. ensureLive() forces a reconnect for that
        // case, so foregrounding always restores input instead of needing a
        // force-quit — the exact "green pill, dead mouse" the field hit.
        client.ensureLive();
      } else disconnect();
    });

    // Changing host or foregrounding another tab must never claim a pad slot.
    if (navigation.isFocused() && AppState.currentState === 'active') connect();

    return () => {
      offFocus();
      offBlur();
      appSub.remove();
      disconnect();
      client.onStatus(null);
      client.onInputBlocked(null);
      client.onControlRequest(null);
      client.onOsk(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- connection
    // identity only; settingsRef carries the rest without re-running.
  }, [client, ready, settings.host, settings.port, settings.token, navigation]);

  // Drive the wake lock, and run the inactivity timer that releases it.
  //
  // Re-runs when either pref loads or changes. Both load asynchronously, so on
  // a cold start straight onto the Pad the first connect() can read the
  // defaults before the user's stored values resolve; this corrects the lock
  // once the real values arrive (and on every later change).
  useEffect(() => {
    if (Platform.OS === 'web') return undefined;
    // Changing the pref is itself an interaction — don't let a countdown that
    // started before the user opened Settings expire the moment they return.
    noteActivity();
    lastSendsRef.current = getWsTrace().inputSends;
    evaluateWakeLock();
    // "Always" needs no timer, and neither does a disabled pref: in both cases
    // the answer can only change when a pref does, which re-runs this effect.
    if (!keepAwakeOn || keepAwakeTimeout <= 0) return undefined;
    const id = setInterval(() => {
      const sends = getWsTrace().inputSends;
      if (sends !== lastSendsRef.current) {
        lastSendsRef.current = sends;
        noteActivity();
      }
      evaluateWakeLock();
    }, WAKE_POLL_MS);
    return () => clearInterval(id);
  }, [keepAwakeOn, keepAwakeTimeout, noteActivity, evaluateWakeLock, applyWakeLock]);

  // Toggling keyboard mode has to RE-HANDSHAKE: whether the agent creates a
  // virtual pad is decided once, from the connect URL. Without this, turning the
  // mode on would leave the already-created pad alive until the next reconnect,
  // and the box would keep reporting a controller the app claims it did not make.
  // connect() itself notices the changed flag and tears the socket down; this
  // effect only has to call it.
  useEffect(() => {
    if (!ready) return;
    const st = client.getStatus();
    if (st !== 'connected' && st !== 'connecting') return;
    client.connect(settingsRef.current, {
      handoffAsk: askToSwitchRef.current,
      deviceName: DEVICE_LABEL,
      noPad: noPadSession,
    });
  }, [client, ready, noPadSession]);

  // A freshly-learned lastIp should reach the client's stored conn so future
  // reconnects can use it. connect() with an unchanged host/port/token just
  // refreshes the stored conn: it never drops a live socket.
  useEffect(() => {
    if (!ready || !settings.lastIp) return;
    if (client.getStatus() === 'connected' || client.getStatus() === 'connecting') {
      client.connect(settingsRef.current);
    }
  }, [client, ready, settings.lastIp]);

  // Waiting with no answer for 20s -> allow forcing control (the holder walked
  // away or its app is backgrounded). Reset whenever we leave the waiting state.
  useEffect(() => {
    if (status !== 'waiting') return undefined;
    const t = setTimeout(() => setCanForce(true), 20_000);
    return () => clearTimeout(t);
  }, [status]);

  // Poll the client's liveness while it believes it's connected: a socket can be
  // OPEN yet silently dropping frames, so the pill must not just trust the
  // latched 'connected'. One check per second is plenty against a 5s ping. Off
  // whenever we're not connected (the status itself already tells the truth then).
  useEffect(() => {
    if (status !== 'connected') {
      setStale(false);
      return;
    }
    setStale(client.isStale());
    const id = setInterval(() => setStale(client.isStale()), 1000);
    return () => clearInterval(id);
  }, [status, client]);

  // The status pill's tap does the right thing per state: request/force control
  // during a handoff, reconnect a stale socket, otherwise reconnect.
  const retry = useCallback(() => {
    haptic();
    if (status === 'released') {
      client.requestControl();
    } else if (status === 'waiting') {
      if (canForce) client.forceControl();
      else client.requestControl();
    } else if (status !== 'connected') {
      client.connect(settings, {
        handoffAsk: askToSwitch,
        deviceName: DEVICE_LABEL,
        noPad: noPadSession,
      });
    } else if (stale) {
      // Connected on paper but the socket has gone silent. hardReset() rather
      // than reconnect(): a plain socket rebuild demonstrably does NOT revive a
      // dead cursor in the field, while switching boxes and back does — and the
      // difference is the released buttons + cleared address-fallback that only
      // the switch path performs. See GamepadClient.hardReset.
      client.hardReset();
    }
  }, [client, settings, status, stale, canForce, askToSwitch, noPadSession]);

  const btn = useCallback(
    (k: ButtonKey) => ({
      onDown: () => client.sendButton(k, 1),
      onUp: () => client.sendButton(k, 0),
    }),
    [client],
  );

  // ⋯ Quick Access Menu. Steam opens the QAM on an Xbox pad via a Guide + A
  // chord (Guide alone is the Steam menu); the client presses both and
  // auto-releases, so one tap opens the ⋯ panel where Decky / plugins live.
  const qam = useCallback(() => client.qamChord(), [client]);

  // Windows desktop shortcuts (Start / Alt+Tab / Lock / Task Manager). Only a
  // ViGEm (Windows) box maps these; the row that uses them is gated on that.
  const isWindows = dev === 'ViGEm X360 pad' || isWindowsAgent(activeBox?.version);
  // The large-pointer lease is Linux-only. Windows still supports pointing.
  const requestCursor = isWindows ? undefined : (enabled: boolean, lease: string, size: number) =>
    api.airMouseCursor(settings, enabled, lease, size);
  const sys = useCallback(
    (name: SystemChord) => () => client.sendSystemChord(name),
    [client],
  );

  // SteamOS/Bazzite Plasma-desktop nav (Start menu / Overview / Esc). Session-
  // aware: caps.desktop flips with each Game Mode <-> desktop switch, so poll
  // status here like RemoteView does rather than trusting the persisted caps.
  const deskPoll = usePoll<Status>(() => api.status(settings), 8000, !basic, hostKey(settings));
  // Steam settings shortcuts (agent >= 2.9.31). api.steamMenus is already
  // capability-gated, so an older box resolves null and the mode disappears.
  // Slow poll: this list is static for the life of a Steam install.
  const menusPoll = usePoll<SteamMenus | null>(
    () => api.steamMenus(settings),
    60000,
    !basic,
    hostKey(settings),
  );
  // Is the Couchside Player on screen? A swipe has to send ARROW KEYS when it
  // is, not a virtual gamepad: the player is a browser, and browsers ignore the
  // Gamepad API entirely — measured, the hub's focus ring never moved for a
  // d-pad and moved correctly for keys. api.player is capability-gated, so a box
  // without the player resolves null and costs nothing. usePoll pauses while the
  // screen is unfocused, so this does not run alongside the Watch panel's own.
  const playerPoll = usePoll<PlayerState | null>(
    () => api.player(settings),
    10000,
    !basic,
    hostKey(settings),
  );
  const playerRunning = playerPoll.data?.running === true;
  // Read through a ref inside the step callback: a swipe gesture holds one
  // closure for its whole life, and a stale `false` there would send d-pad
  // frames into a browser that ignores them.
  const playerRunningRef = useRef(playerRunning);
  playerRunningRef.current = playerRunning;

  // Publish the running game's appid so the controller surfaces can dress for
  // it (lib/gameTheme.ts). A store rather than a prop because the immersive
  // pad renders from a different subtree; setRunningAppid is idempotent, so
  // driving it from render on every poll tick is free. Cleared on unmount so a
  // theme never outlives the screen that knew a game was running.
  // Focus-gated exactly like setImmersive above: this screen stays mounted after
  // its first visit, so without the gate the store would hold a stale appid
  // while the user is on another tab. Harmless today (only the immersive pad
  // reads it, and that is not rendered off-tab) but the two stores must not
  // drift — a future reader of the running game elsewhere would inherit the bug.
  const runningAppid = gamingPoll.data?.game?.appid ?? null;
  useEffect(() => {
    setRunningAppid(padFocused ? runningAppid : null);
  }, [runningAppid, padFocused]);
  useEffect(() => () => setRunningAppid(null), []);

  const steamMenus = menusPoll.data?.menus ?? [];
  const hasSteamMenus = steamMenus.length > 0;
  // Declared BEFORE `modes` because the Steam segment depends on it.
  const hasDesktop = deskPoll.data?.caps?.desktop === true;
  // These shortcuts are steam:// deep links that Steam only acts on in GAME
  // MODE; on the Plasma desktop they do nothing useful. desktop_available() is
  // recomputed per /api/status request precisely because it flips on every
  // session switch, so this tracks a live Couch Mode handoff rather than
  // whatever session the agent booted in.
  //
  // `=== true` matters: only HIDE when we positively know it is the desktop.
  // Before the first poll lands, and on a box that isn't SteamOS-like, the flag
  // is false and the segment stays -- "never hide a tab on a guess", the same
  // rule the tab layout uses for caps-gated tabs.
  const inGameMode = !hasDesktop;
  // The segments this box actually has. Mode cycling walks THIS list, not
  // MODES, so a swipe can never land on a segment that isn't rendered.
  const modes = useMemo(
    () => MODES.filter(
      (m) => (m.key !== 'menus' || (hasSteamMenus && inGameMode))
        && (m.key !== 'gamepad' || !keyboardMode)
        // MOVE appears only while a game is running (and needs the virtual
        // pad, so keyboard mode hides it like the gamepad). A box already
        // PERSISTED on 'move' keeps working if the game quits — yanking the
        // surface out from under someone on a poll flap would be worse than
        // an idle stick — but the segment hides, so EXIT is the way back.
        && (m.key !== 'move' || bg3MovePreset || (runningGame && !keyboardMode) || mode === 'move')
        // NOTE is a local scratchpad, available on any box; the pref hides the
        // segment. A box already PERSISTED on 'note' keeps it so EXIT still works.
        && (m.key !== 'note' || !hideNoteMode || mode === 'note'),
    ),
    [hasSteamMenus, inGameMode, keyboardMode, runningGame, mode, hideNoteMode, bg3MovePreset],
  );
  const desk = useCallback(
    (name: DesktopKey | 'esc') => () =>
      name === 'esc' ? client.sendKey('esc') : client.sendDesktopKey(name),
    [client],
  );

  // Pad-layout prefs: every optional row/view can be hidden in Setup.
  const showMouseRow = usePref('padMouseRow');
  const showSteamRow = usePref('padSteamRow');
  const showDesktopNav = usePref('padDesktopNav');
  const showWinShortcuts = usePref('padWinShortcuts');
  const showKeyboardBar = usePref('padKeyboardBar');
  const combosHold = usePref('padCombosHold');
  const trackpadLarge = usePref('padTrackpadLarge');
  const padLargeToggle = usePref('padLargeToggle');
  // Large-pad mode applies to the two big drag surfaces (trackpad + swipe): it
  // collapses the pill + mode tabs + button/keyboard rows so the surface fills
  // the pane. A floating chip restores the chrome. Not meaningful for the
  // menus/remote/gamepad modes, which have no full-pane drag surface.
  // 'tvnav' is not a tab — it is SWIPE with the steps rerouted to the pointer,
  // toggled by a chip on the surface. So the segmented control (and the
  // large-pad rule) treat it AS swipe; only the step handler differs.
  const tabMode: PadMode = mode === 'tvnav' ? 'swipe' : mode;
  // Gated on the opt-in: a box persisted on 'tvnav' while the pref is off
  // falls back to plain swipe rather than being stuck in a mode whose
  // toggle is no longer rendered.
  const tvNav = mode === 'tvnav' && tvNavEnabled;
  const largePad =
    !basic && trackpadLarge && (mode === 'trackpad' || mode === 'swipe' || tvNav);
  const [rotationTipHeight, setRotationTipHeight] = useState(0);
  const portraitMeasureKey = `${width}:${height}:${fontScale}:${insets.top}:${insets.right}:${insets.bottom}:${insets.left}`;
  const [portraitClusterRoom, setPortraitClusterRoom] = useState({ key: '', room: 0 });
  const rotationTipCandidate = shouldShowRotationTip({
    ready: prefsReady && ready, learned: tipLearned, focused: padFocused,
    mode, landscape, available: controllerAvailable, connected: status === 'connected',
    blocked: stale || inputBlocked != null || controlReq != null || diagOpen || combosOpen,
    tourVisible: guidanceBusy, selectorVisible: !largePad,
  });
  const rotationTipVisible = rotationTipCandidate && portraitClusterRoom.key === portraitMeasureKey
    && rotationTipFits(portraitClusterRoom.room, rotationTipHeight);
  useEffect(() => {
    onRotationTipVisibility(rotationTipVisible);
    return () => onRotationTipVisibility(false);
  }, [rotationTipVisible, onRotationTipVisibility]);
  // Auto-raise the phone keyboard when the box raises its own. The counter is
  // what KeyboardBar watches; the ref lets the (memoised) socket callback read
  // the current pref without re-subscribing.
  const autoKeyboard = usePref('autoKeyboard');
  const autoKeyboardRef = useRef(autoKeyboard);
  autoKeyboardRef.current = autoKeyboard;
  const [oskSignal, setOskSignal] = useState(0);

  const trig = useCallback(
    (k: TriggerKey) => ({
      onDown: () => client.sendTrigger(k, 255),
      onUp: () => client.sendTrigger(k, 0),
    }),
    [client],
  );

  const stickMove = useCallback(
    (k: StickKey) => (x: number, y: number) => client.sendStick(k, x, y),
    [client],
  );
  const stickRelease = useCallback(
    (k: StickKey) => () => client.sendStick(k, 0, 0),
    [client],
  );

  const surfaceInputs = useMemo(() => ({
    btn: (k: ButtonKey) => ({
      onDown: inputGate.wrap(surfaceToken, btn(k).onDown),
      onUp: inputGate.wrap(surfaceToken, btn(k).onUp),
    }),
    trig: (k: TriggerKey) => ({
      onDown: inputGate.wrap(surfaceToken, trig(k).onDown),
      onUp: inputGate.wrap(surfaceToken, trig(k).onUp),
    }),
    stickMove: (k: StickKey) => inputGate.wrap(surfaceToken, stickMove(k)),
    stickRelease: (k: StickKey) => inputGate.wrap(surfaceToken, stickRelease(k)),
    qam: inputGate.wrap(surfaceToken, qam),
  }), [inputGate, surfaceToken, btn, trig, stickMove, stickRelease, qam]);

  const setMode = useCallback(
    (m: PadMode) => {
      if (m !== mode) {
        haptic();
        setLocalMode(m); // keeps the toggle live with no box paired
        update({ padMode: m }).catch(() => {});
      }
    },
    [mode, update],
  );

  /** ✕ in MOVE: back to whatever mode the panel was on before. Unlike the
      gamepad there is no rotate-out — MOVE is immersive in both orientations
      — so the button is the exit, not a fallback. */
  const exitMove = useCallback(() => {
    setPadLock(false);
    // `exited` is the GAMEPAD's flag and is cleared only by observing portrait
    // — which never happens where the forced-portrait lock is a no-op (iPad,
    // Android freeform). Leaving it set would make a return to 'gamepad' land
    // on the non-immersive portrait layout instead of the controller, from a
    // button labelled "switch to the full controller". Clear it on every exit
    // out of MOVE, which is the only path that can carry a stale one.
    setExited(false);
    setMode(preMoveRef.current === 'move' ? 'swipe' : preMoveRef.current);
  }, [setMode]);

  // Horizontal swipe on the keyboard bar cycles PAD -> SWIPE -> TRACK -> REMOTE
  // (wrapping), matching the segmented control's order.
  const cycleMode = useCallback(
    (dir: 1 | -1) => {
      const i = modes.findIndex((m) => m.key === tabMode);
      const from = i < 0 ? 0 : i;
      setMode(modes[(from + dir + modes.length) % modes.length].key);
    },
    [tabMode, setMode, modes],
  );

  // Bounce off a mode this box can't serve -- the persisted padMode may say
  // 'menus' from another box, or the capability may have gone away.
  //
  // Gate on `loading`, NOT on `data !== undefined`: usePoll initialises data to
  // NULL, so an undefined-check is true on the very first render and bounced
  // straight off 'menus' before the fetch had a chance to land. A box whose
  // saved mode IS 'menus' then never opened on it. `loading` is documented as
  // "true while the very first request is in flight", which is exactly the
  // "don't judge yet" signal this needs.
  useEffect(() => {
    if (mode !== 'menus') return;
    // Fling the box to the desktop while sitting on this tab and it must let go
    // immediately -- that is a live session switch, not a stale capability.
    if (!inGameMode) {
      setMode('remote');
      return;
    }
    // Bounce only on a real NEGATIVE ANSWER, never on a failed fetch. usePoll
    // leaves data null + loading false after a FAILED first fetch exactly as it
    // does after a success with no menus, so the old `!loading && !hasSteamMenus`
    // read a box that was merely ASLEEP at launch as "no Steam" and persisted
    // padMode 'remote' over the user's saved STEAM mode. `dataKey` is set (to
    // this box) only by a successful fetch and `error` is null only when the
    // latest tick succeeded, so this fires solely on a genuine answer (menus
    // present, or null/empty = box truly has no Steam). A transient failure
    // holds the mode; usePoll's ~2s retry re-answers when the box wakes.
    const answered =
      menusPoll.dataKey === hostKey(settings) && menusPoll.error == null;
    if (answered && !hasSteamMenus) setMode('remote');
  }, [mode, hasSteamMenus, inGameMode, menusPoll.dataKey, menusPoll.error, setMode, settings]);

  // Swipe mode drives the d-pad as an EXPLICIT hold, not a fire-and-forget
  // pulse.
  //
  // Why this is a state machine and not `press; setTimeout(release, 50)`:
  // the agent's d-pad is a LATCHED ABSOLUTE AXIS (ABS_HAT0X/Y), not an
  // edge-triggered key — see DPAD_MAP in agent/couchsided.py. Nothing on either
  // side ever re-zeroes it: there is no stuck-button watchdog, and the 12s idle
  // reap cannot fire while the app is pinging every 5s. So exactly ONE missing
  // `v:0` pins the axis and Steam auto-repeats it forever, which is the "swipe
  // sticks and keeps going that direction" bug.
  //
  // The old emitter lost that release in two ways. (1) Steps are DISTANCE-gated
  // but the release was TIME-gated at a fixed 50ms, so any finger faster than
  // ~1 px/ms re-pressed before the release fired — the hat was already held
  // continuously for the whole gesture, which is why the feature appeared to
  // work at all. (2) Every outstanding release lived in a setTimeout, so a
  // stalled JS thread simply never sent it. Measured on a real iPhone: the
  // session was reaped after ~12s of silence, meaning the app missed two
  // consecutive 5s pings — the same stall that swallowed the release.
  //
  // Now: assert once, re-arm while stepping, and ALWAYS release on gesture end
  // (see SwipeSurface's onPanResponderRelease/Terminate). Switching axis
  // releases the previous key first, because a stale axis is exactly what a
  // perpendicular swipe cannot clear.
  const dpadHeld = useRef<{ key: DpadKey | null; timer: ReturnType<typeof setTimeout> | null }>({
    key: null,
    timer: null,
  });
  // Let go of whatever the d-pad is holding, if anything.
  const releaseHeldDpad = useCallback(() => {
    const h = dpadHeld.current;
    if (h.timer) {
      clearTimeout(h.timer);
      h.timer = null;
    }
    if (h.key) {
      client.sendButton(h.key, 0);
      h.key = null;
    }
  }, [client]);
  // DELIBERATELY not gated on the key-vs-gamepad choice any more. That choice
  // can now flip MID-GESTURE — the player starting turns a swipe into arrow
  // keys — and the old `if (keyboardMode) return` would strand a direction that
  // was latched a moment earlier under the other choice. That is exactly this
  // surface's stuck-direction failure, so the release is now unconditional:
  // with nothing held it is a no-op, which costs nothing.
  const dpadRelease = useCallback(() => {
    releaseHeldDpad();
  }, [releaseHeldDpad]);
  const dpadStep = useCallback(
    (k: DpadKey) => {
      // Keyboard mode: one arrow-key TAP per step. Steam moves one row per tap,
      // so there is nothing to latch and nothing to release -- which also
      // removes this surface's whole class of stuck-direction bugs.
      // Arrow keys when the target is the PLAYER, whatever the preference says:
      // it is a browser, and browsers ignore the Gamepad API, so a d-pad moves
      // nothing there. The preference still forces keys for Steam.
      if (keyboardMode || playerRunningRef.current) {
        // If the choice flipped while a direction was latched, let go first —
        // otherwise the pad keeps holding it for the rest of the session.
        releaseHeldDpad();
        client.sendKey(SWIPE_KEY[k]);
        return;
      }
      const h = dpadHeld.current;
      if (h.timer) clearTimeout(h.timer);
      if (h.key !== k) {
        // Release the old direction before asserting the new one, so a
        // direction change can never leave the previous axis latched.
        if (h.key) client.sendButton(h.key, 0);
        client.sendButton(k, 1);
        h.key = k;
      }
      // Safety net only: the authoritative release is the gesture-end handler.
      // Kept so a terminated gesture that somehow skips both handlers still
      // lets go, rather than latching for good.
      h.timer = setTimeout(() => {
        h.timer = null;
        if (h.key) {
          client.sendButton(h.key, 0);
          h.key = null;
        }
      }, 250);
    },
    [client, keyboardMode, releaseHeldDpad],
  );
  // Steam global search. Three steps, and the ORDER matters:
  //   1. anchor the Steam UI to a known screen -- MEASURED, the identical key
  //      walk from the wrong screen opens Steam's sidebar menu instead;
  //   2. walk focus to the search field with arrows;
  //   3. raise this phone's keyboard. Step 3 cannot wait for the box's
  //      {"t":"osk"} push: Steam takes these keys directly and never opens its
  //      own on-screen keyboard on this path.
  // searchOpen is what makes the HIDE button safe to wire to Esc -- see below.
  const searchOpen = useRef(false);
  // Gated on the box actually having Steam (the same signal that decides
  // whether the STEAM tab exists) AND on being connected, so the button never
  // appears where it cannot work.
  //
  // An agent older than 2.9.42 has no /api/steam/goto; the Pad screen carries no
  // agent_version, so the button learns from its own first attempt. But it hides
  // ONLY on an EXACT 404 — the route genuinely missing, i.e. the agent cannot
  // anchor the Steam UI and the arrow walk would land on the sidebar. Any other
  // failure (4s timeout, 401, 5xx, box asleep) is TRANSIENT: steamGoto now
  // throws instead of resolving false, so one dropped tap aborts quietly and
  // leaves the button for the next try. It used to resolve false on every error
  // and get read as "unsupported", which hid Search for the whole app session
  // on every box after a single failed tap. One dead tap, not a dead control.
  const [searchUnsupported, setSearchUnsupported] = useState(false);
  const canSearch =
    hasSteamMenus && inGameMode && status === 'connected' && !searchUnsupported;
  const steamSearch = useCallback(() => {
    haptic();
    void (async () => {
      try {
        const anchored = await api.steamGoto(settings, 'home');
        // A 200 with ok:false means the agent could not anchor right now — abort
        // this tap, but do NOT brand the feature unsupported (it exists).
        if (!anchored) return;
        // Let Steam settle on the anchored screen before walking focus.
        await new Promise((r) => setTimeout(r, STEAM_ANCHOR_SETTLE_MS));
        await client.focusSteamSearch();
        searchOpen.current = true;
        setOskSignal((n) => n + 1);   // raise the phone keyboard
      } catch (e) {
        // EXACTLY 404 = route missing = agent too old: hide for the session
        // (degrade closed). Every other error is transient — keep the button.
        if (e instanceof ApiError && e.status === 404) setSearchUnsupported(true);
      }
    })();
  }, [client, settings]);

  // Only send Esc if WE opened the search. Esc on Steam is back-navigation, not
  // "dismiss keyboard" -- measured walking Store -> Settings -> Library -- so
  // firing it on every keyboard dismissal would move the user somewhere, or
  // open a pause menu inside a game.
  const closeSteamSearch = useCallback(
    (typed: boolean) => {
      if (!searchOpen.current) return;
      searchOpen.current = false;
      // If a query was actually entered, LEAVE the search up. Closing it would
      // discard the results the search was for -- you put the keyboard away to
      // look at what you found, not to throw it away. An empty field means
      // nothing is lost, so tidy up after the accidental open.
      if (typed) return;
      client.sendKey('esc');
    },
    [client],
  );

  // ---- TV mode: swipe steps drive the POINTER, tap clicks ----
  // Reuses SwipeSurface verbatim (same discrete stepping, same haptic
  // rate-limit, same gesture-termination safety) and only changes what a step
  // SENDS. Nothing is held between steps, so unlike the d-pad path there is no
  // latched axis to release — onStepEnd is a no-op by design, not by omission.
  const tvStep = useCallback(
    (k: DpadKey) => {
      const { dx, dy } = tvStepDelta(k, getPref('tvStepPx'));
      client.sendMouseMove(dx, dy);
    },
    [client],
  );
  const tvClick = useCallback(() => {
    haptic();
    // Same press/release shape the trackpad tap uses: the 40ms gap is what
    // makes the click register — a same-tick down+up was not reliably seen.
    client.sendMouseButton('l', 1);
    setTimeout(() => client.sendMouseButton('l', 0), 40);
  }, [client]);

  const selectTap = useCallback(() => {
    haptic();
    if (keyboardMode) {
      client.sendKey('enter');
      return;
    }
    client.sendButton('a', 1);
    setTimeout(() => client.sendButton('a', 0), 50);
  }, [client, keyboardMode]);

  // Trackpad handlers (protocol v2 mouse).
  // Drags emit a subtle "texture" tick per TP_HAPTIC_PX of pointer travel,
  // like detents under the finger, so moving the mouse feels alive without
  // buzzing continuously. Scroll ticks once per wheel notch.
  const tpHapticAcc = useRef(0);
  const tpMove = useCallback(
    (dx: number, dy: number) => {
      client.sendMouseMove(dx, dy);
      tpHapticAcc.current += Math.hypot(dx, dy);
      if (tpHapticAcc.current >= TP_HAPTIC_PX) {
        tpHapticAcc.current = 0;
        haptic();
      }
    },
    [client],
  );
  const tpLeft = useCallback(() => {
    haptic();
    client.sendMouseButton('l', 1);
    setTimeout(() => client.sendMouseButton('l', 0), 40);
  }, [client]);
  const tpRight = useCallback(() => {
    haptic();
    client.sendMouseButton('r', 1);
    setTimeout(() => client.sendMouseButton('r', 0), 40);
  }, [client]);
  const tpScroll = useCallback(
    (notches: number) => {
      if (notches !== 0) haptic();
      client.sendWheel(notches);
    },
    [client],
  );
  // Double-tap-drag marquee: hold the left button down for the whole drag so a
  // file manager rubber-bands a multi-item selection.
  const tpDragStart = useCallback(() => {
    haptic();
    client.sendMouseButton('l', 1);
  }, [client]);
  const tpDragEnd = useCallback(() => {
    client.sendMouseButton('l', 0);
  }, [client]);

  // Keyboard handlers (protocol v2 keyboard).
  const kbText = useCallback((s: string) => client.sendText(s), [client]);
  const kbBackspace = useCallback(() => client.sendKey('backspace'), [client]);
  const kbEnter = useCallback(() => client.sendKey('enter'), [client]);

  const keyboardBar = basic || showKeyboardBar ? (
    // Anchored for the feature tour: swiping this bar cycles the pad mode, which
    // is the thumb-reachable way to do what the selector at the very top of the
    // screen does. Nobody discovers it on their own. The anchor is on the bar
    // itself so the step disappears along with it when padKeyboardBar is off.
    <TourAnchor id="pad.keybar">
      <KeyboardBar
        onText={kbText}
        onBackspace={kbBackspace}
        onEnter={kbEnter}
        onSwipeMode={basic ? undefined : cycleMode}
        autoOpenSignal={oskSignal}
        onSearch={!basic && canSearch ? steamSearch : undefined}
        onDismiss={closeSteamSearch}
        onHoldForCombos={!basic && combosHold ? () => setCombosOpen(true) : undefined}
      />
    </TourAnchor>
  ) : null;

  // One corner chip toggles large mode in a single tap, shared by the trackpad
  // and swipe surfaces. In large mode it ALWAYS shows (the CONTRACT/exit
  // affordance — the pill + tabs are hidden, so it is the only way back); in
  // normal mode it shows the EXPAND affordance only when padLargeToggle is on.
  // Rendered INSIDE each surface's wrapper (styles.tpWrap) so it sits on the
  // pad's own corner in both modes rather than over the header.
  const padToggleChip =
    trackpadLarge || padLargeToggle ? (
      <Pressable
        onPress={() => {
          setPref('padTrackpadLarge', !trackpadLarge);
          hapticSelection();
        }}
        // The SECOND door to the diagnostics panel, and in large-pad mode the
        // only one: the header pill that carries the other long-press is inside
        // `{!largePad && ...}`, so enlarging the pad -- the natural thing to do
        // for trackpad use, and therefore the state you are in when the cursor
        // dies -- removed every way to read the counters. Shrinking the pad to
        // reach the pill is not an acceptable workaround: it is one more
        // interaction with the touch layer whose state is the thing under
        // investigation.
        onLongPress={() => {
          hapticLight();
          setDiagOpen(true);
        }}
        delayLongPress={700}
        style={styles.tpToggleChip}
        hitSlop={12}
        accessibilityLabel={trackpadLarge ? 'Exit large pad' : 'Enlarge pad'}>
        <Ionicons
          name={trackpadLarge ? 'contract-outline' : 'expand-outline'}
          size={16}
          color={t.text}
        />
      </Pressable>
    ) : null;

  // An ON/OFF toggle for TV navigation, top-LEFT so it never collides with the
  // expand chip on the right.
  //
  // It reads "TV" in BOTH states — lit when on, dim when off — and never names
  // the other mode. An earlier version labelled the off state "STEAM", which
  // read as though the STEAM tab had been demoted into a chip. The tab is a
  // destination; this is a modifier on the swipe you are already using.
  //
  // Deliberately not a tab: TV is a property of the swipe (what a step SENDS —
  // arrow keys for Steam's own UI, pointer jumps for browser streaming apps),
  // not a separate input device, and the mode row was already full at phone
  // width once the STEAM tab appears.
  const tvToggleChip = !tvNavEnabled ? null : (
    <Pressable
      onPress={() => {
        setMode(tvNav ? 'swipe' : 'tvnav');
      }}
      style={[styles.tvToggleChip, tvNav && styles.tvToggleChipOn]}
      hitSlop={12}
      accessibilityRole="switch"
      accessibilityState={{ checked: tvNav }}
      accessibilityLabel="TV navigation"
      accessibilityHint={
        tvNav
          ? 'On. Swipe moves the pointer, for streaming apps. Tap to send arrow keys instead.'
          : 'Off. Swipe sends arrow keys, for Steam. Tap to move the pointer instead.'
      }>
      <Ionicons
        name={tvNav ? 'tv' : 'tv-outline'}
        size={15}
        color={tvNav ? t.blue : t.textFaint}
      />
      <Text style={[styles.tvToggleText, tvNav && styles.tvToggleTextOn]}>TV</Text>
    </Pressable>
  );

  // ---------- Immersive: the controller, and nothing else ----------
  //
  // Returned BEFORE `styles.screen`. That is deliberate and load-bearing: that
  // style carries `paddingHorizontal: 12` and `paddingBottom: max(insets.bottom,
  // 10)`, and padLayout has ALREADY subtracted the insets. Rendering the
  // controller inside it would count the safe area twice and pull every control
  // 12dp inboard — the same double-count that helped clip the old layout.
  //
  // NOT a separate expo-router route, which is what every reference for this
  // problem recommends. A route change unmounts PadScreen, tears down the
  // gamepad WebSocket and makes the agent destroy and recreate its uinput
  // device on EVERY rotation — the exact lifecycle churn this project's worst
  // bugs live in (KI-053). Same component, chrome suppressed by state; the
  // socket never notices the phone turned.
  if (laptopLive) {
    // Trackpad + mini-QWERTY over the Pad's existing gamepad-WS client (no new
    // socket — the KI-053 rule). ✕ / rotate-back exits via the same `exited`
    // latch the gamepad landscape uses.
    return (
      <>
        <StatusBar hidden />
        <LandscapeLaptop
          client={client}
          tp={{
            flingAllowed: pointerAvailable && !controlReq && !diagOpen && !combosOpen,
            onMove: tpMove,
            onLeftClick: tpLeft,
            onRightClick: tpRight,
            onScroll: tpScroll,
            onDragStart: tpDragStart,
            onDragEnd: tpDragEnd,
          }}
          hasDesktop={hasDesktop}
          onExit={exitLandscape}
        />
        {controlReq != null && (
          <View style={[styles.handoffOverlay,{top:insets.top,left:insets.left,right:insets.right}]}>
            <Text style={styles.handoffText} numberOfLines={2}>
              {controlReq} wants control
            </Text>
            <View style={styles.handoffBtns}>
              <Pressable
                onPress={() => { haptic(); client.denyControl(); setControlReq(null); }}
                style={({ pressed }) => [styles.handoffBtn, pressed && styles.btnPressed]}>
                <Text style={styles.handoffBtnText}>KEEP</Text>
              </Pressable>
              <Pressable
                onPress={() => { haptic(); client.grantControl(); setControlReq(null); }}
                style={({ pressed }) => [styles.handoffBtn, styles.handoffBtnPass, pressed && styles.btnPressed]}>
                <Text style={[styles.handoffBtnText, styles.handoffBtnPassText]}>PASS</Text>
              </Pressable>
            </View>
          </View>
        )}
      </>
    );
  }
  // Controller layouts opt in separately: normal gameplay must not start a
  // desktop cursor just because Mouse mode defaults to Air ON.
  const airAnchor = immersiveLive && landGeom.ok ? airMousePlacement(landGeom.play,landGeom.nodes.map(n=>n.hit)) : null;
  const controllerAir = !bg3Move && (mode === 'gamepad' || mode === 'move') && !keyboardMode && !remoteOnly ? (
    <AirMouseControls floating allowLandscape defaultOn={false}
      key={hostKey(settings)+':controller'} targetKey={hostKey(settings)+':controller'}
      available={pointerAvailable}
      onMove={(dx,dy,current)=>{if(current())client.sendMouseMove(dx,dy);}}
      onStop={()=>client.cancelMouseMove()}
      onClick={current=>{if(current())tpLeft();}}
      onCursor={requestCursor} />
  ) : null;
  if (immersiveLive) {
    const recovery = status !== 'connected' || stale || inputBlocked != null;
    const ownsElsewhere = status === 'waiting' || status === 'released';
    const recoveryTop = landGeom.ok
      ? Math.max(landGeom.play.y, ...landGeom.nodes.filter(n => n.layer === 9).map(n => n.hit.y + n.hit.h)) + 8 : 16;
    return (
      <>
        <StatusBar hidden />
        {!landGeom.ok ? (
          <LandscapePadTooSmall
            reason={landGeom.reason}
            orientation={landscape ? 'landscape' : 'portrait'}
            onExit={mode === 'move' ? exitMove : exitLandscape}
          />
        ) : bg3Move ? (
          <Bg3MovePad key={`${layoutIdentity}:${status}:${inputBlocked ?? ''}`} layout={landGeom} client={client} targetKey={hostKey(settings)}
            available={padFocused && status==='connected' && !stale && inputBlocked==null}
            locked={padLock} onToggleLock={()=>setPadLock(v=>!v)} onExit={exitMove}/>
        ) : mode === 'move' ? (
          // Movement mode: one big thumb zone driving the LEFT STICK plus a
          // small A/B/NAV/START cluster — the landscape spread or the vertical
          // one-handed table, picked by orientation in landGeom. Same WS
          // session, same protocol keys — the agent cannot tell modes apart.
          <MovePad
            layout={landGeom}
            key={`${layoutIdentity}:${status}:${inputBlocked ?? ''}`}
            {...surfaceInputs}
            locked={padLock}
            onToggleLock={() => setPadLock((v) => !v)}
            onExit={exitMove}
            onVariant={landscape ? () => {
              setExited(false); // same stale-flag reason as exitMove
              setMode('gamepad');
            } : undefined}
          />
        ) : preset.custom ? (
          <CustomPresetPad preset={preset} key={`${layoutIdentity}:${status}:${inputBlocked ?? ''}`} layout={landGeom} {...surfaceInputs}
            locked={padLock} onToggleLock={() => setPadLock(v => !v)} onExit={exitLandscape} onMode={openModePicker} onSettings={openPadSettings} onVariant={() => setMode('move')} />
        ) : isGamePadId(preset.id) ? (
          <CatalogPad presetId={preset.id} background={preset.background} key={`${layoutIdentity}:${status}:${inputBlocked ?? ''}`} layout={landGeom} {...surfaceInputs}
            locked={padLock} onToggleLock={() => setPadLock(v => !v)} onExit={exitLandscape} onMode={openModePicker} onSettings={openPadSettings} />
        ) : preset.id === 'stardew' || preset.id === 'vampire' ? (
          <StardewPad variant={preset.id} background={preset.background} key={`${layoutIdentity}:${status}:${inputBlocked ?? ''}`} layout={landGeom} {...surfaceInputs}
            locked={padLock} onToggleLock={() => setPadLock((v) => !v)} onExit={exitLandscape} onMode={openModePicker} onSettings={openPadSettings} />
        ) : (
          <LandscapePad
            layout={landGeom}
            key={`${layoutIdentity}:${status}:${inputBlocked ?? ''}`}
            {...surfaceInputs}
            locked={padLock}
            onToggleLock={() => setPadLock((v) => !v)}
            onExit={exitLandscape} onMode={openModePicker}
            onSettings={openPadSettings}
            onVariant={() => setMode('move')}
          />
        )}
        {pickerOpen && <Modal transparent animationType="fade" supportedOrientations={['portrait', 'landscape']}
          onRequestClose={() => setPickerOpen(false)}>
          <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: '#0009' }}>
            <View style={{ width: 300, maxHeight: '90%', backgroundColor: t.card, borderRadius: 16, padding: 12 }}>
              <Text style={{ color: t.text, textAlign: 'center', fontWeight: '700', margin: 8 }}>Switch mode</Text>
              <ScrollView bounces={false}>
                {modes.map(m => <Pressable key={m.key} accessibilityRole="button"
                  accessibilityState={{ selected: m.key === tabMode }}
                  style={styles.modeChoice} onPress={() => {
                    setPickerOpen(false);
                    setStayInMode(true);
                    setPadLock(false);
                    setMode(m.key);
                  }}>
                  <Text style={[styles.modeSegText, m.key === tabMode && styles.modeSegTextActive]}>{m.label}</Text>
                </Pressable>)}
                <Pressable accessibilityRole="button" style={styles.modeChoice} onPress={() => {
                  setPickerOpen(false);
                  setStayInMode(false);
                  exitLandscape();
                }}><Text style={styles.modeSegText}>Exit full screen</Text></Pressable>
                <Pressable accessibilityRole="button" style={styles.modeChoice} onPress={() => setPickerOpen(false)}>
                  <Text style={styles.modeSegText}>Cancel</Text>
                </Pressable>
              </ScrollView>
            </View>
          </View>
        </Modal>}
        {landGeom.ok && !recovery && airAnchor && <View pointerEvents="box-none" style={{position:'absolute',left:airAnchor.x,top:airAnchor.y,width:airAnchor.w,height:airAnchor.h,zIndex:20}}>{controllerAir}</View>}
        {landGeom.ok && recovery && (
          <View pointerEvents="box-none" style={{ position: 'absolute', top: recoveryTop,
            left: landGeom.play.x, width: landGeom.play.w,
            height: Math.max(0, landGeom.play.y + landGeom.play.h - recoveryTop), alignItems: 'center', justifyContent: 'center' }}>
            <ScrollView style={{ maxWidth: 360, maxHeight: '100%', flexGrow: 0, flexShrink: 1, backgroundColor: t.card,
              borderWidth: 1, borderColor: t.amber, borderRadius: 12 }} contentContainerStyle={{ padding: 16, gap: 10 }}>
              <Text style={{ color: t.text, fontWeight: '700', textAlign: 'center' }}>
                {ownsElsewhere ? (dev ? `${dev} has control` : 'Another phone has control')
                  : inputBlocked != null && status === 'connected' && !stale ? 'Controller input paused' : 'Controller disconnected'}
              </Text>
              <Text style={{ color: t.textDim, textAlign: 'center' }}>
                {ownsElsewhere ? 'Request control to use this controller.' : inputBlocked != null && status === 'connected' && !stale
                  ? inputBlocked : openModePicker && mode === 'gamepad'
                    ? 'Reconnect to use the pad, or tap MODE to exit full screen.'
                    : 'Reconnect before using the pad. Exit is still available above.'}
              </Text>
              {!(status === 'connected' && !stale && inputBlocked != null) && (
                <Pressable onPress={retry} accessibilityRole="button" style={{ padding: 12, alignItems: 'center' }}>
                  <Text style={{ color: t.blue, fontWeight: '700' }}>{ownsElsewhere
                    ? status === 'waiting' && canForce ? 'TAKE CONTROL' : 'REQUEST CONTROL' : 'RECONNECT'}</Text>
                </Pressable>
              )}
            </ScrollView>
          </View>
        )}
        {/* Handoff survives immersive mode. Another phone asking for control is
            a decision only the person holding this one can make, and ignoring it
            long enough lets the other device force the takeover — so it cannot
            be a piece of chrome that full-screen play hides. */}
        {controlReq != null && (
          <View style={[styles.handoffOverlay,{top:insets.top,left:insets.left,right:insets.right}]}>
            <Text style={styles.handoffText} numberOfLines={2}>
              {controlReq} wants control
            </Text>
            <View style={styles.handoffBtns}>
              <Pressable
                onPress={() => {
                  haptic();
                  client.denyControl();
                  setControlReq(null);
                }}
                style={({ pressed }) => [styles.handoffBtn, pressed && styles.btnPressed]}>
                <Text style={styles.handoffBtnText}>KEEP</Text>
              </Pressable>
              <Pressable
                onPress={() => {
                  haptic();
                  client.grantControl();
                  setControlReq(null);
                }}
                style={({ pressed }) => [
                  styles.handoffBtn,
                  styles.handoffBtnPass,
                  pressed && styles.btnPressed,
                ]}>
                <Text style={[styles.handoffBtnText, styles.handoffBtnPassText]}>PASS</Text>
              </Pressable>
            </View>
          </View>
        )}
      </>
    );
  }

  return (
    <View
      style={[
        styles.screen,
        { paddingTop: 10, paddingBottom: Math.max(insets.bottom, 10) },
      ]}>
      {/* Header: status pill + input-mode toggle (all modes). Hidden in
          large-pad mode; the floating chip below brings it back. */}
      {!largePad && (
        <>
          <View style={styles.statusRow}>
            <Pressable
              onPress={retry}
              // Long-press opens the WS diagnostics. Deliberately hidden behind a
              // long-press on the PILL: the panel has to be reachable WITHOUT
              // leaving the Pad tab, because blurring the tab closes the socket
              // and destroys the stuck state worth reading.
              onLongPress={basic ? undefined : () => {
                hapticLight();
                setDiagOpen(true);
              }}
              delayLongPress={700}
              style={styles.pill}
              hitSlop={{ top: 8, bottom: 8, left: 4, right: 4 }}>
              <View
                style={[
                  styles.pillDot,
                  { backgroundColor: stale ? t.amber : STATUS_COLOR[status] },
                ]}
              />
              <Text style={styles.pillText} numberOfLines={1}>
                {stale
                  ? 'no response · tap to retry'
                  : status === 'waiting' && canForce
                    ? 'no response · tap to take control'
                    : statusLabel(status, dev)}
              </Text>
            </Pressable>
            {showControllers && activeBox?.caps?.controller_menu === true && !isWindows && !usbQa && padFocused &&
              controlReq == null && inputBlocked == null && (
                <ControllerOrder key={pairingKey(activeBox)} box={activeBox}
                  onVisibilityChange={setControllersOpen}
                  onSeen={ts => {
                    void updateBox(activeBox.id, { steamControllerSeen: ts }, pairingKey(activeBox)).catch(() => {});
                  }}
                  onOpen={() => {
                    Keyboard.dismiss();
                    stopCursorFlings();
                    client.cancelMouseMove();
                    onAirTouch(false);
                    releaseHeldDpad();
                    releaseForPadChrome();
                  }} />
              )}
          </View>
          {/* TourAnchor REPLACES the toggle's View and inherits its style, so
              the row is byte-for-byte the same box — see components/TourAnchor.tsx.
              It sits inside the same conditional as before, so large-pad mode
              (which hides the selector) simply leaves the anchor unregistered
              and the tour skips those steps. */}
          {basic ? (
            <Text style={styles.basicTitle}>Touchpad &amp; keyboard</Text>
          ) : (
            <TourAnchor id="pad.modes" style={styles.modeToggle}>
              {modes.map((m) => (
                <Pressable
                  key={m.key}
                  onPress={() => setMode(m.key)}
                  style={[styles.modeSeg, tabMode === m.key && styles.modeSegActive]}>
                  <Text
                    numberOfLines={1}
                    style={[styles.modeSegText, tabMode === m.key && styles.modeSegTextActive]}>
                    {m.label}
                  </Text>
                </Pressable>
              ))}
            </TourAnchor>
          )}
          {rotationTipCandidate && (
            <View style={{ height: rotationTipVisible ? rotationTipHeight : 0 }} pointerEvents={rotationTipVisible ? 'auto' : 'none'}>
              {/* Measure the real text, including font scaling, before spending
                  any of the controller's spare space. Hidden hints cannot take
                  touches or enter the accessibility tree. */}
              <View onLayout={(e) => setRotationTipHeight(Math.ceil(e.nativeEvent.layout.height))}
                accessibilityElementsHidden={!rotationTipVisible}
                importantForAccessibility={rotationTipVisible ? 'auto' : 'no-hide-descendants'}
                aria-hidden={!rotationTipVisible}
                style={{ position: 'absolute', left: 0, right: 0, opacity: rotationTipVisible ? 1 : 0 }}>
                <PadRotationTip onDismiss={() => { void setPref('padRotationTipLearned', true); }} />
              </View>
            </View>
          )}
        </>
      )}

      {inputBlocked != null && status === 'connected' && (
        <View style={styles.inputBlockedBar}>
          <Text style={styles.inputBlockedText} numberOfLines={2}>
            {'⚠  '}
            {inputBlocked}
          </Text>
        </View>
      )}

      {/* Handoff prompt: another phone wants control of this box. */}
      {controlReq != null && (
        <View style={styles.handoffBar}>
          <Text style={styles.handoffText} numberOfLines={2}>
            {controlReq} wants control
          </Text>
          <View style={styles.handoffBtns}>
            <Pressable
              onPress={() => {
                haptic();
                client.denyControl();
                setControlReq(null);
              }}
              style={({ pressed }) => [styles.handoffBtn, pressed && styles.btnPressed]}>
              <Text style={styles.handoffBtnText}>KEEP</Text>
            </Pressable>
            <Pressable
              onPress={() => {
                haptic();
                client.grantControl();
                setControlReq(null);
              }}
              style={({ pressed }) => [
                styles.handoffBtn,
                styles.handoffBtnPass,
                pressed && styles.btnPressed,
              ]}>
              <Text style={[styles.handoffBtnText, styles.handoffBtnPassText]}>PASS</Text>
            </Pressable>
          </View>
        </View>
      )}

      {mode === 'note' ? (
        // A local text scratchpad. Renders in place of the box-driving surfaces;
        // the mode bar above stays visible, so a swipe/tap still exits. `settings`
        // lets it offer a read-only "Paste from box" pull when the box supports it
        // (cap wlclipboard); the note itself stays on-device.
        <NotePad settings={settings} />
      ) : mode === 'menus' ? (
        // MUST scroll: TabScreen's body is a plain View, and this list is ~16
        // chips across five sections -- taller than the pane on a phone. The
        // Actions tab gets scrolling from its own ScrollView; Pad has none, so
        // without this the bottom sections are unreachable.
        <>
          <ScrollView
            style={styles.menusScroll}
            contentContainerStyle={styles.menusContent}
            showsVerticalScrollIndicator={false}>
            <SteamMenusPanel menus={steamMenus} />
          </ScrollView>
          {/* The mode-switch swipe lives on this bar, so a segment that omits it
              is a segment you cannot swipe out of — Steam was the only one, and
              it stranded people until they found the tab row. It sits BELOW the
              ScrollView, so vertical scrolling of the menus and the bar's
              horizontal swipe never contend. */}
          {keyboardBar}
        </>
      ) : mode === 'remote' ? (
        <>
          <RemoteView client={client} settings={settings} onAirMouseActive={setAirMouseActive}
            pointerPaused={controllersOpen} />
          {keyboardBar}
        </>
      ) : mode === 'swipe' || tvNav ? (
        <>
          {/* Apple-TV-remote style: big swipe/tap surface + three big buttons.
              The SAME surface serves both: in TV nav a step moves the pointer
              and a tap clicks; otherwise a step is an arrow key and a tap is
              select. */}
          <View style={styles.tpWrap}>
            <View style={{flex:1}} onTouchStart={() => onAirTouch(true)} onTouchEnd={e => onAirTouch(e.nativeEvent.touches.length > 0)} onTouchCancel={() => onAirTouch(false)}>
            <SwipeSurface
              onStep={tvNav ? tvStep : dpadStep}
              onStepEnd={tvNav ? NOOP : dpadRelease}
              onSelect={tvNav ? tvClick : selectTap}
            />
            </View>
            <AirMouseControls onActiveChange={setAirMouseActive} floating key={hostKey(settings)+':swipe'} targetKey={hostKey(settings)+':swipe'} touchpadActive={airMouseTouch}
              available={pointerAvailable}
              onCursor={requestCursor}
              onStop={()=>client.cancelMouseMove()}
              onMove={(dx,dy,current)=>{if(current() && !airMouseTouchRef.current)client.sendMouseMove(dx,dy);}}
              onClick={current=>{if(current())tpLeft();}} />
            {tvToggleChip}
            {padToggleChip}
          </View>
          {!largePad && (
          <View style={styles.swipeBtnRow}>
            <PadButton
              label="‹ BACK"
              {...(keyboardMode
                ? { onDown: () => client.sendKey('esc'), onUp: NOOP }
                : btn('b'))}
              style={styles.swipeBtn}
              color={t.red}
              fontSize={12}
            />
            {/* STEAM, QAM and MENU all ride gamepad buttons. Steam Game Mode
                exposes no keyboard equivalent for any of them -- Ctrl+1/Ctrl+2
                fired once on the box and then failed to reproduce -- so in
                keyboard mode they are removed rather than left to do nothing. */}
            {!keyboardMode && (
              <>
                <PadButton
                  label="STEAM"
                  {...btn('guide')}
                  style={[styles.swipeBtn, styles.guideBtn]}
                  color={t.blue}
                  fontSize={12}
                />
                <PadButton
                  label="⋯"
                  onDown={qam}
                  onUp={NOOP}
                  style={[styles.swipeBtn, styles.guideBtn]}
                  color={t.blue}
                  fontSize={26}
                />
                <PadButton label="MENU" {...btn('start')} style={styles.swipeBtn} fontSize={12} />
              </>
            )}
          </View>
          )}
          {!largePad && keyboardBar}
          {!largePad && (
            <ComboPanel
              client={client}
              open={combosOpen}
              onClose={() => setCombosOpen(false)}
            />
          )}
        </>
      ) : mode === 'trackpad' ? (
        <>
          {/* Relative-mouse surface + a mouse-button row + keyboard */}
          <View style={styles.tpWrap}>
            <View style={{flex:1}}>
            <Trackpad
              flingAllowed={!basic && pointerAvailable && !controlReq && !diagOpen && !combosOpen}
              onActiveChange={onAirTouch}
              onMove={tpMove}
              onLeftClick={tpLeft}
              onRightClick={tpRight}
              onScroll={tpScroll}
              onDragStart={tpDragStart}
              onDragEnd={tpDragEnd}
            />
            </View>
          {!basic && <AirMouseControls onActiveChange={setAirMouseActive} floating key={hostKey(settings)} targetKey={hostKey(settings)} touchpadActive={airMouseTouch}
            available={pointerAvailable}
            onCursor={requestCursor}
            onStop={() => client.cancelMouseMove()}
            onMove={(dx, dy, current) => { if (current() && !airMouseTouchRef.current) client.sendMouseMove(dx, dy); }}
            onClick={current => { if (current()) tpLeft(); }} />}
            {!basic && padToggleChip}
          </View>
          {basic && (
            <View style={styles.swipeBtnRow}>
              {(['esc', 'left', 'up', 'down', 'right', 'enter'] as const).map((key) => (
                <PadButton key={key} label={key.toUpperCase()} style={styles.tpBtn} fontSize={11}
                  onDown={() => client.sendKey(key)} onUp={NOOP} />
              ))}
            </View>
          )}
          {!basic && !largePad && (showMouseRow || showSteamRow) && (
            <View style={styles.swipeBtnRow}>
              {showMouseRow && (
                <>
                  {/* Spelled out rather than L/M/R. Reported as unclear, and
                      Ionicons has no honest left/middle/right-click glyph — a
                      vague icon would trade one guessing game for another. */}
                  <PadButton
                    label="LEFT"
                    onDown={() => client.sendMouseButton('l', 1)}
                    onUp={() => client.sendMouseButton('l', 0)}
                    style={styles.tpBtn}
                    fontSize={11}
                  />
                  <PadButton
                    label="MID"
                    onDown={() => client.sendMouseButton('m', 1)}
                    onUp={() => client.sendMouseButton('m', 0)}
                    style={styles.tpBtn}
                    fontSize={11}
                  />
                  <PadButton
                    label="RIGHT"
                    onDown={() => client.sendMouseButton('r', 1)}
                    onUp={() => client.sendMouseButton('r', 0)}
                    style={styles.tpBtn}
                    fontSize={11}
                  />
                  {/* Esc ONLY when the desktop-nav row below isn't providing
                      one. That row is gated on hasDesktop && showDesktopNav, so
                      in Game Mode this screen had no way out at all — but
                      showing it unconditionally puts two identical ESC keys on
                      screen, which is the same duplication complaint this pass
                      exists to fix. */}
                  {!(hasDesktop && showDesktopNav) && (
                    <PadButton
                      label="ESC"
                      onDown={desk('esc')}
                      onUp={NOOP}
                      style={styles.tpBtn}
                      fontSize={11}
                    />
                  )}
                </>
              )}
              {showSteamRow && (
                <>
                  <PadButton
                    label="STEAM"
                    {...btn('guide')}
                    style={[styles.tpBtn, styles.tpBtnWide, styles.guideBtn]}
                    color={t.blue}
                    fontSize={11}
                  />
                  <PadButton
                    label="⋯"
                    onDown={qam}
                    onUp={NOOP}
                    style={[styles.tpBtn, styles.guideBtn]}
                    color={t.blue}
                    fontSize={22}
                  />
                </>
              )}
            </View>
          )}
          {/* Plasma desktop nav — SteamOS/Bazzite boxes on the desktop only. */}
          {!basic && !largePad && hasDesktop && showDesktopNav && (
            <View style={styles.swipeBtnRow}>
              <PadButton label="START" onDown={desk('meta')} onUp={NOOP}
                style={[styles.tpBtn, styles.tpBtnWide]} fontSize={11} />
              <PadButton label="OVERVIEW" onDown={desk('overview')} onUp={NOOP}
                style={[styles.tpBtn, styles.tpBtnWide]} fontSize={11} />
              <PadButton label="ESC" onDown={desk('esc')} onUp={NOOP}
                style={styles.tpBtn} fontSize={11} />
            </View>
          )}
          {/* Windows desktop shortcuts — one-shot chords, ViGEm boxes only. */}
          {!basic && !largePad && isWindows && showWinShortcuts && (
            <View style={styles.swipeBtnRow}>
              <PadButton label="⊞ WIN" onDown={sys('win')} onUp={NOOP}
                style={[styles.tpBtn, styles.tpBtnWide]} fontSize={12} />
              <PadButton label="ALT+TAB" onDown={sys('alt-tab')} onUp={NOOP}
                style={[styles.tpBtn, styles.tpBtnWide]} fontSize={11} />
              <PadButton label="LOCK" onDown={sys('lock')} onUp={NOOP}
                style={styles.tpBtn} fontSize={11} />
              <PadButton label="TASK" onDown={sys('taskmgr')} onUp={NOOP}
                style={styles.tpBtn} fontSize={11} />
            </View>
          )}
          {!largePad && keyboardBar}
          {!basic && !largePad && (
            <ComboPanel
              client={client}
              open={combosOpen}
              onClose={() => setCombosOpen(false)}
            />
          )}
        </>
      ) : (
        // ---------- Portrait gamepad: original stacked layout ----------
        <>
          <PadTouchSurface key={`${layoutIdentity}:${status}:${inputBlocked ?? ''}:${stale}`} {...surfaceInputs} style={{ flex: 1 }}
            onLayout={e => setPadHeight(e.nativeEvent.layout.height)}>
          {/* Top row: triggers + bumpers */}
          <PadTouchRow style={styles.topRow}>
            <PadButton label="LT" {...trig('lt')} style={styles.shoulderBtn} />
            <PadButton label="LB" {...btn('lb')} style={styles.shoulderBtn} />
            <View style={[styles.topSpacer, { justifyContent: 'center' }]}>
              {turnByHand ? (
                <Text style={{ textAlign: 'center', color: t.textDim, fontSize: 13 }}>
                  Turn sideways for full screen
                </Text>
              ) : Platform.OS !== 'web' && portraitRotateFits(width - insets.left - insets.right) && (
                <Pressable onPress={rotateToPad} accessibilityRole="button"
                  accessibilityLabel="Rotate to full-screen pad"
                  accessibilityHint="Opens the horizontal controller without turning the phone. Use Auto to follow the phone again."
                  style={({ pressed }) => ({ minHeight: 44, alignItems: 'center', justifyContent: 'center',
                    paddingHorizontal: 4, borderRadius: 12, borderWidth: 1,
                    borderColor: t.blue, backgroundColor: pressed ? t.cardBorder : t.card, gap: 2 })}>
                  <Ionicons name="phone-landscape-outline" size={17} color={t.blue} />
                  <Text numberOfLines={1} adjustsFontSizeToFit style={{ color: t.blue, fontFamily: mono, fontSize: 11 }}>Rotate</Text>
                </Pressable>
              )}
            </View>
            <PadButton label="RB" {...btn('rb')} style={styles.shoulderBtn} />
            <PadButton label="RT" {...trig('rt')} style={styles.shoulderBtn} />
          </PadTouchRow>

          {/* Middle row: select / guide / start */}
          <PadTouchRow style={[styles.menuRow, compactPad && { marginTop: 0 }]}>
            <PadButton label="SELECT" {...btn('select')} style={styles.menuBtn} fontSize={11} />
            <PadButton
              label="STEAM"
              {...btn('guide')}
              style={[styles.menuBtn, styles.guideBtn]}
              color={t.blue}
              fontSize={11}
            />
            <PadButton
              label="⋯"
              onDown={qam}
              onUp={NOOP}
              style={[styles.menuBtn, styles.qamBtn, styles.guideBtn]}
              color={t.blue}
              fontSize={20}
            />
            <PadButton label="START" {...btn('start')} style={styles.menuBtn} fontSize={11} />
          </PadTouchRow>

          {/* Main clusters: d-pad left, ABXY right */}
          <PadTouchRow style={[styles.clusterRow, { minHeight: portrait.clusterHeight }, compactPad && { marginVertical: 0 }]}
            onLayout={(e) => setPortraitClusterRoom({ key: portraitMeasureKey, room: Math.round(e.nativeEvent.layout.height + (rotationTipVisible ? rotationTipHeight : 0)) })}>
            <PadTouchRow style={styles.dpad}>
              <PadTouchRow style={styles.dpadRow}>
                <PadTouchRow style={[styles.dpadSpacer, portraitButton]} />
                <PadButton label="▲" {...btn('du')} style={[styles.dpadBtn, portraitButton]} />
                <PadTouchRow style={[styles.dpadSpacer, portraitButton]} />
              </PadTouchRow>
              <PadTouchRow style={styles.dpadRow}>
                <PadButton label="◀" {...btn('dl')} style={[styles.dpadBtn, portraitButton]} />
                {/* Center OK = A: opens/activates the highlighted item. */}
                <PadButton label="OK" {...btn('a')} style={[styles.dpadBtn, portraitButton]} color={t.green} fontSize={14} />
                <PadButton label="▶" {...btn('dr')} style={[styles.dpadBtn, portraitButton]} />
              </PadTouchRow>
              <PadTouchRow style={styles.dpadRow}>
                <PadTouchRow style={[styles.dpadSpacer, portraitButton]} />
                <PadButton label="▼" {...btn('dd')} style={[styles.dpadBtn, portraitButton]} />
                <PadTouchRow style={[styles.dpadSpacer, portraitButton]} />
              </PadTouchRow>
            </PadTouchRow>

            <PadTouchRow style={styles.abxy}>
              <PadTouchRow style={styles.abxyRow}>
                <PadTouchRow style={[styles.faceSpacer, portraitButton]} />
                <PadButton label="Y" {...btn('y')} style={[styles.faceBtn, portraitButton]} color={t.amber} />
                <PadTouchRow style={[styles.faceSpacer, portraitButton]} />
              </PadTouchRow>
              <PadTouchRow style={styles.abxyRow}>
                <PadButton label="X" {...btn('x')} style={[styles.faceBtn, portraitButton]} color={t.blue} />
                <PadTouchRow style={[styles.faceSpacer, portraitButton]} />
                <PadButton label="B" {...btn('b')} style={[styles.faceBtn, portraitButton]} color={t.red} />
              </PadTouchRow>
              <PadTouchRow style={styles.abxyRow}>
                <PadTouchRow style={[styles.faceSpacer, portraitButton]} />
                <PadButton label="A" {...btn('a')} style={[styles.faceBtn, portraitButton]} color={t.green} />
                <PadTouchRow style={[styles.faceSpacer, portraitButton]} />
              </PadTouchRow>
            </PadTouchRow>
          </PadTouchRow>

          {/* Bottom corners: analog sticks with thumb-click buttons beside them */}
          <PadTouchRow style={styles.stickRow}>
            <PadTouchRow style={styles.stickGroup}>
              <Stick size={portrait.stick} side="l" onMove={stickMove('l')} onRelease={stickRelease('l')} />
              <PadButton label="L3" {...btn('l3')} style={styles.thumbBtn} fontSize={11} />
            </PadTouchRow>
            <PadTouchRow style={styles.stickGroup}>
              <PadButton label="R3" {...btn('r3')} style={styles.thumbBtn} fontSize={11} />
              <Stick size={portrait.stick} side="r" onMove={stickMove('r')} onRelease={stickRelease('r')} />
            </PadTouchRow>
          </PadTouchRow>
          </PadTouchSurface>
          {controllerAir ? <View style={{flexDirection:'row',alignItems:'center',gap:8}}>
            <View style={{flex:1,minWidth:0}}>{keyboardBar}</View>
            <View pointerEvents="box-none" style={{width:60,height:52}}>{controllerAir}</View>
          </View> : keyboardBar}
        </>
      )}

      {/* Another phone holds input for this box: every gesture on the surfaces
          below is silently dropped by the agent, and the pill alone proved too
          subtle to notice (a user debugged a "dead trackpad" for an hour while
          waiting). Cover the surface with an explicit takeover card. The
          overlay swallows touches by design — the input it blocks was going
          nowhere anyway. */}
      {/* NOT in remote mode: that surface drives the TV over HTTP, which works
          regardless of who holds the box's gamepad — covering it would block a
          living control. The pill still shows the handoff state there. */}
      {mode !== 'remote' && (status === 'waiting' || status === 'released') && (
        <View style={styles.waitOverlay} pointerEvents="auto">
          <View style={styles.waitCard}>
            <Ionicons name="phone-portrait-outline" size={28} color={t.amber} />
            <Text style={styles.waitTitle}>
              {dev ? `${dev} has control` : 'Another phone has control'}
            </Text>
            <Text style={styles.waitSub}>
              Your input is paused while the other phone drives this box.
            </Text>
            <Pressable
              onPress={retry}
              style={({ pressed }) => [styles.waitBtn, pressed && styles.btnPressed]}>
              <Text style={styles.waitBtnText}>
                {status === 'waiting' && canForce ? 'TAKE CONTROL' : 'REQUEST CONTROL'}
              </Text>
            </Pressable>
            {status === 'waiting' && !canForce && (
              <Text style={styles.waitHint}>
                They&apos;ll get a Pass / Keep prompt.
              </Text>
            )}
          </View>
        </View>
      )}

      {/* Renders OVER the pad, never instead of it: the pad screen must stay
          mounted or its socket closes and the state being diagnosed is gone. */}
      <PadDiagnostics
        visible={diagOpen}
        onClose={() => setDiagOpen(false)}
        client={client}
      />
    </View>
  );
}

const makeStyles = (t: Palette) => StyleSheet.create({
  // Steam-menus mode scrolls on its own; TabScreen's body does not.
  menusScroll: { flex: 1 },
  menusContent: { paddingBottom: 16 },
  screen: {
    flex: 1,
    backgroundColor: t.bg,
    paddingHorizontal: PORTRAIT_PAD_CHROME.padding,
    justifyContent: 'space-between',
  },

  // The trackpad surface wrapper: holds the pad + its corner toggle chip so the
  // chip anchors to the pad's own corner (not the screen header) in both normal
  // and large modes. flex:1 so the pad still fills the leftover space.
  tpWrap: {
    flex: 1,
    position: 'relative',
  },
  // Corner chip that toggles large-pad mode (expand <-> contract) in one tap.
  tvToggleChip: {
    position: 'absolute',
    top: 8,
    left: 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    height: 34,
    backgroundColor: t.inset,
    borderColor: t.cardBorder,
    borderWidth: 1,
    borderRadius: 999,
    zIndex: 10,
  },
  tvToggleChipOn: {
    borderColor: t.blue,
    backgroundColor: t.inset,
  },
  tvToggleTextOn: {
    color: t.blue,
  },
  tvToggleText: {
    color: t.textFaint,
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.5,
    fontFamily: mono,
  },
  tpToggleChip: {
    position: 'absolute',
    top: 8,
    right: 8,
    width: 34,
    height: 34,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: t.inset,
    borderColor: t.cardBorder,
    borderWidth: 1,
    borderRadius: 999,
    zIndex: 10,
  },

  // "Another phone has control" takeover. Covers the input surfaces (which are
  // functionally dead in this state) but NOT the header row, so the mode
  // toggle and pill stay reachable above it.
  waitOverlay: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 64,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: t.bg + 'E6',
  },
  waitCard: {
    alignItems: 'center',
    backgroundColor: t.card,
    borderColor: t.cardBorder,
    borderWidth: 1,
    borderRadius: 16,
    paddingVertical: 22,
    paddingHorizontal: 26,
    maxWidth: 320,
    gap: 8,
  },
  waitTitle: {
    color: t.text,
    fontSize: 17,
    fontWeight: '700',
    textAlign: 'center',
  },
  waitSub: {
    color: t.textDim,
    fontSize: 13,
    textAlign: 'center',
  },
  waitBtn: {
    marginTop: 8,
    backgroundColor: t.blue,
    borderRadius: 10,
    paddingVertical: 10,
    paddingHorizontal: 22,
  },
  waitBtnText: {
    color: t.onAccent,
    fontSize: 13,
    fontWeight: '800',
    letterSpacing: 1,
  },
  waitHint: {
    color: t.textFaint,
    fontSize: 11,
    textAlign: 'center',
  },

  btn: {
    backgroundColor: t.card,
    borderColor: t.cardBorder,
    borderWidth: 1,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  btnPressed: {
    backgroundColor: t.inset,
    borderColor: t.blue,
  },
  btnText: {
    color: t.textDim,
    fontFamily: mono,
    fontSize: 14,
    fontWeight: '700',
    letterSpacing: 1,
  },

  // The status pill and the mode toggle used to SHARE one row. With five
  // segments that squeezed the pill to "connecti..." and cramped the tabs at
  // the same time. They are stacked now, each spanning the full width, which
  // makes the status readable and lets the segments spread evenly.

  modeChoice: { minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  modeToggle: {
    flexDirection: 'row',
    marginBottom: 10,
    backgroundColor: t.inset,
    borderColor: t.cardBorder,
    borderWidth: 1,
    borderRadius: 999,
    padding: 3,
    gap: 2,
    // A fifth segment (STEAM) overflowed the row on narrow screens and the
    // label was clipped off the right edge. Let the group and its segments
    // shrink instead of running off.
    flexShrink: 1,
  },
  modeSeg: {
    // Full width now, so each segment takes an equal share instead of being
    // sized by its label -- even spacing and a bigger tap target.
    flex: 1,
    alignItems: 'center',
    paddingVertical: 6,
    paddingHorizontal: 4,
    borderRadius: 999,
  },
  modeSegActive: {
    backgroundColor: t.card,
  },
  modeSegText: {
    color: t.textFaint,
    fontFamily: mono,
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.5,
  },
  modeSegTextActive: {
    color: t.blue,
  },

  swipeSurface: {
    flex: 1,
    backgroundColor: t.card,
    borderColor: t.cardBorder,
    borderWidth: 1,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'flex-end',
    padding: 18,
  },
  trackpadSurface: {
    flex: 1,
    backgroundColor: t.card,
    borderColor: t.cardBorder,
    borderWidth: 1,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'flex-end',
    padding: 18,
  },
  swipeHint: {
    color: t.textFaint,
    fontFamily: mono,
    fontSize: 11,
    textAlign: 'center',
  },
  swipeBtnRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 12,
    marginTop: 14,
  },
  swipeBtn: {
    flex: 1,
    maxWidth: 140,
    height: 64,
    borderRadius: 999,
  },
  // Trackpad button row: five buttons (L/M/R click + Steam + QAM) share the
  // width evenly — single-character labels so nothing wraps on narrow phones.
  tpBtn: {
    flex: 1,
    height: 64,
    borderRadius: 999,
  },
  tpBtnWide: { flex: 1.6 },

  // Keyboard bar
  kbBarRow: {
    marginTop: 12,
    flexDirection: 'row',
    alignItems: 'stretch',
    gap: 8,
  },
  kbBar: {
    backgroundColor: t.card,
    borderColor: t.cardBorder,
    borderWidth: 1,
    borderRadius: 999,
    paddingVertical: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
  },
  kbBarFlex: {
    flex: 1,
  },
  kbBarOpen: {
    borderColor: t.blue,
    backgroundColor: t.inset,
  },
  kbDragHandle: {
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: t.blue,
    opacity: 0.5,
    marginBottom: 6,
  },
  kbDone: {
    backgroundColor: t.blue,
    borderRadius: 999,
    paddingHorizontal: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // Matches the bar's height so the row stays level; square so the glyph is
  // centred rather than drifting toward one edge.
  kbSearchBtnLeft: { marginRight: 6, marginLeft: 0 },
  kbSearchBtnRight: { marginLeft: 6, marginRight: 0 },
  kbSearchBtn: {
    width: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: t.cardBorder,
    backgroundColor: t.card,
  },
  kbDoneText: {
    color: t.onAccent,
    fontFamily: mono,
    fontSize: 13,
    fontWeight: '800',
    letterSpacing: 1,
  },
  // Floating keyboard dismiss: anchored bottom-right; kbLift raises it just
  // above the measured keyboard top.
  // Bottom-edge marker for the keyboard-lift measurement.
  kbAnchor: {
    position: 'absolute',
    bottom: 0,
    right: 0,
    width: 1,
    height: 1,
  },
  kbFloatWrap: {
    position: 'absolute',
    right: 14,
    zIndex: 60,
    elevation: 6,
  },
  kbFloatDone: {
    backgroundColor: t.blue,
    borderRadius: 999,
    paddingVertical: 12,
    paddingHorizontal: 18,
    shadowColor: '#000',
    shadowOpacity: 0.35,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
  },
  // Edge chevrons on the closed bar: the horizontal mode-switch swipe cue.
  kbSwipeCue: {
    color: t.textFaint,
    fontFamily: mono,
    fontSize: 16,
    fontWeight: '700',
    paddingHorizontal: 14,
  },
  kbBarText: {
    color: t.textDim,
    fontFamily: mono,
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 1,
  },
  kbAccessory: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 8,
    backgroundColor: t.inset,
    borderTopWidth: 1,
    borderTopColor: t.cardBorder,
  },
  kbAccessoryHint: {
    color: t.textDim,
    fontFamily: mono,
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 1,
  },
  kbAccessoryDone: {
    paddingVertical: 8,
  },
  inputBlockedBar: {
    marginTop: 8,
    backgroundColor: 'rgba(251, 191, 36, 0.12)',
    borderColor: t.amber,
    borderWidth: 1,
    borderRadius: 10,
    paddingVertical: 8,
    paddingHorizontal: 12,
  },
  handoffBar: {
    marginTop: 8,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    backgroundColor: 'rgba(96,165,250,0.12)',
    borderColor: t.blue,
    borderWidth: 1,
    borderRadius: 10,
    paddingVertical: 8,
    paddingHorizontal: 12,
  },
  handoffText: { flex: 1, color: t.text, fontSize: 13, fontWeight: '600' },
  handoffBtns: { flexDirection: 'row', gap: 8 },
  handoffBtn: {
    paddingVertical: 8,
    paddingHorizontal: 16,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: t.cardBorder,
    backgroundColor: t.card,
  },
  handoffBtnPass: { backgroundColor: t.blue, borderColor: t.blue },
  handoffBtnText: {
    color: t.textDim,
    fontFamily: mono,
    fontSize: 12,
    fontWeight: '800',
    letterSpacing: 1,
  },
  handoffBtnPassText: { color: t.onAccent },
  inputBlockedText: {
    color: t.amber,
    fontFamily: mono,
    fontSize: 12,
    fontWeight: '700',
    lineHeight: 16,
  },
  kbBarTextOpen: {
    color: t.blue,
  },
  // The same input as hiddenInput, wearing its visible clothes. Sits above the
  // raised keyboard (its `bottom` is set inline from the measured lift) so it is
  // long-pressable — which is what makes iOS offer Paste at all.
  kbCompose: {
    position: 'absolute',
    left: 14,
    right: 14,
    zIndex: 61,
    elevation: 7,
    backgroundColor: t.card,
    borderColor: t.blue,
    borderWidth: 1,
    borderRadius: 12,
    paddingVertical: 10,
    paddingLeft: 12,
    // Room for the clear button. WITHOUT this the text runs underneath it --
    // the same overlap class of bug as #206, where an opaque sibling swallowed
    // the HIDE control. Keep in step with kbClearBtn's right + width.
    paddingRight: 38,
    color: t.text,
    fontSize: 15,
    fontFamily: mono,
  },
  // Sits inside the compose field's right edge, vertically centred against its
  // ~40px height. Higher zIndex than the field so the tap reaches it.
  kbClearBtn: {
    position: 'absolute',
    right: 20,
    height: 40,
    width: 26,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 62,
    elevation: 8,
  },
  hiddenInput: {
    // Invisible but FOCUSABLE. iOS won't let a fully transparent (alpha 0) or
    // off-window view become first responder, so a hidden keyboard-capture
    // input must stay on-screen with a hair of opacity. Transparent text keeps
    // the captured keystrokes from ever being seen.
    position: 'absolute',
    bottom: 0,
    left: 0,
    width: 1,
    height: 1,
    opacity: 0.02,
    color: 'transparent',
  },

  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: PORTRAIT_PAD_CHROME.gap,
  },
  topSpacer: {
    flex: 1,
  },
  shoulderBtn: {
    width: PORTRAIT_PAD_CHROME.shoulder,
    height: 48,
  },
  statusRow: { flexDirection: 'row', gap: 8, marginBottom: 8 },
  pill: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: t.inset,
    borderColor: t.cardBorder,
    borderWidth: 1,
    borderRadius: 999,
    paddingVertical: 6,
    paddingHorizontal: 10,
    minWidth: 0,
  },
  pillDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  basicTitle: { fontSize: 18, fontWeight: '700', color: t.text, marginBottom: 8 },
  pillText: {
    color: t.textDim,
    fontFamily: mono,
    fontSize: 10,
    flexShrink: 1,
  },

  menuRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 8,
    marginTop: 12,
  },
  menuBtn: {
    width: 80,
    height: 40,
    borderRadius: 999,
  },
  // Compact icon-only ⋯ (Quick Access) button; overrides menuBtn's width.
  qamBtn: {
    width: 48,
  },
  guideBtn: {
    borderColor: t.blue,
  },

  clusterRow: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginVertical: 10,
  },
  dpad: {
    gap: 4,
  },
  dpadRow: {
    flexDirection: 'row',
    gap: 4,
  },
  dpadBtn: {
    width: 58,
    height: 58,
  },
  dpadSpacer: {
    width: 58,
    height: 58,
  },
  abxy: {
    gap: 4,
  },
  abxyRow: {
    flexDirection: 'row',
    gap: 4,
    justifyContent: 'center',
  },
  faceBtn: {
    width: 58,
    height: 58,
    borderRadius: 29,
  },
  faceSpacer: {
    width: 58,
    height: 58,
  },

  stickRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-end',
  },
  stickGroup: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 8,
  },
  thumbBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    marginBottom: 8,
  },
  stickPad: {
    width: STICK_SIZE,
    height: STICK_SIZE,
    borderRadius: STICK_SIZE / 2,
    backgroundColor: t.inset,
    borderColor: t.cardBorder,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stickCross: {
    position: 'absolute',
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: t.cardBorder,
  },
  stickNub: {
    width: NUB_SIZE,
    height: NUB_SIZE,
    borderRadius: NUB_SIZE / 2,
    backgroundColor: t.card,
    borderColor: t.blue,
    borderWidth: 1,
  },

  // ---------- Landscape gamepad ----------
  // The controls themselves are absolutely positioned from lib/padLayout.ts and
  // drawn by components/LandscapePad.tsx; there are no styles for them here on
  // purpose. What used to live at this spot was `landRoot` / `landShoulderRow` /
  // `landMain` / `landColumn` / `landCenter` / `landThumbRow` — a flex tree
  // whose fixed-pixel children added up to more than the screen was tall, which
  // flex then overflowed in silence. That is the bug; the styles are gone with
  // it.
  //
  // The one thing that still needs a style is the handoff prompt, because it
  // has to float ABOVE the controller rather than take space in a column.
  handoffOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
    paddingVertical: 10,
    paddingHorizontal: 16,
    backgroundColor: t.card,
    borderBottomWidth: 1,
    borderBottomColor: t.amber,
  },
});
