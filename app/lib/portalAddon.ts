/** The phone asks a paired device to manage its own Portal package. No shell, URL or path input. */
export type PortalCommand = { enabled: boolean } | { pin: string };
const states = ['idle', 'preparing', 'pending', 'installing', 'approved', 'expired', 'failed', 'declined', 'locked'] as const;

export type PortalStatus = {
  id: 'portal';
  role: 'host' | 'handheld' | '';
  supported: boolean;
  headless?: boolean;
  setup_ready?: boolean;
  controller_only?: boolean;
  installed: boolean;
  enabled: boolean;
  available: boolean;
  update_available: boolean;
  busy: boolean;
  version: string;
  detail: string;
  state: typeof states[number];
  requested_enabled: boolean | null;
  remote_paused: boolean;
  expires_in: number;
  attempts_remaining: number;
  retry_after: number;
};

export function portalRequest(cmd?: PortalCommand) {
  if (!cmd) return { path: '/api/addons/portal' };
  if ('pin' in cmd) {
    if (typeof cmd.pin !== 'string' || !/^[0-9]{6}$/.test(cmd.pin)) throw new Error('Expected six digits.');
    return { path: '/api/addons/verify', body: { id: 'portal', pin: cmd.pin } };
  }
  if (typeof cmd.enabled !== 'boolean') throw new Error('Expected an add-on action.');
  return { path: '/api/addons/request', body: { id: 'portal', enabled: cmd.enabled } };
}

// Never enable a write on partial responses, including responses to rejected PINs.
export function portalStatus(value: unknown): PortalStatus | null {
  if (!value || typeof value !== 'object') return null;
  const p = value as Partial<PortalStatus>;
  if (p.id !== 'portal' || !p.state || !states.includes(p.state) ||
      (p.headless !== undefined && typeof p.headless !== 'boolean') ||
      (p.controller_only !== undefined && typeof p.controller_only !== 'boolean') ||
      (p.controller_only === true && (p.role !== 'host' || p.headless === true)) ||
      (p.setup_ready !== undefined && typeof p.setup_ready !== 'boolean') ||
      (p.setup_ready === true && (p.headless !== true || p.role !== 'host' || !p.supported)) ||
      (p.role !== 'host' && p.role !== 'handheld' && !(p.role === '' && p.supported === false)) ||
      ![p.supported, p.installed, p.enabled, p.available, p.update_available, p.busy, p.remote_paused]
        .every(v => typeof v === 'boolean') ||
      (p.requested_enabled !== null && typeof p.requested_enabled !== 'boolean') ||
      typeof p.version !== 'string' || typeof p.detail !== 'string' ||
      ![p.expires_in, p.attempts_remaining, p.retry_after].every(v => v != null && Number.isSafeInteger(v) && v >= 0)) {
    return null;
  }
  return p as PortalStatus;
}

export function portalAction(p: PortalStatus, enable: boolean): string {
  if (!enable) return 'Disable';
  return !p.installed ? 'Install' : p.update_available ? 'Update' : 'Enable';
}

export function portalInProgress(p: PortalStatus) {
  return p.state === 'pending' || p.state === 'preparing' || p.state === 'installing';
}

export function canManagePortal(p: PortalStatus, enable: boolean) {
  if (!p.supported || p.busy || p.remote_paused || portalInProgress(p) || p.retry_after > 0) return false;
  // A missing new package must not prevent disabling an already installed one.
  return enable
    ? (!p.enabled || p.update_available) && p.available
    : p.installed && p.enabled;
}

/** A status hint for Prefs, never authorization to perform an action. */
export function portalSummary(reply: unknown): string {
  const p = portalStatus(reply);
  if (!p?.supported || (p.state !== 'idle' && p.state !== 'approved') ||
      p.busy || p.remote_paused || p.retry_after || p.setup_ready) return 'Manage';
  if (!p.installed || p.update_available) {
    return canManagePortal(p, true) ? portalAction(p, true) : 'Manage';
  }
  return p.enabled ? 'On' : 'Off';
}

export function canVerifyPortal(p: PortalStatus) {
  return p.supported && p.state === 'pending' && p.requested_enabled !== null && p.remote_paused &&
    p.expires_in > 0 && p.attempts_remaining > 0;
}

export function portalDescription(p: PortalStatus) {
  if (p.controller_only) return 'Controller only. Use your handheld to play on the TV. This Steam Machine cannot stream video with stock Gamescope.';
  if (p.role === 'handheld') return 'Play on your TV with Virtual Controller. A compatible host can also stream the game to this handheld.';
  if (p.headless) return 'Connect a handheld to control this Bazzite host or stream games from it in Gaming Mode.';
  return 'Use a handheld as your controller. Video streaming requires a compatible host and capture support.';
}

export function portalMessage(p: PortalStatus) {
  if (!p.supported) return p.detail || 'This device does not support Portal yet.';
  switch (p.state) {
    case 'declined': return 'Approval declined on the device.';
    case 'expired': return 'The PIN expired. Request a new one to continue.';
    case 'locked': return 'Too many incorrect PINs. Request a new one when the wait ends.';
    case 'failed': return p.detail || 'The change failed. Check this device and try again.';
    case 'preparing': return 'Opening the approval screen…';
    case 'pending': return canVerifyPortal(p) ? '' : 'Waiting for approval status…';
    case 'installing': return p.requested_enabled === false ? 'Disabling Portal…' : 'Setting up Portal…';
  }
  if (p.busy) return p.detail || 'Finish the active session on this device before making changes.';
  if (!p.available && (!p.enabled || p.update_available)) return p.detail || 'A Portal package is not available for this device yet.';
  return p.detail;
}
