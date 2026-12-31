/**
 * Box-side agent update banner.
 *
 * PRIVACY: the check happens on the BOX (agent >= 2.9.5 /api/update/check) — the
 * box does the GitHub read; the app only reads the result over the LAN, so the
 * app itself never touches the internet. Shows what's new; the [Update] button
 * appears only when the box owner opted in on the box (`couchside allow-updates
 * on`), and even then the install is signature-verified by the box. 404 on older
 * agents -> the banner is hidden.
 */
import Ionicons from '@expo/vector-icons/Ionicons';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import { canStartUpdate, manualUpdateHint, updateHighlight, updateSummary } from '@/lib/agentUpdate';
import { isWindowsAgent } from '@/lib/setupPhase';
import { usePoll } from '@/hooks/usePoll';
import { api, hostKey, UpdateCheck } from '@/lib/api';
import { hapticLight } from '@/lib/haptics';
import { useSettings } from '@/lib/SettingsContext';
import { mono, useTheme, useThemedStyles } from '@/lib/theme';
import type { Palette } from '@/lib/theme';

const POLL_MS = 30 * 60 * 1000; // twice an hour; the box caches for ~6h anyway

/**
 * Pick the most recent line worth showing from the installer transcript.
 *
 * This is raw shell output, so most of it is noise a person on a couch cannot
 * act on — curl progress meters, blank lines, `+ set -x` traces. Showing the
 * literal last line would usually show garbage. install.sh marks its real steps
 * with "==>", so prefer those and fall back to the last plain line only when
 * there are none yet.
 */
