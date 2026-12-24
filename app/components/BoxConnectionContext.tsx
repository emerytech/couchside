import React, { createContext, useContext } from 'react';
import { useIsFocused } from 'expo-router';

import { usePoll, type PollState } from '@/hooks/usePoll';
import { api, hostKey, type Status } from '@/lib/api';
import { activeConnection, type BoxConnection } from '@/lib/consoleStatus';
import { useEntitlement } from '@/lib/EntitlementContext';
import { usePref } from '@/lib/prefs';
import { useBoxes, useBoxOnlineStatus, useSettings } from '@/lib/SettingsContext';

// The tabs layout already owns the slow authenticated poll, even on Basic.
export const CapsPollContext = createContext<PollState<Status> | null>(null);

type ActiveStatus = { connection: BoxConnection; status: PollState<Status> };
const BoxConnectionContext = createContext<ActiveStatus | null>(null);

export function useBoxConnection(): ActiveStatus {
  const value = useContext(BoxConnectionContext);
  if (!value) throw new Error('Missing box connection provider');
  return value;
}

export function BoxConnectionProvider({ children, immersive }: React.PropsWithChildren<{ immersive: boolean }>) {
  const caps = useContext(CapsPollContext);
  const { settings, ready } = useSettings();
  const { activeBox } = useBoxes();
  const { entitlement } = useEntitlement();
  const focused = useIsFocused();
  const intervalMs = usePref('statusIntervalMs');
  const configured = ready && settings.host.trim().length > 0;
  const boxKey = hostKey(settings);
  const powerEnabled = entitlement.state !== 'expired' && !immersive;
  // This is the existing RemotePowerBar poll, now shared with the picker,
  // Console and active Fleet tile. Keep it disabled wherever that bar is hidden.
  const power = usePoll<Status>(
    () => api.status(settings), intervalMs, configured && powerEnabled, boxKey);
  const pings = useBoxOnlineStatus(activeBox ? [activeBox] : [], {
    active: configured && focused && !immersive,
    intervalMs: 10000,
  });
  const { connection, status } = activeConnection({
    configured, boxKey, intervalMs, power: powerEnabled ? power : null, caps,
    ping: activeBox ? pings[activeBox.id] : undefined,
  }, Date.now());

  return (
    <BoxConnectionContext.Provider value={{ connection, status: status ?? power }}>
      {children}
    </BoxConnectionContext.Provider>
  );
}
