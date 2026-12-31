import Ionicons from '@expo/vector-icons/Ionicons';
import { useFocusEffect } from 'expo-router';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Linking, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { useConfirm } from '@/components/ConfirmDialog';
import { api, ApiError } from '@/lib/api';
import { PORTAL_FREE_BETA } from '@/lib/basicRemote';
import { connFromBox, pairingKey } from '@/lib/boxConn';
import { hapticLight, hapticWarning } from '@/lib/haptics';
import {
  canManagePortal, canManagePortalStartup, canVerifyPortal, portalAction, portalApprovalTitle,
  portalDescription, portalInProgress, portalMessage, portalSource, portalStatus,
  type PortalCommand, type PortalStatus,
} from '@/lib/portalAddon';
import {
  handhelds, headlessAllowed, setupGrant, startHeadless, type Handheld, type HeadlessAction, type PairScreen, type SetupGrant,
} from '@/lib/portalHeadless';
import type { Box } from '@/lib/settings';
import { useBoxes } from '@/lib/SettingsContext';
import { mono, readableTint, useTheme, useThemedStyles, type Palette } from '@/lib/theme';
import { controllerGate, secureControllerBox } from '@/lib/virtualController';

const nativeSetup = Platform.OS === 'ios' || Platform.OS === 'android';
const sharing = 'Steam Home and games also shares Steam menus, notifications and playback audio, and allows Store and account actions.';
const demo = Platform.OS === 'web' && process.env.EXPO_PUBLIC_DEMO === '1';

// The web-only preview has no credentials and never sends a request to a device.
function demoDevice() {
  const query = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
  const update = !!query?.has('update');
  const p: PortalStatus = {
    id: 'portal', role: query?.has('host') ? 'host' : 'handheld', supported: true, available: true,
    installed: update, enabled: update, busy: false, version: update ? '0.1' : '', update_available: update,
    detail: '', state: 'idle', requested_enabled: null, remote_paused: false,
    expires_in: 0, attempts_remaining: 0, retry_after: 0,
  };
  let deadline = 0;
  return async (cmd?: PortalCommand) => {
    if (cmd && 'enabled' in cmd) {
      deadline = Date.now() + 120000;
      p.state = 'pending';
      p.requested_enabled = cmd.enabled;
      p.attempts_remaining = 5;
    }
    p.expires_in = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    if (p.state === 'pending') {
      if (!p.expires_in) p.state = 'expired';
      else if (cmd && 'pin' in cmd) {
        if (cmd.pin === '246810') {
          p.state = 'installing';
          deadline = Date.now() + 1800;
        } else if (--p.attempts_remaining === 0) p.state = 'locked';
      }
    } else if (p.state === 'installing' && !p.expires_in) {
      p.installed = true;
      p.enabled = !!p.requested_enabled;
      p.update_available = false;
      p.version = '0.2';
      p.state = 'approved';
    }
    p.remote_paused = p.state === 'pending';
    return { ...p };
  };
}

function PortalAccessNote() {
  const s = useThemedStyles(styles);
  return <Text style={s.small}>
    {PORTAL_FREE_BETA
      ? 'Couchside Portal is free for everyone during beta. After beta, you’ll need Couchside Forever Unlock. Already own it? Portal is included at no extra cost.'
      : 'Portal is included with Couchside Forever Unlock at no extra cost.'}
  </Text>;
}

// Keep the corresponding source available even before pairing or when the host is offline.
function PortalSourceLink({ status }: { status?: PortalStatus | null }) {
  const t = useTheme();
  const s = useThemedStyles(styles);
  const source = portalSource(status);
  const [failed, setFailed] = useState(false);
  return <>
    <Pressable accessibilityRole="link" style={[s.row, { minHeight: 44 }]} onPress={() => {
      setFailed(false);
      void Linking.openURL(source.url)
        .catch(() => setFailed(true));
    }}>
      <Text style={[s.body, { color: t.accent }]}>{source.label}</Text>
    </Pressable>
    {failed && <Text accessibilityRole="alert" style={s.warn}>Could not open the source download in your browser.</Text>}
  </>;
}

