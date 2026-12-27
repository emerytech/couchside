#!/usr/bin/env python3
"""OpenPuck device safety, protocol, auth and platform parity; synthetic USB fixtures.
Native USB IO still needs the physical Linux/Windows acceptance run.
"""
import ast
import http.client
import importlib.util
import json
from pathlib import Path
import struct
import sys
import tempfile
import threading
from http.server import ThreadingHTTPServer
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]

def load(name, path):
    spec = importlib.util.spec_from_file_location(name, ROOT/path)
    mod = importlib.util.module_from_spec(spec); sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod

linux = load('op_linux', 'agent/couchsided.py')
windows = load('op_windows', 'agent/win/couchsided-win.py')


def test_shared_implementation():
    """Single-file deployment requires copies; guard against two implementations drifting."""
    def nodes(path):
        tree = ast.parse((ROOT/path).read_text())
        return {n.name: ast.dump(n, include_attributes=False) for n in tree.body if isinstance(n, (ast.FunctionDef, ast.ClassDef))}
    a, b = nodes('agent/couchsided.py'), nodes('agent/win/couchsided-win.py')
    names = [n for n in a if n.startswith('_op_') or n in ('_OpUSB', '_OpHID', 'real_openpuck_flash') or n.startswith('_openpuck_') and n not in ('_openpuck_bootloader_mount', '_openpuck_state') or n in ('openpuck_latest', 'mock_openpuck_latest')]
    for n in names:
        assert a[n] == b[n], n


def test_status_and_pairing():
    for m in (linux, windows):
        p = bytearray(73); p[0] = 19; p[11] = 1; p[15:17] = (250).to_bytes(2, 'little')
        p[39:45] = b'0.9.40'; p[61:64] = bytes([1, 95, 47])
        info = m._op_status(p)
        assert info['build'] == '0.9.40' and info['new_reports'] == 250
        assert info['slots'][0] == {'slot': 1, 'connected': True, 'battery': 95, 'rssi': -47}
        try: m._op_status(b'bad')
        except ValueError: pass
        else: raise AssertionError('truncated status accepted')
        empty = lambda n: [{'slot': i, 'used': False, 'record': bytes(24)} for i in range(n)]
        pb, cb = empty(4), empty(2)
        plan = m._op_pair_plan('PUCK', 'CONTROLLER', pb, cb)
        assert plan['puck_record'][8:] == b'CONTROLLER'.ljust(16, b'\0')
        assert plan['puck_record'][:8] == plan['controller_record'][:8]
        # Existing unrelated pairing survives; use an empty second slot.
        cb[0] = {'slot': 0, 'used': True, 'record': b'12345678OTHER'.ljust(24, b'\0')}
        assert m._op_pair_plan('PUCK', 'CONTROLLER', pb, cb)['controller_slot'] == 1
        cb[1] = dict(cb[0], slot=1)
        try: m._op_pair_plan('PUCK', 'CONTROLLER', pb, cb)
        except ValueError: pass
        else: raise AssertionError('full controller pairing table accepted')
        # A user-editable label on either side can look exactly like a serial.
        for receiver, pad in ((True, False), (False, True), (True, True)):
            pb, cb = empty(4), empty(2)
            if receiver: pb[0] = dict(slot=0, used=True, record=b'12345678CONTROLLER'.ljust(24, b'\0'))
            if pad: cb[0] = dict(slot=0, used=True, record=b'ABCDEFGHPUCK'.ljust(24, b'\0'))
            try: m._op_pair_plan('PUCK', 'CONTROLLER', pb, cb)
            except ValueError as exc: assert 'Advanced pairing' in str(exc)
            else: raise AssertionError('editable name was trusted as a pairing')
        # Reuse the matching record even if a different row has a misleading name.
        pb[2] = dict(slot=2, used=True, record=b'ABCDEFGHCustom'.ljust(24, b'\0'))
        plan = m._op_pair_plan('PUCK', 'CONTROLLER', pb, cb)
        assert plan['puck_slot'] == 2 and plan['controller_slot'] == 0
        assert plan['puck_record'] == pb[2]['record'] and plan['controller_record'] == cb[0]['record']


