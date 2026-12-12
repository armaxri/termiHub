"""A tiny scripted VNC (RFB 3.8) server: a VNC fixture that needs no container.

The VNC fixtures of the integration lane (``tests/test_vnc.py``) are Linux
containers. The hosted macOS runners have no container runtime and the Windows
runner's daemon runs Windows containers, so every VNC test skipped there and
VNC was never driven in WKWebView or WebView2 (#7323). macOS's own Screen
Sharing needs an admin switch, so a product run on a developer Mac had no VNC
server either (#5537). This one is pure stdlib, runs unprivileged on a loopback
port and stops with the run:

* security type **None** (the app's VNC client accepts it on RFB 3.8),
* a static ``width`` x ``height`` four-quadrant desktop (the colours of
  :data:`~termihub_harness.fixtures.VNC_QUADRANT_COLORS`, so the existing
  canvas grades apply), sent as **Raw** rectangles in whatever true-colour
  pixel format the client asks for (``SetPixelFormat``),
* every key, pointer and clipboard event it receives is recorded, so a grade
  can check that input typed into the canvas reached the server,
* :class:`ScriptedVncTarget` stops and restarts it on the same port, which is
  the server outage the reconnect grades need,
* ``desktop="jpeg"`` serves the ``vnc-jpeg-server`` container's desktop
  instead (#7323): a 512x384 gradient at the top left, sent as a **Tight
  JPEG** rectangle to a client that asks for Tight and a JPEG quality level,
  on a grey (64, 64, 64) desktop, then one **CopyRect** of the gradient to
  (512, 384). The JPEG bytes are committed
  (``vnc_assets/jpeg_gradient.jpg``, made by ``make_jpeg_gradient.py``); the
  stdlib has no JPEG encoder.

It is not a general VNC server: no other encodings, no resize, no
authentication. The VeNCrypt and linked-SSH grades therefore stay on the
container fixtures. The protocol pieces (:func:`encode_pixel`,
:func:`raw_rect`, :func:`tight_jpeg_rect`, :func:`copy_rect`,
:func:`parse_pixel_format`) are pure and unit-tested in the normal lane
(``tests/test_product_run_vnc_server.py``), as is a full handshake against a
socket client.

Users: the product run (``tests/test_product_run_desktop.py``,
``tests/test_product_run_remote_desktop_tab.py``) and, where no container
runtime exists, the ``vnc_server_fixtures`` and ``vnc_jpeg_server_fixtures``
session fixtures of the integration lane.
"""

from __future__ import annotations

import socket
import struct
import threading
import time
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Optional

#: The quadrant colours (TL, TR, BL, BR), as the Docker VNC fixtures paint them.
QUADRANTS: dict[str, tuple[int, int, int]] = {
    "top-left": (255, 0, 0),
    "top-right": (0, 255, 0),
    "bottom-left": (0, 0, 255),
    "bottom-right": (255, 255, 255),
}

#: The server's native format: 32 bpp, depth 24, little endian, true colour, RGB888.
DEFAULT_FORMAT = struct.pack(">BBBBHHHBBB3x", 32, 24, 0, 1, 255, 255, 255, 16, 8, 0)

#: RFB encoding numbers the server sends or looks for in ``SetEncodings``.
ENCODING_RAW = 0
ENCODING_COPY_RECT = 1
ENCODING_TIGHT = 7
#: Tight JPEG quality levels 0..9 are the pseudo-encodings -32..-23.
JPEG_QUALITY_ENCODINGS = range(-32, -22)

#: The JPEG desktop (``desktop="jpeg"``), as ``tests/docker/vnc-jpeg-server``
#: paints it: the gradient at (0, 0), its server-side copy at
#: :data:`JPEG_COPY_TARGET`, grey everywhere else.
JPEG_GRADIENT_SIZE = (512, 384)
JPEG_COPY_TARGET = (512, 384)
JPEG_GREY = (64, 64, 64)
#: The gradient as a baseline JPEG (see ``vnc_assets/make_jpeg_gradient.py``).
JPEG_GRADIENT_FILE = Path(__file__).parent / "vnc_assets" / "jpeg_gradient.jpg"
#: How long after the first frame the CopyRect follows, like the container's
#: fill-then-copy loop: the client has painted the JPEG before it is copied.
COPY_DELAY = 1.5

