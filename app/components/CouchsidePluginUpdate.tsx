/** First-party update shared by Setup → Account and the protected installed plugin row. */
import Ionicons from '@expo/vector-icons/Ionicons';
import * as Clipboard from 'expo-clipboard';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { confirmRestartDecky, deckyConfirm } from '@/components/DeckyCard';
import { usePoll } from '@/hooks/usePoll';
import { api, ApiError } from '@/lib/api';
import {
  CERTIFICATE_FIX, PANEL_ZIP, panelCompletion, panelProbe, panelReply, type PanelCommand, type PanelStep,
} from '@/lib/couchsidePlugin';
import { compareSemver } from '@/lib/deckyPlugins';
import { hapticLight, hapticSuccess, hapticWarning } from '@/lib/haptics';
import { useSettings } from '@/lib/SettingsContext';
import { mono, useTheme, useThemedStyles, type Palette } from '@/lib/theme';

type Props = { inline?: boolean; disabled?: boolean };

/** Manual URL install is only a recovery option for confirmed, older panels. */
function GameModeFallback() {
  const t = useTheme();
  const styles = useThemedStyles(makeStyles);
  const [expanded, setExpanded] = useState(false);
  const [feedback, setFeedback] = useState('');
  async function copy() {
    const copied = await Clipboard.setStringAsync(PANEL_ZIP).catch(() => false);
    setFeedback(copied ? 'URL copied to this phone.' : 'Select the URL above and copy it manually.');
  }
  return <View style={styles.inline}>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded }} testID="couchside-plugin-fallback"
      style={styles.head} onPress={() => { setExpanded(!expanded); setFeedback(''); }}>
      <Text style={styles.label}>Game Mode fallback</Text>
      <Ionicons name={expanded ? 'chevron-up' : 'chevron-down'} size={16} color={t.blue} />
    </Pressable>
    {expanded && <>
      <Text style={styles.copy}>Use this only if a certificate error blocks the update. Manual installation skips Couchside’s automatic signature check.</Text>
      <Text style={styles.copy}>1. In Game Mode, open Decky Settings → General and enable Developer mode.</Text>
      <Text style={styles.copy}>2. Open Developer → Install Plugin from URL. Tap the URL field.</Text>
      <Text selectable style={styles.version}>{PANEL_ZIP}</Text>
      <Pressable style={styles.button} onPress={copy} accessibilityRole="button" testID="couchside-plugin-copy">
        <Text style={styles.label}>Copy plugin URL</Text>
      </Pressable>
      {!!feedback && <Text style={styles.copy} accessibilityLiveRegion="polite">{feedback}</Text>}
      <Text style={styles.copy}>3. In Couchside on your phone, open the keyboard and tap Paste.</Text>
      <Text style={styles.copy}>4. Review the URL and confirm the install in Decky. Turn Developer mode back off if you enabled it for this update.</Text>
    </>}
  </View>;
}

export function CouchsidePluginUpdate(props: Props) {
  const { boxKey } = useSettings();
  // A re-pair can change the credentials at the same address. Never carry a
  // pending PIN, an alert callback or a job over to the new pairing.
  return boxKey ? <Updater key={boxKey} {...props} /> : null;
}

