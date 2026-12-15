import {stopCursorFlings} from '@/lib/cursorFling';
// FIRST: chain the global JS error handler into the local error log before any
// other module or screen can throw (lib/crashLog). Nothing is ever sent.
import '@/lib/crashLog';
import '@/lib/demo'; // no-op unless EXPO_PUBLIC_DEMO=1 (web design-review fixture)
// Side-effect import: defines the background wishlist-alert TaskManager task at
// module scope so it is registered in both the foreground app and the headless
// background JS context. Resolves to a no-op stub on web (wishlistAlertTask.web).
import '@/lib/wishlistAlertTask';
import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useMemo } from 'react';
import { Platform } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { ReduceMotion, ReducedMotionConfig } from 'react-native-reanimated';
import { useReducedMotion } from '@/lib/skin/motion';

import { ReviewPrompt } from '@/components/ReviewPrompt';
import { ReviewToast } from '@/components/ReviewToast';
import { AppUpdateReminderToast } from '@/components/AppUpdateReminderToast';
import { TrialEndsToast } from '@/components/TrialEndsToast';
import { ReducedControlMotion } from '@/components/ControlMotion';
import { AppToast } from '@/components/AppToast';
import { CrashBanner } from '@/components/CrashBanner';
import { SplashIntro } from '@/components/SplashIntro';
import { UnlockToast } from '@/components/UnlockToast';
import { TapCapture } from '@/components/TouchIndicatorLayer';
import { DeepLinkHandler } from '@/lib/DeepLink';
import { WishlistNotifyBridge } from '@/components/WishlistNotifyBridge';
import { EntitlementProvider } from '@/lib/EntitlementContext';
import { useImmersive } from '@/lib/immersive';
import { SettingsProvider } from '@/lib/SettingsContext';
import { ConfirmProvider } from '@/components/ConfirmDialog';
import { useResolvedScheme, useTheme } from '@/lib/theme';

// Branded, recoverable crash screen in place of expo-router's raw default —
// a render loop must land somewhere the user can read and retry from, not a
// persistent stack trace. See components/AppErrorBoundary.
export { ErrorBoundary } from '@/components/AppErrorBoundary';

export const unstable_settings = {
  initialRouteName: '(tabs)',
};

