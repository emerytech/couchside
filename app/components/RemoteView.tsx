import { FeedbackButton } from '@/components/ControlMotion';
import { useFocusEffect } from 'expo-router';
import {remoteCircleDiameter,remoteJoystickDirection} from '@/lib/remoteNavigation';
import { AirMouseControls } from './AirMouseControls';
import Ionicons from '@expo/vector-icons/Ionicons';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Alert,
  AppState,
  Modal,
  PanResponder,
  PanResponderInstance,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { usePoll } from '@/hooks/usePoll';
import { useTrackpad } from '@/hooks/useTrackpad';
import { api, hostKey, Status, Tv, TvBackend, TvKey, TvOp } from '@/lib/api';
import { GamepadClient, SpecialKey } from '@/lib/gamepad';
import { hapticLight, hapticWarning } from '@/lib/haptics';
import { usePref } from '@/lib/prefs';
import { Settings } from '@/lib/settings';
import { mono, relLum, useTheme, useThemedStyles, type Palette } from '@/lib/theme';

// Shown once per app session: a Roku that 403s control needs its "Control by
// mobile apps" network access made permissive (surfaced from tvKey below).
let rokuHintShown = false;

type IoniconName = React.ComponentProps<typeof Ionicons>['name'];
const REMOTE_NAMES: Partial<Record<TvBackend, string>> = {
  panel: 'Display', webos: 'LG TV', samsung: 'Samsung TV',
  androidtv: 'Google / Android TV', roku: 'Roku', vidaa: 'Hisense TV',
};

/**
 * Traditional TV-remote layout for the Pad tab: big circular D-pad with OK,
 * corner keys, volume/brightness rockers, Steam + QAM, source row.
 *
 * Two nav targets when the box's display is a Newline panel on RS-232 (the
 * agent reports tv.keys): BOX drives the box over the virtual gamepad
 * (D-pad/A/B), TV emulates the Newline factory remote over serial (arrows/OK/
 * menu/home/back/settings/brightness). Without RS-232 only BOX exists and the
 * TV-specific clusters stay hidden — CEC/soft setups keep a clean remote.
 */
// Gamepad button -> keyboard key, for keyboard mode. Only the entries proven
// to drive Steam Game Mode are here; a button with no entry is HIDDEN by the
// caller, never sent as a no-op key.
const KEYBOARD_EQUIV: Partial<Record<
  'du' | 'dd' | 'dl' | 'dr' | 'a' | 'b' | 'start' | 'select',
  SpecialKey
>> = {
  du: 'up',
  dd: 'down',
  dl: 'left',
  dr: 'right',
  a: 'enter',
  b: 'esc',
};

