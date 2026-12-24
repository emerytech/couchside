import { router } from 'expo-router';
import Ionicons from '@expo/vector-icons/Ionicons';
import React, { useState } from 'react';
import { AppState, AppStateStatus, Pressable, StyleSheet, Text, View } from 'react-native';

import { EditableSection } from '@/components/EditableSection';
import { useFocusEffect } from 'expo-router';
import { api, Status } from '@/lib/api';
import { useBoxConnection } from '@/components/BoxConnectionContext';
import { readAgentStatus, type BoxConnection } from '@/lib/consoleStatus';
import { fleetHealth } from '@/lib/fleetHealth';
import { connFromBox } from '@/lib/boxConn';
import { effectiveOrder, moveSection } from '@/lib/cardLayout';
import { useFleetLayout, setFleetLayout } from '@/lib/fleetLayout';
import { hapticSelection } from '@/lib/haptics';
import { fmtLastSeen, noteBoxSeen } from '@/lib/lastSeen';
import { usePref } from '@/lib/prefs';
import { Box } from '@/lib/settings';
import { useSkinKit, VitalsContext, vitality } from '@/lib/skin';
import { useBoxes } from '@/lib/SettingsContext';
import { mono, numeric, pctColor, tempColor, useTheme, useThemedStyles } from '@/lib/theme';
import type { Palette } from '@/lib/theme';

/** One box's latest fleet snapshot. */
type FleetEntry = {
  status: Status | null;
  failures: number;
  /** Message of the last failed poll, or null while reachable. */
  error: string | null;
  /** Unix ms of the last successful poll (for the DOWN tile's last-seen). */
  lastSuccess: number | null;
};

type FleetMap = Record<string, FleetEntry>;
const fleetTarget = ({ id, host, port }: Box) => JSON.stringify([id, host, port]);

/**
 * Poll /api/status for the other boxes while this dashboard is focused. The
 * single-target usePoll can't fan out, so this follows useBoxOnlineStatus's
 * shape instead (SettingsContext): one in-flight request per box, paused on
 * background/blur, entries pruned when a box is removed.
 *
 * `enabled` lets the host (Setup's Boxes sub-tab) stop the fan-out when the
 * dashboard is not on screen, so switching to another Setup sub-tab does not
 * keep polling the whole fleet.
 */
