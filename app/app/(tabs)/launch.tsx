/**
 * Launch tab: a grid of game/app tiles the box can launch. Steam games show
 * their library cover art (with a graceful text-card fallback on image error);
 * custom launchers are user-defined argv commands that can be added and
 * deleted here. Tapping a tile launches it (haptic + brief toast).
 */
import { ToastSurface } from '@/components/ControlMotion';
import Ionicons from '@expo/vector-icons/Ionicons';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';

import { useConfirm } from '@/components/ConfirmDialog';
import { Gated } from '@/components/Gated';
import { GameSheet } from '@/components/GameSheet';
import { InstallableSection } from '@/components/InstallableSection';
import { PlaylogCard } from '@/components/PlaylogCard';
import { EditableSection } from '@/components/EditableSection';
import { effectiveOrder, moveSection } from '@/lib/cardLayout';
import { useLaunchLayout, setLaunchLayout } from '@/lib/launchLayout';
import { rememberTitles, titleScope, validLaunchers } from '@/lib/playTitles';
import { buildLauncherArgv } from '@/lib/launcherArgv';
import { isWindowsAgent } from '@/lib/setupPhase';
import { useCompat } from '@/hooks/useCompat';
import { type Compat, deckLabel, protonLabel } from '@/lib/compat';
import { LibraryFilterSheet } from '@/components/LibraryFilterSheet';
import { TabScreen } from '@/components/TabScreen';
import { TourAnchor } from '@/components/TourAnchor';
import { registerScroller } from '@/hooks/useTourAnchor';
import { useLockOrientation } from '@/hooks/useLockOrientation';
import { usePoll } from '@/hooks/usePoll';
import {
  api,
  Downloads,
  hostKey,
  ImageSource,
  isActiveDownload,
  Launcher,
  SteamDownload,
  SteamLink,
} from '@/lib/api';
import { hapticError, hapticLight, hapticMedium, hapticSelection, hapticSuccess } from '@/lib/haptics';
import { fmtGB, fmtPair, fmtTotal } from '@/lib/downloadSize';
import { useDownloads } from '@/hooks/useDownloadWatch';
import { toggleBookmarked, useLibraryMarks } from '@/hooks/useLibraryMarks';
import { applyFilter, bookmarkKey, EMPTY_FILTER, isFiltering, pickRandom, type FilterState } from '@/lib/libraryFilter';
import { setPref, usePref } from '@/lib/prefs';
import { useBoxes, useSettings } from '@/lib/SettingsContext';
import { mono, useTheme, useThemedStyles, type Palette } from '@/lib/theme';
import { NowPlayingCard } from '@/components/GamingCard';
import { WatchPanel } from '@/components/WatchPanel';

// ---------- Tile ----------

type TileProps = {
  launcher: Launcher;
  width: number;
  largeType: boolean;
  /** Agent-served cover art, present for Steam tiles; undefined shows the text card. */
  coverSource?: ImageSource;
  /** Bumped on pull-to-refresh to retry a cover that previously failed to load. */
  retryKey?: number;
  onLaunch: () => void;
  /** Hold to bookmark/unbookmark without opening the sheet. */
  onToggleBookmark?: () => void;
  /** Drives the corner mark. */
  bookmarked?: boolean;
  /** Compatibility rating, when the user opted in and an answer has arrived. */
  compat?: Compat;
  onDelete?: () => void;
  /** When this game is mid-download, drives a small progress pill on the tile. */
  download?: SteamDownload;
};

function LauncherTile({
  launcher,
  width,
  largeType,
  coverSource,
  retryKey,
  onLaunch,
  onToggleBookmark,
  bookmarked,
  compat,
  onDelete,
  download,
}: TileProps) {
  const t = useTheme();
  const styles = useThemedStyles(makeStyles);
  // A slow poster still has a readable game name. Latch errors to this URL
  // and refresh attempt, without clearing successful covers on pull-to-refresh.
  const [loaded, setLoaded] = useState<string>();
  const [failed, setFailed] = useState<{ uri: string; retryKey?: number }>();
  const art = coverSource && failed?.uri === coverSource.uri && failed.retryKey === retryKey
    ? undefined : coverSource;
  // The box tells us which shape it has BEFORE the image loads, so the tile is
  // laid out correctly from the first frame instead of reflowing when the
  // bytes arrive. Absent (older agent, or no local art) falls through to the
  // existing behaviour.
  const isHeader = launcher.art === 'header';
  const height = Math.round(width * 1.5); // 600x900 aspect
  // With larger system text, let a long fallback name grow the row if it
  // cannot fit the usual poster height. Both tiles remain aligned.
  const size = largeType ? { width, minHeight: height } : { width, height };

  return (
    <Pressable
      onPress={onLaunch}
      accessibilityRole="button"
      accessibilityLabel={launcher.label}
      // Hold to bookmark. Tap already means "open this game", and a bookmark is
      // a note to self rather than a decision about the TV, so it earns the
      // quieter gesture — and it saves a trip through the sheet for the one
      // action you repeat while triaging a shelf.
      onLongPress={
        onToggleBookmark
          ? () => {
              hapticSelection();
              onToggleBookmark();
            }
          : undefined
      }
      accessibilityHint={onToggleBookmark ? 'Hold to bookmark' : undefined}
      style={({ pressed }) => [styles.tile, size, pressed && styles.tilePressed]}>
      {bookmarked ? (
        <View style={styles.bookmarkMark} pointerEvents="none">
          <Ionicons name="bookmark" size={13} color={t.onGreen} />
        </View>
      ) : null}
      {/* Only drawn when a rating actually exists — an unrated game shows
          nothing rather than a "no data" chip on every tile. */}
      {compat && (compat.deck !== 'unknown' || compat.proton !== 'unknown') ? (
        <View style={styles.compatBadge} pointerEvents="none">
          <Text style={styles.compatBadgeText} numberOfLines={1}>
            {compat.deck !== 'unknown' ? deckLabel(compat.deck) : protonLabel(compat.proton)}
          </Text>
        </View>
      ) : null}
      {art && isHeader ? (
        /* HEADER art is a 460x215 banner, not a 600x900 capsule. Centre-cropping
           one into a tall tile slices the middle out of the artwork and reads as
           a bug -- worse than the clean fallback card. So it gets its own layout:
           the banner sits at its true aspect across the top, and the title goes
           underneath where there is now room for it. */
        <View style={styles.tileHeaderWrap}>
          <Image
            source={art}
            style={styles.tileHeaderArt}
            resizeMode="cover"
            onError={() => setFailed({ uri: art.uri, retryKey })}
          />
          <View style={styles.tileHeaderLabelWrap}>
            <Text style={styles.tileHeaderLabel} numberOfLines={largeType ? undefined : 3}>
              {launcher.label}
            </Text>
          </View>
        </View>
      ) : (
        <>
          {(!art || loaded !== art.uri) && (
            <View style={styles.tileFallback}>
              <Ionicons
                name={launcher.kind === 'steam' ? 'game-controller' : 'rocket'}
                size={32}
                color={t.textFaint}
              />
              <Text style={styles.tileFallbackLabel} numberOfLines={largeType ? undefined : 3}>
                {launcher.label}
              </Text>
            </View>
          )}
          {art && (
            <Image
              source={art}
              style={StyleSheet.absoluteFill}
              resizeMode="cover"
              onLoad={() => setLoaded(art.uri)}
              onError={() => setFailed({ uri: art.uri, retryKey })}
            />
          )}
        </>
      )}

      {/* No label over art on purpose: the poster already says which game it is,
          and a caption under every cover was reported as noise. The NO-ART path
          keeps its label (see tileFallback above) — a tile showing only a
          generic controller icon has nothing else to identify it, which is the
          case that makes this conditional rather than a deletion. */}

      {download && isActiveDownload(download) && (
        <View style={styles.tilePill}>
          <Ionicons
            name={download.state === 'paused' ? 'pause' : 'cloud-download'}
            size={11}
            color={download.state === 'paused' ? t.amber : t.blue}
          />
          <Text style={styles.tilePillText}>{download.percent}%</Text>
        </View>
      )}
      {download && !isActiveDownload(download) && (
        <View style={[styles.tilePill, styles.tilePillQueued]}>
          <Ionicons name="time-outline" size={11} color={t.textDim} />
          <Text style={[styles.tilePillText, { color: t.textDim }]}>queued</Text>
        </View>
      )}

      {onDelete && (
        <Pressable
          onPress={onDelete}
          hitSlop={10}
          style={({ pressed }) => [styles.tileDelete, pressed && styles.pressed]}>
          <Ionicons name="trash" size={16} color={t.red} />
        </Pressable>
      )}
    </Pressable>
  );
}