function lastMeaningful(lines: string[]): string | null {
  const clean = lines
    .map((l) => l.replace(/\u001b\[[0-9;]*m/g, '').trim())
    .filter((l) => l.length > 0 && !/^\++\s/.test(l) && !/^\s*\d+\s+\d+/.test(l));
  const steps = clean.filter((l) => l.startsWith('==>'));
  const pick = steps.length ? steps[steps.length - 1] : clean[clean.length - 1];
  if (!pick) return null;
  const text = pick.replace(/^==>\s*/, '');
  // Long paths and URLs blow out a one-line status; keep it glanceable.
  return text.length > 68 ? text.slice(0, 67) + '…' : text;
}

export function AgentUpdateBanner() {
  const { boxKey } = useSettings();
  return <ComputerUpdates key={boxKey} />;
}

function ComputerUpdates() {
  const t = useTheme();
  const styles = useThemedStyles(makeStyles);
  const { width, fontScale } = useWindowDimensions();
  const stacked = width / fontScale < 350;
  const { settings } = useSettings();
  const configured = settings.host.trim().length > 0;
  const poll = usePoll<UpdateCheck | null>(
    () => api.updateCheck(settings),
    POLL_MS,
    configured,
    hostKey(settings),
  );
  const check = poll.data;
  const windows = isWindowsAgent(check?.installed);

  const [expanded, setExpanded] = useState(false);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);
  const [step, setStep] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const applyingRef = useRef(false);
  // A matching ping confirms the running service before the update check
  // catches up. Never offer the same version again during that interval.
  const [confirmed, setConfirmed] = useState<string | null>(null);
  useEffect(() => {
    if (confirmed && check?.installed === confirmed && check.latest && !check.error) {
      setConfirmed(null);
    }
  }, [check, confirmed]);
  // Manual "Check for updates": undefined = not checked yet, else the forced
  // result (which overrides the polled one so the row/banner reflect it).
  const [checking, setChecking] = useState(false);
  const [forced, setForced] = useState<UpdateCheck | null | undefined>(undefined);

  const checkNow = useCallback(async () => {
    setChecking(true);
    try {
      const r = await api.updateCheck(settings, { force: true });
      setForced(r);
      poll.refresh();
    } finally {
      setChecking(false);
    }
  }, [settings, poll]);

  const apply = useCallback(async () => {
    if (applyingRef.current || !check?.latest || !canStartUpdate(check)) return;
    applyingRef.current = true;
    setApplying(true);
    setMsg('Starting the update on your box…');
    try {
      const result = await api.applyUpdate(settings);
      if (result.started === false) {
        setMsg(manualUpdateHint(check));
        return;
      }
      setMsg(windows ? 'Check your PC for the Windows installer.' : 'Updating and restarting the Couchside service. This can take a minute.');
      const target = check.latest;
      let done = false;
      // Poll generously. A slow box (e.g. a SteamOS Steam Machine whose restart
      // runs a ~6s CEC probe + Steam log watchers) can take minutes to come back
      // up on the new version; a short window meant we gave up before it did and
      // showed "may still be finishing" on an update that actually succeeded.
      // ~6 min at 3s. This never reports FAILURE — only success or a soft
      // "still finishing" — and the version display self-corrects once it's up.
      for (let i = 0; i < 120 && !done; i++) {
        await new Promise((r) => setTimeout(r, 3000));
        // Show what the box is ACTUALLY doing. The installer writes a
        // transcript the app never read, so this used to be a canned message
        // for the whole minute. Best-effort: updateLog resolves [] while the
        // agent is restarting, and an empty result must not clear a line we
        // already showed.
        try {
          if (windows) {
            const result = await api.updateCheck(settings);
            if (result?.apply_state?.state === 'failed') {
              setMsg('Windows could not finish the update. ' + manualUpdateHint(result));
              return;
            }
          } else {
            const last = lastMeaningful(await api.updateLog(settings));
            if (last) setStep(last);
          }
        } catch {
          // ignore — the progress line is a nicety, never a blocker
        }
        try {
          const p = await api.ping(settings);
          if (p.version === target) {
            setConfirmed(target);
            setMsg(null);
            setStep(null);
            // The pre-install manual check mustn't mask the refreshed version.
            setForced(undefined);
            poll.refresh();
            done = true;
          }
        } catch {
          // box restarting — keep polling
        }
      }
      if (!done) setMsg('Update started — it may still be finishing. Check the version shortly.');
    } catch (e) {
      const detail = e instanceof Error ? e.message : String(e);
      setMsg(`Couldn't start the update (${detail}). ${manualUpdateHint(check)}`);
    } finally {
      setApplying(false);
      setStep(null);
      applyingRef.current = false;
    }
  }, [check, poll, settings, windows]);

  // A forced manual check overrides the polled result — used for the row's
  // status text. The banner below keys off `check` (kept current by the
  // poll.refresh() in checkNow, since a forced check also warms the box cache).
  const status = forced !== undefined ? forced : check;

  const awaitingRefresh = confirmed && !check?.disabled &&
    (!check?.latest || check.error || (check.available && check.latest === confirmed));

  // No update (or dismissed): a compact "Check for updates" row instead of the
  // full banner, so the manual check is always available and can report "up to
  // date" rather than the banner just vanishing.
  if (awaitingRefresh || !check?.available || (dismissed && dismissed === check.latest)) {
    if (!configured) return null;
    return (
      <View style={[styles.checkRow, stacked && { flexDirection: 'column', alignItems: 'flex-start' }]}>
        <Text style={[styles.checkStatus, !stacked && { flex: 1 }]}>
          {checking ? 'Checking…' : awaitingRefresh ? `Updated to service ${confirmed}` : updateSummary(status)}
        </Text>
        <Pressable
          onPress={() => {
            hapticLight();
            void checkNow();
          }}
          disabled={checking}
          hitSlop={8}
          style={styles.checkBtn}>
          <Ionicons name="refresh" size={14} color={t.blue} />
          <Text style={styles.checkBtnText}>Check for updates</Text>
        </Pressable>
      </View>
    );
  }

  const highlight = updateHighlight(check.notes);
  return (
    <View style={styles.card}>
      <View style={styles.header}>
        <Ionicons name="arrow-up-circle" size={18} color={t.blue} />
        <Text style={styles.title} numberOfLines={1}>
          Box update available{check.latest ? ` — ${check.latest}` : ''}
        </Text>
        {!applying && (
          <Pressable
            hitSlop={8}
            onPress={() => {
              hapticLight();
              setDismissed(check.latest);
            }}>
            <Ionicons name="close" size={16} color={t.textDim} />
          </Pressable>
        )}
      </View>

      <Text style={styles.sub}>
        installed {check.installed}
        {check.tag ? ` · ${check.tag}` : ''}
      </Text>

      {check.notes ? (
        <>
          <Pressable
            onPress={() => {
              hapticLight();
              setExpanded((v) => !v);
            }}
            accessibilityRole="button"
            accessibilityState={{ expanded }}
            style={styles.notesToggle}>
            <Ionicons
              name={expanded ? 'chevron-up' : 'chevron-down'}
              size={14}
              color={t.blue}
            />
            <Text style={styles.notesToggleText}>What's new</Text>
          </Pressable>
          {expanded && <Text style={styles.notes}>{check.notes}</Text>}
        </>
      ) : null}

      {!msg && !expanded && highlight && (
        <Text style={styles.highlight} numberOfLines={1} ellipsizeMode="tail">
          {highlight}
        </Text>
      )}

      {msg ? (
        <>
          <Text style={styles.msg}>{msg}</Text>
          {/* What the box is actually doing right now, straight from the
              installer. Rendered UNDER the headline rather than replacing it,
              so the reassuring sentence stays put while the detail changes. */}
          {step ? <Text style={styles.step}>{step}</Text> : null}
        </>
      ) : canStartUpdate(check) ? (
        <Pressable
          onPress={() => {
            hapticLight();
            void apply();
          }}
          disabled={applying}
          style={({ pressed }) => [styles.btn, pressed && styles.btnPressed]}>
          <Text style={styles.btnText}>{applying ? 'Updating…' : 'Update now'}</Text>
        </Pressable>
      ) : windows ? (
        <Text selectable style={styles.hint}>{manualUpdateHint(check)}</Text>
      ) : (
        <Text style={styles.hint}>
          To update, run <Text style={styles.code}>couchside update</Text> on the box — or
          enable in-app updates there with <Text style={styles.code}>couchside allow-updates on</Text>.
        </Text>
      )}
    </View>
  );
}

