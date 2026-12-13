"""Unit tests for the scripted VNC server (#5537, #7323), normal lane."""

from __future__ import annotations

import socket
import struct
import time

import pytest

from termihub_harness import vnc_server
from termihub_harness.vnc_server import (
    DEFAULT_FORMAT,
    JPEG_COPY_TARGET,
    JPEG_GRADIENT_FILE,
    JPEG_GRADIENT_SIZE,
    JPEG_GREY,
    PixelFormat,
    ScriptedVncServer,
    ScriptedVncTarget,
    active_target,
    compact_length,
    copy_rect,
    encode_pixel,
    is_scripted_port,
    jpeg_gradient,
    jpeg_gradient_pixel,
    parse_pixel_format,
    quadrant_at,
    raw_rect,
    set_active_target,
    tight_jpeg_rect,
    wants_jpeg,
)


def test_default_format_round_trips():
    fmt = parse_pixel_format(DEFAULT_FORMAT)
    assert fmt == PixelFormat()


def test_colour_map_format_is_refused():
    data = struct.pack(">BBBBHHHBBB3x", 8, 8, 0, 0, 0, 0, 0, 0, 0, 0)
    with pytest.raises(ValueError):
        parse_pixel_format(data)


@pytest.mark.parametrize(
    ("fmt", "rgb", "want"),
    [
        (PixelFormat(), (255, 0, 0), bytes([0, 0, 255, 0])),
        (PixelFormat(big_endian=True), (255, 0, 0), bytes([0, 255, 0, 0])),
        # RGB565, little endian: red = 0xf800.
        (
            PixelFormat(16, 16, False, True, 31, 63, 31, 11, 5, 0),
            (255, 0, 0),
            bytes([0x00, 0xF8]),
        ),
    ],
)
def test_encode_pixel(fmt, rgb, want):
    assert encode_pixel(rgb, fmt) == want


def test_quadrants():
    assert quadrant_at(0, 0, 100, 80) == "top-left"
    assert quadrant_at(50, 0, 100, 80) == "top-right"
    assert quadrant_at(10, 40, 100, 80) == "bottom-left"
    assert quadrant_at(99, 79, 100, 80) == "bottom-right"


def test_raw_rect_paints_each_quadrant():
    fmt = PixelFormat()
    data = raw_rect(0, 0, 4, 2, width=4, height=2, fmt=fmt)
    assert struct.unpack(">HHHHi", data[:12]) == (0, 0, 4, 2, 0)
    body = data[12:]
    assert len(body) == 4 * 2 * 4
    red, green = encode_pixel((255, 0, 0), fmt), encode_pixel((0, 255, 0), fmt)
    assert body[:16] == red * 2 + green * 2


def _recv(sock: socket.socket, size: int) -> bytes:
    data = b""
    while len(data) < size:
        chunk = sock.recv(size - len(data))
        assert chunk, "server hung up"
        data += chunk
    return data


def test_handshake_frame_and_input_events():
    server = ScriptedVncServer(width=8, height=4)
    try:
        with socket.create_connection(("127.0.0.1", server.port), timeout=5) as sock:
            assert _recv(sock, 12) == b"RFB 003.008\n"
            sock.sendall(b"RFB 003.008\n")
            assert _recv(sock, 2) == bytes([1, 1])
            sock.sendall(bytes([1]))
            assert _recv(sock, 4) == struct.pack(">I", 0)
            sock.sendall(bytes([1]))
            w, h = struct.unpack(">HH", _recv(sock, 4))
            assert (w, h) == (8, 4)
            _recv(sock, 16)
            (name_len,) = struct.unpack(">I", _recv(sock, 4))
            _recv(sock, name_len)
            sock.sendall(struct.pack(">BxH", 2, 1) + struct.pack(">i", 0))
            sock.sendall(struct.pack(">BBHHHH", 3, 0, 0, 0, 8, 4))
            header = _recv(sock, 4)
            assert struct.unpack(">BxH", header) == (0, 1)
            _recv(sock, 12 + 8 * 4 * 4)
            sock.sendall(struct.pack(">BB2xI", 4, 1, 0x61))
            sock.sendall(struct.pack(">BBHH", 5, 1, 3, 2))
            deadline = time.monotonic() + 5
            while time.monotonic() < deadline:
                events = server.events()
                if any(e.startswith("pointer") for e in events):
                    break
                time.sleep(0.05)
        events = server.events()
        assert "key #1 0x61 down" in events
        assert "pointer #1 1 3,2" in events
        assert "frame #1 8x4" in events
        assert server.connections() == 1
    finally:
        server.close()