function DownloadRow({ d }: { d: SteamDownload }) {
  const t = useTheme();
  const styles = useThemedStyles(makeStyles);
  const paused = d.state === 'paused';
  const fill = paused ? t.amber : t.blue;
  const pct = Math.max(0, Math.min(100, d.percent));
  return (
    <View style={styles.dlRow}>
      <View style={styles.dlTop}>
        <Text style={styles.dlName} numberOfLines={1}>
          {d.name}
        </Text>
        <Text style={styles.dlPct}>{d.percent}%</Text>
      </View>
      <View style={styles.dlTrack}>
        <View style={[styles.dlFill, { width: `${Math.max(2, pct)}%`, backgroundColor: fill }]} />
      </View>
      <View style={styles.dlMeta}>
        <Text style={[styles.dlState, paused && { color: t.amber }]}>
          {d.state.toUpperCase()}
        </Text>
        {/* KI-056: FINALIZING gets no size line at all — 100% down, nothing
            left to fetch, so any size it could show is either 0 or noise; the
            state label carries the story. An active row Steam hasn't sized yet
            (bytes_total 0: pre-manifest, content-only patch) says so instead
            of printing the "0.0 / 0.0 GB" that read as broken. The totals are
            Steam's own truth — never faked, only presented. */}
        {d.state === 'finalizing' ? null : d.bytes_total > 0 ? (
          <Text style={styles.dlBytes}>{fmtPair(d.bytes_downloaded, d.bytes_total)}</Text>
        ) : (
          <Text style={styles.dlBytes}>starting…</Text>
        )}
      </View>
    </View>
  );
}

/** A queued (pending, not-moving) update — compact, dimmed, no fake progress. */
function QueuedRow({ d }: { d: SteamDownload }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.qRow}>
      <Text style={styles.qName} numberOfLines={1}>
        {d.name}
      </Text>
      {d.bytes_total > 0 && <Text style={styles.qSize}>{fmtTotal(d.bytes_total)}</Text>}
    </View>
  );
}

/**
 * Steam downloads above the launcher grid. Splits what's ACTUALLY transferring
 * now (full progress rows) from Steam's queued/pending-update backlog (compact,
 * collapsed by default) — the backlog otherwise reads as downloads stuck for
 * days. Hidden when nothing is downloading or queued, or when the user has
 * turned the card off in Prefs.
 */
function DownloadsSection({ downloads }: { downloads: SteamDownload[] }) {
  const t = useTheme();
  const styles = useThemedStyles(makeStyles);
  const { settings } = useSettings();
  const [showQueue, setShowQueue] = useState(false);
  // Open Steam's own Downloads page ON THE BOX, to verify the transfer and watch
  // detailed progress on the machine. 'downloads' is an allowlisted steam:// menu.
  const openBoxDownloads = () => {
    hapticLight();
    void api.openSteamMenu(settings, 'downloads').catch(() => {});
  };
  // Gate inside the component, not at the call site: the hooks above must run
  // unconditionally, and any future second call site inherits the pref for free.
  if (downloads.length === 0) return null;
  const active = downloads.filter(isActiveDownload);
  const queued = downloads.filter((d) => !isActiveDownload(d));
  return (
    <View style={styles.dlCard}>
      {active.length > 0 && (
        <>
          <View style={styles.dlHeader}>
            <Ionicons name="cloud-download" size={14} color={t.blue} />
            <Text style={styles.dlHeaderText}>DOWNLOADING</Text>
            <Pressable
              onPress={openBoxDownloads}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="Open Steam Downloads on the box"
              style={({ pressed }) => [styles.dlOpenBtn, pressed && { opacity: 0.6 }]}>
              <Text style={styles.dlOpenText}>OPEN ON BOX ↗</Text>
            </Pressable>
          </View>
          {active.map((d) => (
            <DownloadRow key={d.appid} d={d} />
          ))}
        </>
      )}
      {queued.length > 0 && (
        <>
          <Pressable
            onPress={() => {
              hapticLight();
              setShowQueue((v) => !v);
            }}
            style={({ pressed }) => [
              styles.dlHeader,
              active.length > 0 && styles.dlHeaderGap,
              pressed && styles.pressed,
            ]}>
            <Ionicons name="time-outline" size={13} color={t.textDim} />
            <Text style={[styles.dlHeaderText, { color: t.textDim }]}>
              QUEUED · {queued.length}
            </Text>
            <Ionicons
              name={showQueue ? 'chevron-up' : 'chevron-down'}
              size={14}
              color={t.textDim}
            />
          </Pressable>
          {showQueue && queued.map((d) => <QueuedRow key={d.appid} d={d} />)}
        </>
      )}
    </View>
  );
}

/**
 * Steam Remote Play — "Stream from PC". Games another Steam machine on the LAN
 * offers to stream (grouped by host, freshest host expanded). Tapping a game
 * fires steam://rungameid on the box, which streams it natively — no Steam Link
 * app to install. Probe-and-appear: the parent renders this only when the box
 * reports at least one host. Covers aren't shown (host-only games have no local
 * capsule), so it's a compact list rather than the cover grid below.
 *
 * Hosts the box reports as OFF are demoted, not removed: picking a game from an
 * asleep PC makes Steam quietly fall back to "play locally" and offer a
 * multi-GB install (measured: Assassin's Creed II, 6 GB, from a sleeping Deck),
 * which reads as a Couchside bug rather than "that PC is off". The agent's
 * check is deliberately conservative, so a dimmed host stays tappable — the
 * user may well know better than we do.
 */
/**
 * Cover art for one stream-from-PC row.
 *
 * The agent has ALWAYS served these appids through /api/steam/<appid>/cover —
 * its own note says the route "404s for uncached art; the app falls back to the
 * title". The app simply never asked, so a list of games rendered as a wall of
 * monospace text. This asks, and latches back to the play icon on 404 or error
 * so a missing cover cannot error-loop.
 *
 * The slot is a FIXED size either way, so rows stay aligned whether the art
 * loads, 404s, or is still arriving.
 */
