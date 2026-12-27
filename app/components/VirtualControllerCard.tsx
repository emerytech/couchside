import Ionicons from '@expo/vector-icons/Ionicons';
import { router } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { hapticLight } from '@/lib/haptics';
import { useTheme, useThemedStyles, type Palette } from '@/lib/theme';

export function VirtualControllerCard() {
  const t = useTheme();
  const s = useThemedStyles(styles);
  return (
    <Pressable accessibilityRole="button" accessibilityLabel="Set up Virtual Controller, beta"
      testID="virtual-controller-card" onPress={() => { hapticLight(); router.push('/virtual-controller'); }}
      style={({ pressed }) => [s.card, pressed && { opacity: 0.7 }]}>
      <View style={s.icon}><Ionicons name="game-controller-outline" size={24} color={t.accent} /></View>
      <View style={s.body}>
        <View style={s.heading}>
          <Text style={s.title}>Virtual Controller</Text>
          <Text style={s.beta}>Beta</Text>
        </View>
        <Text style={s.detail}>Use your handheld to control your living-room PC. Supports SteamOS and experimental Bazzite setups.</Text>
      </View>
      <Ionicons name="chevron-forward" size={18} color={t.textDim} />
    </Pressable>
  );
}

const styles = (t: Palette) => StyleSheet.create({
  card: { flexDirection: 'row', gap: 12, alignItems: 'center', padding: 14, marginVertical: 8,
    borderWidth: 1, borderRadius: 16, borderColor: t.accent + '55', backgroundColor: t.card },
  icon: { width: 42, height: 42, borderRadius: 14, alignItems: 'center', justifyContent: 'center',
    backgroundColor: t.accent + '1A' },
  body: { flex: 1, gap: 4 },
  heading: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 7 },
  title: { fontSize: 16, fontWeight: '700', color: t.text },
  beta: { color: t.accent, fontSize: 12, fontWeight: '700', backgroundColor: t.accent + '18',
    borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2, overflow: 'hidden' },
  detail: { color: t.textDim, fontSize: 13, lineHeight: 18 },
});
