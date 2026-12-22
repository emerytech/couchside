import { FeedbackButton } from '@/components/ControlMotion';
import Ionicons from '@expo/vector-icons/Ionicons';
import React from 'react';
import { ActivityIndicator, Alert, Modal, Platform, PanResponder, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useConfirm } from './ConfirmDialog';
import { CouchModeSheet } from '@/components/CouchModeSheet';
import { ControllerWakeSheet } from '@/components/ControllerWakeSheet';
import { ScreensaverSheet } from '@/components/ScreensaverSheet';
import { SleepTimerSheet } from '@/components/SleepTimerSheet';
import { usePoll } from '@/hooks/usePoll';
import { api, Displays, hostKey, PowerSchedule, Screensaver, Status, Tv, TvOp, UsbWakeState, VolumeTarget } from '@/lib/api';
import { hapticError, hapticLight, hapticSuccess } from '@/lib/haptics';
import { getPref, usePref } from '@/lib/prefs';
import { connFromBox } from '@/lib/boxConn';
import { useBoxes, useSettings } from '@/lib/SettingsContext';
import { mono, useTheme, useThemedStyles } from '@/lib/theme';
import type { Palette } from '@/lib/theme';
import { sendWol, wolAvailable } from '@/lib/wol';
import { useReducedMotion } from '@/lib/skin/motion';

type IoniconName = React.ComponentProps<typeof Ionicons>['name'];

const STEP_PX = 14; // jog mode: horizontal drag distance per one volume step
const STEP_MIN_MS = 55; // jog mode: floor between fired steps

/**
 * Volume slider revealed by holding the mute button. Two behaviors:
 *
 * Absolute (level != null — box volume, which the agent can read and set):
 * a real 0-100 slider. The thumb sits at the current level, drag it anywhere
 * and on release the agent converges the box volume to that percentage (media
 * key steps, so Game Mode shows its OSD). It stays where you put it.
 *
 * Jog (level == null — TV/CEC volume, no trustworthy readback): dragging fires
 * relative volume steps in the drag direction and the thumb springs back to
 * center on release.
 */
function VolumeSlider({
  level,
  onSet,
  onStep,
  onDone,
}: {
  level: number | null;
  onSet: (pct: number) => void;
  onStep: (dir: 1 | -1) => void;
  onDone: () => void;
}) {
  const t = useTheme();
  const styles = useThemedStyles(makeStyles);
  const absolute = level != null;
  const [w, setW] = React.useState(0);
  const [frac, setFrac] = React.useState(absolute ? level / 100 : 0.5);
  const dragging = React.useRef(false);
  const fracRef = React.useRef(frac);
  fracRef.current = frac;
  // Jog-mode accumulators.
  const acc = React.useRef(0);
  const lastX = React.useRef<number | null>(null);
  const lastFire = React.useRef(0);

  // Follow the polled level while the finger is up (absolute mode only), so an
  // out-of-band change (volume rocker on the box) moves the thumb too. Skipped
  // for a short window after a release: an ambient poll tick can read the
  // agent mid-convergence and would briefly snap the thumb to a stale level.
  const settleUntil = React.useRef(0);
  React.useEffect(() => {
    if (absolute && !dragging.current && Date.now() >= settleUntil.current) {
      setFrac(level / 100);
    }
  }, [absolute, level]);

  const fireJog = React.useCallback(
    (x: number) => {
      if (lastX.current == null) {
        lastX.current = x;
        return;
      }
      acc.current += x - lastX.current;
      lastX.current = x;
      const now = Date.now();
      if (now - lastFire.current < STEP_MIN_MS) return;
      const steps = Math.trunc(acc.current / STEP_PX);
      if (steps === 0) return;
      const dir: 1 | -1 = steps > 0 ? 1 : -1;
      const n = Math.min(Math.abs(steps), 4);
      for (let i = 0; i < n; i++) onStep(dir);
      acc.current -= dir * STEP_PX * n;
      lastFire.current = now;
    },
    [onStep],
  );

  const end = React.useCallback(() => {
    dragging.current = false;
    if (absolute) {
      // No onDone() here: an immediate /api/tv refresh would race the agent's
      // still-converging volume loop and snap the thumb back to a stale level.
      // onSet's caller refreshes after the POST resolves (the agent replies
      // with the final level), which is the correct sync point.
      settleUntil.current = Date.now() + 2500;
      onSet(Math.round(fracRef.current * 100));
    } else {
      lastX.current = null;
      acc.current = 0;
      setFrac(0.5);
      onDone();
    }
  }, [absolute, onSet, onDone]);

  const pan = React.useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderGrant: (e) => {
          dragging.current = true;
          const x = e.nativeEvent.locationX;
          if (absolute) {
            if (w > 0) setFrac(Math.max(0, Math.min(1, x / w)));
          } else {
            lastX.current = x;
            acc.current = 0;
            if (w > 0) setFrac(Math.max(0, Math.min(1, x / w)));
          }
        },
        onPanResponderMove: (e) => {
          const x = e.nativeEvent.locationX;
          if (w > 0) setFrac(Math.max(0, Math.min(1, x / w)));
          if (!absolute) fireJog(x);
        },
        onPanResponderRelease: end,
        onPanResponderTerminate: end,
      }),
    [w, absolute, fireJog, end],
  );

  return (
    <View style={styles.sliderRow}>
      <Ionicons name="volume-low" size={18} color={t.textDim} />
      <View
        style={styles.sliderTrack}
        onLayout={(e) => setW(e.nativeEvent.layout.width)}
        {...pan.panHandlers}>
        {absolute && (
          <View pointerEvents="none" style={[styles.sliderFill, { width: `${frac * 100}%` }]} />
        )}
        <View pointerEvents="none" style={[styles.sliderThumb, { left: `${frac * 100}%` }]} />
      </View>
      {absolute ? (
        <Text style={styles.sliderPct}>{Math.round(frac * 100)}</Text>
      ) : (
        <Ionicons name="volume-high" size={18} color={t.textDim} />
      )}
    </View>
  );
}

/**
 * Power + volume controls for the header row (right of the box picker). A
 * compact trigger opens a dropdown (like the box switcher) with big buttons:
 * box power that adapts to reachability (suspend while up, Wake-on-LAN once
 * offline, blocked on WiFi), and volume/mute when the agent reports a backend.
 * Self-contained (own status poll + probes); renders nothing when there is
 * nothing to control.
 */
/**
 * `compact` is set by BoxSwitcher when the measured header row is too narrow to
 * fit both this chip's label and the box name (see the note there). It drops the
 * chip's words, never its icon — the name is the box's identity, and the icon
 * already distinguishes Game Mode from Desktop Mode.
 */