def _handshake_and_request(sock: socket.socket, width: int, height: int) -> None:
    assert _recv(sock, 12) == b"RFB 003.008\n"
    sock.sendall(b"RFB 003.008\n")
    _recv(sock, 2)
    sock.sendall(bytes([1]))
    _recv(sock, 4)
    sock.sendall(bytes([1]))
    _recv(sock, 4 + 16)
    (name_len,) = struct.unpack(">I", _recv(sock, 4))
    _recv(sock, name_len)
    sock.sendall(struct.pack(">BBHHHH", 3, 0, 0, 0, width, height))


def test_held_frames_wait_until_released():
    """#5626: a held server is connected but paints nothing until released."""
    server = ScriptedVncServer(width=8, height=4)
    server.hold_frames()
    try:
        with socket.create_connection(("127.0.0.1", server.port), timeout=5) as sock:
            _handshake_and_request(sock, 8, 4)
            sock.settimeout(0.5)
            with pytest.raises(socket.timeout):
                sock.recv(4)
            assert "holding #1" in server.events()
            server.release_frames()
            sock.settimeout(5)
            assert struct.unpack(">BxH", _recv(sock, 4)) == (0, 1)
        assert "released #1" in server.events()
        assert "frame #1 8x4" in server.events()
    finally:
        server.close()


def test_a_frame_the_client_has_read_is_already_recorded(monkeypatch):
    """#7322: the frame event is recorded before the frame is sent.

    The server used to record ``frame #…`` after ``sendall``, so a client that
    asserted on events() right after reading the frame raced the server thread
    (PR-gate reds 48529403607 and 48481558146). A slow recorder makes that
    race certain: this fails if the record moves back behind the send.
    """
    record = ScriptedVncServer._record

    def slow_record(self, event):
        if event.startswith("frame "):
            time.sleep(0.3)
        record(self, event)

    monkeypatch.setattr(ScriptedVncServer, "_record", slow_record)
    server = ScriptedVncServer(width=8, height=4)
    try:
        with socket.create_connection(("127.0.0.1", server.port), timeout=5) as sock:
            _handshake_and_request(sock, 8, 4)
            assert struct.unpack(">BxH", _recv(sock, 4)) == (0, 1)
            assert "frame #1 8x4" in server.events()
    finally:
        server.close()


# ── The integration lane's fixture (#7323) ───────────────────────────────────


def _read_frame_header(port: int) -> tuple[int, int]:
    with socket.create_connection(("127.0.0.1", port), timeout=5) as sock:
        _handshake_and_request(sock, 8, 4)
        return struct.unpack(">BxH", _recv(sock, 4))


def test_a_target_restarts_on_the_same_port():
    """A restarted server is where the app's reconnect looks for it."""
    target = ScriptedVncTarget(width=8, height=4)
    try:
        port = target.port
        assert _read_frame_header(port) == (0, 1)
        target.stop()
        assert target.server is None
        with pytest.raises(OSError):
            socket.create_connection(("127.0.0.1", port), timeout=2).close()
        target.start()
        assert target.port == port
        assert _read_frame_header(port) == (0, 1)
        target.start()  # already running: a no-op, as for a running container
        assert target.port == port
    finally:
        target.close()


def test_stopping_a_target_ends_the_sessions_it_serves():
    """The outage the reconnect grades need: an open session sees its end."""
    target = ScriptedVncTarget(width=8, height=4)
    try:
        with socket.create_connection(("127.0.0.1", target.port), timeout=5) as sock:
            _handshake_and_request(sock, 8, 4)
            assert struct.unpack(">BxH", _recv(sock, 4)) == (0, 1)
            _recv(sock, 12 + 8 * 4 * 4)  # the rectangle header and its pixels
            target.stop()
            sock.settimeout(5)
            assert sock.recv(1) == b"", "the session stayed open through the outage"
    finally:
        target.close()


def test_a_fixed_port_is_honoured_and_a_taken_one_is_an_error():
    first = ScriptedVncServer(width=8, height=4)
    try:
        with pytest.raises(OSError):
            ScriptedVncServer(width=8, height=4, port=first.port)
    finally:
        first.close()
    again = ScriptedVncServer(width=8, height=4, port=first.port)
    try:
        assert again.port == first.port
    finally:
        again.close()