export function PortalAddonCard() {
  const { ready, activeBox } = useBoxes();
  const s = useThemedStyles(styles);
  if (!ready) return null;
  if (!activeBox || (!demo && !secureControllerBox(activeBox))) {
    return <View style={s.card}>
      <Text style={s.title}>Couchside Portal</Text>
      <PortalAccessNote />
      <Text style={s.body}>{activeBox
        ? 'Pair this device again in Boxes using its secure QR code or PIN to manage Portal.'
        : 'Pair a handheld or gaming PC in Boxes, then select it here to install Portal.'}</Text>
      <PortalSourceLink />
    </View>;
  }
  // A re-pair, even with the same device ID, retires all requests and the input field.
  return <PortalDevice key={pairingKey(activeBox)} box={activeBox} />;
}

function failureMessage(err: unknown, writing: boolean) {
  if (err instanceof ApiError) {
    if (err.kind === 'unauthorized') return 'Pair this device again in Boxes to manage Portal.';
    if (err.status === 404) return 'This agent does not offer Portal. Update Couchside on the device, then refresh here.';
    if (err.status === 409) return 'This request is no longer available. Check the device and refresh.';
    if (err.status === 403) return 'Use the securely paired phone that started this request.';
  }
  return writing
    ? 'Could not confirm the change. Refresh to check the device before trying again.'
    : 'Could not check Portal. Make sure the device is awake and connected.';
}

