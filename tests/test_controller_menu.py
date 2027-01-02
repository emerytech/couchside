#!/usr/bin/env python3
"""Phone controller choices, the Steam adapter, and local transport. No devices."""

import asyncio
import base64
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import unittest
from unittest.mock import AsyncMock, Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "agent"))
import controller_menu as menu


ALICE, BOB = "a" * 64, "b" * 64
PAGE = "/devtools/page/TEST-1"
STEAM = dict(handle=7, seat=3, vendor=0x28de, product=0x1302, id=0,
             serial="TEST-pad", wireless=True, noBT=True)
HANDHELD = dict(STEAM, handle=15, seat=0, serial="FXA99602AAAAA", wireless=False, noBT=False)
XBOX = dict(STEAM, handle=2, seat=1, vendor=0x45e, product=0x28e, serial="TEST-Xbox")


class Menus(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.object(menu, "_menus", {}))
        self.target = self.enterContext(patch.object(menu, "_target", return_value=PAGE))
        self.virtual = self.enterContext(patch.object(menu, "_virtual_serials", return_value={HANDHELD["serial"]}))
        self.state = dict(pads=[XBOX, STEAM, HANDHELD], identify=True, power=True, swap=True)
        self.steam = self.enterContext(patch.object(menu, "_steam", return_value=self.state))

    def rejected(self, status, fn, *args):
        with self.assertRaises(menu.Error) as caught:
            fn(*args)
        self.assertEqual(caught.exception.status, status)
        self.assertNotIn("TEST-", caught.exception.message)

    def test_anonymous_order_and_all_occupied_pairs(self):
        data = menu.roster(ALICE)
        self.assertEqual([(r["player"], r["kind"]) for r in data["rows"]],
                         [(1, "portal"), (2, "xbox"), (4, "steam")])
        self.assertEqual([(r["a"], r["b"]) for r in data["swaps"]], [(1, 2), (1, 4), (2, 4)])
        self.assertEqual([bool(r["power"]) for r in data["rows"]], [False, False, True])
        self.assertEqual([bool(r["identify"]) for r in data["rows"]], [False, True, True])
        self.assertEqual([bool(r["find"]) for r in data["rows"]], [False, False, True])
        for row in data["rows"]:
            self.assertEqual(set(row), {"player", "kind", "identify", "power", "find"})
        for key in ("TEST-", "FXA99602", "handle", "serial", ALICE):
            self.assertNotIn(key, json.dumps(data))
        tokens = ([r["identify"] for r in data["rows"] if r["identify"]] + [data["rows"][2]["power"], data["rows"][2]["find"]] +
                  [r["token"] for r in data["swaps"]])
        self.assertEqual(len(set(tokens)), 7)
        for tok in tokens:
            self.assertRegex(tok, "^[a-f0-9]{32}$")
        self.steam.return_value = True
        self.assertEqual(menu.perform(ALICE, "swap", data["swaps"][2]["token"]), {"ok": True})
        self.assertEqual(self.steam.call_args.args[:5], (PAGE, "swap", self.state["pads"], 1, 3))

    def test_find_needs_identify_but_not_turn_off_and_only_physical_wireless_steam(self):
        self.state.update(pads=[STEAM], power=False)
        row, = menu.roster(ALICE)["rows"]
        self.assertTrue(row["find"])
        self.assertEqual(row["power"], "")
        self.state.update(identify=False, power=True)
        row, = menu.roster(ALICE)["rows"]
        self.assertFalse(row["find"])
        self.assertTrue(row["power"])
        self.state["identify"] = True
        for pad in (HANDHELD, XBOX, dict(STEAM, noBT=False), dict(STEAM, wireless=False),
                    dict(STEAM, product=0x1303), dict(STEAM, serial=""), dict(STEAM, serial="fxa99602test"),
                    dict(STEAM, serial=HANDHELD["serial"])):
            self.state["pads"] = [pad]
            row, = menu.roster(ALICE)["rows"]
            self.assertEqual(row["find"], "")

    def test_find_five_distinct_pulses_only_on_request_same_snapshot(self):
        self.steam.side_effect = lambda path, op, *args: self.state if op == "list" else True
        with patch.object(menu.time, "monotonic", return_value=10) as clock:
            data = menu.roster(ALICE)
            token = data["rows"][2]["find"]
            used = set()
            for index in range(5):
                # The initial roster is valid until 40. The first request is
                # at 39, so the ten-second search window extends to 49.
                clock.return_value = 39 + index * 2
                self.assertRegex(token, "^[a-f0-9]{32}$")
                self.assertNotIn(token, used)
                used.add(token)
                self.assertEqual(self.steam.call_count, index + 1)
                result = menu.perform(ALICE, "find", token)
                self.assertEqual(result, {"ok": True, "next": result["next"]})
                token = result["next"]
                self.assertEqual(self.steam.call_count, index + 2)
                self.assertEqual(self.steam.call_args.args,
                                 (PAGE, "find", self.state["pads"], 3, None, 40 if not index else 49))
                self.assertEqual(self.virtual.call_count, index + 2)
            self.assertEqual(token, "")
            self.assertNotIn(ALICE, menu._menus)
            for token in used:
                self.rejected(409, menu.perform, ALICE, "find", token)
            self.assertEqual(self.steam.call_count, 6)

    def test_find_expiry_early_pulse_replay_or_changed_action(self):
        self.steam.side_effect = lambda path, op, *args: self.state if op == "list" else True
        with patch.object(menu.time, "monotonic", return_value=100) as clock:
            for elapsed, action, replay in ((1, "find", False), (10, "find", False), (2, "find", True),
                                             (2, "power", False), (2, "identify", False), (2, "swap", False)):
                with self.subTest(elapsed=elapsed, action=action, replay=replay):
                    clock.return_value = 100
                    initial = menu.roster(ALICE)["rows"][2]["find"]
                    first = menu.perform(ALICE, "find", initial)
                    self.steam.reset_mock()
                    clock.return_value += elapsed
                    self.rejected(409, menu.perform, ALICE, action, initial if replay else first["next"])
                    clock.return_value += 2
                    self.rejected(409, menu.perform, ALICE, "find", first["next"])
                    self.steam.assert_not_called()

    def test_find_same_owner_only_and_stops_on_other_operations(self):
        self.steam.side_effect = lambda path, op, *args: self.state if op == "list" else True
        with patch.object(menu.time, "monotonic", return_value=100) as clock:
            token = menu.roster(ALICE)["rows"][2]["find"]
            successor = menu.perform(ALICE, "find", token)["next"]
            clock.return_value += 2
            self.rejected(409, menu.perform, BOB, "find", successor)
            self.assertTrue(menu.perform(ALICE, "find", successor)["next"])
            for op in ("swap", "power", "identify", "find", "refresh"):
                with self.subTest(op=op):
                    token = menu.roster(ALICE)["rows"][2]["find"]
                    successor = menu.perform(ALICE, "find", token)["next"]
                    if op == "refresh":
                        menu.roster(ALICE)
                    else:
                        data = menu.roster(BOB)
                        choice = data["swaps"][0]["token"] if op == "swap" else data["rows"][2][op]
                        menu.perform(BOB, op, choice)
                    clock.return_value += 2
                    self.steam.reset_mock()
                    self.rejected(409, menu.perform, ALICE, "find", successor)
                    self.steam.assert_not_called()

    def test_find_checks_virtual_serial_session_and_steam_on_every_pulse(self):
        for change in ("virtual", "session", "unverified", "timeout"):
            with self.subTest(change=change), patch.object(menu.time, "monotonic", return_value=100) as clock:
                self.target.return_value = PAGE
                self.virtual.return_value = set()
                self.steam.side_effect = [self.state, True]
                token = menu.roster(ALICE)["rows"][2]["find"]
                successor = menu.perform(ALICE, "find", token)["next"]
                clock.return_value += 2
                self.steam.reset_mock()
                self.steam.side_effect = [TimeoutError("TEST-private")] if change == "timeout" else [False]
                if change == "virtual":
                    self.virtual.return_value = {STEAM["serial"]}
                if change == "session":
                    self.target.return_value = PAGE + "-changed"
                self.rejected(409, menu.perform, ALICE, "find", successor)
                self.rejected(409, menu.perform, ALICE, "find", successor)
                self.assertEqual(self.steam.call_count, 1 if change in ("unverified", "timeout") else 0)

    def test_xbox_one_models_and_compatible_pad_have_the_xbox_icon(self):
        for product in (0x028e, 0x02d1, 0x02dd, 0x02e0, 0x02e3, 0x02ea, 0x02fd, 0x0b00, 0x0b12, 0x02d5):
            with self.subTest(product=product):
                self.state.update(pads=[dict(XBOX, product=product)])
                row, = menu.roster(ALICE)["rows"]
                self.assertEqual(row["kind"], "other" if product == 0x02d5 else "xbox")
                self.assertFalse(row["power"])

    def test_no_portal_required_and_no_features_assumed(self):
        self.state.update(pads=[STEAM, XBOX], identify=False, power=False, swap=False)
        self.assertEqual(menu.roster(ALICE), dict(rows=[
            dict(player=2, kind="xbox", identify="", power="", find=""),
            dict(player=4, kind="steam", identify="", power="", find="")], swaps=[]))
        self.state.update(pads=[])
        self.assertEqual(menu.roster(ALICE), dict(rows=[], swaps=[]))

    def test_invalid_owner_token_or_action_cannot_reach_steam(self):
        for owner in (None, 12, "bob", "", "g"*64):
            self.rejected(403, menu.roster, owner)
        for action, token in (("bogus", "a"*32), ("swap", 2), ("identify", None),
                              ("power", "a"*33), ("identify", "a"*32+"\n")):
            self.rejected(400, menu.perform, ALICE, action, token)
        self.rejected(409, menu.perform, ALICE, "identify", "e"*32)
        self.target.assert_not_called()
        self.steam.assert_not_called()

    def test_scoped_to_owner_action_and_refresh(self):
        old = menu.roster(ALICE)["rows"][2]
        cur = menu.roster(ALICE)["rows"][2]
        self.rejected(409, menu.perform, BOB, "power", cur["power"])
        self.rejected(409, menu.perform, ALICE, "power", old["power"])
        row = menu.roster(ALICE)["rows"][2]
        self.rejected(409, menu.perform, ALICE, "identify", row["power"])
        self.rejected(409, menu.perform, ALICE, "power", row["power"])
        self.assertEqual(self.steam.call_count, 3)

    def test_mutation_invalidates_other_phones_and_never_retries(self):
        old = menu.roster(BOB)["swaps"][0]["token"]
        choice = menu.roster(ALICE)["rows"][2]["power"]
        self.steam.side_effect = TimeoutError("TEST-private")
        self.rejected(409, menu.perform, ALICE, "power", choice)
        self.rejected(409, menu.perform, ALICE, "power", choice)
        self.rejected(409, menu.perform, BOB, "swap", old)
        self.assertEqual(self.steam.call_count, 3)

    def test_handheld_can_swap_but_cannot_signal_or_power_off(self):
        for product in (0x1302, 0x1303):
            with self.subTest(product=product):
                self.virtual.return_value = {"TEST-virtual"}
                self.state["pads"] = [dict(HANDHELD, product=product, serial="TEST-virtual"), STEAM]
                listing = menu.roster(ALICE)
                self.assertEqual(listing["rows"][0], dict(player=1, kind="portal", identify="", power="", find=""))
                self.assertTrue(listing["rows"][1]["identify"])
                self.assertEqual([(s["a"], s["b"]) for s in listing["swaps"]], [(1, 4)])

    def test_ambiguous_or_changed_virtual_pad_cannot_be_powered_off(self):
        self.state["pads"] = [dict(HANDHELD, wireless=True, noBT=True)]
        self.virtual.return_value = set()
        row = menu.roster(ALICE)["rows"][0]
        self.assertEqual((row["kind"], row["power"], row["identify"]), ("other", "", ""))
        self.state["pads"] = [STEAM]
        stale = menu.roster(ALICE)["rows"][0]["power"]
        self.virtual.return_value = {STEAM["serial"]}
        self.rejected(409, menu.perform, ALICE, "power", stale)
        self.assertEqual(self.steam.call_count, 2)

    def test_expiry_busy_and_target_change(self):
        with patch.object(menu.time, "monotonic", return_value=100) as clock:
            token = menu.roster(ALICE)["rows"][2]["identify"]
            clock.return_value = 130
            self.rejected(409, menu.perform, ALICE, "identify", token)
        with menu._lock:
            self.rejected(409, menu.roster, ALICE)
        token = menu.roster(ALICE)["rows"][2]["identify"]
        self.target.return_value = PAGE + "-restarted"
        self.rejected(409, menu.perform, ALICE, "identify", token)
        self.assertEqual(self.steam.call_count, 2)

    def test_bad_roster_loses_prior_choices_and_hides_exceptions(self):
        token = menu.roster(ALICE)["rows"][2]["identify"]
        self.state["pads"] = [STEAM, STEAM]
        self.rejected(503, menu.roster, ALICE)
        self.rejected(409, menu.perform, ALICE, "identify", token)
        self.steam.side_effect = ValueError("TEST-private Steam error")
        self.rejected(503, menu.roster, ALICE)


