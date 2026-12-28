import Ionicons from '@expo/vector-icons/Ionicons';
import { Redirect, router, useFocusEffect } from 'expo-router';
import { useCallback, useLayoutEffect, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useConfirm } from '@/components/ConfirmDialog';
import { Gated } from '@/components/Gated';
import { useLockOrientation } from '@/hooks/useLockOrientation';
import { api } from '@/lib/api';
import { pairingKey } from '@/lib/boxConn';
import { hapticLight, hapticSuccess, hapticWarning } from '@/lib/haptics';
import { useBoxes } from '@/lib/SettingsContext';
import type { Box } from '@/lib/settings';
import { useTheme, useThemedStyles, type Palette } from '@/lib/theme';
import {
  backendLabel, canGrantKeyboard, canOpenSavedPCs, controllerClient, controllerGate, roleName, runningReceiver, sameDevice, secureControllerBox, steamSetupMessage, systemLabel,
  ControllerVerificationError, type Check, type ControllerRequest,
} from '@/lib/virtualController';

type Role = 'handheld' | 'receiver';
type Task = 'check' | 'enable' | 'stop' | 'open' | 'verify' | 'revoke';
const steps = ['handheld', 'receiver'] as const;
const taskName = { check: 'Check both devices', enable: 'Enable controller', stop: 'Disable receiver',
  open: 'Open on handheld', verify: 'Retry connection check', revoke: 'Revoke keyboard access' };

// No network or saved credentials in the explicit web-only design review.
const demo = Platform.OS === 'web' && process.env.EXPO_PUBLIC_DEMO === '1';
function demoSession() {
  const boxes: Box[] = ['Legion Go 2', 'Steam Machine'].map((name, i) => ({
    id: 'demo-' + i, name, host: i ? 'living-room.local' : 'handheld.local', padMode: 'swipe',
    port: 8787, secure: true, tlsPort: 8788, pinModulus: String(i + 1).repeat(64), token: 'demo',
  }));
  let active = false;
  let keyboard = false;
  let loaded = false;
  const request: ControllerRequest = async (conn, body) => {
    const handheld = conn.host === boxes[0].host;
    const query = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
    const driver = !handheld && query?.has('driver') && !loaded;
    const standard = driver || query?.has('standard');
    if (!body) return { ok: true, model: handheld ? boxes[0].name : null, os: handheld ? 'steamos' : 'bazzite', canVerify: handheld, canSelectPC: handheld,
      canKeyboard: true, keyboardAccess: !handheld, keyboardEnabled: !handheld && keyboard,
      canEnableSteam: driver, backend: handheld ? null : standard ? 'standard' : 'steam', active, installed: active, paired: active };
    if (body.action === 'enable-steam' && driver) {
      if (query?.has('standard')) return { ok: false, error: 'Driver unavailable.' };
      loaded = true;
      return { ok: true };
    }
    if (body.action === 'prepare') return { ok: true, card: {
      cert: ['-----BEGIN CERTIFICATE-----', handheld ? 'QUFB' : 'QkJC', '-----END CERTIFICATE-----'].join('\n'),
      bluetooth: '', routes: [],
    } };
    if (body.action === 'pair' && body.role === 'receiver' && !handheld) {
      active = true;
      if (body.keyboard) keyboard = true;
    }
    if (body.action === 'disable-keyboard' && !handheld) keyboard = false;
    if (body.action === 'stop') active = false;
    return { ok: true, active, keyboard };
  };
  return { boxes, request };
}

function VirtualController() {
  useLockOrientation('portrait');
  const { boxes, ready } = useBoxes();
  const [fixture] = useState(() => demo ? demoSession() : null);
  const fleet = fixture?.boxes ?? boxes;
  if (!ready && !fixture) return null;
  // Re-pairing can replace credentials in place. A metadata refresh keeps the same key.
  return <Setup key={fleet.map(pairingKey).join('/')} boxes={fleet}
    request={fixture?.request ?? api.virtualController} />;
}
export default function ControllerRoute() {
  return <Gated fallback={<Redirect href="/(tabs)/actions" />}><VirtualController /></Gated>;
}

