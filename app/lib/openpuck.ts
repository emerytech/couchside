/** Pure presentation logic shared by the existing OpenPuck card and tests. */
export type PuckInfo = {
  serial: string; build: string; protocol: number; dirty: boolean;
  connected: boolean; new_reports: number;
  slots: { slot: number; connected: boolean; battery: number | null; rssi: number | null }[];
};
export type PuckPairPlan = {
  confirmation: string; puck_serial: string; controller_serial: string;
  puck_slot: number; controller_slot: number; expires_in: number;
};
export type PuckResult = Partial<PuckInfo & PuckPairPlan> & {
  ok: boolean; error?: string; message?: string;
  expected_serial?: string;
  devices?: PairingDevice[]; notices?: string[];
  responses?: number; active_samples?: number; usb_ok?: boolean; wireless_ok?: boolean;
};
export function comparePuckFirmware(installed: string, latest: string, dirty = false) {
  const parse = (v: string) => /^v?(\d+)\.(\d+)\.(\d+)$/.exec(v)?.slice(1).map(Number);
  const a = parse(installed), b = parse(latest);
  if (dirty || !a || !b) return 'unknown';
  for (let i = 0; i < 3; i++) {
    if (a[i] < b[i]) return 'older';
    if (a[i] > b[i]) return 'newer';
  }
  return 'current';
}

// The agent compares published firmware with its fallback, not with the device.
export function puckReleaseHint(state: string, auto: boolean) {
  if (auto) return 'Auto-flash uses the pinned version. Turn it off to choose another version.';
  if (state === 'puck_present') {
    return 'Inspect your OpenPuck in Device information to compare versions. To flash, enter bootloader mode in Firmware & updates.';
  }
  if (state === 'board_ready') return 'The board is in update mode. Use Flash receiver to install the pinned version.';
  return 'Connect an OpenPuck or mount its NICENANO drive to flash firmware.';
}

export function puckCheckMessage(r: PuckResult) {
  if (!r.ok) return r.error || 'Check interrupted. No pass recorded.';
  return `${r.usb_ok ? 'USB replies passed' : 'USB check incomplete'} (${r.responses ?? 0}). ${r.wireless_ok ? 'Wireless input stream confirmed.' : 'Wireless input not confirmed. Turn on a paired controller and retry.'} This does not verify every button, axis, or game.`;
}

// A successful write can finish before the status poll observes the USB reboot.
// Only carry an existing success through that transition. A poll never proves a flash.
export function keepPuckFlashResult(previous: string | undefined, next: string, tone?: string) {
  return tone === 'ok' && (
    (previous === 'board_ready' && (next === 'no_board' || next === 'puck_present')) ||
    (previous === 'no_board' && next === 'puck_present')
  );
}

export type PairingSlot = { slot: number; used: boolean; name: string; active: boolean };
export type PairingDevice = {
  id: string; serial: string; kind: 'puck' | 'controller'; via?: string; link_slot?: number;
  slots: PairingSlot[]; paired_receivers?: string[]; restore_slot?: number;
};
export type PairingEdit = { device: string; slot: number } & (
  | { action: 'rename'; name: string }
  | { action: 'swap' | 'restore' | 'reboot' | 'forget' }
  | { action: 'pair'; controller: string; controller_slot: number }
);
export function pairingNameValid(value: string) {
  return value.trim() === value && /^[ -~]{1,15}$/.test(value);
}
export function pairingDeviceLabel(d: PairingDevice) {
  return (d.kind === 'puck' ? 'Receiver ' : d.via ? 'Wireless controller ' : 'USB controller ') + d.serial;
}
export function pairingSlotLabel(d: PairingDevice, slot: number) {
  if (d.kind === 'puck') return 'Slot ' + slot;
  return slot === 1 ? 'Slot 1 · R1' : 'Slot 2 · L1';
}
export function pairingSlotSummary(device: PairingDevice) {
  if (device.restore_slot) return 'Interrupted swap · Restore available';
  const active = device.slots.filter(s => s.active).map(s => s.slot);
  const free = device.slots.filter(s => !s.used).length + ' free';
  if (!active.length) return free;
  const state = device.kind === 'puck' ? 'Live' : 'Selected';
  return state + (active.length === 1 ? ' slot ' : ' slots ') + active.join(', ') + ' · ' + free;
}