const makeStyles = (t: Palette) => StyleSheet.create({
  card: {
    backgroundColor: t.card,
    borderColor: t.blue,
    borderWidth: 1,
    borderRadius: 12,
    padding: 14,
    marginBottom: 14,
    gap: 8,
  },
  checkRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingVertical: 10,
    paddingHorizontal: 12,
    marginBottom: 14,
    borderRadius: 12,
    backgroundColor: t.card,
    borderColor: t.cardBorder,
    borderWidth: 1,
  },
  checkStatus: { color: t.textDim, fontSize: 13 },
  checkBtn: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  checkBtnText: { color: t.blue, fontSize: 13, fontWeight: '700' },
  header: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  title: { color: t.text, fontSize: 14, fontWeight: '700', flex: 1 },
  sub: { color: t.textDim, fontSize: 12, fontFamily: mono },
  highlight: { color: t.text, fontSize: 14, fontWeight: '600' },
  notesToggle: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  notesToggleText: { color: t.blue, fontSize: 13, fontWeight: '600' },
  notes: { color: t.textDim, fontSize: 12, lineHeight: 18, fontFamily: mono },
  btn: {
    backgroundColor: t.blue,
    borderRadius: 10,
    paddingVertical: 11,
    alignItems: 'center',
    marginTop: 2,
  },
  btnPressed: { opacity: 0.85 },
  btnText: { color: t.onAccent, fontSize: 14, fontWeight: '700' },
  msg: { color: t.text, fontSize: 13, lineHeight: 19 },
  // Quieter and monospaced: this is machine output, and it should read as
  // detail under the headline rather than competing with it.
  step: { color: t.textDim, fontSize: 11, lineHeight: 16, fontFamily: mono, marginTop: 3 },
  hint: { color: t.textDim, fontSize: 12, lineHeight: 18 },
  code: { fontFamily: mono, color: t.text },
});
