#!/usr/bin/env python3
"""Exercise the phone → agent → Decky panel updater on two loopback servers.

Run with python3 tests/test_decky_panel_update.py. Release validation is covered
by test_decky_panel_package.py. Here the trusted package boundary supplies a
fixture ZIP so even a successful update never reaches GitHub, Steam or sudo.
"""
from contextlib import closing
import hashlib
import http.client
import json
from pathlib import Path
import threading
import time
import unittest
from unittest.mock import Mock, patch
import zipfile

import test_decky_plugins as decky

cs = decky.cs
API = "/api/decky/couchside"
PAGE = "/decky-update-pin"
OLD, NEW = "0.2.110", "0.2.111"
INSTALL = "utilities/install_plugin"
CONFIRM = "utilities/confirm_plugin_install"
LIST = "loader/get_plugins"
REQUEST = "1757178000.123456"


class PanelUpdate(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.enterClassContext(patch.multiple(cs.Handler, token=None, token_file=None, mock=False, port=0))
        server, cls.port = decky._server()
        cs.Handler.port = cls.port
        cls.addClassCleanup(server.server_close)
        cls.addClassCleanup(server.shutdown)

    def setUp(self):
        self.loader = decky.FakeLoader()
        self.addCleanup(self.loader.stop)
        self.enterContext(decky.SpyProc())
        env = self.enterContext(decky.Env(self.loader))
        self.panel = Path(env.plugins) / "Couchside"
        self.display = Mock()
        self.latest = Mock(return_value=NEW)
        self.package = Mock(side_effect=self.make_zip)
        self.enterContext(decky.Patch(
            TOKEN_STATE_DIR=env.tmp, _DECKY_PANEL_DIR=str(self.panel), _steam_root=lambda: env.tmp,
            ALLOW_APP_UPDATE=False, _decky_allowed=lambda: False,
            _panel_owned=lambda path: True, _panel_latest=self.latest, _panel_package=self.package,
            pair_show_on_box_url=self.display, _PANEL_PIN={}, _PANEL_CHECK={},
        ))
        self.assertTrue(cs._decky_loader_is_root())
        decky.write(cs._DECKY_SETTINGS, '{"disabled_plugins":[],"frozenPlugins":[]}')
        decky.plugin(env.plugins, "Couchside", "Couchside", OLD, ["root"])
        (self.panel / "main.py").write_text("# old")
        self.members = {
            "plugin.json": b'{"name":"Couchside","flags":["root"]}',
            "package.json": json.dumps({"name": "couchside", "version": NEW}).encode(),
            "main.py": b"# new", "dist/index.js": b"// test", "defaults/couchsided.py": b"# agent",
        }
        self.loaded = NEW
        self.loader.script.update({
            INSTALL: self.install,
            CONFIRM: self.confirm,
            LIST: lambda _fl, _conn, msg: [
                decky.get_plugins_reply(msg, [("Couchside", self.loaded, False)])],
        })

    def make_zip(self, folder, version):
        self.assertEqual(version, NEW)
        self.artifact = Path(folder) / "Couchside.zip"
        with zipfile.ZipFile(self.artifact, "w") as z:
            for name, data in self.members.items():
                z.writestr("Couchside/" + name, data)
        self.digest = hashlib.sha256(self.artifact.read_bytes()).hexdigest()
        hashes = {k: hashlib.sha256(v).hexdigest() for k, v in self.members.items()}
        return self.artifact, self.digest, hashes

    def install(self, _fl, _conn, msg):
        # Decky may have an unrelated store prompt in flight. Only the one
        # matching name, version, hash AND update type can be confirmed.
        args = msg["args"]
        wrong = [decky.prompt_event(args[:i] + [v] + args[i+1:], "wrong-%s" % i)
                 for i, v in [(1, "Other"), (2, OLD), (3, "0" * 64), (4, 1)]]
        return [decky.reply(msg), *wrong, decky.prompt_event(args, REQUEST)]

    def confirm(self, _fl, _conn, msg):
        if msg["args"] == [REQUEST]:
            with zipfile.ZipFile(self.artifact) as z:
                for name in self.members:
                    decky.write(self.panel / name, z.read("Couchside/" + name))
        return [decky.reply(msg)]

    def status(self):
        code, data = decky._req(self.port, "GET", API)
        self.assertEqual(code, 200, data)
        return data

    def post(self, action, ok=True, **fields):
        code, data = decky._req(self.port, "POST", API, body=dict(action=action, **fields))
        self.assertEqual(code, 200, data)
        self.assertIs(data["ok"], ok, data)
        if not ok:
            self.assertTrue(data.get("error"))
        return data

    def untouched(self):
        self.package.assert_not_called()
        self.assertEqual((self.loader.opens, self.loader.token_reqs, decky.SOCKETS["ws"]), (0, 0, 0))
        self.assertEqual(decky.SPAWNS, [])
        self.assertEqual((self.panel / "main.py").read_text(), "# old")

    def start_pin(self):
        self.assertTrue(self.status()["pin_required"])
        self.assertTrue(self.post("check")["available"])
        result = self.post("start", version=NEW)
        self.assertEqual(set(result), {"ok", "session", "version"})
        self.assertEqual(result["version"], NEW)
        self.assertTrue(result["session"])
        self.display.assert_called_once()
        self.assertTrue(self.display.call_args.args[0].endswith(PAGE))
        self.untouched()
        return result["session"], cs._PANEL_PIN["code"]

    def finish(self, response):
        self.assertEqual(response["version"], NEW)
        deadline = time.monotonic() + 8
        while time.monotonic() < deadline:
            data = self.status()
            job = data.get("job")
            if job and job["done"]:
                self.assertEqual((job["id"], job["version"]), (response["job_id"], NEW))
                self.assertNotIn(decky.LOADER_TOKEN, json.dumps(data))
                self.assertFalse(data["busy"])
                return job
            time.sleep(.1)
        self.fail("Panel update timed out: %r" % data)

    def test_auth_and_fixed_target(self):
        for token in (None, "wrong"):
            for method, body in (("GET", None), ("POST", {"action": "check"})):
                self.assertEqual(decky._req(self.port, method, API, token=token, body=body)[0], 401)
        for body in ({"action": "check", "url": "https://example.invalid/"},
                     {"action": "start"}, {"action": "start", "version": NEW, "name": "Other"},
                     {"action": "start", "confirm": True}, {"action": "install"}):
            code, result = decky._req(self.port, "POST", API, body=body)
            self.assertEqual(code, 200)
            self.assertIs(result.get("ok"), False)
        self.latest.assert_not_called()
        self.display.assert_not_called()
        self.untouched()

    def test_query_parameters_cannot_select_an_artifact(self):
        code, result = decky._req(self.port, "POST", API + "?url=https://example.invalid/",
                                  body={"action": "check"})
        self.assertEqual(code, 400)
        self.assertIs(result.get("ok"), False)
        self.latest.assert_not_called()
        self.untouched()

    def test_extra_fields_cannot_modify_or_consume_approval(self):
        session, pin = self.start_pin()
        self.post("confirm", ok=False, session=session, pin=pin, version="0.2.112")
        self.post("cancel", ok=False, session=session, hash="f" * 64)
        self.post("cancel", session=session)
        self.untouched()

    def test_both_permissions_needed_to_skip_pin(self):
        for updates, manager in [(False, False), (True, False), (False, True), (True, True)]:
            with decky.Patch(ALLOW_APP_UPDATE=updates, _decky_allowed=lambda: manager):
                self.assertIs(self.status()["pin_required"], not (updates and manager))
        self.latest.assert_not_called()
        self.untouched()

    def test_changed_offer_never_starts_or_opens_pin(self):
        self.assertEqual(self.post("check")["latest"], NEW)
        self.latest.return_value = "0.2.112"
        cs._PANEL_CHECK["refresh"] = 0
        self.assertEqual(self.post("check")["latest"], "0.2.112")
        for enabled in (True, False):
            with decky.Patch(ALLOW_APP_UPDATE=enabled, _decky_allowed=lambda: enabled):
                self.assertIn("changed", self.post("start", version=NEW, ok=False)["error"])
                self.post("start", ok=False)
        self.display.assert_not_called()
        self.untouched()

    def test_current_never_installs(self):
        self.latest.return_value = OLD
        self.assertEqual(self.status()["installed"], OLD)
        self.assertFalse(self.post("check")["available"])
        self.post("start", version=OLD, ok=False)
        self.display.assert_not_called()
        self.untouched()

    def test_newer_installed_version_never_downgrades(self):
        (self.panel / "package.json").write_text('{"version":"0.2.112"}')
        with decky.Patch(ALLOW_APP_UPDATE=True, _decky_allowed=lambda: True):
            result = self.post("check")
            self.assertEqual((result["latest"], result["available"]), (NEW, False))
            self.post("start", version=NEW, ok=False)
        self.assertEqual(self.status()["installed"], "0.2.112")
        self.untouched()

    def test_blocked_panels_never_contact_decky(self):
        for setting in ("disabled_plugins", "frozenPlugins"):
            decky.write(cs._DECKY_SETTINGS, json.dumps({setting: ["Couchside"]}))
            self.assertTrue(self.status().get("blocked"))
            self.post("start", version=NEW, ok=False)
        decky.write(cs._DECKY_SETTINGS, "{}")
        for bad in ({"_panel_owned": lambda path: False}, {"_decky_loader_is_root": lambda: False}):
            with decky.Patch(**bad):
                self.assertTrue(self.status().get("blocked"))
                self.post("start", version=NEW, ok=False)
        (Path(cs.TOKEN_STATE_DIR) / "no-decky-panel").touch()
        self.assertTrue(self.status().get("blocked"))
        self.post("start", version=NEW, ok=False)
        self.display.assert_not_called()
        self.untouched()

    def test_pin_only_on_local_page_and_cancel(self):
        session, pin = self.start_pin()
        self.assertRegex(pin, r"^[0-9]{6}$")
        self.assertNotIn(session, json.dumps(self.status()))
        self.assertNotIn(pin, json.dumps(self.status()))
        for host, expected in (("localhost", 200), ("127.0.0.1.invalid", 403)):
            with closing(http.client.HTTPConnection("127.0.0.1", self.port, timeout=3)) as conn:
                conn.request("GET", PAGE, headers={"Host": host})
                res = conn.getresponse()
                page = res.read().decode()
                self.assertEqual(res.status, expected)
                if expected == 200:
                    self.assertEqual(res.getheader("Cache-Control"), "no-store")
                    self.assertIn(NEW, page)
                self.assertEqual(pin in "".join(page.split()), expected == 200)
                self.assertNotIn(session, page)
        with patch.object(cs.Handler, "_is_loopback", return_value=False):
            self.assertEqual(decky._req(self.port, "GET", PAGE)[0], 403)
            self.assertEqual(decky._req(self.port, "GET", PAGE + "/status")[0], 403)
        self.assertEqual(decky._req(self.port, "GET", PAGE + "/status"), (200, {"active": True}))
        self.post("cancel", session=session)
        self.assertEqual(decky._req(self.port, "GET", PAGE + "/status"), (200, {"active": False}))
        self.post("confirm", ok=False, session=session, pin=pin)
        self.untouched()

    def test_expired_pin(self):
        session, pin = self.start_pin()
        cs._PANEL_PIN["until"] = time.monotonic() - 1
        self.post("confirm", ok=False, session=session, pin=pin)
        self.untouched()

    def test_frozen_during_confirmation(self):
        session, pin = self.start_pin()
        decky.write(cs._DECKY_SETTINGS, '{"frozenPlugins":["Couchside"]}')
        self.post("confirm", ok=False, session=session, pin=pin)
        self.untouched()

    def test_pin_attempt_budget(self):
        session, pin = self.start_pin()
        wrong = "000000" if pin != "000000" else "999999"
        for i in range(5):
            result = self.post("confirm", ok=False, session=session, pin=wrong)
            self.assertEqual(bool(result.get("retry_pin")), i < 4)
        self.post("confirm", ok=False, session=session, pin=pin)
        self.untouched()

    def test_pin_authorizes_one_exact_update(self):
        session, pin = self.start_pin()
        self.post("confirm", ok=False, session="0" * len(session), pin=pin)
        with patch.dict(cs._PANEL_PIN, source="192.0.2.8"):
            self.post("confirm", ok=False, session=session, pin=pin)
        self.untouched()
        # A later check must not change the version bound to this PIN.
        self.latest.return_value = "0.2.112"
        cs._PANEL_CHECK["refresh"] = 0
        self.assertEqual(self.post("check")["latest"], "0.2.112")
        job = self.finish(self.post("confirm", session=session, pin=pin))
        self.assertTrue(job["ok"], job)
        self.assertEqual(self.status()["installed"], NEW)
        self.post("confirm", ok=False, session=session, pin=pin)
        self.package.assert_called_once()
        def calls(route):
            return [c[1] for c in decky.calls(self.loader, route)]

        self.assertEqual(calls(INSTALL), [[self.artifact.as_uri(), "Couchside", NEW, self.digest, 2]])
        self.assertEqual(calls(CONFIRM), [[REQUEST]])
        self.assertTrue(calls(LIST))
        self.assertFalse(self.artifact.exists())
        self.assertFalse(cs.ALLOW_APP_UPDATE or cs._decky_allowed())
        self.assertEqual(decky.SPAWNS, [])

    def test_opted_in_checks_loaded_version(self):
        self.loaded = OLD
        with decky.Patch(ALLOW_APP_UPDATE=True, _decky_allowed=lambda: True):
            self.assertTrue(self.post("check")["available"])
            job = self.finish(self.post("start", version=NEW))
        self.display.assert_not_called()
        self.assertTrue(decky.calls(self.loader, LIST))
        self.assertFalse(job["ok"], job)

    def test_signing_failure_stops_before_decky(self):
        self.package.side_effect = cs._PanelError("Invalid signature.")
        with decky.Patch(ALLOW_APP_UPDATE=True, _decky_allowed=lambda: True):
            self.post("check")
            job = self.finish(self.post("start", version=NEW))
        self.assertFalse(job["ok"])
        self.assertIn("signature", job["error"])
        self.assertEqual((self.loader.opens, self.loader.token_reqs, decky.SOCKETS["ws"]), (0, 0, 0))
        self.assertEqual(self.status()["installed"], OLD)

    def test_agent_restart_verifies_existing_job_without_resubmitting(self):
        rec = cs._decky_new_job("update", "Couchside", version=NEW, old_version=OLD)
        hashes = {k: hashlib.sha256(v).hexdigest() for k, v in self.members.items()}
        rec.update(panel_id="test-restart", panel_files=hashes, phase="confirm")
        cs._decky_job_write(rec)
        for name, data in self.members.items():
            decky.write(self.panel / name, data)
        cs._decky_jobs_resume(mock=False)
        job = self.finish({"job_id": rec["panel_id"], "version": NEW})
        self.assertTrue(job["ok"], job)
        self.assertTrue(decky.calls(self.loader, LIST))
        self.assertFalse(decky.calls(self.loader, INSTALL) or decky.calls(self.loader, CONFIRM))
        self.package.assert_not_called()

    def test_update_shares_the_decky_job_lock(self):
        started, proceed = threading.Event(), threading.Event()

        def wait_for_conflict(*args):
            started.set()
            self.assertTrue(proceed.wait(5))
            return self.make_zip(*args)

        self.package.side_effect = wait_for_conflict
        with decky.Patch(ALLOW_APP_UPDATE=True, _decky_allowed=lambda: True):
            self.post("check")
            response = self.post("start", version=NEW)
            try:
                self.assertTrue(started.wait(2))
                self.assertTrue(self.status()["busy"])
                self.post("start", version=NEW, ok=False)
                code, data = decky._req(self.port, "POST", "/api/decky/loader/check")
                self.assertEqual(code, 409, data)
                self.assertEqual(self.loader.token_reqs, 0)
            finally:
                proceed.set()
                job = self.finish(response)
            self.assertTrue(job["ok"], job)
            self.package.assert_called_once()

    def test_correct_version_with_changed_code_is_not_success(self):
        def tamper(*args):
            response = self.confirm(*args)
            (self.panel / "main.py").write_text("# different")
            return response

        self.loader.script[CONFIRM] = tamper
        with decky.Patch(ALLOW_APP_UPDATE=True, _decky_allowed=lambda: True):
            self.post("check")
            job = self.finish(self.post("start", version=NEW))
        self.assertFalse(job["ok"])
        self.assertTrue(job["error"])
        self.assertEqual(self.status()["installed"], NEW)
        self.loader.script[CONFIRM] = self.confirm
        checked = self.post("check")
        self.assertTrue(checked["repair"] and checked["available"])
        session = self.post("start", version=NEW)["session"]
        result = self.finish(self.post("confirm", session=session, pin=cs._PANEL_PIN["code"]))
        self.assertTrue(result["ok"], result)
        self.assertEqual((self.panel / "main.py").read_bytes(), self.members["main.py"])
        self.assertFalse(self.post("check")["available"])
        self.post("start", version=NEW, ok=False)

    def test_generic_routes_remain_protected(self):
        decky.warm_store(decky.STORE_SYNTHETIC)
        self.addCleanup(decky.cold_store)
        with decky.Patch(ALLOW_APP_UPDATE=True, _decky_allowed=lambda: True):
            for route, body in [("install", {"id": 900001}), ("uninstall", {"name": "Couchside"}),
                                ("reload", {"name": "Couchside"})]:
                code, _ = decky._req(self.port, "POST", "/api/decky/plugins/" + route, body=body)
                self.assertEqual(code, 409, route)
        self.untouched()


if __name__ == "__main__":
    unittest.main()