export function RemoteView({
  client,
  settings,
  onAirMouseActive,
  pointerPaused = false,
}: {
  pointerPaused?: boolean;
  onAirMouseActive?: (active:boolean)=>void;
  client: GamepadClient;
  settings: Settings;
}) {
  const t = useTheme();
  const styles = useThemedStyles(makeStyles);
  // TV caps, self-polled: cheap, and the strip adapts if the backend changes.
  // Deliberately does NOT gate on tvPoll.error: usePoll keeps last-good data
  // through a transient failure, and dropping the caps there would silently
  // flip the nav target from TV to BOX mid-interaction (one lost poll would
  // turn OSD arrow presses into gamepad presses inside a game). A box with no
  // backend never yields data (404), so the TV clusters still stay hidden.
  const tvPoll = usePoll<Tv>(() => api.tv(settings), 15000, true, hostKey(settings));
  const tv = tvPoll.data?.available ? tvPoll.data : null;
  const [remoteChoice, setRemoteChoice] = useState<TvBackend>();
  const remotes = tv?.key_backends;
  const remoteBackend = remotes?.includes(remoteChoice as TvBackend) ? remoteChoice
    : remotes?.includes(tv?.backend as TvBackend) ? tv?.backend
    : remotes?.length === 1 ? remotes[0] : undefined;
  useEffect(() => setRemoteChoice(undefined), [settings.host, settings.port]);
  const hasTvKeys = tv?.keys === true;
  const hasTvText = tv?.text === true && (!remotes || remoteBackend === tv.backend);
  const hasSourceKey = remotes ? remoteBackend === 'androidtv' || remoteBackend === 'samsung'
    : tv?.source_key === true;
  const sources = tv?.sources ?? [];
  const [sourceBusy, setSourceBusy] = useState(false);
  const [sourceFeedback, setSourceFeedback] = useState('');
  useEffect(() => setSourceFeedback(''), [settings.host, settings.port]);
  const canBlank = tv?.screen_toggle === true;
  // Backend pushes an on-TV focus signal (webOS): we auto-raise the text sheet
  // on focus and dismiss it on blur. Held in a ref too so the (once-registered)
  // focus listener always sees the current cap without re-subscribing.
  const canFocusPush = tv?.text_focus_push === true;
  const focusPushRef = useRef(canFocusPush);
  focusPushRef.current = canFocusPush;

  // On-TV text entry (webOS IME / Samsung / Roku Lit_ keys). Opens a small
  // modal; sends the whole string to /api/tv/text.
  const [textOpen, setTextOpen] = useState(false);
  const [textVal, setTextVal] = useState('');
  // Live focus state of the TV's own text field, from the same input_focus
  // signal that auto-raises this sheet (webOS only). Kept in a ref too so the
  // send callback reads the CURRENT value without being recreated. On backends
  // that don't push focus (Samsung/Roku) this stays false and is never gated
  // on -- see sendText.
  const [fieldFocused, setFieldFocused] = useState(false);
  const fieldFocusedRef = useRef(false);
  // Set true when a send was refused because nothing was focused, so the tip
  // escalates from a gentle nudge to a real warning.
  const [noFocusHint, setNoFocusHint] = useState(false);
  // Who opened the sheet: a manual keypad tap vs an auto focus-push. Only a
  // focus-push-opened sheet is auto-dismissed on focus-close, so we never yank
  // a sheet the user opened themselves.
  const textSrc = useRef<'manual' | 'focus' | null>(null);
  const closeText = useCallback(() => {
    setTextOpen(false);
    setTextVal('');
    setNoFocusHint(false);
    textSrc.current = null;
  }, []);
  const openTextManual = useCallback(() => {
    textSrc.current = 'manual';
    setNoFocusHint(false);
    setTextOpen(true);
  }, []);
  const sendText = useCallback(() => {
    const s = textVal;
    // On webOS we know the live focus state (the input_focus signal that also
    // auto-raises this sheet). With NO field focused, insertText is a silent
    // no-op: the TV accepts the request and it lands nowhere, and the agent
    // still returns ok:true because webOS reports no failure -- which is
    // exactly why typing into an unfocused screen looked like nothing happened.
    // So don't send into the void; hold the sheet and point at a field.
    // Backends without focus-push (Samsung/Roku) can't know, so they always
    // send optimistically.
    if (focusPushRef.current && !fieldFocusedRef.current) {
      hapticWarning();
      setNoFocusHint(true);
      return;
    }
    setTextOpen(false);
    setTextVal('');
    setNoFocusHint(false);
    textSrc.current = null;
    if (s) void api.tvText(settings, s).catch(() => {});
  }, [textVal, settings]);

  // Auto-keyboard: when the box advertises text_focus_push (webOS) and pushes a
  // focus-open, raise the sheet with any current field text (the sheet's
  // autoFocus TextInput pops the phone keyboard); on focus-close, dismiss it —
  // but only if focus-push opened it, so a manually opened sheet stays put.
  useEffect(() => {
    client.onInputFocus((open, value) => {
      // Track focus FIRST, before any of the auto-raise early-returns, so
      // sendText's void-guard always sees the truth even when the sheet was
      // opened manually (which skips the auto-raise below).
      fieldFocusedRef.current = open;
      setFieldFocused(open);
      if (open) setNoFocusHint(false); // a field appeared: the warning is moot
      if (open) {
        if (!focusPushRef.current) return;
        if (textSrc.current === 'manual') return; // don't clobber a manual sheet
        textSrc.current = 'focus';
        setTextVal(value);
        setTextOpen(true);
      } else if (textSrc.current === 'focus') {
        setTextOpen(false);
        setTextVal('');
        textSrc.current = null;
      }
    });
    return () => client.onInputFocus(null);
  }, [client]);

  // Desktop nav, self-polled and session-aware: the SteamOS/Bazzite desktop
  // cluster (Start menu, trackpad, overview) appears only while the box is in
  // the Plasma desktop, and the poll flips it off once it's flung to Game Mode.
  const statusPoll = usePoll<Status>(() => api.status(settings), 8000, true, hostKey(settings));
  const showDesktopNav = usePref('padDesktopNav');
  const hasDesktop = statusPoll.data?.caps?.desktop === true && showDesktopNav;

  const [target, setTarget] = useState<'box' | 'tv'>('box');
  const lgAutoTarget=useRef('');
  useEffect(()=>{
    const key=hostKey(settings);
    if(remoteBackend==='webos' && tv?.pointer_backends?.includes('webos') && lgAutoTarget.current!==key){lgAutoTarget.current=key;setTarget('tv');}
  },[remoteBackend,tv?.pointer_backends,settings.host,settings.port]);
  const nav = hasTvKeys ? target : 'box';

  // MUTE button color reflects the reported mute state (tv.muted, refreshed by
  // the poll), toggled optimistically on press for instant feedback. It used to
  // be hardcoded red, so it always looked muted even when it wasn't.
  const [muted, setMuted] = useState(false);
  useEffect(() => {
    if (typeof tv?.muted === 'boolean') setMuted(tv.muted);
  }, [tv?.muted]);

  // Nav-circle input surface: the classic D-pad, or a relative-mouse trackpad
  // (desktop only). Force back to the D-pad if the box leaves desktop mode.
  const [surface, setSurface] = useState<'dpad' | 'track'>('dpad');
  const trackpad = nav === 'box' && hasDesktop && surface === 'track';
  const [joyActive, setJoyActive] = useState(false);
  const [trackpadActive, setTrackpadActive] = useState(false);
  // The nav circle is ELASTIC: it sizes to whatever vertical space is left
  // after the fixed rows (which vary — TV keys, the desktop cluster). Measured
  // from its own container, with scrolling available in short windows.
  const [circleSize, setCircleSize] = useState(240);
  const onCircleLayout = React.useCallback(
    (e: { nativeEvent: { layout: { width: number; height: number } } }) => {
      const { width, height } = e.nativeEvent.layout;
      const s = remoteCircleDiameter(width,height);
      setCircleSize((prev) => (Math.abs(prev - s) > 1 ? s : prev));
    },
    [],
  );

  const tvJoyEpoch = useRef(0);
  const tvJoyBusy = useRef(false);
  const tvJoyLast = useRef(0);
  const selectionWarning = useRef(false);
  const retireJoystick = useCallback(() => {
    tvJoyEpoch.current++;
    tvJoyBusy.current = false;
    tvJoyLast.current = 0;
    selectionWarning.current = false;
  }, []);
  useFocusEffect(useCallback(() => {
    const sub = AppState.addEventListener('change', state => {
      if (state !== 'active') retireJoystick();
    });
    return () => { sub.remove(); retireJoystick(); };
  }, [retireJoystick, remoteBackend, settings.host, settings.port, settings.token, nav]));

  React.useLayoutEffect(() => {
    if (pointerPaused) retireJoystick();
  }, [pointerPaused, retireJoystick]);

  const joystickMove = (dx: number, dy: number) => {
    if (pointerPaused) return;
    if (nav === 'box') { client.sendMouseMove(dx, dy); return; }
    if (remotes && !remoteBackend) {
      if (!selectionWarning.current) Alert.alert('Choose a TV remote', 'Select the paired TV you want to control.');
      selectionWarning.current = true;
      return;
    }
    const native = remoteBackend === 'webos' && tv?.pointer_backends?.includes('webos');
    if (tvJoyBusy.current || (!native && Date.now() - tvJoyLast.current < 180)) return;
    const direction = remoteJoystickDirection(dx, dy);
    if (!direction) return;
    const id = tvJoyEpoch.current;
    const current = () => id === tvJoyEpoch.current && AppState.currentState === 'active';
    tvJoyBusy.current = true;
    tvJoyLast.current = Date.now();
    void Promise.resolve().then(async () => {
      if (!current()) return;
      if (native) await api.tvPointer(settings, 'move', dx, dy, current);
      else await api.tvKey(settings, direction, remoteBackend, current);
    }).catch(() => {}).finally(() => {
      // A stalled request from the previous gesture must not unblock its successor.
      if (id === tvJoyEpoch.current) tvJoyBusy.current = false;
    });
  };
  const joystickActive = (active: boolean) => {
    setJoyActive(active);
    if (!active) retireJoystick();
  };

  // ---- senders -------------------------------------------------------------

  const tvKey = useCallback(
    (k: TvKey) => {
      if (remotes && !remoteBackend) {
        Alert.alert('Choose a TV remote', 'Select the paired TV you want to control.');
        return;
      }
      hapticLight();
      api
        .tvKey(settings, k, remoteBackend)
        .then((r) => {
          if (k === 'source' && r && r.ok === false && r.hint !== 'roku_control_disabled') {
            Alert.alert('TV command not sent', 'Check that the TV is on and connected, then try again.');
          }
          // A reachable Roku that refuses control (403) means its "Control by
          // mobile apps" network access isn't permissive. Tell the user how to
          // fix it — once per session so a held D-pad doesn't spam alerts.
          if (r && r.hint === 'roku_control_disabled' && !rokuHintShown) {
            rokuHintShown = true;
            Alert.alert(
              'Roku is refusing control',
              'This Roku is set to block control from apps. On the Roku, open Settings → System → Advanced system settings → Control by mobile apps → Network access and choose Permissive.',
            );
          }
        })
        .catch(() => {
          if (k === 'source') Alert.alert('TV command not sent', 'Check the connection and try again.');
        });
    },
    [settings, remotes, remoteBackend],
  );

  // Keyboard mode: no virtual pad exists to press, so the same taps go out as
  // arrow keys. MEASURED on a Bazzite box in Game Mode -- three DOWN taps moved
  // the selection two rows and stopped at the end of the list, one UP moved it
  // back, and a Ctrl+9 control moved nothing. Keys are TAPS, not holds, so the
  // latched-axis bookkeeping the pad needs has no equivalent here.
  //
  // start/select are deliberately absent from the map: Steam Game Mode exposes
  // no keyboard equivalent for them, so they are hidden rather than sent as a
  // key that does nothing. See PAD_KEY_ONLY below.
  const keyboardMode = usePref('keyboardMode');
  const padTap = useCallback(
    (k: 'du' | 'dd' | 'dl' | 'dr' | 'a' | 'b' | 'start' | 'select') => {
      hapticLight();
      if (keyboardMode) {
        const key = KEYBOARD_EQUIV[k];
        if (key) client.sendKey(key);
        return;
      }
      client.sendButton(k, 1);
      setTimeout(() => client.sendButton(k, 0), 50);
    },
    [client, keyboardMode],
  );

  const steam = useCallback(() => {
    hapticLight();
    client.sendButton('guide', 1);
    setTimeout(() => client.sendButton('guide', 0), 60);
  }, [client]);

  const qam = useCallback(() => {
    hapticLight();
    client.qamChord();
  }, [client]);

  const tvOp = useCallback(
    (op: TvOp) => {
      hapticLight();
      void api.tvSend(settings, op, settings.volumeTarget ?? 'box').catch(() => {});
    },
    [settings],
  );

  const blank = useCallback(() => {
    hapticLight();
    void api.tvScreenToggle(settings).catch(() => {});
  }, [settings]);

  const source = useCallback(
    async (id: string) => {
      if (sourceBusy) return;
      hapticLight();
      setSourceBusy(true);
      try {
        const result = await api.tvSelectSource(settings, id);
        if (!result.ok) throw new Error(result.stderr || 'Input request failed');
        setSourceFeedback('Input requested. If the TV does not switch, use its remote.');
      } catch (e) {
        setSourceFeedback(e instanceof Error ? e.message : 'Input request failed');
      } finally { setSourceBusy(false); }
    },
    [settings, sourceBusy],
  );

  // ---- desktop nav senders (SteamOS/Bazzite Plasma, via the WS uinput) ------

  const leftClick = useCallback(() => {
    hapticLight();
    client.sendMouseButton('l', 1);
    setTimeout(() => client.sendMouseButton('l', 0), 40);
  }, [client]);

  const rightClick = useCallback(() => {
    hapticLight();
    client.sendMouseButton('r', 1);
    setTimeout(() => client.sendMouseButton('r', 0), 40);
  }, [client]);

  const startMenu = useCallback(() => {
    hapticLight();
    client.sendDesktopKey('meta');
  }, [client]);

  const overview = useCallback(() => {
    hapticLight();
    client.sendDesktopKey('overview');
  }, [client]);

  const escKey = useCallback(() => {
    hapticLight();
    client.sendKey('esc');
  }, [client]);

  // The nav circle's trackpad responder. Created unconditionally (a hook); its
  // panHandlers are only attached to the surface while `trackpad` is on.
  const trackpadResponder = useTrackpad({
    onActiveChange: setTrackpadActive,
    onMove: (dx, dy) => { if (!pointerPaused) client.sendMouseMove(dx, dy); },
    onLeftClick: leftClick,
    onRightClick: rightClick,
    onScroll: (notches) => client.sendWheel(notches),
    onDragStart: () => {
      hapticLight();
      client.sendMouseButton('l', 1);
    },
    onDragEnd: () => client.sendMouseButton('l', 0),
  });

  // Nav cluster routing: BOX = virtual gamepad, TV = factory-remote serial keys.
  const navUp = () => (nav === 'tv' ? tvKey('up') : padTap('du'));
  const navDown = () => (nav === 'tv' ? tvKey('down') : padTap('dd'));
  const navLeft = () => (nav === 'tv' ? tvKey('left') : padTap('dl'));
  const navRight = () => (nav === 'tv' ? tvKey('right') : padTap('dr'));
  const navOk = () => (nav === 'tv' ? tvKey('ok') : padTap('a'));
  const navBack = () => (nav === 'tv' ? tvKey('back') : padTap('b'));
  // In keyboard mode these three have no equivalent, so they go out as silent
  // no-ops: padTap drops a button with no KEYBOARD_EQUIV, and the agent drops a
  // gamepad frame on a session that asked for no pad. They stay in the layout
  // because the nav circle is a fixed geometry -- removing spokes would deform
  // it -- and because they DO work whenever the target is a TV.
  const navMenu = () => (nav === 'tv' ? tvKey('menu') : padTap('start'));
  const navHome = () => (nav === 'tv' ? tvKey('home') : steam());
  const navSettings = () => (nav === 'tv' ? tvKey('settings') : padTap('select'));

  const [wide, setWide] = useState(false);
  const shortcuts = hasDesktop && nav === 'box' ? (
    <View style={[styles.deskCluster, wide && styles.shortcutColumn]}>
      <DeskBtn icon="grid" label="START" onPress={startMenu} />
      <DeskBtn icon="copy-outline" label="OVERVIEW" onPress={overview} />
      <DeskBtn icon="close" label="ESC" onPress={escKey} />
      <DeskBtn icon="ellipse-outline" label="L-CLICK" onPress={leftClick} />
      <DeskBtn icon="ellipse" label="R-CLICK" onPress={rightClick} />
    </View>
  ) : null;

  const sourceTools = tv?.sources_backend === 'cec' ? (
    <View style={styles.sourceTools}>
      <Pressable style={styles.sourceTool} accessibilityRole="button" accessibilityLabel="About TV inputs"
        onPress={() => Alert.alert('TV inputs', 'Selecting a CEC device may wake it. Some TV inputs may not appear.')}>
        <Ionicons name="information-circle-outline" size={20} color={t.textDim} />
      </Pressable>
      <Pressable style={styles.sourceTool} disabled={sourceBusy || tv.sources_loading}
        accessibilityRole="button" accessibilityLabel="Refresh TV inputs"
        onPress={() => {
          setSourceFeedback('');
          void api.tvRefreshSources(settings).then(tvPoll.refresh).catch(() => setSourceFeedback('Could not refresh inputs.'));
        }}>
        <Ionicons name="refresh-outline" size={20} color={t.textDim} />
      </Pressable>
    </View>
  ) : null;

  return (
    <View style={{ flex: 1 }} onLayout={({ nativeEvent: { layout } }) =>
      setWide(layout.width >= 760 && layout.width > layout.height)}>
      <ScrollView contentContainerStyle={styles.root} alwaysBounceVertical={false}
        scrollEnabled={!trackpadActive && !joyActive} keyboardShouldPersistTaps="handled">
      {/* Nav target toggle — only meaningful with an RS-232 panel */}
      {hasTvKeys && (
        <View style={styles.targetRow}>
          <View style={styles.targetSeg}>
            {(['box', 'tv'] as const).map((t) => (
              <Pressable
                key={t}
                onPress={() => {
                  hapticLight();
                  setTarget(t);
                }}
                style={[styles.seg, target === t && styles.segActive]}>
                <Text style={[styles.segText, target === t && styles.segTextActive]}>
                  {t === 'box' ? 'BOX' : 'TV'}
                </Text>
              </Pressable>
            ))}
          </View>
          {hasSourceKey && target === 'tv' && (
            <FeedbackButton radius={999}
              accessibilityRole="button"
              accessibilityLabel="Open TV input menu"
              onPress={() => tvKey('source')}
              style={({ pressed }) => [styles.inputMenuBtn, pressed && styles.pressed]}>
              <Ionicons name="swap-horizontal" size={20} color={t.blue} />
              <Text style={styles.segText}>Inputs</Text>
            </FeedbackButton>
          )}
          {hasTvText && target === 'tv' && (
            <FeedbackButton radius={999}
              onPress={() => {
                hapticLight();
                openTextManual();
              }}
              style={({ pressed }) => [styles.iconBtn, pressed && styles.pressed]}>
              <Ionicons name="keypad" size={20} color={t.blue} />
            </FeedbackButton>
          )}
          {canBlank && (
            <FeedbackButton radius={999} onPress={blank} style={({ pressed }) => [styles.pwr, pressed && styles.pressed]}>
              <Ionicons name="power" size={20} color={t.red} />
            </FeedbackButton>
          )}
        </View>
      )}
      {target === 'tv' && !!remotes?.length && (
        <View style={styles.remoteChoices}>
          {remotes.map((backend) => (
            <Pressable key={backend} accessibilityRole="button"
              accessibilityState={{ selected: backend === remoteBackend }}
              onPress={() => setRemoteChoice(backend)}
              style={[styles.seg, backend === remoteBackend && styles.segActive]}>
              <Text style={[styles.segText, backend === remoteBackend && styles.segTextActive]}>
                {REMOTE_NAMES[backend] ?? 'TV remote'}
              </Text>
            </Pressable>
          ))}
        </View>
      )}

      {/* Nav-circle surface toggle: D-pad vs trackpad (desktop boxes only) */}
      {hasDesktop && nav === 'box' && (
        <View style={styles.surfaceSeg}>
          {(['dpad', 'track'] as const).map((s) => (
            <Pressable
              key={s}
              onPress={() => {
                hapticLight();
                setSurface(s);
              }}
              style={[styles.seg, surface === s && styles.segActive]}>
              <Ionicons
                name={s === 'dpad' ? 'apps' : 'move'}
                size={14}
                color={surface === s ? t.blue : t.textDim}
              />
              <Text style={[styles.segText, surface === s && styles.segTextActive]}>
                {s === 'dpad' ? 'D-PAD' : 'TRACKPAD'}
              </Text>
            </Pressable>
          ))}
        </View>
      )}

      <View style={[styles.controls, wide && styles.wideControls]}>
        {wide && shortcuts}
        {/* Corner keys + D-pad / trackpad. navBlock flexes to fill leftover
            height; circleArea (flex) centers the elastic circle between the two
            corner rows and is what onCircleLayout measures. */}
        <View style={styles.navBlock}>
          <View style={[styles.cornerRow,styles.cornerTop]}>
            <CornerBtn compact icon="menu" label="MENU" onPress={navMenu} />
            <CornerBtn compact icon="settings-outline" label={nav === 'tv' ? 'SETTINGS' : 'VIEW'} onPress={navSettings} />
          </View>

          <View style={styles.circleArea} onLayout={onCircleLayout}>
            {trackpad ? (
              <NavTrackpad size={circleSize} responder={trackpadResponder} />
            ) : (
              <Dpad key={hostKey(settings)+':'+nav+':'+remoteBackend}
                size={circleSize}
                onUp={navUp}
                onDown={navDown}
                onLeft={navLeft}
                onRight={navRight}
                onOk={navOk}
                // LG uses its native pointer; other TVs repeat directional keys.
                joyEnabled={!pointerPaused && (nav === 'box' || hasTvKeys)}
                onJoyMove={joystickMove}
                onJoyActive={joystickActive}
              />
            )}
          </View>

          <View style={[styles.cornerRow,styles.cornerBottom]}>
            <CornerBtn compact icon="arrow-undo" label="BACK" onPress={navBack} />
            <CornerBtn compact
              icon={nav === 'tv' ? 'home-outline' : 'logo-steam'}
              label={nav === 'tv' ? 'HOME' : 'STEAM'}
              onPress={navHome}
            />
          </View>
        </View>

        {!wide && shortcuts}

        {/* Rockers + center stack (vol | mute/blank | brightness) */}
        <View style={[styles.rockerRow, wide && styles.rockerColumn]}>
          <Rocker
            label="VOL"
            onPlus={() => tvOp('volume_up')}
            onMinus={() => tvOp('volume_down')}
          />
          <View style={styles.midStack}>
            <MidBtn
              icon={muted ? 'volume-mute' : 'volume-high'}
              label="MUTE"
              color={muted ? t.red : t.text}
              onPress={() => {
                setMuted((m) => !m);
                tvOp('mute');
              }}
            />
            {/* Both ride the gamepad Guide button, which does not exist in
                keyboard mode. Ctrl+1 / Ctrl+2 looked like Steam-menu and QAM
                bindings in one on-box trial and then failed to reproduce from
                the same state, so nothing replaces them -- a button that works
                intermittently is worse than a button that is not there. */}
            {!keyboardMode && (
              <>
                <MidBtn icon="logo-steam" label="STEAM" color={t.green} onPress={steam} />
                <MidBtn icon="ellipsis-horizontal" label="QAM" color={t.amber} onPress={qam} />
              </>
            )}
          </View>
          {hasTvKeys ? (
            <Rocker
              label="BRT"
              onPlus={() => tvKey('bright_up')}
              onMinus={() => tvKey('bright_down')}
            />
          ) : (
            !wide && <View style={styles.rockerGhost} />
          )}
        </View>

      </View>

      {/* Server-detected inputs; CEC never fabricates missing TV ports. */}
      {(sources.length > 0 || tv?.source_picker) && (
        <View style={styles.sourceRow}>
          {sources.map((s) => {
            const isBox = s.is_box || s.id === 'ops';
            return (
              <Pressable
                key={s.id}
                accessibilityRole="button"
                accessibilityLabel={`Switch TV input to ${s.label}`}
                disabled={sourceBusy || tv?.sources_loading}
                onPress={() => source(s.id)}
                style={({ pressed }) => [
                  styles.sourcePill,
                  isBox && styles.sourcePillBox,
                  pressed && styles.pressed,
                ]}>
                <Text style={[styles.sourceText, isBox && { color: t.green }]}>
                  {isBox ? 'BOX' : s.label.toUpperCase()}
                </Text>
              </Pressable>
            );
          })}
        </View>
      )}

      {tv?.sources_backend === 'cec' && !!(tv.sources_loading || sourceFeedback || tv.sources_error) && (
        <Text accessibilityLiveRegion="polite" style={[styles.sourceText, { textAlign: 'center' }]}>
          {tv.sources_loading ? 'Finding inputs…' : sourceFeedback || tv.sources_error}
        </Text>
      )}
      </ScrollView>

      {/* Keep pointer and input utilities reachable while long source names scroll. */}
      {target === 'tv' && remoteBackend === 'webos' && tv?.pointer_backends?.includes('webos') ? (
        <AirMouseControls
          quickClick
          leading={sourceTools}
          onActiveChange={onAirMouseActive}
          key={hostKey(settings) + ':lg'}
          targetKey={hostKey(settings) + ':lg'}
          available={!pointerPaused && !tvPoll.error && (!tv.pointer_stream || client.getStatus() === 'connected')}
          touchpadActive={joyActive}
          onMove={(dx, dy, current, failed) => {
            if (!current()) return;
            if (tv.pointer_stream) client.sendTvPointer('move', dx, dy, failed);
            else return api.tvPointer(settings, 'move', dx, dy, current);
          }}
          onClick={(current, failed) => {
            if (!current()) return;
            if (tv.pointer_stream) client.sendTvPointer('click', 0, 0, failed);
            else return api.tvPointer(settings, 'click', undefined, undefined, current);
          }}
          onStop={() => {
            if (tv.pointer_stream) client.sendTvPointer('stop');
            else void api.tvPointer(settings, 'stop').catch(() => {});
          }}
        />
      ) : sourceTools}

      {/* On-TV text entry (webOS / Samsung / Roku). Gated by tv.text. */}
      <Modal
        visible={textOpen}
        transparent
        animationType="fade"
        onRequestClose={closeText}>
        <Pressable style={styles.textBackdrop} onPress={closeText}>
          <Pressable style={styles.textSheet} onPress={() => {}}>
            <Text style={styles.textTitle}>Send text to the TV</Text>
            {/* webOS tells us whether a field is focused on the TV. When none
                is, nudge toward the smooth path (focusing a field auto-opens
                this keyboard); escalate to a warning once a send was refused. */}
            {canFocusPush && !fieldFocused ? (
              <Text style={noFocusHint ? styles.textHintWarn : styles.textHint}>
                {noFocusHint
                  ? 'No text field is focused on the TV. Open a search or text box there first — this keyboard pops up on its own when one is focused.'
                  : 'Tip: focus a search or text box on the TV and this keyboard opens automatically.'}
              </Text>
            ) : null}
            <TextInput
              value={textVal}
              onChangeText={setTextVal}
              placeholder="Type here…"
              placeholderTextColor={t.textFaint}
              autoFocus
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="send"
              onSubmitEditing={sendText}
              style={styles.textInput}
            />
            <View style={styles.textBtnRow}>
              <Pressable onPress={closeText} style={styles.textBtn}>
                <Text style={styles.textBtnCancel}>CANCEL</Text>
              </Pressable>
              <Pressable onPress={sendText} style={[styles.textBtn, styles.textBtnSendBg]}>
                <Text style={styles.textBtnSend}>SEND</Text>
              </Pressable>
            </View>
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

// ---- pieces ----------------------------------------------------------------

/* CornerBtn / Dpad / Rocker / MidBtn are EXPORTED so the remote-only mode's
   DirectRemoteView renders the identical controls rather than a lookalike copy
   (components/DirectRemoteView.tsx). Export-only: the box path is unchanged. */
export function CornerBtn({
  icon,
  label,
  onPress,
  compact=false,
}: {
  compact?: boolean;
  icon: IoniconName;
  label: string;
  onPress: () => void;
}) {
  const t = useTheme();
  const styles = useThemedStyles(makeStyles);
  return (
    <FeedbackButton accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={({ pressed }) => [styles.corner, compact && styles.cornerCompact, pressed && styles.pressed]}>
      <Ionicons name={icon} size={17} color={t.text} />
      <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.5}
        style={[styles.cornerText, compact && { fontSize: 8, letterSpacing: 0.5, maxWidth: '100%' }]}>{label}</Text>
    </FeedbackButton>
  );
}

// ---- OK-button joystick (hold OK -> velocity-controlled mouse) --------------

/** Hold this long on OK (without dragging) to arm the joystick. */
const JOY_HOLD_MS = 280;
/** Drag distance that arms the joystick immediately (clear pointing intent). */
const JOY_DRAG_ARM_PX = 12;
/** Finger offsets inside this radius move nothing (rest zone). */
const JOY_DEADZONE_PX = 10;
/** Send cadence for velocity frames. */
const JOY_TICK_MS = 33;
/** Pointer speed: px per tick at full deflection (scaled by sensitivity). */
const JOY_MAX_PX_PER_TICK = 34;
/** Offset (past deadzone) that counts as full deflection. */
const JOY_FULL_DEFLECT_PX = 90;
/** Releases quicker than this (that never armed) are an OK tap. */
const JOY_TAP_MS = 350;

/**
 * The circular D-pad: a light ring of four wedge buttons around a bright OK
 * disc, echoing a classic TV remote (light pad on dark chrome).
 *
 * On desktop-capable boxes the OK disc doubles as a JOYSTICK: hold it (or drag
 * off it) and the disc arms — finger offset from where you pressed becomes
 * cursor VELOCITY (deadzone + expo curve, like a laptop pointing stick). A
 * quick tap is still OK. No mode switch needed for casual pointing.
 */
export function Dpad({
  size,
  onUp,
  onDown,
  onLeft,
  onRight,
  onOk,
  joyEnabled,
  onJoyMove,
  onJoyActive,
}: {
  onUp: () => void;
  onDown: () => void;
  onLeft: () => void;
  onRight: () => void;
  onOk: () => void;
  /** Diameter of the circle (elastic, measured by the parent). */
  size: number;
  /** Arm the hold-to-point behavior (desktop boxes). */
  joyEnabled: boolean;
  /** Relative cursor move for one tick (already scaled). */
  onJoyMove: (dx: number, dy: number) => void;
  /** Joystick armed/released — the parent locks page scrolling while armed. */
  onJoyActive: (active: boolean) => void;
}) {
  const t = useTheme();
  const styles = useThemedStyles(makeStyles);
  const sens = usePref('trackpadSensitivity');
  const [joy, setJoy] = useState(false);
  const dim = usePref('mutedRemoteDpad') && relLum(t.bg) < 0.5;
  const geo = dpadGeometry(size);

  // All gesture state in refs: the responder is created once.
  const st = React.useRef({
    joy: false,
    t0: 0,
    offX: 0,
    offY: 0,
    holdTimer: null as ReturnType<typeof setTimeout> | null,
    tick: null as ReturnType<typeof setInterval> | null,
  });
  const cb = React.useRef({ onOk, onJoyMove, onJoyActive, joyEnabled, sens });
  cb.current = { onOk, onJoyMove, onJoyActive, joyEnabled, sens };

  const arm = React.useCallback(() => {
    const s = st.current;
    if (s.joy) return;
    s.joy = true;
    setJoy(true);
    hapticLight();
    cb.current.onJoyActive(true);
    s.tick = setInterval(() => {
      const m = Math.hypot(s.offX, s.offY);
      if (m <= JOY_DEADZONE_PX) return;
      // Expo response: gentle near center, fast at full deflection.
      const norm = Math.min((m - JOY_DEADZONE_PX) / JOY_FULL_DEFLECT_PX, 1);
      const speed = Math.pow(norm, 1.6) * JOY_MAX_PX_PER_TICK * cb.current.sens;
      cb.current.onJoyMove((s.offX / m) * speed, (s.offY / m) * speed);
    }, JOY_TICK_MS);
  }, []);

  const disarm = React.useCallback(() => {
    const s = st.current;
    if (s.holdTimer) {
      clearTimeout(s.holdTimer);
      s.holdTimer = null;
    }
    if (s.tick) {
      clearInterval(s.tick);
      s.tick = null;
    }
    if (s.joy) {
      s.joy = false;
      setJoy(false);
      cb.current.onJoyActive(false);
    }
  }, []);

  // Never leak the tick loop (unmount mid-hold, box switch, tab change).
  React.useEffect(() => {const sub=AppState.addEventListener('change',state=>{if(state!=='active')disarm();});return()=>{sub.remove();disarm();};},[disarm]);
  useFocusEffect(useCallback(()=>()=>disarm(),[disarm]));
  React.useEffect(()=>{if(!joyEnabled)disarm();},[joyEnabled,disarm]);

  const okResponder = React.useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      // Inside a ScrollView: once the OK disc owns the touch, keep it — the
      // same gesture theft that broke the trackpad face would break the hold.
      onPanResponderTerminationRequest: () => false,
      onShouldBlockNativeResponder: () => true,
      onPanResponderGrant: () => {
        const s = st.current;
        s.t0 = Date.now();
        s.offX = 0;
        s.offY = 0;
        if (cb.current.joyEnabled) {
          s.holdTimer = setTimeout(arm, JOY_HOLD_MS);
        }
      },
      onPanResponderMove: (_e, g) => {
        const s = st.current;
        s.offX = g.dx;
        s.offY = g.dy;
        if (
          !s.joy &&
          cb.current.joyEnabled &&
          Math.hypot(g.dx, g.dy) > JOY_DRAG_ARM_PX
        ) {
          arm();
        }
      },
      onPanResponderRelease: () => {
        const s = st.current;
        const wasJoy = s.joy;
        const quick = Date.now() - s.t0 < JOY_TAP_MS;
        disarm();
        if (!wasJoy && quick) cb.current.onOk();
      },
      onPanResponderTerminate: () => disarm(),
    }),
  ).current;

  const chevron = Math.round(size * 0.13);
  return (
    <View style={[styles.dpad, geo.disc, dim && styles.dimDisc]}>
      <Pressable onPress={onUp} style={({ pressed }) => [styles.wedge, geo.wedge, geo.wedgeUp, pressed && styles.wedgePressed]}>
        <Ionicons name="chevron-up" size={chevron} color="#0b1220" />
      </Pressable>
      <Pressable onPress={onDown} style={({ pressed }) => [styles.wedge, geo.wedge, geo.wedgeDown, pressed && styles.wedgePressed]}>
        <Ionicons name="chevron-down" size={chevron} color="#0b1220" />
      </Pressable>
      <Pressable onPress={onLeft} style={({ pressed }) => [styles.wedge, geo.wedge, geo.wedgeLeft, pressed && styles.wedgePressed]}>
        <Ionicons name="chevron-back" size={chevron} color="#0b1220" />
      </Pressable>
      <Pressable onPress={onRight} style={({ pressed }) => [styles.wedge, geo.wedge, geo.wedgeRight, pressed && styles.wedgePressed]}>
        <Ionicons name="chevron-forward" size={chevron} color="#0b1220" />
      </Pressable>
      <View {...okResponder.panHandlers} accessible accessibilityRole="button" accessibilityLabel={joyEnabled?"OK. Hold and drag for joystick control":"OK"} onAccessibilityTap={onOk} style={[styles.ok, geo.ok, dim && styles.dimOk, joy && styles.okJoy]}>
        {/* Keep the touch target mounted when the label changes mid-drag. */}
        <View pointerEvents="none">
          {joy ? (
            <Ionicons name="move" size={Math.round(size * 0.15)} color={t.onAccent} />
          ) : (
            <Text style={[styles.okText, { fontSize: Math.round(size * 0.1) }]}>OK</Text>
          )}
        </View>
      </View>
    </View>
  );
}