def test_write_reboot_error_requires_complete_transfer():
    for m in (linux, windows):
        assert m._op_reboot_write_error(9, 512, 512, 'syncing', 'win32')
        assert not m._op_reboot_write_error(9, 0, 512, 'syncing', 'win32')
        assert not m._op_reboot_write_error(9, 512, 512, 'writing', 'win32')
        assert not m._op_reboot_write_error(9, 512, 512, 'syncing', 'linux')
        assert not m._op_reboot_write_error(13, 512, 512, 'syncing', 'win32')


def test_all_blocks_verified():
    m = linux
    n = 736
    data = b''.join(struct.pack('<8I', 0x0a324655, 0x9e5d5157, 0x2000, 0x26000+i*256,
                                 256, i, n, 0xada52840)+bytes(476)+struct.pack('<I', 0x0ab16f30) for i in range(n))
    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder)/'firmware.uf2'; path.write_bytes(data)
        assert m._op_validate_firmware(str(path))
        for offset, value in ((512+28, 0), (512+12, 0), (512+20, 0), (512+24, n-1), (512+8, 0x2001), (512+508, 0)):
            broken = bytearray(data); struct.pack_into('<I', broken, offset, value); path.write_bytes(broken)
            assert not m._op_validate_firmware(str(path)), offset


def test_rejections_and_locks():
    for m in (linux, windows):
        with patch.object(m, '_op_usb_inventory', side_effect=AssertionError('USB touched for rejected request')):
            for op, body in [('wipe', {}), ('inspect', {'path': '/dev/usb'}), ('test', {'serial': '../bad'}), ('pair', {'confirmation': []})]:
                assert m._op_action(op, body)[0] == 400
            m._OP_LOCK.acquire()
            try:
                assert m._op_action('inspect', {})[0] == 409
                assert not m.real_openpuck_flash()['ok']
            finally: m._OP_LOCK.release()
        assert m._op_action('pair', {'confirmation': 'X'*32})[1]['ok'] is False
        m._OP_PAIR_PLANS['E'*32] = {'expires': -1}
        with patch.object(m, '_op_usb_inventory', side_effect=AssertionError('expired plan touched USB')):
            assert not m._op_action('pair', {'confirmation': 'E'*32})[1]['ok']


def test_diagnostics_no_false_pass():
    m = linux
    p = bytearray(73); p[0] = 19
    class USB:
        def __init__(self, item): pass
        def request(self, command): return bytes(p)
        def close(self): pass
    with patch.object(m, '_op_one_puck', return_value={}), patch.object(m, '_OpUSB', USB), patch.object(m.time, 'sleep'):
        r = m._op_check('PUCK')
        assert r['usb_ok'] and not r['wireless_ok'] and r['active_samples'] == 0
        p[61] = 1; p[15] = 250
        assert m._op_check('PUCK')['wireless_ok']
        with patch.object(USB, 'request', side_effect=OSError('unplugged')):
            code, r = m._op_action('test', {'serial': 'PUCK'})
            assert code == 200 and not r['ok'] and 'usb_ok' not in r


def test_http_auth():
    for m in (linux, windows):
        class Handler(m.Handler):
            token = 'test-openpuck-token'
            mock = True
        server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            def req(op, body, token=None):
                c = http.client.HTTPConnection('127.0.0.1', server.server_port, timeout=5)
                headers = {'Content-Type': 'application/json'}
                if token: headers['Authorization'] = 'Bearer '+token
                c.request('POST', '/api/utilities/openpuck/device/'+op, json.dumps(body), headers)
                r = c.getresponse(); status = r.status; data = json.loads(r.read()); c.close()
                return status, data
            with patch.object(m, '_op_usb_inventory', side_effect=AssertionError('mock touched USB')):
                for token in (None, 'wrong'):
                    assert req('inspect', {}, token)[0] == 401
                    assert req('pairings', {}, token)[0] == 401
                    assert req('edit_pairing', {}, token)[0] == 401
                snapshot = req('pairings', {}, Handler.token)[1]
                assert snapshot['ok'] and 'record' not in json.dumps(snapshot)
                change = dict(confirmation=snapshot['confirmation'], action='rename',
                              device='p:TESTPUCK', slot=1, name='Living room TV')
                assert req('edit_pairing', change, Handler.token)[1]['ok']
                assert not req('edit_pairing', change, Handler.token)[1]['ok']
                assert req('inspect', {}, Handler.token)[1]['serial'] == 'TESTPUCK'
                assert req('inspect', {'path': 'bad'}, Handler.token)[0] == 400
                assert req('wipe', {}, Handler.token)[0] == 400
                assert req('prepare_pair', {'serial': 'TESTPUCK'}, Handler.token)[1]['confirmation']
        finally:
            server.shutdown(); server.server_close()