export function RemotePowerBar({ compact = false }: { compact?: boolean }) {
  const t = useTheme();
  const styles = useThemedStyles(makeStyles);
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const reducedMotion = useReducedMotion();
  const confirm = useConfirm();
  const { settings, ready, update } = useSettings();
  // Other boxes in the fleet are potential Wake-on-LAN relays: iOS blocks UDP
  // for apps, so an awake box must broadcast the magic packet for a sleeping one.
  const { boxes, activeBoxId } = useBoxes();
  const configured = settings.host.trim().length > 0;
  const [open, setOpen] = React.useState(false);
  const [sliderOpen, setSliderOpen] = React.useState(false);
  // Collapse the hold-to-reveal volume slider whenever the dropdown closes.
  React.useEffect(() => {
    if (!open) setSliderOpen(false);
  }, [open]);

  const statusInterval = usePref('statusIntervalMs');
  // hostKey as resetKey: usePoll guarantees `status.data` always belongs to
  // the CURRENT box (cleared on switch, in-flight results for the old box
  // discarded). The learners below persist onto the active box, and this bar
  // is mounted once per tab screen — without that guarantee a stale instance
  // once mis-attributed one box's data to another and the competing writes
  // ping-ponged forever ("Maximum update depth exceeded").
  const boxKey = hostKey(settings);
  const status = usePoll<Status>(
    () => api.status(settings), statusInterval, ready && configured, boxKey);
  const s = status.data;
  const reachable = configured && status.error == null && s != null;

  // Address/MAC learning belongs to the single tab-layout useCapsSync poll.
  // Per-tab snapshots can disagree on a dual-interface box and must not
  // write each other back into Settings on every render.

  // Learn + persist the box's capability summary from status (agent >= 2.8.2),
  // so the tab bar can hide gaming tabs on a server box immediately on next
  // launch. Value-equality gate (caps is a fresh object every poll) so it
  // writes storage once per real change, not once per poll.
  // The caps learner USED TO LIVE HERE and has moved to useCapsSync (KI-054).
  //
  // Having two of them was a hang. This component polls status every 8s and
  // useCapsSync polls it every 30s, so each held its own snapshot; whenever
  // those two snapshots disagreed about a SESSION-VOLATILE cap -- `desktop`,
  // which flips on every Game Mode <-> desktop switch -- each write set
  // settings.caps to its own view, which made the OTHER learner's
  // value-equality check false, and it wrote straight back from its stale
  // snapshot. Neither had to refetch for that to continue, so the two ran a
  // synchronous write loop at render speed until they happened to refetch and
  // agree, which at a 30s cadence is a very long time.
  //
  // Measured against a mock whose `desktop` flipped on a timer:
  //   [KI-054] capsEqual=false; diffs=desktop: box=false stored=true
  //   [KI-054] capsEqual=false; diffs=desktop: box=true  stored=false
  // -- one key, alternating, exactly the two writers fighting. On real
  // hardware (bazzite, a live session switch) it produced "Maximum update
  // depth exceeded" and pinned the JS thread for 8+ minutes: the app stopped
  // polling the box 4 seconds after the switch and never recovered, which is
  // the trackpad-dies-after-a-session-switch report (KI-053).
  //
  // ONE writer, always mounted, is the invariant. Do not re-add a second one
  // here or anywhere else -- the fix is not "add a better guard", it is that
  // two independent writers of the same persisted value cannot both be right.

  // TV/audio backend + mute state. Polled (not probed once per connect) so the
  // mute indicator self-heals when the box is muted out of band (controller,
  // keyboard, a stale seed), and a TV backend appearing/disappearing shows up
  // without a reconnect. api.tv 404s when there is no backend, which surfaces
  // as tvPoll.error, so tv stays null there.
  const tvPoll = usePoll<Tv>(() => api.tv(settings), 5000, reachable, boxKey);
  const refreshTv = tvPoll.refresh;
  const tv = reachable && tvPoll.error == null && tvPoll.data?.available ? tvPoll.data : null;
  const muted = tv?.muted ?? null;

  // Sleep timer + wake schedule (agent >= 2.8.1). Probe-and-appear: null on an
  // older agent, so the sleep-timer entry stays hidden.
  const schedulePoll = usePoll<PowerSchedule | null>(
    () => api.powerSchedule(settings),
    15000,
    reachable,
    boxKey,
  );
  const schedule = reachable ? schedulePoll.data ?? null : null;
  const [sleepOpen, setSleepOpen] = React.useState(false);

  // Aerial screensaver (agent >= 2.8.4, gamescope boxes). Probe-and-appear:
  // null hides the row; caps.screensaver === false skips the request entirely.
  const saverPoll = usePoll<Screensaver | null>(
    () => api.screensaver(settings),
    15000,
    reachable,
    boxKey,
  );
  const saver = reachable ? saverPoll.data ?? null : null;
  const [saverOpen, setSaverOpen] = React.useState(false);

  // USB wake sources (agent >= 2.9.111, cap usbwake). Gated on the cap, which the
  // agent only sets when there ARE wake devices AND a helper new enough to arm
  // them — so this list is fetched only where arming actually works.
  const wakePoll = usePoll<UsbWakeState | null>(
    () => api.usbWake(settings),
    15000,
    reachable && settings.caps?.usbwake === true,
    boxKey,
  );
  const wakeDevices = (reachable && wakePoll.data?.devices) || [];
  const [wakeOpen, setWakeOpen] = React.useState(false);

  // Couch Mode displays (agent >= 2.9, SteamOS/Bazzite desktop w/ TV). Probe-
  // and-appear: null hides the header button; caps.couchmode === false skips it.
  const displaysPoll = usePoll<Displays | null>(
    () => api.displays(settings),
    15000,
    reachable,
    boxKey,
  );
  const displays = reachable ? displaysPoll.data ?? null : null;
  const [couchOpen, setCouchOpen] = React.useState(false);
  // MUST live up here with the other hooks, NOT beside hasBigPicture below:
  // there is an early `if (!ready || !configured) return null` between the two
  // spots, so a hook declared after it runs on some renders and not others —
  // React error #310 ("rendered more hooks than during the previous render"),
  // which crashed the whole screen to an error boundary. Caught in the harness
  // against a real box before this ever reached a build.
  const [bpBusy, setBpBusy] = React.useState(false);
  // What WE last told Big Picture to do — NOT a claim about the box's state.
  // "is Big Picture on screen" is genuinely unprobeable (steamwebhelper carries
  // the -gamepadui flag whether it is up or closed), so the agent reports no
  // session for this tier and a real toggle would have to guess.
  //
  // This is the same OPTIMISTIC pattern sessionOverride uses below: it reflects
  // our own last successful command, which we DO know. That earns a visible
  // "Exit Big Picture" label instead of an invisible long-press — the first
  // version shipped tap-to-open with the exit hidden behind a gesture nothing
  // on screen mentioned, which is not a feature (owner feedback, 2026-08-01).
  //
  // If it is ever wrong (someone exits on the box itself), the cost is one
  // wasted tap that sends a close the box treats as a no-op — unlike KI-047,
  // which advertised a session that did not exist and blocked the real action.
  const [bpOpened, setBpOpened] = React.useState(false);
  // Live box identity for the in-flight guards below. A ref, NOT the closure's
  // `settings`: the handler closes over the box it was rendered for, so
  // comparing `sentTo === hostKey(settings)` inside the closure compares box A
  // with box A and always passes — a guard that guards nothing. (Caught in
  // self-review minutes after writing exactly that.) The ref is reassigned
  // every render, so at resolution time it holds whichever box is active NOW.
  const bpBoxRef = React.useRef('');
  bpBoxRef.current = boxKey;
  // Our optimism is about ONE box: switching boxes must clear it, or the new
  // box's button would claim Big Picture is open because the PREVIOUS one was.
  // Declared here, above the early `return null` — putting it lower crashed
  // the bar with React #310 once already, and I repeated the mistake writing
  // this very effect. Every hook in this component belongs above that line.
  React.useEffect(() => {
    setBpOpened(false);
  }, [boxKey]);
  // Optimistic session: the couch-mode POST response already says which
  // session the box is entering, and the box goes briefly unreachable during
  // the switch (Game Mode can drop .local resolution), so waiting on the poll
  // left the button stale. Show the known target now; the next successful
  // displays poll is the source of truth again.
  const [sessionOverride, setSessionOverride] =
    React.useState<'gamescope' | 'desktop' | null>(null);
  const polledSession = displaysPoll.data?.session;
  React.useEffect(() => {
    if (polledSession != null) setSessionOverride(null);
  }, [polledSession]);

  // Suspend-action availability, once per connect (agent >= 2.6 with the rule).
  //
  // KEYED TO THE BOX, NOT TO `settings`. This effect used to depend on the
  // whole settings object and cancel its request in cleanup. Settings is
  // rebuilt whenever anything about the box is saved, and the learners save
  // right after a box answers — so the probe was cancelled ~30ms after it was
  // sent, the re-run saw "already probed" and asked nothing, and the answer
  // (which listed suspend) was thrown away. Suspend vanished from the menu
  // until the box next dropped offline. Measured in the harness, 2026-10-04.
  //
  // So: an answer applies unless a NEWER probe superseded it (box switch or a
  // reconnect), the answer remembers which box it is for, and a failed probe
  // clears itself so the next successful status poll asks again. Until then
  // the button stays hidden — degrade closed, never offer a dead action.
  const [suspendFor, setSuspendFor] = React.useState<{ key: string; ok: boolean } | null>(null);
  const hasSuspend = suspendFor?.key === boxKey && suspendFor.ok;
  const suspendProbe = React.useRef<{ key: string } | null>(null);
  const settingsRef = React.useRef(settings);
  settingsRef.current = settings;
  React.useEffect(() => {
    if (!reachable) {
      suspendProbe.current = null;
      return;
    }
    if (suspendProbe.current?.key === boxKey) return; // asked (or asking) this box already
    const mine = { key: boxKey };
    suspendProbe.current = mine;
    api
      .actions(settingsRef.current)
      .then((r) => {
        if (suspendProbe.current === mine) {
          setSuspendFor({ key: mine.key, ok: r.actions.some((a) => a.id === 'suspend') });
        }
      })
      .catch(() => {
        if (suspendProbe.current === mine) {
          setSuspendFor({ key: mine.key, ok: false });
          suspendProbe.current = null;
        }
      });
    // status.lastSuccess re-runs this after a failed probe, which is what
    // retries it; with a probe already done or in flight it returns at once.
  }, [reachable, boxKey, status.lastSuccess]);

  const [busy, setBusy] = React.useState(false);
  const [sourceFeedback, setSourceFeedback] = React.useState('');
  React.useEffect(() => setSourceFeedback(''), [boxKey]);
  const [wakePhase, setWakePhase] = React.useState<'idle' | 'sending' | 'waiting' | 'awake' | 'timeout' | 'failed'>('idle');
  const [wakeDetail, setWakeDetail] = React.useState('');
  const [wakeStarted, setWakeStarted] = React.useState(0);
  const [wakeElapsed, setWakeElapsed] = React.useState(0);
  const wakeRun = React.useRef(0);
  const waking = wakePhase === 'sending' || wakePhase === 'waiting';
  React.useEffect(() => {
    wakeRun.current++;
    setWakePhase('idle');
    return () => { wakeRun.current++; };
  }, [boxKey]);
  React.useEffect(() => {
    if (!waking) return;
    const tick = () => {
      const elapsed = Math.floor((Date.now() - wakeStarted) / 1000);
      setWakeElapsed(elapsed);
      if (elapsed >= 90) {
        wakeRun.current++;
        setWakePhase('timeout');
        setWakeDetail('No response yet. The box may still be starting. Check its power and network, then retry.');
        hapticError();
      }
    };
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [waking, wakeStarted]);
  React.useEffect(() => {
    // Clear prior success when the box sleeps again; never show awake offline.
    if (wakePhase === 'awake' && !reachable) {
      setWakePhase('idle');
      return;
    }
    // Also recognize a late response after timeout, without resending packets.
    // A fresh successful response confirms the box, not a UDP send callback.
    if (wakePhase === 'idle' || wakePhase === 'awake' || !reachable || status.dataKey !== boxKey ||
        status.lastSuccess == null || status.lastSuccess <= wakeStarted) return;
    wakeRun.current++;
    setWakePhase('awake');
    setWakeDetail('The box is online and responding.');
    hapticSuccess();
  }, [wakePhase, reachable, status.dataKey, status.lastSuccess, boxKey, wakeStarted]);

  // Where volume actually goes. Declared HERE, above the senders, because
  // hiding the TV target has to bind at the SEND sites too — hiding the segment
  // alone would strand anyone whose stored target was already 'tv': volume would
  // keep going to the TV with no control left on screen to change it.
  const hideTvVol = usePref('hideTvVolume');
  const volumeTarget: VolumeTarget = hideTvVol ? 'box' : settings.volumeTarget ?? 'box';

  const sendTv = React.useCallback(
    async (op: TvOp) => {
      hapticLight();
      setBusy(true);
      try {
        await api.tvSend(settings, op, volumeTarget);
        // Volume keys can clear the mute flag (dropping to 0 sets it), so
        // re-read state now rather than waiting out the poll tick.
        refreshTv();
      } catch {
        hapticError();
      } finally {
        setBusy(false);
      }
    },
    [settings, refreshTv],
  );

  // TV power goes to the panel/CEC backend regardless of the volume target
  // (the agent ignores target for power ops).
  const sendPower = React.useCallback(
    async (op: 'power_on' | 'power_off') => {
      hapticLight();
      setBusy(true);
      try {
        await api.tvSend(settings, op);
        // The TV gives no on-screen confirmation of a power command, so buzz.
        hapticSuccess();
      } catch {
        hapticError();
      } finally {
        setBusy(false);
      }
    },
    [settings],
  );

  // Fire-and-forget volume step for the drag slider. Deliberately bypasses the
  // `busy` flag (toggling it per step would flicker every other button) and the
  // per-op mute refresh; the slider refreshes mute once, on release (onDone).
  // Absolute set for the slider (box target only — the box level is the one
  // the agent can actually read back; panel readback is untrustworthy).
  const setVolume = React.useCallback(
    (pct: number) => {
      void api
        .tvSetVolume(settings, pct, 'box')
        .then(() => refreshTv())
        .catch(() => hapticError());
    },
    [settings, refreshTv],
  );

  const stepErrAt = React.useRef(0);
  const stepVolume = React.useCallback(
    (dir: 1 | -1) => {
      void api
        .tvSend(settings, dir > 0 ? 'volume_up' : 'volume_down', volumeTarget)
        .catch(() => {
          // Fire-and-forget, but don't fail totally silently: buzz at most once
          // every ~1.5s so a drag against an offline box gives some feedback.
          const now = Date.now();
          if (now - stepErrAt.current > 1500) {
            stepErrAt.current = now;
            hapticError();
          }
        });
    },
    [settings],
  );

  // Jump the panel's input back to the box's OPS slot (RS-232 panel only).
  const onSwitchToBox = React.useCallback(async () => {
    hapticLight();
    setBusy(true);
    try {
      await api.tvSource(settings);
      hapticSuccess();
    } catch {
      hapticError();
    } finally {
      setBusy(false);
    }
  }, [settings]);

  // Blank/unblank the panel without cutting power, so the box keeps running
  // (RS-232 panel only — on an OPS display, real power-off would kill the box).
  const onBlankScreen = React.useCallback(async () => {
    hapticLight();
    setBusy(true);
    try {
      await api.tvScreenToggle(settings);
      hapticSuccess();
    } catch {
      hapticError();
    } finally {
      setBusy(false);
    }
  }, [settings]);

  // Request a panel/CEC source. Transmission alone does not confirm TV routing.
  const onSelectSource = React.useCallback(
    async (id: string) => {
      hapticLight();
      setBusy(true);
      try {
        const result = await api.tvSelectSource(settings, id);
        if (!result.ok) throw new Error(result.stderr || 'The TV input request failed');
        setSourceFeedback('Input request sent. If the TV does not switch, use its remote.');
        hapticSuccess();
      } catch (e) {
        setSourceFeedback(e instanceof Error ? e.message : 'The TV input request failed');
        hapticError();
      } finally {
        setBusy(false);
      }
    },
    [settings],
  );

  // Mute returns the new state so the button can show it (gamescope has no
  // mute OSD on the panel, so this is the only feedback).
  const onMute = React.useCallback(async () => {
    hapticLight();
    setBusy(true);
    try {
      await api.tvSend(settings, 'mute', volumeTarget);
      // Re-read the mute state immediately so the button reflects it in ~100ms
      // instead of on the next poll tick.
      refreshTv();
    } catch {
      hapticError();
    } finally {
      setBusy(false);
    }
  }, [settings, refreshTv]);

  const onSuspend = React.useCallback(() => {
    hapticLight();
    const runSuspend = () => {
      void (async () => {
        try {
          await api.runAction(settings, 'suspend');
        } catch {
          // The box usually drops the connection mid-suspend; expected.
        }
      })();
    };
    // Skippable confirmation: on for the cautious, off for one-tap nightly sleep.
    if (!getPref('confirmSuspend')) {
      runSuspend();
      return;
    }
    void (async () => {
      const ok = await confirm({
        title: 'Suspend box',
        message: 'Put the box to sleep? It will drop offline; wake it with the power button here.',
        confirmText: 'Suspend',
      });
      if (ok) runSuspend();
    })();
  }, [settings, confirm]);

  const onWake = React.useCallback(() => {
    const mac = settings.mac;
    if (!mac || waking) return;
    hapticLight();
    const run = ++wakeRun.current;
    const current = () => wakeRun.current === run;
    setWakeStarted(Date.now());
    setWakeElapsed(0);
    setWakePhase('sending');
    setWakeDetail('Looking for an awake box to relay the wake request…');
    void (async () => {
      let ok = false;
      let phoneErr: string | null = null;

      // Native builds can broadcast immediately (iOS carries the approved
      // multicast entitlement). Do not wait for sleeping fleet relays.
      // A short burst tolerates a dropped Wi-Fi broadcast.
      if (wolAvailable && Platform.OS !== 'web') {
        setWakeDetail('Sending wake packets from this phone…');
        for (let attempt = 0; attempt < 3 && current(); attempt++) {
          try {
            ok = (await sendWol(mac, { ip: settings.lastIp })) || ok;
          } catch (e: unknown) {
            phoneErr = e instanceof Error ? e.message : String(e);
          }
          if (attempt < 2 && current()) await new Promise(resolve => setTimeout(resolve, 150));
        }
        if (!current()) return;
        if (ok) {
          setWakePhase('waiting');
          setWakeDetail('Wake packets sent from this phone. Waiting for the box to respond…');
          status.refresh();
        }
      }

      // A LAN relay is an additional delivery path even when the phone's
      // socket accepted its packet: acceptance does not prove LAN delivery.
      const relays = boxes.filter(b => b.id !== activeBoxId)
        .sort((a, b) => (b.lastSeen ?? 0) - (a.lastSeen ?? 0));
      // Race relays: one stale/off-network saved box must not delay an awake
      // peer. Each request has its own bounded timeout; only the first success
      // updates the UI, and all failures are consumed by Promise.any.
      try {
        const relay = await Promise.any(relays.map(async b => {
          if (!current()) throw new Error('Wake cancelled');
          const r = await api.wolRelay(connFromBox(b), mac);
          if (!r?.ok) throw new Error('Relay unavailable');
          return b;
        }));
        if (!current()) return;
        setWakeDetail(`Wake request sent through ${relay.name || relay.host}. Waiting for this box to respond…`);
        ok = true;
      } catch {
        // No awake relay accepted the request; try the supported phone path.
      }

      if (!current()) return;
      if (!ok && wolAvailable && Platform.OS === 'web') {
        setWakeDetail('Sending a wake request from this phone…');
        try {
          ok = await sendWol(mac, { ip: settings.lastIp });
          if (current() && ok) setWakeDetail('Wake request sent from this phone. Waiting for the box to respond…');
        } catch (e: unknown) {
          phoneErr = e instanceof Error ? e.message : String(e);
        }
      }

      if (!current()) return;
      if (ok) {
        setWakePhase('waiting');
        status.refresh();
      } else {
        hapticError();
        setWakePhase('failed');
        setWakeDetail(phoneErr ?? 'No wake request could be sent. Keep another Couchside box awake on the same network, then retry.');
      }
    })();
  }, [settings.mac, settings.lastIp, status, boxes, activeBoxId, waking]);

  if (!ready || !configured) return null;

  const wired = s?.net?.wired;
  const wolArmed = s?.net?.wol_armed;
  const boxVol = tv?.box_volume ?? false;
  // Old agents (< 2.6.2) don't split volume; treat an available backend as TV volume.
  const tvVol = tv?.tv_volume ?? tv?.available === true;
  const hasVolume = reachable && (boxVol || tvVol);
  const canToggleVolume = boxVol && tvVol;
  const hasTvPower = reachable && tv?.tv_power === true;
  // Input lists come from the panel or a supported CEC adapter; blanking stays
  // panel-only. Older agents omit the added CEC discovery fields.
  const sources = (reachable && tv?.sources) || [];
  const canSourceBox = reachable && tv?.source_box === true;
  const canBlankScreen = reachable && tv?.screen_toggle === true;
  const canSuspend = reachable && hasSuspend;
  // Wake works either from the phone's own broadcast (Android) or by relaying
  // through another box in the fleet — the only route on iOS, which blocks UDP.
  const canWake = !reachable && !!settings.mac && (wolAvailable || boxes.length > 1);
  const hasSaver = reachable && saver?.available === true;
  const hasCouch = reachable && displays?.available === true;
  // Couch Mode's DEGRADED tier: a box with Steam but no gamescope session gets
  // a Big Picture button instead of the session-switch sheet. The agent makes
  // the two caps mutually exclusive, so this can never race hasCouch — but the
  // && !hasCouch is kept anyway: if a future agent ever set both, showing two
  // couch buttons is a worse failure than showing the better one.
  const hasBigPicture =
    reachable && settings.caps?.bigpicture === true && !hasCouch;

  // Nothing to control on this box right now. (Couch Mode counts: it renders
  // its own header button, so the bar must not bail when it's the only thing.)
  if (
    wakePhase === 'idle' &&
    !hasBigPicture &&
    !canSuspend &&
    !canWake &&
    !hasVolume &&
    !hasTvPower &&
    !canSourceBox &&
    !canBlankScreen &&
    !hasSaver &&
    !hasCouch &&
    sources.length === 0
  )
    return null;

  // Trigger icon hints at what's inside: volume first, then box power, then TV.
  const triggerIcon: IoniconName = hasVolume
    ? 'volume-high'
    : canWake
    ? 'power'
    : canSuspend
    ? 'moon'
    : 'tv-outline';

  const inGameMode = (sessionOverride ?? displays?.session) === 'gamescope';

  return (
    <>
      {/* Big Picture — the degraded couch tier on a box with no gamescope.
          Deliberately NOT a toggle: the agent measured that "is Big Picture on
          screen" cannot be probed (steamwebhelper carries the -gamepadui flag
          either way), so a two-state control would have to guess. One tap
          opens it; long-press leaves it. Labelled "Big Picture", never "Game
          Mode" — it is a different thing and saying otherwise would be the
          same dead-session lie KI-047 was. */}
      {hasBigPicture && (
        <Pressable
          onPress={async () => {
            if (bpBusy) return;
            hapticLight();
            setBpBusy(true);
            // Tap does the OPPOSITE of what we last did, so the label on the
            // button is always the action the tap performs.
            const op = bpOpened ? 'close' : 'open';
            // Capture WHICH box this command went to. The user can switch
            // boxes while the POST is in flight; the [boxKey] reset effect
            // then clears bpOpened, and without this check the resolved
            // closure would set it right back — box B rendering "Exit Big
            // Picture" for a command box A received. Same stale-completion
            // ordering the suspend probe below guards with its `cancelled`
            // flag; audited into existence, not caught by the harness (it
            // needs two boxes and a mid-flight switch).
            const sentTo = boxKey;
            try {
              const r = await api.bigPicture(settings, op);
              // Only flip on a reported success, and only for the box the
              // command was actually sent to.
              if (r?.ok !== false && sentTo === bpBoxRef.current) {
                setBpOpened(op === 'open');
              }
            } catch {
              // Surfaced by the box going quiet, not by a toast: the switch
              // takes the screen over and a toast would land behind it.
            } finally {
              setBpBusy(false);
            }
          }}
          // Long-press still forces a close, for the case our optimism is
          // wrong (someone exited on the box) and the label says "Big Picture"
          // while Big Picture is actually up.
          onLongPress={async () => {
            if (bpBusy) return;
            hapticLight();
            setBpBusy(true);
            const sentTo = boxKey;
            try {
              const r = await api.bigPicture(settings, 'close');
              // The same two guards as the tap path — the first version set
              // false unconditionally here, violating the "flip only on a
              // reported success" rule the tap path documents three lines up.
              if (r?.ok !== false && sentTo === bpBoxRef.current) {
                setBpOpened(false);
              }
            } catch {
              /* same */
            } finally {
              setBpBusy(false);
            }
          }}
          delayLongPress={600}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel={
            bpOpened ? 'Exit Big Picture' : 'Big Picture (long-press to exit)'
          }
          style={[styles.couchBtn, bpOpened && styles.couchBtnActive]}>
          <Ionicons
            name={bpOpened ? 'exit-outline' : 'tv-outline'}
            size={16}
            color={t.text}
          />
          {!compact && (
            // HOW THE LONGER LABEL IS ACTUALLY ABSORBED (audited 2026-08-01;
            // an earlier comment here claimed these Text styles did it — they
            // do not): on native, this pill has Yoga's default flexShrink:0,
            // so it always takes its intrinsic width and the Text below is
            // never width-constrained. The row survives because BoxSwitcher's
            // BOX-NAME pill is the header's designated shrink absorber
            // (flexShrink:1 + numberOfLines, a documented design decision that
            // deliberately rejected flex-weighting the chips), and because
            // compact mode drops this label entirely below 390pt. Cost when
            // "Exit Big Picture" is showing: the box name ellipsizes harder on
            // narrow-but-not-compact widths — the same accepted tradeoff as
            // the "Game Mode" chip. numberOfLines stays as belt-and-braces for
            // any future parent that DOES constrain width.
            <Text style={styles.couchLabel} numberOfLines={1}>
              {bpOpened ? 'Exit Big Picture' : 'Big Picture'}
            </Text>
          )}
        </Pressable>
      )}
      {/* Couch Mode: fling this desktop box to the TV in Game Mode (or come
          back). Fills the header's empty middle; only shows on capable boxes. */}
      {hasCouch && (
        <FeedbackButton radius={999}
          onPress={() => {
            hapticLight();
            setCouchOpen(true);
          }}
          hitSlop={8}
          accessibilityRole="button"
          // The label is what disappears in compact mode, so the words have to
          // survive here or the control becomes an unlabelled icon.
          accessibilityLabel={inGameMode ? 'Game Mode' : 'Desktop Mode'}
          style={({ pressed }) => [
            styles.couchBtn,
            compact && styles.couchBtnCompact,
            inGameMode && styles.couchBtnActive,
            pressed && styles.pressed,
          ]}>
          <Ionicons
            name={inGameMode ? 'game-controller' : 'tv-outline'}
            size={16}
            color={inGameMode ? t.green : t.text}
          />
          {/* Both labels name the CURRENT SESSION, and say it in the words the
              rest of the system uses. The old pair mixed the two things a label
              can mean: "On TV" was a state, "Couch" was an action, on one
              button — which is why it read as arbitrary. State is the honest
              choice here because pressing does not swap anything, it opens the
              Couch Mode sheet, and the sheet owns the action. */}
          {!compact && (
            <Text style={[styles.couchLabel, inGameMode && { color: t.green }]}>
              {inGameMode ? 'Game Mode' : 'Desktop Mode'}
            </Text>
          )}
        </FeedbackButton>
      )}

      <FeedbackButton radius={999}
        onPress={() => {
          hapticLight();
          setOpen(true);
        }}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel={waking ? 'Power and volume controls, waking box' : 'Power and volume controls'}
        accessibilityState={{ expanded: open }}
        style={({ pressed }) => [styles.trigger, pressed && styles.pressed]}>
        {waking ? <ActivityIndicator size="small" color={t.green} /> : <Ionicons name={triggerIcon} size={20} color={t.text} />}
        <Ionicons name="chevron-down" size={14} color={t.textDim} />
      </FeedbackButton>

      <Modal
        visible={open}
        transparent
        animationType={reducedMotion ? "none" : "fade"}
        onRequestClose={() => setOpen(false)}>
        <Pressable style={styles.backdrop} onPress={() => setOpen(false)}>
          <View style={[styles.dropWrap, { paddingTop: insets.top + 8 }]}>
            <Pressable style={[styles.card, { maxHeight: height - insets.top - insets.bottom - 24 }]} onPress={() => {}}>
              <View style={styles.menuHeader}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.menuTitle}>Power & volume</Text>
                  <Text numberOfLines={1} style={styles.menuBox}>{boxes.find(b => b.id === activeBoxId)?.name || settings.host}</Text>
                </View>
                <Pressable accessibilityRole="button" accessibilityLabel="Close power controls"
                  onPress={() => setOpen(false)} style={({ pressed }) => [styles.closeBtn, pressed && styles.pressed]}>
                  <Ionicons name="close" size={22} color={t.text} />
                </Pressable>
              </View>
              <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={{ gap: 8 }} keyboardShouldPersistTaps="handled">
              {wakePhase !== 'idle' && (
                <View accessibilityLiveRegion="polite" style={{ padding: 12, gap: 8 }}>
                  <Text style={[styles.bigLabel, { color: wakePhase === 'awake' ? t.green : t.text }]}>
                    {wakePhase === 'sending' ? 'Sending wake request…' : wakePhase === 'waiting' ? 'Waiting for box…' : wakePhase === 'awake' ? 'Box is awake' : wakePhase === 'timeout' ? 'Box hasn’t responded yet' : 'Couldn’t send wake request'}
                  </Text>
                  <Text style={styles.warnText}>{wakeDetail}</Text>
                  {waking && <Text style={styles.warnText}>{wakeElapsed}s elapsed · checking for up to 90s</Text>}
                </View>
              )}
              {(canWake || waking) && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ disabled: waking, busy: waking }}
                  disabled={waking}
                  onPress={onWake}
                  style={({ pressed }) => [styles.bigBtn, pressed && styles.pressed]}>
                  <Ionicons name="power" size={22} color={t.green} />
                  <Text style={[styles.bigLabel, { color: t.green }]}>
                    {waking ? 'Waking…' : wakePhase === 'timeout' || wakePhase === 'failed' ? 'Retry wake' : 'Wake box'}
                  </Text>
                </Pressable>
              )}

              {canSuspend && (
                <View style={styles.suspendGroup}>
                  <Pressable
                    onPress={() => {
                      setOpen(false);
                      onSuspend();
                    }}
                    style={({ pressed }) => [styles.bigBtn, pressed && styles.pressed]}>
                    <Ionicons name="moon" size={22} color={t.amber} />
                    <Text style={[styles.bigLabel, { color: t.amber }]}>Suspend</Text>
                  </Pressable>
                  {/* Suspending and WAKING are separate capabilities, and only
                      the second one needs Ethernet. This button used to be
                      DISABLED on WiFi and labelled "Suspend (needs Ethernet)",
                      which took the feature away from the machine it matters
                      most on: a Steam Deck is WiFi-only undocked, and its whole
                      signature move is power-button suspend/resume -- no
                      Wake-on-LAN involved. Suspending works fine over WiFi. Say
                      how you'll wake it instead of blocking it. */}
                  {wired === false ? (
                    <Text style={styles.warnText}>
                      Wake-on-LAN needs Ethernet, so the Wake button won&apos;t reach this
                      box. Press its power button to wake it — it resumes where you left
                      off.
                    </Text>
                  ) : wolArmed === false ? (
                    <Text style={styles.warnText}>
                      Wake-on-LAN is not armed on this box. It will sleep, but the
                      Wake button may not bring it back.
                    </Text>
                  ) : null}
                </View>
              )}

              {/* Aerial screensaver (agent >= 2.8.4, gamescope boxes) */}
              {hasSaver && (
                <Pressable
                  onPress={() => {
                    setOpen(false);
                    setSaverOpen(true);
                  }}
                  style={({ pressed }) => [styles.bigBtn, pressed && styles.pressed]}>
                  <Ionicons name="film-outline" size={22} color={t.text} />
                  <Text style={styles.bigLabel}>
                    {saver?.running ? 'Screensaver · playing' : 'Screensaver'}
                  </Text>
                </Pressable>
              )}

              {/* Sleep timer / wake schedule (agent >= 2.8.1) */}
              {schedule != null && (
                <Pressable
                  onPress={() => {
                    setOpen(false);
                    setSleepOpen(true);
                  }}
                  style={({ pressed }) => [styles.bigBtn, pressed && styles.pressed]}>
                  <Ionicons name="timer-outline" size={22} color={t.text} />
                  <Text style={styles.bigLabel}>
                    {schedule.sleep
                      ? `${schedule.sleep.action === 'poweroff' ? 'Power off' : 'Suspend'} in ${Math.max(
                          0,
                          Math.round(schedule.sleep.remaining_s / 60),
                        )}m`
                      : 'Sleep timer'}
                  </Text>
                </Pressable>
              )}

              {/* Controller / USB wake sources (agent >= 2.9.111, cap usbwake) */}
              {wakeDevices.length > 0 && (
                <Pressable
                  onPress={() => {
                    setOpen(false);
                    setWakeOpen(true);
                  }}
                  style={({ pressed }) => [styles.bigBtn, pressed && styles.pressed]}>
                  <Ionicons name="game-controller-outline" size={22} color={t.text} />
                  <Text style={styles.bigLabel}>
                    {`Controller & USB wake${
                      wakeDevices.some((d) => d.armed) ? ` · ${wakeDevices.filter((d) => d.armed).length} armed` : ''
                    }`}
                  </Text>
                </Pressable>
              )}

              {hasTvPower && (
                <View style={styles.tvPowerRow}>
                  <Pressable
                    disabled={busy}
                    onPress={() => sendPower('power_on')}
                    style={({ pressed }) => [styles.tvBtn, pressed && styles.pressed]}>
                    <Ionicons name="power" size={18} color={t.green} />
                    <Text style={[styles.tvBtnText, { color: t.green }]}>TV On</Text>
                  </Pressable>
                  <Pressable
                    disabled={busy}
                    onPress={() => sendPower('power_off')}
                    style={({ pressed }) => [styles.tvBtn, pressed && styles.pressed]}>
                    <Ionicons name="power-outline" size={18} color={t.textDim} />
                    <Text style={[styles.tvBtnText, { color: t.textDim }]}>TV Off</Text>
                  </Pressable>
                </View>
              )}

              {reachable && (sources.length > 0 || tv?.source_picker) && (
                <View style={styles.sourceSection}>
                  <Text style={styles.sourceHdr}>TV INPUTS</Text>
                  {tv?.sources_loading && <Text style={styles.sourceHint}>Looking for CEC devices…</Text>}
                  {!!tv?.sources_error && <Text style={styles.sourceHint}>{tv.sources_error}</Text>}
                  <View style={styles.sourceGrid}>
                    {sources.map((s) => (
                      <Pressable
                        key={s.id}
                        accessibilityRole="button"
                        accessibilityLabel={`Switch TV input to ${s.label}`}
                        disabled={busy || tv?.sources_loading}
                        onPress={() => onSelectSource(s.id)}
                        style={({ pressed }) => [styles.sourcePill, (busy || tv?.sources_loading) && { opacity: 0.5 }, pressed && styles.pressed]}>
                        <Text style={styles.sourcePillText}>{s.label}</Text>
                      </Pressable>
                    ))}
                  </View>
                  {tv?.sources_backend === 'cec' && <>
                    <Text style={styles.sourceHint}>{sourceFeedback || 'Selecting a CEC device may wake it. Empty ports and devices without CEC may not appear.'}</Text>
                    <Pressable disabled={busy || tv.sources_loading} accessibilityRole="button" accessibilityLabel="Refresh TV inputs"
                      onPress={() => { setSourceFeedback(''); void api.tvRefreshSources(settings).then(refreshTv).catch(() => setSourceFeedback('Could not refresh inputs. Try again.')); }}>
                      <Text style={styles.sourcePillText}>Refresh inputs</Text>
                    </Pressable>
                  </>}
                </View>
              )}

              {canSourceBox && (tv?.sources_loading || !!tv?.sources_error ||
                !sources.some(s => s.is_box || s.id === 'ops')) && (
                  <Pressable
                    disabled={busy}
                    onPress={onSwitchToBox}
                    style={({ pressed }) => [styles.sourceBtn, pressed && styles.pressed]}>
                    <Ionicons name="tv" size={18} color={t.green} />
                    <Text style={[styles.sourceBtnText, { color: t.green }]}>Switch to Box</Text>
                  </Pressable>
              )}

              {canBlankScreen && (
                <Pressable
                  disabled={busy}
                  onPress={onBlankScreen}
                  style={({ pressed }) => [styles.sourceBtn, pressed && styles.pressed]}>
                  <Ionicons name="eye-off-outline" size={18} color={t.amber} />
                  <Text style={[styles.sourceBtnText, { color: t.amber }]}>Blank Screen</Text>
                </Pressable>
              )}

              {hasVolume && (
                <>
                  {canToggleVolume && !hideTvVol && (
                    <View style={styles.segRow}>
                      <Pressable
                        onPress={() => void update({ volumeTarget: 'box' })}
                        style={[styles.seg, volumeTarget === 'box' && styles.segActive]}>
                        <Text style={[styles.segText, volumeTarget === 'box' && styles.segTextActive]}>
                          Box
                        </Text>
                      </Pressable>
                      <Pressable
                        onPress={() => void update({ volumeTarget: 'tv' })}
                        style={[styles.seg, volumeTarget === 'tv' && styles.segActive]}>
                        <Text style={[styles.segText, volumeTarget === 'tv' && styles.segTextActive]}>
                          TV
                        </Text>
                      </Pressable>
                    </View>
                  )}
                  {sliderOpen && (
                    <VolumeSlider
                      level={
                        volumeTarget === 'box' ? (tv?.box_volume_level ?? null) : null
                      }
                      onSet={setVolume}
                      onStep={stepVolume}
                      onDone={refreshTv}
                    />
                  )}
                  <View style={styles.volRow}>
                    <Pressable
                      disabled={busy}
                      accessibilityRole="button"
                      accessibilityLabel={`Lower ${volumeTarget} volume`}
                      onPress={() => sendTv('volume_down')}
                      style={({ pressed }) => [styles.volBtn, pressed && styles.pressed]}>
                      <Ionicons name="volume-low" size={24} color={t.text} />
                    </Pressable>
                    <Pressable
                      disabled={busy}
                      accessibilityRole="button"
                      accessibilityLabel={muted ? `Unmute ${volumeTarget}` : `Mute ${volumeTarget}`}
                      accessibilityHint="Hold to show the volume slider"
                      onPress={onMute}
                      onLongPress={() => {
                        hapticLight();
                        setSliderOpen((v) => !v);
                      }}
                      delayLongPress={250}
                      style={({ pressed }) => [
                        styles.volBtn,
                        muted && styles.volBtnMuted,
                        sliderOpen && styles.volBtnActive,
                        pressed && styles.pressed,
                      ]}>
                      <Ionicons
                        name={muted ? 'volume-mute' : 'volume-medium'}
                        size={24}
                        color={muted ? t.red : t.text}
                      />
                    </Pressable>
                    <Pressable
                      disabled={busy}
                      accessibilityRole="button"
                      accessibilityLabel={`Raise ${volumeTarget} volume`}
                      onPress={() => sendTv('volume_up')}
                      style={({ pressed }) => [styles.volBtn, pressed && styles.pressed]}>
                      <Ionicons name="volume-high" size={24} color={t.text} />
                    </Pressable>
                  </View>
                </>
              )}
              </ScrollView>
            </Pressable>
          </View>
        </Pressable>
      </Modal>

      <SleepTimerSheet
        visible={sleepOpen}
        settings={settings}
        schedule={schedule}
        onChanged={schedulePoll.refresh}
        onClose={() => setSleepOpen(false)}
      />
      <ScreensaverSheet
        visible={saverOpen}
        settings={settings}
        saver={saver}
        onChanged={saverPoll.refresh}
        onClose={() => setSaverOpen(false)}
      />
      <ControllerWakeSheet
        visible={wakeOpen}
        settings={settings}
        devices={wakeDevices}
        onChanged={wakePoll.refresh}
        onClose={() => setWakeOpen(false)}
      />
      <CouchModeSheet
        visible={couchOpen}
        settings={settings}
        displays={displays}
        onChanged={(session) => {
          setSessionOverride(session);
          displaysPoll.refresh();
        }}
        onClose={() => setCouchOpen(false)}
      />
    </>
  );
}

