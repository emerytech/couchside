#!/usr/bin/env python3
"""Exercise MJPEG and H.264 websocket shutdown with real socket pairs."""
import concurrent.futures
import json
from pathlib import Path
import socket
import ssl
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'agent'))
import couchsided as cs


def control(op, data=b''):
    mask = b'abcd'
    return bytes([128 | op, 128 | len(data)]) + mask + bytes(
        b ^ mask[i % 4] for i, b in enumerate(data))


def read_exact(sock, size):
    result = bytearray()
    while len(result) < size:
        part = sock.recv(size - len(result))
        if not part:
            raise EOFError("video socket closed early")
        result.extend(part)
    return bytes(result)


class StopTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with tempfile.TemporaryDirectory() as root:
            key, cert = Path(root) / 'key.pem', Path(root) / 'cert.pem'
            config = Path(root) / 'req.cnf'
            config.write_text('[req]\ndistinguished_name=dn\nx509_extensions=ext\n'
                              '[dn]\nCN=localhost\n[ext]\nsubjectAltName=DNS:localhost\n')
            subprocess.run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
                            '-config', config, '-days', '1', '-subj', '/CN=localhost', '-keyout', key,
                            '-out', cert], check=True, capture_output=True, timeout=15)
            cls.server = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            cls.server.load_cert_chain(cert, key)
            cls.client = ssl.create_default_context(cafile=str(cert))

    def exercise(self, codec, stage, secure):
        handler = object.__new__(cs.Handler)
        handler.connection, phone = socket.socketpair()
        if secure:
            handler.connection = self.server.wrap_socket(handler.connection, server_side=True,
                                                         do_handshake_on_connect=False)
            phone = self.client.wrap_socket(phone, server_hostname='localhost', do_handshake_on_connect=False)
        approval, prompt = socket.socketpair()
        stream, encoder = socket.socketpair()
        for sock in (handler.connection, phone, approval, prompt, stream, encoder):
            self.addCleanup(sock.close)
            sock.settimeout(2)
        session = getattr(handler, '_' + codec + '_session')
        sema = getattr(cs, '_' + codec + '_stream_sema')
        capacity = getattr(cs, codec.upper() + '_STREAM_MAX')
        with patch.object(cs, '_portal_connect', side_effect=[approval, stream]) as dial, \
                concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
            if secure:
                handshake = pool.submit(handler.connection.do_handshake)
                phone.do_handshake()
                handshake.result(timeout=2)
            done = pool.submit(session, '720p20' if codec == 'screen' else '720p60')
            try:
                self.assertEqual(json.loads(prompt.recv(1024)), {'verb': 'ensure'})
                if stage != 'consent':
                    prompt.sendall(b'{"ok":true}\n')
                    self.assertIn('stream', json.loads(encoder.recv(1024))['verb'])
                    if stage == 'playing':
                        frame = b'\xff\xd8abc\xff\xd9' if codec == 'screen' else b'\x00\x00\x01eabc'
                        encoder.sendall(frame)
                        self.assertEqual(read_exact(phone, 2 + len(frame)), bytes([130, len(frame)]) + frame)
                if stage == 'disconnect':
                    phone.close()
                elif stage == 'bad_input':
                    phone.sendall(control(cs.WS_OP_TEXT, b'no input'))
                    self.assertEqual(read_exact(phone, 4), b'\x88\x02\x03\xea')
                else:
                    # A partial control must not block the encoder or lose a
                    # coalesced close. The peer stays open until acknowledged.
                    ping = control(cs.WS_OP_PING, b'x')
                    phone.sendall(ping[:3])
                    phone.sendall(ping[3:] + control(cs.WS_OP_CLOSE, b'\x03\xe8'))
                    self.assertEqual(read_exact(phone, 3), b'\x8a\x01x')
                    self.assertEqual(read_exact(phone, 4), b'\x88\x02\x03\xe8')
                done.result(timeout=1)
                if stage == 'consent':
                    self.assertEqual(dial.call_count, 1)
                    self.assertEqual(prompt.recv(1), b'')
                else:
                    self.assertEqual(encoder.recv(1), b'')
                acquired = []
                try:
                    for _ in range(capacity):
                        self.assertTrue(sema.acquire(blocking=False))
                        acquired.append(sema)
                finally:
                    for slot in acquired:
                        slot.release()
            finally:
                encoder.close()
                prompt.close()
                phone.close()

    def test_release(self):
        for codec in ('screen', 'h264'):
            for phase in ('playing', 'idle', 'consent', 'disconnect', 'bad_input'):
                for secure in (False, True):
                    with self.subTest(codec=codec, phase=phase, secure=secure):
                        self.exercise(codec, phase, secure)


if __name__ == '__main__':
    unittest.main()