/** Circle geometry derived from the elastic diameter: the disc, the four wedge
 *  hit-areas around the rim, and the OK disc in the center. */
function dpadGeometry(size: number) {
  const wedge = Math.round(size * 0.34);
  const ok = Math.round(size * 0.4);
  const mid = (size - wedge) / 2;
  return {
    disc: { width: size, height: size, borderRadius: size / 2 },
    wedge: { width: wedge, height: wedge, borderRadius: wedge / 2 },
    wedgeUp: { top: 4, left: mid },
    wedgeDown: { bottom: 4, left: mid },
    wedgeLeft: { left: 4, top: mid },
    wedgeRight: { right: 4, top: mid },
    ok: {
      width: ok,
      height: ok,
      borderRadius: ok / 2,
      left: (size - ok) / 2,
      top: (size - ok) / 2,
    },
  };
}

/**
 * Trackpad face of the nav circle: same footprint as the D-pad, but the whole
 * disc is a relative-mouse surface (drag=pointer, tap=click, two-finger tap=
 * right-click, two-finger drag=scroll).
 */
function NavTrackpad({ size, responder }: { size: number; responder: PanResponderInstance }) {
  const styles = useThemedStyles(makeStyles);
  const hints = usePref('padHints');
  return (
    <View
      style={[styles.dpad, styles.navTrack, { width: size, height: size, borderRadius: size / 2 }]}
      {...responder.panHandlers}>
      <Ionicons name="move" size={Math.round(size * 0.14)} color="rgba(11,18,32,0.35)" />
      {hints && size >= 150 && (
        <Text style={styles.navTrackHint}>drag · tap = click{'\n'}2-finger: right / scroll</Text>
      )}
    </View>
  );
}

