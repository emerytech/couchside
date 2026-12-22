import React, { createContext, useContext, useEffect, useRef } from 'react';
import { Animated, Easing, Pressable, StyleSheet, type PressableProps, type ViewProps } from 'react-native';
import { useTheme } from '@/lib/theme';

// Reuse the root's OS + in-app preference subscription, even on dense remotes.
export const ReducedControlMotion = createContext(true);

function useTransition(active: boolean, enter: number, leave: number, animateMount = false) {
  const reduced = useContext(ReducedControlMotion);
  const value = useRef(new Animated.Value(active && !animateMount ? 1 : 0)).current;
  const last = useRef(animateMount ? false : active);
  useEffect(() => {
    const changed = last.current !== active;
    last.current = active;
    if (reduced || !changed) {
      value.setValue(active ? 1 : 0);
      return;
    }
    const animation = Animated.timing(value, {
      toValue: active ? 1 : 0, duration: active ? enter : leave,
      easing: Easing.out(Easing.cubic), useNativeDriver: true, isInteraction: false,
    });
    animation.start();
    return () => animation.stop();
  }, [active, enter, leave, reduced, value]);
  return reduced ? null : value;
}

function PressLight({ pressed, radius }: { pressed: boolean; radius: number }) {
  const t = useTheme();
  const progress = useTransition(pressed, 80, 140);
  if (!progress) return null;
  return (
    <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, {
      backgroundColor: t.text, borderRadius: radius,
      opacity: progress.interpolate({ inputRange: [0, 1], outputRange: [0, 0.13] }),
      transform: [{ scale: progress.interpolate({ inputRange: [0, 1], outputRange: [1, 0.96] }) }],
    }]} />
  );
}

// Only the highlight moves. Pressability, native bounds and handlers stay put.
export function FeedbackButton({ children, radius = 12, ...props }: PressableProps & { radius?: number }) {
  return (
    <Pressable {...props}>
      {state => <>
        <PressLight pressed={state.pressed} radius={radius} />
        {typeof children === 'function' ? children(state) : children}
      </>}
    </Pressable>
  );
}

export function TabGlyph({ selected, children }: React.PropsWithChildren<{ selected: boolean }>) {
  const t = useTheme();
  const progress = useTransition(selected, 160, 115);
  return (
    <Animated.View style={progress && { transform: [{ scale: progress.interpolate({
      inputRange: [0, 1], outputRange: [1, 1.045],
    }) }] }}>
      <Animated.View pointerEvents="none" style={{
        position: 'absolute', top: 0, bottom: 0, left: -6, right: -6, borderRadius: 12,
        backgroundColor: t.blue,
        opacity: progress ? progress.interpolate({ inputRange: [0, 1], outputRange: [0, 0.12] }) : selected ? 0.12 : 0,
      }} />
      {children}
    </Animated.View>
  );
}

export function ToastSurface({ style, fromTop, ...props }: ViewProps & { fromTop?: boolean }) {
  const progress = useTransition(true, 165, 0, true);
  return (
    <Animated.View {...props} style={[style, progress && {
      opacity: progress.interpolate({ inputRange: [0, 1], outputRange: [0.45, 1] }),
      transform: [{ translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [fromTop ? -5 : 5, 0] }) }],
    }]} />
  );
}
