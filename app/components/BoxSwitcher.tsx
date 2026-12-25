/**
 * Apple-TV-remote-style device picker, rendered as a persistent header pill on
 * every tab. Shows the active box (name + a live reachability dot) and, on tap,
 * drops a card listing visible boxes with per-box online dots: tap one to
 * switch, or "+ Add a box" to jump to Setup.
 */
import { FeedbackButton, ReducedControlMotion } from '@/components/ControlMotion';
import { useEntitlement } from '@/lib/EntitlementContext';
import Ionicons from '@expo/vector-icons/Ionicons';
import { router, useIsFocused } from 'expo-router';
import React, { useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { LockBadge } from '@/components/EncryptionBadge';
import { RemotePowerBar } from '@/components/RemotePowerBar';
import { useBoxConnection } from '@/components/BoxConnectionContext';
import { connectionDisplay, type BoxConnection } from '@/lib/consoleStatus';
import { hapticSelection } from '@/lib/haptics';
import { useFleetLayout } from '@/lib/fleetLayout';
import {
  BoxReachability,
  useBoxes,
  useBoxOnlineStatus,
} from '@/lib/SettingsContext';
import { mono, useTheme, useThemedStyles } from '@/lib/theme';
import type { Palette } from '@/lib/theme';

function pingConnection(status: BoxReachability | undefined): BoxConnection {
  return status === 'reachable' ? 'online' : status === 'offline' ? 'offline' : 'checking';
}

function Dot({ status }: { status: BoxConnection }) {
  const t = useTheme();
  const styles = useThemedStyles(makeStyles);
  const reduced = useContext(ReducedControlMotion);
  const previous = useRef(status);
  const pulse = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    const connected = status === 'online' && previous.current !== status;
    previous.current = status;
    if (!connected || reduced) {
      pulse.setValue(1);
      return;
    }
    pulse.setValue(0);
    const halo = Animated.timing(pulse, {
      toValue: 1, duration: 420, useNativeDriver: true, isInteraction: false,
    });
    halo.start();
    return () => halo.stop();
  }, [pulse, reduced, status]);

  return (
    <View style={[styles.dot, { backgroundColor: t[connectionDisplay[status].color] }]}>
      {!reduced && status === 'online' && (
        <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, {
          backgroundColor: t.green, borderRadius: 5,
          opacity: pulse.interpolate({ inputRange: [0, 1], outputRange: [0.32, 0] }),
          transform: [{ scale: pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 2.15] }) }],
        }]} />
      )}
    </View>
  );
}