function PortalDevice({ box }: { box: Box }) {
  const t = useTheme();
  const s = useThemedStyles(styles);
  const [fixture] = useState(() => demo ? demoDevice() : null);
  const [status, setStatus] = useState<PortalStatus | null>(null);
  const [error, setError] = useState('');
  const [pin, setPin] = useState('');
  const [incorrect, setIncorrect] = useState(false);
  const [writing, setWriting] = useState(false);
  const [tips, setTips] = useState(false);
  const confirm = useConfirm();
  const [profile, setProfile] = useState<Handheld | null>(null);
  const [steam, setSteam] = useState(false);
  const [screen, setScreen] = useState<PairScreen | null>(null);
  const [notice, setNotice] = useState('');
  const setup = useRef<ReturnType<typeof startHeadless> | null>(null);
  const authorize = useRef<((cmd: HeadlessAction) => void) | null>(null);
  const claim = useRef<((code: string) => void) | null>(null);
  const [code, setCode] = useState('');
  const [approved, setApproved] = useState(false);
  const grant = useRef<SetupGrant | null>(null);

  // Do not restart approval on a metadata refresh (e.g. a newer lastIp).
  const target = useRef(box);
  useLayoutEffect(() => { target.current = box; }, [box]);
  const [gate] = useState(controllerGate);
  const submit = useRef<((cmd?: PortalCommand) => void) | null>(null);
  useLayoutEffect(() => () => {
    gate.retire();
    setup.current?.retire();
    grant.current?.clear();
  }, [gate]);
  useFocusEffect(useCallback(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let posting = false;
    let latest: PortalStatus | null = null;
    let expiry: ReturnType<typeof setTimeout> | undefined;

    function forget() {
      clearTimeout(expiry);
      setup.current?.retire();
      setup.current = null;
      grant.current?.clear();
      grant.current = null;
      setCode('');
      setApproved(false);
      setScreen(null);
      setProfile(null);
      setSteam(false);
    }

    async function claimCode(value: string) {
      if (!nativeSetup || fixture || !latest || posting || !submit.current ||
          !headlessAllowed(latest, 'authorize') || !/^[0-9]{8}$/.test(value) ||
          AppState.currentState !== 'active') return;
      clearTimeout(timer);
      gate.retire();
      const current = gate.begin()!;
      posting = true;
      forget();
      setWriting(true);
      setNotice('');
      const conn = connFromBox(target.current);
      const started = Date.now();
      try {
        const response = await api.portalHeadless(conn, { action: 'authorize', code: value }, current);
        if (!current() || AppState.currentState !== 'active') return;
        const access = setupGrant(response, conn, started);
        if (!access) throw new Error('No setup permission.');
        grant.current = access;
        setApproved(true);
        // Do not reopen the code field from the previous GET during the refresh.
        latest = null;
        setStatus(null);
        expiry = setTimeout(() => {
          if (grant.current !== access) return;
          gate.retire();
          forget();
          posting = false;
          setWriting(false);
          setNotice('Setup approval expired. Run the command again to make more changes.');
          void run();
        }, access.expires - Date.now());
      } catch {
        if (!current()) return;
        hapticWarning();
        setNotice('Could not approve setup. Check the code on the host or run the command again for a new one.');
      } finally {
        if (current()) {
          posting = false;
          setWriting(false);
          void run();
        }
      }
    }

    // Suspend the ordinary status poll while confirming and pairing. The
    // confirmation belongs to this pairing and this foreground visit only.
    async function approve(cmd: HeadlessAction) {
      const access = grant.current;
      if (!nativeSetup || fixture || !latest || posting || !submit.current ||
          !access?.valid(target.current) || !headlessAllowed(latest, cmd.action) ||
          AppState.currentState !== 'active') return;
      clearTimeout(timer);
      gate.retire();
      const current = gate.begin()!;
      const host = target.current.name || target.current.host;
      const change = portalAction(latest, cmd.action !== 'disable');
      posting = true;
      setWriting(true);
      setNotice('');
      const accepted = await confirm(cmd.action !== 'pair' ? {
        title: change + ' Portal on ' + host + '?',
        message: cmd.action === 'disable'
          ? 'This stops Portal on this host and keeps your saved pairings for later.'
          : 'This will ' + change.toLowerCase() + ' the optional Portal beta on this host. Pair a handheld separately.',
        confirmText: change,
        destructive: cmd.action === 'disable',
      } : {
        title: 'Pair ' + handhelds[cmd.profile] + ' with ' + host + '?',
        message: 'This handheld can control Steam, browse your library and stream games with audio. ' +
          (cmd.steam ? sharing : 'Video is limited to games.') + ' Only pair a handheld you trust.',
        confirmText: 'Start pairing',
      });
      if (!current()) return;
      if (!accepted || !access.valid(target.current) || AppState.currentState !== 'active') {
        posting = false;
        setWriting(false);
        void run();
        return;
      }
      if (cmd.action === 'pair') setScreen({ state: 'waiting' });
      const destination = connFromBox(target.current);
      const cancel = cmd.action === 'pair' ? access.cancellation(destination) : undefined;
      setup.current = startHeadless(destination, cmd,
        (conn, action, live) => api.portalHeadless(conn, action, live, action.action === 'cancel' ? cancel : access),
        view => { if (current()) setScreen(view); },
        result => {
          if (!current()) return;
          setup.current = null;
          setScreen(null);
          setSteam(false);
          setProfile(null);
          posting = false;
          setWriting(false);
          if (result === 'installing') {
            latest = null;
            setStatus(previous => previous && { ...previous, state: 'installing', requested_enabled: cmd.action !== 'disable' });
            timer = setTimeout(() => void run(), 1000);
            return;
          }
          if (result === 'paired' && cmd.action === 'pair') setNotice(handhelds[cmd.profile] + ' paired with ' + host + '.');
          if (result === 'expired') setNotice('Pairing expired. Start a new request to try again.');
          if (result === 'failed') {
            forget();
            setNotice('Could not confirm this change. Check the host status and request a fresh code before trying again.');
          }
          void run();
        });
    }

    // One request at a time. A tap supersedes a poll. Never retry a write.
    async function run(cmd?: PortalCommand) {
      if (posting || !submit.current) return;
      if (cmd && 'startup' in cmd && (!latest || typeof cmd.startup !== 'boolean' ||
          !canManagePortalStartup(latest, cmd.startup))) return;
      clearTimeout(timer);
      gate.retire();
      const current = gate.begin()!;
      if (cmd) {
        setNotice('');
        posting = true;
        setPin('');
        setWriting(true);
        hapticLight();
      }
      let delay = 30000;
      try {
        let reply: unknown;
        let verifiedStatus = false;
        try {
          reply = fixture ? await fixture(cmd) : await api.portalAddon(connFromBox(target.current), cmd, current);
          verifiedStatus = !fixture && !cmd;
        } catch (err) {
          // Only the ordinary PIN flow may include an updated status in a
          // rejected response. A failed headless check never offers fallback controls.
          if (!cmd || !(err instanceof ApiError) || (err.status !== 403 && err.status !== 429)) throw err;
          const rejected = portalStatus(err.body);
          if (!rejected || rejected.headless) throw err;
          reply = rejected;
        }
        if (!current()) return;
        const parsed = portalStatus(reply);
        if (!parsed) throw new Error('Invalid Portal status');
        // Only a successful pinned status GET can offer headless approval.
        const next = verifiedStatus ? parsed : { ...parsed, headless: false, setup_ready: false };
        if (!next.headless || next.role !== 'host' || !next.supported ||
            (grant.current && (next.setup_ready || !grant.current.valid(target.current)))) forget();
        if (!headlessAllowed(next, 'authorize')) setCode('');
        if (!canVerifyPortal(next)) {
          setPin('');
          setIncorrect(false);
        } else if (cmd && 'pin' in cmd) {
          setIncorrect(true);
          hapticWarning();
        }
        latest = next;
        if (!headlessAllowed(next, 'pair')) {
          setProfile(null);
          setSteam(false);
        }
        setStatus(next);
        setError('');
        if (portalInProgress(next) || next.remote_paused || next.setup_ready) delay = 1000;
        else if (next.headless && !grant.current) delay = 3000;
        else if (next.retry_after > 0) delay = Math.min(10000, next.retry_after * 1000);
        else if (next.busy) delay = 5000;
      } catch (err) {
        if (!current()) return;
        latest = null;
        if (!(err instanceof ApiError) || err.kind === 'unauthorized' || err.hint || err.kind === 'http') forget();
        setCode('');
        setStatus(null);
        setPin('');
        setIncorrect(false);
        setError(failureMessage(err, !!cmd));
        delay = err instanceof ApiError && (err.status === 404 || err.kind === 'unauthorized') ? 30000 : 4000;
      } finally {
        if (current()) {
          posting = false;
          setWriting(false);
          timer = setTimeout(() => void run(), delay);
        }
      }
    }
    function reset() {
      clearTimeout(timer);
      gate.retire();
      submit.current = null;
      authorize.current = null;
      claim.current = null;
      forget();
      latest = null;
      setNotice('');
      posting = false;
      setPin('');
      setWriting(false);
      setIncorrect(false);
      setStatus(null);
      setError('');
    }
    function resume() {
      if (submit.current) return;
      submit.current = run;
      authorize.current = approve;
      claim.current = claimCode;
      void run();
    }
    if (!nativeSetup || AppState.currentState === 'active') resume();
    const sub = AppState.addEventListener('change', state => state === 'active' ? resume() : reset());
    return () => { sub.remove(); reset(); };
  }, [fixture, gate, confirm]));

  const p = status;
  const name = demo ? (p?.role === 'host' ? 'Steam Machine' : 'Legion Go 2') : box.name || box.host;
  const pending = p && canVerifyPortal(p);
  const headless = nativeSetup && p?.headless === true && p.role === 'host' && p.supported;
  const primary = !!p && !headless && canManagePortal(p, true);
  const disable = p && !headless && canManagePortal(p, false);
  const ready = headless && headlessAllowed(p, 'authorize');
  const canSubmit = ready && !writing && /^[0-9]{8}$/.test(code);
  const stateLabel = !p ? (error ? 'Unavailable' : 'Checking…') : !p.supported ? 'Unsupported'
    : p.enabled ? 'On' : p.installed ? 'Off' : 'Not installed';
  const message = p ? portalMessage(p) : '';
  const button = (label: string, cmd: PortalCommand, secondary = false) => {
    const disabled = writing || ('pin' in cmd && !/^[0-9]{6}$/.test(pin));
    const action = 'pin' in cmd ? 'confirm' : 'startup' in cmd ? (cmd.startup ? 'startup-enable' : 'startup-disable')
      : cmd.enabled ? 'enable' : 'disable';
    return <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled}
      testID={'portal-addon-' + action}
      style={({ pressed }) => [s.button, secondary && s.secondary, (pressed || disabled) && s.dim]}
      onPress={() => submit.current?.(cmd)}>
      <Text style={[s.buttonText, secondary && { color: t.text }]}>{label}</Text>
    </Pressable>;
  };

  return <View style={s.card} testID="portal-addon">
    <View style={s.row}>
      <Ionicons name="game-controller-outline" size={26} color={t.accent} />
      <Text style={s.title}>Couchside Portal</Text>
      {PORTAL_FREE_BETA && <Text style={s.badge}>Beta</Text>}
      <Pressable accessibilityRole="button" accessibilityLabel="Refresh Portal status" disabled={writing}
        style={({ pressed }) => [s.icon, pressed && s.dim]} onPress={() => submit.current?.()}>
        {writing || (!p && !error) ? <ActivityIndicator color={t.accent} /> :
          <Ionicons name="refresh" size={20} color={t.textDim} />}
      </Pressable>
    </View>
    {!pending && <PortalAccessNote />}
    <View style={[s.row, s.device]}>
      <Ionicons name={p?.role === 'handheld' ? 'phone-landscape-outline' : 'desktop-outline'} size={21} color={t.textDim} />
      <View style={s.grow}>
        <Text style={s.heading}>{name}</Text>
        {!!p?.role && <Text style={s.small}>{p.role === 'host' ? 'Host' : 'Handheld'}
          {p.installed && !!p.version ? ' · ' + p.version : ''}</Text>}
      </View>
      <Text style={[s.status, p?.enabled && s.on]}>{stateLabel}</Text>
    </View>
    {!!error && <Text accessibilityRole="alert" style={s.warn}>{error}</Text>}
    {!!notice && <Text accessibilityLiveRegion="polite" style={s.body}>{notice}</Text>}
    {p && <>
      {pending ? <>
        <Text style={s.heading}>{portalApprovalTitle(p)}</Text>
        {p.requested_startup !== undefined && <Text style={s.small}>
          Portal stays on. The change takes effect the next time you restart your Steam Machine.
        </Text>}
        <Text style={s.body}>Enter the six-digit PIN shown on {name}.</Text>
        <TextInput testID="portal-addon-pin" accessibilityLabel="Six-digit PIN from device"
          value={pin} onChangeText={v => { setPin(v.replace(/[^0-9]/g, '').slice(0, 6)); setIncorrect(false); }}
          keyboardType="number-pad" inputMode="numeric" maxLength={6} autoCorrect={false} autoComplete="off"
          secureTextEntry editable={!writing} placeholder="••••••" placeholderTextColor={t.textFaint} style={s.pin} />
        {incorrect && <Text accessibilityRole="alert" style={s.warn}>Incorrect PIN. Try again.</Text>}
        <Text style={s.small}>{p.expires_in}s left · {p.attempts_remaining} {p.attempts_remaining === 1 ? 'attempt' : 'attempts'} remaining</Text>
        {button(writing ? 'Checking PIN…' : 'Confirm PIN', { pin })}
        <Text style={s.small}>Remote viewing and input are paused. To cancel, decline on the device or let the PIN expire.</Text>
      </> : <>
        {p.supported && !portalInProgress(p) && <Text style={s.body}>
          {portalDescription(p)}
        </Text>}
        {p.supported && !portalInProgress(p) && <Text style={s.small}>
          Connect the host to Ethernet when possible. Weak or busy Wi-Fi can cause input lag{p.controller_only ? '.' : ', stutters or audio dropouts.'}
        </Text>}
        {!!message && !ready && (!headless || p.busy || !p.available || portalInProgress(p) || p.state === 'failed') &&
          <Text accessibilityLiveRegion="polite" style={s.body}>{message}</Text>}
        {p.retry_after > 0 && !portalInProgress(p) && <Text style={s.small}>Another change is available in {p.retry_after}s.</Text>}
        {portalInProgress(p) && <ActivityIndicator color={t.accent} />}
        {headless && !portalInProgress(p) && <View style={s.setup} testID="portal-headless">
          <Text style={s.heading}>Headless setup</Text>
          {!approved ? <>
            <Text style={s.body}>In a terminal on {name}, run</Text>
            <Text selectable style={s.command}>couchside portal headless</Text>
            {ready ? <>
              <Text style={s.small}>Enter the eight-digit code from that terminal. This lets you manage Portal here for up to 15 minutes. Keep this screen open.</Text>
              {p.remote_paused && <Text style={s.small}>Remote viewing and input are paused during approval.</Text>}
              <TextInput testID="portal-setup-code" accessibilityLabel="Eight-digit code from host terminal"
                value={code} onChangeText={v => setCode(v.replace(/[^0-9]/g, '').slice(0, 8))}
                keyboardType="number-pad" inputMode="numeric" maxLength={8} autoCorrect={false} autoComplete="off"
                secureTextEntry editable={!writing} placeholder="••••••••" placeholderTextColor={t.textFaint}
                style={[s.pin, s.code]} />
              <Pressable accessibilityRole="button" accessibilityState={{ disabled: !canSubmit }} disabled={!canSubmit}
                testID="portal-setup-authorize" style={({ pressed }) => [s.button, (pressed || !canSubmit) && s.dim]}
                onPress={() => claim.current?.(code)}>
                <Text style={s.buttonText}>{writing ? 'Checking code…' : 'Approve setup'}</Text>
              </Pressable>
            </> : <Text style={s.small}>Keep this tab open. When the host shows a code, enter it here to approve setup without a TV.</Text>}
          </> : screen ? <>
            {screen.state === 'waiting' ? <>
              <Text style={s.body}>On {profile && handhelds[profile]}, open Portal and choose Remote → Bazzite. Keep this screen open.</Text>
              <ActivityIndicator color={t.accent} />
            </> : screen.pin ? <>
              <Text style={s.body}>Select Codes match on {profile && handhelds[profile]} and enter this PIN there. Keep it private.</Text>
              <Text style={s.pin} testID="portal-pair-pin">{screen.pin}</Text>
            </> : <>
              <Text style={s.body}>Compare both groups with {profile && handhelds[profile]}. Cancel if either group differs.</Text>
              <Text style={s.check}>{screen.check}</Text>
              <Pressable accessibilityRole="button" testID="portal-match" style={({ pressed }) => [s.button, pressed && s.dim]}
                onPress={() => setup.current?.match(screen.check)}>
                <Text style={s.buttonText}>Codes match · Show PIN</Text>
              </Pressable>
            </>}
            <Pressable accessibilityRole="button" style={({ pressed }) => [s.button, s.secondary, pressed && s.dim]}
              onPress={() => setup.current?.cancel()}>
              <Text style={[s.buttonText, { color: t.text }]}>Cancel pairing</Text>
            </Pressable>
          </> : <>
            <Text style={s.small}>Setup approved. Leaving this screen or switching apps ends this approval.</Text>
            {headlessAllowed(p, 'install') && <Pressable accessibilityRole="button" disabled={writing} testID="portal-headless-install"
              style={({ pressed }) => [s.button, (pressed || writing) && s.dim]}
              onPress={() => authorize.current?.({ action: 'install' })}>
              <Text style={s.buttonText}>{portalAction(p, true)} Portal</Text>
            </Pressable>}
            {headlessAllowed(p, 'pair') && <>
              <Text style={s.small}>Choose the handheld you want to pair with {name}.</Text>
              <View style={s.row}>
                {(['deck-oled', 'deck'] as const).map(key =>
                  <Pressable key={key} accessibilityRole="button" accessibilityState={{ selected: profile === key }}
                    disabled={writing} onPress={() => { setProfile(key); setSteam(false); }}
                    style={({ pressed }) => [s.option, s.grow, profile === key && s.selected, pressed && s.dim]}>
                    <Text style={s.optionLabel}>{handhelds[key]}</Text>
                  </Pressable>)}
              </View>
              {profile && <>
                {([false, true] as const).map(full =>
                  <Pressable key={String(full)} accessibilityRole="radio" accessibilityState={{ checked: steam === full }}
                    disabled={writing} onPress={() => setSteam(full)}
                    style={({ pressed }) => [s.row, s.option, steam === full && s.selected, pressed && s.dim]}>
                    <Ionicons name={steam === full ? 'radio-button-on' : 'radio-button-off'} size={20} color={t.accent} />
                    <Text style={[s.optionLabel, s.grow]}>{full ? 'Steam Home and games' : 'Games only'}</Text>
                  </Pressable>)}
                <Text style={s.small}>{steam ? sharing : 'Share game video and audio. The handheld can control Steam and browse your library.'}</Text>
                <Pressable accessibilityRole="button" disabled={writing} testID="portal-headless-pair"
                  style={({ pressed }) => [s.button, (pressed || writing) && s.dim]}
                  onPress={() => authorize.current?.({ action: 'pair', profile, steam })}>
                  <Text style={s.buttonText}>Pair {handhelds[profile]}</Text>
                </Pressable>
              </>}
            </>}
            {headlessAllowed(p, 'disable') && <Pressable accessibilityRole="button"
              disabled={writing} testID="portal-headless-disable"
              style={({ pressed }) => [s.button, s.secondary, (pressed || writing) && s.dim]}
              onPress={() => authorize.current?.({ action: 'disable' })}>
              <Text style={[s.buttonText, { color: t.text }]}>Disable Portal</Text>
            </Pressable>}
          </>}
        </View>}
        {!screen && (primary || disable) && <>
          {primary && button(portalAction(p, true) + ' Portal', { enabled: true })}
          {canManagePortalStartup(p, true) && button(p.streaming_startup === 'fallback'
            ? 'Retry streaming at startup' : 'Turn on streaming at startup', { enabled: true, startup: true }, primary)}
          {canManagePortalStartup(p, false) && button('Turn off streaming at startup', { enabled: true, startup: false }, true)}
          {disable && button('Disable Portal', { enabled: false }, true)}
          <Text style={s.small}>Changes require a PIN shown on {name}. Remote viewing and input pause during approval.</Text>
        </>}
        {!screen && p.supported && !portalInProgress(p) && <>
          <Pressable accessibilityRole="button" accessibilityState={{ expanded: tips }}
            style={[s.row, s.help]} onPress={() => setTips(v => !v)}>
            <Ionicons name="help-circle-outline" color={t.textDim} size={21} />
            <Text style={[s.heading, s.grow]}>How to play</Text>
            <Ionicons name={tips ? 'chevron-up' : 'chevron-down'} color={t.textDim} size={18} />
          </Pressable>
          {tips && <>
            {headless ? <Text style={s.body}>Approve setup on this phone. On your handheld, open Portal → Remote → Bazzite. Compare the two groups on both screens before revealing the pairing PIN.</Text> : <>
              <Text style={s.body}>Install Portal on the host and the handheld. Enter each device’s approval PIN here in Couchside. For a host without a screen, follow Headless setup on its card.</Text>
              <Text style={s.body}>On the same home network, choose Host on the gaming computer and Remote on the handheld.</Text>
              <Text style={s.body}>If shown, compare the codes on both screens. Only continue if they match. Enter the host’s pairing PIN on the handheld.</Text>
            </>}
            <Text style={s.body}>Click both sticks together (L3 + R3) to open the menu.{(!p.controller_only || p.streaming_startup === 'ready') && ' On supported hosts, turn on “Show game on handheld” to stream.'}</Text>
            <Text style={s.body}>This beta supports Steam Deck OLED and Legion Go 2 handhelds. {p.streaming_startup
              ? 'On Steam Machine, streaming at startup adds video support. You choose when to start a stream.'
              : 'Bazzite Deck NVIDIA hosts support streaming in Gaming Mode. A stock Steam Machine supports controller mode only.'}</Text>
            <Text style={s.body}>For smoother play, use a strong 5 or 6 GHz Wi-Fi signal on the handheld. If the host also uses Wi-Fi, check its signal too. Try pausing large downloads.</Text>
          </>}
        </>}
      </>}
    </>}
    {!pending && !screen && <PortalSourceLink status={p} />}
    {demo && <Text style={s.small}>Preview only · No device changes{pending ? ' · Test PIN 246810' : ''}</Text>}
  </View>;
}