function Updater({ inline, disabled }: Props) {
  const { settings, boxKey } = useSettings();
  const t = useTheme();
  const styles = useThemedStyles(makeStyles);
  const [step, setStep] = useState<PanelStep>({ kind: 'idle' });
  const [pin, setPin] = useState('');
  const [working, setWorking] = useState(false);
  const live = useRef(true);
  const sending = useRef(false);
  const current = () => live.current;
  useEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);

  const waiting = step.kind === 'waiting';
  const poll = usePoll(() => panelProbe(
    () => api.couchsidePlugin(settings), () => api.deckyPlugins(settings),
  ), waiting ? 2000 : 30000, true, boxKey);
  const status = poll.data?.legacy === false ? poll.data.status : null;
  const installed = poll.data?.legacy ? poll.data.installed : status?.installed;
  const refresh = poll.refresh;

  useEffect(() => {
    if (!status || working || poll.error) return;
    if (step.kind === 'waiting') {
      const result = panelCompletion(step, status);
      if (result) {
        if (result.kind === 'error') hapticWarning();
        else hapticSuccess();
        setStep(result);
      }
    } else if (step.kind === 'idle' && status.job && !status.job.done) {
      // Reattach after returning to this screen while an update is running.
      setStep({ kind: 'waiting', id: status.job.id, version: status.job.version });
      refresh();
    }
  }, [status, step, working, poll.error, refresh]);

  useEffect(() => {
    if (step.kind !== 'pin' && step.kind !== 'waiting') return;
    const expiring = step.kind === 'pin';
    const timer = setTimeout(() => {
      if (sending.current) return;
      setPin('');
      setStep({ kind: 'error', message: expiring ? 'PIN expired. Check again for a new PIN.'
        : 'Still waiting for confirmation. Check the installed version again shortly.' });
      refresh();
    }, expiring ? Math.max(0, step.expires - Date.now()) : 180_000);
    return () => clearTimeout(timer);
  }, [step, refresh]);

  async function send(body: PanelCommand) {
    if (!live.current || sending.current || !installed) return;
    sending.current = true;
    setWorking(true);
    setPin('');
    hapticLight();
    try {
      const result = await api.couchsidePluginOp(settings, body, current);
      if (!live.current) return;
      const next = panelReply(body, result, installed, step);
      if (next.kind === 'error' || next.kind === 'pin' && next.message) hapticWarning();
      setStep(next);
    } catch (e) {
      if (!live.current) return;
      const uncertain = body.action === 'start' || body.action === 'confirm';
      setStep({ kind: 'error', message: e instanceof ApiError && (e.kind === 'http' || e.kind === 'unauthorized')
        ? e.message : uncertain ? 'Connection interrupted. Check the plugin status before retrying.'
        : 'Couldn’t reach the device. Try again.' });
    } finally {
      sending.current = false;
      if (live.current) { setWorking(false); refresh(); }
    }
  }

  // Decky can load the new backend while the Quick Access menu still shows
  // the old one. Offer a separate, confirmed restart only where available.
  const restart = step.kind === 'restart';
  const loader = usePoll(() => api.deckyLoader(settings), 15000, restart, boxKey);
  async function restartDecky() {
    if (!live.current || sending.current || loader.data?.restart_action !== 'restart-decky') return;
    sending.current = true;
    setWorking(true);
    try {
      const result = await api.runAction(settings, 'restart-decky', current);
      if (!live.current) return;
      setStep(result.ok ? { kind: 'idle', message: 'Restart requested. Reopen Quick Access in a few seconds.' }
        : { kind: 'error', message: 'The plugin is installed. Restart Decky on the device to reload the menu.' });
    } catch {
      if (live.current) setStep({ kind: 'error', message: 'Couldn’t confirm the restart. Check the Decky menu on the device.' });
    } finally {
      sending.current = false;
      if (live.current) { setWorking(false); refresh(); }
    }
  }

  if (!installed && !waiting && !working && !poll.data?.legacy) {
    if (step.kind === 'error') {
      return <Text style={styles.error} accessibilityLiveRegion="polite">{step.message}</Text>;
    }
    return null;
  }

  const busy = !!disabled || working || waiting || !!status?.busy;
  const button = (label: string, press: () => void, id: string, locked = busy, primary = false) => (
    <Pressable onPress={press} testID={'couchside-plugin-' + id} accessibilityRole="button" disabled={locked}
      style={({ pressed }) => [styles.button, primary && styles.primary, (pressed || locked) && styles.dim]}>
      <Text style={[styles.label, primary && styles.onPrimary]}>{label}</Text>
    </Pressable>
  );
  const check = () => send({ action: 'check' });
  const confirm = (version: string, repair = false) => deckyConfirm(
    repair ? 'Repair Couchside ' + version + '?' : 'Update the Couchside plugin to ' + version + '?',
    'Install the official signed update on ' + settings.host + '? The Couchside panel will briefly reload. ' +
    'A newer bundled Couchside service may update too.' +
    (status?.pin_required ? ' You’ll need the PIN shown in Game Mode.' : ''),
    repair ? 'Repair' : 'Update', () => void send({ action: 'start', version }));

  return <View style={inline ? styles.inline : styles.card} testID="couchside-plugin-card">
    {!inline && <View style={styles.head}>
      <Ionicons name="extension-puzzle-outline" size={17} color={t.blue} />
      <Text style={styles.heading}>Couchside plugin for Decky</Text>
    </View>}
    {installed && <Text style={styles.version}>Installed {installed}</Text>}
    {working || waiting ? <View style={styles.head} accessibilityLiveRegion="polite">
      <ActivityIndicator size="small" color={t.blue} />
      <Text style={styles.copy}>{poll.error || poll.data?.legacy ? 'Reconnecting to your device…'
        : step.kind === 'waiting' ? 'Updating to ' + step.version + '…' : 'Working…'}</Text>
    </View> : poll.data?.legacy ? <>
      <Text style={styles.copy}>Update the Couchside service in Setup → Account to check for signed plugin updates.</Text>
      {poll.data.canRepair && !poll.error && !disabled && <GameModeFallback />}
    </>
    : step.kind === 'pin' ? <>
      <Text style={styles.copy}>Enter the six-digit PIN from Game Mode on {settings.host}. It expires in two minutes.</Text>
      <TextInput style={styles.pin} value={pin} placeholder="000000" placeholderTextColor={t.textFaint}
        accessibilityLabel="Game Mode PIN" keyboardType="number-pad" autoComplete="off"
        testID="couchside-plugin-pin" maxLength={6} onChangeText={v => setPin(v.replace(/\D/g, ''))} />
      {!!step.message && <Text style={styles.error} accessibilityLiveRegion="polite">{step.message}</Text>}
      <View style={styles.buttons}>
        {button('Cancel', () => void send({ action: 'cancel', session: step.session }), 'cancel', false)}
        {button('Confirm PIN', () => void send({ action: 'confirm', session: step.session, pin }), 'confirm',
          !!disabled || pin.length !== 6 || Date.now() >= step.expires, true)}
      </View>
    </> : restart ? <>
      <Text style={styles.copy} accessibilityLiveRegion="polite">Plugin installed. Restart Decky to refresh Quick Access.</Text>
      {!loader.loading && !loader.data?.restart_action && <Text style={styles.copy}>Restart the device when convenient.</Text>}
      <View style={styles.buttons}>
        {button('Done', () => setStep({ kind: 'idle' }), 'done', false)}
        {loader.data?.restart_action === 'restart-decky' && button('Restart Decky', () => confirmRestartDecky(restartDecky), 'restart', busy, true)}
      </View>
    </> : <>
      {step.kind === 'error' && <Text accessibilityLiveRegion="polite" style={styles.error}>{step.message}</Text>}
      {step.kind === 'idle' && !!step.message && <Text accessibilityLiveRegion="polite" style={styles.copy}>{step.message}</Text>}
      {step.kind === 'idle' && !step.message && compareSemver(installed, CERTIFICATE_FIX) === -1 &&
        <Text style={styles.copy}>If Decky reports a certificate error, update the plugin here.</Text>}
      {poll.error ? button('Reconnect', refresh, 'refresh', !!disabled) : status?.busy ?
        <Text style={styles.copy}>Decky is busy. Try again shortly.</Text>
        : status?.blocked ? <Text style={styles.copy}>{status.blocked}</Text>
        : step.kind === 'offer' && step.repair && step.version === installed
          ? <>
            <Text style={styles.copy}>The last installation could not be verified. Reinstall the signed plugin to repair it.</Text>
            {button('Repair ' + step.version, () => confirm(step.version, true), 'repair', busy, true)}
          </>
        : step.kind === 'offer' && !step.repair && compareSemver(step.version, installed) === 1
          ? button('Update to ' + step.version, () => confirm(step.version), 'update', busy, true)
        : button('Check for plugin updates', check, 'check')}
    </>}
  </View>;
}

