import { TabGlyph } from '@/components/ControlMotion';
import { PadGuidanceContext } from '@/components/PadGuidanceContext';
import { TabSwipeContext } from '@/components/TabSwipeContext';
import { useLicenseActivation } from '@/hooks/useLicenseActivation';
import { Platform, View, type ColorValue } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Ionicons from '@expo/vector-icons/Ionicons';
import { router, Tabs, useSegments, useRootNavigationState } from 'expo-router';
import { currentStep, isFinalStep, tourLink } from '@/lib/tour';
import { useCallback, useEffect, useRef, useState } from 'react';

import { CapsPollContext } from '@/components/BoxConnectionContext';
import { useCapsSync } from '@/hooks/useCapsSync';
import { hapticSelection } from '@/lib/haptics';
import { useEntitlement } from '@/lib/EntitlementContext';
import { useImmersive } from '@/lib/immersive';
import { setPref, usePref, usePrefsReady } from '@/lib/prefs';
import { airMouseIntroState } from '@/lib/airMouseIntro';
import { FeatureTour } from '@/components/FeatureTour';
import { TourThanks } from '@/components/TourThanks';
import { TipToast } from '@/components/TipToast';
import VolumeOsd from '@/components/VolumeOsd';
import { WhatsNewOffer } from '@/components/WhatsNewOffer';
import { useFeatureTour } from '@/hooks/useFeatureTour';
import { useDownloadWatcher } from '@/hooks/useDownloadWatch';
import { showTourThanks, useTourThanks } from '@/hooks/useTourThanks';
import { shouldOfferWhatsNew, shouldShowOnboarding } from '@/lib/onboarding';
import { takePairDestination, usePairRequest } from '@/lib/postPair';
import { useBoxes, useSettings } from '@/lib/SettingsContext';
import { useTvs } from '@/lib/tvdirect/store';
import { readableTint, useTheme } from '@/lib/theme';

// NOT the landing screen. This governs back-behaviour within the tab group; on a
// cold start the index route (Console) is what renders. The comment that used to
// sit here claimed "Default screen = the swipe Remote (Pad)", which was never
// true — measured in the harness, loading "/" leaves Console active. What the app
// opens on is the `landingTab` preference, applied by the redirect below.
export const unstable_settings = {
  initialRouteName: 'pad',
};

