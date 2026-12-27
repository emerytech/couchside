/**
 * Setup → Utilities — one-click hardware/setup helpers (OPT-IN: gated on the
 * `utilitiesEnabled` pref AND caps.utilities). Reads GET /api/utilities and shows
 * each supported utility with its live state.
 *
 * STAGE 2: OpenPuck can now be FLASHED. When a board is in its UF2 bootloader
 * (state `board_ready`), a Flash button POSTs /api/utilities/openpuck/run; the
 * agent copies the pinned firmware onto the board, which reboots as a Steam
 * Controller Puck — the list then re-polls and the row flips to `puck_present`.
 * CEC stays display-only: enabling it is an install-time udev step, not a daemon
 * action, so there is deliberately no button that would lie about flipping it.
 *
 * DECKY (agent >= 2.9.105, docs/memory/project_decky-manager.md §12): the `decky`
 * row is the Utilities tenant for Decky Loader. Its row state IS the loader
 * state string; the overlays a button needs (opt-in marker, installer present,
 * helper version, the correlated op result) come from a second probe of
 * GET /api/decky/loader, polled every 2 s while an op is in flight with the
 * box's log tailed under it. `starting` renders "Starting…", and a finished
 * op renders the AGENT's verdict for THIS request — never a stale success.
 * The Actions-tab mount stays OpenPuck-only (the filter below), so no third
 * entry point appears.
 */
import Ionicons from '@expo/vector-icons/Ionicons';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, AppState, Pressable, StyleSheet, Switch, Text, View } from 'react-native';

import { useConfirm } from './ConfirmDialog';
import { OpenpuckDeviceTools } from './OpenpuckDeviceTools';
import { keepPuckFlashResult, puckReleaseHint } from '@/lib/openpuck';
import { puckTarget, replacePuckTarget, subscribePuckTargets, type PuckTarget } from '@/lib/openpuckFlash';
import {
  confirmDeckyLoaderInstall, confirmRestartDecky, toneColor, useDeckyLoaderOp,
} from '@/components/DeckyCard';
import { hapticLight, hapticSuccess, hapticWarning } from '@/lib/haptics';
import { api, ApiError, type BoxCaps, type DeckyLoader, type OpenpuckLatest, type Utility } from '@/lib/api';
import {
  canRunLoaderOp, deckyHint, describeLoaderState, isLoaderOpActive, loaderOpCopy,
} from '@/lib/deckyPlugins';
import { useSettings } from '@/lib/SettingsContext';
import { mono, useTheme, useThemedStyles, type Palette } from '@/lib/theme';

/** (statusLine, iconName, tone) for a utility's state. tone: 'good' | 'action' | 'idle'. */
function present(u: Utility): { line: string; icon: string; tone: 'good' | 'action' | 'idle' } {
  if (u.id === 'openpuck') {
    if (u.state === 'board_ready') return { line: 'Board connected — ready to flash.', icon: 'hardware-chip-outline', tone: 'action' };
    if (u.state === 'puck_present') return { line: 'A Steam Controller Puck is connected.', icon: 'checkmark-circle', tone: 'good' };
    // A plugged-in board only appears when it's in DFU (a mounted UF2 bootloader);
    // a board running firmware reads as no_board and looks "invisible". Tell the
    // user HOW to enter DFU, not just to plug one in.
    return { line: 'Plug in an nRF52840, then put it in DFU — double-tap reset (or short RST/GND twice) — and it appears here to flash.', icon: 'hardware-chip-outline', tone: 'idle' };
  }
  if (u.id === 'cec') {
    if (u.state === 'enabled') return { line: 'On — the box can control your TV over HDMI.', icon: 'checkmark-circle', tone: 'good' };
    if (u.state === 'needs_enable') return { line: 'Adapter found — re-run the installer to enable it.', icon: 'tv-outline', tone: 'action' };
    return { line: 'No HDMI-CEC adapter found on this box.', icon: 'tv-outline', tone: 'idle' };
  }
  if (u.id === 'decky') {
    // The row's state string is the loader state (spec §7); one shared table
    // words it, so this row, the Setup card and /decky never disagree.
    const d = describeLoaderState({ state: u.state });
    return { line: d.line, icon: d.icon, tone: d.tone === 'warn' ? 'action' : d.tone };
  }
  return { line: u.state, icon: 'construct-outline', tone: 'idle' };
}

type UtilitiesProps = {
  caps?: BoxCaps;
  /** 'setup' = the full utilities list under Setup (all utilities). 'actions'
   *  = a slimmed OpenPuck-only card surfaced on the Actions tab for quick
   *  reach, with its own heading. Same poll + flash + auto-flash logic. */
  context?: 'setup' | 'actions';
};

// Keep pending requests, batch consent and flash results on their original box.
export function UtilitiesSection(props: UtilitiesProps) {
  const { boxKey } = useSettings();
  return <BoxUtilities key={boxKey} {...props} />;
}

