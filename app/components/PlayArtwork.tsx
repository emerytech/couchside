import Ionicons from '@expo/vector-icons/Ionicons';
import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { Image, type ImageSourcePropType, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { useTheme } from '@/lib/theme';
import { usePlaySession } from '@/hooks/usePlayPoll';
import { api, resolveEffectiveHost } from '@/lib/api';
import { useSettings } from '@/lib/SettingsContext';
import { ensureImageTicket, getImageTicket, subscribeImageTickets } from '@/lib/ticket';

// A secure cover must wait for its ticket. A bare URL would 401 and stay
// hidden until an unrelated render. Never reuse a ticket after re-pairing.
// A new poll result (including pull-to-refresh) retries a failed ticket
// request without an extra timer or a retry loop on unrelated renders.
export function usePlayCover(enabled: boolean, snapshot: object | null) {
  const { settings, boxKey, ready } = useSettings();
  const { demo } = usePlaySession();
  const active = enabled && ready && !demo && !!boxKey && !!settings.token;
  const host = active && settings.secure ? resolveEffectiveHost(settings) : '';
  const ticket = useSyncExternalStore(subscribeImageTickets,
    () => host ? getImageTicket(host, settings.port, boxKey) : null, () => null);
  useEffect(() => {
    if (host && !ticket) ensureImageTicket(settings, host, boxKey);
  }, [host, settings, boxKey, ticket, snapshot]);

  return (appid: number) => {
    if (!active) return undefined;
    if (!settings.secure) return api.steamCoverSource(settings, appid);
    if (!ticket) return undefined;
    return { uri: `http://${host}:${settings.port}/api/steam/${appid}/cover?ticket=${encodeURIComponent(ticket)}` };
  };
}

// The hero and rails already have their own captions. Keep the artwork layer
// decorative and the same size whether it is loading, unavailable or in demo.
export function PlayArtwork({ source, style, backdrop = false }: {
  source?: ImageSourcePropType;
  style: StyleProp<ViewStyle>;
  backdrop?: boolean;
}) {
  const t = useTheme();
  const { demo } = usePlaySession();
  const identity = JSON.stringify(source);
  const [failed, setFailed] = useState('');
  return (
    <View pointerEvents="none" style={[styles.frame, { backgroundColor: t.inset }, style]}>
      {!backdrop && <Ionicons name="game-controller-outline" size={24} color={t.textFaint} accessible={false} />}
      {!demo && source && failed !== identity && (
        <Image source={source} resizeMode="cover" style={[StyleSheet.absoluteFill, backdrop && styles.dim]}
          accessible={false} onError={() => setFailed(identity)} />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  // Tone down bright covers without dimming the title or the empty backdrop.
  dim: { opacity: 0.42 },
  frame: { alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
});
