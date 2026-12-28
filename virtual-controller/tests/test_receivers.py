"""Saved PCs must never share an endpoint cache or a server trust list."""
from pathlib import Path
import hashlib
import json
import ssl
import tempfile
import unittest

from py_modules import link, receivers


class ReceiverTests(unittest.TestCase):
    def setUp(self):
        self.home = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.root = self.home/"handheld"
        own = link.identity(self.root)
        host = self.home/"primary"
        other = self.home/"other"
        self.a = link.identity(host)
        self.b = link.identity(other)
        for folder in (host, other):
            (folder/"peer.pem").write_bytes(own)
        (self.root/"peer.pem").write_bytes(self.a)
        (self.root/"host").write_text("steam-machine.local\n")
        self.second = self.root/"receivers"/hashlib.sha256(self.b).hexdigest()
        self.second.mkdir(parents=True)
        (self.second/"peer.pem").write_bytes(self.b)
        (self.second/"host").write_text("192.168.1.5\n")
        (self.second/"output").write_text("standard")
        (self.second/"name").write_text("Living Room")
        (self.second/"routes.json").write_text(json.dumps([{"address":"192.168.1.5","route":"Ethernet"}]))

    def test_selection_is_temporary_and_default_is_explicit(self):
        pcs = receivers.Choices(self.root)
        self.assertEqual(pcs.current.name, "Steam Machine")
        self.assertEqual(pcs.current.output, "steam")
        pcs.selected = 1
        pc = pcs.current
        self.assertEqual((pc.name,pc.output,pc.folder), ("Living Room", "standard", self.second))
        self.assertEqual(receivers.Choices(self.root).selected, 0)
        pcs.make_default()
        self.assertEqual(receivers.Choices(self.root).current, pc)
        pcs.selected = 0
        pcs.make_default()
        self.assertEqual(receivers.Choices(self.root).selected, 0)
        self.assertEqual((self.root/"peer.pem").read_bytes(), self.a)
        self.assertFalse((self.root/"routes.json").exists())

    def test_secondary_uses_handheld_identity_and_only_its_own_pin(self):
        self.assertFalse((self.second/"private.key").exists())
        for folder, ok in ((self.home/"primary", False), (self.home/"other", True)):
            pipes = [ssl.MemoryBIO(), ssl.MemoryBIO()]
            client = link.context(self.second, False, identity_root=self.root).wrap_bio(*pipes)
            server = link.context(folder, True).wrap_bio(*reversed(pipes), server_side=True)
            pending = [client, server]
            try:
                for _ in range(10):
                    for sock in pending[:]:
                        try:
                            sock.do_handshake()
                            pending.remove(sock)
                        except ssl.SSLWantReadError:
                            pass
            except ssl.SSLCertVerificationError:
                self.assertFalse(ok)
            else:
                self.assertTrue(ok)
                self.assertFalse(pending)

    def test_stale_or_changed_pins_cannot_redirect_selection(self):
        pcs = receivers.Choices(self.root)
        pcs.selected = 1
        pcs.make_default()
        (self.second/"peer.pem").write_bytes(self.a)
        with self.assertRaises(RuntimeError):
            pcs.validate()
        again = receivers.Choices(self.root)
        self.assertEqual(len(again.items), 1)
        self.assertEqual(again.current.folder, self.root)

    def test_invalid_saved_files_are_skipped(self):
        (self.root/"default-pc").write_bytes(b"../../other")
        (self.second/"output").write_text("unknown")
        self.assertEqual(len(receivers.Choices(self.root).items), 1)
        (self.second/"output").unlink()
        outside = self.home/"outside"
        self.second.rename(outside)
        self.second.symlink_to(outside)
        self.assertEqual(len(receivers.Choices(self.root).items), 1)
