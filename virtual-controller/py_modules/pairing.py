# SPDX-License-Identifier: AGPL-3.0-only
"""Pair a handheld with one LAN receiver. No phone or remote-control token."""
from contextlib import contextmanager
from dataclasses import dataclass
import fcntl
import hashlib
import hmac
import http.client
import json
import os
from pathlib import Path
import re
import ssl
import tempfile

from phone_setup import Setup, SetupError, directory, peer_card, read, write
from . import bluetooth_link, link
from .discovery import Target


class RetryPin(ValueError):
    """Only a wrong PIN with attempts left may reuse the current session."""


@dataclass(frozen=True, repr=False)
class Session:
    root: Path
    target: Target
    peer: dict
    ticket: str
    check: str


@contextmanager
def _locked(root):
    """Use the same directory lock and local identity as phone setup."""
    setup = Setup(Path.home().resolve())
    setup.config = root
    try:
        directory(root, create=True)
        fd = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            if read(root/"peer.pem", 8192) and read(root/"host", 256) is None:
                raise ValueError("This device is configured as a receiver.")
            yield setup
        finally:
            os.close(fd)
    except BlockingIOError:
        raise ValueError("Another pairing is in progress. Try again shortly.") from None
    except SetupError as exc:
        raise ValueError(str(exc)) from None
    except OSError:
        raise ValueError("Check the handheld’s controller files and try again.") from None


def _post(target, body):
    # Couchside's agent has a self-signed certificate. Check the exact DER
    # fingerprint before sending anything, including the initial commitment.
    # The human comparison authenticates this first-use LAN fingerprint.
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    context.check_hostname = False
    context.verify_mode = ssl.CERT_NONE
    conn = http.client.HTTPSConnection(target.ip, target.port, timeout=5, context=context)
    try:
        conn.connect()
        conn.auto_open = False
        actual = hashlib.sha256(conn.sock.getpeercert(binary_form=True)).hexdigest()
        if not hmac.compare_digest(actual, target.fp):
            raise ValueError("The PC’s identity changed. Refresh and check the TV.")
        if body["action"] == "finish":
            conn.sock.settimeout(85)  # The first install verifies a signed download.
        conn.request("POST", "/api/controller-pair", json.dumps(body).encode(),
                     {"Content-Type": "application/json", "Connection": "close"})
        response = conn.getresponse()
        if response.status != 200 or response.length is None or response.length > 16384:
            raise ValueError("Update Couchside on the PC and try again.")
        try:
            result = json.loads(response.read(16385))
        except (RecursionError, ValueError):
            raise ValueError("Unexpected response from the PC.") from None
    except (OSError, http.client.HTTPException):
        raise ValueError("Could not reach the PC. Check the network and refresh.") from None
    finally:
        conn.close()
    if isinstance(result, dict):
        if result.get("ok") is True:
            return result
        error = result.get("error")
        if error == "pin":
            raise RetryPin("Incorrect PIN. Check the TV and try again.")
        if error == "busy":
            raise ValueError("Another PIN is active or just ended. Wait and try again.")
        if error == "setup":
            raise ValueError("Receiver setup failed. Check Couchside and controller permissions on the PC.")
    raise ValueError("Pairing expired or stopped. Select the PC again.")


def begin(root, target):
    with _locked(root) as setup:
        cert = setup.identity(True)
    peer = dict(cert=cert.decode("ascii"), bluetooth=bluetooth_link.local_address(), routes=[])
    digest = hashlib.sha256(json.dumps(peer, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
    ticket = _post(target, {"action": "start", "digest": digest}).get("session")
    if not isinstance(ticket, str) or not re.fullmatch("[0-9a-f]{64}", ticket):
        raise ValueError("Invalid pairing response. Refresh and try again.")
    check = hashlib.sha256(bytes.fromhex(target.fp + digest + ticket)).hexdigest()[:8].upper()
    return Session(root, target, peer, ticket, check[:4] + " " + check[4:])


def cancel(session):
    try:
        _post(session.target, {"action": "cancel", "session": session.ticket})
    except ValueError:
        pass  # The PC also expires the request if the handheld goes offline.


def finish(session, pin):
    if not isinstance(pin, str) or not re.fullmatch(r"[0-9]{6}", pin):
        raise RetryPin("Enter all six digits from the TV.")
    result = _post(session.target, dict(action="finish", session=session.ticket,
                                       pin=pin, peer=session.peer))
    mode = result.get("backend")
    if mode not in ("steam", "standard"):
        raise ValueError("The PC reported an unknown controller mode.")
    root = session.root
    with _locked(root) as setup:
        cert, radio, addresses = peer_card(result.get("card"))
        own = setup.identity(False)
        if cert == own or own.decode("ascii") != session.peer["cert"]:
            raise ValueError("Controller identity changed. Pair again.")
        if not addresses or not any(a["address"] == session.target.ip for a in addresses):
            raise ValueError("The PC’s network address changed. Please refresh.")
        dest = setup.handheld_folder(cert, addresses)
        updates = {"host": (addresses[0]["address"] + "\n").encode(),
                   "routes.json": json.dumps(addresses).encode(),
                   "bluetooth": radio, "output": mode.encode()}
        if not read(dest/"name", 168):
            updates["name"] = session.target.name.encode()
        for name in updates:
            read(dest/name)
        # Check mutual TLS with the actual receiver before committing a new
        # pairing. This never captures input or creates a virtual gamepad.
        with tempfile.TemporaryDirectory(dir=root) as temporary:
            folder = Path(temporary)
            for name in ("host", "routes.json"):
                write(folder/name, updates[name])
            write(folder/"peer.pem", cert)
            try:
                link.verify_receiver(folder, identity_root=root)
            except (ValueError, OSError, RuntimeError):
                raise ValueError("Could not verify the receiver. Check TCP port 48762 and pair again.") from None
        for name, data in updates.items():
            write(dest/name, data)
        write(dest/"peer.pem", cert)
        return hashlib.sha256(cert).hexdigest()
