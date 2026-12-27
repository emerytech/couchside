"""Bluetooth transport tests without adapters, discovery, pairing or connections."""
import socket
import subprocess
import unittest
from unittest.mock import Mock, call, patch

from py_modules import bluetooth_link as bt


PEER = "02:AB:CD:EF:00:01"
INFO = f"Device {PEER} (public)\n\tPaired: yes\n\tConnected: no\n\tBlocked: no\n"


class BluetoothTests(unittest.TestCase):
    def test_adapter(self):
        with patch.object(bt, "_ctl", return_value=f"Controller {PEER} (public)\n") as ctl:
            self.assertEqual(bt.local_address(), PEER)
            ctl.assert_called_once_with("show")
        with patch.object(bt, "_ctl", return_value="No default controller available\n"):
            self.assertEqual(bt.local_address(), "")

    def test_paired_not_connected(self):
        with patch.object(bt, "_ctl", return_value=INFO) as ctl:
            self.assertTrue(bt.available(PEER.lower()))
            ctl.assert_called_once_with("info", PEER)

    def test_reject_unpaired_blocked_or_wrong_identity(self):
        for info in (INFO.replace("Paired: yes", "Paired: no\nTrusted: yes"),
                     INFO.replace("Blocked: no", "Blocked: yes"),
                     INFO.replace(PEER, "02:AB:CD:EF:00:02"), ""):
            with self.subTest(info=info), patch.object(bt, "_ctl", return_value=info), \
                    patch.object(bt, "_socket") as new:
                self.assertFalse(bt.available(PEER))
                with self.assertRaises(ConnectionError):
                    bt.connect(PEER)
                new.assert_not_called()

    def test_malformed_addresses_never_reach_bluez(self):
        with patch.object(bt, "_ctl") as ctl:
            for value in ("", PEER + "\n", "00:00:00:00:00:00", "--help", None):
                self.assertFalse(bt.available(value))
            ctl.assert_not_called()

    def test_bluez_unavailable(self):
        for error in (FileNotFoundError(), subprocess.TimeoutExpired("bluetoothctl", 2)):
            with patch.object(subprocess, "run", side_effect=error):
                self.assertEqual(bt.local_address(), "")
                self.assertFalse(bt.available(PEER))

    def test_both_sockets_require_bluetooth_security_before_use(self):
        with patch.object(socket, "AF_BLUETOOTH", 31, create=True), \
                patch.object(socket, "BTPROTO_RFCOMM", 3, create=True), \
                patch.object(socket, "socket") as create, patch.object(bt, "_ctl", return_value=INFO):
            raw = create.return_value
            self.assertIs(bt.listen(), raw)
            create.assert_called_once_with(31, socket.SOCK_STREAM, 3)
            self.assertEqual(raw.method_calls, [call.setsockopt(274, 4, b"\x02\x00"),
                                                call.bind(("00:00:00:00:00:00", 23)),
                                                call.listen(2)])
            raw.reset_mock()
            self.assertIs(bt.connect(PEER), raw)
            self.assertEqual(raw.method_calls, [call.setsockopt(274, 4, b"\x02\x00"),
                                                call.settimeout(5), call.connect((PEER, 23))])

    def test_no_downgrade_on_failed_security_setup(self):
        with patch.object(socket, "AF_BLUETOOTH", 31, create=True), \
                patch.object(socket, "BTPROTO_RFCOMM", 3, create=True), \
                patch.object(socket, "socket") as create:
            raw = create.return_value
            raw.setsockopt.side_effect = OSError()
            with self.assertRaises(OSError):
                bt.listen()
            raw.close.assert_called_once()
            raw.bind.assert_not_called()

    def test_close_on_socket_error(self):
        with patch.object(bt, "_ctl", return_value=INFO):
            for action, method in ((bt.listen, "bind"), (lambda: bt.connect(PEER), "connect")):
                raw = Mock()
                getattr(raw, method).side_effect = OSError()
                with patch.object(bt, "_socket", return_value=raw), self.assertRaises(OSError):
                    action()
                raw.close.assert_called_once()


if __name__ == "__main__":
    unittest.main()
