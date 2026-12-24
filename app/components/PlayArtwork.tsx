import Ionicons from '@expo/vector-icons/Ionicons';
import React, { useState } from 'react';
import { Image, type ImageSourcePropType, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { useTheme } from '@/lib/theme';
import { usePlaySession } from '@/hooks/usePlayPoll';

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