export default function RootLayout() {
  const t = useTheme();
  const reducedMotion = useReducedMotion();
  const scheme = useResolvedScheme();
  // Full-screen controller on screen: NO dismissal gesture at all (see the
  // Stack.Screen options below).
  const immersive = useImmersive();
  const navTheme = useMemo(() => {
    const base = scheme === 'light' ? DefaultTheme : DarkTheme;
    return {
      ...base,
      colors: {
        ...base.colors,
        background: t.bg,
        card: t.tabBar,
        border: t.tabBarBorder,
        text: t.text,
        primary: t.blue,
      },
    };
  }, [t, scheme]);

  return (
    <GestureHandlerRootView style={{ flex: 1 }} onTouchStart={stopCursorFlings}>
    <EntitlementProvider>
      <SettingsProvider>
        <ThemeProvider value={navTheme}>
          <ReducedControlMotion.Provider value={reducedMotion}>
          <ConfirmProvider>
          <StatusBar style={scheme === 'light' ? 'dark' : 'light'} />
          <DeepLinkHandler />
          {/* Re-registers the background wishlist watch on start and opens Play on
              a notification tap. Native-only: the notification-response hook has
              no web runtime. */}
          {Platform.OS !== 'web' && <WishlistNotifyBridge />}
          {/* Touch indicators wrap the whole tree because they read the responder
              system in the CAPTURE phase -- an ancestor, not a sibling overlay.
              Rendered unconditionally and gated internally on the pref: if the
              wrapper came and went with the toggle, the navigator would remount
              and drop the screen you were about to record. Observe-only; it must
              never become the responder. */}
          <TapCapture>
          <ReducedMotionConfig mode={reducedMotion ? ReduceMotion.Always : ReduceMotion.System} />
          <Stack screenOptions={{ animation: reducedMotion ? 'none' : 'default' }}>
            {/* THE BACK GESTURE IS A DRAG, AND THIS APP IS MADE OF DRAGS.
                iOS ONLY — both options below are no-ops on Android, which is
                exactly how the bug was reported: "only occurs in iOS, Android
                works great."

                `fullScreenGestureEnabled` DEFAULTS TO TRUE ON iOS 26+ (it was
                false, edge-only, on every earlier version). So on a new iPhone
                the swipe-back gesture is live across the ENTIRE screen — and a
                JS PanResponder cannot veto a native UIKit recogniser, so both
                run at once. Measured from a screen recording: dragging the
                landscape pad's left stick tracked the stick (ring and nub
                followed the finger) WHILE the navigator popped the screen out
                from under it. Every drag surface in the app sits on this route
                — both analog sticks, the trackpad, the swipe surface — so this
                was never only a landscape problem. Pin it back to edge-only.

                And while the immersive controller is up, refuse the gesture
                outright: there is no drag on that screen that is not deliberate
                game input, and it has its own ✕ EXIT. Same reasoning as
                `onboarding` below, which has always set gestureEnabled false. */}
            <Stack.Screen
              name="(tabs)"
              options={{
                headerShown: false,
                gestureEnabled: !immersive,
                fullScreenGestureEnabled: false,
              }}
            />
            {/* First run. A sibling of (tabs), never inside it: the tab bar must
                not render behind it and the tab layout's redirects must not race
                it. See docs/memory/project_first-run-mode-chooser.md. */}
            <Stack.Screen name="onboarding" options={{ headerShown: false, gestureEnabled: false }} />
            {/* The full owned-but-uninstalled library (pushed from the Launch tab's
                "Not installed" row). A dedicated FlatList route because the library
                is large — an inline grid can't virtualise it. */}
            <Stack.Screen name="installable" options={{ headerShown: false }} />
            {/* Decky Loader + plugins manager (pushed from the Setup card, the
                Utilities row's "Manage ›"). Its own route because the store list
                is ~110 entries and virtualises; probe-and-appear — the push
                only exists where /api/decky/loader answered. */}
            <Stack.Screen name="decky" options={{ headerShown: false }} />
            {/* Discover — keyless in-app Steam store search (pushed from Play).
                App-side, opt-in; see app/discover.tsx. */}
            <Stack.Screen name="discover" options={{ headerShown: false }} />
            {/* Ports — install Couchside-Ports (native game ports) onto the box.
                Its own route because the catalogue list virtualises; probe-and-
                appear — the push only exists where GET /api/ports answered. */}
            <Stack.Screen name="ports" options={{ headerShown: false }} />
          </Stack>
          {/* Global overlay: survives the Paywall unmount on unlock (see UnlockToast). */}
          <UnlockToast />
          {/* Download completions and anything else worth saying from any tab. */}
          <AppToast />
          {/* Last word before the paywall lands: one-shot, on the trial's final day. */}
          <TrialEndsToast />
          {/* Decides whether to ask for a review, and how. Asks once, ever. */}
          <ReviewPrompt />
          {/* The fallback invite ReviewPrompt falls back to when the OS sheet can't run. */}
          <ReviewToast />
          {/* Rare nudge that the MANUAL app-update check exists (Setup > Account);
              off via the pref or its own "Don't show again". */}
          <AppUpdateReminderToast />
          {/* "Closed unexpectedly — copy details?" on the launch after a crash,
              once per crash. Also reports the current route to the error log.
              Before SplashIntro so the splash covers it until it fades. */}
          <CrashBanner />
          {/* Brief app-opening animation. Last child = drawn on top; covers the
              tree until it fades, then unmounts (once per launch). */}
          <SplashIntro />
        </TapCapture>
          </ConfirmProvider>
          </ReducedControlMotion.Provider>
        </ThemeProvider>
      </SettingsProvider>
    </EntitlementProvider>
    </GestureHandlerRootView>
  );
}
