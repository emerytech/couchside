#!/usr/bin/env python3
"""Exercise the phone controller menu with real HTTP/TLS and a fake Steam backend."""
import http.client
import json
import unittest
from unittest.mock import patch

import test_virtual_controller_api as tls
from test_virtual_controller_api import agent
import controller_menu


class ControllerApi(unittest.TestCase):
    setUpClass = classmethod(tls.Api.setUpClass.__func__)

    def setUp(self):
        self.roster = self.enterContext(patch.object(controller_menu, 'roster',
                                                     return_value={"rows": [], "swaps": []}))
        self.perform = self.enterContext(patch.object(controller_menu, 'perform', return_value={"ok": True}))
        self.pin = self.enterContext(patch.object(agent, '_approval_pin_active', return_value=False))

    def request(self, body=None, *, secure=True, authorized=True, mime="application/json",
                path="/api/controllers", method=None):
        conn = (http.client.HTTPSConnection("127.0.0.1", self.https, context=self.client, timeout=3)
                if secure else http.client.HTTPConnection("127.0.0.1", self.http, timeout=3))
        self.addCleanup(conn.close)
        headers = {"Content-Type": mime}
        if authorized:
            headers["Authorization"] = "Bearer test-phone"
        if isinstance(body, dict):
            body = json.dumps(body)
        conn.request(method or ("GET" if body is None else "POST"), path, body, headers)
        result = conn.getresponse()
        if result.status == 200:
            self.assertIn("no-store", result.getheader("Cache-Control"))
        return result.status, json.loads(result.read())

    def test_controller_cap_requires_steam_and_installed_helper(self):
        with patch.object(agent, "CAPS", {}):
            agent.set_caps(True)
            self.assertFalse(agent.CAPS["controller_menu"])
            for steam, helper, supported in [(None, True, False), ("/test", False, False), ("/test", True, True)]:
                with patch.object(agent, "_steam_root", return_value=steam), \
                        patch.object(agent, "_has_controller_menu", return_value=helper):
                    agent.set_caps(False)
                    self.assertIs(agent.CAPS["controller_menu"], supported)
            with patch.object(agent, "_has_controller_menu", return_value=False):
                self.assertEqual(self.request()[0], 503)
        self.roster.assert_not_called()

    def test_requires_bearer_and_tls(self):
        for body in (None, {"action": "swap", "token": "b"*32}, {"action": "find", "token": "c"*32}):
            self.assertEqual(self.request(body, authorized=False)[0], 401)
            self.assertEqual(self.request(body, secure=False)[0], 403)
            self.pin.return_value = True
            self.assertEqual(self.request(body)[0], 423)
            self.pin.return_value = False
            with patch.object(tls.Handler, 'mock', True):
                self.assertEqual(self.request(body)[0], 503)
        self.roster.assert_not_called()
        self.perform.assert_not_called()

    def test_list_actions_and_owner(self):
        self.assertEqual(self.request(), (200, {"rows": [], "swaps": []}))
        owner, = self.roster.call_args.args
        self.assertRegex(owner, r"^[0-9a-f]{64}$")
        for op in ("identify", "swap", "power"):
            self.assertEqual(self.request({"action": op, "token": "b"*32}), (200, {"ok": True}))
            self.perform.assert_called_with(owner, op, "b"*32)
        self.assertEqual(self.perform.call_count, 3)

    def test_find_replies_once_per_post_and_old_actions_keep_their_shape(self):
        row = {"player": 1, "kind": "steam", "identify": "a"*32, "power": "", "find": "f"*32}
        self.roster.return_value = {"rows": [row], "swaps": []}
        self.assertEqual(self.request(), (200, self.roster.return_value))
        owner, = self.roster.call_args.args
        for token, successor in ((row["find"], "b"*32), ("b"*32, "")):
            self.perform.return_value = {"ok": True, "next": successor}
            self.assertEqual(self.request({"action": "find", "token": token}), (200, self.perform.return_value))
            self.perform.assert_called_once_with(owner, "find", token)
            self.perform.reset_mock()
        self.roster.assert_called_once()
        self.perform.return_value = {"ok": True}
        self.assertEqual(self.request({"action": "identify", "token": row["identify"]}), (200, {"ok": True}))

    def test_invalid_inputs_do_not_reach_steam(self):
        valid = {"action": "swap", "token": "b"*32}
        for body in ("", "{", "[]", "true", " " * 256 + json.dumps(valid),
                     {"action":"swap"}, dict(valid, player=2), dict(valid, token="b"*31),
                     dict(valid, action="find", count=5), dict(valid, action="debug"), '{"action":"power",' + json.dumps(valid)[1:]):
            self.assertEqual(self.request(body)[0], 400)
        self.assertEqual(self.request(valid, mime="text/plain")[0], 400)
        self.assertEqual(self.request(valid, method="GET")[0], 400)
        self.assertEqual(self.request(path="/api/controllers?player=1")[0], 400)
        self.perform.assert_not_called()
        self.roster.assert_not_called()

    def test_uncertain_result_does_not_retry(self):
        self.perform.side_effect = controller_menu.Error(409, "Check the order.")
        self.assertEqual(self.request({"action":"swap", "token":"b"*32}),
                         (409, {"error":"Check the order."}))
        self.perform.assert_called_once()


if __name__ == "__main__":
    unittest.main()