def test_pair_commit_and_partial_failure():
    for m in (linux, windows):
        with tempfile.TemporaryDirectory() as folder:
            state = {'puck': bytes([1, 0])+bytes(96), 'controller': [bytes(24), bytes(24)],
                     'wireless': b'\x00', 'writes': [], 'hid_writes': [], 'fail': False}
            class USB:
                def __init__(self, item): pass
                def request(self, command, marker=0xa5): return state['puck']
                def transfer(self, raw):
                    state['writes'].append(bytes(raw))
                    if raw[0] == 0x0d:
                        p = bytearray(state['puck']); slot = raw[1]; p[1] |= 1 << slot
                        p[2+24*slot:26+24*slot] = raw[3:]; state['puck'] = bytes(p)
                def close(self): pass
            class HID:
                def __init__(self, item): pass
                def command(self, op, data=b'', read=False):
                    if op == 0xae: return b'\x01CONTROLLER\0'
                    key = data.split(b'\0', 1)[0]
                    if op == 0xed:
                        if key == b'user/wireless_transport': return state['wireless']
                        return state['controller'][1 if key == b'esb/bond_2' else 0]
                    if op == 0xee:
                        state['hid_writes'].append(key)
                        if state['fail']: raise OSError('controller unplugged during write')
                        value = data[len(key)+1:]
                        if key == b'user/wireless_transport': state['wireless'] = value
                        else: state['controller'][1 if key == b'esb/bond_2' else 0] = value
                    return b''
                def close(self): pass
            with patch.object(m, '_OpUSB', USB), patch.object(m, '_OpHID', HID), \
                    patch.object(m, '_op_usb_inventory', return_value=[{'pid': 0x1304, 'serial': 'PUCK'}, {'pid': 0x1301, 'serial': 'CONTROLLER'}]), \
                    patch.object(m, '_openpuck_cache_path', return_value=str(Path(folder)/'firmware.uf2')):
                _, prepared = m._op_action('prepare_pair', {'serial': 'PUCK'})
                assert prepared['ok'] and state['writes'] == []
                token = prepared['confirmation']
                _, result = m._op_action('pair', {'confirmation': token})
                assert result['ok'], result
                assert state['writes'][-1] == bytes([0x0e, 0xff])
                assert state['controller'][0][8:] == b'PUCK'.ljust(16, b'\0')
                assert not any(state['controller'][1])
                assert m._op_action('pair', {'confirmation': token})[1]['ok'] is False
                backups = list((Path(folder)/'pairing-backups').glob('*.json'))
                assert len(backups) == 1
                assert backups[0].stat().st_mode & 0o777 == 0o600
                assert not {'puck_record', 'controller_record', 'before_puck', 'before_controller'} & (set(result) | set(prepared))
                # Selecting a shared pairing must not rewrite either device's bond.
                _, prepared = m._op_action('prepare_pair', {'serial': 'PUCK'})
                state['hid_writes'].clear()
                writes = list(state['writes'])
                assert m._op_action('pair', {'confirmation': prepared['confirmation']})[1]['ok']
                assert state['writes'] == writes + [bytes([0x0e, 0xff])]
                assert state['hid_writes'] == [b'user/wireless_transport']
                # A change after preview is refused before any mutation.
                _, prepared = m._op_action('prepare_pair', {'serial': 'PUCK'})
                state['controller'][1] = b'12345678OTHER'.ljust(24, b'\0')
                writes = len(state['writes'])
                assert not m._op_action('pair', {'confirmation': prepared['confirmation']})[1]['ok']
                assert len(state['writes']) == writes
                state['puck'] = bytes([1, 0])+bytes(96)
                state['controller'][0] = bytes(24)
                # Mid-pair loss leaves an explicit incomplete result and a backup.
                _, prepared = m._op_action('prepare_pair', {'serial': 'PUCK'})
                state['fail'] = True
                _, result = m._op_action('pair', {'confirmation': prepared['confirmation']})
                assert not result['ok'] and 'incomplete' in result['error']
                assert len(list((Path(folder)/'pairing-backups').glob('*.json'))) == 3
                assert state['writes'][-1][0] == 0x0d  # no commit after failed controller write