def test_the_active_target_is_none_unless_a_fixture_set_it():
    assert active_target() is None
    target = ScriptedVncTarget(width=8, height=4)
    try:
        set_active_target(target)
        assert active_target() is target
        assert target.asks_for_password is False
    finally:
        set_active_target(None)
        target.close()
    assert active_target() is None


def test_the_vnc_suites_that_run_without_a_container_use_the_fixtures_port():
    """Render, resize and reconnect must not name the container's port: on the
    macOS and Windows lanes the scripted server listens on another one."""
    import ast
    from pathlib import Path

    tree = ast.parse((Path(__file__).parent / "test_vnc.py").read_text(encoding="utf-8"))
    scripted = {
        "TestVncRender": "vnc_server_fixtures",
        "TestVncResize": "vnc_server_fixtures",
        "TestVncReconnect": "vnc_server_fixtures",
        "TestVncJpegPassThrough": "vnc_jpeg_server_fixtures",
    }
    seen = set()
    for node in tree.body:
        if isinstance(node, ast.ClassDef) and node.name in scripted:
            seen.add(node.name)
            names = {sub.id for sub in ast.walk(node) if isinstance(sub, ast.Name)}
            for port, helper in (("VNC_PORT", "vnc_port"), ("VNC_JPEG_PORT", "vnc_jpeg_port")):
                assert port not in names, f"{node.name} names {port}; use self.{helper}()"
            assert "ContainerControl" not in names, (
                f"{node.name} names ContainerControl; use self.vnc_server_control()"
            )
            fixtures = [
                arg.value
                for deco in node.decorator_list
                if isinstance(deco, ast.Call)
                for arg in deco.args
                if isinstance(arg, ast.Constant)
            ]
            assert fixtures == [scripted[node.name]], (node.name, fixtures)
    assert seen == set(scripted)


def test_a_set_desktop_size_request_is_ignored_and_the_session_stays():
    """A window resize must not end the session on a server that cannot resize."""
    server = ScriptedVncServer(width=8, height=4)
    try:
        with socket.create_connection(("127.0.0.1", server.port), timeout=5) as sock:
            _handshake_and_request(sock, 8, 4)
            assert struct.unpack(">BxH", _recv(sock, 4)) == (0, 1)
            _recv(sock, 12 + 8 * 4 * 4)
            # SetDesktopSize to 16x8 with one screen, then a key the server must still read.
            sock.sendall(struct.pack(">BxHHBx", 251, 16, 8, 1) + struct.pack(">IHHHHI", 1, 0, 0, 16, 8, 0))
            sock.sendall(struct.pack(">BBxxI", 4, 1, 0x61))
            deadline = time.monotonic() + 5
            while time.monotonic() < deadline and not any(
                e.startswith("key #1") for e in server.events()
            ):
                time.sleep(0.05)
        assert "set-desktop-size #1 16x8 ignored" in server.events()
        assert "key #1 0x61 down" in server.events()
    finally:
        server.close()


# ── The JPEG desktop (#7323) ─────────────────────────────────────────────────


@pytest.mark.parametrize(
    ("length", "want"),
    [
        (0, b"\x00"),
        (127, b"\x7f"),
        (128, b"\x80\x01"),
        (16383, b"\xff\x7f"),
        (16384, b"\x80\x80\x01"),
        ((1 << 22) - 1, b"\xff\xff\xff"),
    ],
)
def test_compact_length(length, want):
    assert compact_length(length) == want


@pytest.mark.parametrize("length", [-1, 1 << 22])
def test_compact_length_out_of_range_is_refused(length):
    with pytest.raises(ValueError):
        compact_length(length)


def test_tight_jpeg_and_copy_rect_bytes():
    data = tight_jpeg_rect(1, 2, 3, 4, b"\xff\xd8xyz")
    assert struct.unpack(">HHHHi", data[:12]) == (1, 2, 3, 4, 7)
    assert data[12:] == b"\x90\x05\xff\xd8xyz"
    assert copy_rect(512, 384, 10, 20, src_x=5, src_y=6) == struct.pack(
        ">HHHHiHH", 512, 384, 10, 20, 1, 5, 6
    )


