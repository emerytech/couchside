# SPDX-License-Identifier: AGPL-3.0-only
"""Handheld receiver setup. Only the GTK thread changes the visible screen."""
import threading

from .launcher import BLUE, BORDER, CARD, CLOSE, DEEP, GREEN, INK, MUTED, RED, _inside, _symbol

BACK = (894, 28, 176, 58)
ROWS = tuple((64, 264 + i*102, 1156, 88) for i in range(3))
MORE = (64, 604, 194, 64)
REFRESH = (796, 604, 178, 64)
MANUAL = (990, 604, 230, 64)
KEYS = {(683 + (i%3)*172, 156 + (i//3)*97, 160, 84): ch
        for i, ch in enumerate("123456789.0<")}
SUBMIT = (683, 565, 504, 78)


def _cancel(session):
    """A closed or superseded prompt must not hold open a code on the TV."""
    from . import pairing
    try:
        pairing.cancel(session)
    except (OSError, RuntimeError, ValueError):
        pass  # The short-lived prompt will expire independently.


class Picker:
    def __init__(self, choices, idle_add, redraw, paired):
        self.choices, self.idle_add, self.redraw, self.paired = choices, idle_add, redraw, paired
        self.page = self.value = self.error = ""
        self.revision = self.offset = 0
        self.results = []
        self.known_addresses = set()
        self.session = self.target = self.focus = None
        self._reply_lock = threading.Lock()
        self._pending_prompt = None

    def _show(self, page, error=""):
        # The GTK loop may stop without delivering an already queued reply.
        with self._reply_lock:
            self.revision += 1
            abandoned, self._pending_prompt = self._pending_prompt, None
        if abandoned is not None:
            threading.Thread(target=_cancel, args=(abandoned,), daemon=False).start()
        self.page, self.error, self.focus = page, error, None
        self.redraw()

    def close(self):
        if self.session and self.page != "saving":
            threading.Thread(target=_cancel, args=(self.session,), daemon=False).start()
        self.session = self.target = None
        self.value = ""
        self._show("")

    def _request(self, page, operation, *args):
        self._show(page)
        revision = self.revision

        def work():
            from . import pairing
            result, error, retry = None, "", False
            try:
                result = operation(*args)
            except pairing.RetryPin as exc:
                error, retry = str(exc) or "Check the PIN and try again.", page == "saving"
            except (ValueError, RuntimeError) as exc:
                error = str(exc) or "Check the PC and try again."
            except Exception:
                error = "Couldn’t reach Couchside. Check the PC and try again."
            # Only a newly issued code or a retry still holds a TV prompt.
            prompt = result if page == "request" else args[0] if retry else None
            with self._reply_lock:
                current = revision == self.revision
                if current:
                    self._pending_prompt = prompt
            if current:
                self.idle_add(complete, result, error, retry)
            elif prompt is not None:
                _cancel(prompt)

        def complete(result, error, retry):
            with self._reply_lock:
                if self.revision != revision:
                    return False
                self._pending_prompt = None
            if error:
                if page == "lookup":
                    self._show("address", error)
                elif retry:
                    self._show("pin", error)
                else:
                    self.close()
                    self._show("list", error)
            elif page == "scanning":
                self.results = result
                self._show("list")
            elif page == "lookup":
                # Confirm the name and address before opening anything on a TV.
                self.results, self.offset, self.value = [result], 0, ""
                self._show("list")
            elif page == "request":
                self.session = result
                self._show("pin")
            else:
                self.close()
                try:
                    self.choices.reload(result)
                    self.paired()
                except (OSError, RuntimeError, ValueError):
                    self._show("list", "Paired. Reopen Virtual Controller to refresh your saved PCs.")
            return False

        # Keep bounded requests that can change trust alive until they finish,
        # even if the user closes the window mid-save. Discovery is disposable.
        threading.Thread(target=work, args=(), daemon=page in ("scanning", "lookup")).start()

    def scan(self):
        from . import discovery, link
        # An address match only changes the label. Re-enrollment still needs
        # the TV code, certificate checks and a verified receiver connection.
        self.known_addresses = {pc.host for pc in self.choices.items}
        for pc in self.choices.items:
            self.known_addresses.update(hint["address"] for hint in link.read_hints(pc.folder))
        self.results, self.offset = [], 0
        self._request("scanning", discovery.discover)

    def _ready(self):
        return len(self.value) == 6 if self.page == "pin" else bool(self.value)

    def targets(self):
        controls = ()
        if self.page == "list":
            controls = ROWS[:len(self.results)-self.offset]
            if len(self.results) > len(ROWS):
                controls += (MORE,)
            controls += (REFRESH, MANUAL)
        elif self.page in ("pin", "address"):
            controls = tuple(b for b, v in KEYS.items() if v != "." or self.page == "address")
            if self._ready():
                controls += (SUBMIT,)
        if self.page != "saving" and (self.choices.items or self.page not in ("list", "scanning")):
            controls += (BACK,)
        return controls + (CLOSE,)

    def _input(self, ch):
        if ch == "<":
            self.value = self.value[:-1]
        elif self.page == "address" or ch != ".":
            self.value = (self.value + ch)[:6 if self.page == "pin" else 15]
        self.error = ""
        self.redraw()

    def activate(self, bounds):
        from . import discovery, pairing
        if bounds not in self.targets() or bounds == CLOSE:
            return
        if bounds == BACK:
            page = self.page
            self.close()
            if page not in ("list", "scanning"):
                self._show("list")
        elif bounds == REFRESH:
            self.scan()
        elif bounds == MANUAL:
            self._show("address")
        elif bounds == MORE:
            self.offset += len(ROWS)
            if self.offset >= len(self.results):
                self.offset = 0
            self._show("list")
        elif bounds in ROWS:
            self.target = self.results[self.offset + ROWS.index(bounds)]
            self._request("request", pairing.begin, self.choices.root, self.target)
        elif bounds in KEYS:
            self._input(KEYS[bounds])
        elif bounds == SUBMIT:
            if self.page == "address":
                self._request("lookup", discovery.manual, self.value)
            else:
                code, self.value = self.value, ""
                self._request("saving", pairing.finish, self.session, code)

    def key(self, gdk, key):
        """Return the requested action, keeping focus inside this page."""
        targets = self.targets()
        if key == gdk.KEY_Escape:
            return BACK if BACK in targets else CLOSE
        if key in (gdk.KEY_Tab, gdk.KEY_Left, gdk.KEY_Right, gdk.KEY_Up, gdk.KEY_Down):
            step = -1 if key in (gdk.KEY_Left, gdk.KEY_Up) else 1
            if self.focus in KEYS and key in (gdk.KEY_Up, gdk.KEY_Down):
                x, y, w, h = self.focus
                bounds = (x, y + 97*step, w, h)
                if bounds in targets:
                    self.focus = bounds
                elif step > 0:
                    self.focus = SUBMIT if SUBMIT in targets else next(b for b in KEYS if KEYS[b] == "0")
                else:
                    self.focus = BACK
            else:
                self.focus = (targets[(targets.index(self.focus)+step) % len(targets)]
                              if self.focus in targets else targets[0])
            self.redraw()
        elif key in (gdk.KEY_Return, gdk.KEY_KP_Enter, gdk.KEY_space):
            if self.focus in targets:
                return self.focus
            if SUBMIT in targets:
                return SUBMIT
        elif self.page in ("pin", "address"):
            code = gdk.keyval_to_unicode(key)
            if key == gdk.KEY_BackSpace:
                self._input("<")
            elif code in range(48, 58) or code == 46:
                self._input(chr(code))
            self.focus = None

    def draw(self, d, button):
        if BACK in self.targets():
            label = "Saved PCs" if self.page in ("list", "scanning") else "Back"
            button(BACK, label, "back", CARD, BLUE, BORDER)
        if self.page in ("address", "pin"):
            self._keypad(d, button)
            return
        d.text(64, 170, "Find a PC", 42, bold=True)
        d.text(64, 223, "Choose a PC to show a pairing code on its screen.", 22, MUTED)
        if self.page != "list" or not self.results:
            title, hint = {
                "scanning": ("Looking for PCs…", "Searching your local network for Couchside."),
                "lookup": ("Checking address…", "Waiting for the PC to respond."),
                "request": ("Requesting a code…", "Look at the screen of the PC you selected."),
                "saving": ("Pairing controller…", "First-time setup can take a minute. Keep both devices awake."),
                "list": ("No PCs found", "Wake the PC and check that Couchside is up to date on both devices."),
            }[self.page]
            _symbol(d, "host", 640, 336, BLUE)
            d.text(640, 398, title, 32, center=True, bold=True)
            d.text(640, 449, hint, 21, MUTED, center=True)
        if self.page != "list":
            return
        for bounds, pc in zip(ROWS, self.results[self.offset:]):
            x, y, w, h = bounds
            d.box(*bounds, 14, CARD, BLUE if self.focus == bounds else BORDER, 2)
            _symbol(d, "host", x+44, y+h/2, BLUE)
            d.text(x+82, y+h/2, pc.name, 25, bold=True, limit=590)
            d.text(x+686, y+h/2, pc.ip, 21, MUTED, mono=True, limit=244)
            if pc.ip in self.known_addresses:
                d.text(x+w-188, y+h/2, "Pair again", 21, BLUE, bold=True)
            else:
                d.text(x+w-118, y+h/2, "Pair", 21, GREEN, bold=True)
            _symbol(d, "next", x+w-44, y+h/2, GREEN)
        if self.error:
            d.text(64, 576, self.error, 18, RED, limit=1156)
        if len(self.results) > len(ROWS):
            button(MORE, f"More {self.offset//3+1}/{(len(self.results)+2)//3}", "next", CARD, BLUE, BORDER)
        else:
            d.text(64, 636, "Both devices must be on the same home network.", 19, MUTED)
        button(REFRESH, "Refresh", "search", CARD, BLUE, BORDER)
        button(MANUAL, "Enter IP address", "keyboard", CARD, INK, BORDER)

    def _keypad(self, d, button):
        pin = self.page == "pin"
        d.text(64, 187, "Pair controller" if pin else "Enter IP address", 40, bold=True)
        if pin:
            d.text(64, 250, self.target.name, 23, BLUE, bold=True, limit=550)
            d.text(64, 312, "Compare this code with the one on your TV.", 21, MUTED)
            d.text(64, 367, self.session.check, 37, GREEN, bold=True, mono=True)
            d.text(64, 440, "If it matches, enter the six-digit PIN.", 22)
            for i in range(6):
                x = 64 + i * 88
                d.box(x, 479, 74, 86, 12, DEEP, GREEN if i == len(self.value) else BORDER, 2)
                if i < len(self.value):
                    d.text(x+37, 522, self.value[i], 36, mono=True, center=True, bold=True)
        else:
            d.text(64, 271, "Use your PC’s private IPv4 address.", 22, MUTED)
            d.text(64, 310, "You can find it in the PC’s network settings.", 22, MUTED)
            d.box(64, 372, 550, 94, 14, DEEP, GREEN, 2)
            d.text(92, 419, self.value or "192.168.1.10", 35, INK if self.value else MUTED, mono=True)
        if self.error:
            words = self.error[:250].split()
            for row in range(3):
                if not words:
                    break
                line = words.pop(0)
                while words and len(line) + len(words[0]) < 50:
                    line += " " + words.pop(0)
                d.text(64, 598+row*25, line, 19, RED, limit=575)
        for bounds, key in KEYS.items():
            if key == "." and pin:
                continue
            x, y, w, h = bounds
            d.box(*bounds, 14, CARD, BLUE if self.focus == bounds else BORDER, 2)
            d.text(x+w/2, y+h/2, "Delete" if key == "<" else key, 22 if key == "<" else 30,
                   INK, center=True, bold=True)
        button(SUBMIT, "Pair controller" if pin else "Find PC", "host" if pin else "search",
               GREEN if self._ready() else CARD, DEEP if self._ready() else MUTED)