function DeskBtn({
  icon,
  label,
  onPress,
}: {
  icon: IoniconName;
  label: string;
  onPress: () => void;
}) {
  const t = useTheme();
  const styles = useThemedStyles(makeStyles);
  return (
    <FeedbackButton onPress={onPress} style={({ pressed }) => [styles.desk, pressed && styles.pressed]}>
      <Ionicons name={icon} size={17} color={t.text} />
      <Text style={styles.deskText}>{label}</Text>
    </FeedbackButton>
  );
}

export function Rocker({
  label,
  onPlus,
  onMinus,
}: {
  label: string;
  onPlus: () => void;
  onMinus: () => void;
}) {
  const t = useTheme();
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.rocker}>
      <FeedbackButton radius={999} onPress={onPlus} style={({ pressed }) => [styles.rockerBtn, pressed && styles.pressed]}>
        <Ionicons name="add" size={26} color={t.text} />
      </FeedbackButton>
      <Text style={styles.rockerLabel}>{label}</Text>
      <FeedbackButton radius={999} onPress={onMinus} style={({ pressed }) => [styles.rockerBtn, pressed && styles.pressed]}>
        <Ionicons name="remove" size={26} color={t.text} />
      </FeedbackButton>
    </View>
  );
}

export function MidBtn({
  icon,
  label,
  color,
  onPress,
}: {
  icon: IoniconName;
  label: string;
  color: string;
  onPress: () => void;
}) {
  const styles = useThemedStyles(makeStyles);
  return (
    <FeedbackButton onPress={onPress} style={({ pressed }) => [styles.mid, pressed && styles.pressed]}>
      <Ionicons name={icon} size={18} color={color} />
      <Text style={[styles.midText, { color }]}>{label}</Text>
    </FeedbackButton>
  );
}