def test_advanced_pairings():
    for m in (linux, windows):
        empty = bytes(24)
        def bond(n, label):
            return bytes([n])*8 + label.ljust(16, b'\0')
        receiver = [empty, empty, bond(9, b'Living room'), empty]
        wired = [bond(7, b'Valve'), empty]
        radio = [bond(9, b'Couchside'), empty]
        writes, opened = [], []
        class HID:
            fail = False
            interrupt_swap = False
            def __init__(self, item):
                self.slot = item.get('receiver_path')
                self.rows = wired if self.slot is None else radio
                opened.append(self)
            def close(self):
                opened.remove(self)
            def command(self, op, data=b'', read=False, rid=1):
                if not read:
                    writes.append((op, rid, self.slot))
                if rid == 2:
                    if op == 0xae: return b'\x01PUCK'
                    if op == 0xb4: return b'\x02' if self.slot == 2 else b'\x01'
                    if op == 0xa3: return receiver[self.slot]
                    assert op == 0xa2
                    if not HID.fail: receiver[self.slot] = data
                    return b''
                if op == 0xae: return b'\x01' + (b'PAD' if self.slot is None else b'AIRPAD')
                if op == 0x95:
                    assert data == (b'' if self.slot is None else b'\x52\xaf\x27\xa4')
                    return b''
                if data == m._OP_TRANSPORT: return b'\x02'
                key = data.split(b'\0')[0] + b'\0'
                i = m._OP_BOND_NAMES.index(key)
                if op == 0xed: return self.rows[i]
                if op == 0xee: self.pending = data[len(key):]
                elif op == 0xef:
                    self.rows[i] = self.pending
                    if HID.interrupt_swap:
                        HID.interrupt_swap = False
                        raise OSError('USB unplugged after commit')
                else: raise AssertionError(op)
                return b''
        items = [{'pid': 0x1305, 'serial': 'PUCK'}, {'pid': 0x1302, 'serial': 'PAD'}]
        with tempfile.TemporaryDirectory() as folder, patch.object(m, '_OpHID', HID), \
                patch.object(m, '_op_usb_inventory', return_value=items), patch.object(m.time, 'sleep'), \
                patch.object(m, '_op_receiver_paths', return_value=[(i, i) for i in [2, 0, 3, 1]]), \
                patch.object(m, '_openpuck_cache_path', return_value=str(Path(folder)/'firmware.uf2')):
            def snapshot():
                code, r = m._op_action('pairings', {})
                assert code == 200 and r['ok'] and not opened
                assert 'record' not in json.dumps(r) and 'key' not in json.dumps(r)
                return r
            def edit(action, device, slot, token=None, **fields):
                code, r = m._op_action('edit_pairing', dict(action=action, device=device, slot=slot,
                                        confirmation=token or snapshot()['confirmation'], **fields))
                assert code == 200 and not opened
                return r
            s = snapshot()
            assert [d['id'] for d in s['devices']] == ['p:PUCK', 'r:PUCK:3', 'u:PAD']
            assert s['devices'][1]['slots'][0]['name'] == 'Couchside'
            assert s['devices'][1]['paired_receivers'] == ['p:PUCK']
            assert s['devices'][2]['paired_receivers'] == []
            token = s['confirmation']
            request = dict(action='rename', device='p:PUCK', slot=3, name='TV', confirmation=token)
            for extra in [dict(slot=True), dict(slot=0), dict(slot=5), dict(action='swap'), dict(device=[]),
                          dict(name='  '), dict(name='a'*16), dict(name='bad\n'), dict(path='usb'), dict(confirmation=[])]:
                assert m._op_action('edit_pairing', dict(request, **extra))[0] == 400
            receiver[0] = bond(1, b'New')
            assert 'changed' in edit('forget', 'p:PUCK', 3, token)['error']
            assert 'expired' in edit('forget', 'p:PUCK', 3, token)['error']
            token = snapshot()['confirmation']
            m._OP_EDIT_PLANS[token]['expires'] = 0
            assert 'expired' in edit('forget', 'p:PUCK', 3, token)['error']
            assert not edit('pair', 'p:PUCK', 1, controller='u:PAD', controller_slot=2)['ok']
            assert not edit('pair', 'p:PUCK', 2, controller='r:PUCK:3', controller_slot=2)['ok']
            assert not writes
            assert edit('rename', 'p:PUCK', 3, name='Den')['ok']
            assert receiver[2] == bond(9, b'Den')
            assert edit('rename', 'r:PUCK:3', 1, name='TV')['ok']
            assert radio[0] == bond(9, b'TV')
            assert edit('reboot', 'r:PUCK:3', 1)['ok']
            assert edit('swap', 'r:PUCK:3', 1)['ok']
            assert radio == [empty, bond(9, b'TV')]
            assert edit('pair', 'p:PUCK', 4, controller='u:PAD', controller_slot=2)['ok']
            assert wired[0] == bond(7, b'Valve') and wired[1][:8] == receiver[3][:8] != bytes(8)
            original, others = wired[:], (receiver[:], radio[:])
            journal = Path(m._op_swap_path('PAD'))
            for source in (1, 2):
                HID.interrupt_swap = True
                assert 'incomplete' in edit('swap', 'u:PAD', source)['error']
                assert wired == [original[source-1]] * 2 and journal.is_file()
                pending = journal.read_bytes()
                old = snapshot()['confirmation']
                usb = items.pop()
                assert not any(d['id'] == 'u:PAD' for d in snapshot()['devices'])
                m._OP_EDIT_PLANS.clear()  # restart with only the disk journal
                items.append(usb)
                target = 3-source
                s = snapshot()
                assert s['devices'][-1]['restore_slot'] == target
                assert all(r.hex() not in json.dumps(s) for r in original)
                previous = len(writes)
                assert not edit('restore', 'u:PAD', target, old)['ok']
                assert not edit('restore', 'u:PAD', source)['ok']
                assert not edit('forget', 'u:PAD', source)['ok']
                assert not edit('swap', 'u:PAD', source)['ok']
                token = s['confirmation']
                journal.write_bytes(b'broken')
                assert not edit('restore', 'u:PAD', target, token)['ok']
                assert 'restore_slot' not in snapshot()['devices'][-1]
                damaged = json.loads(pending)
                damaged['records'][target-1] = bond(5, b'Other').hex()
                journal.write_text(json.dumps(damaged))
                assert not edit('restore', 'u:PAD', target)['ok']
                journal.write_bytes(pending)
                token = snapshot()['confirmation']
                duplicate = wired[target-1]
                wired[target-1] = bond(3, b'Other')
                assert not edit('restore', 'u:PAD', target, token)['ok']
                assert not edit('restore', 'u:PAD', target)['ok']
                assert 'restore_slot' not in snapshot()['devices'][-1]
                wired[target-1] = duplicate
                assert len(writes) == previous
                assert edit('restore', 'u:PAD', target)['ok']
                assert writes[previous:] == [(0xee, 1, None), (0xef, 1, None)]
                assert wired == original and (receiver, radio) == others and not journal.exists()
                assert not edit('restore', 'u:PAD', target)['ok']
            assert edit('swap', 'u:PAD', 1)['ok']
            assert not journal.exists()
            assert wired[1] == bond(7, b'Valve')
            assert edit('forget', 'u:PAD', 1)['ok']
            assert wired[0] == empty and receiver[3] != empty
            assert edit('forget', 'p:PUCK', 4)['ok']
            assert receiver[3] == empty
            HID.fail = True
            previous = len(writes)
            assert 'incomplete' in edit('pair', 'p:PUCK', 4, controller='u:PAD', controller_slot=1)['error']
            assert writes[previous:] == [(0xa2, 2, 3)] and wired[0] == empty
            assert all(f.stat().st_mode & 0o777 == 0o600 for f in (Path(folder)/'pairing-backups').glob('*.json'))
            pb = [dict(slot=2, used=True, record=receiver[2])]
            cb = [dict(slot=1, used=True, record=radio[1])]
            plan = m._op_pair_plan('PUCK', 'AIRPAD', pb, cb)
            assert plan['puck_record'] == receiver[2] and plan['controller_record'] == radio[1]
            radio[1] = bond(8, b'Other')
            s = snapshot()
            assert len(s['devices']) == 2 and s['notices']
            with patch.object(m, '_op_receiver_paths', return_value=[(0, 0)]):
                assert [d['id'] for d in snapshot()['devices']] == ['u:PAD']