export default function TabLayout() {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const navigationReady = !!useRootNavigationState()?.key;
  const activation = useLicenseActivation();
  const { boxes, lockedBoxCount, activeBox, ready } = useBoxes();
  const savedCount = boxes.length + lockedBoxCount;
  const landingTab = usePref('landingTab');
  const { entitlement, ready: entitlementReady } = useEntitlement();
  const basic = entitlement.state === 'expired';
  // REMOTE-ONLY MODE: the app is just a smart-TV remote, no box anywhere. Every
  // box tab is hidden and the Remote tab (which talks to the TV directly, see
  // lib/tvdirect/) takes over. A pref rather than derived state, so a box owner
  // can flip to it while the box is off and flip back without the box answering.
  const remoteOnlyPref = usePref('remoteOnlyMode');
  const remoteOnly = !basic && remoteOnlyPref;
  // Landscape gamepad: the tab bar is the thing that was cutting off the d-pad's
  // DOWN arrow, so hiding it is both the feature and half the bug fix. Derived
  // from state here rather than set imperatively from pad.tsx, so there is no
  // cleanup that can fail to run and leave the app with no tab bar at all.
  const immersive = useImmersive();
  const segments = useSegments();
  // Always-mounted caps safety net: heals a stale persisted caps snapshot
  // (e.g. couchmode:false cached before the box became capable) no matter
  // which tab the user lives on. See hooks/useCapsSync.ts for the field bug.
  // Its poll doubles as the feature tour's "is the box answering" signal: it is
  // the only status poll mounted on every tab.
  const boxPoll = useCapsSync();

  // A "server box" (headless: no virtual gamepad, no Steam) reports these false
  // in /api/status caps, so its gaming tabs are hidden. Undefined caps (unknown,
  // or agent < 2.8.2) leaves both visible — never hide a tab on a guess.
  const caps = activeBox?.caps;
  const hidePad = caps?.gamepad === false || remoteOnly;
  // `launchers` (Windows agent >= 0.4.0-win) means "any launcher present"
  // (Steam/Epic/GOG/custom), so an Epic/GOG/Game Pass box shows the Launch tab
  // even without Steam. Older agents (and every Linux agent) don't send it, so
  // fall back to the `steam` cap — never hide the tab on a guess.
  const hideLaunch =
    remoteOnly ||
    caps?.launchers === false ||
    (caps?.launchers === undefined && caps?.steam === false);

  // "What to play next" (Play tab) needs on-box Steam play history. Gated on the
  // SAME `gaming` cap that api.recommend() probes against, so the tab and the
  // request agree: hide only when the box explicitly reports no gaming; an
  // undefined cap (older agent) leaves it shown and the screen degrades to its
  // empty state — never hide on a guess. Took the old Fleet tab's slot (Fleet's
  // live dashboard moved into Setup > Boxes).
  const hidePlay = remoteOnly || caps?.gaming === false;

  // The tour spotlights a tab by POSITION, so it needs the order actually
  // rendered — caps and remote-only mode change both which tabs exist and where
  // they sit. Derived from the same flags the <Tabs.Screen> entries use, so the
  // two cannot drift.
  const tabOrder = [
    ...(remoteOnly ? ['remote'] : ['index']),
    ...(hidePlay ? [] : ['play']),
    ...(remoteOnly ? [] : ['actions']),
    ...(hidePad ? [] : ['pad']),
    ...(hideLaunch ? [] : ['launch']),
    'setup',
  ];
  const onboardingDone = usePref('onboardingDone');
  const whatsNewOffered = usePref('whatsNewOffered');
  const { tvs, ready: tvsReady } = useTvs();
  const prefsReady = usePrefsReady();
  const airMouseIntroDone = usePref('airMouseIntroDone');
  useEffect(() => {
    // Retire update-only onboarding before a fresh install pairs its first device.
    if (airMouseIntroState({ready:ready && tvsReady && prefsReady, done:airMouseIntroDone,
      boxCount:savedCount, tvCount:tvs.length}) === 'fresh') {
      void setPref('airMouseIntroDone', true).catch(() => {});
    }
  }, [ready, tvsReady, prefsReady, airMouseIntroDone, savedCount, tvs.length]);
  const tourEnabled = usePref('featureTour');
  const tour = useFeatureTour(
    boxes.length > 0,
    prefsReady && tourEnabled && entitlementReady && !basic && !activation && !remoteOnly,
    tabOrder,
  );
  const thanksVisible = useTourThanks();
  // Offer the new first-run flow to people who were already set up before it
  // existed — the exact mirror of the fleet guard, which refuses to force it on
  // them. Local state so answering hides it on the same frame.
  const [offerDismissed, setOfferDismissed] = useState(false);
  const [padTipVisible, setPadTipVisible] = useState(false);
  // Computed ONCE so the offer card and the tip toast agree on it: a tip must
  // never stack on this card — one interruption at a time.
  const offerVisible =
    !offerDismissed &&
    !tour.visible &&
    !thanksVisible &&
    shouldOfferWhatsNew({
      offered: whatsNewOffered,
      done: onboardingDone,
      boxCount: savedCount,
      tvCount: tvs.length,
      ready,
    });
  // EXACTLY ONE watcher for the whole app. This lived in the Launch tab, which
  // mounts lazily on first focus — so a download finishing while the user sat on
  // Console went unnoticed, which is precisely the case the feature exists for.
  const { settings } = useSettings();
  useDownloadWatcher(settings, ready && settings.host.trim().length > 0);

  // Thank the people who actually WALKED it. Wrapping `next` rather than
  // watching for state.done is deliberate: skipping and finishing both land on
  // TOUR_FINISHED, and someone who pressed "Skip tour" has just asked to be
  // left alone — which is the worst possible moment to show them a note about
  // buying. Only the last GOT IT gets here.
  const tourNext = useCallback(() => {
    if (isFinalStep(tour.state)) showTourThanks();
    tour.next();
  }, [tour]);

  // Navigation and the spotlight share the same resolved, visible step.
  const tourStep = tour.visible ? currentStep(tour.state) : null;
  const tourTab = tourStep?.tab ?? null;
  useEffect(() => {
    if (!navigationReady || activation || !tourTab || segments[0] !== '(tabs)') return;
    // ASSERT the tab, do not just fire once at it. `segments` is in the deps so
    // this re-checks after navigation settles, because a single replace() can
    // lose a race with the router's own initial route: on ANDROID the app comes
    // up on Pad (unstable_settings.initialRouteName) and the tour's replace was
    // silently overridden. The tour then sat on Pad while its step described
    // Console — and worse, Console never mounted, so its anchors never
    // registered and the first three steps skipped themselves as "absent".
    // iOS did not show this; the comment below about index winning a cold start
    // was measured in the web harness and is not true on every platform.
    const leaf = segments[segments.length - 1];
    // Console is the index route, so its leaf segment is the GROUP name — the
    // typed-routes union has no 'index' member, which is the compiler telling
    // you the same thing.
    const onTourTab = tourTab === 'index' ? leaf === '(tabs)' : leaf === tourTab;
    if (onTourTab) return;
    router.replace(tourTab === 'index' ? '/(tabs)' : `/(tabs)/${tourTab}`);
  }, [tourTab, segments, navigationReady, activation]);

  // On true first run (persisted fleet loaded, but empty) send the user to
  // Setup to pair. Otherwise honour the landing-tab preference.
  //
  // The redirect is how the landing tab is chosen at all: `unstable_settings.
  // initialRouteName` below does NOT decide what opens on a cold start — the
  // index route (Console) wins, which is why the app has always opened on
  // Console despite that setting naming 'pad'. Measured in the harness: loading
  // "/" leaves Console as the active tab.
  //
  // Pairing beats the preference. Someone with no box who set the landing tab to
  // Pad still needs Setup first, or they land on a remote wired to nothing.
  const redirected = useRef(false);
  const pairRequest = usePairRequest();
  useEffect(() => {
    if (!ready || !entitlementReady || !navigationReady || !prefsReady || !tour.ready) return;
    if (pairRequest) {
      if (segments[0] !== '(tabs)') return;
      redirected.current = true;
      const destination = takePairDestination(pairRequest, {
        activeId: activeBox?.id,
        busy: !!activation || tour.visible,
        remoteOnly,
        basic,
        hidePad,
        leaf: segments[segments.length - 1],
      });
      if (destination) router.replace(destination);
      return;
    }
    if (redirected.current) return;
    redirected.current = true;
    // THE TOUR OWNS NAVIGATION WHILE IT IS UP. This effect is declared after the
    // tour's, so without this guard it ran second and overwrote the tour's first
    // step — the tour opened on Console's copy while the app sat on Pad, and the
    // user had to find Console themselves. Reported from a device.
    if (activation || tour.visible) return;
    // FIRST RUN, before anything else. A truly fresh install goes to the
    // welcome/chooser flow instead of straight to Setup, whose zero-box copy
    // tells you to install a service on "the box you want to control" — a dead
    // end for the smart-TV-only audience. The empty-state guards are what keep
    // an UPGRADING user out of it: the pref defaults false for every install
    // that already exists, so having a box or a TV is what answers the question.
    if (shouldShowOnboarding({ done: onboardingDone, boxCount: savedCount, tvCount: tvs.length, ready })) {
      router.replace('/onboarding');
      return;
    }
    // An explicit Setup link (including the old Add-ons address) wins over
    // the normal landing tab, also for Basic users whose default is Pad.
    if (segments[segments.length - 1] === 'setup') return;
    // In remote-only mode the landing tab is the Remote, always: the box tabs
    // it could otherwise name are hidden, and Console with no box is an empty
    // dashboard. Setup is still where someone with no TV yet has to go, but
    // the Remote screen says so itself rather than skipping past its own tab.
    if (remoteOnly) {
      router.replace('/(tabs)/remote');
      return;
    }
    if (boxes.length === 0) {
      router.replace('/(tabs)/setup');
      return;
    }
    // 'index' is already what renders, so redirecting to it would be a wasted
    // navigation on every cold start.
    const landing = basic ? (hidePad || landingTab === 'actions' ? 'actions' : 'pad') : landingTab;
    if (landing !== 'index') {
      router.replace(`/(tabs)/${landing}`);
    }
    // onboardingDone/tvs are read inside but deliberately NOT deps: this is a
    // one-shot redirect guarded by `redirected`, and re-running it when the
    // flag flips would fight the navigation that flip just caused.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, entitlementReady, basic, hidePad, savedCount, boxes.length, landingTab, remoteOnly, navigationReady, activation, tour.visible, tour.ready, prefsReady, pairRequest, segments, activeBox?.id]);

  // Bounce off a tab hidden for the active box — landing on the Pad initial
  // route for a server box, or switching from an HTPC to a server box while the
  // Pad/Launch tab is focused. Basic must never bounce onto a locked Console.
  useEffect(() => {
    // The tour already targets a visible tab. A second replace here can
    // race it if the current tab just disappeared during a status poll.
    if (!ready || !navigationReady || activation || tourTab || pairRequest) return;
    const leaf = segments[segments.length - 1];
    // Remote-only hides every box tab INCLUDING Console, so the bounce target
    // is the Remote, not the tabs index. This is also what carries a runtime
    // flip of the toggle: the landing redirect above is one-shot, so without
    // this, switching modes from Setup would leave you on a tab that no longer
    // has a tab-bar entry. Setup stays reachable in both modes — it is where
    // the toggle lives, and a mode you cannot leave is a trap.
    if (remoteOnly) {
      if (leaf !== 'remote' && leaf !== 'setup') router.replace('/(tabs)/remote');
      return;
    }
    if (leaf === 'remote' || (hidePad && leaf === 'pad') || (hideLaunch && leaf === 'launch') || (hidePlay && leaf === 'play')) {
      router.replace(basic ? (boxes.length ? '/(tabs)/actions' : '/(tabs)/setup') : '/(tabs)');
    }
  }, [ready, basic, boxes.length, hidePad, hideLaunch, hidePlay, remoteOnly, segments, navigationReady, activation, tourTab, pairRequest]);

  // The tab bar can render both icon states at once. Follow the actual route.
  const leaf = segments[segments.length - 1];
  const selectedTab = leaf === '(tabs)' ? 'index' : leaf;
  const premiumTabIcon = (name: keyof typeof Ionicons.glyphMap, color: ColorValue) => (
    <View>
      <Ionicons name={name} size={24} color={color} />
      {basic && <View style={{ position: 'absolute', right: -6, bottom: -1, borderRadius: 7, backgroundColor: t.tabBar }}>
        <Ionicons name="lock-closed" size={12} color={t.textDim} />
      </View>}
    </View>
  );

  return (
    <>
    <PadGuidanceContext.Provider value={{ busy: tour.visible || thanksVisible || offerVisible || !!activation, onRotationTipVisibility: setPadTipVisible }}>
    <TabSwipeContext.Provider value={{ order: tabOrder, enabled: !tour.visible && !thanksVisible && !offerVisible && !activation }}>
    <CapsPollContext.Provider value={boxPoll}>
    <Tabs
      screenListeners={{ tabPress: () => hapticSelection() }}
      screenOptions={{
        headerShown: false,
        // Keep iOS's native container type stable. Switching none/fade replaces
        // it and remounts tab state; animated detachment can also leave a scene
        // blank after tour navigation. TabScreen owns the optional content fade.
        animation: 'none',
        tabBarActiveTintColor: readableTint(t.blue, t.tabBar),
        tabBarInactiveTintColor: readableTint(t.textFaint, t.tabBar),
        tabBarStyle: immersive
          ? { display: 'none' }
          : {
              backgroundColor: t.tabBar,
              borderTopColor: t.tabBarBorder,
              // The default bar reserves the larger inset on both sides.
              // On the folded Duo the status area takes up just one edge.
              ...(Platform.OS === 'ios' && insets.left !== insets.right && {
                paddingLeft: insets.left, paddingRight: insets.right,
              }),
            },
        sceneStyle: { backgroundColor: t.bg },
      }}>
      <Tabs.Screen
        name="index"
        options={{
          title: 'Console',
          tabBarAccessibilityLabel: basic ? 'Console, requires Forever Unlock' : 'Console',
          tabBarIcon: ({ color }) => <TabGlyph selected={selectedTab === 'index'}>{premiumTabIcon('pulse', color)}</TabGlyph>,
          // A box dashboard with no box is an empty screen, so Console goes too
          // in remote-only mode — the only tab left is the Remote (plus Setup).
          href: remoteOnly ? null : undefined,
        }}
      />
      {/* The TV remote. Present only in remote-only mode: a box owner already
          has a richer remote inside the Pad tab (it reaches CEC, RS-232 and the
          box's own volume through the agent), and two remotes in one tab bar
          would be a question the user has to answer on every press. */}
      <Tabs.Screen
        name="remote"
        options={{
          title: 'Remote',
          tabBarAccessibilityLabel: basic ? 'Remote, requires Forever Unlock' : 'Remote',
          tabBarIcon: ({ color }) => <TabGlyph selected={selectedTab === 'remote'}>{premiumTabIcon('tv', color)}</TabGlyph>,
          href: remoteOnly ? undefined : null,
        }}
      />
      <Tabs.Screen
        name="play"
        options={{
          title: 'Play',
          tabBarAccessibilityLabel: basic ? 'Play, requires Forever Unlock' : 'Play',
          tabBarIcon: ({ color }) => <TabGlyph selected={selectedTab === 'play'}>{premiumTabIcon('sparkles', color)}</TabGlyph>,
          // Shown for a box that can game (has Steam); hidden in remote-only mode
          // and on a box that reports no gaming. api.recommend() probes the same cap.
          href: hidePlay ? null : undefined,
        }}
      />
      <Tabs.Screen
        name="actions"
        options={{
          title: 'Actions',
          tabBarIcon: ({ color }) => <TabGlyph selected={selectedTab === 'actions'}>{<Ionicons name="flash" size={24} color={color} />}</TabGlyph>,
          href: remoteOnly ? null : undefined,
        }}
      />
      <Tabs.Screen
        name="pad"
        options={{
          title: 'Pad',
          tabBarIcon: ({ color }) => <TabGlyph selected={selectedTab === 'pad'}>{<Ionicons name="game-controller" size={24} color={color} />}</TabGlyph>,
          // Hidden on a server box (no virtual gamepad). null = no tab bar entry.
          href: hidePad ? null : undefined,
        }}
      />
      <Tabs.Screen
        name="launch"
        options={{
          title: 'Launch',
          tabBarAccessibilityLabel: basic ? 'Launch, requires Forever Unlock' : 'Launch',
          tabBarIcon: ({ color }) => <TabGlyph selected={selectedTab === 'launch'}>{premiumTabIcon('rocket', color)}</TabGlyph>,
          // Hidden on a server box (no Steam install). null = no tab bar entry.
          href: hideLaunch ? null : undefined,
        }}
      />
      {/* No Watch tab: it is a SEGMENT of Launch (components/WatchPanel).
          Launch already means "start something on the TV", the bar was getting
          crowded at six, and nesting is safe rather than hopeful — the agent's
          player_available() requires steam + steamos-add-to-steam, so
          `player: true` implies Steam is present and Launch is never hidden on a
          box that has Watch. One door per thing, same as Steam menus moving into
          a Pad segment. */}
      <Tabs.Screen
        name="setup"
        options={{
          title: 'Setup',
          tabBarIcon: ({ color }) => <TabGlyph selected={selectedTab === 'setup'}>{<Ionicons name="settings-sharp" size={24} color={color} />}</TabGlyph>,
        }}
      />
    </Tabs>
    </CapsPollContext.Provider>
    </TabSwipeContext.Provider>
    </PadGuidanceContext.Provider>
    {tour.visible ? (
      <FeatureTour
        state={tour.state}
        tabOrder={tabOrder}
        link={tourLink({ hasData: boxPoll.data != null, hasError: boxPoll.error != null })}
        linkAt={boxPoll.lastSuccess}
        onRecheck={boxPoll.refresh}
        onNext={tourNext}
        onBack={tour.back}
        onSkip={tour.skip}
      />
    ) : null}
    {/* Shown after the LAST step, never after Skip — see hooks/useTourThanks.ts.
        Rendered after the tour so it sits above it during the frame the tour is
        tearing down. */}
    {thanksVisible ? <TourThanks /> : null}
    {/* "Did you know" — one contextual tip on the tab in view, once each, ever.
        Never over the tour or its thank-you (busy), never before a box is
        paired, and off with the same pref as the tour. See lib/tips.ts. */}
    <TipToast
      tab={(() => {
        const last = segments[segments.length - 1];
        return !last || last === '(tabs)' ? 'index' : String(last);
      })()}
      paired={boxes.length > 0}
      busy={tour.visible || thanksVisible || offerVisible || padTipVisible}
    />
    {/* Never stacked on the tour or the thank-you card — one interruption at a
        time, and the tour is the one already in progress. */}
    {offerVisible ? (
      <WhatsNewOffer onDone={() => setOfferDismissed(true)} />
    ) : null}
    {/* App-wide volume OSD: flashes when Couchside changes the volume, so the
        user sees it on the phone without looking at the TV. pointerEvents:none,
        so it never intercepts a tap. */}
    <VolumeOsd />
    </>
  );
}