const styles = (t: Palette) => StyleSheet.create({
  card: { padding: 16, gap: 12, borderRadius: 18, backgroundColor: t.card, borderWidth: 1, borderColor: t.cardBorder },
  row: { flexDirection: 'row', gap: 9, alignItems: 'center' },
  title: { fontSize: 19, fontWeight: '800', color: t.text, flex: 1 },
  badge: { fontSize: 12, fontWeight: '700', color: readableTint(t.amber, t.inset), backgroundColor: t.inset, borderRadius: 8,
    paddingHorizontal: 8, paddingVertical: 4, overflow: 'hidden' },
  icon: { width: 44, height: 44, marginRight: -9, justifyContent: 'center', alignItems: 'center' },
  device: { padding: 13, backgroundColor: t.inset, borderRadius: 12 },
  grow: { flex: 1, gap: 3 },
  heading: { color: t.text, fontSize: 16, fontWeight: '700' },
  body: { color: t.textDim, fontSize: 15, lineHeight: 21 },
  small: { color: t.textDim, fontSize: 13, lineHeight: 19 },
  status: { color: t.textDim, fontSize: 13, fontWeight: '700', maxWidth: '46%' },
  on: { color: readableTint(t.green, t.inset) },
  button: { backgroundColor: t.accent, minHeight: 50, paddingHorizontal: 14, paddingVertical: 13, borderRadius: 14,
    alignItems: 'center', justifyContent: 'center' },
  buttonText: { color: t.onAccent, fontWeight: '700', textAlign: 'center', fontSize: 16 },
  secondary: { backgroundColor: t.inset, borderWidth: 1, borderColor: t.cardBorder },
  dim: { opacity: 0.55 },
  pin: { borderRadius: 12, padding: 12, textAlign: 'center', fontFamily: mono, fontSize: 26, letterSpacing: 9,
    color: t.text, backgroundColor: t.inset, borderColor: t.accent, borderWidth: 1 },
  command: { fontFamily: mono, color: t.text, backgroundColor: t.inset, borderRadius: 10,
    padding: 12, overflow: 'hidden', fontSize: 14 },
  code: { fontSize: 24, letterSpacing: 5 },
  setup: { borderTopWidth: 1, borderColor: t.cardBorder, gap: 10, paddingTop: 12 },
  option: { minHeight: 46, borderWidth: 1, borderColor: t.cardBorder, backgroundColor: t.inset, borderRadius: 12,
    paddingHorizontal: 10, paddingVertical: 10, justifyContent: 'center' },
  selected: { borderColor: t.accent, borderWidth: 2 },
  optionLabel: { color: t.text, fontSize: 15, fontWeight: '600', textAlign: 'center' },
  check: { color: readableTint(t.green, t.card), fontSize: 25, fontFamily: mono, textAlign: 'center', letterSpacing: 2 },
  warn: { fontSize: 14, lineHeight: 20, color: readableTint(t.red, t.card) },
  help: { borderTopWidth: 1, borderColor: t.cardBorder, minHeight: 44, paddingTop: 8 },
});