DESKTOPS = ("quadrants", "jpeg")


@dataclass(frozen=True)
class PixelFormat:
    """An RFB ``PIXEL_FORMAT`` (true colour only)."""

    bits_per_pixel: int = 32
    depth: int = 24
    big_endian: bool = False
    true_colour: bool = True
    red_max: int = 255
    green_max: int = 255
    blue_max: int = 255
    red_shift: int = 16
    green_shift: int = 8
    blue_shift: int = 0


def parse_pixel_format(data: bytes) -> PixelFormat:
    """Decode the 16-byte ``PIXEL_FORMAT``; raises ``ValueError`` on a non-true-colour one."""
    if len(data) != 16:
        raise ValueError(f"PIXEL_FORMAT is 16 bytes, got {len(data)}")
    bpp, depth, big, true_colour, rmax, gmax, bmax, rs, gs, bs = struct.unpack(
        ">BBBBHHHBBB3x", data
    )
    if not true_colour:
        raise ValueError("colour-map pixel formats are not supported")
    if bpp not in (8, 16, 32):
        raise ValueError(f"unsupported bits-per-pixel {bpp}")
    return PixelFormat(bpp, depth, bool(big), True, rmax, gmax, bmax, rs, gs, bs)


def encode_pixel(rgb: tuple[int, int, int], fmt: PixelFormat) -> bytes:
    """One pixel of ``rgb`` (8-bit channels) in the client's format."""
    r, g, b = rgb
    value = (
        (r * fmt.red_max // 255) << fmt.red_shift
        | (g * fmt.green_max // 255) << fmt.green_shift
        | (b * fmt.blue_max // 255) << fmt.blue_shift
    )
    size = fmt.bits_per_pixel // 8
    return value.to_bytes(size, "big" if fmt.big_endian else "little")


def quadrant_at(x: int, y: int, width: int, height: int) -> str:
    """Which quadrant framebuffer pixel ``(x, y)`` lies in."""
    horizontal = "left" if x < width // 2 else "right"
    vertical = "top" if y < height // 2 else "bottom"
    return f"{vertical}-{horizontal}"


def raw_rect(
    x: int, y: int, w: int, h: int, *, width: int, height: int, fmt: PixelFormat
) -> bytes:
    """A Raw-encoded rectangle header + pixels of the quadrant desktop."""
    pixels = {name: encode_pixel(rgb, fmt) for name, rgb in QUADRANTS.items()}
    split_x = min(max(width // 2 - x, 0), w)
    rows = []
    for row_y in range(y, y + h):
        vertical = "top" if row_y < height // 2 else "bottom"
        rows.append(
            pixels[f"{vertical}-left"] * split_x + pixels[f"{vertical}-right"] * (w - split_x)
        )
    body = b"".join(rows)
    return struct.pack(">HHHHi", x, y, w, h, ENCODING_RAW) + body


def solid_rect(
    x: int, y: int, w: int, h: int, rgb: tuple[int, int, int], fmt: PixelFormat
) -> bytes:
    """A Raw-encoded rectangle of one colour."""
    return struct.pack(">HHHHi", x, y, w, h, ENCODING_RAW) + encode_pixel(rgb, fmt) * (w * h)


def jpeg_gradient_pixel(x: int, y: int) -> tuple[int, int, int]:
    """RGB of the JPEG desktop's gradient at (``x``, ``y``) within it."""
    gw, gh = JPEG_GRADIENT_SIZE
    return (x * 255 // (gw - 1), y * 255 // (gh - 1), 160)


def gradient_raw_rect(x: int, y: int, fmt: PixelFormat) -> bytes:
    """The gradient as a Raw rectangle at (``x``, ``y``): what a client that
    asked for no JPEG gets instead of :func:`tight_jpeg_rect`."""
    gw, gh = JPEG_GRADIENT_SIZE
    body = b"".join(
        encode_pixel(jpeg_gradient_pixel(gx, gy), fmt) for gy in range(gh) for gx in range(gw)
    )
    return struct.pack(">HHHHi", x, y, gw, gh, ENCODING_RAW) + body


def compact_length(length: int) -> bytes:
    """Tight's compact length: 7 bits per byte, low bits first, at most 3 bytes."""
    if not 0 <= length < 1 << 22:
        raise ValueError(f"a Tight compact length holds 0..{(1 << 22) - 1}, got {length}")
    out = bytearray([length & 0x7F])
    if length >= 0x80:
        out[0] |= 0x80
        out.append((length >> 7) & 0x7F)
        if length >= 0x4000:
            out[1] |= 0x80
            out.append(length >> 14)
    return bytes(out)


def tight_jpeg_rect(x: int, y: int, w: int, h: int, jpeg: bytes) -> bytes:
    """A Tight rectangle holding one JPEG image (compression control ``0x90``)."""
    return (
        struct.pack(">HHHHi", x, y, w, h, ENCODING_TIGHT)
        + bytes([0x90])
        + compact_length(len(jpeg))
        + jpeg
    )


def copy_rect(x: int, y: int, w: int, h: int, *, src_x: int, src_y: int) -> bytes:
    """A CopyRect: the client copies (``src_x``, ``src_y``, ``w``, ``h``) of its own
    framebuffer to (``x``, ``y``)."""
    return struct.pack(">HHHHiHH", x, y, w, h, ENCODING_COPY_RECT, src_x, src_y)


@lru_cache(maxsize=1)
def jpeg_gradient() -> bytes:
    """The committed JPEG of the gradient."""
    return JPEG_GRADIENT_FILE.read_bytes()


def wants_jpeg(encodings: list[int]) -> bool:
    """Whether a client's ``SetEncodings`` asks for Tight JPEG: Tight plus a
    JPEG quality level, as a Tight server needs before it sends JPEG."""
    return ENCODING_TIGHT in encodings and any(e in JPEG_QUALITY_ENCODINGS for e in encodings)


def jpeg_desktop_frame(
    width: int, height: int, fmt: PixelFormat, encodings: list[int], *, copied: bool
) -> list[bytes]:
    """The rectangles of a full frame of the JPEG desktop.

    The gradient as Tight JPEG (or Raw when the client asked for no JPEG), grey
    around it, and the copy at :data:`JPEG_COPY_TARGET` once it was made.
    """
    gw, gh = JPEG_GRADIENT_SIZE
    if wants_jpeg(encodings):
        gradient = tight_jpeg_rect(0, 0, gw, gh, jpeg_gradient())
    else:
        gradient = gradient_raw_rect(0, 0, fmt)
    rects = [
        gradient,
        solid_rect(gw, 0, width - gw, gh, JPEG_GREY, fmt),
        solid_rect(0, gh, width, height - gh, JPEG_GREY, fmt),
    ]
    if copied:
        rects.append(copy_rect(*JPEG_COPY_TARGET, gw, gh, src_x=0, src_y=0))
    return rects


class ScriptedVncServer:
    """One loopback RFB server thread; :meth:`close` (or the run's end) stops it."""

    def __init__(
        self,
        *,
        width: int = 1024,
        height: int = 768,
        name: str = "termiHub product run",
        port: int = 0,
        desktop: str = "quadrants",
    ):
        """``port`` 0 picks a free loopback port; a restart passes the old one.

        ``desktop`` is ``"quadrants"`` (the four colours) or ``"jpeg"`` (the
        Tight JPEG gradient and its CopyRect, which needs at least 1024x768).
        """
        if desktop not in DESKTOPS:
            raise ValueError(f"desktop is one of {DESKTOPS}, got {desktop!r}")
        gw, gh = JPEG_GRADIENT_SIZE
        if desktop == "jpeg" and (width < 2 * gw or height < 2 * gh):
            raise ValueError(f"the jpeg desktop needs at least {2 * gw}x{2 * gh}")
        self.width = width
        self.height = height
        self.desktop = desktop
        self.name = name
        self._events: list[str] = []
        self._lock = threading.Lock()
        self._connections = 0
        self._clients: list[threading.Thread] = []
        self._closed = threading.Event()
        # Set: framebuffer updates wait (the client sees a connected session
        # that has painted nothing yet, #5626) until :meth:`release_frames`.
        self._hold = threading.Event()
        self._sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self._sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self._sock.bind(("127.0.0.1", port))
        self._sock.listen(4)
        self._sock.settimeout(0.5)
        self.port: int = self._sock.getsockname()[1]
        self._thread = threading.Thread(target=self._accept_loop, name="vnc-server", daemon=True)
        self._thread.start()

    # ── reads for the grades ─────────────────────────────────────────────────
    def events(self) -> list[str]:
        with self._lock:
            return list(self._events)

    def connections(self) -> int:
        with self._lock:
            return self._connections

    def _record(self, event: str) -> None:
        with self._lock:
            self._events.append(event)

    # ── first-frame control (#5626) ─────────────────────────────────────────
    def hold_frames(self) -> None:
        """Answer no framebuffer update until :meth:`release_frames`."""
        self._hold.set()

    def release_frames(self) -> None:
        """Send the held (and every later) framebuffer update again."""
        self._hold.clear()

    def _wait_while_held(self, number: int) -> None:
        if not self._hold.is_set():
            return
        self._record(f"holding #{number}")
        while self._hold.is_set():
            if self._closed.wait(0.05):
                raise ConnectionError("server closing")
        self._record(f"released #{number}")

    # ── lifecycle ────────────────────────────────────────────────────────────
    def close(self) -> None:
        """Stop listening and drop every client (each sees its session end)."""
        self._closed.set()
        try:
            self._sock.close()
        except OSError:
            pass
        self._thread.join(timeout=5)
        with self._lock:
            clients = list(self._clients)
        for client in clients:
            client.join(timeout=5)

    def _accept_loop(self) -> None:
        while not self._closed.is_set():
            try:
                conn, _ = self._sock.accept()
            except socket.timeout:
                continue
            except OSError:
                return
            with self._lock:
                self._connections += 1
                number = self._connections
            client = threading.Thread(
                target=self._serve, args=(conn, number), name=f"vnc-conn-{number}", daemon=True
            )
            with self._lock:
                self._clients.append(client)
            client.start()

    # ── one client ───────────────────────────────────────────────────────────
    def _serve(self, conn: socket.socket, number: int) -> None:
        conn.settimeout(1.0)
        try:
            self._handshake(conn, number)
            self._message_loop(conn, number)
        except (OSError, ConnectionError, ValueError) as exc:
            self._record(f"closed #{number} {type(exc).__name__}: {exc}")
        finally:
            try:
                conn.close()
            except OSError:
                pass

    def _recv(self, conn: socket.socket, size: int) -> bytes:
        data = b""
        while len(data) < size:
            if self._closed.is_set():
                raise ConnectionError("server closing")
            try:
                chunk = conn.recv(size - len(data))
            except socket.timeout:
                continue
            if not chunk:
                raise ConnectionError("client hung up")
            data += chunk
        return data

    def _handshake(self, conn: socket.socket, number: int) -> None:
        conn.sendall(b"RFB 003.008\n")
        version = self._recv(conn, 12)
        self._record(f"version #{number} {version.decode('ascii', 'replace').strip()}")
        if version.startswith(b"RFB 003.003"):
            conn.sendall(struct.pack(">I", 1))  # 3.3: the server picks None
        else:
            conn.sendall(bytes([1, 1]))  # one type: None
            chosen = self._recv(conn, 1)[0]
            if chosen != 1:
                raise ValueError(f"client chose security type {chosen}")
            if version.startswith(b"RFB 003.008"):
                conn.sendall(struct.pack(">I", 0))  # SecurityResult OK
        shared = self._recv(conn, 1)[0]
        name = self.name.encode("utf-8")
        conn.sendall(
            struct.pack(">HH", self.width, self.height)
            + DEFAULT_FORMAT
            + struct.pack(">I", len(name))
            + name
        )
        self._record(f"connected #{number} shared={shared}")

    def _jpeg_desktop_update(
        self,
        conn: socket.socket,
        number: int,
        incremental: bool,
        fmt: PixelFormat,
        encodings: list[int],
        state: dict,
    ) -> None:
        """Answer one update request on the JPEG desktop.

        A full request gets the whole desktop; the first incremental one after
        it, :data:`COPY_DELAY` later, the CopyRect (when the client takes
        CopyRect); every later one an empty update, slowly.
        """
        if incremental and state["sent_full"]:
            if not state["copied"] and ENCODING_COPY_RECT in encodings:
                time.sleep(COPY_DELAY)
                gw, gh = JPEG_GRADIENT_SIZE
                state["copied"] = True
                self._record(f"copy-rect #{number} {gw}x{gh} to {JPEG_COPY_TARGET}")
                conn.sendall(
                    struct.pack(">BxH", 0, 1)
                    + copy_rect(*JPEG_COPY_TARGET, gw, gh, src_x=0, src_y=0)
                )
                return
            time.sleep(0.5)
            conn.sendall(struct.pack(">BxH", 0, 0))
            return
        rects = jpeg_desktop_frame(
            self.width, self.height, fmt, encodings, copied=state["copied"]
        )
        self._record(f"frame #{number} {self.width}x{self.height}")
        if wants_jpeg(encodings):
            self._record(f"jpeg #{number} {len(jpeg_gradient())} bytes")
        conn.sendall(struct.pack(">BxH", 0, len(rects)) + b"".join(rects))
        state["sent_full"] = True

    def _message_loop(self, conn: socket.socket, number: int) -> None:
        fmt = parse_pixel_format(DEFAULT_FORMAT)
        encodings: list[int] = []
        sent_full = False
        jpeg_state = {"sent_full": False, "copied": False}
        while not self._closed.is_set():
            kind = self._recv(conn, 1)[0]
            if kind == 0:  # SetPixelFormat
                fmt = parse_pixel_format(self._recv(conn, 19)[3:])
                self._record(f"pixel-format #{number} {fmt.bits_per_pixel}bpp")
            elif kind == 2:  # SetEncodings
                _, count = struct.unpack(">BH", self._recv(conn, 3))
                encodings = list(struct.unpack(f">{count}i", self._recv(conn, 4 * count)))
                self._record(f"encodings #{number} {encodings}")
            elif kind == 3:  # FramebufferUpdateRequest
                incremental, x, y, w, h = struct.unpack(">BHHHH", self._recv(conn, 9))
                self._wait_while_held(number)
                if self.desktop == "jpeg":
                    self._jpeg_desktop_update(
                        conn, number, bool(incremental), fmt, encodings, jpeg_state
                    )
                    continue
                x, y = min(x, self.width), min(y, self.height)
                w, h = min(w, self.width - x), min(h, self.height - y)
                if incremental and sent_full:
                    # Nothing changes on this desktop: answer slowly with no rectangles.
                    time.sleep(0.5)
                    conn.sendall(struct.pack(">BxH", 0, 0))
                    continue
                if not sent_full:
                    x, y, w, h = 0, 0, self.width, self.height
                if not sent_full:
                    # Before the send: a client that has read the frame must
                    # already find it in events() (#7322).
                    self._record(f"frame #{number} {w}x{h}")
                conn.sendall(
                    struct.pack(">BxH", 0, 1)
                    + raw_rect(x, y, w, h, width=self.width, height=self.height, fmt=fmt)
                )
                sent_full = True
            elif kind == 4:  # KeyEvent
                down, key = struct.unpack(">B2xI", self._recv(conn, 7))
                self._record(f"key #{number} {key:#x} {'down' if down else 'up'}")
            elif kind == 5:  # PointerEvent
                mask, x, y = struct.unpack(">BHH", self._recv(conn, 5))
                self._record(f"pointer #{number} {mask} {x},{y}")
            elif kind == 6:  # ClientCutText
                (length,) = struct.unpack(">3xI", self._recv(conn, 7))
                text = self._recv(conn, length).decode("latin-1")
                self._record(f"cut-text #{number} {text}")
            elif kind == 251:  # SetDesktopSize
                # Never advertised (no ExtendedDesktopSize), so a client should
                # not send it. One that does keeps its session: the desktop
                # stays as it is, which is what x11vnc answers too.
                w, h, screens = struct.unpack(">xHHBx", self._recv(conn, 7))
                self._recv(conn, 16 * screens)
                self._record(f"set-desktop-size #{number} {w}x{h} ignored")
            else:
                raise ValueError(f"unknown client message type {kind}")


def start_vnc_server(**kwargs) -> Optional[ScriptedVncServer]:
    """A started server, or ``None`` when no loopback port could be bound."""
    try:
        return ScriptedVncServer(**kwargs)
    except OSError:
        return None


class ScriptedVncTarget:
    """The scripted server as the integration lane's VNC fixture (#7323).

    Mirrors what the tests use of the container fixture: a ``port`` to connect
    to and :meth:`stop` / :meth:`start` for a server outage (the same two calls
    as :class:`~termihub_harness.fixtures.ContainerControl`). A restart comes
    back on the **same** port, as a restarted container does, so the app's
    reconnect reaches it.
    """

    #: The scripted server speaks security type None: the app may connect
    #: without raising its password prompt.
    asks_for_password = False

    def __init__(self, **server_kwargs) -> None:
        self._kwargs = server_kwargs
        self._server: Optional[ScriptedVncServer] = ScriptedVncServer(**server_kwargs)
        self.port: int = self._server.port

    @property
    def server(self) -> Optional[ScriptedVncServer]:
        """The running server, or ``None`` during an outage."""
        return self._server

    def stop(self, *, grace: int = 1) -> None:  # noqa: ARG002 - ContainerControl's signature
        """Take the server away: the port closes and every session drops."""
        if self._server is not None:
            self._server.close()
            self._server = None

    def start(self, *, timeout: float = 10.0) -> None:
        """Bring the server back on its port (retrying while the OS frees it)."""
        if self._server is not None:
            return
        deadline = time.monotonic() + timeout
        while True:
            try:
                self._server = ScriptedVncServer(**{**self._kwargs, "port": self.port})
                return
            except OSError:
                if time.monotonic() >= deadline:
                    raise
                time.sleep(0.2)

    def close(self) -> None:
        self.stop()


#: The scripted targets the session's ``vnc_server_fixtures`` (``"quadrants"``)
#: and ``vnc_jpeg_server_fixtures`` (``"jpeg"``) started, when the lane has no
#: container runtime. Per process: each xdist worker starts its own, on its
#: own free port, so two workers never contend for one.
_active_targets: dict[str, ScriptedVncTarget] = {}


def set_active_target(target: Optional[ScriptedVncTarget], desktop: str = "quadrants") -> None:
    if desktop not in DESKTOPS:
        raise ValueError(f"desktop is one of {DESKTOPS}, got {desktop!r}")
    if target is None:
        _active_targets.pop(desktop, None)
    else:
        _active_targets[desktop] = target


def active_target(desktop: str = "quadrants") -> Optional[ScriptedVncTarget]:
    """The session's scripted VNC target for ``desktop``, or ``None`` on the
    container fixture."""
    return _active_targets.get(desktop)


def is_scripted_port(port: int) -> bool:
    """Whether ``port`` is one of the session's scripted servers (which ask for
    no password), not a container's."""
    return any(target.port == port for target in _active_targets.values())