class LocalTransport(unittest.TestCase):
    def test_discovery_loopback_only_and_exactly_one_target(self):
        client = self.enterContext(patch.object(menu.http.client, "HTTPConnection"))
        conn = client.return_value
        reply = conn.getresponse.return_value.__enter__.return_value
        tab = dict(title="SharedJSContext", webSocketDebuggerUrl="ws://localhost:8080"+PAGE)
        reply.status = 200
        reply.read.return_value = json.dumps([tab]).encode()
        self.assertEqual(menu._target(), PAGE)
        client.assert_called_once_with("127.0.0.1", 8080, timeout=.65)
        conn.request.assert_called_once_with("GET", "/json")
        conn.close.assert_called_once()
        for tabs in ([], [tab, tab], [dict(tab, title="Other")],
                     *([dict(tab, webSocketDebuggerUrl=url)] for url in (
                         "ws://remote:8080"+PAGE, "ws://127.0.0.1:8123"+PAGE,
                         "ws://localhost:8080"+PAGE+"?foo", "ws://localhost:8080"+PAGE+"/other"))):
            reply.read.return_value = json.dumps(tabs).encode()
            with self.assertRaises(ValueError):
                menu._target()
        reply.status = 302
        reply.read.return_value = json.dumps([tab]).encode()
        with self.assertRaises(ValueError):
            menu._target()

    def test_cdp_handshake_framing_and_static_program(self):
        async def test():
            reader, writer = asyncio.StreamReader(), Mock(drain=AsyncMock())
            calls = []

            def send(data):
                if data.startswith(b"GET "):
                    self.assertTrue(data.startswith(b"GET /devtools/page/TEST-1 HTTP/1.1\r\n"))
                    key = data.split(b"Sec-WebSocket-Key: ")[1].split(b"\r\n")[0]
                    accept = base64.b64encode(hashlib.sha1(key + menu._GUID.encode()).digest())
                    reader.feed_data(b"HTTP/1.1 101 Switching Protocols\r\nSec-WebSocket-Accept: " +
                                     accept + b"\r\n\r\n")
                    return
                self.assertEqual(data[0], 0x81)
                self.assertTrue(data[1] & 0x80)
                off = 4 if data[1] & 0x7f == 126 else 2
                raw = bytes(byte ^ data[off + i % 4] for i, byte in enumerate(data[off+4:]))
                calls.append(json.loads(raw))
                result = dict(type="function", objectId="TEST-object") if len(calls) == 1 else dict(value=True)
                msg = json.dumps(dict(id=len(calls), result=dict(result=result))).encode()
                reader.feed_data(bytes([0x81, len(msg)]) + msg)

            writer.write.side_effect = send
            with patch.object(asyncio, "open_connection", return_value=(reader, writer)) as connect:
                self.assertTrue(await menu._invoke(PAGE, "swap", [STEAM, XBOX], 3, 1, float("inf")))
                connect.assert_awaited_once_with("127.0.0.1", 8080, limit=16384)
            writer.close.assert_called_once()
            self.assertEqual([c["method"] for c in calls], ["Runtime.evaluate", "Runtime.callFunctionOn"])
            self.assertEqual(calls[0]["params"]["expression"], menu._ADAPTER)
            self.assertEqual([v["value"] for v in calls[1]["params"]["arguments"]][:4],
                             ["swap", [STEAM, XBOX], 3, 1])
        asyncio.run(test())


