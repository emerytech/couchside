"""Synthetic local Steam caches and real loopback HTTP/TLS. No Steam needed."""
import contextlib
import http.client
import importlib.util
import io
import json
from pathlib import Path
import ssl
import tempfile
import threading
import unittest
from unittest import mock

spec = importlib.util.spec_from_file_location(
    "win", Path(__file__).resolve().parents[1] / "agent/win/couchsided-win.py")
win = importlib.util.module_from_spec(spec)
spec.loader.exec_module(win)
JPEG = b"\xff\xd8\xff\xe0synthetic\xff\xd9"
COVER = "/api/steam/440/cover"


class CoverTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(cls.tmp.cleanup)
        cls.base = Path(cls.tmp.name)
        win.Handler.token = "synthetic-test-token"
        win.Handler.mock = True
        win._pair_lan_ip = lambda: "127.0.0.1"
        win._drop_dir = lambda: str(cls.base / "drop")
        (cls.base / "drop").mkdir()
        cls.http = win.QuietThreadingHTTPServer(("127.0.0.1", 0), win.Handler)
        threading.Thread(target=cls.http.serve_forever, daemon=True).start()
        cls.addClassCleanup(cls.http.server_close)
        cls.addClassCleanup(cls.http.shutdown)
        cls.tls = win._start_https("127.0.0.1", 0, str(cls.base / "tls"))
        cls.addClassCleanup(cls.tls.server_close)
        cls.addClassCleanup(cls.tls.shutdown)
        cls.ctx = ssl.create_default_context(cadata=win.TLS_ADVERT["cert"])

    def setUp(self):
        self.root = self.base / self._testMethodName
        self.cache = self.root / "appcache" / "librarycache"
        self.cache.mkdir(parents=True)
        win._steam_root = lambda: str(self.root)
        win._IMAGE_TICKETS.clear()
        win._UPLOAD_TICKETS.clear()
        self.manifest("440")
        self.art("440/header.jpg")
        guard = mock.patch.object(win.urllib.request, "urlopen", side_effect=AssertionError("network"))
        guard.start()
        self.addCleanup(guard.stop)

    def manifest(self, appid, name="Fixture", actual=None, root=None):
        folder = (root or self.root) / "steamapps"
        folder.mkdir(parents=True, exist_ok=True)
        (folder / f"appmanifest_{appid}.acf").write_text(
            f'"appid" "{actual or appid}"\n"name" "{name}"\n', encoding="utf-8")

    def art(self, relative, body=JPEG):
        path = self.cache / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(body)
        return path

    def request(self, path, body=None, *, bearer=False, tls=False):
        conn = (http.client.HTTPSConnection("127.0.0.1", self.tls.server_port,
                                           context=self.ctx, timeout=4) if tls else
                http.client.HTTPConnection("127.0.0.1", self.http.server_port, timeout=4))
        try:
            auth = {"Authorization": "Bearer " + win.Handler.token} if bearer else {}
            conn.request("GET" if body is None else "POST", path, body=body, headers=auth)
            response = conn.getresponse()
            return response.status, response.headers, response.read()
        finally:
            conn.close()

    def mint(self, once=False):
        path = "/api/ticket" + ("?once=1" if once else "")
        code, headers, body = self.request(path, b"", tls=True, bearer=True)
        self.assertEqual(code, 200)
        self.assertEqual(headers.get("Cache-Control"), "no-store")
        data = json.loads(body)
        self.assertEqual(data["ttl"], 120 if once else 300)
        self.assertRegex(data["ticket"], "^[0-9a-f]{32}$")
        return data["ticket"]

    def test_recommendations_skip_local_art_and_use_install_names(self):
        self.manifest("620")
        with mock.patch.object(win, "_steam_cover", side_effect=AssertionError("art scanned")) as scan:
            self.assertEqual(len(win.discover_steam_games(include_art=False)), 2)
            result = win._recommend_payload()
            scan.assert_not_called()
        self.assertTrue(result["available"])
        self.assertIn(result["primary"]["appid"], ["440", "620"])
        self.assertTrue(result["primary"]["name"])

    def test_recommendations_follow_history_and_uninstall(self):
        with mock.patch.object(win.Handler, "mock", False):
            self.assertEqual(self.request("/api/recommend", tls=True)[0], 401)
            ticket = self.mint()
            self.assertEqual(self.request("/api/recommend?ticket=" + ticket)[0], 401)

            def recommendations():
                code, _, body = self.request("/api/recommend", tls=True, bearer=True)
                self.assertEqual(code, 200)
                return json.loads(body)

            self.assertEqual(recommendations()["primary"]["bucket"], "fresh")
            history = self.root / "userdata/1001/config/localconfig.vdf"
            history.parent.mkdir(parents=True)
            for minutes in (30, 1200):
                history.write_text('"apps" { "440" { "Playtime" "%d" } }' % minutes,
                                   encoding="utf-8")
                self.assertEqual(recommendations()["primary"]["hours"], minutes / 60)
            (self.root / "steamapps/appmanifest_440.acf").unlink()
            self.assertFalse(recommendations()["available"])

    def test_steam_and_gamepad_are_independent(self):
        # A custom launcher keeps Launch available even without a Steam install.
        with mock.patch.multiple(win, CAPS={}, LAUNCHERS=[{"id": "fixture"}],
                                 smtc_available=lambda: False, _tv_hw_backend=lambda: None,
                                 soft_available=lambda: False, wake_available=lambda: False), \
                mock.patch.object(win.Handler, "mock", False):
            for steam in (False, True):
                for pad in (False, True):
                    root = str(self.root) if steam else None
                    with self.subTest(steam=steam, pad=pad), \
                            mock.patch.object(win, "_steam_root", return_value=root), \
                            mock.patch.object(win, "vigem_ready", return_value=pad):
                        win.set_caps(False)
                        self.assertIs(win.CAPS["steam"], steam)
                        self.assertIs(win.CAPS["gamepad"], pad)
                        self.assertTrue(win.CAPS["launchers"])
                        self.assertTrue(win.CAPS["input_only"])
                        for path in ("/api/recommend", COVER):
                            code, _, _ = self.request(path, tls=True, bearer=True)
                            self.assertEqual(code, 200 if steam else 404)

    def test_layouts_and_launcher_shapes(self):
        secondary = self.root / "another library"
        self.manifest("620", root=secondary)
        self.manifest("570")
        self.manifest("800")
        (self.root / "steamapps/libraryfolders.vdf").write_text(
            f'"path" "{secondary}"\n', encoding="utf-8")
        self.art("440/" + "a" * 40 + "/library_capsule.jpg", JPEG + b"portrait")
        self.art("620_library_600x900.jpg", JPEG + b"flat")
        self.art("570/library_header.jpg", JPEG + b"banner")
        games = {g["appid"]: g.get("art") for g in win.discover_steam_games()}
        self.assertEqual(games, {440: "portrait", 620: "portrait", 570: "header", 800: None})
        ticket = self.mint()
        for appid, expected in [(440, b"portrait"), (620, b"flat"), (570, b"banner")]:
            code, headers, body = self.request(f"/api/steam/{appid}/cover?ticket={ticket}")
            self.assertEqual(code, 200)
            self.assertEqual(headers.get("X-Couchside-Art"), games[appid])
            self.assertEqual(headers.get("Content-Type"), "image/jpeg")
            self.assertEqual(headers.get("Content-Length"), str(len(body)))
            self.assertEqual(body, JPEG + expected)
        self.assertEqual(self.request("/api/steam/800/cover?ticket=" + ticket)[0], 404)

    def test_image_auth_and_logs(self):
        logs = io.StringIO()
        with contextlib.redirect_stdout(logs), contextlib.redirect_stderr(logs):
            ticket = self.mint()
            self.assertEqual(self.request(COVER)[0], 401)
            self.assertEqual(self.request(COVER, tls=True, bearer=True)[0], 200)
            for _ in range(2):
                self.assertEqual(self.request(COVER + "?ticket=" + ticket)[0], 200)
            for invalid in ["", "unknown", ticket + "&ticket=other"]:
                self.assertEqual(self.request(COVER + "?ticket=" + invalid)[0], 401)
            query = COVER + "?token=" + win.Handler.token
            self.assertEqual(self.request(query)[0], 401)
            with mock.patch.object(win, "TLS_ADVERT", None):
                self.assertEqual(self.request(query)[0], 200)
                self.assertEqual(self.request("/api/status?token=" + win.Handler.token)[0], 401)
        self.assertIn("?<redacted>", logs.getvalue())
        self.assertNotIn(ticket, logs.getvalue())
        self.assertNotIn(win.Handler.token, logs.getvalue())

    def test_ticket_isolation(self):
        image, once = self.mint(), self.mint(once=True)
        for path in ("/api/status", "/api/launchers", "/api/screen/frame"):
            self.assertEqual(self.request(path + "?ticket=" + image)[0], 401)
        for path in ("/api/ticket", "/api/ticket?once=1", "/api/upload?name=wrong.bin"):
            sep = "&" if "?" in path else "?"
            self.assertEqual(self.request(path + sep + "ticket=" + image, b"", tls=True)[0], 401)
        self.assertEqual(self.request(COVER + "?ticket=" + once)[0], 401)
        upload = "/api/upload?name=sample.bin&ticket=" + once
        self.assertEqual(self.request(upload, b"data")[0], 401)
        self.assertEqual(self.request(upload, b"data", tls=True)[0], 200)
        self.assertEqual(self.request(upload, b"data", tls=True)[0], 401)
        self.assertEqual(self.request(COVER + "?ticket=" + image)[0], 200)

    def test_ticket_mint_expiry_and_capacity(self):
        self.assertEqual(self.request("/api/ticket", b"", tls=True)[0], 401)
        self.assertEqual(self.request("/api/ticket", b"", bearer=True)[0], 426)
        self.assertEqual(self.request("/api/ticket", b"data", tls=True, bearer=True)[0], 400)
        self.assertEqual(self.request("/api/ticket?once=1&once=1", b"", tls=True, bearer=True)[0], 400)
        ticket = self.mint()
        with mock.patch.object(win.Handler, "token", "new-pairing"):
            self.assertEqual(self.request(COVER + "?ticket=" + ticket)[0], 401)
        win._IMAGE_TICKETS[ticket] = (0, win.Handler.token)
        self.assertEqual(self.request(COVER + "?ticket=" + ticket)[0], 401)
        for _ in range(128):
            win._image_ticket_mint(win.Handler.token)
        self.assertEqual(self.request("/api/ticket", b"", tls=True, bearer=True)[0], 429)
        self.assertTrue(self.mint(once=True))

    def test_only_this_installed_game_and_jpeg(self):
        self.manifest("100", actual="440")
        self.manifest("101", name="Proton Runtime")
        self.manifest("102")
        self.manifest("103")
        for appid in ("100", "101", "104"):
            self.art(f"{appid}/header.jpg")
        self.art("102/header.jpg", b"not an image")
        with self.art("103/header.jpg").open("ab") as f:
            f.truncate(win._STEAM_ART_MAX_BYTES + 1)
        ticket = self.mint()
        for appid in ("100", "101", "102", "103", "104"):
            self.assertEqual(self.request(f"/api/steam/{appid}/cover?ticket={ticket}")[0], 404)
        for appid in ("0", "0440", "440/..", "%2e%2e", "%EF%BC%94", "440%2f", "1" * 11):
            self.assertEqual(self.request(f"/api/steam/{appid}/cover?ticket={ticket}")[0], 401)
            self.assertEqual(win._steam_cover(appid), (None, None))

    def test_local_paths_and_missing_root(self):
        for path in ("//host/path", r"\\host\drive", "relative-path"):
            self.assertFalse(win._steam_local_path(path))
            self.assertFalse(win._steam_cover_installed(path, "440"))
            self.assertEqual(win._steam_cover("440", path), (None, None))
        with mock.patch.object(win, "_steam_root", return_value=None):
            self.assertEqual(self.request(COVER, bearer=True)[0], 404)

    def test_reject_links_to_other_game(self):
        header = self.cache / "440/header.jpg"
        header.unlink()
        other = self.art("620/header.jpg")
        try:
            header.symlink_to(other)
        except OSError:
            self.skipTest("symlink creation unavailable")
        self.assertEqual(self.request(COVER, bearer=True)[0], 404)
        header.unlink()
        header.parent.rmdir()
        header.parent.symlink_to(other.parent, target_is_directory=True)
        self.assertEqual(self.request(COVER, bearer=True)[0], 404)


if __name__ == "__main__":
    unittest.main()
