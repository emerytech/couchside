import { PadPresetSheet } from '@/components/PadPresetSheet';
import { padPresetLabel } from '@/lib/padPresets';
import { canOpenSetupPage, canShowPrefSection, PORTAL_FREE_BETA } from '@/lib/basicRemote';
import { usePortalSummary } from '@/hooks/usePortalSummary';
import { blockTabSwipe } from '@/lib/tabSwipe';
import { resetLicenseActivation } from '@/lib/licenseActivation';
import { useLicenseActivation } from '@/hooks/useLicenseActivation';
import { createContext, useContext } from 'react';
import type { StyleProp, ViewStyle, ViewProps } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import * as Linking from 'expo-linking';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BackHandler,
  Image,
  Keyboard,
  KeyboardAvoidingView,
  LayoutAnimation,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';

import { AgentUpdateBanner } from '@/components/AgentUpdateBanner';
import { CouchsidePluginUpdate } from '@/components/CouchsidePluginUpdate';
import { AppUpdateRow } from '@/components/AppUpdateRow';
import { useConfirm } from '@/components/ConfirmDialog';
import { NewsletterCard } from '@/components/NewsletterCard';
import { SystemUpdatesCard } from '@/components/SystemUpdatesCard';
import { DeckyCard } from '@/components/DeckyCard';
import { PortsCard } from '@/components/PortsCard';
import { PortalAddonCard } from '@/components/PortalAddonCard';
import { Gated } from '@/components/Gated';
import { LogsPanel } from '@/components/LogsPanel';
import { QrView } from '@/components/QrView';
import { BoxScanPair } from '@/components/BoxScanPair';
import { FleetDashboard } from '@/components/FleetDashboard';
import { SteamIntegrationCard } from '@/components/SteamIntegrationCard';
import { ItadIntegrationCard } from '@/components/ItadIntegrationCard';
import { WishlistNotifyToggle } from '@/components/WishlistNotifyToggle';
import { DirectTvSetup } from '@/components/DirectTvSetup';
import { BoxScanQr } from '@/components/BoxScanQr';
import { SetupProgress, SETUP_GUIDE_URL } from '@/components/SetupProgress';
import { UtilitiesSection } from '@/components/UtilitiesSection';
import { VirtualControllerCard } from '@/components/VirtualControllerCard';
import { sharePairingLink, type SharedPairing } from '@/lib/sharePairing';
import { GuideHoldSetup } from '@/components/GuideHoldSetup';
import { SmartTvSetup } from '@/components/SmartTvSetup';
import { TabScreen } from '@/components/TabScreen';
import { useReducedMotion } from '@/lib/skin/motion';
import { TourAnchor } from '@/components/TourAnchor';
import { registerScroller } from '@/hooks/useTourAnchor';
import { useLockOrientation } from '@/hooks/useLockOrientation';
import { api, ApiError } from '@/lib/api';
import { connectionForTest, pairingKey } from '@/lib/boxConn';
import { APP_BUILD, APP_VERSION, IS_PERSONAL_APK } from '@/lib/appVersion';
import { CrashLogCard } from '@/components/CrashLogCard';
import { isGenuinelyPurchased, recordPurchaseDate, IS_PERSONAL_BUILD, IS_DIRECT_BUILD } from '@/lib/entitlement';
import { useEntitlement } from '@/lib/EntitlementContext';
import { LicenseRedeemCard } from '@/components/LicenseRedeemCard';
import { openWriteReview } from '@/lib/review';
import {
  hapticLight,
  hapticSelection,
  hapticSuccess,
  setHapticsEnabled,
  useHapticsEnabled,
} from '@/lib/haptics';
import {
  setKeepAwakeEnabled,
  setKeepAwakeTimeoutMin,
  useKeepAwakeEnabled,
  useKeepAwakeTimeoutMin,
  type KeepAwakeTimeoutMin,
} from '@/lib/keepAwake';
import { navigateAfterPair } from '@/lib/postPair';
import { TV_STEPS, type TvStepPx } from '@/lib/tvNav';
import {
  MEDIA_HOLD_SKIP_SECS,
  MEDIA_SKIP_SECS,
  type MediaHoldSkipSec,
  type MediaSkipSec,
} from '@/lib/mediaSeek';
import { clearCompatCache } from '@/lib/compatFetch';
import { resetFeatureTour } from '@/hooks/useFeatureTour';
import { resetTips } from '@/lib/tips';
import { getPref, setPref, usePref } from '@/lib/prefs';
import { sectionOpen, toggleCollapsed, type PrefSectionId } from '@/lib/prefSections';
import { THEME_PICKER } from '@/lib/gameTheme';
import { aliasFromValue, iconValue } from '@/lib/appIcon';
import {
  appIconChoices,
  currentAppIcon,
  pendingAppIcon,
  requestAppIcon,
  subscribeAppIcon,
} from '@/lib/appIconNative';
import { previewFor } from '@/lib/appIconPreviews';
import { SKINS, SKIN_KEYS, setSkin, useSkinKey } from '@/lib/skin';
import { EFFECTS, EFFECT_KEYS, toggleEffect, useActiveEffects, useEffects } from '@/lib/effects';
import {
  buy,
  userFacingPurchaseError,
  getProduct,
  restoreFromUserAction,
  openRedeemCode,
  REDEEM_STORE_NAME,
} from '@/lib/purchase';
import { Box, DEFAULT_PORT, normalizeMac } from '@/lib/settings';
import { VolumeTarget } from '@/lib/api';
import { useBoxes } from '@/lib/SettingsContext';
import {
  ACCENTS,
  ACCENT_KEYS,
  accentColor,
  mono,
  packPalette,
  readableTint,
  setAccent,
  setThemeMode,
  setThemePack,
  THEME_PACKS,
  THEME_PACK_KEYS,
  useAccent,
  useResolvedScheme,
  useTheme,
  useThemePack,
  useThemedStyles,
  useThemeMode,
  type Palette,
} from '@/lib/theme';


/**
 * Modal that renders a box's pairing deep link as a scannable QR on a white
 * card (QRs need a light background + quiet zone). The host + token are shown
 * as small monospace text as a copy-by-hand fallback. Rendered by <QrView>
 * (pure-JS bit matrix -> Views): qrcode's toDataURL needs a canvas/zlib and
 * silently fails on native, which is exactly the "Could not render QR" bug.
 */
const QR_SIZE = 232;

// About-row app version: the NATIVE values, via lib/appVersion (the comment
// explaining why native and not expoConfig moved there with them).

// SETUP_GUIDE_URL now lives with the card that owns the "install the agent"
// story (components/SetupProgress.tsx) and is imported above — one definition,
// and importing it the other way round would make the two files a cycle.