class SteamAdapter(unittest.TestCase):
    def test_real_program_with_mock_steam(self):
        # Node is a test runner only. The shipping script runs inside Steam.
        program = r"""
const assert = require('node:assert/strict');
const adapter = """ + menu._ADAPTER + r""";
const fields = {unVendorID:0x28de, unProductID:0x1302, bWireless:true, bBluetooth:false, bRemoteDevice:false};
const wireless = {...fields, nXInputIndex:3, nControllerIndex:42, strSerialNumber:'TEST-physical'};
const xbox = {...fields, nXInputIndex:0, nControllerIndex:17, strSerialNumber:'TEST-X',
              unVendorID:0x045e, unProductID:0x028e, bWireless:false};
const other = {...fields, nXInputIndex:1, nControllerIndex:23, strSerialNumber:'', unUniqueID:67,
               unVendorID:1, unProductID:2};
const portal = {...fields, nXInputIndex:2, nControllerIndex:9, strSerialNumber:'FXA99602BBBBB',
                 bWireless:false, bBluetooth:true};
const reset = () => [xbox, wireless, other, portal].map(c => ({...c}));
let pads = reset(), called = [];
const ControllerStore = {
  GetControllers: () => pads,
  GetController: handle => pads.find(c => c.nControllerIndex === handle)
};
const SteamClient = {Input:{
  IdentifyController(handle) { called.push(['identify', handle]) },
  SwapControllerOrder(a,b) {
    called.push(['swap', a, b]);
    for (const c of pads)
      c.nXInputIndex = c.nXInputIndex === a ? b : c.nXInputIndex === b ? a : c.nXInputIndex;
  },
  TurnOffController(handle) {
    called.push(['power', handle]);
    pads = pads.filter(c => c.nControllerIndex !== handle);
  }
}};
const now = Date.now() + 30000;
global.setTimeout = fn => fn();
(async () => {
  const list = () => adapter('list');
  const initial = (await list()).pads;
  const snap = () => JSON.parse(JSON.stringify(initial));
  assert.equal(initial.length, 4);
  pads.reverse();
  const turnOff = SteamClient.Input.TurnOffController;
  delete SteamClient.Input.TurnOffController;
  assert.equal(await adapter('find', snap(), 3, null, now), true);
  assert.deepEqual(called, [['identify',42]]);
  called = [];
  SteamClient.Input.TurnOffController = turnOff;
  assert.equal(await adapter('identify', snap(), 3, null, now), true);
  assert.equal(await adapter('swap', snap(), 0, 3, now), true);
  assert.deepEqual(called, [['identify',42], ['swap',0,3]]);
  assert.equal(await adapter('power', snap(), 3, null, now), false);
  const swapped = (await list()).pads;
  assert.equal(await adapter('power', swapped, 0, null, now), true);
  assert.deepEqual(called.pop(), ['power',42]);
  assert.equal(pads.length, 3);
  called = [];
  pads = reset();
  assert.equal(await adapter('swap', snap(), 0, 0, now), false);
  assert.equal(await adapter('identify', snap(), 0, null, 1), false);
  assert.equal(await adapter('power', snap(), 2, null, now), false);
  assert.equal(await adapter('power', snap(), 0, null, now), false);
  assert.equal(await adapter('unknown', snap(), 3, null, now), false);
  for (const change of [{bWireless:false},{bBluetooth:true},{strSerialNumber:'FXA9960212111'},
                        {unProductID:0x1303},{strSerialNumber:'',unUniqueID:12}]) {
    pads = reset();
    Object.assign(pads[1],change);
    for (const op of ['power','find']) assert.equal(await adapter(op, (await list()).pads, 3, null, now),false);
  }
  for (const change of [{strSerialNumber:'Replacement'},{nControllerIndex:88},{unProductID:0x1303},
                         {unUniqueID:28},{bWireless:false}]) {
    pads = reset();
    Object.assign(pads[1],change);
    for (const op of ['swap','power','identify','find']) assert.equal(await adapter(op,snap(),3,0,now),false);
  }
  for (const change of [{bRemoteDevice:true},{nXInputIndex:4},{nXInputIndex:0},{nControllerIndex:17},
                        {strSerialNumber:'TEST-X'},{strSerialNumber:''},{unUniqueID:67}]) {
    pads = reset();
    Object.assign(pads[1],change);
    await assert.rejects(list());
  }
  pads = reset();
  const direct = ControllerStore.GetController;
  ControllerStore.GetController = h => ({...direct(h), nControllerIndex:55});
  await assert.rejects(list());
  ControllerStore.GetController = direct;
  assert.deepEqual(called, []);
  const identify = SteamClient.Input.IdentifyController;
  SteamClient.Input.IdentifyController = h => {called.push(h); pads[0].strSerialNumber = 'TEST-new'};
  assert.equal(await adapter('find',snap(),3,null,now), false);
  assert.deepEqual(called, [42]);
  called = [];
  pads = reset();
  SteamClient.Input.IdentifyController = identify;
  // A command reaching Steam but not changing the roster, or an unrelated
  // change after it, must return unverified without another attempt.
  SteamClient.Input.SwapControllerOrder = (a,b) => {called.push([a,b])};
  assert.equal(await adapter('swap',snap(),0,3,now), false);
  assert.deepEqual(called, [[0,3]]);
  SteamClient.Input.TurnOffController = h => {called.push(h); pads.pop()};
  assert.equal(await adapter('power',snap(),3,null,now), false);
  assert.deepEqual(called, [[0,3],42]);
  pads = [{...wireless}];
  assert.equal(await adapter('power',(await list()).pads,3,null,now),true);
  assert.deepEqual((await list()).pads,[]);
})().catch(err => {console.error(err); process.exitCode=1});
"""
        subprocess.run(["node", "-"], input=program, text=True, timeout=10, check=True)


if __name__ == "__main__":
    unittest.main()