function StreamGameArt({ appid, dim }: { appid: number; dim: boolean }) {
  const t = useTheme();
  const styles = useThemedStyles(makeStyles);
  const { settings } = useSettings();
  const [failed, setFailed] = useState(false);
  return (
    <View style={styles.slArtSlot}>
      {failed ? (
        <Ionicons name="play-circle" size={16} color={dim ? t.textDim : t.blue} />
      ) : (
        <Image
          source={api.steamCoverSource(settings, appid)}
          style={[styles.slArt, dim && styles.slArtDim]}
          resizeMode="cover"
          onError={() => setFailed(true)}
        />
      )}
    </View>
  );
}

function SteamLinkSection({
  data,
  onStream,
}: {
  data: SteamLink;
  onStream: (appid: number, label: string) => void;
}) {
  const t = useTheme();
  const styles = useThemedStyles(makeStyles);
  const hideOffline = usePref('hideOfflineStreamHosts');
  const collapsed = usePref('streamCollapsed');
  // Expand the freshest host by default, preferring one that's actually up.
  // `online` is absent on agents older than 2.9.32, and undefined !== false, so
  // those fall through to hosts[0] — exactly the old behaviour.
  const [expanded, setExpanded] = useState<Record<string, boolean>>(() => {
    const first = data.hosts.find((h) => h.online !== false) ?? data.hosts[0];
    return first ? { [first.host]: true } : {};
  });
  if (data.hosts.length === 0) return null;
  const hosts = hideOffline ? data.hosts.filter((h) => h.online !== false) : data.hosts;
  return (
    <View style={styles.dlCard}>
      {/* The whole card folds to its header. Collapsing is NOT hiding: a folded
          card still says the feature exists and reopens in one tap, where a
          hidden one leaves you wondering where it went. The host count stays
          visible while folded so it is still worth something closed. */}
      <Pressable
        onPress={() => {
          hapticSelection();
          void setPref('streamCollapsed', !collapsed);
        }}
        style={styles.dlHeader}>
        <Ionicons name="tv-outline" size={14} color={t.blue} />
        <Text style={styles.dlHeaderText}>STREAM FROM PC</Text>
        <View style={styles.streamHeaderRight}>
          {collapsed && hosts.length > 0 && (
            <Text style={styles.streamCount}>{hosts.length}</Text>
          )}
          <Ionicons
            name={collapsed ? 'chevron-down' : 'chevron-up'}
            size={15}
            color={t.textDim}
          />
        </View>
      </Pressable>
      {collapsed ? null : hosts.length === 0 ? (
        // Every host was filtered out by the pref. Say so — a card that just
        // vanished looks like the feature broke.
        <Text style={styles.slHint}>
          {data.hosts.length} offline {data.hosts.length === 1 ? 'host is' : 'hosts are'} hidden by
          your &ldquo;Hide offline stream hosts&rdquo; setting.
        </Text>
      ) : (
        <>
          <Text style={styles.slHint}>
            Play a game from another Steam PC on your network. Make sure it&rsquo;s powered on and
            running Steam.
          </Text>
          {hosts.map((h, i) => {
            const open = !!expanded[h.host];
            const off = h.online === false;
            return (
              <View key={h.host} style={i > 0 ? styles.dlHeaderGap : undefined}>
                <Pressable
                  onPress={() => {
                    hapticLight();
                    setExpanded((e) => ({ ...e, [h.host]: !e[h.host] }));
                  }}
                  style={({ pressed }) => [styles.slHostHeader, pressed && styles.pressed]}>
                  <Ionicons
                    name="desktop-outline"
                    size={14}
                    color={off ? t.textFaint : t.textDim}
                  />
                  <View style={styles.slHostBody}>
                    <Text style={[styles.slHostName, off && styles.slDimText]} numberOfLines={1}>
                      {h.host}
                    </Text>
                    {off && h.reason ? (
                      // The agent writes this already user-facing ("no response
                      // in 66m") — never reword or prefix it here.
                      <Text style={styles.slHostReason} numberOfLines={1}>
                        {h.reason}
                      </Text>
                    ) : null}
                  </View>
                  <Text style={[styles.slHostCount, off && styles.slFaintText]}>
                    {h.games.length}
                  </Text>
                  <Ionicons
                    name={open ? 'chevron-up' : 'chevron-down'}
                    size={14}
                    color={off ? t.textFaint : t.textDim}
                  />
                </Pressable>
                {open &&
                  h.games.map((g) => (
                    <Pressable
                      key={g.appid}
                      onPress={() => onStream(g.appid, g.label)}
                      style={({ pressed }) => [styles.slGameRow, pressed && styles.pressed]}>
                      <StreamGameArt appid={g.appid} dim={off} />
                      <Text
                        style={[styles.slGameName, off && styles.slDimText]}
                        numberOfLines={1}>
                        {g.label}
                      </Text>
                    </Pressable>
                  ))}
              </View>
            );
          })}
        </>
      )}
    </View>
  );
}

// ---------- Add-launcher form ----------

type AddFormProps = {
  visible: boolean;
  onClose: () => void;
  onSubmit: (label: string, cmd: string[]) => Promise<void>;
};