export function BoxSwitcher() {
  const { ready, entitlement } = useEntitlement();
  const t = useTheme();
  const styles = useThemedStyles(makeStyles);
  const insets = useSafeAreaInsets();
  const { boxes, activeBox, activeBoxId, switchBox, lockedBoxCount, boxLimitReached } = useBoxes();
  const [open, setOpen] = useState(false);

  // All visible headers, the active list row and the active Fleet tile share
  // the same authenticated reading. Only the other rows need separate pings.
  const { connection: activeStatus } = useBoxConnection();
  const focused = useIsFocused();
  const targets = boxes.filter((b) => b.id !== activeBoxId);
  const status = useBoxOnlineStatus(targets, {
    active: focused && targets.length > 0,
    intervalMs: open ? 5000 : 10000,
  });

  const pillLabel = activeBox?.name ?? 'No box, tap to add';

  const goToSetup = () => {
    hapticSelection();
    setOpen(false);
    router.navigate('/(tabs)/setup');
  };

  const onPickBox = (id: string) => {
    hapticSelection();
    switchBox(id);
    setOpen(false);
  };

  const layout = useFleetLayout();
  const visibleBoxes = useMemo(() => {
    const hidden = new Set(layout.hidden);
    return boxes.filter((box) => boxLimitReached || !hidden.has(box.id));
  }, [boxes, layout.hidden, boxLimitReached]);

  /**
   * Measured width of the header row, and the threshold below which the Couch
   * Mode chip drops to icon-only.
   *
   * WHY. With the chip's label showing, this row is overfull on a 375pt phone:
   * the row is 347pt inner, the chip holds its full intrinsic width, and the
   * name pill is squeezed to 52pt for text needing 67 — an EIGHT-character box
   * name ellipsised to "mock …". Flex weighting was tried and rejected: it only
   * bought the name 52->65pt while making the chip truncate too, i.e. two
   * ellipsised labels instead of one. The name is the box's identity and the
   * chip's icon (tv-outline vs game-controller) already carries its meaning, so
   * below the threshold the chip keeps the icon and drops the words.
   *
   * The number: a 375pt-wide phone truncates (measured: 347pt row, name gets
   * 52pt for text needing 67). A 402pt iPhone 17 does NOT — measured against a
   * real box, "bazzite.local" AND "Game Mode" both render in full. 390 sits
   * between them.
   *
   * Window width, not onLayout on the row: onLayout was tried first and never
   * delivered a width under react-native-web, so the flag stayed false and the
   * chip kept its label. useWindowDimensions is reactive on both web and native
   * and also tracks iPad split-view resizes, which a one-shot layout pass would
   * miss.
   */
  const { width: windowW, fontScale } = useWindowDimensions();
  const compactPowerBar = (windowW - insets.left - insets.right) / Math.max(1, fontScale) < 390;

  return (
    <View style={[styles.headerWrap, {
      paddingTop: insets.top + 8, paddingLeft: insets.left + 14, paddingRight: insets.right + 14,
    }]}>
      <View style={styles.headerRow}>
        <FeedbackButton radius={999}
          accessibilityRole="button"
          accessibilityLabel={activeBox ? `${pillLabel}, ${connectionDisplay[activeStatus].label}, ${activeBox.secure ? 'encrypted' : 'unencrypted'}` : pillLabel}
          accessibilityHint={activeBox ? 'Choose a box or open settings' : undefined}
          accessibilityState={{ expanded: open }}
          onPress={() =>
            boxes.length === 0 ? goToSetup() : (hapticSelection(), setOpen(true))
          }
          style={({ pressed }) => [styles.pill, pressed && styles.pressed]}
          hitSlop={6}>
          {boxes.length > 0 && <Dot key={activeBoxId} status={activeStatus} />}
          <Text style={styles.pillLabel} numberOfLines={1}>
            {pillLabel}
          </Text>
          {boxes.length > 0 && activeBox && <LockBadge secure={activeBox.secure} size={13} />}
          {boxes.length > 0 && (
            <Ionicons
              name={open ? 'chevron-up' : 'chevron-down'}
              size={16}
              color={t.textDim}
            />
          )}
        </FeedbackButton>

        {/* Power + volume controls fill the otherwise-empty right of the row. */}
        {ready && entitlement.state !== 'expired' && <RemotePowerBar compact={compactPowerBar} />}
      </View>

      {/* Dropdown sheet: a Modal so it floats above tab content without any
          position:fixed / z-index fights with the navigator. */}
      <Modal
        visible={open}
        transparent
        animationType="fade"
        onRequestClose={() => setOpen(false)}>
        <View style={styles.backdrop}>
          <Pressable
            style={StyleSheet.absoluteFill}
            accessibilityRole="button"
            accessibilityLabel="Close box picker"
            onPress={() => setOpen(false)}
          />
          {/* Drop the card just under where the pill sits. */}
          <View pointerEvents="box-none" style={[styles.dropWrap, {
            paddingTop: insets.top + 8, paddingBottom: insets.bottom + 8,
            paddingLeft: insets.left + 14, paddingRight: insets.right + 14,
          }]}>
            <ScrollView style={styles.card} contentContainerStyle={styles.cardBody}>
              {visibleBoxes.map((box) => {
                const isActive = box.id === activeBoxId;
                const rowStatus = isActive ? activeStatus : pingConnection(status[box.id]);
                return (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ selected: isActive }}
                    accessibilityLabel={`${box.name}, ${connectionDisplay[rowStatus].label}, ${box.secure ? 'encrypted' : 'unencrypted'}, ${box.host} port ${box.port}`}
                    key={box.id}
                    onPress={() => onPickBox(box.id)}
                    style={({ pressed }) => [
                      styles.row,
                      pressed && styles.rowPressed,
                    ]}>
                    <Dot status={rowStatus} />
                    <View style={styles.rowBody}>
                      <Text style={styles.rowName} numberOfLines={1}>
                        {box.name}
                      </Text>
                      <Text style={styles.rowHost} numberOfLines={1}>
                        {box.host}:{box.port}
                      </Text>
                    </View>
                    <LockBadge secure={box.secure} size={14} />
                    {isActive && (
                      <Ionicons name="checkmark" size={18} color={t.blue} />
                    )}
                  </Pressable>
                );
              })}

              <Pressable
                onPress={boxLimitReached ? () => {
                  hapticSelection();
                  setOpen(false);
                  router.navigate({ pathname: '/(tabs)/setup', params: { tab: 'account' } });
                } : goToSetup}
                style={({ pressed }) => [
                  styles.addRow,
                  pressed && styles.rowPressed,
                ]}>
                <Ionicons name={boxLimitReached ? "lock-closed-outline" : "add"} size={18} color={t.blue} />
                <Text style={styles.addText}>{boxLimitReached
                  ? (lockedBoxCount ? `${lockedBoxCount} more saved · Unlock unlimited boxes` : 'Unlock unlimited boxes')
                  : 'Add a box'}</Text>
              </Pressable>

              {/* Second door to the same screen "Add a box" already opens, named
                  for the rest of what lives there (prefs, logs, account). This
                  picker is already the fleet-management surface, so Setup
                  belongs here — and with it reachable from a pill that sits on
                  EVERY tab's header, the Setup tab itself becomes optional. */}
              <Pressable
                onPress={goToSetup}
                style={({ pressed }) => [
                  styles.addRow,
                  pressed && styles.rowPressed,
                ]}>
                <Ionicons name="settings-sharp" size={17} color={t.textDim} />
                <Text style={[styles.addText, { color: t.textDim }]}>
                  Settings
                </Text>
              </Pressable>
            </ScrollView>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const makeStyles = (t: Palette) => StyleSheet.create({
  headerWrap: {
    paddingBottom: 8,
    backgroundColor: t.bg,
    borderBottomWidth: 1,
    borderBottomColor: t.cardBorder,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 1,
    gap: 8,
    backgroundColor: t.card,
    borderColor: t.cardBorder,
    borderWidth: 1,
    borderRadius: 999,
    paddingVertical: 8,
    paddingHorizontal: 14,
  },
  pressed: { opacity: 0.7 },
  pillLabel: {
    color: t.text,
    fontFamily: mono,
    fontSize: 14,
    fontWeight: '700',
    flexShrink: 1,
  },
  dot: { width: 9, height: 9, borderRadius: 5 },

  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.35)',
  },
  dropWrap: { flexShrink: 1 },
  cardBody: { paddingVertical: 6 },
  card: {
    backgroundColor: t.card,
    borderColor: t.cardBorder,
    borderWidth: 1,
    borderRadius: 14,
    flexGrow: 0,
    // Subtle lift so it reads as a floating dropdown.
    shadowColor: '#000',
    shadowOpacity: 0.4,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 8 },
    elevation: 8,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 12,
    paddingHorizontal: 14,
  },
  rowPressed: { backgroundColor: t.inset },
  rowBody: { flex: 1, minWidth: 0 },
  rowName: { color: t.text, fontSize: 15, fontWeight: '700', fontFamily: mono },
  rowHost: { color: t.textFaint, fontSize: 12, fontFamily: mono, marginTop: 2 },
  addRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderTopWidth: 1,
    borderTopColor: t.cardBorder,
    marginTop: 4,
  },
  addText: { flexShrink: 1, color: t.blue, fontSize: 14, fontWeight: '700', fontFamily: mono },
});
