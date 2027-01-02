import Ionicons from '@expo/vector-icons/Ionicons';
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, AppState, Modal, Pressable, ScrollView, StyleSheet, Text, View,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { api, ApiError } from '@/lib/api';
import { connFromBox } from '@/lib/boxConn';
import {
  controllerNames, controllerSnapshot, findController, findLimit, swapTargets, type ControllerRow, type ControllerAction,
} from '@/lib/controllerOrder';
import type { Box } from '@/lib/settings';
import { fmtLastSeen } from '@/lib/lastSeen';
import { useReducedMotion } from '@/lib/skin/motion';
import { mono, type Palette, useTheme, useThemedStyles } from '@/lib/theme';
import { secureControllerBox } from '@/lib/virtualController';
import ControllerIcon from './ControllerIcon';

type Snapshot = ReturnType<typeof controllerSnapshot>;
type Step = { page: 'list' } | { page: 'choose'; from: ControllerRow } | { page: 'power'; from: ControllerRow }
  | { page: 'swap'; from: ControllerRow; to: ControllerRow; token: string };
const list: Step = { page: 'list' };
const titles = { list: 'Controllers', choose: 'Swap players', swap: 'Swap players?', power: 'Turn off controller?' };
const expired = 'Player order may have changed. Refresh to continue.';

function failure(error: unknown, writing: boolean) {
  if (error instanceof ApiError) {
    if (error.status === 409) return expired;
    if (error.status === 404) return 'Controller management needs a newer Couchside agent on this host.';
    if (error.status === 403 || error.status === 401) return 'Check your pairing and permissions on this host.';
    if (error.status === 423) return 'Finish the approval on the host, then refresh.';
    if (error.status === 503 && !writing) return 'Open Steam on the host and refresh. If Steam is already open, Couchside can’t access its controller list. Check for an agent update or use Steam’s controller settings.';
  }
  return writing ? 'Couldn’t confirm the change. Refresh to check Steam before trying again.'
    : 'Couldn’t load controllers. Check that Steam is open and the host is connected, then refresh.';
}