function PairingQrModal({ box, onClose }: { box: Box; onClose: () => void }) {
  const styles = useThemedStyles(makeStyles);
  const [share, setShare] = useState<SharedPairing>();
  useEffect(() => {
    let active = true;
    void sharePairingLink(box, api.ping).then(link => { if (active) setShare(link); });
    return () => { active = false; };
  }, [box]);
  const caption = {
    ready: 'Scan with another device to pair it',
    offline: 'Couldn’t reach this computer. Check that it’s awake and on the same network, then open Show pairing QR again.',
    unverified: 'Open Couchside on your computer and scan a fresh pairing code to verify this connection.',
    manual: "This computer’s address can’t be shared as a code. Enter the details below on the other device.",
  };
  return (
    <Modal
      visible
      transparent
      animationType="fade"
      onRequestClose={onClose}>
      <Pressable style={styles.qrBackdrop} onPress={onClose}>
        {/* Stop taps on the sheet itself from closing the modal. */}
        <Pressable style={styles.qrSheet} onPress={() => {}}>
          <Text style={styles.qrTitle}>{box?.name ?? 'Pair box'}</Text>
          {share?.state === 'ready' && (
            <View style={styles.qrCard}>
              <QrView value={share.url} size={QR_SIZE} />
            </View>
          )}
          <Text style={styles.qrCaption}>
            {share ? caption[share.state] : 'Checking pairing details…'}
          </Text>
          {(share?.state === 'ready' || share?.state === 'manual') && (
            <View style={styles.qrFallback}>
              <Text style={styles.qrFallbackText} selectable>
                {box.host}:{box.port}
              </Text>
              <Text style={styles.qrFallbackToken} selectable numberOfLines={1}>
                {box.token}
              </Text>
            </View>
          )}
          <Pressable
            onPress={onClose}
            style={({ pressed }) => [styles.qrClose, pressed && styles.pressed]}>
            <Text style={styles.qrCloseText}>CLOSE</Text>
          </Pressable>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

type StepState =
  | { state: 'idle' }
  | { state: 'running' }
  | { state: 'ok'; detail: string }
  | { state: 'fail'; detail: string };

function errDetail(e: unknown): string {
  if (e instanceof ApiError) return `${e.kind}: ${e.message}`;
  return e instanceof Error ? e.message : String(e);
}

function StepRow({ label, step }: { label: string; step: StepState }) {
  const t = useTheme();
  const styles = useThemedStyles(makeStyles);
  const mark =
    step.state === 'ok' ? '✓' : step.state === 'fail' ? '✗' : step.state === 'running' ? '…' : '·';
  const color =
    step.state === 'ok'
      ? t.green
      : step.state === 'fail'
        ? t.red
        : t.textFaint;
  return (
    <View style={styles.stepRow}>
      <Text style={[styles.stepMark, { color }]}>{mark}</Text>
      <View style={styles.stepBody}>
        <Text style={styles.stepLabel}>{label}</Text>
        {(step.state === 'ok' || step.state === 'fail') && (
          <Text style={[styles.stepDetail, { color }]}>{step.detail}</Text>
        )}
      </View>
    </View>
  );
}

/** Subtle entitlement pill: trial countdown (amber) / unlocked (green). */
function EntitlementPill() {
  const t = useTheme();
  const styles = useThemedStyles(makeStyles);
  const { entitlement, ready } = useEntitlement();
  if (!ready) return null;
  // A store-unreachable fail-open must not claim "Unlocked": report the real
  // trial clock it still carries, so the Buy button beside it makes sense.
  const purchased = isGenuinelyPurchased(entitlement);
  const label = IS_PERSONAL_BUILD ? 'Unlocked · personal build' : purchased
    ? 'Unlocked, thank you'
    : entitlement.trialDaysLeft > 0
      ? `Trial: ${entitlement.trialDaysLeft} day${entitlement.trialDaysLeft === 1 ? '' : 's'} left`
      : 'Trial ended';
  const color = IS_PERSONAL_BUILD || purchased
    ? t.green
    : entitlement.trialDaysLeft > 0
      ? t.amber
      : t.red;
  return (
    <View style={[styles.pill, { borderColor: color }]}>
      <Text style={[styles.pillText, { color }]}>{label}</Text>
    </View>
  );
}

/** Subtle gold Early Adopter badge: purchased before the cutoff, local-only. */
function EarlyAdopterBadge() {
  const styles = useThemedStyles(makeStyles);
  const { entitlement, ready } = useEntitlement();
  if (!ready || !entitlement.isEarlyAdopter) return null;
  return (
    <View style={styles.earlyBadge}>
      <Text style={styles.earlyBadgeText}>★ EARLY ADOPTER</Text>
    </View>
  );
}


/**
 * Inline editor for an existing box's connection values. Opens under the box
 * card when it's tapped. Self-contained: seeds its own draft from the box,
 * runs its own ping/auth test, and saves back via updateBox (padMode left
 * untouched). The mount site keys this on the box's id + host/port/token, so
 * it remounts (reseeding the draft) if the underlying box changes out from
 * under it, e.g. an inbound QR re-pair updates the same box while it's open.
 */
function BoxEditPanel({
  box,
  onSave,
  onVolumeTarget,
  onCancel,
  conflict,
}: {
  box: Box;
  onSave: (patch: {
    name: string;
    host: string;
    port: number;
    token: string;
    mac?: string;
  }) => void | Promise<void>;
  /** Persist the volume target immediately (like the header control), so it
   * can't be reverted by a stale draft on a later Save. */
  onVolumeTarget?: (target: VolumeTarget) => void;
  onCancel: () => void;
  /** True if the given host+port already belongs to a *different* box. */
  conflict: (host: string, port: number) => boolean;
}) {
  const t = useTheme();
  const styles = useThemedStyles(makeStyles);
  const [name, setName] = useState(box.name);
  const [host, setHost] = useState(box.host);
  const [port, setPort] = useState(String(box.port));
  const [token, setToken] = useState(box.token);
  const [showToken, setShowToken] = useState(false);
  const [mac, setMac] = useState(box.mac ?? '');
  // The MAC known when the editor opened. Save only writes MAC when the field
  // was actually changed, so a value auto-learned from /api/status while the
  // editor is open (RemotePowerBar polls the active box) is never clobbered.
  const [seedMac] = useState<string | undefined>(box.mac ?? undefined);
  const volumeTarget: VolumeTarget = box.volumeTarget ?? 'box';
  const [error, setError] = useState<string | null>(null);

  const [pingStep, setPingStep] = useState<StepState>({ state: 'idle' });
  const [authStep, setAuthStep] = useState<StepState>({ state: 'idle' });
  const [testing, setTesting] = useState(false);

  const conn = useCallback(() => {
    const p = parseInt(port, 10);
    return {
      host: host.trim(),
      port: Number.isFinite(p) && p > 0 && p <= 65535 ? p : DEFAULT_PORT,
      token,
    };
  }, [host, port, token]);

  const test = useCallback(async () => {
    const s = connectionForTest(box, conn());
    if (!s) {
      setError('This secure connection is missing its pairing details. Pair the PC again to repair it.');
      return;
    }
    setError(null);
    setTesting(true);
    setAuthStep({ state: 'idle' });
    setPingStep({ state: 'running' });
    try {
      const ping = await api.ping(s);
      setPingStep({ state: 'ok', detail: `${ping.app} v${ping.version}` });
    } catch (e: unknown) {
      setPingStep({ state: 'fail', detail: errDetail(e) });
      setTesting(false);
      return;
    }
    setAuthStep({ state: 'running' });
    try {
      const st = await api.status(s);
      setAuthStep({ state: 'ok', detail: `${st.hostname} · service v${st.agent_version}` });
    } catch (e: unknown) {
      setAuthStep({ state: 'fail', detail: errDetail(e) });
    }
    setTesting(false);
  }, [box, conn]);

  const hostEmpty = host.trim().length === 0;
  const save = useCallback(async () => {
    if (hostEmpty) return;
    const c = conn();
    if (conflict(c.host, c.port)) {
      setError('Another box already uses this host:port.');
      return;
    }
    // A typed MAC must be a real address. A blank field means "leave it alone"
    // (not "clear"), so a MAC auto-learned while the editor was open survives.
    const macTrim = mac.trim();
    const patch: {
      name: string;
      host: string;
      port: number;
      token: string;
      mac?: string;
    } = {
      name: name.trim() || c.host,
      host: c.host,
      port: c.port,
      // Preserve the existing token if the (masked) field was left blank.
      // Mirrors addBox, so clearing it can't destroy a working credential.
      token: c.token || box.token,
    };
    if (macTrim) {
      const n = normalizeMac(macTrim);
      if (!n) {
        setError('MAC must look like aa:bb:cc:dd:ee:ff.');
        return;
      }
      // Only write when the user actually changed it, so we never overwrite a
      // newer auto-learned MAC with the value that was on screen at open time.
      if (n !== seedMac) patch.mac = n;
    }
    try {
      await onSave(patch);
    } catch (error) {
      setError(errDetail(error));
    }
  }, [conn, hostEmpty, name, box.token, conflict, onSave, mac, seedMac]);

  const showSteps = pingStep.state !== 'idle' || authStep.state !== 'idle';

  return (
    <View style={styles.editPanel}>
      <Text style={styles.fieldLabel}>NAME</Text>
      <TextInput
        style={styles.input}
        value={name}
        onChangeText={setName}
        placeholder="box name"
        placeholderTextColor={t.textFaint}
        autoCapitalize="none"
        autoCorrect={false}
      />

      <Text style={styles.fieldLabel}>HOST</Text>
      <TextInput
        style={styles.input}
        value={host}
        onChangeText={(t) => {
          setHost(t);
          setError(null);
        }}
        placeholder="steamdeck.local · gaming-pc · 10.0.0.5"
        placeholderTextColor={t.textFaint}
        autoCapitalize="none"
        autoCorrect={false}
      />

      <Text style={styles.fieldLabel}>PORT</Text>
      <TextInput
        style={styles.input}
        value={port}
        onChangeText={(t) => {
          setPort(t);
          setError(null);
        }}
        placeholder="8787"
        placeholderTextColor={t.textFaint}
        keyboardType="number-pad"
      />

      <View style={styles.tokenLabelRow}>
        <Text style={[styles.fieldLabel, { marginBottom: 0 }]}>TOKEN</Text>
        <Pressable onPress={() => setShowToken((v) => !v)} hitSlop={8}>
          <Text style={styles.tokenToggle}>{showToken ? 'HIDE' : 'SHOW'}</Text>
        </Pressable>
      </View>
      {/* A bearer token is not a saved password. Without these, a secureTextEntry
          field makes iOS offer to autofill a Passwords entry over it; accepting it
          (or iOS applying it on blur) saves a box with the WRONG token and no error
          — every request then 401s and the Console shows "Unauthorized: check
          token". See KI-101. */}
      <TextInput
        style={styles.input}
        value={token}
        onChangeText={setToken}
        placeholder="bearer token"
        placeholderTextColor={t.textFaint}
        secureTextEntry={!showToken}
        autoCapitalize="none"
        autoCorrect={false}
        textContentType="none"
        autoComplete="off"
        importantForAutofill="no"
      />

      <Text style={styles.fieldLabel}>MAC (WAKE-ON-LAN)</Text>
      <TextInput
        style={styles.input}
        value={mac}
        onChangeText={(t) => {
          setMac(t);
          setError(null);
        }}
        placeholder="aa:bb:cc:dd:ee:ff · auto-learned when reachable"
        placeholderTextColor={t.textFaint}
        autoCapitalize="none"
        autoCorrect={false}
      />

      {onVolumeTarget && (
        <>
          <Text style={styles.fieldLabel}>VOLUME CONTROLS</Text>
          <View style={styles.segRow}>
            <Pressable
              onPress={() => onVolumeTarget('box')}
              style={[styles.seg, volumeTarget === 'box' && styles.segActive]}>
              <Text style={[styles.segText, volumeTarget === 'box' && styles.segTextActive]}>
                Box
              </Text>
            </Pressable>
            <Pressable
              onPress={() => onVolumeTarget('tv')}
              style={[styles.seg, volumeTarget === 'tv' && styles.segActive]}>
              <Text style={[styles.segText, volumeTarget === 'tv' && styles.segTextActive]}>
                TV
              </Text>
            </Pressable>
          </View>
        </>
      )}

      <View style={styles.btnRow}>
        <Pressable
          onPress={test}
          disabled={testing}
          style={({ pressed }) => [styles.btn, styles.btnTest, (pressed || testing) && styles.pressed]}>
          <Text style={styles.btnTestText}>{testing ? 'TESTING…' : 'TEST'}</Text>
        </Pressable>
        <Pressable
          onPress={save}
          disabled={hostEmpty}
          style={({ pressed }) => [styles.btn, styles.btnSave, (pressed || hostEmpty) && styles.pressed]}>
          <Text style={styles.btnSaveText}>SAVE</Text>
        </Pressable>
      </View>

      {error && <Text style={styles.editError}>{error}</Text>}

      {showSteps && (
        <View style={styles.editSteps}>
          <StepRow label="1 · /api/ping (unauthenticated)" step={pingStep} />
          <StepRow label="2 · /api/status (Bearer token)" step={authStep} />
        </View>
      )}

      {onVolumeTarget && (
        <>
          <View style={styles.smartTvWrap}>
            <SmartTvSetup settings={box} />
          </View>

          <View style={styles.guideHoldWrap}>
            <GuideHoldSetup settings={box} />
          </View>
        </>
      )}

      <View style={styles.editFooter}>
        {box.lastIp != null && (
          <Text style={styles.editLastIp}>last seen at {box.lastIp}</Text>
        )}
        <Pressable onPress={onCancel} hitSlop={8} style={styles.iconBtn}>
          <Text style={styles.iconBtnText}>CANCEL</Text>
        </Pressable>
      </View>
    </View>
  );
}

export default function SetupScreen() {
  const [padPreviewExpanded, setPadPreviewExpanded] = useState(false);
  useLockOrientation(padPreviewExpanded ? 'landscape-locked' : 'portrait');
  return (
    <TabScreen>
      <SetupBody setPadPreviewExpanded={setPadPreviewExpanded} />
    </TabScreen>
  );
}

/** A labeled on/off row for the Preferences card. */
/**
 * Prefs filtering.
 *
 * Lives in a context so a row does not have to be told about it: there are ~25
 * of them and threading a `query` prop through every one is the kind of
 * mechanical edit that silently misses two.
 *
 * A row matches on its label OR its sub-text. Sub-text matters -- "controller"
 * appears in several descriptions but only one label, and someone typing it
 * almost certainly means the description.
 */
/**
 * The live query, plus a way for a row to say "I matched".
 *
 * The counter exists because rows self-hide: nothing upstream can otherwise
 * tell an empty result from a rendering failure, and a query that matches
 * nothing used to leave the whole tab blank. The alternative -- a flat registry
 * of every pref's text, consulted to decide the same thing -- is the exact
 * duplication that let the three hand-rolled rows drift out of the filter in
 * the first place. A row that renders counts itself, so it cannot drift.
 */
type PrefFilter = { q: string; hit: () => void };
const PrefFilterCtx = createContext<PrefFilter>({ q: '', hit: () => {} });

function prefMatches(q: string, label: string, sub?: string): boolean {
  if (!q) return true;
  const n = (x: string) => x.toLowerCase().replace(/\s+/g, '');
  const needle = n(q);
  return n(label).includes(needle) || (!!sub && n(sub).includes(needle));
}

/**
 * Filter wrapper for a row that CANNOT be a TogglePref.
 *
 * Three rows own their control -- haptics buzzes on enable, accent is a swatch
 * strip, keep-awake drives a native lock -- so they stay hand-rolled. Without
 * this they matched EVERY query, because the filter only ever saw TogglePref
 * and SegPref: searching "keyboard" returned Haptic feedback, Accent and Keep
 * screen awake alongside the real hits, which reads as a broken search.
 *
 * `label` and `sub` must repeat the row's own visible text. That duplication is
 * the cost of not restructuring three working controls.
 */
function PrefFilterable({
  label,
  sub,
  children,
}: {
  label: string;
  sub?: string;
  children: React.ReactNode;
}) {
  const styles = useThemedStyles(makeStyles);
  const { q, hit } = useContext(PrefFilterCtx);
  if (!prefMatches(q, label, sub)) return null;
  hit();
  // Fragment when not filtering, so the normal layout is untouched; a spacing
  // host when filtering, because a fragment cannot carry a margin.
  if (!q) return <>{children}</>;
  return <View style={styles.prefHit}>{children}</View>;
}

/**
 * A preference row that DOES something rather than holding a value.
 *
 * Same search-filter behaviour as TogglePref so it cannot become invisible when
 * someone filters the prefs list — a control you cannot find is the same as one
 * that does not exist.
 */
export function PrefAction({
  label,
  sub,
  icon,
  onPress,
}: {
  label: string;
  sub: string;
  icon: React.ComponentProps<typeof Ionicons>['name'];
  onPress: () => void | Promise<void>;
}) {
  const t = useTheme();
  const styles = useThemedStyles(makeStyles);
  const { q, hit } = useContext(PrefFilterCtx);
  if (!prefMatches(q, label, sub)) return null;
  hit();
  return (
    <Pressable
      onPress={() => void onPress()}
      accessibilityRole="button"
      style={({ pressed }) => [styles.prefRow, q ? styles.prefHit : null, pressed && styles.pressed]}>
      <View style={styles.prefBody}>
        <Text style={styles.prefLabel}>{label}</Text>
        <Text style={styles.prefSub}>{sub}</Text>
      </View>
      <Ionicons name={icon} size={17} color={t.textDim} />
    </Pressable>
  );
}

export function TogglePref({
  label,
  sub,
  value,
  onValueChange,
}: {
  label: string;
  sub: string;
  value: boolean;
  onValueChange: (v: boolean) => void;
}) {
  const t = useTheme();
  const styles = useThemedStyles(makeStyles);
  const { q, hit } = useContext(PrefFilterCtx);
  if (!prefMatches(q, label, sub)) return null;
  hit();
  return (
    <View style={[styles.prefRow, q ? styles.prefHit : null]}>
      <View style={styles.prefBody}>
        <Text style={styles.prefLabel}>{label}</Text>
        <Text style={styles.prefSub}>{sub}</Text>
      </View>
      <Switch
        accessibilityLabel={label}
        value={value}
        onValueChange={onValueChange}
        trackColor={{ false: t.inset, true: t.blue }}
        thumbColor="#f8fafc"
        ios_backgroundColor={t.inset}
      />
    </View>
  );
}

/** A labeled segmented picker for the Preferences card. */
export function SegPref<T extends string | number>({
  label,
  sub,
  options,
  value,
  onSelect,
}: {
  label: string;
  sub: string;
  options: { value: T; label: string }[];
  value: T;
  onSelect: (v: T) => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const { q, hit } = useContext(PrefFilterCtx);
  if (!prefMatches(q, label, sub)) return null;
  hit();
  return (
    <View style={[styles.prefCol, q ? styles.prefHit : null]}>
      <View style={styles.prefBody}>
        <Text style={styles.prefLabel}>{label}</Text>
        <Text style={styles.prefSub}>{sub}</Text>
      </View>
      <View style={styles.segRow}>
        {options.map((o) => (
          <Pressable
            key={String(o.value)}
            onPress={() => onSelect(o.value)}
            style={[styles.seg, value === o.value && styles.segActive]}>
            <Text style={[styles.segText, value === o.value && styles.segTextActive]}>
              {o.label}
            </Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

/** A pref row that navigates to a subpage instead of toggling/selecting inline —
 *  for a choice with too many options to sit in a row (e.g. the 36-theme picker).
 *  Shows the current value on the right + a chevron. Filter-aware like the rest. */
export function NavPref({
  label, sub, value, onPress, keywords,
}: {
  label: string;
  sub: string;
  keywords?: string;
  value: string;
  onPress: () => void;
}) {
  const t = useTheme();
  const styles = useThemedStyles(makeStyles);
  const { q, hit } = useContext(PrefFilterCtx);
  if (!prefMatches(q, label, sub) && !(keywords && prefMatches(q, keywords))) return null;
  hit();
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [styles.prefRow, { minHeight: 44 }, q ? styles.prefHit : null, pressed ? { opacity: 0.7 } : null]}
      accessibilityRole="button"
      accessibilityLabel={`${label}, ${value}`}
      accessibilityHint={sub}
    >
      <View style={styles.prefBody}>
        <Text style={styles.prefLabel}>{label}</Text>
        <Text style={styles.prefSub}>{sub}</Text>
      </View>
      <View style={styles.navValue}>
        <Text style={styles.navValueText} numberOfLines={1}>{value}</Text>
        <Ionicons name="chevron-forward" size={18} color={t.textFaint} />
      </View>
    </Pressable>
  );
}

function PortalPreference({ device, onPress }: { device?: string; onPress: () => void }) {
  const status = usePortalSummary();
  const subtitle = PORTAL_FREE_BETA ? 'Free during beta' : 'Included with Forever Unlock';
  return <NavPref label="Couchside Portal" keywords="add-ons addons streaming"
    sub={device ? `${subtitle} · ${device}` : subtitle} value={status} onPress={onPress} />;
}

type IoniconName = React.ComponentProps<typeof Ionicons>['name'];

/** The category tabs across the top of the setup screen. */
type SetupTab = 'boxes' | 'prefs' | 'logs' | 'account';
type SetupPage = SetupTab | 'portal';
const SETUP_TABS: { key: SetupTab; label: string; icon: IoniconName }[] = [
  { key: 'boxes', label: 'Boxes', icon: 'hardware-chip-outline' },
  { key: 'prefs', label: 'Prefs', icon: 'options-outline' },
  { key: 'logs', label: 'Logs', icon: 'reader-outline' },
  { key: 'account', label: 'Account', icon: 'card-outline' },
];

function CategoryTabs({ tab, onTab, basic }: { basic: boolean; tab: SetupTab; onTab: (t: SetupTab) => void }) {
  const pal = useTheme();
  const styles = useThemedStyles(makeStyles);
  const { width, fontScale } = useWindowDimensions();
  // Leave room for the widest label ("Account") plus its icon and gap.
  const visible = SETUP_TABS.filter(t => canOpenSetupPage(t.key, basic));
  const stacked = (width - 54) / visible.length < 26 + 52 * fontScale;
  const inactive = readableTint(pal.textFaint, pal.inset);
  return (
    // TourAnchor REPLACES the bar's View and inherits styles.tabBar, so the row
    // is the same box it always was — see components/TourAnchor.tsx.
    <TourAnchor id="setup.tabs" style={styles.tabBar}>
      {visible.map((t) => {
        const active = t.key === tab;
        const seg = (
          <Pressable
            key={t.key}
            onPress={() => {
              hapticSelection();
              onTab(t.key);
            }}
            accessibilityRole="tab"
            accessibilityLabel={t.label}
            accessibilityState={{ selected: active }}
            style={[styles.tabItem, stacked && styles.tabStacked, active && styles.tabItemActive]}>
            <Ionicons name={t.icon} size={15} color={active ? pal.text : inactive} />
            <Text style={[styles.tabLabel, { color: active ? pal.text : inactive }]} numberOfLines={1} adjustsFontSizeToFit>
              {t.label}
            </Text>
          </Pressable>
        );
        // Logs gets its own anchor so the tour can point at the segment rather
        // than the whole bar. The wrapper carries flex:1 because that is what
        // makes it layout-neutral: styles.tabItem is flex:1, and a default
        // (flex:0) wrapper would collapse Logs to its text width while the
        // other three kept expanding — the segment would visibly shrink.
        return t.key === 'logs' ? (
          <TourAnchor key={t.key} id="setup.logs" style={{ flex: 1 }}>
            {seg}
          </TourAnchor>
        ) : (
          seg
        );
      })}
    </TourAnchor>
  );
}

/** A small section header inside a card: icon + uppercase label. */
/**
 * Shown when a query matches nothing. Without it the body went completely
 * blank -- indistinguishable from the tab failing to render, and with no hint
 * that the text you typed is the reason.
 */
function PrefNoMatches({ query }: { query: string }) {
  const t = useTheme();
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.prefEmpty}>
      <Ionicons name="search-outline" size={18} color={t.textFaint} />
      <Text style={styles.prefEmptyText}>No settings match “{query}”.</Text>
    </View>
  );
}

function CardHeader({ icon, label }: { icon: IoniconName; label: string }) {
  const t = useTheme();
  const styles = useThemedStyles(makeStyles);
  // While a query is active the group headers go away: search results read as
  // one flat list, and a header left stranded above zero matching rows is
  // noise that makes the results look emptier than they are.
  const { q } = useContext(PrefFilterCtx);
  if (q) return null;
  return (
    <View style={styles.cardHeader}>
      <Ionicons name={icon} size={14} color={t.textDim} />
      <Text style={styles.cardHeaderText}>{label}</Text>
    </View>
  );
}

/**
 * A foldable Preferences section: the card, a header that toggles the fold,
 * and the rows — which are NOT mounted while folded, so there is nothing to
 * scan past. The fold set is one persisted pref (`prefsCollapsed`), validated
 * against the frozen list in lib/prefSections.ts; default = nothing folded, so
 * an existing user sees exactly what they saw before. Folding is not hiding:
 * the header stays and reopens in one tap (the Stream from PC card's
 * mechanism). Under a live search query the fold is overridden AND the header
 * goes away, same as CardHeader — results read as one flat list and a hit can
 * never sit behind a fold. Driven by the header itself; no Setup toggle.
 */
function PrefSection({
  id,
  icon,
  label,
  style,
  children,
  anchorRef,
  onLayout,
}: {
  id: PrefSectionId;
  icon: IoniconName;
  label: string;
  style: StyleProp<ViewStyle>;
  children: React.ReactNode;
  anchorRef?: React.Ref<View>;
  onLayout?: ViewProps['onLayout'];
}) {
  const t = useTheme();
  const styles = useThemedStyles(makeStyles);
  const { q } = useContext(PrefFilterCtx);
  const collapsed = usePref('prefsCollapsed');
  const { ready, entitlement } = useEntitlement();
  if (!ready || !canShowPrefSection(id, entitlement.state === 'expired')) return null;
  const folded = collapsed.includes(id);
  const open = sectionOpen(collapsed, id, q);
  return (
    <View ref={anchorRef} collapsable={false} onLayout={onLayout} style={style}>
      {!q && (
        <Pressable
          onPress={() => {
            hapticSelection();
            void setPref('prefsCollapsed', toggleCollapsed(collapsed, id));
          }}
          accessibilityRole="button"
          accessibilityState={{ expanded: !folded }}
          accessibilityLabel={`${folded ? 'Expand' : 'Collapse'} ${label}`}
          style={styles.cardHeader}>
          <Ionicons name={icon} size={14} color={t.textDim} />
          <Text style={styles.cardHeaderText}>{label}</Text>
          <Ionicons
            name={folded ? 'chevron-forward' : 'chevron-down'}
            size={14}
            color={t.textFaint}
            style={{ marginLeft: 'auto' }}
          />
        </Pressable>
      )}
      {open && children}
    </View>
  );
}

function SetupBody({ setPadPreviewExpanded }: { setPadPreviewExpanded(expanded: boolean): void }) {
  const reducedMotion = useReducedMotion();
  const animateSection = () => {
    if (!reducedMotion && Platform.OS !== 'web') {
      LayoutAnimation.configureNext({
        duration: 180,
        update: { type: LayoutAnimation.Types.easeInEaseOut },
        create: { type: LayoutAnimation.Types.easeInEaseOut, property: LayoutAnimation.Properties.opacity },
        delete: { type: LayoutAnimation.Types.easeInEaseOut, property: LayoutAnimation.Properties.opacity },
      });
    }
  };
  const [prefQuery, setPrefQuery] = useState('');
  const t = useTheme();
  const styles = useThemedStyles(makeStyles);
  const confirm = useConfirm();
  // While a query is active the card chrome dissolves. Two things go wrong
  // without it: a card whose every row was filtered out still draws as an empty
  // bordered box, and the cards that DO have a hit chop the survivors into
  // separate panels. Either way the results look emptier and more scattered
  // than they are. Flat, the hits read as one list.
  // TRIMMED, everywhere. A query of only spaces used to be truthy here and
  // in the provider, so it flattened every card and hid every header while
  // prefMatches -- which strips whitespace -- went on matching everything.
  const prefFiltering = prefQuery.trim().length > 0;
  // Counted during render, read after commit. A ref rather than state because
  // incrementing state from a child's render body is a loop; the effect below
  // is the only thing that turns the count into UI, and setState bails when the
  // value is unchanged so it settles in one extra pass.
  const prefHits = useRef(0);
  prefHits.current = 0;
  const [prefNoMatch, setPrefNoMatch] = useState(false);
  const prefFilter = useMemo(
    () => ({ q: prefQuery.trim(), hit: () => { prefHits.current += 1; } }),
    [prefQuery],
  );
  useEffect(() => {
    setPrefNoMatch(prefFiltering && prefHits.current === 0);
  });
  const prefCardStyle = prefFiltering ? styles.prefFlat : styles.card;
  const prefCardGroupStyle = prefFiltering
    ? styles.prefFlat
    : [styles.card, styles.cardGroup];
  const { entitlement, recordPurchase, ready: entitlementReady } = useEntitlement();
  const basic = entitlement.state === 'expired';
  const {
    boxes,
    activeBoxId,
    boxLimitReached,
    ready,
    addBox,
    removeBox,
    updateBox,
    switchBox,
  } = useBoxes();

  const activeBox = boxes.find((b) => b.id === activeBoxId);
  const [padSheet, setPadSheet] = useState<'presets' | 'help' | null>(null);
  useEffect(() => {
    setPadSheet(null);
    setPadPreviewExpanded(false);
  }, [activeBoxId, basic, setPadPreviewExpanded]);
  const hapticsOn = useHapticsEnabled();
  const animationsEnabled = usePref('animationsEnabled');
  const keepAwakeOn = useKeepAwakeEnabled();
  const keepAwakeTimeout = useKeepAwakeTimeoutMin();
  const mediaSkipSec = usePref('mediaSkipSec');
  const mediaHoldSkip = usePref('mediaHoldSkip');
  const mediaHoldSkipSec = usePref('mediaHoldSkipSec');
  const tvStepPx = usePref('tvStepPx');
  const tvNavEnabled = usePref('tvNavEnabled');
  const watchEnabled = usePref('watchEnabled');
  const landscapeLaptop = usePref('landscapeLaptop');
  const themeMode = useThemeMode();
  const accent = useAccent();
  const themePack = useThemePack();
  const appIcons = appIconChoices();
  // currentAppIcon() makes no native call unless this build declares a choice.
  const [appIcon, setAppIconState] = useState<string | null>(() => currentAppIcon());
  // A tap only REQUESTS an icon; lib/appIconNative applies it when the app goes to
  // the background (Android closes an activity whose component is disabled).
  const [iconPending, setIconPending] = useState<string | null | undefined>(() => pendingAppIcon());
  useEffect(() => {
    if (appIcons.length < 2) return;
    return subscribeAppIcon(() => {
      setIconPending(pendingAppIcon());
      setAppIconState(currentAppIcon());
    });
  }, [appIcons.length]);
  const iconSelected = iconPending !== undefined ? iconPending : appIcon;
  const skinKey = useSkinKey();
  const effectsList = useEffects();
  const activeFx = useActiveEffects();
  const scheme = useResolvedScheme();
  const confirmSuspend = usePref('confirmSuspend');
  const streakCelebrations = usePref('streakCelebrations');
  const compatLookups = usePref('compatLookups');
  const utilitiesEnabled = usePref('utilitiesEnabled');
  const featureTour = usePref('featureTour');
  const remoteOnlyOn = usePref('remoteOnlyMode');
  // DETECT, DO NOT PRESUME. This used to spring open for anyone with no box —
  // which meant a brand-new user landed on the box install steps AND a full TV
  // pairing form at once, before they had done anything. Reported as "the
  // overwhelming setup page".
  //
  // A user with no box is far more likely to be mid-install than to own no PC
  // at all, so the box path leads and this stays a quiet one-line offer they
  // can take if it does not apply to them. Open only once remote-only mode is
  // actually on, when it IS the section that matters.
  const tvRemoteOpenByDefault = remoteOnlyOn;
  const defaultPadMode = usePref('defaultPadMode');
  const landingTab = usePref('landingTab');
  const autoKeyboard = usePref('autoKeyboard');
  const statusIntervalMs = usePref('statusIntervalMs');
  const journalLines = usePref('journalLines');
  const swipeSensitivity = usePref('swipeSensitivity');
  const trackpadSensitivity = usePref('trackpadSensitivity');
  const naturalScroll = usePref('naturalScroll');
  const padMouseRow = usePref('padMouseRow');
  const padSteamRow = usePref('padSteamRow');
  const mutedRemoteDpad = usePref('mutedRemoteDpad');
  const padDesktopNav = usePref('padDesktopNav');
  const padWinShortcuts = usePref('padWinShortcuts');
  const padKeyboardBar = usePref('padKeyboardBar');
  const padShowControllers = usePref('padShowControllers');
  const padCombosHold = usePref('padCombosHold');
  const padHints = usePref('padHints');
  const padTrackpadLarge = usePref('padTrackpadLarge');
  const padLargeToggle = usePref('padLargeToggle');
  const controllerTheme = usePref('controllerTheme');
  const askToSwitchControl = usePref('askToSwitchControl');
  const keyboardMode = usePref('keyboardMode');
  const bg3MovePreset = usePref('bg3MovePreset');
  const cursorFling = usePref('cursorFling');
  const autoDropPad = usePref('autoDropPad');
  const searchButtonSide = usePref('searchButtonSide');
  const volumeButtons = usePref('volumeButtons');
  const hideOfflineStreamHosts = usePref('hideOfflineStreamHosts');
  const hideNoteMode = usePref('hideNoteMode');
  const appUpdateReminder = usePref('appUpdateReminder');
  const hideTvVolume = usePref('hideTvVolume');
  const showTaps = usePref('showTaps');
  const traceDrags = usePref('traceDrags');

  const [restoring, setRestoring] = useState(false);
  const [buying, setBuying] = useState(false);
  const [restoreMsg, setRestoreMsg] = useState<{ text: string; ok: boolean } | null>(null);

  // Localized price for the Setup buy button.
  const [price, setPrice] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    if (IS_PERSONAL_BUILD) return;
    void getProduct().then((p) => {
      if (!cancelled && p?.displayPrice) setPrice(p.displayPrice);
    }).catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const onBuy = useCallback(async () => {
    setBuying(true);
    setRestoreMsg(null);
    const result = await buy();
    if (result.ok) {
      await recordPurchase();
      hapticSuccess();
      setRestoreMsg({ text: 'Purchased, unlocked. Thank you!', ok: true });
    } else if (result.reason === 'pending') {
      setRestoreMsg({
        text: "Purchase pending: you'll be unlocked once payment completes.",
        ok: true,
      });
    } else if (result.reason === 'unavailable') {
      setRestoreMsg({ text: 'Store unavailable, try again later.', ok: false });
    } else if (result.reason === 'error') {
      setRestoreMsg({
        text: userFacingPurchaseError(result.message) ?? 'Purchase failed, try again.',
        ok: false,
      });
    }
    setBuying(false);
  }, [recordPurchase]);

  const onRestore = useCallback(async () => {
    setRestoring(true);
    setRestoreMsg(null);
    const result = await restoreFromUserAction();
    if (result.state === 'purchased') {
      if (result.purchaseDateMs != null) await recordPurchaseDate(result.purchaseDateMs);
      await recordPurchase();
      setRestoreMsg({ text: 'Purchase restored, unlocked.', ok: true });
    } else if (result.state === 'cancelled') {
      // Backed out of the store sheet: no message at all.
    } else if (result.state === 'none') {
      // Not "you have no purchase" — we cannot know that. A promo code redeemed
      // in the App Store app can still be missing here if the reconcile failed,
      // and telling a user who DOES own it that they do not is how a paying
      // customer concludes the app is broken. Point at Unlock, which restores a
      // non-consumable free ("You've already purchased this").
      setRestoreMsg({
        text:
          "No purchase found on this Apple ID. If you redeemed a code, tap Unlock — " +
          "you won't be charged again for something you already own.",
        ok: false,
      });
    } else if (result.state === 'unavailable') {
      setRestoreMsg({ text: 'Store unavailable, try again later.', ok: false });
    } else {
      setRestoreMsg({ text: result.message || 'Restore failed, try again.', ok: false });
    }
    setRestoring(false);
  }, [recordPurchase]);

  // ---------- Add / pair draft ----------

  const [name, setName] = useState('');
  const [host, setHost] = useState('');
  const [port, setPort] = useState('');
  const [token, setToken] = useState('');

  const [pingStep, setPingStep] = useState<StepState>({ state: 'idle' });
  const [authStep, setAuthStep] = useState<StepState>({ state: 'idle' });
  const [agentVersion, setAgentVersion] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [saved, setSaved] = useState(false);
  // Scan + PIN is the primary way to add a box; the manual host/port/token card
  // is a collapsed "advanced" fallback (headless / cross-subnet / non-Linux).
  const [showManual, setShowManual] = useState(false);
  const [showAddBox, setShowAddBox] = useState(false);
  const [boxMenuId, setBoxMenuId] = useState<string | null>(null);
  // The TV-remote block is tall — toggle, blurb, scan, IP, brand picker, MAC,
  // pair button — and someone who owns a box scrolls past all of it every time
  // they open Setup. Collapsed by default for them; open by default for someone
  // with NO box, since they are exactly who it is for. Once remote-only mode is
  // actually on it stays open, because then it is the section that matters.
  const [showTvRemote, setShowTvRemote] = useState<boolean | null>(null);

  const draftConn = useCallback(() => {
    const p = parseInt(port, 10);
    return {
      host: host.trim(),
      port: Number.isFinite(p) && p > 0 && p <= 65535 ? p : DEFAULT_PORT,
      token,
    };
  }, [host, port, token]);

  const test = useCallback(
    async (override?: { host: string; port: number; token: string }) => {
      const s = override ?? draftConn();
      setTesting(true);
      setAgentVersion(null);
      setAuthStep({ state: 'idle' });
      setPingStep({ state: 'running' });

      try {
        const ping = await api.ping(s);
        setPingStep({ state: 'ok', detail: `${ping.app} v${ping.version}` });
      } catch (e: unknown) {
        setPingStep({ state: 'fail', detail: errDetail(e) });
        setTesting(false);
        return;
      }

      setAuthStep({ state: 'running' });
      try {
        const st = await api.status(s);
        setAuthStep({
          state: 'ok',
          detail: `${st.hostname} · service v${st.agent_version}`,
        });
        setAgentVersion(st.agent_version);
      } catch (e: unknown) {
        setAuthStep({ state: 'fail', detail: errDetail(e) });
      }
      setTesting(false);
    },
    [draftConn],
  );

  const save = useCallback(async () => {
    const conn = draftConn();
    if (!conn.host) return;
    let added: Box;
    try {
      added = await addBox({
        host: conn.host,
        port: conn.port,
        token: conn.token,
        name: name.trim() || undefined,
        // The one hand-typed path — see AddBoxInput.userTypedHost.
        userTypedHost: true,
      });
    } catch (error) {
      setAuthStep({ state: 'fail', detail: errDetail(error) });
      return;
    }
    // Clear the add form after a successful add/pair.
    setName('');
    setHost('');
    setPort('');
    setToken('');
    setPingStep({ state: 'idle' });
    setAuthStep({ state: 'idle' });
    setAgentVersion(null);
    hapticSuccess();
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
    // Straight to the remote — see lib/postPair.ts. The "Saved" flag above is
    // still set so the confirmation is there if the user comes back to Setup.
    navigateAfterPair(added);
  }, [addBox, draftConn, name]);

  // QR / deep-link pairing is handled entirely by the root <DeepLinkHandler/>
  // (app/lib/DeepLink.tsx): it adds the box and navigates here, where the new
  // box appears active at the top of the fleet.

  // ---------- Show pairing QR ----------
  const [qrBox, setQrBox] = useState<Box | null>(null);

  // ---------- Edit connection in place ----------
  // Which box (if any) has its inline edit panel open. Tapping a box card
  // toggles this; only one box edits at a time.
  const [editingId, setEditingId] = useState<string | null>(null);
  const fleetCollapsed = usePref('fleetCollapsed');
  // Keep first-time setup visible; mounted fleet tiles poll only while expanded.
  const fleetOpen = boxes.length === 0 || !fleetCollapsed;

  // Apply the same permission check to both navigation and deep links.
  const [selectedTab, setTab] = useState<SetupPage>('boxes');
  const tab = canOpenSetupPage(selectedTab, basic || !entitlementReady) ? selectedTab : 'boxes';
  const params = useLocalSearchParams<{ tab?: string; section?: string; padRequest?: string; padGallery?: string }>();
  const router = useRouter();
  const portalLink = params.tab === 'addons' || (params.tab === 'prefs' && params.section === 'portal');
  const selectCategory = useCallback((next: SetupTab) => {
    // Consume the link on user navigation, once the router is mounted. A second
    // visit to the same link then reopens Portal without losing Prefs search.
    if (portalLink) router.setParams({ tab: undefined, section: undefined });
    setTab(next);
  }, [portalLink, router]);
  const closePortal = useCallback(() => {
    Keyboard.dismiss();
    selectCategory('prefs');
  }, [selectCategory]);
  useFocusEffect(useCallback(() => {
    if (tab !== 'portal' || Platform.OS !== 'android') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      closePortal();
      return true;
    });
    return () => sub.remove();
  }, [tab, closePortal]));

  const licenseActivation = useLicenseActivation();
  // Release the in-memory key when the user leaves activation; never persist it.
  useFocusEffect(useCallback(() => () => resetLicenseActivation(), []));
  useFocusEffect(useCallback(() => {
    if (params.tab === 'account' || (IS_DIRECT_BUILD && licenseActivation?.key)) {
      setTab('account');
    }
  }, [params.tab, licenseActivation?.id]));
  // Older Setup links should land on Portal once, without reopening it on Back.
  useEffect(() => {
    if (IS_DIRECT_BUILD && licenseActivation?.key) return;
    if (portalLink) {
      setTab('portal');
    } else if (params.tab === 'prefs') {
      setTab('prefs');
    }
  }, [params.tab, params.section, portalLink]);

  // Let the feature tour scroll a section into view before spotlighting it.
  // DELIBERATELY the body ScrollView, never the Logs FlatList: Logs renders
  // OUTSIDE this ScrollView (it hosts its own list — see below), and both
  // anchors this screen registers live in the fixed header anyway, so this only
  // ever has to move body content.
  const scrollRef = useRef<ScrollView>(null);
  const scrollY = useRef(0);
  // ScrollView's innerViewRef type predates nullable React 19 refs; reads below
  // still guard the initial/unmounted null value.
  const scrollContentRef = useRef<View>(null!);
  const padLayoutAnchor = useRef<View>(null);
  const padSettingsRequest = useRef<{ id: string } | null>(null);
  const consumedPadSettingsRequest = useRef<string | null>(null);
  const finishPadSettingsRequest = useCallback(() => {
    if (padSettingsRequest.current) consumedPadSettingsRequest.current = padSettingsRequest.current.id;
    padSettingsRequest.current = null;
  }, []);
  const revealPadSettings = useCallback(() => {
    const request = padSettingsRequest.current;
    if (!request || !padLayoutAnchor.current || !scrollRef.current) return;
    // Measure against the scroll CONTENT, so a delayed onScroll event cannot
    // mix an old offset with a new portrait layout and scroll to the wrong row.
    // Fabric needs the host view: a numeric getInnerViewNode() handle silently
    // skips measureLayout in release builds.
    const content = Platform.OS === 'web'
      ? scrollRef.current.getInnerViewNode()
      : scrollContentRef.current;
    if (content == null) return;
    padLayoutAnchor.current.measureLayout(content, (_x, cardY) => {
      if (padSettingsRequest.current !== request || !Number.isFinite(cardY)) return;
      scrollRef.current?.scrollTo({ y: Math.max(0, cardY - 12), animated: false });
      consumedPadSettingsRequest.current = request.id;
      // Keep the target until the first user gesture. Native portrait lock
      // can finish AFTER navigation; its reflow must re-align this card too.
    });
  }, []);
  useFocusEffect(useCallback(() => {
    if (!ready || !canShowPrefSection('padLayout', basic)
      || params.tab !== 'prefs' || params.section !== 'padLayout' || !params.padRequest
      || consumedPadSettingsRequest.current === params.padRequest || (IS_DIRECT_BUILD && licenseActivation?.key)) return;
    padSettingsRequest.current = { id: params.padRequest };
    setTab('prefs');
    setPrefQuery('');
    setPadSheet(params.padGallery === '1' ? 'presets' : null);
    // Consume before measurement so closing the gallery does not reopen it.
    if (params.padGallery === '1') consumedPadSettingsRequest.current = params.padRequest;
    void setPref('prefsCollapsed', getPref('prefsCollapsed').filter(id => id !== 'padLayout'));
    const frame = requestAnimationFrame(revealPadSettings);
    return () => { cancelAnimationFrame(frame); padSettingsRequest.current = null; };
  }, [ready, basic, params.tab, params.section, params.padRequest, params.padGallery, licenseActivation?.id, revealPadSettings]));
  useEffect(
    () =>
      registerScroller('setup', (dy) => {
        scrollRef.current?.scrollTo({ y: Math.max(0, scrollY.current + dy), animated: true });
      }),
    [],
  );

  // Web exports have no icon fonts or saved entitlement at build time.
  // Hydrate the same empty panel before showing the account-specific tabs.
  if (Platform.OS === 'web' && !ready) return null;

  const replaceBoxButton = boxLimitReached && activeBox && (
    <Pressable accessibilityRole="button" accessibilityLabel="Replace paired box"
      style={styles.advancedToggle}
      onPress={async () => {
        if (!await confirm({
          title: 'Remove paired box?',
          message: `Remove “${activeBox.name}” from this phone to pair a different box for free. You can pair this box again later.`,
          confirmText: 'Remove box',
          destructive: true,
        })) return;
        await removeBox(activeBox.id);
        setTab('boxes');
        scrollRef.current?.scrollTo({ y: 0, animated: false });
      }}>
      <Text style={styles.advancedToggleText}>Replace paired box</Text>
      <Ionicons name="swap-horizontal-outline" size={18} color={t.textDim} />
    </Pressable>
  );

  return (
    <KeyboardAvoidingView
      style={styles.screen}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={styles.header}>
        <CategoryTabs basic={basic} tab={tab === 'portal' ? 'prefs' : tab} onTab={next => { finishPadSettingsRequest(); selectCategory(next); }} />
      </View>
      {/* The unlock is a one-time purchase buried under the Account category,
          and during the trial nothing else points at it — App Review could not
          find it at all (2.1(b), build 27). This row is the signpost: always on
          screen while unpurchased, on whichever category is open. */}
      {!IS_PERSONAL_BUILD && !isGenuinelyPurchased(entitlement) && tab !== 'account' && (
        <Pressable
          onPress={() => {
            hapticLight();
            selectCategory('account');
          }}
          style={({ pressed }) => [styles.unlockRow, boxes.length > 0 && styles.unlockCompact, pressed && styles.pressed]}
          accessibilityRole="button" accessibilityLabel="Trial status and unlock options">
          <Ionicons name="lock-open-outline" size={18} color={t.blue} />
          <View style={styles.unlockRowBody}>
            <Text style={styles.unlockRowTitle}>
              {boxes.length > 0 ? (entitlement.trialDaysLeft > 0 ? `${entitlement.trialDaysLeft} day${entitlement.trialDaysLeft === 1 ? '' : 's'} left in trial · Unlock` : 'Basic remote · Unlock all features') : IS_DIRECT_BUILD
                ? 'Enjoying Couchside? Unlock with a license'
                : `Enjoying Couchside? Unlock for ${price ?? '$7.99'}`}
            </Text>
            {boxes.length === 0 && <Text style={styles.unlockRowSub}>
              {entitlement.trialDaysLeft > 0
                ? `Trial: ${entitlement.trialDaysLeft} day${
                    entitlement.trialDaysLeft === 1 ? '' : 's'
                  } left · one-time purchase, no subscription · supports the work`
                : 'PC touchpad and keyboard stay free · one payment unlocks all features'}
            </Text>}
          </View>
          <Ionicons name="chevron-forward" size={18} color={t.textDim} />
        </Pressable>
      )}
      {/* Logs hosts its own FlatList and must not live inside a ScrollView.
          Gated like the old top-level Logs tab (the journal is a paid surface;
          Setup itself stays un-gated so purchase/restore is always reachable). */}
      {tab === 'logs' && (
        <Gated>
          <LogsPanel />
        </Gated>
      )}
      <ScrollView
        key={tab === 'portal' ? 'portal' : 'setup'}
        ref={scrollRef}
        innerViewRef={scrollContentRef}
        onTouchStart={finishPadSettingsRequest}
        onPointerDown={finishPadSettingsRequest}
        onScrollBeginDrag={finishPadSettingsRequest}
        onContentSizeChange={revealPadSettings}
        onScroll={(e) => {
          scrollY.current = e.nativeEvent.contentOffset.y;
        }}
        scrollEventThrottle={16}
        style={tab === 'logs' ? styles.hidden : undefined}
        contentContainerStyle={{
          paddingTop: 14,
          paddingHorizontal: 14,
          paddingBottom: 32,
        }}
        keyboardShouldPersistTaps="handled">
        {tab === 'boxes' && (
          <>
            <NewsletterCard />
            <View style={styles.fleetSection}>
              <Pressable
                onPress={() => {
                  hapticSelection();
                  animateSection();
                  void setPref('fleetCollapsed', !fleetCollapsed);
                }}
                disabled={boxes.length === 0}
                accessibilityRole="button"
                accessibilityLabel="Your boxes"
                accessibilityState={{ expanded: fleetOpen, disabled: boxes.length === 0 }}
                style={styles.fleetToggle}>
                <Ionicons name="hardware-chip-outline" size={20} color={t.textDim} />
                <View style={styles.boxBody}>
                  <Text style={styles.boxName}>Your boxes</Text>
                  <Text style={styles.boxHost}>
                    {boxes.length === 0 ? 'Connect your first box' : `${boxes.length} ${boxes.length === 1 ? 'box' : 'boxes'} · ${boxes.find((box) => box.id === activeBoxId)?.name ?? 'No active box'}`}
                  </Text>
                </View>
                {boxes.length > 0 && <Ionicons name={fleetOpen ? 'chevron-up' : 'chevron-down'} size={18} color={t.textDim} />}
              </Pressable>
              {fleetOpen && <View style={styles.fleetContent}>
        {boxes.length === 0 ? (
          /* The empty state is the whole funnel: measured, ~9-15 strangers
             downloaded the app in its first six days and ~0 paired a box. The
             card sweeps the LAN by itself and flips to "found your box" while
             the installer is still scrolling on their PC. It keeps the setup
             guide link inside it as the escape hatch. */
          <SetupProgress />
        ) : basic && activeBox ? (
          editingId === activeBox.id ? (
            <BoxEditPanel
              key={pairingKey(activeBox)}
              box={activeBox}
              conflict={(h,p) => boxes.some(b => b.id !== activeBox.id && b.host === h && b.port === p)}
              onSave={async patch => {
                await updateBox(
                  activeBox.id,
                  patch.host === activeBox.host ? patch : { ...patch, lastIp: undefined },
                  pairingKey(activeBox),
                );
                setEditingId(null);
              }}
              onCancel={() => setEditingId(null)}
            />
          ) : (
            <Pressable accessibilityRole="button" onPress={() => setEditingId(activeBox.id)} style={styles.advancedToggle}>
              <Text style={styles.fieldLabel}>{activeBox.name} · Paired</Text>
              <Text style={styles.advancedToggleText}>Edit connection</Text>
            </Pressable>
          )
        ) : (
          <FleetDashboard onEditConnection={(box) => setEditingId(box.id)} renderManagement={(box) => {
            const isActive = box.id === activeBoxId;
            const isEditing = editingId === box.id;
            return (
              <View>
                {!basic && box.caps?.steam !== false && !isEditing && <Pressable
                  onPress={() => router.push({ pathname: '/steam-themes', params: { boxId: box.id } })}
                  accessibilityRole="button" accessibilityLabel={`Steam appearance for ${box.name}`}
                  style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 16, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.cardBorder }}>
                  <Ionicons name="color-palette-outline" size={22} color={t.blue} />
                  <View style={{ flex: 1, gap: 3 }}>
                    <Text style={{ color: t.text, fontWeight: '700' }}>Steam appearance <Text style={{ color: t.blue, fontSize: 11 }}>BETA</Text></Text>
                    <Text style={{ color: t.textDim, fontSize: 12 }}>Choose how Steam looks on this box</Text>
                  </View>
                  <Ionicons name="chevron-forward" size={18} color={t.textDim} />
                </Pressable>}
                {isEditing ? (
                  <BoxEditPanel
                    key={pairingKey(box)}
                    box={box}
                    conflict={(h, p) =>
                      boxes.some((b) => b.id !== box.id && b.host === h && b.port === p)
                    }
                    onSave={async (patch) => {
                      // A changed host points at a (potentially) different
                      // machine, so drop the cached fallback IP so requests
                      // can't silently keep landing on the old box.
                      await updateBox(
                        box.id,
                        patch.host !== box.host ? { ...patch, lastIp: undefined } : patch,
                        pairingKey(box),
                      );
                      setEditingId(null);
                    }}
                    onVolumeTarget={(target) => void updateBox(box.id, { volumeTarget: target })}
                    onCancel={() => setEditingId(null)}
                  />
                ) : (
                  <View style={styles.boxActions}>
                    {!isActive && (
                      <Pressable
                        onPress={() => {
                          hapticSelection();
                          switchBox(box.id);
                        }}
                        accessibilityRole="button" accessibilityLabel={`Set ${box.name} active`}
                        style={[styles.iconBtn, styles.activateBtn]}>
                        <Text style={[styles.iconBtnText, { color: readableTint(t.blue, t.inset) }]}>SET ACTIVE</Text>
                      </Pressable>
                    )}
                    <Pressable
                      onPress={() => { setBoxMenuId(null); setEditingId(box.id); }}
                      accessibilityRole="button" accessibilityLabel={`Edit ${box.name}`}
                      style={styles.iconBtn}>
                      <Text style={styles.iconBtnText}>EDIT</Text>
                    </Pressable>
                    <Pressable
                      onPress={() => setBoxMenuId(boxMenuId === box.id ? null : box.id)}
                      accessibilityRole="button" accessibilityLabel={`More options for ${box.name}`}
                      accessibilityState={{ expanded: boxMenuId === box.id }}
                      style={styles.iconBtn}>
                      <Ionicons name="ellipsis-horizontal" size={20} color={t.textDim} />
                    </Pressable>
                    {boxMenuId === box.id && <View style={styles.boxOverflow}>
                    <Pressable
                      onPress={() => { setBoxMenuId(null); setQrBox(box); }}
                      accessibilityRole="button" accessibilityLabel={`Show pairing QR for ${box.name}`}
                      style={styles.iconBtn}>
                      <Text style={styles.iconBtnText}>SHOW PAIRING QR</Text>
                    </Pressable>
                    <Pressable
                      onPress={async () => {
                        setBoxMenuId(null);
                        const ok = await confirm({
                          title: 'Remove box',
                          message: `Remove "${box.name}"?`,
                          confirmText: 'Remove',
                          destructive: true,
                        });
                        if (ok) void removeBox(box.id);
                      }}
                      accessibilityRole="button" accessibilityLabel={`Remove ${box.name}`}
                      hitSlop={8}
                      style={styles.iconBtn}>
                      <Text style={[styles.iconBtnText, { color: t.red }]}>REMOVE</Text>
                    </Pressable>
                    </View>}
                  </View>
                )}
              </View>
            );
          }} />
        )}

              </View>}
            </View>

        {replaceBoxButton}

        {/* ---- TV remote without a box ---- */}
        {/* Above the box-pairing section on purpose: someone who has no gaming
            machine has nothing to pair, and the fleet empty state above already
            spends its whole card telling them to install the service. This is
            the answer to "I only have a TV". */}
        {!basic && <>
        <Text style={[styles.sectionLabel, { marginTop: 18 }]}>NO GAMING BOX?</Text>
        {/* null = not yet touched, so the default is derived rather than frozen
            at first render: it opens by itself for a user with no box. */}
        <Pressable
          onPress={() => setShowTvRemote((v) => !(v ?? tvRemoteOpenByDefault))}
          style={styles.advancedToggle}>
          <Text style={styles.advancedToggleText}>No gaming PC? Use Couchside as a TV remote</Text>
          <Ionicons
            name={(showTvRemote ?? tvRemoteOpenByDefault) ? 'chevron-up' : 'chevron-down'}
            size={16}
            color={t.textDim}
          />
        </Pressable>
        {(showTvRemote ?? tvRemoteOpenByDefault) ? <DirectTvSetup /> : null}
        </>}

        {/* ---- Add / pair ---- */}
        <Pressable onPress={() => { if (boxLimitReached) { setTab('account'); return; } animateSection(); setShowAddBox((v) => !v); }}
          disabled={boxes.length === 0} accessibilityRole="button" accessibilityLabel={boxLimitReached ? 'Unlock unlimited boxes' : 'Add box'}
          accessibilityState={{ expanded: !boxLimitReached && (boxes.length === 0 || showAddBox), disabled: boxes.length === 0 }}
          style={styles.advancedToggle}>
          <Text style={styles.advancedToggleText}>{boxLimitReached ? 'Pair more boxes with Forever Unlock' : '＋ Add box'}</Text>
          <Ionicons name={boxLimitReached ? 'lock-closed-outline' : boxes.length === 0 || showAddBox ? 'chevron-up' : 'chevron-down'} size={16} color={t.textDim} />
        </Pressable>
        {!boxLimitReached && (boxes.length === 0 || showAddBox) && <>
        {/* Scan the LAN + PIN-pair (no IP/token typing) is the primary method.
            Hidden on builds without the UDP native module — the manual card then
            carries the whole flow. */}
        <View style={styles.card}>
          <BoxScanPair />
          <BoxScanQr />
        </View>
        {/* Manual host/port/token: collapsed fallback for headless / cross-subnet
            / non-Linux boxes that scanning can't reach. */}
        <Pressable onPress={() => { animateSection(); setShowManual((v) => !v); }} style={styles.advancedToggle}>
          <Text style={styles.advancedToggleText}>Add by IP (advanced)</Text>
          <Ionicons name={showManual ? 'chevron-up' : 'chevron-down'} size={16} color={t.textDim} />
        </Pressable>
        {showManual ? (
        <>
        <View style={styles.card}>
          <Text style={styles.fieldLabel}>NAME (optional)</Text>
          <TextInput
            style={styles.input}
            value={name}
            onChangeText={setName}
            placeholder="Media center · Steam Deck · gaming PC"
            placeholderTextColor={t.textFaint}
            autoCapitalize="none"
            autoCorrect={false}
            editable={ready}
          />

          <Text style={styles.fieldLabel}>HOST</Text>
          <TextInput
            style={styles.input}
            value={host}
            onChangeText={setHost}
            placeholder="steamdeck.local · gaming-pc · 10.0.0.5"
            placeholderTextColor={t.textFaint}
            autoCapitalize="none"
            autoCorrect={false}
            editable={ready}
          />

          <Text style={styles.fieldLabel}>PORT</Text>
          <TextInput
            style={styles.input}
            value={port}
            onChangeText={setPort}
            placeholder="8787"
            placeholderTextColor={t.textFaint}
            keyboardType="number-pad"
            editable={ready}
          />

          <Text style={styles.fieldLabel}>TOKEN</Text>
          {/* See the box-editor token field above: suppress OS password autofill
              so iOS can't silently overwrite a pasted token with a saved password
              (KI-101). */}
          <TextInput
            style={styles.input}
            value={token}
            onChangeText={setToken}
            placeholder="bearer token"
            placeholderTextColor={t.textFaint}
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            textContentType="none"
            autoComplete="off"
            importantForAutofill="no"
            editable={ready}
          />

          <View style={styles.btnRow}>
            <Pressable
              onPress={() => test()}
              disabled={testing || !ready}
              style={({ pressed }) => [
                styles.btn,
                styles.btnTest,
                (pressed || testing) && styles.pressed,
              ]}>
              <Text style={styles.btnTestText}>
                {testing ? 'TESTING…' : 'TEST CONNECTION'}
              </Text>
            </Pressable>
            <Pressable
              onPress={save}
              disabled={!ready || host.trim().length === 0}
              style={({ pressed }) => [
                styles.btn,
                styles.btnSave,
                (pressed || host.trim().length === 0) && styles.pressed,
              ]}>
              <Text style={styles.btnSaveText}>{saved ? 'ADDED ✓' : 'ADD BOX'}</Text>
            </Pressable>
          </View>
        </View>

        <View style={styles.card}>
          <CardHeader icon="pulse-outline" label="CONNECTION TEST" />
          <StepRow label="1 · /api/ping (unauthenticated)" step={pingStep} />
          <StepRow label="2 · /api/status (Bearer token)" step={authStep} />
          {agentVersion != null && (
            <View style={styles.versionRow}>
              <Text style={styles.versionLabel}>service version</Text>
              <Text style={styles.versionValue}>{agentVersion}</Text>
            </View>
          )}
        </View>
        </>
        ) : null}
        </>}
          </>
        )}

        {tab === 'prefs' && ready && (
          <PrefFilterCtx.Provider value={prefFilter}>
            {/* Find-as-you-type. ~25 controls across six groups is past the
                point where scanning works, and half of them live in one card.
                Filtering beats reorganising here: it costs no navigation layer
                and hides nothing behind a tab you have to guess. */}
            <View style={styles.prefSearchWrap}>
              <Ionicons name="search" size={15} color={t.textDim} />
              <TextInput
                value={prefQuery}
                onChangeText={setPrefQuery}
                placeholder="Search settings"
                placeholderTextColor={t.textFaint}
                style={styles.prefSearchInput}
                autoCapitalize="none"
                autoCorrect={false}
                returnKeyType="search"
              />
              {prefQuery.length > 0 && (
                <Pressable
                  onPress={() => setPrefQuery('')}
                  hitSlop={10}
                  accessibilityLabel="Clear settings search">
                  <Ionicons name="close-circle" size={17} color={t.textDim} />
                </Pressable>
              )}
            </View>
            <PrefSection id="general" icon="options-outline" label="GENERAL" style={prefCardGroupStyle}>
              <TogglePref label="Animations"
                sub="Opening animation, tab transitions, and decorative motion. Your phone’s Reduce Motion setting always takes priority."
                value={animationsEnabled} onValueChange={(v) => { void setPref('animationsEnabled', v); }} />
              <PrefFilterable
                label="Haptic feedback"
                sub="Vibration on taps, buttons, swipes, and actions.">
              <View style={styles.prefRow}>
                <View style={styles.prefBody}>
                  <Text style={styles.prefLabel}>Haptic feedback</Text>
                  <Text style={styles.prefSub}>
                    Vibration on taps, buttons, swipes, and actions.
                  </Text>
                </View>
                <Switch
                  value={hapticsOn}
                  onValueChange={(v) => {
                    // Buzz on enable so the toggle confirms itself;
                    // setHapticsEnabled runs first so the cue isn't gated off.
                    void setHapticsEnabled(v);
                    if (v) hapticSelection();
                  }}
                  trackColor={{ false: t.inset, true: t.blue }}
                  thumbColor="#f8fafc"
                  ios_backgroundColor={t.inset}
                />
              </View>
              </PrefFilterable>
              {canOpenSetupPage('portal', basic) && (
                <PortalPreference device={activeBox?.name || activeBox?.host} onPress={() => {
                  finishPadSettingsRequest();
                  Keyboard.dismiss();
                  hapticSelection();
                  setTab('portal');
                }} />
              )}
              {!basic && <TogglePref
                label="Hide note mode"
                sub="Removes the NOTE segment from the Pad's mode bar. Note mode is a phone-side scratchpad for jotting a clue while a game runs. Your note is kept either way — this only hides the segment."
                value={hideNoteMode}
                onValueChange={(v) => {
                  void setPref('hideNoteMode', v);
                  hapticSelection();
                }}
              />}
              {!IS_PERSONAL_APK && (
                <TogglePref
                  label="App update reminders"
                  sub="Occasionally remind me to check for a new app version. The check itself is always manual — this only controls the reminder."
                  value={appUpdateReminder}
                  onValueChange={(v) => {
                    void setPref('appUpdateReminder', v);
                    hapticSelection();
                  }}
                />
              )}
              {!basic && <>
              <TogglePref
                label="Confirm before suspend"
                sub="Ask before putting the box to sleep."
                value={confirmSuspend}
                onValueChange={(v) => {
                  void setPref('confirmSuspend', v);
                  hapticSelection();
                }}
              />
              <TogglePref
                label="Look up game compatibility"
                sub="Shows Steam Deck and ProtonDB ratings on your library. This is the one thing that leaves your phone — it sends a game id to Valve and ProtonDB, nothing about you, and never involves your box. Off clears what was stored."
                value={compatLookups}
                onValueChange={(v) => {
                  void setPref('compatLookups', v);
                  // Turning it off REMOVES what it collected rather than just
                  // hiding it — otherwise "off" would be a lie about the data.
                  if (!v) void clearCompatCache();
                  hapticSelection();
                }}
              />
              <TogglePref
                label="Utilities (advanced)"
                sub="Set up Virtual Controller, flash an OpenPuck receiver or check HDMI-CEC TV control. These tools can change device settings or firmware."
                value={utilitiesEnabled}
                onValueChange={(v) => {
                  void setPref('utilitiesEnabled', v);
                  hapticSelection();
                }}
              />
              {/* The Utilities list itself — only when opted in, and hidden while
                  searching prefs (it is a section, not a filtered pref row). */}
              {utilitiesEnabled && !prefQuery ? (
                <>
                  <VirtualControllerCard />
                  <UtilitiesSection caps={activeBox?.caps} />
                </>
              ) : null}
              {/* A BUTTON, not a toggle — for the same reason as the welcome
                  flow below, which this now matches.

                  As a switch it read like a preference and was not one. "Off"
                  had no meaning after the first run: the tour only plays while
                  it is unfinished, and SKIP TOUR already ends it forever. So
                  the only position that did anything was ON — and ON did not
                  mean "enabled", it meant "play it now", because switching it
                  back on resets the state and the tour immediately takes over
                  the screen. A control whose two positions are "nothing" and
                  "start a walkthrough" is a button wearing a switch. */}
              {!remoteOnlyOn && boxes.length > 0 ? (
                <PrefAction
                  label="Replay the feature tour"
                  sub="Walk through the tabs available on your PC, starting with Console."
                  icon="footsteps-outline"
                  onPress={async () => {
                    hapticLight();
                    // Replay also opts back in after the old feature-tour switch was turned off.
                    await setPref('featureTour', true);
                    await resetFeatureTour();
                    await resetTips();
                  }}
                />
              ) : null}
              </>}
              {/* A BUTTON, not a toggle. There is nothing to switch off — the
                  first run either happened or it did not — and more importantly
                  the trigger also requires an empty fleet, so on a paired phone
                  clearing the flag alone would do NOTHING. That is the dead
                  control this app keeps re-inventing, so this navigates. */}
              <PrefAction
                label="Show the welcome flow again"
                sub="The three first-run screens: what Couchside is, which device you have, and how to set it up."
                icon="sparkles-outline"
                onPress={async () => {
                  hapticLight();
                  // Cleared so a later fresh-install path behaves, but the
                  // navigation is what actually shows it.
                  await setPref('onboardingDone', false);
                  router.push('/onboarding');
                }}
              />
              {!basic && <TogglePref
                label="Streak celebrations"
                sub="Mark 3, 7, 14, 30, 100 days in a row. Never a daily popup, and nothing leaves your phone."
                value={streakCelebrations}
                onValueChange={(v) => {
                  void setPref('streakCelebrations', v);
                  hapticSelection();
                }}
              />}
            </PrefSection>

            {/* DIAGNOSTICS: the polling/logs controls, pulled out of the
                overloaded GENERAL group (busy-UI pass). */}
            <PrefSection id="diagnostics" icon="pulse-outline" label="DIAGNOSTICS" style={prefCardGroupStyle}>
              <SegPref
                label="Vitals refresh"
                sub="How often the console polls the box."
                options={[
                  { value: 2000, label: '2s' },
                  { value: 5000, label: '5s' },
                  { value: 15000, label: '15s' },
                  { value: 30000, label: '30s' },
                ]}
                value={statusIntervalMs}
                onSelect={(v) => {
                  void setPref('statusIntervalMs', v);
                  hapticSelection();
                }}
              />
              <SegPref
                label="Journal lines"
                sub="Lines fetched per unit on the Logs tab."
                options={[
                  { value: 50, label: '50' },
                  { value: 100, label: '100' },
                  { value: 250, label: '250' },
                  { value: 500, label: '500' },
                ]}
                value={journalLines}
                onSelect={(v) => {
                  void setPref('journalLines', v);
                  hapticSelection();
                }}
              />
            </PrefSection>

            <PrefSection id="appearance" icon="color-palette-outline" label="APPEARANCE" style={prefCardGroupStyle}>
              <SegPref
                label="Theme"
                sub="Follow the system, or force light or dark."
                options={[
                  { value: 'system', label: 'System' },
                  { value: 'light', label: 'Light' },
                  { value: 'dark', label: 'Dark' },
                ]}
                value={themeMode}
                onSelect={(v) => {
                  void setThemeMode(v);
                  hapticSelection();
                }}
              />
              {/* APP ICON: only builds that declare choices in expo.extra.appIcons render
                  this (the direct edition: gold Pro default + the Play Store icon; the
                  store app declares none). The launcher component PackageManager has
                  ENABLED is the stored state; our local module (modules/app-icon-switch)
                  reads it back after every switch rather than echoing the request. */}
              {appIcons.length > 1 && appIcons.every((c) => previewFor(c.preview)) ? (
                // Side-by-side previews (owner ask 2026-09-26): tap the icon you want on
                // the home screen. Same card language as Look / Skin below.
                <PrefFilterable label="App icon" sub="Home-screen icon launcher Pro Standard">
                  <View style={styles.prefCol}>
                    <View style={styles.prefBody}>
                      <Text style={styles.prefLabel}>App icon</Text>
                      <Text style={styles.prefSub}>
                        Tap the icon you want. It changes on your home screen when you leave Couchside. Pinned shortcuts may reset on some launchers.
                      </Text>
                    </View>
                    <View style={styles.iconRow}>
                      {appIcons.map((c) => {
                        const on = iconSelected === c.alias;
                        const waiting = on && iconPending !== undefined;
                        return (
                          <Pressable
                            key={iconValue(c.alias)}
                            onPress={() => {
                              if (on) return;
                              const alias = aliasFromValue(iconValue(c.alias), appIcons);
                              if (alias === undefined) return;
                              hapticSelection();
                              try {
                                requestAppIcon(alias);
                              } catch {
                                // not a declared icon: nothing requested
                              }
                            }}
                            accessibilityRole="button"
                            accessibilityState={{ selected: on }}
                            accessibilityLabel={`${c.label} app icon`}
                            style={({ pressed }) => [
                              styles.iconCard,
                              { borderColor: on ? t.accent : t.cardBorder },
                              on && styles.iconCardActive,
                              pressed && { opacity: 0.8 },
                            ]}>
                            <Image source={previewFor(c.preview)!} style={styles.iconImg} />
                            <Text style={[styles.iconLabel, { color: on ? t.accent : t.text }]}>{c.label}</Text>
                            <Text style={[styles.iconState, { color: waiting ? t.accent : t.textFaint }]}>
                              {waiting ? 'Switches when you leave' : on ? 'In use' : 'Tap to use'}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>
                  </View>
                </PrefFilterable>
              ) : appIcons.length > 1 ? (
                <SegPref
                  label="App icon"
                  sub="Home-screen icon. Changes when you leave Couchside. Pinned shortcuts may reset on some launchers."
                  options={appIcons.map((c) => ({ value: iconValue(c.alias), label: c.label }))}
                  value={iconValue(iconSelected)}
                  onSelect={(v) => {
                    const alias = aliasFromValue(v, appIcons);
                    if (alias === undefined) return;
                    hapticSelection();
                    try {
                      requestAppIcon(alias);
                    } catch {
                      // not a declared icon: nothing requested
                    }
                  }}
                />
              ) : null}
              {/* LOOK = a whole palette, not just an accent (owner ask 2026-09-02).
                  One horizontal row of preview cards, each drawn in ITS OWN colours
                  for the scheme in effect, so a light-mode phone previews the light
                  variants where a pack has one. Dark-only packs say so in their
                  blurb. Midnight is today's look, so nothing changes until chosen. */}
              <PrefFilterable
                label="Look"
                sub={'Midnight OLED Black Steam Nord Dracula Solarized High Contrast theme pack palette'}>
              <View style={styles.prefCol}>
                <View style={styles.prefBody}>
                  <Text style={styles.prefLabel}>Look</Text>
                  <Text style={styles.prefSub}>
                    A whole palette. The accent below layers on top of any of them.
                  </Text>
                </View>
                <ScrollView
                  horizontal
                  onTouchStart={blockTabSwipe}
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.packRow}>
                  {THEME_PACK_KEYS.map((k) => {
                    const pk = THEME_PACKS[k];
                    const pv = packPalette(k, scheme);
                    const on = themePack === k;
                    return (
                      <Pressable
                        key={k}
                        onPress={() => {
                          void setThemePack(k);
                          hapticSelection();
                        }}
                        accessibilityRole="button"
                        accessibilityState={{ selected: on }}
                        accessibilityLabel={`${pk.label} look`}
                        style={({ pressed }) => [
                          styles.packCard,
                          { backgroundColor: pv.bg, borderColor: on ? t.accent : pv.cardBorder },
                          on && styles.packCardActive,
                          pressed && { opacity: 0.8 },
                        ]}>
                        {/* mini preview: a card on the bg, a text line, an accent dot */}
                        <View style={[styles.packInner, { backgroundColor: pv.card, borderColor: pv.cardBorder }]}>
                          <View style={[styles.packLine, { backgroundColor: pv.text }]} />
                          <View style={[styles.packLine, styles.packLineShort, { backgroundColor: pv.textDim }]} />
                          <View style={[styles.packDot, { backgroundColor: pv.accent }]} />
                        </View>
                        <Text style={[styles.packName, { color: pv.text }]}>{pk.label}</Text>
                        <Text style={[styles.packBlurb, { color: readableTint(pv.textFaint, pv.bg) }]}>{pk.blurb}</Text>
                      </Pressable>
                    );
                  })}
                </ScrollView>
              </View>
              </PrefFilterable>
              {/* SKIN = the Console's chrome (shape + type), independent of the
                  palette above. Each card is a LIVE mini-preview drawn with that
                  skin's own components in the current colours, so the pick shows
                  itself. */}
              <PrefFilterable
                label="Skin"
                sub={'Classic Reactor Studio Slate Paper Panel console skin chrome shape type layout'}>
              <View style={styles.prefCol}>
                <View style={styles.prefBody}>
                  <Text style={styles.prefLabel}>Skin</Text>
                  <Text style={styles.prefSub}>
                    The Console&apos;s shape and type. Colours come from the Look above.
                  </Text>
                </View>
                <ScrollView
                  horizontal
                  onTouchStart={blockTabSwipe}
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.packRow}>
                  {SKIN_KEYS.map((k) => {
                    const kit = SKINS[k];
                    const on = skinKey === k;
                    return (
                      <Pressable
                        key={k}
                        onPress={() => {
                          setSkin(k);
                          hapticSelection();
                        }}
                        accessibilityRole="button"
                        accessibilityState={{ selected: on }}
                        accessibilityLabel={`${kit.label} skin`}
                        style={({ pressed }) => [
                          styles.skinCard,
                          { borderColor: on ? t.accent : t.cardBorder },
                          on && styles.packCardActive,
                          pressed && { opacity: 0.8 },
                        ]}>
                        <View style={styles.skinPreview} pointerEvents="none">
                          <kit.Card title="CPU">
                            <kit.BigMetric value="50°C" color={t.green} numeric={50} />
                            <kit.Bar pct={62} color={t.green} />
                          </kit.Card>
                        </View>
                        <Text style={[styles.packName, { color: t.text }]}>
                          {kit.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </ScrollView>
              </View>
              </PrefFilterable>
              <PrefFilterable
                label="Accent"
                sub="The app&apos;s highlight color.">
              <View style={styles.prefCol}>
                <View style={styles.prefBody}>
                  <Text style={styles.prefLabel}>Accent</Text>
                  <Text style={styles.prefSub}>The app&apos;s highlight color.</Text>
                </View>
                <View style={styles.accentRow}>
                  {ACCENT_KEYS.map((k) => (
                    <Pressable
                      key={k}
                      onPress={() => {
                        void setAccent(k);
                        hapticSelection();
                      }}
                      accessibilityRole="button"
                      accessibilityLabel={ACCENTS[k].label}
                      accessibilityState={{ selected: accent === k }}
                      style={styles.accentTarget}>
                      <View style={[
                        styles.accentSwatch,
                        { backgroundColor: accentColor(themePack, scheme, k) },
                        accent === k && styles.accentSwatchActive,
                      ]} />
                    </Pressable>
                  ))}
                </View>
              </View>
              </PrefFilterable>
              {/* EFFECTS = an optional visual layer on top of ANY skin. Off by
                  default; each is reduced-motion safe and never fakes a status
                  colour (see lib/effects). */}
              <PrefFilterable
                label="Effects"
                sub={'motion texture reactive alarm ambient glow scanline vignette pulse grain visual'}>
              <View style={styles.prefCol}>
                <View style={styles.prefBody}>
                  <Text style={styles.prefLabel}>Effects</Text>
                  <Text style={styles.prefSub}>An optional visual layer, on top of any skin.</Text>
                </View>
                <View style={styles.effectWrap}>
                  {EFFECT_KEYS.map((k) => {
                    const on = activeFx[k];
                    return (
                      <Pressable
                        key={k}
                        onPress={() => {
                          toggleEffect(effectsList, k);
                          hapticSelection();
                        }}
                        accessibilityRole="switch"
                        accessibilityState={{ checked: on }}
                        accessibilityLabel={EFFECTS[k].label}
                        style={({ pressed }) => [
                          styles.effectChip,
                          on
                            ? { backgroundColor: t.accent, borderColor: t.accent }
                            : { borderColor: t.cardBorder },
                          pressed && { opacity: 0.8 },
                        ]}>
                        <Text
                          style={[styles.effectChipText, { color: on ? t.onAccent : t.textDim }]}
                          numberOfLines={1}>
                          {EFFECTS[k].label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
                <Text style={styles.prefSub} numberOfLines={2}>
                  {EFFECT_KEYS.filter((k) => activeFx[k]).map((k) => EFFECTS[k].description).join('  ') ||
                    'Tap to enable. Motion respects your reduce-motion setting.'}
                </Text>
              </View>
              </PrefFilterable>
            </PrefSection>

            <PrefSection id="media" icon="musical-notes-outline" label="MEDIA" style={prefCardGroupStyle}>
              <SegPref
                label="Skip by"
                sub="How far the skip buttons on the Now Playing card jump when you tap them."
                options={MEDIA_SKIP_SECS.map((n) => ({ value: n, label: `${n}s` }))}
                value={mediaSkipSec}
                onSelect={(v) => {
                  void setPref('mediaSkipSec', v as MediaSkipSec);
                  hapticSelection();
                }}
              />
              <TogglePref
                label="Hold to skip further"
                sub="Holding a skip button jumps by a larger amount instead. Off makes the buttons a single amount, so a resting thumb can't trigger a big jump."
                value={mediaHoldSkip}
                onValueChange={(v) => {
                  void setPref('mediaHoldSkip', v);
                  hapticSelection();
                }}
              />
              {mediaHoldSkip && (
                <SegPref
                  label="Hold skips by"
                  sub="How far a held skip button jumps."
                  options={MEDIA_HOLD_SKIP_SECS.map((n) => ({ value: n, label: `${n}s` }))}
                  value={mediaHoldSkipSec}
                  onSelect={(v) => {
                    void setPref('mediaHoldSkipSec', v as MediaHoldSkipSec);
                    hapticSelection();
                  }}
                />
              )}
            </PrefSection>

            <PrefSection id="input" icon="game-controller-outline" label="INPUT & PAD" style={prefCardGroupStyle}>
              <TogglePref
                label="Show Controllers on Pad"
                sub="Show a shortcut to identify controllers and change player order in Steam."
                value={padShowControllers}
                onValueChange={(v) => {
                  void setPref('padShowControllers', v);
                  hapticSelection();
                }}
              />
              <PrefFilterable
                label="Keep screen awake on Pad"
                sub="Hold the display on while the controller is open. Off saves battery.">
              <View style={styles.prefRow}>
                <View style={styles.prefBody}>
                  <Text style={styles.prefLabel}>Keep screen awake on Pad</Text>
                  <Text style={styles.prefSub}>
                    Hold the display on while the controller is open. Off saves
                    battery.
                  </Text>
                </View>
                <Switch
                  value={keepAwakeOn}
                  onValueChange={(v) => {
                    void setKeepAwakeEnabled(v);
                    hapticSelection();
                  }}
                  trackColor={{ false: t.inset, true: t.blue }}
                  thumbColor="#f8fafc"
                  ios_backgroundColor={t.inset}
                />
              </View>
              </PrefFilterable>
              {keepAwakeOn && (
                <SegPref
                  label="Let the screen sleep after"
                  sub="Inactivity timer: it only counts down while you're not touching the Pad, and any input resets it — so it won't fire mid-session. Leaving your phone sitting on the Pad tab with the display held on will drain the battery; a timeout caps that. 'Always' never lets the screen sleep."
                  options={[
                    { value: 5, label: '5m' },
                    { value: 10, label: '10m' },
                    { value: 30, label: '30m' },
                    { value: 60, label: '1h' },
                    { value: 0, label: 'Always' },
                  ]}
                  value={keepAwakeTimeout}
                  onSelect={(v) => {
                    void setKeepAwakeTimeoutMin(v as KeepAwakeTimeoutMin);
                    hapticSelection();
                  }}
                />
              )}
              {!basic && <>
              <TogglePref
                label="Watch (streaming services) — experimental"
                sub="EARLY — expect rough edges. Adds a WATCH section to the Launch tab for starting Netflix, YouTube, Max and the rest on the box. Only appears on a box that actually has the Couchside Player add-on installed — turning this on cannot add it to a box that hasn't. Streaming sites still need the trackpad rather than the d-pad: they do not let a remote move a highlight. Turn it off to keep a gaming-only box gaming-only."
                value={watchEnabled}
                onValueChange={(v) => {
                  void setPref('watchEnabled', v);
                  hapticSelection();
                }}
              />
              <TogglePref
                label="Landscape laptop mode"
                sub="Turn the phone sideways on the Pad and the pointer/keyboard surfaces become a trackpad with a keyboard under it, like a laptop, for driving the box's desktop. Portrait is unchanged, and the gamepad still spreads out sideways as before. Turn this off to keep every mode upright, so rotating by accident never changes the screen."
                value={landscapeLaptop}
                onValueChange={(v) => {
                  void setPref('landscapeLaptop', v);
                  hapticSelection();
                }}
              />
              <TogglePref
                label="TV navigation (beta)"
                sub="UNPOLISHED — off by default. Adds a TV toggle to the swipe pad that moves the pointer in jumps instead of sending arrow keys. It does NOT feel like a TV remote: a d-pad moves a focus ring the app draws, while this moves a visible mouse cursor, and streaming sites have no focus model for it to land on. Useful on surfaces that do; rough everywhere else."
                value={tvNavEnabled}
                onValueChange={(v) => {
                  void setPref('tvNavEnabled', v);
                  hapticSelection();
                }}
              />
              {tvNavEnabled && (
              <SegPref
                label="TV mode step size"
                sub="How far one swipe step moves the pointer in TV mode. Bigger steps cross a row faster; smaller ones land on dense grids more reliably. No size makes it snap to tiles — nothing is reading the layout, so this is a distance, not a target."
                options={TV_STEPS.map((n) => ({
                  value: n,
                  label: n === 160 ? 'Small' : n === 260 ? 'Medium' : 'Large',
                }))}
                value={tvStepPx}
                onSelect={(v) => {
                  void setPref('tvStepPx', v as TvStepPx);
                  hapticSelection();
                }}
              />
              )}
              <SegPref
                label="Open on"
                sub="The tab the app starts on. Pairing wins on first run — with no box paired you still land on Setup."
                options={[
                  { value: 'index', label: 'Console' },
                  { value: 'actions', label: 'Actions' },
                  { value: 'pad', label: 'Pad' },
                  { value: 'launch', label: 'Launch' },
                ]}
                value={landingTab}
                onSelect={(v) => {
                  void setPref('landingTab', v);
                  hapticSelection();
                }}
              />
              <SegPref
                label="Default input mode"
                sub="The view the Pad tab opens on. Applies to the active box now, and seeds newly paired boxes."
                options={[
                  { value: 'gamepad', label: 'Pad' },
                  { value: 'swipe', label: 'Swipe' },
                  { value: 'trackpad', label: 'Track' },
                  { value: 'remote', label: 'Remote' },
                ]}
                value={defaultPadMode}
                onSelect={(v) => {
                  void setPref('defaultPadMode', v);
                  // The Pad tab reads the ACTIVE box's per-box padMode once a box
                  // is paired, so the pref alone changes nothing for existing
                  // boxes. Write it through so the setting takes effect live.
                  if (activeBoxId) void updateBox(activeBoxId, { padMode: v });
                  hapticSelection();
                }}
              />
              <SegPref
                label="Swipe sensitivity"
                sub="Steps per swipe on the Pad's swipe surface."
                options={[
                  { value: 0.6, label: 'Low' },
                  { value: 1, label: 'Normal' },
                  { value: 1.6, label: 'High' },
                ]}
                value={swipeSensitivity}
                onSelect={(v) => {
                  void setPref('swipeSensitivity', v);
                  hapticSelection();
                }}
              />
              </>}
              <SegPref
                label="Trackpad speed"
                sub="Pointer speed on the trackpad surface."
                options={[
                  { value: 0.6, label: 'Low' },
                  { value: 1, label: 'Normal' },
                  { value: 1.6, label: 'High' },
                ]}
                value={trackpadSensitivity}
                onSelect={(v) => {
                  void setPref('trackpadSensitivity', v);
                  hapticSelection();
                }}
              />
              {!basic && <TogglePref label="Touchpad cursor fling"
                sub="A fast one-finger swipe glides after release. Touch again to stop. Off by default."
                value={cursorFling} onValueChange={v=>{void setPref('cursorFling',v);hapticSelection();}} />}
              <TogglePref
                label="Natural scrolling"
                sub="Two-finger scroll follows your fingers (macOS style)."
                value={naturalScroll}
                onValueChange={(v) => {
                  void setPref('naturalScroll', v);
                  hapticSelection();
                }}
              />
            </PrefSection>

            {/* What APPEARS on the Pad — every optional row/view can be hidden. How the
                pad behaves lives in PAD BEHAVIOR, the next card. */}
            <PrefSection id="padLayout" icon="game-controller-outline" label="PAD LAYOUT" style={prefCardStyle}
              anchorRef={padLayoutAnchor} onLayout={revealPadSettings}>
              <NavPref label="Air Mouse" sub="Pointing speed, larger cursor and guided setup." value="Preferences" onPress={() => router.push('/air-mouse-settings')} />
              <TogglePref label="Baldur’s Gate 3 MOVE"
                sub="Keyboard/mouse-only MOVE with a touchpad and Air Mouse. Turn off for standard MOVE."
                value={bg3MovePreset} onValueChange={v=>{void setPref('bg3MovePreset',v);hapticSelection();}} />
              <NavPref label="Control presets" sub="Optional landscape PAD layouts for this box."
                value={padPresetLabel(activeBox?.controlPreset)} onPress={() => setPadSheet('presets')} />
              <NavPref
                label="Controller theme"
                sub="Style the full-screen controller (MOVE / landscape pad). Auto matches the game running on your box; a named theme applies always."
                value={THEME_PICKER.find((o) => o.value === controllerTheme)?.label ?? 'Off'}
                onPress={() => {
                  hapticSelection();
                  router.push('/theme-picker');
                }}
              />
              <PrefAction label="Controller help" sub="Full-screen PAD, rotation tip, and restoring Current controls."
                icon="help-circle-outline" onPress={() => setPadSheet('help')} />
              <TogglePref
                label="Mouse buttons"
                sub="L / M / R click row under the trackpad."
                value={padMouseRow}
                onValueChange={(v) => {
                  void setPref('padMouseRow', v);
                  hapticSelection();
                }}
              />
              <TogglePref
                label="Steam buttons"
                sub="STEAM and ⋯ (Quick Access) in the trackpad row."
                value={padSteamRow}
                onValueChange={(v) => {
                  void setPref('padSteamRow', v);
                  hapticSelection();
                }}
              />
              <TogglePref
                label="Dim D-pad in dark mode"
                sub="Use a softer gray for the Remote arrows and OK button background."
                value={mutedRemoteDpad}
                onValueChange={(v) => {
                  void setPref('mutedRemoteDpad', v);
                  hapticSelection();
                }}
              />
              <TogglePref
                label="Desktop navigation"
                sub="Start menu, Overview, and the D-pad↔trackpad toggle on SteamOS/Bazzite desktops."
                value={padDesktopNav}
                onValueChange={(v) => {
                  void setPref('padDesktopNav', v);
                  hapticSelection();
                }}
              />
              <TogglePref
                label="Windows shortcuts"
                sub="WIN / ALT+TAB / LOCK / TASK row on Windows boxes."
                value={padWinShortcuts}
                onValueChange={(v) => {
                  void setPref('padWinShortcuts', v);
                  hapticSelection();
                }}
              />
              <TogglePref
                label="Keyboard bar"
                sub="The KEYBOARD button at the bottom of the Pad tab."
                value={padKeyboardBar}
                onValueChange={(v) => {
                  void setPref('padKeyboardBar', v);
                  hapticSelection();
                }}
              />
              <TogglePref
                label="Hold keyboard for combos"
                sub="Long-press the KEYBOARD button to open the Combos panel — copy/paste and Kodi/media shortcuts."
                value={padCombosHold}
                onValueChange={(v) => {
                  void setPref('padCombosHold', v);
                  hapticSelection();
                }}
              />
              <TogglePref
                label="Gesture hints"
                sub="The helper text on swipe and trackpad surfaces."
                value={padHints}
                onValueChange={(v) => {
                  void setPref('padHints', v);
                  hapticSelection();
                }}
              />
              <TogglePref
                label="Large trackpad"
                sub="Hide the status bar, mode tabs, and button rows on the MOUSE and SWIPE surfaces for edge-to-edge use. A corner chip brings them back."
                value={padTrackpadLarge}
                onValueChange={(v) => {
                  void setPref('padTrackpadLarge', v);
                  hapticSelection();
                }}
              />
              <TogglePref
                label="Large-pad corner button"
                sub="Show a one-tap chip in the corner of the MOUSE and SWIPE surfaces to enter large mode. The exit chip always shows in large mode."
                value={padLargeToggle}
                onValueChange={(v) => {
                  void setPref('padLargeToggle', v);
                  hapticSelection();
                }}
              />
            </PrefSection>

            {/* How the pad BEHAVES, split out of PAD LAYOUT (what appears on screen)
                along that seam so each card scans in one pass (roadmap: "Make
                Preferences findable"). */}
            <PrefSection id="padBehavior" icon="hand-right-outline" label="PAD BEHAVIOR" style={prefCardStyle}>
              <SegPref
                label="Steam search button"
                sub="Opens Steam's search on the box and brings up your keyboard. Left by default — the right end of the bar is where your thumb rests, so it's easier to hit by accident there."
                options={[
                  { value: 'left', label: 'LEFT' },
                  { value: 'right', label: 'RIGHT' },
                  { value: 'off', label: 'OFF' },
                ]}
                value={searchButtonSide}
                onSelect={(v) => {
                  void setPref('searchButtonSide', v);
                  hapticSelection();
                }}
              />
              <TogglePref
                label="Send keys instead of a controller"
                sub="Steam navigates the same from arrow keys, and the box stops announcing a controller every time you connect — so a game already running can't lose player one to your phone. Swipe and Remote send keys; the Pad screen is hidden. Steam and QAM buttons need a controller, so they're not available. Needs the Couchside service 2.9.39 or newer."
                value={keyboardMode}
                onValueChange={(v) => {
                  void setPref('keyboardMode', v);
                  hapticSelection();
                }}
              />
              <TogglePref
                label="Drop the pad while a game is running"
                sub="For playing with a real controller: while a Steam game is up, the phone stops presenting a controller so it can't take player one from your gamepad — then goes back to a full pad the moment the game exits. Leave off if you play with the phone itself. Needs the Couchside service 2.9.39 or newer."
                value={autoDropPad}
                onValueChange={(v) => {
                  void setPref('autoDropPad', v);
                  hapticSelection();
                }}
              />
              <TogglePref
                label="Ask before switching control"
                sub="When another phone joins a box you're controlling, it asks and you tap Pass — instead of taking over instantly. Needs the Couchside service 2.9.2 or newer."
                value={askToSwitchControl}
                onValueChange={(v) => {
                  void setPref('askToSwitchControl', v);
                  hapticSelection();
                }}
              />
              <TogglePref
                label="Open keyboard with the box"
                sub="When the box raises its own on-screen keyboard, raise this phone's too — so you can type or paste instead of picking letters with a d-pad. Needs a recent Couchside service."
                value={autoKeyboard}
                onValueChange={(v) => {
                  void setPref('autoKeyboard', v);
                  hapticSelection();
                }}
              />
              <TogglePref
                label="Hardware volume buttons"
                sub={
                  Platform.OS === 'ios'
                    ? "The phone's Vol +/- control the box/TV volume on any Pad tab surface. Experimental on iOS: the phone's volume overlay still shows and it only works with the app in front."
                    : "The phone's Vol +/- control the box/TV volume (box or TV, per box) on any Pad tab surface."
                }
                value={volumeButtons}
                onValueChange={(v) => {
                  void setPref('volumeButtons', v);
                  hapticSelection();
                }}
              />
              <TogglePref
                label="Hide the TV volume target"
                sub="Drops the Box/TV switch and always sends volume to the box. For setups where the box's own volume already drives the speakers — CEC forwarding, a soundbar or an AVR — and the TV target moves a level nothing plays through."
                value={hideTvVolume}
                onValueChange={(v) => {
                  void setPref('hideTvVolume', v);
                  hapticSelection();
                }}
              />
            </PrefSection>

            {/* The box's offline check is conservative and will sometimes call a
                live PC offline, so dimming is the default and hiding is opt-in. */}
            <PrefSection id="stream" icon="tv-outline" label="STREAM FROM PC" style={prefCardStyle}>
              <TogglePref
                label="Hide offline stream hosts"
                sub="Offline PCs are dimmed with the reason shown, and stay tappable. Turn this on to drop them from the Launch tab's stream list entirely."
                value={hideOfflineStreamHosts}
                onValueChange={(v) => {
                  void setPref('hideOfflineStreamHosts', v);
                  hapticSelection();
                }}
              />
            </PrefSection>

            {/* Named for WHAT IT DOES, not for one use case. Recording is the
                motivating example, but these also make the swipe and trackpad
                surfaces legible live -- neither gives any visual feedback on its
                own -- and help on a support screen-share. Calling the card
                "SCREEN RECORDING" would hide it from anyone looking for the
                other two. */}
            <PrefSection id="touch" icon="hand-left-outline" label="TOUCH ANIMATIONS" style={prefCardStyle}>
              <TogglePref
                label="Show taps"
                sub="Draws a ring wherever you tap, so a screen recording shows what was pressed. iOS can't do this system-wide, so the app draws its own."
                value={showTaps}
                onValueChange={(v) => {
                  void setPref('showTaps', v);
                  hapticSelection();
                }}
              />
              <TogglePref
                label="Trace drags"
                sub="Draws a line along the path a finger travels, which makes swipe and trackpad gestures readable on video. Needs Show taps."
                value={traceDrags}
                onValueChange={(v) => {
                  void setPref('traceDrags', v);
                  hapticSelection();
                }}
              />
            </PrefSection>
            {/* Advanced integrations live at the BOTTOM — opt-in, and each collapses
                to a one-line summary once it's set up. Hidden while filtering (they
                aren't matchable pref rows). Probe-and-appear: self-hide on an agent
                without the feature and on a non-Steam box. */}
            {!basic && !prefFiltering && activeBox?.caps?.steam !== false && <>
              <SteamIntegrationCard />
              <WishlistNotifyToggle />
              <ItadIntegrationCard />
            </>}
            {prefNoMatch && <PrefNoMatches query={prefQuery.trim()} />}
          </PrefFilterCtx.Provider>
        )}

        {tab === 'portal' && ready && <>
          <Pressable onPress={closePortal} accessibilityRole="button" accessibilityLabel="Back to Prefs"
            style={({ pressed }) => [styles.portalBack, pressed && styles.pressed]}>
            <Ionicons name="chevron-back" size={21} color={t.blue} />
            <Text style={{ color: t.blue, fontSize: 16, fontWeight: '600' }}>Prefs</Text>
          </Pressable>
          <PortalAddonCard />
        </>}

        {tab === 'account' && (
          <>
            {boxLimitReached && (
              <Text style={styles.fieldLabel}>Basic pairs one box at a time. Replace it for free, or keep multiple boxes with Forever Unlock.</Text>
            )}
            {replaceBoxButton}
            <AgentUpdateBanner />
            <CouchsidePluginUpdate />
            {IS_PERSONAL_APK ? (
              <Text style={styles.fieldLabel}>To update Couchside Personal, rebuild from source with --personal.</Text>
            ) : <AppUpdateRow />}
            <NewsletterCard permanent />
            {!basic && <SystemUpdatesCard />}
            {/* Decky Loader: install / manage from the phone. Probe-and-appear on
                /api/decky/loader; not pref-gated — the box's `couchside
                allow-decky on` is the consent (docs/memory/project_decky-manager.md). */}
            {!basic && <DeckyCard />}
            {!basic && <PortsCard />}
            <View style={styles.accountBadges}>
              <EarlyAdopterBadge />
              <EntitlementPill />
            </View>
            {/* Direct (off-store) edition unlocks via a signed license key, not
                the store. Its build has no in-app purchase to offer, so it shows
                the redeem card in place of Buy/Restore. */}
            {IS_PERSONAL_BUILD ? null : IS_DIRECT_BUILD ? (
              <LicenseRedeemCard activation={licenseActivation} />
            ) : (
              <View style={styles.card}>
                <CardHeader icon="card-outline" label="PURCHASE" />
                {!isGenuinelyPurchased(entitlement) && (
                  <Pressable
                    onPress={onBuy}
                    disabled={buying || restoring}
                    style={({ pressed }) => [styles.btnBuy, (pressed || buying) && styles.pressed]}>
                    <Text style={styles.btnBuyText}>
                      {buying ? 'PURCHASING…' : `UNLOCK ${price ?? '$7.99'}`}
                    </Text>
                  </Pressable>
                )}
                <Pressable
                  onPress={onRestore}
                  disabled={restoring || buying}
                  style={({ pressed }) => [styles.btnRestore, (pressed || restoring) && styles.pressed]}>
                  <Text style={styles.btnRestoreText}>
                    {restoring ? 'RESTORING…' : 'RESTORE PURCHASES'}
                  </Text>
                </Pressable>
                {restoreMsg != null && (
                  <Text style={[styles.restoreMsg, { color: restoreMsg.ok ? t.green : t.red }]}>
                    {restoreMsg.text}
                  </Text>
                )}
                {!isGenuinelyPurchased(entitlement) && (
                  <Text style={styles.purchaseHint}>
                    Unlimited paired boxes and all features · one-time purchase.
                  </Text>
                )}
                {!isGenuinelyPurchased(entitlement) && (
                  <Pressable onPress={() => void openRedeemCode()} hitSlop={8}>
                    <Text style={styles.redeemHint}>
                      Have a code? Redeem it in the {REDEEM_STORE_NAME}, then tap Restore Purchases.
                    </Text>
                  </Pressable>
                )}
              </View>
            )}

            {/* User-initiated. This LINKS OUT to the store's
                write-review page — it must never call requestReview(): Apple
                does not allow the native sheet to be summoned by a tap. The
                app-triggered sheet lives in components/ReviewPrompt.tsx. */}
            {!IS_PERSONAL_APK && (
              <Pressable
                onPress={() => {
                  hapticLight();
                  void openWriteReview();
                }}
                style={({ pressed }) => [styles.rateRow, pressed && styles.pressed]}>
                <Ionicons name="star-outline" size={18} color={t.amber} />
                <View style={styles.rateBody}>
                  <Text style={styles.rateTitle}>Rate Couchside</Text>
                  <Text style={styles.rateSub}>
                    A quick review helps other people find it.
                  </Text>
                </View>
                <Ionicons name="open-outline" size={16} color={t.textDim} />
              </Pressable>
            )}

            {/* First-run lifeline: the app is useless without the box-side agent,
                and a store download gives no hint one exists. Links to the
                install/setup guide on couchside.tv. */}
            <Pressable
              onPress={() => {
                hapticLight();
                void Linking.openURL(SETUP_GUIDE_URL);
              }}
              style={({ pressed }) => [styles.rateRow, pressed && styles.pressed]}>
              <Ionicons name="hardware-chip-outline" size={18} color={t.blue} />
              <View style={styles.rateBody}>
                <Text style={styles.rateTitle}>Set up a box</Text>
                <Text style={styles.rateSub}>
                  Install the Couchside service — instructions at couchside.tv.
                </Text>
              </View>
              <Ionicons name="open-outline" size={16} color={t.textDim} />
            </Pressable>

            {/* The phone app's own recent errors + how to get a native crash
                out of the phone. NOT gated (unlike the journal): a user whose
                trial ended must still be able to report a crash. */}
            <CrashLogCard />

            <View style={styles.aboutRow}>
              <Ionicons name="information-circle-outline" size={16} color={t.textDim} />
              <Text style={styles.aboutText}>
                Couchside v{APP_VERSION}
                {APP_BUILD ? ` (${Platform.OS === 'ios' ? 'build' : 'vc'} ${APP_BUILD})` : ''}
              </Text>
            </View>

            <Pressable
              onPress={() => {
                hapticLight();
                router.push('/licenses');
              }}
              style={({ pressed }) => [styles.rateRow, pressed && styles.pressed]}>
              <Ionicons name="document-text-outline" size={18} color={t.blue} />
              <View style={styles.rateBody}>
                <Text style={styles.rateTitle}>Open source licenses</Text>
                <Text style={styles.rateSub}>
                  Attribution and licenses for third-party works, incl. OpenPuck (AGPL-3.0).
                </Text>
              </View>
              <Ionicons name="chevron-forward" size={16} color={t.textDim} />
            </Pressable>


            <Text style={styles.hint}>
              Secure pairings use pinned HTTPS/TLS for supported controls and encrypted file transfers.
              HTTP remains available for discovery and legacy connections. Control requests require
              authorization; discovery, pairing, and scoped transfer tickets have separate checks.
            </Text>
          </>
        )}
      </ScrollView>
      {ready && canShowPrefSection('padLayout', basic) && padSheet && <PadPresetSheet key={`${activeBoxId}:${padSheet}`} kind={padSheet} box={activeBox}
        onClose={() => { setPadPreviewExpanded(false); setPadSheet(null); }}
        onExpandedChange={setPadPreviewExpanded}
      onLibrary={async (customPresets, controlPreset) => { if (activeBoxId) await updateBox(activeBoxId, { customPresets, ...(controlPreset ? { controlPreset } : {}) }); }}
        onApply={async (controlPreset, customPresets) => {
          if (activeBoxId) await updateBox(activeBoxId, { controlPreset, ...(customPresets ? { customPresets } : {}) });
        }} />}
      {qrBox && boxes.some(b => pairingKey(b) === pairingKey(qrBox)) && (
        <PairingQrModal key={pairingKey(qrBox)} box={qrBox} onClose={() => setQrBox(null)} />
      )}
    </KeyboardAvoidingView>
  );
}

const makeStyles = (t: Palette) => StyleSheet.create({
  screen: { flex: 1, backgroundColor: t.bg },
  // Collapse the ScrollView while the Logs tab (its own FlatList) is showing.
  hidden: { display: 'none' },
  title: { color: t.text, fontSize: 26, fontWeight: '700', fontFamily: mono },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
  },
  titleBadges: { flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 1 },
  pill: {
    borderWidth: 1,
    borderRadius: 999,
    paddingVertical: 4,
    paddingHorizontal: 10,
    backgroundColor: t.inset,
  },
  pillText: { fontSize: 11, fontWeight: '700', letterSpacing: 0.5, fontFamily: mono },
  earlyBadge: {
    borderWidth: 1,
    borderColor: t.amber,
    borderRadius: 999,
    paddingVertical: 4,
    paddingHorizontal: 10,
    backgroundColor: 'rgba(251,191,36,0.12)',
  },
  earlyBadgeText: {
    color: t.amber,
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.6,
    fontFamily: mono,
  },
  sectionLabel: {
    color: t.textFaint,
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1.2,
    marginBottom: 8,
  },
  advancedToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 12,
    paddingHorizontal: 4,
    marginTop: 4,
  },
  advancedToggleText: { color: t.textDim, fontSize: 13, fontWeight: '700' },
  header: {
    paddingHorizontal: 14,
    paddingTop: 8,
    paddingBottom: 10,
    borderBottomColor: t.cardBorder,
    borderBottomWidth: 1,
    backgroundColor: t.bg,
  },
  tabBar: {
    flexDirection: 'row',
    gap: 4,
    padding: 4,
    borderRadius: 12,
    backgroundColor: t.inset,
    borderWidth: 1,
    borderColor: t.cardBorder,
  },
  tabItem: {
    flex: 1,
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 9,
    borderRadius: 9,
  },
  tabStacked: { flexDirection: 'column', gap: 3, paddingVertical: 6 },
  tabItemActive: {
    backgroundColor: t.card,
    borderWidth: 1,
    borderColor: t.cardBorder,
  },
  tabLabel: {
    flexShrink: 1,
    maxWidth: '100%',
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 0.3,
    fontFamily: mono,
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    marginBottom: 12,
  },
  portalBack: { flexDirection: 'row', gap: 4, alignItems: 'center', alignSelf: 'flex-start', minHeight: 44, marginBottom: 8 },
  prefSearchWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: t.card,
    borderColor: t.cardBorder,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    marginBottom: 10,
  },
  prefSearchInput: { flex: 1, color: t.text, fontSize: 15, padding: 0 },
  cardHeaderText: {
    color: t.textDim,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 1.2,
    fontFamily: mono,
  },
  cardGroup: { gap: 16 },
  // The card wrapper while a search query is active: no border, background,
  // padding or bottom margin, so a card with zero surviving rows takes ZERO
  // height instead of leaving an empty panel. Keeps the gap so adjacent hits
  // from different sections don't collide.
  prefFlat: {},
  // Spacing while filtering belongs to the visible ROW, not to the card that
  // contains it. A container `gap` only separates siblings INSIDE one card, so
  // two hits from different groups rendered flush against each other -- seen on
  // "taps", which matches Haptic feedback in GENERAL and Show taps in TOUCH
  // ANIMATIONS. Putting it on the row also means a card whose every row was
  // filtered out still contributes exactly zero height, which a marginBottom on
  // the card itself would not.
  prefHit: { marginBottom: 16 },
  prefEmpty: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 24,
    paddingHorizontal: 4,
  },
  prefEmptyText: { color: t.textDim, fontSize: 13, flex: 1, minWidth: 0 },
  accountBadges: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 8,
    marginBottom: 12,
    minHeight: 26,
  },
  card: {
    backgroundColor: t.card,
    borderColor: t.cardBorder,
    borderWidth: 1,
    borderRadius: 12,
    padding: 14,
    marginBottom: 12,
  },
  // emptyText / emptyLink* moved with the empty state they styled, into
  // components/SetupProgress.tsx — including the two comments that record why
  // alignItems is flex-start and why flex:1 on the label is load-bearing.
  fleetSection: {
    backgroundColor: t.card,
    borderColor: t.cardBorder,
    borderWidth: 1,
    borderRadius: 12,
    marginBottom: 12,
  },
  fleetToggle: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, minHeight: 64 },
  fleetContent: { paddingHorizontal: 12, paddingBottom: 4 },
  boxCard: {
    backgroundColor: t.card,
    borderColor: t.cardBorder,
    borderWidth: 1,
    borderRadius: 12,
    paddingVertical: 12,
    paddingHorizontal: 14,
    marginBottom: 8,
  },
  boxMain: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  boxDot: { width: 10, height: 10, borderRadius: 5 },
  boxBody: { flex: 1, minWidth: 0 },
  boxName: { color: t.text, fontSize: 15, fontWeight: '700', fontFamily: mono },
  activeTag: { color: t.blue, fontSize: 12, fontWeight: '700' },
  boxHost: { color: t.textFaint, fontSize: 12, fontFamily: mono, marginTop: 2 },
  chevron: {
    color: t.textFaint,
    fontSize: 12,
    fontWeight: '800',
    letterSpacing: 1,
    fontFamily: mono,
  },
  editPanel: {
    marginTop: 12,
    borderTopColor: t.cardBorder,
    borderTopWidth: 1,
    paddingTop: 14,
  },
  editSteps: { marginTop: 14 },
  smartTvWrap: { marginTop: 14 },
  guideHoldWrap: { marginTop: 14 },
  editError: {
    color: t.red,
    fontSize: 12,
    fontFamily: mono,
    marginTop: 10,
  },
  editFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 20,
    marginTop: 16,
  },
  editLastIp: {
    color: t.textFaint,
    fontSize: 11,
    fontFamily: mono,
    marginRight: 'auto',
  },
  tokenLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 6,
  },
  tokenToggle: {
    color: t.blue,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 1,
    fontFamily: mono,
  },
  boxActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    gap: 8,
    marginTop: 10,
  },
  iconBtn: { paddingVertical: 10, minHeight: 44, minWidth: 44, maxWidth: '100%', alignItems: 'center', justifyContent: 'center' },
  iconBtnText: {
    color: t.textDim,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 1,
    fontFamily: mono,
  },
  fieldLabel: {
    color: t.textFaint,
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1.2,
    marginBottom: 6,
  },
  input: {
    backgroundColor: t.inset,
    borderColor: t.cardBorder,
    borderWidth: 1,
    borderRadius: 8,
    color: t.text,
    fontSize: 15,
    fontFamily: mono,
    paddingVertical: 12,
    paddingHorizontal: 12,
    marginBottom: 14,
  },
  btnRow: { flexDirection: 'row', gap: 10 },
  btn: {
    flex: 1,
    borderRadius: 8,
    paddingVertical: 14,
    alignItems: 'center',
  },
  btnTest: { backgroundColor: t.inset, borderColor: t.blue, borderWidth: 1 },
  btnTestText: { color: readableTint(t.blue, t.inset), fontWeight: '800', fontSize: 13, letterSpacing: 1 },
  btnSave: { backgroundColor: t.blue },
  btnSaveText: { color: t.onAccent, fontWeight: '800', fontSize: 13, letterSpacing: 1 },
  rateRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginTop: 12,
    // `hint` below carries no margin of its own — it leans on the preceding
    // block's bottom margin, so this row has to provide it.
    marginBottom: 16,
    paddingVertical: 12,
    paddingHorizontal: 14,
    backgroundColor: t.card,
    borderColor: t.cardBorder,
    borderWidth: 1,
    borderRadius: 12,
  },
  rateBody: { flex: 1 },
  rateTitle: { color: t.text, fontSize: 14, fontWeight: '700' },
  rateSub: { color: t.textDim, fontSize: 11, marginTop: 2 },
  aboutRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: 4,
    paddingHorizontal: 2,
  },
  aboutText: { color: t.textDim, fontSize: 12 },
  unlockRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginHorizontal: 14,
    marginTop: 10,
    paddingVertical: 12,
    paddingHorizontal: 14,
    backgroundColor: t.card,
    borderColor: t.blue,
    borderWidth: 1,
    borderRadius: 12,
  },
  unlockCompact: { minHeight: 44, paddingVertical: 8, borderWidth: 0, backgroundColor: t.inset },
  boxOverflow: { width: '100%', flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 18, paddingTop: 8 },
  activateBtn: { backgroundColor: t.inset, borderRadius: 8, paddingHorizontal: 10 },
  unlockRowBody: { flex: 1 },
  unlockRowTitle: { color: t.text, fontSize: 14, fontWeight: '800' },
  unlockRowSub: { color: t.textDim, fontSize: 11, marginTop: 2 },
  btnBuy: {
    backgroundColor: t.blue,
    borderRadius: 8,
    paddingVertical: 14,
    alignItems: 'center',
    marginBottom: 10,
  },
  btnBuyText: { color: t.onAccent, fontWeight: '800', fontSize: 13, letterSpacing: 1 },
  btnRestore: {
    backgroundColor: t.inset,
    borderColor: t.cardBorder,
    borderWidth: 1,
    borderRadius: 8,
    paddingVertical: 14,
    alignItems: 'center',
  },
  btnRestoreText: { color: t.textDim, fontWeight: '800', fontSize: 13, letterSpacing: 1 },
  restoreMsg: { fontSize: 12, fontFamily: mono, marginTop: 10 },
  purchaseHint: { color: t.textFaint, fontSize: 11, marginTop: 10 },
  redeemHint: {
    color: t.textDim,
    fontSize: 11,
    lineHeight: 16,
    marginTop: 10,
    textDecorationLine: 'underline',
  },
  pressed: { opacity: 0.7 },
  stepRow: { flexDirection: 'row', alignItems: 'flex-start', marginBottom: 10, gap: 10 },
  stepMark: { fontSize: 18, fontWeight: '800', width: 22, textAlign: 'center' },
  stepBody: { flex: 1 },
  stepLabel: { color: t.text, fontSize: 13, fontFamily: mono },
  stepDetail: { fontSize: 12, fontFamily: mono, marginTop: 3 },
  versionRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    borderTopColor: t.cardBorder,
    borderTopWidth: 1,
    paddingTop: 10,
    marginTop: 2,
  },
  prefRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  prefBody: { flex: 1, minWidth: 0 },
  prefCol: { gap: 10 },
  prefLabel: { color: t.text, fontSize: 15, fontWeight: '600', fontFamily: mono },
  prefSub: { color: t.textFaint, fontSize: 12, marginTop: 3 },
  navValue: { flexDirection: 'row', alignItems: 'center', gap: 4, maxWidth: '42%' },
  navValueText: { flexShrink: 1, color: t.textDim, fontSize: 13, fontWeight: '600' },
  segRow: {
    flexDirection: 'row',
    gap: 2,
    padding: 2,
    borderRadius: 10,
    backgroundColor: t.inset,
  },
  seg: { flex: 1, minHeight: 44, justifyContent: 'center', paddingVertical: 10, borderRadius: 8, alignItems: 'center' },
  segActive: { backgroundColor: t.card },
  segText: { textAlign: 'center', color: t.textDim, fontSize: 13, fontWeight: '700', fontFamily: mono },
  segTextActive: { color: t.text },
  accentRow: { flexDirection: 'row', flexWrap: 'wrap' },
  accentTarget: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  // Theme-pack "Look" cards: each is painted in the pack's OWN palette (inline),
  // so these carry only geometry. Border colour is set inline (accent when on).
  packRow: { flexDirection: 'row', gap: 10, paddingVertical: 4, paddingRight: 8 },
  iconRow: { flexDirection: 'row', gap: 12, paddingVertical: 4 },
  iconCard: { flex: 1, maxWidth: 150, alignItems: 'center', borderRadius: 14, borderWidth: 1, paddingVertical: 12, paddingHorizontal: 8 },
  iconCardActive: { borderWidth: 2 },
  // Roughly a launcher's rounded-square mask, so the preview reads like the home screen.
  iconImg: { width: 64, height: 64, borderRadius: 16 },
  iconLabel: { fontSize: 13, fontWeight: '800', fontFamily: mono, marginTop: 8 },
  iconState: { fontSize: 10, marginTop: 2 },
  packCard: { width: 128, borderRadius: 12, borderWidth: 1, padding: 10 },
  packCardActive: { borderWidth: 2 },
  packInner: { borderRadius: 8, borderWidth: 1, padding: 8, gap: 5, marginBottom: 8 },
  packLine: { height: 6, borderRadius: 3, width: '80%' },
  packLineShort: { width: '55%' },
  packDot: { width: 12, height: 12, borderRadius: 6, marginTop: 2 },
  packName: { fontSize: 12, fontWeight: '800', fontFamily: mono },
  packBlurb: { fontSize: 10, marginTop: 2, lineHeight: 13 },
  accentSwatch: {
    width: 30,
    height: 30,
    borderRadius: 15,
    borderWidth: 2,
    borderColor: 'transparent',
  },
  accentSwatchActive: { borderColor: t.text },
  // Skin picker: each card holds a LIVE mini-preview drawn by that skin's own
  // components (see the Skin block), so it carries only geometry + clipping.
  skinCard: { width: 150, borderRadius: 12, borderWidth: 1, padding: 8, gap: 6 },
  skinPreview: { width: 134, height: 108, overflow: 'hidden', justifyContent: 'center' },
  // Effects toggles: pill chips, accent-filled when on.
  effectWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  effectChip: { minHeight: 44, justifyContent: 'center', borderWidth: 1, borderRadius: 999, paddingVertical: 7, paddingHorizontal: 12 },
  effectChipText: { fontSize: 12, fontWeight: '700', fontFamily: mono },
  versionLabel: { color: t.textDim, fontSize: 13 },
  versionValue: { color: t.green, fontSize: 13, fontFamily: mono, fontWeight: '700' },
  hint: { color: t.textFaint, fontSize: 12, lineHeight: 17, fontFamily: mono },

  // ---- Pairing QR modal ----
  qrBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.7)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  qrSheet: {
    width: '100%',
    maxWidth: 360,
    backgroundColor: t.card,
    borderColor: t.cardBorder,
    borderWidth: 1,
    borderRadius: 16,
    padding: 20,
    alignItems: 'center',
  },
  qrTitle: {
    color: t.text,
    fontSize: 16,
    fontWeight: '700',
    fontFamily: mono,
    marginBottom: 14,
    textAlign: 'center',
  },
  qrCard: {
    backgroundColor: '#ffffff',
    borderRadius: 16,
    padding: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  qrCaption: {
    color: t.textDim,
    fontSize: 13,
    fontFamily: mono,
    marginTop: 14,
    textAlign: 'center',
  },
  qrFallback: {
    marginTop: 12,
    alignItems: 'center',
    alignSelf: 'stretch',
  },
  qrFallbackText: {
    color: t.textFaint,
    fontSize: 11,
    fontFamily: mono,
  },
  qrFallbackToken: {
    color: t.textFaint,
    fontSize: 11,
    fontFamily: mono,
    marginTop: 2,
    maxWidth: '100%',
  },
  qrClose: {
    marginTop: 18,
    backgroundColor: t.inset,
    borderColor: t.cardBorder,
    borderWidth: 1,
    borderRadius: 8,
    paddingVertical: 12,
    paddingHorizontal: 32,
    alignItems: 'center',
  },
  qrCloseText: {
    color: t.textDim,
    fontWeight: '800',
    fontSize: 13,
    letterSpacing: 1,
    fontFamily: mono,
  },
});
