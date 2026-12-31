import { useFocusEffect } from 'expo-router';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';

import { api } from '@/lib/api';
import { connFromBox, pairingKey } from '@/lib/boxConn';
import { portalSummary } from '@/lib/portalAddon';
import { useBoxes } from '@/lib/SettingsContext';
import { secureControllerBox } from '@/lib/virtualController';

const demo = Platform.OS === 'web' && process.env.EXPO_PUBLIC_DEMO === '1';

/** One status read per visit. Only the management screen handles approvals and polling. */
export function usePortalSummary(): string {
  const { ready, activeBox } = useBoxes();
  const key = ready && !demo && activeBox && secureControllerBox(activeBox) ? pairingKey(activeBox) : null;
  const [summary, setSummary] = useState<{ key: string; label: string } | null>(null);
  // A last-seen / last-IP refresh must not itself trigger another request.
  const target = useRef(activeBox);
  useLayoutEffect(() => { target.current = activeBox; }, [activeBox]);

  useFocusEffect(useCallback(() => {
    setSummary(null);
    const box = target.current;
    if (!key || !box || pairingKey(box) !== key) return;
    let focused = true;
    const current = () => focused && !!target.current && pairingKey(target.current) === key;
    void api.portalAddon(connFromBox(box), undefined, current).then(reply => {
      if (current()) setSummary({ key, label: portalSummary(reply) });
    }).catch(() => {
      // Keep the row usable. The detail screen can explain an unreachable or older agent.
    });
    return () => { focused = false; };
  }, [key]));

  return summary?.key === key ? summary.label : 'Manage';
}