// Mounted in Pad, keyed by pairing. Keep the established input session alive.
// Nothing opens a socket or allocates a new virtual controller here.
export default function ControllerOrder({ box, onOpen, onSeen, onVisibilityChange }: {
  box: Box; onOpen: () => void; onSeen: (ts: number) => void;
  onVisibilityChange: (visible: boolean) => void;
}) {
  const t = useTheme();
  const s = useThemedStyles(styles);
  const insets = useSafeAreaInsets();
  const { width, height, fontScale } = useWindowDimensions();
  const reducedMotion = useReducedMotion();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [step, setStep] = useState<Step>(list);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');
  const [signal, setSignal] = useState<number>();
  const [finding, setFinding] = useState<{ row: ControllerRow; count: number }>();
  const generation = useRef(0);
  const pending = useRef(false);
  const active = useRef<Snapshot | undefined>(undefined);

  const clearChoices = useCallback(() => {
    active.current = undefined;
    setSnapshot(undefined);
    setStep(list);
    setSignal(undefined);
    setFinding(undefined);
    setFeedback('');
  }, []);
  const close = useCallback(() => {
    ++generation.current;
    pending.current = false;
    clearChoices();
    setBusy(false);
    setOpen(false);
  }, [clearChoices]);

  // A native Modal leaves Pad focused. Pause its pointer sources until the
  // sheet closes, including a forced dismissal on handoff or pairing change.
  useLayoutEffect(() => {
    if (!open) return;
    onVisibilityChange(true);
    return () => onVisibilityChange(false);
  }, [open, onVisibilityChange]);
  useLayoutEffect(() => () => { ++generation.current; active.current = undefined; }, []);
  useEffect(() => {
    if (!open) return;
    const change = AppState.addEventListener('change', state => { if (state !== 'active') close(); });
    // On Android the native Modal can itself take window focus. Use app
    // lifecycle changes here. Tab blur unmounts this keyed component.
    return () => change.remove();
  }, [open, close]);

  useEffect(() => {
    if (!snapshot) return;
    const id = setTimeout(() => {
      if (active.current !== snapshot) return;
      clearChoices();
      setError(expired);
    }, Math.max(0, snapshot.expires - Date.now()));
    return () => clearTimeout(id);
  }, [snapshot, clearChoices]);
  useEffect(() => {
    if (!feedback) return;
    const id = setTimeout(() => { setSignal(undefined); setFeedback(''); }, 2500);
    return () => clearTimeout(id);
  }, [feedback]);

  // Grant is consumed synchronously, before awaiting TLS. A failed action
  // needs a manual refresh. A confirmed one gets a fresh order from Steam.
  async function run(command?: ControllerAction, message = '', identify?: number) {
    if (pending.current || AppState.currentState !== 'active') return;
    if (command && (!snapshot || snapshot !== active.current || !snapshot.take(command))) {
      clearChoices();
      setError(expired);
      return;
    }
    const id = ++generation.current;
    const current = () => id === generation.current && AppState.currentState === 'active';
    const conn = connFromBox(box);
    const target = command?.action === 'find' ? snapshot?.list.rows.find(r => r.find === command.token) : undefined;
    pending.current = true;
    setBusy(true);
    setError('');
    setFeedback('');
    setSignal(undefined);
    active.current = undefined;
    let writing = !!command;
    try {
      if (!secureControllerBox(conn)) {
        clearChoices();
        setError('Secure pairing is required. Pair this host in Setup first.');
        return;
      }
      if (command?.action === 'find' && target) {
        setFinding({ row: target, count: 0 });
        const sent = await findController(command.token,
          (pulse, valid) => api.controllers(conn, pulse, () =>
            valid() && (pulse.token !== command.token || !!snapshot?.fresh())),
          current, count => setFinding({ row: target, count }));
        if (!current()) return;
        setFinding(undefined);
        message = sent === 1 ? 'Sent one signal' : 'Sent ' + sent + ' signals';
        writing = false;
      } else if (command) {
        const reply = await api.controllers(conn, command, () => current() && !!snapshot?.fresh());
        if (!current()) return;
        if (!reply || typeof reply !== 'object' || !('ok' in reply) || reply.ok !== true) throw new Error();
        writing = false;
      }
      const started = Date.now();
      const raw = await api.controllers(conn, undefined, current);
      if (!current()) return;
      const next = controllerSnapshot(raw, started);
      if (next.list.rows.some(r => r.find) && started - (box.steamControllerSeen ?? 0) >= 30_000) onSeen(started);
      active.current = next;
      setSnapshot(next);
      setStep(list);
      setFeedback(message);
      if (identify && next.list.rows.find(r => r.player === identify)?.kind ===
        snapshot?.list.rows.find(r => r.player === identify)?.kind) setSignal(identify);
    } catch (e) {
      if (!current()) return;
      clearChoices();
      setError(target && writing ? 'Search stopped. Check that the controller is still connected, then refresh.'
        : (command && !writing ? message + '. ' : '') + failure(e, writing));
    } finally {
      if (id === generation.current) { pending.current = false; setBusy(false); }
    }
  }

  const stopFinding = () => {
    // Invalidate the pending wait and any request queued on the TLS connection.
    ++generation.current;
    pending.current = false;
    clearChoices();
    void run(undefined, 'Search stopped');
  };

  const rows = snapshot?.list.rows ?? [];
  const go = (target: Step) => {
    if (busy || !snapshot || snapshot !== active.current) return;
    setFeedback('');
    setSignal(undefined);
    setStep(target);
  };
  const choose = (from: ControllerRow) => {
    if (!snapshot) return;
    const choices = swapTargets(snapshot.list, from.player);
    const to = rows.find(row => row.player === choices[0]?.player);
    if (choices.length === 1 && to) go({ page: 'swap', from, to, token: choices[0].token });
    else go({ page: 'choose', from });
  };
  const action = (row: ControllerRow, icon: React.ComponentProps<typeof Ionicons>['name'],
    title: string, press: () => void, color = t.accent) => (
    <Pressable accessibilityLabel={title + ' Player ' + row.player + ', ' + controllerNames[row.kind]}
      accessibilityRole="button" disabled={busy} onPress={press} style={({ pressed }) => [s.option, pressed && s.pressed]}>
      <Ionicons name={icon} size={16} color={color} />
      <Text style={[s.buttonText, { color }]}>{title}</Text>
    </Pressable>
  );
  const player = (row: ControllerRow, to?: number, showFind = false) => (
    <View style={s.player}>
      <ControllerIcon kind={row.kind} size={width < 360 ? 37 : 44} />
      <View style={s.flex}>
        <Text style={[s.number, row.player === 1 && { color: t.green }]}>PLAYER {row.player}</Text>
        <Text style={s.name}>{controllerNames[row.kind]}</Text>
      </View>
      {showFind && !!row.find && <Pressable accessibilityRole="button"
        accessibilityLabel={'Find My Controller, Player ' + row.player}
        accessibilityHint="Sends up to five signals to this Steam Controller"
        disabled={busy} onPress={() => void run({ action: 'find', token: row.find! })}
        style={({ pressed }) => [s.find, pressed && s.pressed]}>
        <Ionicons name="locate-outline" color={t.accent} size={18} />
        <Text style={[s.buttonText, { color: t.accent }]}>Find</Text>
      </Pressable>}
      {to != null && <View style={s.line} accessibilityLabel={'Player ' + row.player + ' to Player ' + to}>
        <Text style={s.hint}>P{row.player}</Text>
        <Ionicons name="arrow-forward" color={t.textDim} size={16} />
        <Text style={[s.name, { color: t.green }]}>P{to}</Text>
      </View>}
    </View>
  );
  const cancel = <Pressable accessibilityRole="button" disabled={busy} style={s.button} onPress={() => go(list)}>
    <Text style={s.name}>Cancel</Text>
  </Pressable>;
  const initial = step.page === 'list';
  const wideText = width / fontScale < 325;
  const showSignalHint = rows.some(row => row.identify);
  const missing = !rows.some(row => row.kind === 'steam') && !!box.steamControllerSeen;
  return (
    <>
      <Pressable accessibilityRole="button" accessibilityLabel="Controllers" hitSlop={{ top: 6, bottom: 6 }}
        style={({ pressed }) => [s.open, pressed && s.pressed]} onPress={() => {
          onOpen();
          setOpen(true);
          void run();
        }}>
        <Ionicons name="game-controller-outline" size={17} color={t.accent} />
        <Text style={[s.buttonText, { color: t.accent }]}>Controllers</Text>
      </Pressable>
      {open && <Modal visible transparent animationType={reducedMotion ? 'none' : 'fade'}
        supportedOrientations={['portrait', 'landscape']} onRequestClose={() => initial || busy ? close() : go(list)}>
        <View style={s.shade}>
          <Pressable accessible={false} style={StyleSheet.absoluteFill} onPress={close} />
          <View accessibilityViewIsModal onAccessibilityEscape={close}
            style={[s.sheet, { maxHeight: height - insets.top - 12, paddingBottom: Math.max(12, insets.bottom) }]}>
            <View style={s.handle} />
            <View style={s.header}>
              <View style={s.flex}>
                <Text accessibilityRole="header" style={s.title}>{finding ? 'Find My Controller' : titles[step.page]}</Text>
                <View style={s.line}>
                  <View style={[s.dot, { backgroundColor: error ? t.amber : t.green }]} />
                  <Text numberOfLines={1} style={[s.hint, s.flex]}>{box.name || box.host}</Text>
                </View>
              </View>
              {busy && !finding && <ActivityIndicator color={t.accent} accessibilityLabel="Checking Steam" />}
              {initial && !busy && <Pressable accessibilityRole="button" accessibilityLabel="Refresh controllers"
                style={s.refresh} onPress={() => void run(undefined, 'Controller list refreshed')}>
                <Ionicons name="refresh" color={t.accent} size={21} />
              </Pressable>}
              {initial && !finding && <Pressable accessibilityRole="button" style={s.done} onPress={close}>
                <Text style={[s.name, { color: t.accent }]}>Done</Text>
              </Pressable>}
            </View>
            <ScrollView key={finding ? 'find' : step.page} style={s.scroll} contentContainerStyle={s.content} bounces={false}>
              {error ? <Text accessibilityRole="alert" style={[s.body, { color: t.amber }]}>{error}</Text>
                : finding ? <>
                  <View style={[s.card, { borderColor: t.green }]}>{player(finding.row)}</View>
                  <View style={s.line}>
                    <Ionicons name="volume-high-outline" color={t.green} size={22} />
                    <Text style={[s.name, s.flex]}>{finding.count
                      ? 'Signal ' + finding.count + ' of ' + findLimit : 'Sending first signal…'}</Text>
                    <View style={s.line}>
                      {Array.from({ length: findLimit }, (_, i) => <View key={i}
                        style={[s.dot, { backgroundColor: i < finding.count ? t.green : t.cardBorder }]} />)}
                    </View>
                  </View>
                  <Text style={s.body}>Listen for a chirp or vibration every two seconds. The search stops automatically.</Text>
                  <Pressable accessibilityRole="button" accessibilityLabel="Found it, stop search"
                    style={({ pressed }) => [s.button, { backgroundColor: t.accent }, pressed && s.pressed]}
                    onPress={stopFinding}>
                    <Text style={[s.name, { color: t.onAccent }]}>Found it · Stop</Text>
                  </Pressable>
                </>
                : !snapshot ? <Text style={s.body}>Checking Steam…</Text>
                : step.page === 'list' ? <>
                  <View style={s.line}>
                    <Text style={[s.number, s.flex]}>PLAYER ORDER</Text>
                    <Text style={s.hint}>{rows.length} connected</Text>
                  </View>
                  {!rows.length && !missing && <Text style={s.body}>No controllers connected. Find My Controller needs a live connection. Press the Steam button to reconnect, then refresh.</Text>}
                  {rows.map(row => {
                    const canSwap = swapTargets(snapshot.list, row.player).length > 0;
                    const sent = signal === row.player;
                    return <View style={[s.card, sent && { borderColor: t.green }]} key={row.player}>
                      {player(row, undefined, true)}
                      {(!!row.identify || canSwap || !!row.power) && <View style={s.options}>
                        {!!row.identify && action(row, sent ? 'checkmark' : 'pulse', sent ? 'Sent' : 'Identify',
                          () => void run({ action: 'identify', token: row.identify }, 'Signal sent to Player ' + row.player, row.player),
                          sent ? t.green : t.accent)}
                        {canSwap && action(row, 'swap-horizontal', 'Swap', () => choose(row))}
                        {!!row.power && action(row, 'power', 'Turn off', () => go({ page: 'power', from: row }), t.red)}
                      </View>}
                    </View>;
                  })}
                  {missing && <View style={[s.card, { padding: 12 }]}>
                    <Text style={s.name}>Steam Controller offline</Text>
                    <Text style={s.body}>Last seen here {fmtLastSeen(box.steamControllerSeen)}. Find works while connected. Press the Steam button to reconnect, then refresh.</Text>
                  </View>}
                  {(feedback || showSignalHint) && <Text accessibilityLiveRegion="polite"
                    style={[s.hint, s.info, !!feedback && { color: t.green }]}>
                    {feedback || (rows.some(r => r.find)
                      ? 'Identify signals once. Find repeats the signal for up to 10 seconds.'
                      : 'Identify sends a signal to the selected controller.')}
                  </Text>}
                </> : step.page === 'choose' ? <>
                  <Text style={s.number}>SWAP PLAYER {step.from.player} WITH…</Text>
                  {swapTargets(snapshot.list, step.from.player).map(({ player: n, token }) => {
                    const to = rows.find(row => row.player === n)!;
                    return <Pressable key={n} style={({ pressed }) => [s.card, s.line, pressed && s.pressed]}
                      accessibilityRole="button" onPress={() => go({ page: 'swap', from: step.from, to, token })}>
                      <View style={s.flex}>{player(to)}</View>
                      <Ionicons name="chevron-forward" size={20} color={t.accent} style={{ marginRight: 12 }} />
                    </Pressable>;
                  })}
                  {cancel}
                </> : step.page === 'power' ? <>
                  <View style={s.card}>{player(step.from)}</View>
                  <Text style={s.body}>This disconnects the wireless Steam Controller. Press its Steam button to turn it back on.</Text>
                  <View style={wideText ? s.stack : s.line}>
                    {cancel}
                    <Pressable accessibilityRole="button" disabled={busy} style={[s.button, { backgroundColor: t.red }]}
                      onPress={() => void run({ action: 'power', token: step.from.power }, 'Power-off sent to Player ' + step.from.player)}>
                      <Text style={[s.name, { color: t.onRed }]}>Turn off</Text>
                    </Pressable>
                  </View>
                </> : <>
                  <Text style={s.body}>Steam will use this player order.</Text>
                  <View style={s.card}>
                    {player(step.from, step.to.player)}
                    <View style={s.divider} />
                    {player(step.to, step.from.player)}
                  </View>
                  <View style={wideText ? s.stack : s.line}>
                    {cancel}
                    <Pressable accessibilityRole="button" disabled={busy} style={[s.button, { backgroundColor: t.accent }]}
                      onPress={() => void run({ action: 'swap', token: step.token },
                        'Players ' + step.from.player + ' and ' + step.to.player + ' swapped')}>
                      <Text style={[s.name, { color: t.onAccent }]}>Swap players</Text>
                    </Pressable>
                  </View>
                </>}
            </ScrollView>
          </View>
        </View>
      </Modal>}
    </>
  );
}