function AddLauncherForm({ visible, onClose, onSubmit }: AddFormProps) {
  const t = useTheme();
  const styles = useThemedStyles(makeStyles);
  const [label, setLabel] = useState('');
  const [program, setProgram] = useState('');
  const [argstr, setArgstr] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reset = useCallback(() => {
    setLabel('');
    setProgram('');
    setArgstr('');
    setError(null);
    setBusy(false);
  }, []);

  const close = useCallback(() => {
    reset();
    onClose();
  }, [reset, onClose]);

  const submit = useCallback(async () => {
    const trimmedLabel = label.trim();
    // argv[0] is the program VERBATIM (spaces in a path are fine); only the
    // optional arguments are tokenized. This is the fix for spaced Windows
    // paths that the old whitespace split mangled.
    const argv = buildLauncherArgv(program, argstr);
    if (!trimmedLabel) {
      setError('Enter a label.');
      return;
    }
    if (argv.length === 0) {
      setError('Enter the program to run.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onSubmit(trimmedLabel, argv);
      reset();
      onClose();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }, [label, program, argstr, onSubmit, reset, onClose]);

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={close}>
      <Pressable style={styles.backdrop} onPress={close}>
        <Pressable style={styles.formCard} onPress={() => {}}>
          <Text style={styles.formTitle}>Add custom launcher</Text>

          <Text style={styles.formLabel}>Label</Text>
          <TextInput
            value={label}
            onChangeText={setLabel}
            placeholder="e.g. Kodi"
            placeholderTextColor={t.textFaint}
            style={styles.input}
            autoCapitalize="none"
            autoCorrect={false}
          />

          <Text style={styles.formLabel}>Program</Text>
          <TextInput
            value={program}
            onChangeText={setProgram}
            placeholder={'e.g. C:\\Program Files\\Kodi\\kodi.exe'}
            placeholderTextColor={t.textFaint}
            style={styles.input}
            autoCapitalize="none"
            autoCorrect={false}
          />
          <Text style={styles.formHint}>Just the program — its path or name. Everything after it goes in Arguments. Spaces in a path are fine.</Text>

          <Text style={styles.formLabel}>Arguments (optional)</Text>
          <TextInput
            value={argstr}
            onChangeText={setArgstr}
            placeholder="e.g. --fullscreen"
            placeholderTextColor={t.textFaint}
            style={styles.input}
            autoCapitalize="none"
            autoCorrect={false}
          />
          <Text style={styles.formHint}>Space-separated. Wrap a value in "quotes" if it has a space.</Text>

          {error && <Text style={styles.formError}>{error}</Text>}

          <View style={styles.formButtons}>
            <Pressable
              onPress={close}
              style={({ pressed }) => [styles.formBtn, pressed && styles.pressed]}>
              <Text style={styles.formBtnText}>Cancel</Text>
            </Pressable>
            <Pressable
              onPress={submit}
              disabled={busy}
              style={({ pressed }) => [
                styles.formBtn,
                styles.formBtnPrimary,
                (pressed || busy) && styles.pressed,
              ]}>
              {busy ? (
                <ActivityIndicator color={t.bg} size="small" />
              ) : (
                <Text style={[styles.formBtnText, styles.formBtnTextPrimary]}>Add</Text>
              )}
            </Pressable>
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

// ---------- Screen ----------

export default function LaunchTab() {
  useLockOrientation('portrait');
  return (
    <TabScreen>
      <Gated>
        <LaunchScreen />
      </Gated>
    </TabScreen>
  );
}

/** Toast lives ~1.5s. */
const TOAST_MS = 1500;

function LaunchScreen() {
  const t = useTheme();
  const styles = useThemedStyles(makeStyles);
  const confirm = useConfirm();
  const { settings, ready } = useSettings();
  const { activeBox } = useBoxes();
  const { width, fontScale } = useWindowDimensions();
  const [section, setSection] = useState<'games' | 'watch'>('games');
  // TWO gates, and the order matters. The box cap says the machine CAN do it;
  // the preference says the owner WANTS it offered. A gaming-only box may have
  // Chrome and still never want streaming on the Launch tab, and turning the
  // pref on can never conjure the segment onto a box with no player.
  const watchEnabled = usePref('watchEnabled');
  // Watch shows when the box has the web Player (cap `player`) OR native media
  // apps to launch (cap `medialaunch`, agent >= 2.9.110) — the two are
  // independent, so a box with Kodi but no Couchside Player tile still gets the
  // segment. Both ride the same watchEnabled opt-in.
  const showWatch =
    (activeBox?.caps?.player === true || activeBox?.caps?.medialaunch === true) && watchEnabled;
  // DERIVED, not stored. If the pref is switched off (or the box is swapped for
  // one with no player) while WATCH is showing, the segment row disappears —
  // and a stored 'watch' would strand the user on a panel with no way back.
  // Falling back at render time cannot get out of sync with the gate.
  const activeSection = showWatch ? section : 'games';
  const [addOpen, setAddOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  // Bumped on pull-to-refresh so tiles retry any cover that failed to load.
  const [retryKey, setRetryKey] = useState(0);

  // No host yet (fresh install): don't poll, and show the pairing hint instead
  // of a red "Box unreachable" banner retrying every 2s against http://:8787.
  const configured = settings.host.trim().length > 0;

  const boxKey = titleScope(activeBox?.id, hostKey(settings));
  const list = usePoll<{ launchers: Launcher[]; create_enabled?: boolean }>(
    () => api.launchers(settings),
    30000,
    ready && configured,
    boxKey,
  );

  const allLaunchers = useMemo(() => validLaunchers(list.data?.launchers), [list.data?.launchers]);
  useEffect(() => {
    if (activeBox?.id && list.dataKey === boxKey) {
      rememberTitles(boxKey, allLaunchers);
    }
  }, [activeBox?.id, allLaunchers, list.dataKey, boxKey]);

  // Does the box let the phone CREATE launchers? Only an explicit false hides
  // the Add affordance: an older agent omits create_enabled (undefined), and
  // hiding Add on those would wrongly strip a working feature. When it IS off,
  // tapping Add explains how to turn it on instead of opening a form that 403s.
  const createDisabled = list.data?.create_enabled === false;
  const openAdd = useCallback(() => {
    if (createDisabled) {
      // Name the platform's REAL enable step. The version is learned onto the
      // box by useCapsSync (agent_version), so no status poll here. Unknown
      // (never learned / older agent) stays generic and names both, never
      // guessing Windows. Linux has the one-line CLI; Windows edits the config.
      const v = settings.version;
      const step =
        v === undefined
          ? 'On the box, turn it on: run  couchside allow-launchers on  (Linux/SteamOS), or set "allow_app_launchers": true in the Couchside config and restart (Windows).'
          : isWindowsAgent(v)
            ? 'On the box, set "allow_app_launchers": true in %ProgramData%\\Couchside\\config.json, then restart the agent (tray icon → Restart).'
            : 'On the box, run  couchside allow-launchers on  (it restarts itself).';
      Alert.alert(
        'Adding apps is off on this box',
        step + ' Then pull down to refresh. Steam, Epic and GOG games still appear automatically.',
      );
      return;
    }
    hapticLight();
    setAddOpen(true);
  }, [createDisabled, settings.version]);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), TOAST_MS);
  }, []);

  // ---- Steam downloads ----
  // The POLL AND THE "finished" ANNOUNCEMENT LIVE IN hooks/useDownloadWatch.ts,
  // mounted once in the tabs layout. They used to live here, which meant they
  // only ran while this tab was mounted — and tabs mount lazily on first focus,
  // so someone who stayed on Console never got told a download had finished.
  // This screen just reads the result.
  const { downloads, changeTick } = useDownloads();
  const dlByAppid = useMemo(() => new Map(downloads.map((d) => [d.appid, d])), [downloads]);

  // ---- Steam Remote Play "Stream from PC" (probe-and-appear; 404 -> null) ----
  const sl = usePoll<SteamLink | null>(
    () => api.steamlink(settings), 30000, ready && configured, boxKey);
  const steamlink = sl.data;

  // Something left the download list — finished OR cancelled. Both change what
  // is installed, so pull the library again either way.
  useEffect(() => {
    if (changeTick > 0) list.refresh();
    // list.refresh is stable; keying on the tick only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [changeTick]);

  // Two columns with padding; each tile ~ half the content width.
  const COLS = 2;
  const H_PAD = 14;
  const GAP = 12;
  const tileWidth = Math.floor((width - H_PAD * 2 - GAP * (COLS - 1)) / COLS);

  const launch = useCallback(
    async (l: Launcher) => {
      hapticMedium();
      try {
        const res = await api.launch(settings, l.id);
        if (res.ok) {
          hapticSuccess();
          showToast(`Launching ${l.label}…`);
        } else {
          hapticError();
          showToast(res.error ? `Failed: ${res.error}` : `Failed to launch ${l.label}`);
        }
      } catch (e: unknown) {
        hapticError();
        showToast(e instanceof Error ? e.message : 'Launch failed');
      }
    },
    [settings, showToast],
  );

  const streamLaunch = useCallback(
    async (appid: number, label: string) => {
      hapticMedium();
      try {
        // Launch reuses the launcher route; the agent's stream:<appid> id fires
        // steam://rungameid, which Steam turns into a Remote Play stream when
        // the game isn't installed locally but an online host offers it.
        const res = await api.launch(settings, `stream:${appid}`);
        if (res.ok) {
          hapticSuccess();
          showToast(`Streaming ${label}…`);
        } else {
          hapticError();
          showToast(res.error ? `Failed: ${res.error}` : `Failed to stream ${label}`);
        }
      } catch (e: unknown) {
        hapticError();
        showToast(e instanceof Error ? e.message : 'Stream failed');
      }
    },
    [settings, showToast],
  );

  const uninstallPending = useRef(false);
  const currentUninstallBox = useRef(boxKey);
  currentUninstallBox.current = boxKey;
  const uninstall = async (l: Launcher) => {
    if (uninstallPending.current || l.uninstall !== 'steam') return;
    uninstallPending.current = true;
    try {
      const accepted = await confirm({ title: `Uninstall ${l.label}?`,
        message: `Open Steam's uninstall flow on ${activeBox?.name ?? 'this box'}? Steam may ask for confirmation on that PC. Save files and mods depend on the game; back up anything you need. Couchside will refresh the library, but opening Steam does not mean removal is complete.`,
        confirmText: 'Open uninstall in Steam', destructive: true });
      if (!accepted || currentUninstallBox.current !== boxKey) return;
      await api.steamUninstall(settings, l.id);
      showToast('Uninstall requested. Check Steam on the PC; refresh the library after confirming.');
      list.refresh();
    } catch { showToast('Could not open uninstall. Refresh the library and check that Steam is ready and the game is closed.'); }
    finally { uninstallPending.current = false; }
  };

  const remove = useCallback(
    async (l: Launcher) => {
      const ok = await confirm({
        title: 'Delete launcher',
        message: `Delete "${l.label}"?`,
        confirmText: 'Delete',
        destructive: true,
      });
      if (!ok) return;
      try {
        await api.deleteLauncher(settings, l.id);
        hapticSuccess();
        list.refresh();
      } catch (e: unknown) {
        hapticError();
        showToast(e instanceof Error ? e.message : 'Delete failed');
      }
    },
    [settings, list, showToast, confirm],
  );

  const add = useCallback(
    async (label: string, cmd: string[]) => {
      await api.addLauncher(settings, { label, cmd });
      hapticSuccess();
      list.refresh();
    },
    [settings, list],
  );

  const onRefresh = useCallback(() => {
    setRefreshing(true);
    setRetryKey((k) => k + 1); // let previously-failed covers try again
    list.refresh();
    // usePoll.refresh() re-runs on the next focus tick; drop the spinner soon.
    setTimeout(() => setRefreshing(false), 600);
  }, [list]);

  // Filter by name. With 70+ games the grid is a long scroll and finding one by
  // eye is the slowest thing on this screen. Case- and space-insensitive so
  // "deadcells" finds "Dead Cells", which is how people actually type on a
  // phone. Client-side on a list the app already has -- no round trip, and it
  // stays responsive on a box that is busy installing something.
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<FilterState>(EMPTY_FILTER);
  const [filterOpen, setFilterOpen] = useState(false);
  // Tapping a tile no longer launches. Launching takes over the television, and
  // on a grid you scroll with a thumb a stray tap started a game on a TV in
  // another room. Tap confirms; long-press opens the same sheet with detail.
  const [sheetFor, setSheetFor] = useState<Launcher | null>(null);
  // Search first (the screen owns it and its matching ignores whitespace), then
  // the sheet's dimensions on top. The sheet is handed THIS list, so its live
  // count reflects the active query too and cannot promise more than the grid
  // will show.
  const searched = useMemo(() => {
    const q = query.trim().toLowerCase().replace(/\s+/g, '');
    if (!q) return allLaunchers;
    return allLaunchers.filter((l) => l.label.toLowerCase().replace(/\s+/g, '').includes(q));
  }, [allLaunchers, query]);
  // Ratings are fetched for everything the SEARCH leaves, not for what the
  // filter leaves — otherwise turning on a compatibility filter would stop the
  // app fetching the very data that filter needs, and the list would never
  // settle. searched -> compat -> launchers, no cycle.
  const compatOn = usePref('compatLookups');
  const compatIds = useMemo(
    () => searched.map((l) => l.appid).filter((a): a is number => a != null),
    [searched],
  );
  const compat = useCompat(compatIds, compatOn);
  const marks = useLibraryMarks();

  // The bookmark set is part of the predicate, so the grid and the filter
  // sheet's count are computed from the same inputs and cannot disagree.
  const launchers = useMemo(
    () => applyFilter(searched, filter, Math.floor(Date.now() / 1000), compat, marks.bookmarks),
    [searched, filter, compat, marks.bookmarks],
  );

  const rows = useMemo(() => {
    const out: Launcher[][] = [];
    for (let i = 0; i < launchers.length; i += COLS) {
      out.push(launchers.slice(i, i + COLS));
    }
    return out;
  }, [launchers]);

  // Let the feature tour scroll the grid into view before spotlighting it: with
  // downloads, Remote Play and the search row stacked above it, the first tile
  // can start below the fold, and a spotlight cut over an off-screen element is
  // a hole around nothing.
  const scrollRef = useRef<ScrollView>(null);
  const scrollY = useRef(0);
  useEffect(
    () =>
      registerScroller('launch', (dy) => {
        scrollRef.current?.scrollTo({ y: Math.max(0, scrollY.current + dy), animated: true });
      }),
    [],
  );

  // --- Launch aux-card layout: hold-to-edit reorder + hide (persisted) ------
  // The cards above the grid (installable, playlog, downloads, stream-from-PC)
  // are movable/hideable, same store/pattern as the Console. Now Playing stays
  // pinned above (urgent-by-design) and the grid is the primary content. This
  // hide gesture replaced the old "Hide the downloads card" / "Hide this
  // section" Prefs toggles.
  const launchLayout = useLaunchLayout();
  const [editingCards, setEditingCards] = useState(false);
  const [cardPresent, setCardPresent] = useState<Record<string, boolean>>({});
  const LAUNCH_CARD_ORDER = ['installable', 'playlog', 'downloads', 'streamfrompc'];
  const launchOrder = effectiveOrder(launchLayout.order, LAUNCH_CARD_ORDER);
  const launchHidden = new Set(launchLayout.hidden);
  const setCardPres = (id: string, pres: boolean) =>
    setCardPresent((prev) => (prev[id] === pres ? prev : { ...prev, [id]: pres }));
  const visibleLaunch = launchOrder.filter((id) => cardPresent[id] && !launchHidden.has(id));
  const moveLaunchCard = (id: string, dir: -1 | 1) =>
    setLaunchLayout({ order: moveSection(launchOrder, visibleLaunch, id, dir), hidden: launchLayout.hidden });
  const toggleHideLaunch = (id: string) => {
    const h = new Set(launchLayout.hidden);
    if (h.has(id)) h.delete(id); else h.add(id);
    setLaunchLayout({ order: launchOrder, hidden: [...h] });
  };
  const launchCardNodes: Record<string, React.ReactNode> = {
    installable: <InstallableSection />,
    playlog: <PlaylogCard />,
    downloads: <DownloadsSection downloads={downloads} />,
    streamfrompc:
      steamlink?.available && Array.isArray(steamlink.hosts)
        ? <SteamLinkSection data={steamlink} onStream={streamLaunch} />
        : null,
  };
  const renderLaunchCards = () =>
    launchOrder.map((id) => {
      const node = launchCardNodes[id];
      if (node == null) return null;
      return (
        <EditableSection
          key={id}
          editing={editingCards}
          hidden={launchHidden.has(id)}
          isFirst={visibleLaunch[0] === id}
          isLast={visibleLaunch[visibleLaunch.length - 1] === id}
          onEnterEdit={() => setEditingCards(true)}
          onPresent={(pres) => setCardPres(id, pres)}
          onUp={() => moveLaunchCard(id, -1)}
          onDown={() => moveLaunchCard(id, 1)}
          onToggleHide={() => toggleHideLaunch(id)}
          inertWhileEditing>
          {node}
        </EditableSection>
      );
    });

  return (
    <View style={styles.screen}>
      <View style={styles.header}>
        <Text style={styles.title}>Launch</Text>
        {/* Nothing to add a launcher to until a box is paired. */}
        {configured && (
          <Pressable
            onPress={openAdd}
            style={({ pressed }) => [
              styles.addBtn,
              createDisabled && styles.addBtnMuted,
              pressed && styles.pressed,
            ]}>
            <Ionicons name="add" size={18} color={createDisabled ? t.textFaint : t.blue} />
            <Text style={[styles.addBtnText, createDisabled && styles.addBtnTextMuted]}>Add</Text>
          </Pressable>
        )}
        {/* CUSTOMIZE: same hold-to-edit entry as the Console (games section only,
            and the only way back in once every aux card is hidden). */}
        {configured && activeSection === 'games' && !editingCards && (
          <Pressable
            onPress={() => { hapticSelection(); setEditingCards(true); }}
            accessibilityRole="button"
            accessibilityLabel="Reorder or hide cards"
            hitSlop={8}
            style={({ pressed }) => [styles.customizeBtn, pressed && styles.pressed]}>
            <Ionicons name="options-outline" size={18} color={t.textDim} />
          </Pressable>
        )}
      </View>

      {/* GAMES | WATCH. Only offered when the box actually has the player, and
          on `=== true` rather than `!== false`: undefined means an agent with no
          player routes at all, so the segment would lead to a dead panel. */}
      {showWatch && (
        <View style={styles.segRow}>
          {(['games', 'watch'] as const).map((key) => (
            <Pressable
              key={key}
              onPress={() => {
                if (activeSection !== key) hapticSelection();
                setSection(key);
              }}
              testID={`launch-seg-${key}`}
              style={({ pressed }) => [
                styles.seg,
                activeSection === key && styles.segOn,
                pressed && styles.pressed,
              ]}>
              <Text style={[styles.segText, activeSection === key && styles.segTextOn]}>
                {key === 'games' ? 'GAMES' : 'WATCH'}
              </Text>
            </Pressable>
          ))}
        </View>
      )}

      {activeSection === 'watch' && <WatchPanel />}

      {activeSection === 'games' && (
      <ScrollView
        ref={scrollRef}
        onScroll={(e) => {
          scrollY.current = e.nativeEvent.contentOffset.y;
        }}
        scrollEventThrottle={16}
        style={styles.list}
        contentContainerStyle={{ paddingHorizontal: H_PAD, paddingBottom: 24 }}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor={t.textDim}
          />
        }>
        {/* What's playing, ABOVE downloads: if a game is running it is the most
            urgent thing on this screen, and the reason you opened the tab was
            probably to do something about it. Also stays on the Console tab --
            seeing what is running belongs in both places. */}
        <NowPlayingCard />

        {/* Aux cards (installable, playlog, downloads, stream-from-PC) — movable
            and hideable via hold-to-edit (Customize in the header, Done bar
            below), same pattern as the Console. Each is inert while editing so a
            tap lands on the reorder/hide strip. Now Playing above stays pinned.
            Each self-gates internally (probe-and-appear), so an absent card
            renders null and shows no reorder/hide controls. */}
        {renderLaunchCards()}

        {/* Fresh install: nothing paired yet, so nothing is "unreachable". */}
        {!configured && (
          <View style={styles.emptyCard}>
            <Ionicons name="rocket" size={40} color={t.textFaint} />
            <Text style={styles.emptyTitle}>No box configured</Text>
            <Text style={styles.emptyText}>
              Open the Setup tab to pair with the Couchside service on your media center,
              Steam machine, or PC — then add your TV for one remote that drives both.
            </Text>
          </View>
        )}

        {/* Error (no data yet) */}
        {configured && list.error != null && !list.data && (
          <View style={styles.errBox}>
            <Text style={styles.errText}>{list.error.message}</Text>
            <Pressable
              style={({ pressed }) => [styles.retryBtn, pressed && styles.pressed]}
              onPress={list.refresh}>
              <Text style={styles.retryText}>RETRY</Text>
            </Pressable>
          </View>
        )}

        {/* Loading */}
        {configured && !list.data && list.error == null && (
          <View style={styles.center}>
            <ActivityIndicator color={t.textDim} />
            <Text style={styles.dim}>loading launchers…</Text>
          </View>
        )}

        {/* Empty state */}
        {list.data && launchers.length === 0 && (
          <View style={styles.emptyCard}>
            <Ionicons name="rocket" size={40} color={t.textFaint} />
            <Text style={styles.emptyTitle}>No launchers yet</Text>
            <Text style={styles.emptyText}>
              Steam games are discovered automatically once you install them on the box. You can
              also add a custom launcher for anything else.
            </Text>
            <Pressable
              onPress={openAdd}
              style={({ pressed }) => [styles.emptyAddBtn, pressed && styles.pressed]}>
              <Ionicons name="add" size={18} color={t.bg} />
              <Text style={styles.emptyAddText}>Add a launcher</Text>
            </Pressable>
          </View>
        )}

        {/* Filter. Only once there is enough to be worth filtering -- a search
            box above four tiles is clutter, above seventy it is the fastest
            control on the screen. Counts the UNFILTERED list so it does not
            vanish as soon as a query narrows things down. */}
        {allLaunchers.length >= 8 && (
          <View style={styles.searchWrap}>
            <Ionicons name="search" size={15} color={t.textDim} />
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder={`Search ${allLaunchers.length} games`}
              placeholderTextColor={t.textFaint}
              style={styles.searchInput}
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="search"
              clearButtonMode="never"
            />
            {query.length > 0 && (
              <Pressable
                onPress={() => setQuery('')}
                hitSlop={10}
                accessibilityLabel="Clear search">
                <Ionicons name="close-circle" size={17} color={t.textDim} />
              </Pressable>
            )}
            {/* Pick one at random from WHAT IS CURRENTLY SHOWING, so it honours
                the filter — "something short I have never played" is the point.
                It opens the same confirm sheet, so a random pick still cannot
                start a game by surprise. */}
            {launchers.length > 1 ? (
              // TourAnchor WRAPS rather than replaces here: the Pressable is
              // already the only box, and a wrapper sized to its content is
              // invisible to the row's gap/centre layout.
              <TourAnchor id="launch.shuffle" hitSlop={8}>
                <Pressable
                  onPress={() => {
                    hapticMedium();
                    const pick = pickRandom(launchers);
                    if (pick) setSheetFor(pick);
                  }}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel="Pick a game for me"
                  style={({ pressed }) => [pressed && { opacity: 0.6 }]}>
                  <Ionicons name="shuffle" size={18} color={t.textDim} />
                </Pressable>
              </TourAnchor>
            ) : null}
            <TourAnchor id="launch.filter" hitSlop={8}>
              <Pressable
                onPress={() => {
                  hapticLight();
                  setFilterOpen(true);
                }}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel="Filter library"
                style={({ pressed }) => [pressed && { opacity: 0.6 }]}>
                <Ionicons
                  name="options-outline"
                  size={18}
                  color={isFiltering(filter) ? t.blue : t.textDim}
                />
              </Pressable>
            </TourAnchor>
          </View>
        )}

        {/* Nothing matched. Say so rather than showing an empty screen that
            reads as "the box has no games". */}
        <GameSheet
          launcher={sheetFor}
          coverSource={
            sheetFor?.appid != null
              ? api.steamCoverSource(settings, sheetFor.appid)
              : undefined
          }
          onPlay={() => {
            const l = sheetFor;
            setSheetFor(null);
            if (l) launch(l);
          }}
          onUninstall={sheetFor?.uninstall ? () => {
            const l = sheetFor; setSheetFor(null); if (l) void uninstall(l);
          } : undefined}
          onClose={() => setSheetFor(null)}
        />

        <LibraryFilterSheet
          visible={filterOpen}
          games={searched}
          value={filter}
          compat={compat}
          compatOn={compatOn}
          onChange={setFilter}
          onClose={() => setFilterOpen(false)}
        />

        {launchers.length === 0 && (query.trim().length > 0 || isFiltering(filter)) && (
          <Text style={styles.noMatch}>
            {query.trim().length > 0
              ? `No game matches “${query.trim()}”${isFiltering(filter) ? ' with these filters' : ''}.`
              : 'No game matches these filters.'}
          </Text>
        )}

        {/* Grid. The rows are a bare .map with nothing around them, so the
            anchor supplies the one box the tour can measure — an unstyled
            column child, which leaves each row's own layout untouched. */}
        <TourAnchor id="launch.grid">
          {rows.map((row, ri) => (
            <View key={ri} style={[styles.row, { gap: GAP, marginBottom: GAP }]}>
              {row.map((l) => (
                <LauncherTile
                  key={l.id}
                  launcher={l}
                  width={tileWidth}
                  largeType={fontScale > 1}
                  coverSource={
                    l.kind === 'steam' && l.appid != null
                      ? api.steamCoverSource(settings, l.appid)
                      : undefined
                  }
                  retryKey={retryKey}
                  onLaunch={() => setSheetFor(l)}
                  bookmarked={marks.isBookmarked(bookmarkKey(l))}
                  onToggleBookmark={() => {
                    const k = bookmarkKey(l);
                    if (k) toggleBookmarked(k);
                  }}
                  compat={l.appid != null ? compat[l.appid] : undefined}
                  onDelete={l.kind === 'custom' ? () => remove(l) : undefined}
                  download={l.appid != null ? dlByAppid.get(l.appid) : undefined}
                />
              ))}
              {/* Pad an odd final row so the single tile stays left-aligned. */}
              {row.length < COLS && <View style={{ width: tileWidth }} />}
            </View>
          ))}
        </TourAnchor>
      </ScrollView>
      )}

      {/* Toast */}
      {toast && (
        <ToastSurface key={toast} style={styles.toast} pointerEvents="none">
          <Text style={styles.toastText}>{toast}</Text>
        </ToastSurface>
      )}

      <AddLauncherForm visible={addOpen} onClose={() => setAddOpen(false)} onSubmit={add} />
      {/* Edit-layout bar: hold any aux card (or tap Customize) to enter, then
          reorder / hide, Done. Matches the Console tab. */}
      {editingCards && (
        <View style={styles.editBar}>
          <Text style={styles.editHint}>Reorder or hide cards</Text>
          <Pressable
            onPress={() => setEditingCards(false)}
            accessibilityRole="button"
            accessibilityLabel="Done editing layout"
            style={({ pressed }) => [styles.doneBtn, pressed && styles.pressed]}>
            <Text style={styles.doneText}>Done</Text>
          </Pressable>
        </View>
      )}
    </View>
  );
}

const makeStyles = (t: Palette) => StyleSheet.create({
  screen: { flex: 1, backgroundColor: t.bg },
  customizeBtn: { marginLeft: 10, padding: 6, borderRadius: 8 },
  editBar: {
    position: 'absolute', left: 0, right: 0, bottom: 0,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 16, paddingTop: 12, paddingBottom: 28,
    backgroundColor: t.card, borderTopColor: t.cardBorder, borderTopWidth: 1,
  },
  editHint: { flexShrink: 1, color: t.textDim, fontSize: 13 },
  doneBtn: { backgroundColor: t.blue, borderRadius: 999, paddingVertical: 8, paddingHorizontal: 22 },
  doneText: { color: t.onAccent, fontWeight: '700', fontSize: 14 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingTop: 12,
    paddingBottom: 10,
  },
  title: { color: t.text, fontSize: 26, fontWeight: '700', fontFamily: mono, flex: 1 },
  addBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: t.card,
    borderColor: t.cardBorder,
    borderWidth: 1,
    borderRadius: 999,
    paddingVertical: 7,
    paddingHorizontal: 14,
  },
  addBtnText: { color: t.blue, fontSize: 14, fontWeight: '700', fontFamily: mono },
  addBtnMuted: { opacity: 0.6 },
  addBtnTextMuted: { color: t.textFaint },

  list: { flex: 1 },
  row: { flexDirection: 'row' },

  // Downloads section
  dlCard: {
    backgroundColor: t.card,
    borderColor: t.cardBorder,
    borderWidth: 1,
    borderRadius: 14,
    padding: 14,
    marginBottom: 14,
    gap: 12,
  },
  dlHeader: { flexWrap: 'wrap', flexDirection: 'row', alignItems: 'center', gap: 6 },
  searchWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: t.card,
    borderColor: t.cardBorder,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    marginBottom: 12,
  },
  searchInput: { flex: 1, color: t.text, fontSize: 15, padding: 0 },
  noMatch: { color: t.textDim, fontSize: 13, textAlign: 'center', marginBottom: 14 },
  streamHeaderRight: { marginLeft: 'auto', flexDirection: 'row', alignItems: 'center', gap: 6 },
  streamCount: { color: t.textDim, fontSize: 12, fontFamily: mono },
  dlHeaderGap: {
    marginTop: 4,
    borderTopColor: t.cardBorder,
    borderTopWidth: 1,
    paddingTop: 12,
  },
  dlOpenBtn: { marginLeft: 'auto', paddingVertical: 2, paddingHorizontal: 4 },
  dlOpenText: { color: t.blue, fontSize: 10, fontWeight: '700', fontFamily: mono, letterSpacing: 0.5 },
  dlHeaderText: {
    color: t.textDim,
    fontSize: 11,
    fontWeight: '700',
    fontFamily: mono,
    letterSpacing: 1,
  },
  // Queued (pending, not-moving) update rows: compact + dimmed.
  qRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 19 },
  qName: { color: t.textDim, fontSize: 13, flex: 1, fontFamily: mono },
  qSize: { color: t.textFaint, fontSize: 11, fontFamily: mono },
  // Steam Remote Play "Stream from PC"
  slHint: { color: t.textFaint, fontSize: 12, lineHeight: 17, marginTop: -4 },
  slHostHeader: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6 },
  slHostBody: { flex: 1 },
  slHostName: { color: t.text, fontSize: 14, fontWeight: '700', fontFamily: mono },
  slHostCount: { color: t.textDim, fontSize: 12, fontFamily: mono },
  slHostReason: { color: t.textFaint, fontSize: 11, fontFamily: mono, marginTop: 2 },
  // Offline hosts are demoted a step, like QueuedRow — no opacity wrapper, so
  // the row still reads as tappable (it is: the check is advisory only).
  slDimText: { color: t.textDim },
  slFaintText: { color: t.textFaint },
  compatBadge: {
    position: 'absolute',
    top: 6,
    left: 6,
    zIndex: 2,
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 999,
    backgroundColor: '#000000cc',
  },
  compatBadgeText: { color: '#e8eef7', fontSize: 10, fontWeight: '800', fontFamily: mono },
  slArtSlot: {
    width: 30,
    height: 45,
    borderRadius: 4,
    overflow: 'hidden',
    backgroundColor: t.inset,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // Steam library capsules are 2:3 (600x900); the slot matches so art is never
  // letterboxed or cropped through the middle of the title.
  slArt: { width: '100%', height: '100%' },
  slArtDim: { opacity: 0.45 },
  slGameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 9,
    paddingLeft: 20,
    borderTopColor: t.cardBorder,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  slGameName: { color: t.text, fontSize: 14, fontFamily: mono, flex: 1 },

  dlRow: { gap: 6 },
  dlTop: { flexDirection: 'row', alignItems: 'center' },
  dlName: { color: t.text, fontSize: 14, fontWeight: '600', flex: 1, fontFamily: mono },
  dlPct: { color: t.text, fontSize: 13, fontWeight: '700', fontFamily: mono, marginLeft: 8 },
  dlTrack: {
    height: 6,
    borderRadius: 3,
    backgroundColor: t.cardBorder,
    overflow: 'hidden',
  },
  dlFill: { height: '100%', borderRadius: 3 },
  dlMeta: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  dlState: { color: t.blue, fontSize: 10, fontWeight: '700', fontFamily: mono, letterSpacing: 0.8 },
  dlBytes: { color: t.textDim, fontSize: 11, fontFamily: mono },

  // Per-tile download pill
  tilePill: {
    position: 'absolute',
    top: 6,
    left: 6,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    backgroundColor: 'rgba(0,0,0,0.72)',
    borderRadius: 999,
    paddingVertical: 3,
    paddingHorizontal: 7,
  },
  tilePillText: { color: t.text, fontSize: 11, fontWeight: '700', fontFamily: mono },
  tilePillQueued: { backgroundColor: 'rgba(0,0,0,0.55)' },

  tile: {
    borderRadius: 14,
    overflow: 'hidden',
    backgroundColor: t.card,
    borderColor: t.cardBorder,
    borderWidth: 1,
  },
  tilePressed: { opacity: 0.75, borderColor: t.blue },
  // The corner mark on a bookmarked tile. zIndex so it sits above the cover art.
  bookmarkMark: {
    position: 'absolute',
    top: 6,
    right: 6,
    zIndex: 2,
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: t.green,
  },
  tileFallback: {
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 12,
    gap: 10,
  },
  tileFallbackLabel: {
    color: t.text,
    fontSize: 14,
    fontWeight: '700',
    textAlign: 'center',
    fontFamily: mono,
  },
  // Header-art layout: banner at its true 460x215 aspect across the top, title
  // in the space below. Deliberately NOT flex:1 on the image -- stretching a
  // banner to fill a 2:3 tile is the distortion this whole branch exists to
  // avoid.
  tileHeaderWrap: {
    flexGrow: 1,
    backgroundColor: t.card,
  },
  tileHeaderArt: {
    width: '100%',
    aspectRatio: 460 / 215,
  },
  tileHeaderLabelWrap: {
    flexGrow: 1,
    justifyContent: 'center',
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  tileHeaderLabel: {
    color: t.text,
    fontSize: 13,
    fontWeight: '700',
    textAlign: 'center',
    fontFamily: mono,
  },
  tileDelete: {
    position: 'absolute',
    top: 6,
    right: 6,
    backgroundColor: 'rgba(11,18,32,0.85)',
    borderRadius: 999,
    padding: 6,
  },

  center: { alignItems: 'center', justifyContent: 'center', paddingVertical: 48, gap: 12 },
  dim: { color: t.textDim, fontSize: 13 },

  errBox: {
    backgroundColor: t.redDeep,
    borderColor: t.red,
    borderWidth: 1,
    borderRadius: 12,
    padding: 14,
    alignItems: 'center',
    marginTop: 12,
  },
  errText: { color: t.onRedDeep, fontSize: 13, marginBottom: 8, textAlign: 'center' },
  retryBtn: {
    backgroundColor: t.red,
    paddingVertical: 10,
    paddingHorizontal: 28,
    borderRadius: 8,
  },
  retryText: { color: t.onRed, fontWeight: '800', fontSize: 13, letterSpacing: 1 },

  emptyCard: {
    backgroundColor: t.card,
    borderColor: t.cardBorder,
    borderWidth: 1,
    borderRadius: 14,
    padding: 24,
    marginTop: 24,
    alignItems: 'center',
    gap: 12,
  },
  emptyTitle: { color: t.text, fontSize: 18, fontWeight: '700' },
  emptyText: { color: t.textDim, fontSize: 13, lineHeight: 19, textAlign: 'center' },
  emptyAddBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: t.blue,
    borderRadius: 999,
    paddingVertical: 10,
    paddingHorizontal: 20,
    marginTop: 4,
  },
  emptyAddText: { color: t.bg, fontSize: 14, fontWeight: '800' },

  pressed: { opacity: 0.7 },
  segRow: {
    flexDirection: 'row',
    gap: 8,
    paddingHorizontal: 14, // matches H_PAD, which is component-local
    paddingBottom: 10,
  },
  seg: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 9,
    borderRadius: 9,
    backgroundColor: t.inset,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: t.cardBorder,
  },
  segOn: { backgroundColor: t.card, borderColor: t.accent },
  segText: { color: t.textDim, fontSize: 12, fontWeight: '700', letterSpacing: 1 },
  segTextOn: { color: t.text },

  toast: {
    position: 'absolute',
    bottom: 20,
    left: 24,
    right: 24,
    backgroundColor: t.inset,
    borderColor: t.cardBorder,
    borderWidth: 1,
    borderRadius: 12,
    paddingVertical: 12,
    paddingHorizontal: 16,
    alignItems: 'center',
    shadowColor: '#000',
    shadowOpacity: 0.4,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 8 },
    elevation: 8,
  },
  toastText: { color: t.text, fontSize: 14, fontWeight: '600', fontFamily: mono },

  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'center',
    paddingHorizontal: 24,
  },
  formCard: {
    backgroundColor: t.card,
    borderColor: t.cardBorder,
    borderWidth: 1,
    borderRadius: 16,
    padding: 20,
  },
  formTitle: { color: t.text, fontSize: 18, fontWeight: '700', marginBottom: 14 },
  formLabel: {
    color: t.textFaint,
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1,
    marginBottom: 6,
    marginTop: 8,
  },
  input: {
    backgroundColor: t.inset,
    borderColor: t.cardBorder,
    borderWidth: 1,
    borderRadius: 10,
    paddingVertical: 10,
    paddingHorizontal: 12,
    color: t.text,
    fontFamily: mono,
    fontSize: 14,
  },
  formHint: { color: t.textFaint, fontSize: 11, marginTop: 4 },
  formError: { color: t.red, fontSize: 13, marginTop: 10 },
  formButtons: { flexDirection: 'row', gap: 12, marginTop: 18 },
  formBtn: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 12,
    borderRadius: 10,
    backgroundColor: t.inset,
    borderColor: t.cardBorder,
    borderWidth: 1,
  },
  formBtnPrimary: { backgroundColor: t.blue, borderColor: t.blue },
  formBtnText: { color: t.text, fontSize: 14, fontWeight: '700' },
  formBtnTextPrimary: { color: t.bg, fontWeight: '800' },
});