def test_jpeg_is_sent_only_for_tight_with_a_quality_level():
    assert wants_jpeg([7, 16, -24, 1, 0])  # the app's encodings for quality "high"
    assert not wants_jpeg([7, 16, 1, 0])  # lossless: Tight but no quality level
    assert not wants_jpeg([-24, 1, 0])  # a quality level without Tight
    assert not wants_jpeg([1, 0, -223])


def _jpeg_size(data: bytes) -> tuple[int, int, int]:
    """(width, height, components) from the baseline SOF0 marker; fails on any
    other frame type (the webview and the backend decode baseline JPEG)."""
    assert data[:2] == b"\xff\xd8", "no JPEG SOI marker"
    assert data[-2:] == b"\xff\xd9", "no JPEG EOI marker"
    i = 2
    while i < len(data):
        assert data[i] == 0xFF, f"bad marker at {i}"
        marker = data[i + 1]
        (seg_len,) = struct.unpack(">H", data[i + 2 : i + 4])
        assert marker not in (0xC1, 0xC2, 0xC3), f"not baseline: SOF {marker:#x}"
        if marker == 0xC0:
            height, width, comps = struct.unpack(">HHB", data[i + 5 : i + 10])
            return width, height, comps
        i += 2 + seg_len
    raise AssertionError("no SOF0 marker")


def test_the_committed_jpeg_is_the_baseline_gradient_size():
    assert _jpeg_size(jpeg_gradient()) == (*JPEG_GRADIENT_SIZE, 3)
    assert JPEG_GRADIENT_FILE.read_bytes() == jpeg_gradient()


def test_the_jpeg_desktop_matches_what_test_vnc_grades():
    """The scripted JPEG desktop and the grades of TestVncJpegPassThrough
    describe the same picture: gradient size, copy target, grey and formula."""
    import ast
    from pathlib import Path

    tree = ast.parse((Path(__file__).parent / "test_vnc.py").read_text(encoding="utf-8"))
    values = {
        node.targets[0].id: ast.literal_eval(node.value)
        for node in tree.body
        if isinstance(node, ast.Assign)
        and len(node.targets) == 1
        and isinstance(node.targets[0], ast.Name)
        and node.targets[0].id in ("JPEG_GRADIENT_SIZE", "JPEG_COPY_TARGET", "JPEG_GREY")
    }
    assert values == {
        "JPEG_GRADIENT_SIZE": JPEG_GRADIENT_SIZE,
        "JPEG_COPY_TARGET": JPEG_COPY_TARGET,
        "JPEG_GREY": JPEG_GREY,
    }
    assert jpeg_gradient_pixel(0, 0) == (0, 0, 160)
    assert jpeg_gradient_pixel(511, 383) == (255, 255, 160)
    assert jpeg_gradient_pixel(256, 192) == (127, 127, 160)


@pytest.mark.parametrize(
    "kwargs",
    [{"desktop": "photo"}, {"desktop": "jpeg", "width": 800, "height": 600}],
)
def test_a_bad_desktop_is_refused(kwargs):
    with pytest.raises(ValueError):
        ScriptedVncServer(**kwargs)


def _jpeg_session(port: int, encodings: list[int]) -> socket.socket:
    sock = socket.create_connection(("127.0.0.1", port), timeout=10)
    assert _recv(sock, 12) == b"RFB 003.008\n"
    sock.sendall(b"RFB 003.008\n")
    _recv(sock, 2)
    sock.sendall(bytes([1]))
    _recv(sock, 4)
    sock.sendall(bytes([1]))
    _recv(sock, 4 + 16)
    (name_len,) = struct.unpack(">I", _recv(sock, 4))
    _recv(sock, name_len)
    sock.sendall(
        struct.pack(">BxH", 2, len(encodings)) + struct.pack(f">{len(encodings)}i", *encodings)
    )
    sock.sendall(struct.pack(">BBHHHH", 3, 0, 0, 0, 1024, 768))
    return sock