function useFleetStatus(boxes: Box[], intervalMs: number, enabled: boolean) {
  const [map, setMap] = React.useState<FleetMap>({});
  const retryRef = React.useRef<((id: string) => void) | null>(null);

  const { updateBox } = useBoxes();
  const updateBoxRef = React.useRef(updateBox);
  updateBoxRef.current = updateBox;

  const boxesRef = React.useRef<Box[]>(boxes);
  boxesRef.current = boxes;
  const inFlight = React.useRef<Set<string>>(new Set());
  const mounted = React.useRef(true);

  // Prune entries for boxes that no longer exist.
  const idsKey = boxes.map(fleetTarget).join(',');
  React.useEffect(() => {
    setMap((prev) => {
      const ids = new Set(boxesRef.current.map(fleetTarget));
      let changed = false;
      const next: FleetMap = {};
      for (const [id, v] of Object.entries(prev)) {
        if (ids.has(id)) next[id] = v;
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [idsKey]);

  React.useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useFocusEffect(
    React.useCallback(() => {
      if (!enabled) return;
      let current = true;
      let generation = 0;
      let appActive = AppState.currentState === 'active' || AppState.currentState == null;
      let interval: ReturnType<typeof setInterval> | null = null;

      const tick = (onlyId?: string) => {
        if (!appActive) return;
        for (const box of boxesRef.current) {
          if (onlyId && box.id !== onlyId) continue;
          const target = fleetTarget(box);
          if (inFlight.current.has(target)) continue;
          inFlight.current.add(target);
          const requestGeneration = generation;
          const stillCurrent = () => current && appActive && mounted.current && generation === requestGeneration &&
            boxesRef.current.some((b) => b.id === box.id && b.host === box.host && b.port === box.port &&
              b.token === box.token && b.secure === box.secure && b.pinModulus === box.pinModulus && b.tlsPort === box.tlsPort);
          const conn = connFromBox(box); // carries secure/tlsPort/pinModulus (KI-096)
          void api
            .status(conn)
            .then((s) => {
              if (!stillCurrent()) return;
              const reading = readAgentStatus(s);
              if (!reading) throw new Error('Incomplete status response');
              const now = Date.now();
              noteBoxSeen(box.id, now, (ts) => void updateBoxRef.current(box.id, { lastSeen: ts }));
              setMap((prev) => ({
                ...prev,
                [target]: { status: reading.vitals, error: null, failures: 0, lastSuccess: now },
              }));
            })
            .catch((e: unknown) => {
              if (!stillCurrent()) return;
              const msg = e instanceof Error ? e.message : String(e);
              setMap((prev) => ({
                ...prev,
                [target]: {
                  status: prev[target]?.status ?? null,
                  error: msg,
                  failures: (prev[target]?.failures ?? 0) + 1,
                  lastSuccess: prev[target]?.lastSuccess ?? null,
                },
              }));
            })
            .finally(() => {
              inFlight.current.delete(target);
            });
        }
      };

      const start = () => {
        if (interval != null) return;
        tick();
        interval = setInterval(() => tick(), intervalMs);
      };
      const stop = () => {
        if (interval != null) {
          clearInterval(interval);
          interval = null;
        }
      };

      const sub = AppState.addEventListener('change', (s: AppStateStatus) => {
        const nowActive = s === 'active';
        if (nowActive === appActive) return;
        generation++;
        appActive = nowActive;
        if (appActive) start();
        else stop();
      });
      retryRef.current = (id) => tick(id);
      if (appActive) start();

      return () => {
        current = false;
        retryRef.current = null;
        stop();
        sub.remove();
      };
    }, [intervalMs, enabled, idsKey]),
  );

  return { map, retry: (id: string) => retryRef.current?.(id) };
}

function Tile({ box, entry, active, connection, index, onPress, management, onRetry, onEditConnection }: {
  box: Box;
  entry: FleetEntry | undefined;
  active: boolean;
  connection?: BoxConnection;
  index: number;
  onPress: () => void;
  management?: React.ReactNode;
  onRetry: () => void;
  onEditConnection?: () => void;
}) {
  const t = useTheme();
  const styles = useThemedStyles(makeStyles);
  const { Card, Dot, Spark } = useSkinKit();
  const s = entry?.status ?? null;
  const health = connection ?? fleetHealth(entry, Date.now());
  const up = health === 'online';
  const pending = health === 'checking' || health === 'reconnecting';
  const memPct = s ? Math.round((s.mem.used_mb / s.mem.total_mb) * 100) : 0;

  const vitals = React.useMemo(
    () => ({ v: up ? vitality(s?.load?.[0], s?.cpu_temp_c) : 0, alive: up }),
    [up, s?.load, s?.cpu_temp_c],
  );

  return (
    <VitalsContext.Provider value={vitals}>
      <Card
        onPress={management ? undefined : onPress}
        selected={active}
        index={index}
        tone={health === 'offline' ? 'down' : 'default'}>
        <View style={styles.tileHeader}>
          <Dot color={up ? t.green : pending ? t.amber : t.red} size={9} live={up} />
          <Text style={styles.tileName} numberOfLines={1}>
            {box.name}
          </Text>
          {active && <Text style={styles.activeTag}>active</Text>}
        </View>
        <Text style={styles.tileHost} numberOfLines={1}>
          {box.host}:{box.port}
        </Text>

        {s && (up || health === 'reconnecting') ? (
          <>
            {health === 'reconnecting' && <Text style={[styles.downText, { color: t.amber }]}>
              Reconnecting · showing last reading
            </Text>}
            <View style={styles.metricsRow}>
              <View style={styles.metric}>
                <Text style={styles.metricLabel}>TEMP</Text>
                <Text style={[styles.metricValue, { color: tempColor(s.cpu_temp_c, t) }]}>
                  {s.cpu_temp_c != null ? `${Math.round(s.cpu_temp_c)}°` : '—'}
                </Text>
              </View>
              <View style={styles.metric}>
                <Text style={styles.metricLabel}>LOAD</Text>
                <Text style={[styles.metricValue, { color: t.text }]}>
                  {s.load[0].toFixed(2)}
                </Text>
              </View>
              <View style={styles.metric}>
                <Text style={styles.metricLabel}>MEM</Text>
                <Text style={[styles.metricValue, { color: pctColor(memPct, t) }]}>{memPct}%</Text>
              </View>
            </View>
            <View style={styles.sparkWrap}>
              <Spark values={s.history?.load} color={t.blue} height={16} />
            </View>
          </>
        ) : up ? (
          <Text style={[styles.downText, { color: t.textDim }]}>Online · vitals unavailable</Text>
        ) : (
          <View>
          <Text style={[styles.downText, pending && { color: t.amber }]}>
            {pending
              ? health === 'checking' ? 'Checking connection…' : 'Reconnecting…'
              : health === 'auth' ? 'Check pairing'
              : `Offline · last seen ${fmtLastSeen(entry?.lastSuccess ?? box.lastSeen ?? null)}`}
          </Text>
          {entry?.error && <View style={styles.recoveryRow}>
            <Pressable onPress={onRetry} accessibilityRole="button" accessibilityLabel={`Retry ${box.name}`} style={styles.recoveryButton}>
              <Text style={{ color: t.blue }}>Retry</Text>
            </Pressable>
            {onEditConnection && <Pressable onPress={onEditConnection} accessibilityRole="button" accessibilityLabel={`Edit connection for ${box.name}`} style={styles.recoveryButton}>
              <Text style={{ color: t.text }}>Edit connection</Text>
            </Pressable>}
          </View>}
          </View>
        )}
        {management && <View style={styles.management}>{management}</View>}
      </Card>
    </VitalsContext.Provider>
  );
}

/**
 * The at-a-glance multi-box view: live TEMP/LOAD/MEM tiles, tap to switch active
 * box, hold-to-edit reorder + hide. Formerly the standalone Fleet tab; now a
 * section in Setup's Boxes sub-tab. Optional management content lives inside each
 * vitals card; in that mode the card itself is not a navigation target, so form
 * controls cannot accidentally switch boxes. Renders nothing with no saved boxes.
 *
 * No ScrollView of its own — the host screen scrolls. The Done control renders
 * inline (not an absolute bottom bar) so it works inside Setup's own layout.
 */
export function FleetDashboard({ renderManagement, onEditConnection }: { renderManagement?: (box: Box) => React.ReactNode; onEditConnection?: (box: Box) => void }) {
  const t = useTheme();
  const styles = useThemedStyles(makeStyles);
  const { boxes, activeBoxId, switchBox, updateBox } = useBoxes();
  const statusInterval = usePref('statusIntervalMs');
  const [editing, setEditing] = useState(false);
  const { status, connection } = useBoxConnection();
  const others = boxes.filter(b => b.id !== activeBoxId);
  const { map: fleet, retry } = useFleetStatus(others, statusInterval, others.length > 0);
  const activeEntry: FleetEntry = {
    status: status.data, error: status.error?.message ?? null,
    failures: status.error ? 1 : 0, lastSuccess: status.lastSuccess,
  };
  React.useEffect(() => {
    if (activeBoxId && status.lastSuccess != null) {
      noteBoxSeen(activeBoxId, status.lastSuccess, (ts) => void updateBox(activeBoxId, { lastSeen: ts }));
    }
  }, [activeBoxId, status.lastSuccess, updateBox]);

  const layout = useFleetLayout();
  const canonical = boxes.map((b) => b.id);
  const order = effectiveOrder(layout.order, canonical);
  const hidden = new Set(layout.hidden);
  const boxById = new Map(boxes.map((b) => [b.id, b]));
  const visible = order.filter((id) => boxById.has(id) && !hidden.has(id));
  const moveTile = (id: string, dir: -1 | 1) =>
    setFleetLayout({ order: moveSection(order, visible, id, dir), hidden: layout.hidden });
  const toggleHide = (id: string) => {
    const h = new Set(layout.hidden);
    if (h.has(id)) h.delete(id); else h.add(id);
    setFleetLayout({ order, hidden: [...h] });
  };
  const [present, setPresent] = useState<Record<string, boolean>>({});
  const setPres = (id: string, p: boolean) =>
    setPresent((prev) => (prev[id] === p ? prev : { ...prev, [id]: p }));

  if (boxes.length === 0) return null;

  return (
    <View style={styles.wrap}>
      <View style={styles.headerRow}>
        <Text style={styles.sectionLabel}>FLEET · LIVE</Text>
        {!editing && (
          <Pressable
            onPress={() => { hapticSelection(); setEditing(true); }}
            accessibilityRole="button"
            accessibilityLabel="Reorder or hide boxes"
            hitSlop={8}
            style={({ pressed }) => [styles.customizeBtn, pressed && styles.pressed]}>
            <Ionicons name="options-outline" size={18} color={t.textDim} />
          </Pressable>
        )}
      </View>
      {order.map((id, i) => {
        const box = boxById.get(id);
        if (box == null) return null;
        return (
          <EditableSection
            key={id}
            editing={editing}
            hidden={hidden.has(id)}
            isFirst={visible[0] === id}
            isLast={visible[visible.length - 1] === id}
            onEnterEdit={() => setEditing(true)}
            onPresent={(p) => setPres(id, p)}
            onUp={() => moveTile(id, -1)}
            onDown={() => moveTile(id, 1)}
            onToggleHide={() => toggleHide(id)}
            inertWhileEditing>
            <Tile
              box={box}
              management={renderManagement?.(box)}
              onRetry={id === activeBoxId ? status.refresh : () => retry(box.id)}
              onEditConnection={onEditConnection ? () => onEditConnection(box) : undefined}
              entry={id === activeBoxId ? activeEntry : fleet[fleetTarget(box)]}
              connection={id === activeBoxId ? connection : undefined}
              active={box.id === activeBoxId}
              index={i}
              onPress={() => {
                if (editing) return;
                switchBox(box.id);
                // Land on the switched box's Console.
                router.replace('/(tabs)');
              }}
            />
          </EditableSection>
        );
      })}
      {editing && (
        <View style={styles.editRow}>
          <Text style={styles.editHint}>Reorder or hide boxes</Text>
          <Pressable
            onPress={() => setEditing(false)}
            accessibilityRole="button"
            accessibilityLabel="Done editing fleet"
            style={({ pressed }) => [styles.doneBtn, pressed && styles.pressed]}>
            <Text style={styles.doneText}>Done</Text>
          </Pressable>
        </View>
      )}
    </View>
  );
}

const makeStyles = (t: Palette) => StyleSheet.create({
  wrap: { marginBottom: 18 },
  recoveryRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  recoveryButton: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 8 },
  management: { marginTop: 12, paddingTop: 4, borderTopWidth: 1, borderTopColor: t.cardBorder },
  headerRow: { flexDirection: 'row', alignItems: 'center', marginBottom: 10 },
  sectionLabel: {
    color: t.textFaint,
    fontFamily: mono,
    fontSize: 11,
    letterSpacing: 1.5,
  },
  customizeBtn: { marginLeft: 'auto', padding: 6, borderRadius: 8 },
  editRow: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingTop: 10,
  },
  editHint: { flexShrink: 1, color: t.textDim, fontSize: 13 },
  doneBtn: {
    backgroundColor: t.blue, borderRadius: 999,
    paddingVertical: 8, paddingHorizontal: 22,
  },
  doneText: { color: t.onAccent, fontWeight: '700', fontSize: 14 },
  pressed: { opacity: 0.7 },
  tileHeader: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  tileName: {
    color: t.text,
    fontFamily: mono,
    fontSize: 16,
    fontWeight: '700',
    flexShrink: 1,
  },
  activeTag: {
    color: t.blue,
    fontFamily: mono,
    fontSize: 11,
    marginLeft: 'auto',
  },
  tileHost: {
    color: t.textFaint,
    fontFamily: mono,
    fontSize: 11,
    marginTop: 2,
    marginLeft: 17,
  },
  metricsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 18, marginTop: 10, marginLeft: 17 },
  sparkWrap: { marginLeft: 17 },
  metric: {},
  metricLabel: {
    color: t.textFaint,
    fontFamily: mono,
    fontSize: 9,
    letterSpacing: 1,
  },
  metricValue: { ...numeric, fontSize: 18, fontWeight: '700', marginTop: 2 },
  downText: {
    color: t.red,
    fontFamily: mono,
    fontSize: 11,
    marginTop: 10,
    marginLeft: 17,
  },
});