const makeStyles = (t: Palette) => StyleSheet.create({
  card: { padding: 14, borderRadius: 12, borderWidth: 1, borderColor: t.cardBorder, backgroundColor: t.card, gap: 8, marginBottom: 14 },
  inline: { gap: 8 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  heading: { flex: 1, fontSize: 14, fontWeight: '700', color: t.text },
  version: { fontSize: 12, color: t.textDim, fontFamily: mono },
  copy: { flexShrink: 1, fontSize: 13, lineHeight: 18, color: t.textDim },
  error: { fontSize: 13, lineHeight: 18, color: t.red, fontWeight: '600' },
  pin: { backgroundColor: t.bg, color: t.text, borderColor: t.cardBorder, borderWidth: 1, borderRadius: 8,
    padding: 10, textAlign: 'center', fontSize: 20, fontFamily: mono, letterSpacing: 4 },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  button: { minHeight: 42, paddingHorizontal: 12, paddingVertical: 9, justifyContent: 'center', alignItems: 'center',
    borderWidth: 1, borderColor: t.cardBorder, borderRadius: 9 },
  primary: { backgroundColor: t.blue, borderColor: t.blue },
  label: { fontSize: 13, fontWeight: '700', color: t.blue },
  onPrimary: { color: t.onAccent },
  dim: { opacity: 0.55 },
});