const styles = (t: Palette) => StyleSheet.create({
  flex: { flex: 1 },
  pressed: { opacity: 0.65 },
  find: {
    flexDirection: 'row', gap: 5, alignItems: 'center', justifyContent: 'center', minHeight: 44,
    paddingHorizontal: 10, borderRadius: 16, backgroundColor: t.card, maxWidth: '40%',
  },
  line: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  stack: { gap: 8 },
  open: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5,
    paddingHorizontal: 10, borderRadius: 99, borderColor: t.accent, borderWidth: 1,
    minHeight: 32, maxWidth: '52%', backgroundColor: t.inset,
  },
  shade: { flex: 1, justifyContent: 'flex-end', alignItems: 'center', backgroundColor: 'rgba(0,0,0,0.64)' },
  sheet: {
    backgroundColor: t.card, borderColor: t.cardBorder, borderWidth: 1, borderBottomWidth: 0,
    width: '100%', maxWidth: 550, paddingHorizontal: 16, borderTopLeftRadius: 25, borderTopRightRadius: 25,
  },
  handle: { backgroundColor: t.cardBorder, borderRadius: 9, width: 44, height: 5, alignSelf: 'center', marginVertical: 12 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 18 },
  title: { fontSize: 24, fontWeight: '700', letterSpacing: -0.6, color: t.text, marginBottom: 4 },
  dot: { width: 6, height: 6, borderRadius: 3 },
  refresh: { minWidth: 44, minHeight: 44, borderRadius: 24, alignItems: 'center', justifyContent: 'center', backgroundColor: t.inset },
  done: { minHeight: 44, minWidth: 44, justifyContent: 'center', alignItems: 'center' },
  scroll: { flexShrink: 1, flexGrow: 0 },
  content: { gap: 9, paddingBottom: 8 },
  card: { borderRadius: 17, backgroundColor: t.inset, borderWidth: 1, borderColor: t.cardBorder, overflow: 'hidden' },
  player: { flexDirection: 'row', alignItems: 'center', gap: 11, minHeight: 61, paddingVertical: 9, paddingHorizontal: 12 },
  number: { color: t.textDim, fontFamily: mono, fontSize: 11, fontWeight: '600', letterSpacing: 1, marginBottom: 3 },
  name: { fontSize: 15, fontWeight: '600', color: t.text, letterSpacing: -0.2 },
  body: { fontSize: 15, color: t.textDim, marginVertical: 8 },
  hint: { fontSize: 13, color: t.textDim },
  info: { marginTop: 8, textAlign: 'center' },
  options: { flexDirection: 'row', flexWrap: 'wrap', gap: 1, paddingTop: 1, backgroundColor: t.cardBorder },
  option: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5, minHeight: 45,
    flexGrow: 1, flexBasis: 85, paddingHorizontal: 4, backgroundColor: t.inset,
  },
  buttonText: { fontSize: 13, fontWeight: '600', flexShrink: 1, textAlign: 'center' },
  button: {
    minHeight: 46, flexGrow: 1, paddingHorizontal: 12, justifyContent: 'center', alignItems: 'center',
    borderRadius: 14, backgroundColor: t.inset,
  },
  divider: { height: 1, backgroundColor: t.cardBorder },
});