function Setup({ boxes, request }: { boxes: Box[]; request: ControllerRequest }) {
  const t = useTheme();
  const s = useThemedStyles(styles);
  const insets = useSafeAreaInsets();
  const confirm = useConfirm();
  const [chosen, setChosen] = useState<Partial<Record<Role, string>>>({});
  const [picker, setPicker] = useState<Role | null>(boxes.length === 1 ? 'receiver' : 'handheld');
  const [checked, setChecked] = useState<Check | null>(null);
  const [grantKeyboard, setGrantKeyboard] = useState(false);
  const [connection, setConnection] = useState<'enabled' | 'verified' | 'unverified' | null>(null);
  const enabled = !!connection;
  const [showGuide, setShowGuide] = useState(false);
  const saved = canOpenSavedPCs(checked);
  const [busy, setBusy] = useState<Task | null>(null);
  const [progress, setProgress] = useState('');
  const [feedback, setFeedback] = useState<{ error: boolean; message: string } | null>(null);
  const [gate] = useState(controllerGate);
  const handheld = boxes.find(b => b.id === chosen.handheld);
  const receiver = boxes.find(b => b.id === chosen.receiver);
  const backend = checked?.receiver?.backend;
  const steamSetup = steamSetupMessage(checked);
  const running = runningReceiver(checked);
  const eligible = boxes.filter(secureControllerBox);
  const enough = eligible.some(b => !sameDevice(eligible[0], b));
  const requestKeyboard = grantKeyboard && canGrantKeyboard(checked);

  function markPaired(resolved: Check) {
    if (!resolved.receiver?.backend) return;
    setChecked({ ...resolved, receiver: { ...resolved.receiver, active: true, autostart: true, installed: true,
      savedBackend: resolved.receiver.backend, paired: true, keyboardEnabled: requestKeyboard || resolved.receiver.keyboardEnabled } });
    setGrantKeyboard(false);
  }

  useLayoutEffect(() => () => gate.retire(), [gate]);
  useFocusEffect(useCallback(() => {
    setBusy(null);
    setGrantKeyboard(false);
    setChecked(null);
    setConnection(null);
    setFeedback(null);
    return () => gate.retire();
  }, [gate]));

  function select(role: Role, box: Box) {
    if (gate.busy()) return;
    hapticLight();
    setChosen({ ...chosen, [role]: box.id });
    setGrantKeyboard(false);
    setChecked(null);
    setConnection(null);
    setFeedback(null);
    setPicker(role === 'handheld' && !receiver ? 'receiver' : null);
  }

  function swap() {
    if (gate.busy() || !handheld || !receiver) return;
    hapticLight();
    setChosen({ handheld: receiver.id, receiver: handheld.id });
    setGrantKeyboard(false);
    setChecked(null);
    setConnection(null);
    setFeedback(null);
    setPicker(null);
  }

  async function run(task: Task) {
    if (!receiver || busy) return;
    const current = gate.begin();
    if (!current) return;
    setBusy(task);
    setProgress(handheld ? 'Checking both devices…' : 'Checking the receiver…');
    setFeedback(null);
    try {
      const client = controllerClient(handheld, receiver, request, current);
      if (task === 'check') {
        setGrantKeyboard(false);
        setConnection(null);
        setChecked(null);
        const result = await client.check();
        if (!current()) return;
        setChecked(result);
        if (!handheld && !result.issues.length && result.receiver && !result.receiver.autostart && runningReceiver(result) !== 'legacy') setFeedback({
          error: false, message: result.receiver.active ? 'Receiver is running.' : 'Receiver is off.',
        });
      } else if (task === 'enable' && checked?.receiver && (backend || steamSetup) && handheld) {
        setProgress('Waiting for approval…');
        const approved = await confirm({
          title: 'Enable Virtual Controller?',
          message: 'Set up ' + handheld.name + ' to control ' + receiver.name +
            (steamSetup ? '. ' + steamSetup : backend ? ' as a ' + backendLabel(backend) + '.' : '.') +
            ' Couchside will install software on both devices and exchange public pairing details. The receiver starts now and at login.' +
            (requestKeyboard ? '\n\nAllow ' + handheld.name + ' to type and send shortcuts to the focused app on ' + receiver.name +
              ' during controller sessions. This replaces any previous keyboard grant.' : ''),
          confirmText: 'Enable',
        });
        if (!current() || !approved) return;
        setProgress('Checking both devices…');
        const result = await client.enable(checked, step => { if (current()) setProgress(step); }, requestKeyboard, markPaired);
        if (!current()) return;
        setConnection(result);
        hapticSuccess();
      } else if (task === 'verify' && connection === 'unverified' && handheld) {
        setProgress('Checking the connection from the handheld…');
        await client.verify();
        if (!current()) return;
        setConnection('verified');
        hapticSuccess();
      } else if (task === 'open' && (enabled || saved) && handheld) {
        setProgress('Opening on your handheld…');
        await client.open();
        if (current()) setFeedback({ error: false, message: 'On ' + handheld.name +
          (connection === 'unverified' ? ', choose the correct PC and select paired Bluetooth, then tap Connect.'
            : checked?.handheld?.canSelectPC ? ', choose a saved PC or tap Find a PC. Check the selection before tapping Connect.'
            : ', tap Connect to start playing.') });
      } else if (task === 'revoke' && checked?.receiver?.keyboardEnabled) {
        setProgress('Waiting for approval…');
        const approved = await confirm({
          title: 'Revoke keyboard access?',
          message: 'Stop keyboard and shortcut input from the authorized handheld on ' + receiver.name +
            '. Controller pairing and gamepad input stay available.',
          confirmText: 'Revoke', destructive: true,
        });
        if (!current() || !approved) return;
        setProgress('Revoking keyboard access…');
        await client.disableKeyboard();
        if (!current()) return;
        setGrantKeyboard(false);
        setChecked({ ...checked, receiver: { ...checked.receiver, keyboardEnabled: false } });
        setFeedback({ error: false, message: 'Keyboard access revoked. Pairings saved.' });
        hapticSuccess();
      } else if (task === 'stop' && running === 'managed') {
        setProgress('Waiting for approval…');
        const approved = await confirm({
          title: 'Disable the receiver?',
          message: 'This disconnects any handheld using ' + receiver.name + '. Your pairings will stay saved.',
          confirmText: 'Disable', destructive: true,
        });
        if (!current() || !approved) return;
        setProgress('Disabling the receiver…');
        await client.stop();
        if (!current()) return;
        setConnection(null);
        setChecked(null);
        setFeedback({ error: false, message: 'Receiver disabled. Pairings saved.' });
      }
    } catch (e) {
      if (!current()) return;
      hapticWarning();
      if (e instanceof ControllerVerificationError && checked?.receiver) {
        // Pairing succeeded. Keep Disable and Bluetooth launch available.
        setConnection('unverified');
        setFeedback({ error: true, message: e.message });
        return;
      }
      // Keep an active receiver stoppable when an older running version
      // refuses a pairing. A fresh check is required before another setup.
      if (task !== 'open' && task !== 'revoke') {
        const previous = checked?.receiver;
        setChecked((previous?.active || previous?.autostart) && previous.installed
          ? { handheld: null, receiver: previous, issues: [] } : null);
        setConnection(null);
      }
      const detail = e instanceof Error ? e.message : 'Check both devices again.';
      // Preparing a legacy receiver can install its management tools even
      // when a later pairing step fails. Recheck before offering Disable.
      setFeedback({ error: true, message: running === 'legacy' && task === 'enable' && !/check both devices/i.test(detail)
        ? detail + ' Check both devices again to refresh receiver status.' : detail });
    } finally {
      if (current()) {
        gate.retire();
        setBusy(null);
      }
    }
  }

  function action(task: Task, secondary = false) {
    const disabled = !!busy || !receiver || ((task === 'enable' || task === 'open' || task === 'verify') && !handheld);
    return <Pressable testID={'vc-' + task} disabled={disabled} accessibilityRole="button"
      accessibilityState={{ disabled, busy: task === busy }} onPress={() => void run(task)}
      style={({ pressed }) => [s.button, secondary && s.secondary, (pressed || disabled) && s.inactive]}>
      <Text style={[s.buttonText, secondary && { color: task === 'stop' || task === 'revoke' ? t.red : t.accent }]}>{task === 'check' && !handheld && receiver ? 'Check receiver' : task === 'open' && !enabled ? 'Open saved PCs on handheld' : taskName[task]}</Text>
    </Pressable>;
  }

  function device(role: Role) {
    const isHand = role === 'handheld';
    const box = isHand ? handheld : receiver;
    const other = isHand ? receiver : handheld;
    const expanded = picker === role;
    const system = systemLabel(checked?.[role]?.os);
    const label = system ? roleName[role] + ' · ' + system : roleName[role];
    return <View key={role} style={s.section}>
      <Pressable accessibilityRole="button" accessibilityLabel={label + ', ' + (box?.name ?? 'Choose a device')}
        accessibilityState={{ expanded, disabled: !!busy }} testID={'vc-select-' + role} disabled={!!busy}
        onPress={() => setPicker(expanded ? null : role)}
        style={({ pressed }) => [s.row, pressed && s.inactive]}>
        <View style={s.icon}><Ionicons name={isHand ? 'game-controller-outline' : 'tv-outline'} size={23} color={t.accent} /></View>
        <View style={s.grow}>
          <Text style={s.eyebrow}>{label}</Text>
          <Text style={s.name}>{box?.name || 'Choose a device'}</Text>
          {box && <Text style={s.small}>{box.host}</Text>}
        </View>
        <Ionicons name={expanded ? 'chevron-up' : 'chevron-down'} color={t.textDim} size={18} />
      </Pressable>
      {expanded && boxes.map(b => {
        const paired = secureControllerBox(b);
        const taken = !!other && sameDevice(b, other);
        const disabled = !paired || taken || !!busy;
        return <Pressable key={b.id} accessibilityRole="radio"
          accessibilityState={{ checked: box?.id === b.id, disabled }}
          accessibilityLabel={b.name + ', ' + b.host + (taken ? ', already selected' : !paired ? ', pair securely in Setup' : '')}
          testID={'vc-option-' + role + '-' + b.id} disabled={disabled} onPress={() => select(role, b)}
          style={({ pressed }) => [s.choice, pressed && s.inactive]}>
          <Ionicons name={box?.id === b.id ? 'radio-button-on' : 'radio-button-off'} size={20} color={disabled ? t.textFaint : t.accent} />
          <View style={s.grow}>
            <Text style={[s.option, disabled && { color: t.textDim }]}>{b.name}</Text>
            <Text style={s.small}>{taken ? 'Already selected' : !paired ? 'Pair securely in Setup' : b.host}</Text>
          </View>
        </Pressable>;
      })}
    </View>;
  }

  const message = feedback?.message ?? checked?.issues.join('\n');
  const canEnable = !!(backend || steamSetup) && !!checked?.handheld?.model && checked.issues.length === 0;
  return <View style={[s.screen, { paddingTop: insets.top }]}>
    <View style={s.header}>
      <Pressable accessibilityLabel="Back" accessibilityRole="button" style={s.back}
        onPress={() => router.canGoBack() ? router.back() : router.replace('/(tabs)/actions')}>
        <Ionicons name="chevron-back" size={25} color={t.text} />
      </Pressable>
      <Text accessibilityRole="header" style={s.title}>Virtual Controller</Text>
      <Text style={s.badge}>Beta</Text>
    </View>
    <ScrollView contentContainerStyle={[s.body, { paddingBottom: insets.bottom + 32 }]}>
      <Text style={s.lede}>Control your Steam Machine or living-room PC over Wi-Fi or Bluetooth. Couchside detects SteamOS and Bazzite on each device. Bazzite support is experimental.</Text>
      <View style={s.section}>
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: showGuide }}
          testID="vc-handheld-guide" style={s.row} onPress={() => setShowGuide(value => !value)}>
          <View style={s.icon}><Ionicons name="game-controller-outline" size={23} color={t.accent} /></View>
          <View style={s.grow}>
            <Text style={s.name}>Pair from your handheld</Text>
            <Text style={s.small}>Find nearby PCs without a phone.</Text>
          </View>
          <Ionicons name={showGuide ? 'chevron-up' : 'chevron-down'} color={t.textDim} size={18} />
        </Pressable>
        {showGuide && <>
          <Text style={s.detail}>1. Update both Couchside agents to 2.9.146 or later. Open the updated Virtual Controller shortcut in Steam on your handheld.</Text>
          <Text style={s.detail}>2. Choose a nearby PC. If you already have saved PCs, tap Find a PC. Use Enter IP address if discovery misses your PC.</Text>
          <Text style={s.detail}>3. Compare the check codes on both screens. Only if they match, enter the six-digit TV PIN on the handheld and tap Pair controller.</Text>
          <Text style={s.detail}>4. Tap Connect. Disconnect before switching PCs. Make default sets which PC is selected next time.</Text>
          <Text style={s.small}>Pairing enables gamepad input and starts the receiver at login. Use phone setup below for optional keyboard access.</Text>
        </>}
      </View>
      {demo && <Text style={s.small}>Demo devices · No changes are made</Text>}
      {!enough && <View style={s.section}>
        <Text style={s.name}>Set up with this phone</Text>
        <Text style={s.detail}>Pair your handheld and receiving PC securely in Setup. Update Couchside on both devices before checking compatibility.</Text>
        <Pressable accessibilityRole="button" testID="vc-setup" onPress={() => router.navigate('/(tabs)/setup')}
          style={s.button}><Text style={s.buttonText}>Open Setup</Text></Pressable>
      </View>}
      {eligible.length > 0 && <>
        {enough ? steps.map(device) : device('receiver')}
        {handheld && receiver && !busy && !enabled && <Pressable accessibilityRole="button"
          testID="vc-swap" onPress={swap} style={s.swap}>
          <Ionicons name="swap-vertical" color={t.accent} size={18} />
          <Text style={s.swapText}>Swap devices</Text>
        </Pressable>}
        {!busy && message ? <Text accessibilityLiveRegion="polite" style={feedback?.error || checked?.issues.length ? s.warning : s.detail}>{message}</Text> : null}
        {!busy && running === 'legacy' && !checked?.issues.length && <Text style={s.detail}>This receiver was set up separately. Select both devices and tap Enable controller once to manage it here.</Text>}
        {!busy && running === 'managed' && checked?.receiver?.autostart && !enabled && <Text style={s.detail}>
          {checked.receiver.active ? 'Receiver is running and starts at login.' : 'Receiver is stopped but still set to start at login. Disable it to turn off automatic startup.'}
        </Text>}
        {busy ? <View style={s.notice} accessibilityLiveRegion="polite">
          <ActivityIndicator color={t.accent} />
          <Text style={[s.detail, s.grow]}>{progress}</Text>
        </View> : null}
        {canEnable && <View style={s.section} testID="vc-result" accessibilityLiveRegion="polite">
          <View style={s.notice}>
            <Ionicons name={connection === 'unverified' ? 'alert-circle-outline' : enabled ? 'checkmark-circle' : 'shield-checkmark-outline'}
              size={22} color={connection === 'unverified' ? t.text : t.green} />
            <Text style={[s.name, s.grow]}>{connection === 'verified' ? 'Connection verified' : connection === 'unverified' ? 'Connection unverified'
              : enabled ? 'Receiver enabled' : checked.receiver?.active ? 'Receiver is running' : 'Ready to set up'}</Text>
          </View>
          <Text style={s.detail}>{checked.handheld?.model} → {steamSetup ? 'Steam Controller 2 (automatic setup)' : backend && backendLabel(backend)}</Text>
          {steamSetup ? <Text style={s.small}>{steamSetup}</Text> : backend === 'standard' && <Text style={s.small}>
            {!enabled && running === 'managed' && checked.receiver?.canEnableSteam
              ? 'To switch to Steam Controller 2, tap Disable receiver, then check both devices again.'
              : 'Steam Controller 2 is unavailable. This receiver supports standard gamepad controls.'}
          </Text>}
          {!enabled && canGrantKeyboard(checked) && <View style={s.choice}>
            <View style={s.grow}>
              <Text style={s.option}>Grant keyboard and shortcut access</Text>
              <Text style={s.small}>Let this handheld type in the focused app on the receiver during controller sessions.</Text>
              {checked.receiver?.keyboardEnabled && <Text style={s.small}>A new grant replaces the current one. Leave off to keep existing access.</Text>}
            </View>
            <Switch testID="vc-keyboard" accessibilityLabel="Grant keyboard and shortcut access"
              accessibilityHint="This handheld can type in the focused app on the receiver during controller sessions."
              disabled={!!busy} value={requestKeyboard} onValueChange={value => { if (!gate.busy()) setGrantKeyboard(value); }} />
          </View>}
          {connection === 'unverified' ? <Text style={s.small}>Retry the network check or open the controller to use paired Bluetooth devices.</Text>
            : enabled && <Text style={s.small}>{!feedback ? 'Check the selected PC on your handheld, then tap Connect. ' : ''}Triple-click View to disconnect.</Text>}
        </View>}
        {!enabled && (!canEnable ? action('check') : <>{action('enable')}{action('check', true)}</>)}
        {connection === 'unverified' && action('verify')}
        {enabled && action('open', connection === 'unverified')}
        {!enabled && saved && action('open', true)}
        {enabled && connection !== 'unverified' && feedback?.error && action('check', true)}
        {checked?.receiver?.keyboardEnabled && <View style={s.section}>
          <Text style={s.detail}>One handheld has keyboard and shortcut access on this receiver.</Text>
          {action('revoke', true)}
        </View>}
        {running === 'managed' && action('stop', true)}
      </>}
    </ScrollView>
  </View>;
}