const makeStyles = (t: Palette) => StyleSheet.create({
  couchBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: t.cardBorder,
    backgroundColor: t.card,
    marginRight: 8,
  },
  couchBtnActive: { borderColor: t.green, backgroundColor: 'rgba(52,211,153,0.10)' },
  // Icon-only: drop the label's side padding so the chip becomes a round button
  // rather than a wide pill with an icon floating in it.
  couchBtnCompact: { paddingHorizontal: 10 },
  couchLabel: {
    color: t.text,
    fontSize: 13,
    fontWeight: '700',
    fontFamily: mono,
    // Inert on native TODAY (the parent pill has flexShrink:0 and is never
    // width-constrained — see the label comment above), kept so the text
    // behaves if a future parent does constrain it. Do not read this as the
    // overflow protection; the box-name pill's flexShrink is.
    flexShrink: 1,
  },
  trigger: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: t.cardBorder,
    backgroundColor: t.card,
  },
  pressed: { opacity: 0.6 },
  disabled: { opacity: 0.45 },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.35)' },
  dropWrap: { paddingHorizontal: 14, alignItems: 'flex-end' },
  menuHeader: { flexDirection: 'row', alignItems: 'center', paddingLeft: 8, gap: 8 },
  menuTitle: { color: t.text, fontSize: 16, fontWeight: '700' },
  menuBox: { color: t.textDim, fontSize: 12, marginTop: 3 },
  closeBtn: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  card: {
    width: 260,
    maxWidth: '100%',
    backgroundColor: t.card,
    borderColor: t.cardBorder,
    borderWidth: 1,
    borderRadius: 14,
    padding: 8,
    gap: 8,
    shadowColor: '#000',
    shadowOpacity: 0.4,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 8 },
    elevation: 8,
  },
  bigBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: 52,
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderRadius: 10,
    backgroundColor: t.inset,
  },
  // color is REQUIRED here, not optional polish. A Text style with no color
  // falls back to the platform default (black), which is invisible on this
  // sheet — that shipped as the "black text even in dark mode" report. Call
  // sites that want a semantic colour still override inline.
  bigLabel: {
    flexShrink: 1,
    color: t.text,
    fontSize: 15,
    fontWeight: '800',
    fontFamily: mono,
    letterSpacing: 0.5,
  },
  suspendGroup: { gap: 6 },
  warnText: {
    color: t.amber,
    fontSize: 11,
    fontFamily: mono,
    lineHeight: 15,
    paddingHorizontal: 4,
  },
  tvPowerRow: { flexDirection: 'row', gap: 8 },
  tvBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    height: 48,
    borderRadius: 10,
    backgroundColor: t.inset,
  },
  // Every call site currently passes a colour inline, so this was not visibly
  // broken — but the same black-on-black trap is one new usage away.
  tvBtnText: {
    color: t.text,
    fontSize: 14,
    fontWeight: '800',
    fontFamily: mono,
    letterSpacing: 0.5,
  },
  volRow: { flexDirection: 'row', gap: 8 },
  volBtn: {
    flex: 1,
    height: 56,
    borderRadius: 10,
    backgroundColor: t.inset,
    alignItems: 'center',
    justifyContent: 'center',
  },
  volBtnMuted: { backgroundColor: t.redDeep, borderWidth: 1, borderColor: t.red },
  volBtnActive: { borderWidth: 1, borderColor: t.green },
  sourceBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    height: 48,
    borderRadius: 10,
    backgroundColor: t.inset,
  },
  // Same reasoning as tvBtnText: covered today, one usage away from invisible.
  sourceBtnText: {
    color: t.text,
    fontSize: 14,
    fontWeight: '800',
    fontFamily: mono,
    letterSpacing: 0.5,
  },
  sourceSection: { gap: 6 },
  sourceHint: { color: t.textDim, fontSize: 12, lineHeight: 18 },
  sourceHdr: {
    color: t.textFaint,
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1.2,
    fontFamily: mono,
    marginLeft: 2,
  },
  sourceGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  sourcePill: {
    maxWidth: '100%',
    paddingVertical: 9,
    paddingHorizontal: 12,
    borderRadius: 8,
    backgroundColor: t.inset,
    borderWidth: 1,
    borderColor: t.cardBorder,
  },
  sourcePillText: { flexShrink: 1, color: t.text, fontSize: 12, fontWeight: '700', fontFamily: mono },
  sliderRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 2 },
  sliderTrack: {
    flex: 1,
    height: 40,
    borderRadius: 20,
    backgroundColor: t.inset,
    justifyContent: 'center',
  },
  sliderThumb: {
    position: 'absolute',
    width: 26,
    height: 26,
    marginLeft: -13,
    top: 7,
    borderRadius: 13,
    backgroundColor: t.text,
  },
  sliderFill: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    borderRadius: 20,
    backgroundColor: 'rgba(96,165,250,0.25)',
  },
  sliderPct: {
    color: t.text,
    fontSize: 13,
    fontWeight: '700',
    fontFamily: mono,
    width: 30,
    textAlign: 'right',
  },
  segRow: {
    flexDirection: 'row',
    gap: 2,
    padding: 2,
    borderRadius: 10,
    backgroundColor: t.inset,
  },
  seg: { flex: 1, paddingVertical: 8, borderRadius: 8, alignItems: 'center' },
  segActive: { backgroundColor: t.card },
  segText: { color: t.textDim, fontSize: 13, fontWeight: '700', fontFamily: mono },
  segTextActive: { color: t.text },
});