def _read_rect(sock: socket.socket) -> tuple[tuple[int, int, int, int, int], bytes]:
    """One rectangle of an update: its header and its payload (32 bpp)."""
    x, y, w, h, encoding = struct.unpack(">HHHHi", _recv(sock, 12))
    if encoding == 0:
        return (x, y, w, h, encoding), _recv(sock, w * h * 4)
    if encoding == 1:
        return (x, y, w, h, encoding), _recv(sock, 4)
    assert encoding == 7, encoding
    control = _recv(sock, 1)
    assert control == b"\x90", control
    length = 0
    for shift in (0, 7, 14):
        byte = _recv(sock, 1)[0]
        length |= (byte & (0x7F if shift < 14 else 0xFF)) << shift
        if shift == 14 or not byte & 0x80:
            break
    return (x, y, w, h, encoding), _recv(sock, length)


def test_the_jpeg_desktop_sends_tight_jpeg_then_one_copy_rect(monkeypatch):
    monkeypatch.setattr(vnc_server, "COPY_DELAY", 0.0)
    server = ScriptedVncServer(width=1024, height=768, desktop="jpeg")
    try:
        with _jpeg_session(server.port, [7, 16, -24, -255, 1, 0]) as sock:
            assert struct.unpack(">BxH", _recv(sock, 4)) == (0, 3)
            header, payload = _read_rect(sock)
            assert header == (0, 0, 512, 384, 7)
            assert payload == jpeg_gradient()
            grey = encode_pixel(JPEG_GREY, PixelFormat())
            for want in ((512, 0, 512, 384, 0), (0, 384, 1024, 384, 0)):
                header, payload = _read_rect(sock)
                assert header == want
                assert payload == grey * (want[2] * want[3])
            # The next incremental request brings the copy, the one after nothing.
            sock.sendall(struct.pack(">BBHHHH", 3, 1, 0, 0, 1024, 768))
            assert struct.unpack(">BxH", _recv(sock, 4)) == (0, 1)
            header, payload = _read_rect(sock)
            assert header == (512, 384, 512, 384, 1)
            assert struct.unpack(">HH", payload) == (0, 0)
            sock.sendall(struct.pack(">BBHHHH", 3, 1, 0, 0, 1024, 768))
            assert struct.unpack(">BxH", _recv(sock, 4)) == (0, 0)
            # A full refresh after the copy repaints the copy too.
            sock.sendall(struct.pack(">BBHHHH", 3, 0, 0, 0, 1024, 768))
            assert struct.unpack(">BxH", _recv(sock, 4)) == (0, 4)
            headers = [_read_rect(sock)[0] for _ in range(4)]
            assert headers[-1] == (512, 384, 512, 384, 1)
        events = server.events()
        assert "frame #1 1024x768" in events
        assert f"jpeg #1 {len(jpeg_gradient())} bytes" in events
        assert "copy-rect #1 512x384 to (512, 384)" in events
    finally:
        server.close()


def test_the_jpeg_desktop_sends_raw_pixels_to_a_client_that_asked_for_no_jpeg():
    """Lossless quality: no JPEG quality level, so the gradient goes as Raw."""
    server = ScriptedVncServer(width=1024, height=768, desktop="jpeg")
    try:
        with _jpeg_session(server.port, [7, 16, 1, 0]) as sock:
            assert struct.unpack(">BxH", _recv(sock, 4)) == (0, 3)
            header, payload = _read_rect(sock)
            assert header == (0, 0, 512, 384, 0)
            fmt = PixelFormat()
            for x, y in ((0, 0), (511, 0), (100, 383), (256, 192)):
                offset = (y * 512 + x) * 4
                assert payload[offset : offset + 4] == encode_pixel(jpeg_gradient_pixel(x, y), fmt)
        assert not any(e.startswith("jpeg #") for e in server.events())
    finally:
        server.close()


def test_active_targets_are_kept_per_desktop():
    quadrants = ScriptedVncTarget(width=8, height=4)
    jpeg = ScriptedVncTarget(width=1024, height=768, desktop="jpeg")
    try:
        set_active_target(quadrants)
        set_active_target(jpeg, "jpeg")
        assert active_target() is quadrants
        assert active_target("jpeg") is jpeg
        assert is_scripted_port(quadrants.port) and is_scripted_port(jpeg.port)
        set_active_target(None)
        assert active_target() is None and active_target("jpeg") is jpeg
        assert not is_scripted_port(quadrants.port)
        with pytest.raises(ValueError):
            set_active_target(jpeg, "photo")
    finally:
        set_active_target(None)
        set_active_target(None, "jpeg")
        quadrants.close()
        jpeg.close()
    assert active_target("jpeg") is None
