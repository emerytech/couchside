/**
 * SplashIntro — a brief app-opening animation, shown once per cold launch.
 *
 * Plays the "Couchside Premium Launch" Lottie (assets/launch.json): the couch
 * settles and the brand's green live-dot (#33d499, the app icon's foreground
 * mark) lands and pulses. Under it, the wordmark — "Couchside" over a smaller
 * "remote" — fades in with a green glow. Then the overlay fades to the app. ~2s.
 *
 * The Lottie is the chosen art (Candidate B); this component is the integration
 * — the once-per-launch mount, the theme-bg cover so there is no flash of an
 * un-animated screen, and the fade hand-off to the app when the Lottie finishes.
 * It sits on TOP of the whole tree from the first frame with pointerEvents none
 * and a11y-hidden: observe-only chrome, never the touch responder. The static
 * native splash (expo-splash-screen, #0b1220) hands straight off to this.
 */
import LottieView from 'lottie-react-native';
import { useCallback, useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, {
  cancelAnimation,
  Easing,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withTiming,
} from 'react-native-reanimated';

import { useReducedMotion } from '@/lib/skin/motion';
import { mono, useTheme } from '@/lib/theme';

// The Lottie composition. 1024x1024, transparent, ~2s (op120 @ 60fps).
const LAUNCH = require('../assets/launch.json');

// Once per app launch. A module flag (not a pref): the intro is per-process, so
// a remount of the root layout within the same launch must not replay it.
let hasPlayed = false;

// Fallback teardown if onAnimationFinish never fires (e.g. some web renderers):
// a hair past the Lottie's own 2.0s so it only ever acts as a safety net.
const KILL_MS = 2600;

export function SplashIntro({ replay = false, onFinish }: { replay?: boolean; onFinish?: () => void } = {}) {
  const t = useTheme();
  const reduced = useReducedMotion();
  const [done, setDone] = useState(!replay && hasPlayed);
  const overlay = useSharedValue(1); // whole-overlay opacity, 1 -> 0 at the end

  const finish = useCallback(() => { setDone(true); onFinish?.(); }, [onFinish]);

  const fadeOut = useCallback(() => {
    overlay.value = withTiming(
      0,
      { duration: 340, easing: Easing.inOut(Easing.cubic) },
      (finished) => {
        if (finished) runOnJS(finish)();
      },
    );
  }, [overlay, finish]);

  useEffect(() => {
    if (done) return;
    if (!replay) hasPlayed = true;
    if (reduced) { cancelAnimation(overlay); finish(); return; }
    const kill = setTimeout(fadeOut, KILL_MS);
    return () => { clearTimeout(kill); cancelAnimation(overlay); };
  }, [done, replay, reduced, finish, fadeOut, overlay]);

  // Follow the existing couch assembly and live-dot landing, within its 2s.
  const title = useSharedValue(0);
  const subtitle = useSharedValue(0);
  useEffect(() => {
    if (done || reduced) return;
    const settle = { duration: 310, easing: Easing.out(Easing.cubic) };
    title.value = withDelay(540, withTiming(1, settle));
    subtitle.value = withDelay(780, withTiming(1, settle));
    return () => { cancelAnimation(title); cancelAnimation(subtitle); };
  }, [done, reduced, title, subtitle]);

  const titleStyle = useAnimatedStyle(() => ({
    opacity: title.value, transform: [{ translateY: 4 * (1 - title.value) }],
  }));
  const subtitleStyle = useAnimatedStyle(() => ({ opacity: subtitle.value }));
  const overlayStyle = useAnimatedStyle(() => ({ opacity: overlay.value }));

  if (done || reduced) return null;

  return (
    <Animated.View
      style={[styles.fill, { backgroundColor: t.bg }, overlayStyle]}
      pointerEvents={replay ? "auto" : "none"}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants">
      <View style={styles.center}>
        <View style={styles.stage}>
          <LottieView
            source={LAUNCH}
            autoPlay
            loop={false}
            resizeMode="contain"
            onAnimationFinish={(cancelled) => { if (!cancelled) fadeOut(); }}
            style={styles.lottie}
            webStyle={{ width: 320, height: 320 }}
          />
          {/* Wordmark, absolutely placed just under the couch (which sits mid-
              canvas), so the Lottie's empty lower canvas doesn't push it away.
              Green glow via textShadow. */}
          <View style={styles.wordmark}>
            <Animated.Text style={[styles.brand, { color: t.text }, titleStyle]}>Couchside</Animated.Text>
            <Animated.Text style={[styles.remote, subtitleStyle]}>remote</Animated.Text>
          </View>
        </View>
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  fill: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 9999, elevation: 9999 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  stage: { width: 320, height: 320 },
  lottie: { width: 320, height: 320 },
  // Anchored inside the Lottie box: the couch sits around mid-canvas, so ~62%
  // down lands the wordmark just beneath it.
  wordmark: { position: 'absolute', top: '65%', left: 0, right: 0, alignItems: 'center' },
  brand: {
    fontFamily: mono,
    fontSize: 27,
    fontWeight: '700',
    letterSpacing: 0.5,
    textShadowColor: 'rgba(51,212,153,0.95)',
    textShadowOffset: { width: 0, height: 0 },
    textShadowRadius: 22,
  },
  remote: {
    fontFamily: mono,
    fontSize: 12,
    fontWeight: '600',
    letterSpacing: 7,
    marginTop: 6,
    color: '#4fe3ab',
    textShadowColor: 'rgba(51,212,153,0.95)',
    textShadowOffset: { width: 0, height: 0 },
    textShadowRadius: 14,
  },
});