function BoxUtilities({ caps, context = 'setup' }: UtilitiesProps) {
  const t = useTheme();
  const styles = useThemedStyles(makeStyles);
  const confirm = useConfirm();
  const { settings, boxKey } = useSettings();
  const readTarget = useCallback(() => puckTarget(boxKey), [boxKey]);
  const target = useSyncExternalStore(subscribePuckTargets, readTarget, readTarget);
  const targetBusy = target?.stage === 'entering' || target?.stage === 'flashing';
  const [utils, setUtils] = useState<Utility[] | null>(null);
  // A late completion may only release its own operation, never a newer one.
  const [busy, setBusy] = useState<symbol | 'flash' | null>(null);
  const [note, setNote] = useState<Record<string, { tone: 'ok' | 'err' | 'info'; msg: string }>>({});
  const beginDeviceOperation = useCallback(() => {
    const owner = Symbol();
    setBusy(owner);
    setNote(n => { const c = { ...n }; delete c.openpuck; return c; });
    return () => setBusy(current => current === owner ? null : current);
  }, []);
  // Opt-in "check for newer firmware": null = not checked, then the box's answer.
  const [latest, setLatest] = useState<OpenpuckLatest | null>(null);
  const [checking, setChecking] = useState(false);
  const [puckExpanded, setPuckExpanded] = useState(false);
  const live = useRef(true);
  const lastUtils = useRef<Utility[] | null>(null);
  // This component is keyed by pairing. Accept only probes from the current
  // handoff and never let a slower response supersede a newer board state.
  const probes = useRef({ boxKey, issued: 0, applied: 0 });
  const [probedTarget, setProbedTarget] = useState<PuckTarget | null>(null);
  // True once a REAL answer has landed (feature present, or an exact 404 = this
  // box can't offer it). Stays false through transient failures so the retry
  // effect below keeps re-probing; reset on a box switch so the new box probes
  // from scratch. Without it a transient failure left `utils` null forever and
  // the OpenPuck card never came back after the box woke.
  const [probed, setProbed] = useState(false);

  const canProbe = caps?.utilities !== false;

  const refresh = useCallback(async () => {
    if (!live.current) return;
    const probe = probes.current;
    const request = ++probe.issued;
    const forTarget = puckTarget(probe.boxKey);
    let res: { utilities: Utility[] } | null;
    try {
      res = await api.utilities(settings); // null ONLY on an exact 404
    } catch {
      // Transient failure (box asleep, timeout, 5xx): leave `utils` unchanged —
      // degrade closed while unknown — and let the retry effect re-probe. Do NOT
      // set null here: null is "box can't offer this" and hides the card.
      return;
    }
    if (!live.current || request <= probe.applied || forTarget !== puckTarget(probe.boxKey)) return;
    probe.applied = request;
    setProbedTarget(forTarget);
    const next = res ? res.utilities : null;
    // Drop obsolete errors on state changes, but keep the agent's confirmed
    // flash result when the bootloader becomes a running receiver.
    const prev = lastUtils.current;
    if (prev && next) {
      const changed = next
        .filter((u) => prev.find((p) => p.id === u.id)?.state !== u.state);
      if (changed.length) {
        setNote((n) => {
          const c = { ...n };
          for (const { id, state } of changed) {
            if (id === 'openpuck' && forTarget && n[id]?.tone === 'err') continue;
            if (id === 'openpuck' && keepPuckFlashResult(
              prev.find(p => p.id === id)?.state, state, n[id]?.tone,
            )) continue;
            delete c[id];
          }
          return c;
        });
      }
    }
    lastUtils.current = next;
    setUtils(next);
    setProbed(true); // a real answer landed (feature present, or 404 = absent)
  }, [settings]);

  useEffect(() => {
    live.current = true;
    // The keyed BoxUtilities mount resets firmware results on a pairing change.
    // A same-box metadata refresh must preserve the user's release comparison.
    setProbed(false); // a new box (or a caps flip) re-probes from scratch
    if (!canProbe) { setUtils(null); return; }
    void refresh();
    return () => { live.current = false; probes.current.applied = probes.current.issued; };
  }, [refresh, canProbe]);

  // Retry the first probe while the box hasn't answered yet. api.utilities
  // THROWS on a transient failure (box asleep, 5xx); the old code left that
  // rejection unhandled and `utils` stuck at null, so the OpenPuck card stayed
  // missing after the box came back until the section re-mounted. Re-probe every
  // 3s until a real answer lands — success shows the card, an exact 404 sets
  // `probed` and leaves it hidden. Both stop this retry.
  useEffect(() => {
    if (!canProbe || probed) return undefined;
    const id = setInterval(() => { void refresh(); }, 3000);
    return () => clearInterval(id);
  }, [canProbe, probed, refresh]);

  // Auto-flash (batch) mode: flash every board plugged in, one after another,
  // with no per-board prompt. The toggle IS the consent. Implemented purely
  // app-side over the existing flash endpoint — the agent needs nothing new.
  const [autoflash, setAutoflash] = useState(false);
  const [flashedCount, setFlashedCount] = useState(0);
  // Edge latch: one flash per board-present episode. Cleared when we fire,
  // re-armed only after the row leaves board_ready (the board rebooted /
  // unplugged), so a board that lingers ready is never double-flashed and a
  // failed flash on a stuck board is not hammered.
  const armed = useRef(true);

  useEffect(() => {
    if (target) setAutoflash(false);
    if (canProbe && target !== probedTarget) void refresh();
  }, [target, probedTarget, canProbe, refresh]);

  const beginBootloader = (serial: string) => {
    const receiver = lastUtils.current?.find(u => u.id === 'openpuck');
    if (!live.current || receiver?.serial_guard !== true || !/^[A-Z0-9]{1,16}$/.test(serial)) return null;
    const pending: PuckTarget = { serial, stage: 'entering' };
    if (!replacePuckTarget(boxKey, null, pending)) return null;
    return (acknowledged?: string) => {
      replacePuckTarget(boxKey, pending, { serial, stage: acknowledged === serial ? 'ready' : 'unconfirmed' });
    };
  };

  const cancelTarget = async () => {
    if (!target || targetBusy) return;
    const ok = await confirm({
      title: 'Cancel targeted update?',
      message: `Stop targeting receiver ${target.serial}? Unplug the receiver before flashing another board. This will not reboot it.`,
      confirmText: 'Cancel update',
    });
    if (ok && live.current) replacePuckTarget(boxKey, target, null);
  };

  // The core flash, shared by the manual (confirmed) and auto (silent) paths.
  const doFlash = useCallback(
    async (variant: 'pinned' | 'latest', opts?: { silent?: boolean }) => {
      const silent = opts?.silent ?? false;
      const receiver = lastUtils.current?.find(u => u.id === 'openpuck');
      if (!live.current || receiver?.state !== 'board_ready' || readTarget() !== target || probedTarget !== target) return;
      if (target && (silent || target.stage !== 'ready' || receiver.serial_guard !== true)) return;
      const writing: PuckTarget | null = target && { serial: target.serial, stage: 'flashing' };
      if (writing && !replacePuckTarget(boxKey, target, writing)) return;
      let verified = false;
      hapticLight();
      setBusy('flash');
      setNote((n) => { const c = { ...n }; delete c.openpuck; return c; });
      try {
        const r = await api.runUtility(settings, 'openpuck', variant, target ? { expected_serial: target.serial } : undefined);
        verified = r.ok && (target ? r.verified_serial === target.serial
          : receiver.serial_guard !== true || !!r.verified_serial);
        if (!live.current) return;
        const msg = verified
          ? (r.stdout || 'Flashed. The board is rebooting as a Steam Controller Puck.')
          : r.ok ? `Could not verify ${target ? 'receiver ' + target.serial : 'the receiver'} after flashing. Reconnect and inspect it before retrying.`
          : (r.stderr || 'Flash failed.');
        setNote((n) => ({ ...n, openpuck: { tone: verified ? 'ok' : 'err', msg } }));
        if (verified) { hapticSuccess(); if (silent) setFlashedCount((c) => c + 1); }
        else hapticWarning();
      } catch (e) {
        if (live.current) {
          if (e instanceof ApiError && e.kind === 'timeout') {
            // The write may simply be outlasting our patience — the flash often
            // may complete later; do not count an unconfirmed outcome.
            setNote((n) => ({ ...n, openpuck: {
              tone: 'info',
              msg: 'Still flashing — the box is writing firmware. The status here '
                + 'updates when it finishes.',
            } }));
            // A timeout is unknown, never a successful batch flash.
          } else {
            setNote((n) => ({ ...n, openpuck: { tone: 'err', msg: 'Could not reach the box.' } }));
            hapticWarning();
          }
        }
      } finally {
        if (writing && target) replacePuckTarget(boxKey, writing, verified ? null : { ...target });
        if (live.current) setBusy(null);
        // Re-poll REGARDLESS of outcome. After a timeout the flash may still have
        // succeeded box-side; after "no board in DFU" the truthful row state
        // (e.g. puck_present) replaces the stale one. Twice: once right away,
        // once after the board has had time to reboot + re-enumerate.
        setTimeout(() => { void refresh(); }, 1500);
        setTimeout(() => { void refresh(); }, 6000);
      }
    },
    [settings, refresh, boxKey, target, readTarget, probedTarget],
  );

  // While auto-flash is on, poll the row briskly so a freshly-plugged board is
  // caught within ~1.5s instead of waiting for the mount-time refresh.
  useEffect(() => {
    if (!autoflash || !canProbe) return undefined;
    const id = setInterval(() => { void refresh(); }, 1500);
    return () => clearInterval(id);
  }, [autoflash, canProbe, refresh]);

  // Keep the row live while the card is on screen. Without this the list was
  // fetched once when the card opened, so a board plugged in AFTER that never
  // appeared (it sat at no_board while the agent already reported board_ready).
  // While this screen is focused and the app is active, refetch on focus and
  // re-poll at a modest cadence; auto-flash already owns the poll when it's on,
  // and #619's probe-retry owns the pre-answer window. Mirrors the
  // FleetDashboard focus + AppState guard so we never poll in the background.
  useFocusEffect(
    useCallback(() => {
      if (!canProbe) return undefined;
      void refresh();
      if (autoflash) return undefined;
      let appActive = AppState.currentState === 'active' || AppState.currentState == null;
      const sub = AppState.addEventListener('change', (s) => {
        const nowActive = s === 'active';
        if (nowActive && !appActive) void refresh();
        appActive = nowActive;
      });
      const id = setInterval(() => { if (appActive) void refresh(); }, 3000);
      return () => { clearInterval(id); sub.remove(); };
    }, [canProbe, autoflash, refresh]),
  );

  // The edge trigger: flash on the rising edge of board_ready, re-arm on leave.
  useEffect(() => {
    if (!autoflash || target || probedTarget) { armed.current = true; return; }
    const st = utils?.find((u) => u.id === 'openpuck')?.state;
    if (!st) return;
    if (st !== 'board_ready') { armed.current = true; return; }
    if (armed.current && !busy) {
      armed.current = false;           // sync latch: blocks re-entry before setBusy lands
      void doFlash('pinned', { silent: true });
    }
  }, [utils, autoflash, busy, doFlash, target, probedTarget]);

  const flashOpenpuck = useCallback((variant: 'pinned' | 'latest' = 'pinned') => {
    // A firmware write is a real action — confirm first, even though the
    // bootloader stays intact and it's re-flashable. The 'latest' path is opt-in
    // and flashes a build newer than the one the app pins, so it says so.
    const newer = latest?.tag ? ` (${latest.tag})` : '';
    const q = variant === 'latest'
      ? 'Flash the NEWEST OpenPuck firmware' + newer + ' to the plugged-in board? '
        + 'This is newer than the build the app ships and pins. It reboots as a '
        + 'Steam Controller Puck when done; the bootloader is kept, so you can '
        + 're-flash any time.'
      : 'Flash the OpenPuck firmware to the plugged-in board? It reboots as '
        + 'a Steam Controller Puck when done. The bootloader is kept, so you can '
        + 're-flash any time.';
    void (async () => {
      const ok = await confirm({
        title: variant === 'latest' ? 'Flash newest firmware?' : 'Flash OpenPuck receiver?',
        message: target ? `Receiver ${target.serial}\n\n${q}` : q,
        confirmText: 'Flash',
      });
      if (!ok || !live.current) return;
      void doFlash(variant);
    })();
  }, [latest, doFlash, confirm, target]);

  // Turning auto-flash ON is the batch consent (replaces the per-board prompt),
  // so it confirms once and resets the counter for a fresh run.
  const toggleAutoflash = useCallback((on: boolean) => {
    hapticLight();
    if (!on) { setAutoflash(false); return; }
    const start = () => { armed.current = true; setFlashedCount(0); setAutoflash(true); };
    const q = 'Auto-flash will flash the OpenPuck firmware onto EVERY board you '
      + 'plug in, with no prompt each time. Plug boards in one after another; '
      + 'each reboots as a Steam Controller Puck. Turn it off when you’re done.';
    void (async () => {
      const ok = await confirm({ title: 'Turn on auto-flash?', message: q, confirmText: 'Turn on' });
      if (ok && live.current && !readTarget()) start();
    })();
  }, [confirm, readTarget]);

  // Open the OpenPuck WebUSB configurator ON THE BOX's browser (that is where
  // the puck is plugged, and WebUSB only reaches a device on the same machine).
  // Drive it with the Watch pointer/keyboard remote. Rides the free-URL open, so
  // it needs the box's "open web pages" opt-in; a box without it answers 403 and
  // we say how to turn it on.
  const OPENPUCK_URL = 'https://safijari.github.io/openpuck/';
  const openConfigurator = useCallback(async () => {
    hapticLight();
    setNote((n) => { const c = { ...n }; delete c.openpuck; return c; });
    try {
      await api.playerOp(settings, 'open', { url: OPENPUCK_URL });
      hapticSuccess();
      setNote((n) => ({ ...n, openpuck: {
        tone: 'info',
        msg: 'Configurator opening on the TV. Drive it from Launch → Watch (Pointer '
          + 'mode), and click Connect to pick the puck. If it says disconnected, the '
          + 'box needs USB access for the browser (udev rule) — ask me.',
      } }));
    } catch (e) {
      hapticWarning();
      const msg = e instanceof ApiError && (e.status === 403 || e.status === 404)
        ? 'Turn on “open web pages on the box” in Setup → Watch first, then try again.'
        : 'Could not reach the box.';
      setNote((n) => ({ ...n, openpuck: { tone: 'err', msg } }));
    }
  }, [settings]);

  // Opt-in: ask the box to compare its pinned firmware against the fork's newest
  // release. Read-only — this NEVER flashes; it only reveals the "Flash newest"
  // control when a newer build exists.
  const checkNewer = useCallback(async () => {
    hapticLight();
    setChecking(true);
    try {
      // null == a 404: the box's service is too old for this endpoint (distinct
      // from a thrown error, which is an unreachable/unhealthy box).
      const r = await api.openpuckLatest(settings);
      if (live.current) setLatest(r ?? { available: false, pinned_tag: '', error: 'old-agent' });
    } catch {
      if (live.current) setLatest({ available: false, pinned_tag: '', error: 'unreachable' });
    } finally {
      if (live.current) setChecking(false);
    }
  }, [settings]);

  // ---- Decky Loader row (spec §12 bullet 1) ----
  // The row's own state is enough to WORD it; a button needs the overlays only
  // GET /api/decky/loader carries (allowed / installer_ready / helper / op),
  // so probe that once the row exists, and poll it at 2 s while an op runs.
  const hasDecky = !!utils?.some((u) => u.id === 'decky');
  const [decky, setDecky] = useState<DeckyLoader | null>(null);
  const [deckyLog, setDeckyLog] = useState<string[]>([]);
  const refreshDecky = useCallback(async () => {
    try {
      const d = await api.deckyLoader(settings);
      if (live.current) setDecky(d);
    } catch {
      // keep the last known state; the row itself still renders
    }
  }, [settings]);
  useEffect(() => {
    if (!hasDecky) { setDecky(null); return; }
    void refreshDecky();
  }, [hasDecky, refreshDecky]);
  const deckyOpActive = isLoaderOpActive(decky?.op);
  useEffect(() => {
    if (!deckyOpActive) return undefined;
    const tick = () => {
      void refreshDecky();
      void api.deckyLoaderLog(settings, 8).then((ls) => { if (live.current) setDeckyLog(ls); });
    };
    tick();
    const id = setInterval(tick, 2000);
    return () => clearInterval(id);
  }, [deckyOpActive, refreshDecky, settings]);
  // On the op's transition OUT of starting/running, re-poll the row twice (its
  // state string flips) — the same 1.5 s / 6 s pair the flash uses.
  const deckyOpWas = useRef(false);
  useEffect(() => {
    if (deckyOpWas.current && !deckyOpActive) {
      setTimeout(() => { void refresh(); void refreshDecky(); }, 1500);
      setTimeout(() => { void refresh(); void refreshDecky(); }, 6000);
    }
    deckyOpWas.current = deckyOpActive;
  }, [deckyOpActive, refresh, refreshDecky]);
  const onDeckyStarted = useCallback(() => { void refreshDecky(); }, [refreshDecky]);
  const deckyOp = useDeckyLoaderOp(onDeckyStarted);
  const [deckyRestarting, setDeckyRestarting] = useState(false);
  const [deckyNote, setDeckyNote] = useState<{ tone: 'ok' | 'err' | 'info'; msg: string } | null>(null);
  // "Start Decky" for a stopped loader = the EXISTING injected restart-decky
  // action, named by the agent — with the KI-037 wording. Never silent.
  const restartDecky = useCallback(() => {
    const action = decky?.restart_action;
    if (!action) return;
    confirmRestartDecky(() => {
      void (async () => {
        setDeckyRestarting(true);
        hapticLight();
        try {
          // runAction resolves ok:false (never throws) when the box refuses the
          // restart-decky action (no sudo grant, helper refusal, unit failed).
          // A blind success haptic hid that and left the loader stopped with no
          // reason shown — surface the box's stderr instead.
          const r = await api.runAction(settings, action);
          if (r.ok) {
            hapticSuccess();
            if (live.current) setDeckyNote(null);
          } else {
            hapticWarning();
            if (live.current) setDeckyNote({ tone: 'err', msg: (r.stderr || '').trim() || 'Start Decky did not run on the box.' });
          }
        } catch {
          hapticWarning();
          if (live.current) setDeckyNote({ tone: 'err', msg: 'Could not reach the box.' });
        } finally {
          if (live.current) setDeckyRestarting(false);
          setTimeout(() => { void refresh(); void refreshDecky(); }, 1500);
          setTimeout(() => { void refresh(); void refreshDecky(); }, 6000);
        }
      })();
    }, 'Start Decky?');
  }, [decky?.restart_action, settings, refresh, refreshDecky]);

  const renderDecky = () => {
    const d = decky;
    if (!d) return null;
    const desc = describeLoaderState(d);
    const hint = deckyHint(d);
    const canOp = canRunLoaderOp(d);
    const opLine = loaderOpCopy(d.op);
    const busyOp = deckyOp.busy || deckyOpActive;
    const repairBtn = (
      <Pressable
        onPress={() => confirmDeckyLoaderInstall('repair', () => deckyOp.start('install'))}
        disabled={busyOp}
        testID="decky-row-repair"
        style={({ pressed }) => [styles.btn, { borderColor: t.blue, opacity: busyOp ? 0.6 : pressed ? 0.8 : 1 }]}
        accessibilityRole="button"
        accessibilityLabel="Repair Decky Loader">
        <Ionicons name="build-outline" size={16} color={t.blue} />
        <Text style={[styles.btnText, { color: t.blue }]}>Repair</Text>
      </Pressable>
    );
    return (
      <View>
        {opLine ? (
          <View style={styles.deckyOpRow}>
            {deckyOpActive ? <ActivityIndicator size="small" color={t.blue} /> : null}
            <Text style={[styles.note, { color: toneColor(t, opLine.tone), marginTop: 0, flex: 1 }]}>{opLine.line}</Text>
          </View>
        ) : null}
        {deckyOpActive && deckyLog.length ? (
          <View style={styles.deckyLog}>
            {deckyLog.slice(-6).map((ln, i) => (
              <Text key={`${i}-${ln}`} style={styles.deckyLogLine} numberOfLines={1}>{ln}</Text>
            ))}
          </View>
        ) : null}
        {deckyNote ? (
          <Text style={[styles.note, { color: deckyNote.tone === 'err' ? t.red : deckyNote.tone === 'ok' ? t.green : t.blue }]}>{deckyNote.msg}</Text>
        ) : null}
        {desc.action === 'install' && d.allowed && canOp ? (
          <Pressable
            onPress={() => confirmDeckyLoaderInstall('install', () => deckyOp.start('install'))}
            disabled={busyOp}
            testID="decky-row-install"
            style={({ pressed }) => [styles.btn, { borderColor: t.blue, opacity: busyOp ? 0.6 : pressed ? 0.8 : 1 }]}
            accessibilityRole="button"
            accessibilityLabel="Install Decky Loader">
            {deckyOp.busy ? <ActivityIndicator size="small" color={t.blue} /> : <Ionicons name="download-outline" size={16} color={t.blue} />}
            <Text style={[styles.btnText, { color: t.blue }]}>{deckyOp.busy ? 'Starting…' : 'Install Decky Loader'}</Text>
          </Pressable>
        ) : null}
        {desc.action === 'start' ? (
          d.restart_action ? (
            <Pressable
              onPress={restartDecky}
              disabled={deckyRestarting}
              testID="decky-row-start"
              style={({ pressed }) => [styles.btn, { borderColor: t.blue, opacity: deckyRestarting ? 0.6 : pressed ? 0.8 : 1 }]}
              accessibilityRole="button"
              accessibilityLabel="Start Decky (restarts all plugins)">
              {deckyRestarting ? <ActivityIndicator size="small" color={t.blue} /> : <Ionicons name="play-outline" size={16} color={t.blue} />}
              <Text style={[styles.btnText, { color: t.blue }]}>{deckyRestarting ? 'Starting…' : 'Start Decky'}</Text>
            </Pressable>
          ) : canOp ? repairBtn : null
        ) : null}
        {desc.action === 'repair' && canOp ? repairBtn : null}
        {d.installed ? (
          <Pressable
            onPress={() => { hapticLight(); router.push('/decky'); }}
            testID="decky-row-manage"
            style={({ pressed }) => [styles.btn, { borderColor: t.blue, opacity: pressed ? 0.8 : 1 }]}
            accessibilityRole="button"
            accessibilityLabel="Manage Decky Loader and plugins">
            <Ionicons name="extension-puzzle-outline" size={16} color={t.blue} />
            <Text style={[styles.btnText, { color: t.blue }]}>Manage ›</Text>
          </Pressable>
        ) : null}
        {deckyOp.note && !(opLine && deckyOp.note.tone === 'info') ? (
          <Text style={[styles.note, { color: deckyOp.note.tone === 'ok' ? t.green : deckyOp.note.tone === 'err' ? t.red : t.blue }]}>
            {deckyOp.note.msg}
          </Text>
        ) : null}
        {hint ? (
          hint.kind === 'optin' ? (
            <Text style={styles.newerHint}>
              Enable on the box: <Text style={styles.code}>couchside allow-decky on</Text>
            </Text>
          ) : (
            <Text style={styles.newerHint}>{hint.text}</Text>
          )
        ) : null}
      </View>
    );
  };

  // Nothing to show if the box lacks the endpoint (old agent / Windows).
  if (!canProbe || !utils || utils.length === 0) return null;

  // On the Actions tab we surface OpenPuck only — the flash is the reason to
  // reach it there; CEC is a Setup-time toggle, not a couch action.
  const shown = context === 'actions'
    ? utils.filter((u) => u.id === 'openpuck')
    : utils;
  if (shown.length === 0) return null;

  return (
    <View style={styles.wrap}>
      <Text style={styles.h}>{context === 'actions' ? 'OPENPUCK RECEIVER' : 'UTILITIES'}</Text>
      {shown.map((u) => {
        const p = present(u);
        const color = p.tone === 'good' ? t.green : p.tone === 'action' ? t.blue : t.textFaint;
        const canFlash = u.id === 'openpuck' && u.state === 'board_ready' && probedTarget === target
          && (!target || (target.stage === 'ready' && u.serial_guard === true));
        const running = u.id === 'openpuck' && (busy !== null || targetBusy);
        const n = note[u.id];
        return (
          <View key={u.id} style={styles.row}>
            <Ionicons name={p.icon as never} size={20} color={color} style={styles.icon} />
            <View style={styles.body}>
              {u.id === 'openpuck' ? <Pressable
                onPress={() => setPuckExpanded(v => !v)} accessibilityRole="button"
                accessibilityLabel="OpenPuck receiver" accessibilityState={{ expanded: puckExpanded }}
                style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44 }}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.label}>{u.label}</Text>
                  <Text style={styles.sub}>{running ? 'Operation in progress…' : target ? `Updating receiver ${target.serial}` : autoflash ? 'Auto-flash armed' : 'Device info, diagnostics, pairing & firmware'}</Text>
                </View>
                <Ionicons name={puckExpanded ? 'chevron-down' : 'chevron-forward'} size={16} color={t.textFaint} />
              </Pressable> : <Text style={styles.label}>{u.label}</Text>}
              <View style={u.id === 'openpuck' && !puckExpanded ? { display: 'none' } : undefined}>
              <Text style={styles.sub}>{u.description}</Text>
              <Text style={[styles.status, { color }]}>{u.id === 'openpuck' && target && !canFlash
                ? target.stage === 'unconfirmed' ? 'Receiver unconfirmed. Cancel this update and inspect again.'
                : u.serial_guard !== true ? 'Update your Couchside service to verify the receiver.'
                : target.stage === 'flashing' ? 'Writing firmware and checking receiver…'
                : 'Waiting for update mode. Mount NICENANO if prompted.'
                : p.line}</Text>
              {u.id === 'decky' ? renderDecky() : null}
              {u.id === 'openpuck' ? <OpenpuckDeviceTools
                busy={running} flashing={busy === 'flash' || target?.stage === 'flashing'} latest={latest} autoflash={autoflash}
                beginDeviceOperation={beginDeviceOperation}
                serialGuard={u.serial_guard === true} targeted={!!target} beginBootloader={beginBootloader}
              >
              {target ? (
                <View>
                  <Text style={styles.newerLine}>Target receiver · {target.serial}</Text>
                  <Pressable accessibilityRole="button" disabled={running} onPress={cancelTarget}
                    style={({ pressed }) => [styles.btn, { borderColor: t.blue, opacity: running ? .5 : pressed ? .8 : 1 }]}>
                    <Text style={[styles.btnText, { color: t.blue }]}>Cancel targeted update</Text>
                  </Pressable>
                </View>
              ) : null}
              {/* Manual flash — hidden while auto-flash is armed (it fires on
                  its own). Still shown for the one-off case. */}
              {canFlash && !autoflash ? (
                <Pressable
                  onPress={() => flashOpenpuck('pinned')}
                  disabled={running}
                  style={({ pressed }) => [
                    styles.btn,
                    { borderColor: t.blue, opacity: running ? 0.6 : pressed ? 0.8 : 1 },
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel={latest?.available && latest.pinned_tag
                    ? `Flash OpenPuck receiver with pinned version ${latest.pinned_tag}` : 'Flash OpenPuck receiver'}
                >
                  {running ? (
                    <ActivityIndicator size="small" color={t.blue} />
                  ) : (
                    <Ionicons name="flash-outline" size={16} color={t.blue} />
                  )}
                  <Text style={[styles.btnText, { color: t.blue }]}>
                    {running ? 'Flashing…' : latest?.available && latest.pinned_tag
                      ? `Flash receiver · pinned ${latest.pinned_tag}` : 'Flash receiver'}
                  </Text>
                </Pressable>
              ) : null}

              {/* Auto-flash (batch) — flash every board plugged in, no prompts. */}
              {u.id === 'openpuck' ? (
                <View style={styles.autoRow} testID="openpuck-autoflash">
                  <View style={styles.autoText}>
                    <Text style={styles.autoLabel}>Auto-flash</Text>
                    <Text style={styles.autoSub}>
                      {target ? 'Unavailable during a targeted update.' : autoflash
                        ? running
                          ? 'Flashing…'
                          : u.state === 'board_ready'
                            ? 'Board detected — flashing…'
                            : `Armed — plug in the next board.  Flashed: ${flashedCount}`
                        : 'Flash every board you plug in, one after another.'}
                    </Text>
                  </View>
                  <Switch
                    disabled={running || !!target}
                    value={!target && autoflash}
                    onValueChange={toggleAutoflash}
                    trackColor={{ true: t.blue }}
                    testID="openpuck-autoflash-switch"
                  />
                </View>
              ) : null}
              {/* Open the OpenPuck WebUSB configurator on the box's browser —
                  change mode/mappings, update firmware, or reboot into DFU, all
                  over WebUSB. Driven with the Watch pointer remote. */}
              {u.id === 'openpuck' ? (
                <Pressable
                  onPress={openConfigurator}
                  testID="openpuck-configurator"
                  style={({ pressed }) => [
                    styles.btn,
                    { borderColor: t.blue, opacity: pressed ? 0.8 : 1 },
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel="Open OpenPuck configurator on the box"
                >
                  <Ionicons name="open-outline" size={16} color={t.blue} />
                  <Text style={[styles.btnText, { color: t.blue }]}>
                    Open configurator on TV
                  </Text>
                </Pressable>
              ) : null}
              {u.id === 'openpuck' ? (
                <View style={styles.newer}>
                  {latest === null ? (
                    <Pressable
                      onPress={checkNewer}
                      disabled={checking}
                      accessibilityRole="button"
                      accessibilityLabel="Check for newer OpenPuck firmware"
                      style={({ pressed }) => [{ opacity: checking ? 0.6 : pressed ? 0.7 : 1 }]}
                    >
                      <Text style={styles.link}>
                        {checking ? 'Checking…' : 'Check for newer firmware'}
                      </Text>
                    </Pressable>
                  ) : latest.available && latest.tag ? (
                    <>
                      <Text style={styles.newerLine}>
                        {`Latest Couchside release · ${latest.tag}`}
                      </Text>
                      {canFlash && latest.is_newer && !autoflash ? (
                        <Pressable
                          onPress={() => flashOpenpuck('latest')}
                          disabled={running}
                          style={({ pressed }) => [
                            styles.btn,
                            { borderColor: t.blue, opacity: running ? 0.6 : pressed ? 0.8 : 1 },
                          ]}
                          accessibilityRole="button"
                          accessibilityLabel="Flash newest OpenPuck firmware"
                        >
                          {running ? (
                            <ActivityIndicator size="small" color={t.blue} />
                          ) : (
                            <Ionicons name="flash-outline" size={16} color={t.blue} />
                          )}
                          <Text style={[styles.btnText, { color: t.blue }]}>
                            {running ? 'Flashing…' : 'Flash newest'}
                          </Text>
                        </Pressable>
                      ) : (
                        <Text style={styles.newerHint}>{target && !canFlash ? '' : puckReleaseHint(u.state, autoflash)}</Text>
                      )}
                    </>
                  ) : (
                    <Text style={styles.newerLine}>
                      {latest.error === 'old-agent'
                        ? "Update the box's Couchside service to check for newer firmware."
                        : "Couldn't reach the box to check."}
                    </Text>
                  )}
                </View>
              ) : null}
              </OpenpuckDeviceTools> : null}
              {n ? (
                <Text accessibilityLiveRegion="polite" style={[styles.note, {
                  color: n.tone === 'ok' ? t.green : n.tone === 'err' ? t.red : t.blue,
                }]}>{n.msg}</Text>
              ) : null}
              </View>
            </View>
          </View>
        );
      })}
    </View>
  );
}

const makeStyles = (t: Palette) =>
  StyleSheet.create({
    wrap: { marginTop: 8 },
    h: { color: t.textFaint, fontSize: 11, fontWeight: '700', letterSpacing: 1, marginBottom: 6 },
    row: {
      flexDirection: 'row', gap: 12, paddingVertical: 12, paddingHorizontal: 12,
      backgroundColor: t.card, borderRadius: 12, borderWidth: 1, borderColor: t.cardBorder,
      marginBottom: 8,
    },
    icon: { marginTop: 2 },
    body: { flex: 1 },
    label: { color: t.text, fontWeight: '700', fontSize: 14 },
    sub: { color: t.textFaint, fontSize: 12, marginTop: 2, lineHeight: 17 },
    status: { fontSize: 12, marginTop: 6, fontWeight: '600' },
    btn: {
      flexDirection: 'row', alignItems: 'center', gap: 8, alignSelf: 'flex-start',
      marginTop: 10, paddingVertical: 8, paddingHorizontal: 14,
      borderWidth: 1, borderRadius: 10,
    },
    btnText: { flexShrink: 1, fontSize: 13, fontWeight: '700' },
    note: { fontSize: 12, marginTop: 8, fontWeight: '600', lineHeight: 17 },
    newer: { marginTop: 10 },
    link: { color: t.blue, fontSize: 12, fontWeight: '700' },
    newerLine: { color: t.textFaint, fontSize: 12, fontWeight: '600', lineHeight: 17 },
    newerHint: { color: t.textFaint, fontSize: 12, marginTop: 6 },
    autoRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      marginTop: 10,
      paddingTop: 10,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: t.cardBorder,
    },
    autoText: { flex: 1 },
    autoLabel: { color: t.text, fontSize: 14, fontWeight: '600' },
    autoSub: { color: t.textFaint, fontSize: 12, marginTop: 2 },
    deckyOpRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8 },
    deckyLog: {
      marginTop: 8, padding: 8, borderRadius: 8, backgroundColor: t.inset,
      borderWidth: 1, borderColor: t.cardBorder,
    },
    deckyLogLine: { color: t.textDim, fontSize: 10, fontFamily: mono, lineHeight: 14 },
    code: { fontFamily: mono, color: t.textDim },
  });
