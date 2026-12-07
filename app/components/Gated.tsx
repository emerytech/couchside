import React from 'react';

import Paywall from '@/components/Paywall';
import { useEntitlement } from '@/lib/EntitlementContext';

/** Tabs can supply a free view after expiry. All other gated content shows the unlock screen. */
export function Gated({ children, fallback }: { children: React.ReactNode; fallback?: React.ReactNode }) {
  const { entitlement, ready: entitlementReady } = useEntitlement();

  // Persisted state loads in milliseconds; render nothing rather than
  // flashing either the paywall or locked content.
  if (!entitlementReady) return null;

  if (entitlement.state === 'expired') return <>{fallback ?? <Paywall />}</>;
  return <>{children}</>;
}

export function withForeverUnlock(Screen: React.ComponentType) {
  return function ForeverUnlockScreen() {
    return <Gated><Screen /></Gated>;
  };
}