const styles = (t: Palette) => StyleSheet.create({
  screen: { flex: 1, backgroundColor: t.bg },
  header: { flexDirection: 'row', alignItems: 'center', paddingRight: 18, gap: 6,
    borderBottomWidth: 1, borderBottomColor: t.cardBorder, paddingVertical: 6 },
  title: { fontSize: 20, fontWeight: '700', color: t.text, flexShrink: 1 },
  back: { minWidth: 46, minHeight: 46, justifyContent: 'center', alignItems: 'center' },
  badge: { fontSize: 12, fontWeight: '700', borderRadius: 7, backgroundColor: t.accent + '1A',
    color: t.accent, paddingVertical: 3, paddingHorizontal: 8, overflow: 'hidden' },
  body: { gap: 14, maxWidth: 600, width: '100%', alignSelf: 'center', padding: 18 },
  lede: { color: t.textDim, fontSize: 16, lineHeight: 23 },
  row: { flexDirection: 'row', gap: 12, alignItems: 'center', minHeight: 52 },
  icon: { height: 44, width: 44, borderRadius: 14, backgroundColor: t.accent + '1A',
    justifyContent: 'center', alignItems: 'center' },
  grow: { flex: 1 },
  section: { borderRadius: 18, padding: 16, gap: 10, backgroundColor: t.card,
    borderColor: t.cardBorder, borderWidth: 1 },
  eyebrow: { fontSize: 13, color: t.textDim, fontWeight: '600' },
  name: { fontSize: 17, fontWeight: '700', color: t.text },
  option: { fontSize: 15, fontWeight: '600', color: t.text },
  choice: { flexDirection: 'row', gap: 12, alignItems: 'center', paddingTop: 12, paddingBottom: 4,
    borderTopColor: t.cardBorder, borderTopWidth: 1, minHeight: 56 },
  detail: { fontSize: 15, lineHeight: 22, color: t.text },
  small: { fontSize: 13, color: t.textDim, lineHeight: 19 },
  notice: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  swap: { flexDirection: 'row', gap: 6, alignItems: 'center', justifyContent: 'center',
    alignSelf: 'center', minHeight: 44, paddingHorizontal: 12, marginVertical: -8 },
  swapText: { color: t.accent, fontSize: 14, fontWeight: '600' },
  button: { paddingHorizontal: 14, paddingVertical: 13, minHeight: 50,
    borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: t.accent },
  secondary: { backgroundColor: t.card, borderColor: t.cardBorder, borderWidth: 1 },
  buttonText: { color: t.onAccent, textAlign: 'center', fontWeight: '700', fontSize: 16 },
  inactive: { opacity: 0.55 },
  warning: { backgroundColor: t.redDeep, color: t.onRedDeep, borderRadius: 12,
    overflow: 'hidden', padding: 14, fontSize: 14, lineHeight: 21 },
});