def test_radio_query_retries_get_only():
    for m in (linux, windows):
        calls = []
        class Native:
            def feature(self, buf, receive):
                calls.append(receive)
                if receive:
                    if len(calls) == 2: raise OSError('RF not ready')
                    if len(calls) == 4: buf[:4] = b'\x01\xed\x01\x03'
        hid = m._OpHID.__new__(m._OpHID)
        hid.native, hid.item = Native(), {'receiver_path': 'relay'}
        with patch.object(m.time, 'sleep'):
            assert hid.command(0xed, m._OP_TRANSPORT, True) == b'\x03'
        assert calls == [False, True, True, True]


def test_flash_identity_and_firmware():
    for m in (linux, windows):
        serial = 'FXB99602FFFFF'
        assert m._op_serial_from_device_id('ABCDE12300121edc') == serial
        assert m._op_flash_query('') == ('pinned', None)
        assert m._op_flash_query('variant=latest&expected_serial='+serial) == ('latest', serial)
        for query in ('expected_serial=', 'expected_serial=ABC&expected_serial=DEF',
                      'expected_serial=%2Ftmp', 'variant=latest&variant=pinned'):
            try:
                m._op_flash_query(query)
            except ValueError:
                continue
            assert False, query
        for reported, build, dirty, expected in (
                (serial, '0.9.40', False, True), ('DIFFERENT', '0.9.40', False, False),
                (serial, '0.9.39', False, False), (serial, '0.9.40', True, False)):
            with patch.object(m, '_op_inspect', return_value=dict(serial=reported, build=build, dirty=dirty)) as probe:
                assert m._op_confirm_return(serial, 'v0.9.40') == expected
                probe.assert_called_once_with(serial)
        with patch.object(m, '_op_inspect', side_effect=OSError('not ready')):
            assert not m._op_confirm_return(serial, '0.9.40')