// ---- styles ----------------------------------------------------------------

const makeStyles = (t: Palette) => StyleSheet.create({
  // Grow the navigation area when space permits. Short windows can scroll
  // the remaining rows above the keyboard bar.
  root: { flexGrow: 1, gap: 6, paddingBottom: 6 },
  pressed: { opacity: 0.6 },

  targetRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  remoteChoices: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  inputMenuBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44,
    paddingHorizontal: 10, borderRadius: 10, backgroundColor: t.card,
    borderWidth: 1, borderColor: t.cardBorder },
  targetSeg: {
    flex: 1,
    flexDirection: 'row',
    gap: 2,
    padding: 2,
    borderRadius: 10,
    backgroundColor: t.inset,
    borderWidth: 1,
    borderColor: t.cardBorder,
  },
  surfaceSeg: {
    flexDirection: 'row',
    gap: 2,
    padding: 2,
    borderRadius: 10,
    backgroundColor: t.inset,
    borderWidth: 1,
    borderColor: t.cardBorder,
  },
  seg: {
    flex: 1,
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 9,
    borderRadius: 8,
    alignItems: 'center',
  },
  segActive: { backgroundColor: t.card, borderWidth: 1, borderColor: t.blue },
  segText: { textAlign: 'center', flexShrink: 1, color: t.textDim, fontSize: 12, fontWeight: '700', fontFamily: mono },
  segTextActive: { color: t.blue },
  pwr: {
    width: 44,
    height: 40,
    borderRadius: 10,
    backgroundColor: t.card,
    borderWidth: 1,
    borderColor: t.red + '80',
    alignItems: 'center',
    justifyContent: 'center',
  },
  // Neutral sibling of `pwr` for non-power icon buttons (SOURCE, keypad) — same
  // footprint, plain card border instead of the power button's red one so they
  // don't read as "danger".
  iconBtn: {
    width: 44,
    height: 40,
    borderRadius: 10,
    backgroundColor: t.card,
    borderWidth: 1,
    borderColor: t.cardBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },

  controls: { flexGrow: 1, gap: 6 },
  wideControls: { flexDirection: 'row', gap: 12 },
  shortcutColumn: { width: 160, alignSelf: 'center' },
  rockerColumn: { alignSelf: 'center' },
  navBlock: { flex: 1, gap: 6, minHeight: 190 },
  circleArea: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  cornerRow: { flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: 8 },
  cornerTop: {position:'absolute',top:0,left:0,right:0,zIndex:2},
  cornerBottom: {position:'absolute',bottom:0,left:0,right:0,zIndex:2},
  cornerCompact: {width:56,minWidth:56,height:44,minHeight:44,paddingHorizontal:4,paddingVertical:4,gap:0},
  corner: {
    minWidth: 92,
    alignItems: 'center',
    gap: 3,
    paddingVertical: 6,
    minHeight:44,
    paddingHorizontal: 12,
    borderRadius: 12,
    backgroundColor: t.card,
    borderWidth: 1,
    borderColor: t.cardBorder,
  },
  cornerText: {
    color: t.textDim,
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 1,
    fontFamily: mono,
  },

  // Base disc styling; width/height/radius come from dpadGeometry(size).
  dpad: {
    backgroundColor: '#e8edf6',
    alignSelf: 'center',
  },
  dimDisc: { backgroundColor: '#8998ad' },
  dimOk: { backgroundColor: '#a8b5c7' },
  wedge: {
    position: 'absolute',
    alignItems: 'center',
    justifyContent: 'center',
  },
  wedgePressed: { backgroundColor: 'rgba(11,18,32,0.12)' },
  ok: {
    position: 'absolute',
    backgroundColor: '#f8fafc',
    borderWidth: 4,
    borderColor: '#0b1220',
    alignItems: 'center',
    justifyContent: 'center',
  },
  okPressed: { backgroundColor: '#cbd5e1' },
  okText: { color: '#0b1220', fontWeight: '800', fontFamily: mono },
  // OK disc while the hold-to-point joystick is armed.
  okJoy: { backgroundColor: t.blue, borderColor: t.blue },

  // Trackpad face of the nav circle (same disc, different surface).
  navTrack: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  navTrackHint: {
    color: 'rgba(11,18,32,0.45)',
    fontSize: 11,
    fontFamily: mono,
    textAlign: 'center',
    lineHeight: 16,
  },

  // Desktop cluster (Plasma desktop boxes only).
  deskCluster: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 8 },
  desk: {
    minWidth: 64,
    alignItems: 'center',
    gap: 3,
    paddingVertical: 10,
    paddingHorizontal: 10,
    borderRadius: 12,
    backgroundColor: t.card,
    borderWidth: 1,
    borderColor: t.cardBorder,
  },
  deskText: {
    color: t.textDim,
    fontSize: 9,
    fontWeight: '800',
    letterSpacing: 0.8,
    fontFamily: mono,
  },

  rockerRow: { flexDirection: 'row', justifyContent: 'center', gap: 12 },
  rocker: {
    width: 84,
    borderRadius: 42,
    backgroundColor: t.card,
    borderWidth: 1,
    borderColor: t.cardBorder,
    alignItems: 'center',
    paddingVertical: 6,
  },
  rockerGhost: { width: 84 },
  rockerBtn: {
    width: 72,
    height: 58,
    borderRadius: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rockerLabel: {
    color: t.textDim,
    fontSize: 13,
    fontWeight: '800',
    letterSpacing: 1,
    fontFamily: mono,
    paddingVertical: 4,
  },
  midStack: { justifyContent: 'space-between', gap: 8 },
  mid: {
    width: 108,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    paddingVertical: 13,
    borderRadius: 12,
    backgroundColor: t.card,
    borderWidth: 1,
    borderColor: t.cardBorder,
  },
  midText: { fontSize: 11, fontWeight: '800', letterSpacing: 0.5, fontFamily: mono },

  sourceRow: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 8 },
  sourceTools: { flexDirection: 'row', justifyContent: 'center' },
  sourceTool: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  sourcePill: {
    minHeight: 44,
    justifyContent: 'center',
    maxWidth: '100%',
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 10,
    backgroundColor: t.card,
    borderWidth: 1,
    borderColor: t.cardBorder,
  },
  sourcePillBox: { borderColor: t.green + '80' },
  sourceText: {
    color: t.textDim,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.5,
    fontFamily: mono,
  },
  textBackdrop: {
    flex: 1,
    backgroundColor: '#000a',
    justifyContent: 'center',
    padding: 24,
  },
  textSheet: {
    backgroundColor: t.card,
    borderColor: t.cardBorder,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 14,
    padding: 16,
    gap: 12,
  },
  textTitle: { color: t.text, fontSize: 15, fontWeight: '700' },
  textHint: { color: t.textDim, fontSize: 12, lineHeight: 17 },
  textHintWarn: { color: t.amber, fontSize: 12, lineHeight: 17, fontWeight: '600' },
  textInput: {
    backgroundColor: t.inset,
    borderColor: t.cardBorder,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 11,
    color: t.text,
    fontSize: 16,
  },
  textBtnRow: { flexDirection: 'row', gap: 10 },
  textBtn: {
    flex: 1,
    borderRadius: 10,
    paddingVertical: 11,
    alignItems: 'center',
    backgroundColor: t.inset,
  },
  textBtnSendBg: { backgroundColor: t.blue },
  textBtnCancel: { color: t.textDim, fontWeight: '700', fontSize: 13 },
  textBtnSend: { color: t.onAccent, fontWeight: '800', fontSize: 13 },
});
