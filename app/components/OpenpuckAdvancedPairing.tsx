import { useEffect, useRef, useState } from 'react';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Pressable, Text, TextInput, View } from 'react-native';
import { api, ApiError } from '@/lib/api';
import { useSettings } from '@/lib/SettingsContext';
import { useTheme } from '@/lib/theme';
import {
  pairingNameValid, pairingDeviceLabel, pairingSlotLabel, pairingSlotSummary,
  type PairingDevice, type PairingEdit, type PairingSlot,
} from '@/lib/openpuck';
import { useConfirm } from './ConfirmDialog';

type Selection = { device: PairingDevice; slot: PairingSlot };
const same = (a: Selection | null, b: Selection) =>
  a?.device.id === b.device.id && a.slot.slot === b.slot.slot;
const describe = (v: Selection) => pairingDeviceLabel(v.device) + ' · ' + pairingSlotLabel(v.device, v.slot.slot);

// A wireless device ID names the receiver slot, which can change controllers.
const deviceKey = (d: PairingDevice) => d.id + ':' + d.serial;

export function AdvancedPairing({ busy, beginDeviceOperation, active, onChange }: {
  busy: boolean; beginDeviceOperation: () => () => void; active: boolean; onChange: () => void;
}) {
  const t = useTheme(), confirm = useConfirm(), { settings, boxKey } = useSettings();
  const [devices, setDevices] = useState<PairingDevice[]>([]);
  const [expanded, setExpanded] = useState<string[]>([]);
  const [message, setMessage] = useState('');
  const [edit, setEdit] = useState<Selection | null>(null);
  const [receiver, setReceiver] = useState<Selection | null>(null);
  const [controller, setController] = useState<Selection | null>(null);
  const [name, setName] = useState('');
  const token = useRef(''), pending = useRef(false), epoch = useRef(0);
  const release = useRef<(() => void) | null>(null);
  function clear() {
    token.current = '';
    setDevices([]); setEdit(null); setReceiver(null); setController(null); setName('');
  }
  useEffect(() => {
    clear(); setExpanded([]); setMessage('');
    return () => {
      epoch.current++; token.current = ''; pending.current = false;
      release.current?.();
      release.current = null;
    };
  }, [active, boxKey]);

  async function run(change?: PairingEdit, prompt?: string) {
    if (!active || pending.current || busy) return;
    const turn = epoch.current, confirmation = token.current;
    if (change && !confirmation) return;
    pending.current = true;
    if (change && !await confirm({
      title: change.action === 'forget' ? 'Forget this pairing?' : 'Confirm pairing change',
      message: prompt, confirmText: change.action === 'forget' ? 'Forget slot' : 'Confirm',
      destructive: change.action === 'forget',
    })) { if (turn === epoch.current) pending.current = false; return; }
    if (turn !== epoch.current) return;
    release.current = beginDeviceOperation(); clear();
    let saved = '';
    try {
      if (change) {
        onChange(); setMessage('Saving and checking the change…');
        const result = await api.openpuckDevice(settings, 'edit_pairing', { ...change, confirmation });
        if (turn !== epoch.current) return;
        if (!result?.ok) { setMessage(result?.error || 'Could not verify the change. Read the slots again.'); return; }
        saved = result.message || 'Change saved.';
        if (change.action === 'reboot') { setMessage(saved); return; }
      }
      setMessage(saved ? saved + ' Refreshing…' : 'Reading receivers and controllers…');
      const result = await api.openpuckDevice(settings, 'pairings', {});
      if (turn !== epoch.current) return;
      if (!result?.ok || !result.devices || !result.confirmation) {
        setMessage(saved + ' ' + (result?.error || 'Update the Couchside agent to use Advanced pairing.'));
        return;
      }
      token.current = result.confirmation;
      const keys = result.devices.map(deviceKey);
      setExpanded(previous => previous.filter(key => keys.includes(key)));
      setDevices(result.devices);
      setMessage([saved, ...(result.notices ?? []), !result.devices.length ? 'No devices found. Check the data cable and close Steam.' : ''].filter(Boolean).join(' '));
    } catch (e) {
      if (turn !== epoch.current) return;
      if (saved) setMessage(saved + ' Read the slots again to refresh.');
      else if (e instanceof ApiError && e.status === 400 && !change) setMessage('Update the Couchside agent for Advanced pairing.');
      else if (e instanceof ApiError && e.status === 409) setMessage('A device operation is in progress. Try again shortly.');
      else setMessage('Could not verify the result. Reconnect and read the slots before retrying.');
    } finally {
      if (turn === epoch.current) {
        pending.current = false;
        release.current?.();
        release.current = null;
      }
    }
  }
  function canPair(device: PairingDevice) {
    const puck = device.kind === 'puck';
    const other = puck ? controller : receiver;
    return devices.some(d => {
      if (d.kind === device.kind || (other && other.device.id !== d.id) || !d.slots.some(s => !s.used)) return false;
      const [rx, pad] = puck ? [device, d] : [d, device];
      return !pad.paired_receivers?.includes(rx.id) && pad.via !== rx.serial;
    });
  }
  const hint = { color: t.textFaint, fontSize: 12, lineHeight: 17 } as const;
  const row = { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' } as const;
  const button = (label: string, press: () => void, disabled = false, danger = false, selected = false) => {
    const color = danger ? t.red : selected ? t.green : t.blue;
    return <Pressable accessibilityRole="button" accessibilityState={{ disabled: busy || disabled, selected }}
      disabled={busy || disabled} onPress={press} style={({ pressed }) => ({
        alignSelf: 'flex-start', maxWidth: '100%', borderWidth: 1, borderColor: color,
        borderRadius: 10, paddingHorizontal: 12, paddingVertical: 9, opacity: disabled || busy ? .45 : pressed ? .7 : 1,
      })}><Text style={{ fontSize: 13, color, fontWeight: '700' }}>{label}</Text></Pressable>;
  };
  return <View style={{ gap: 10 }} testID="openpuck-advanced">
    {!devices.length && <Text style={hint}>Close Steam on this computer. Connect an OpenPuck or Valve receiver to manage linked controllers wirelessly, or plug a controller in by USB.</Text>}
    {button(devices.length ? 'Refresh pairings' : 'Read pairings', () => void run())}
    {!!message && <Text accessibilityLiveRegion="polite" style={{ ...hint, color: t.text }}>{message}</Text>}
    {devices.map(device => {
      const puck = device.kind === 'puck';
      const used = device.slots.filter(s => s.used);
      const key = deviceKey(device), open = expanded.includes(key);
      const label = pairingDeviceLabel(device), summary = pairingSlotSummary(device);
      const choice = puck ? receiver : controller;
      const pairingHint = choice?.device.id === device.id ? 'Pair in slot ' + choice.slot.slot : '';
      return <View key={key} style={{ backgroundColor: t.inset, borderRadius: 12 }}>
        <Pressable accessibilityRole="button" accessibilityLabel={label}
          accessibilityValue={{ text: pairingHint ? summary + ' · ' + pairingHint : summary }}
          aria-expanded={open} disabled={busy}
          onPress={() => setExpanded(previous => previous.includes(key)
            ? previous.filter(k => k !== key) : [...previous, key])}
          style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 9,
            minHeight: 48, paddingHorizontal: 12, paddingVertical: 10, opacity: pressed ? .7 : 1 })}>
          <Ionicons name={puck ? 'hardware-chip-outline' : 'game-controller-outline'} size={17} color={t.blue} />
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={{ color: t.text, fontWeight: '700', fontSize: 14 }}>{label}</Text>
            <Text style={{ ...hint, color: t.textDim }}>{summary}</Text>
            {!!pairingHint && <Text style={{ ...hint, color: t.green, fontWeight: '600' }}>{pairingHint}</Text>}
          </View>
          <Ionicons name={open ? 'chevron-down' : 'chevron-forward'} size={15} color={t.textFaint} />
        </Pressable>
        {open && <View style={{ paddingHorizontal: 12, paddingBottom: 12, gap: 8 }}>
          {device.via ? <Text style={hint}>Via {device.via} · slot {device.link_slot}</Text>
            : !!device.paired_receivers?.length && <Text style={hint}>Paired with {device.paired_receivers.map(id => id.slice(2)).join(', ')}</Text>}
          {device.slots.map(slot => {
            const selection = { device, slot }, target = { device: device.id, slot: slot.slot };
            const chosen = same(puck ? receiver : controller, selection);
            return <View key={slot.slot} style={{ gap: 7, borderTopColor: t.cardBorder, borderTopWidth: 1, paddingTop: 10 }}>
              <Text style={{ color: t.text, fontSize: 13, fontWeight: '600' }}>{pairingSlotLabel(device, slot.slot)}{slot.active ? puck ? ' · Live' : ' · Selected' : ''}</Text>
              {slot.used ? <>
                <Text style={hint}>{slot.name || 'Unnamed'}</Text>
                {device.restore_slot ? null : same(edit, selection) ? <>
                  <TextInput accessibilityLabel="Pairing name" value={name} autoCapitalize="none" autoCorrect={false}
                    maxLength={15} placeholder="Name (up to 15 characters)" placeholderTextColor={t.textFaint}
                    onChangeText={setName} style={{ color: t.text, padding: 10, borderWidth: 1, borderColor: t.blue, borderRadius: 8 }} />
                  {!pairingNameValid(name) && <Text style={hint}>Use 1–15 printable ASCII characters with no spaces at either end.</Text>}
                  <View style={row}>
                    {button('Save name', () => void run({ ...target, action: 'rename', name }, 'Rename ' + describe(selection) + ' to “' + name + '”?'), !pairingNameValid(name) || name === slot.name)}
                    {button('Cancel', () => setEdit(null))}
                  </View>
                </> : <View style={row}>
                  {button('Rename', () => { setEdit(selection); setName(slot.name); })}
                  {button('Forget', () => void run({ ...target, action: 'forget' }, describe(selection) + ' · ' + (slot.name || 'Unnamed') + '. This clears only this side. The other device will still remember the pairing.'), false, true)}
                </View>}
              </> : !chosen && !canPair(device) ? <Text style={hint}>Empty</Text> : button(chosen ? 'Selected' : 'Use empty slot', () => (puck ? setReceiver : setController)(chosen ? null : selection), false, false, chosen)}
            </View>;
          })}
          {!!device.restore_slot && <Text style={hint}>The swap stopped after one write. Restore the original pairing in slot {device.restore_slot} before editing.</Text>}
          {!puck && <View style={row}>
            {device.restore_slot ? button('Restore interrupted swap', () => void run(
              { device: device.id, slot: device.restore_slot!, action: 'restore' },
              'Restore slot ' + device.restore_slot + ' on ' + label + ' from this computer’s backup? The other slot will stay unchanged. Keep the controller connected.')) :
            !!used.length && button(used.length === 2 ? 'Swap slots' : 'Move to empty slot', () => void run(
              { device: device.id, slot: used[0].slot, action: 'swap' },
              'Exchange slots 1 and 2 on ' + pairingDeviceLabel(device) + '? Keep it powered on. Restart it to use the new order.'))}
            {button('Restart controller', () => void run({ device: device.id, slot: 1, action: 'reboot' },
              'Restart ' + pairingDeviceLabel(device) + '? It will disconnect briefly.'))}
          </View>}
        </View>}
      </View>;
    })}
    {(receiver || controller) && <View style={{ gap: 8 }}>
      <Text style={hint}>{receiver ? describe(receiver) : 'Select an empty receiver slot.'}</Text>
      <Text style={hint}>{controller ? describe(controller) : 'Select an empty controller slot.'}</Text>
      {receiver && controller && button('Pair selected slots', () => void run({
        action: 'pair', device: receiver.device.id, slot: receiver.slot.slot,
        controller: controller.device.id, controller_slot: controller.slot.slot,
      }, 'Pair ' + describe(receiver) + ' with ' + describe(controller) + '? Other slots stay unchanged.'))}
    </View>}
    <Text style={hint}>With the controller off, hold Steam + A + R1 for slot 1 or Steam + A + L1 for slot 2. Keep your original puck in its existing slot.</Text>
  </View>;
}