def test_flash_physical_mount():
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp).resolve()
        usb = root / 'usb'
        disk = usb / 'if' / 'block' / 'sda'
        disk.mkdir(parents=True)
        for node in (root, usb):
            (node / 'idVendor').touch()
            (node / 'idProduct').touch()
        (root / 'serial').write_text('0000000000000000')
        (usb / 'serial').write_text('abcd1234abcd1234\n')
        with patch.object(linux.sys, 'platform', 'linux'), patch.object(linux.os.path, 'realpath', return_value=str(disk)):
            assert linux._op_dfu_id(tmp) == 'ABCD1234ABCD1234'
            (usb / 'serial').unlink()
            try:
                linux._op_dfu_id(tmp)
            except OSError:
                pass
            else:
                assert False, 'fell back to hub serial'
    with patch.object(windows.sys, 'platform', 'win32'), patch.object(
            windows.subprocess, 'check_output', return_value=b'abcd1234abcd1234\r\n') as ps:
        assert windows._op_dfu_id('E:\\') == 'ABCD1234ABCD1234'
        assert "DeviceID='E:'" in ps.call_args.args[0][-1] and ps.call_args.kwargs['timeout'] == 8
        try:
            windows._op_dfu_id('E:\\subfolder')
        except ValueError:
            pass
        else:
            assert False, 'non-root accepted'
        ps.assert_called_once()


if __name__ == '__main__':
    for fn in (test_shared_implementation, test_status_and_pairing, test_all_blocks_verified, test_write_reboot_error_requires_complete_transfer,
               test_rejections_and_locks, test_diagnostics_no_false_pass, test_pair_commit_and_partial_failure, test_http_auth,
               test_advanced_pairings, test_radio_query_retries_get_only, test_flash_identity_and_firmware, test_flash_physical_mount):
        fn(); print('PASS', fn.__name__)
