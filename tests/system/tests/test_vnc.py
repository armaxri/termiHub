"""VNC end-to-end UI tests through the bridge harness.

``crates/core/tests/vnc.rs`` covers the ``vnc`` backend against real servers, but
nothing covered a VNC session through the app itself: opening the tab, mounting
the canvas, painting pixels, resizing, and surviving a server outage. These
suites drive the real app against the Docker ``vnc`` profile fixtures:

* ``vnc-server`` (x11vnc + Xvfb, classic VncAuth) — render, local rescale on a
  window resize, and disconnect/reconnect by stopping and starting the container.
* ``vnc-vencrypt-server`` (TigerVNC Xvnc, VeNCrypt X509) — the one fixture that
  accepts ``SetDesktopSize``, so a **dynamic-resolution** session in Match Window
  scaling really resizes the remote desktop to follow the tab (#3463 / #3556).
* ``vnc-jpeg-server`` (TigerVNC Xvnc, VncAuth) — a gradient sent as **Tight
  JPEG**, passed through to the webview compressed and decoded there, plus a
  server-side CopyRect over it (#4424 / #4821).

The first two serve a static 1024x768 four-quadrant pattern (TL red, TR green, BL blue,
BR white). The ``sampleCanvas`` bridge verb reads the canvas's pixels, so the
tests assert the server's colours actually reached the screen — not just that a
canvas element exists.

The ``vnc_fixtures`` / ``vnc_vencrypt_fixtures`` session fixtures bring the
containers up (naming a service activates its compose profile). The macOS and
Windows nightly legs have no Linux Docker daemon. There
``vnc_server_fixtures`` starts the pure-Python scripted server instead
(``termihub_harness/vnc_server.py``, #7323), so the render, status-bar, resize
and reconnect suites run in WKWebView and WebView2; they read the server's port
and its stop/start control through ``_VncSuite.vnc_port()`` and
``vnc_server_control()``. ``vnc_jpeg_server_fixtures`` does the same for the
Tight-JPEG suite: the scripted server's ``desktop="jpeg"`` sends the container's
gradient as one Tight JPEG rectangle and then copies it with a CopyRect, so the
JPEG pass-through decode is graded there too (port: ``vnc_jpeg_port()``). The
VeNCrypt suite needs what only the container server speaks and still skips
there.
"""

from __future__ import annotations

import time
from typing import Optional

import pytest

from termihub_harness.ui.remote_desktop import color_matches
from termihub_harness.vnc_server import active_target, is_scripted_port
from termihub_harness import (
    LIVE_CONNECT_REQUEST_TIMEOUT,
    VNC_CONTAINER_SUFFIX,
    VNC_FB_HEIGHT,
    VNC_FB_WIDTH,
    VNC_HOST,
    VNC_JPEG_PORT,
    VNC_PASSWORD,
    VNC_PORT,
    VNC_QUADRANT_COLORS,
    VNC_VENCRYPT_CONTAINER_SUFFIX,
    VNC_VENCRYPT_PORT,
    ConnectionsUi,
    ContainerControl,
    ComposeFixtureFailed,
    ContainerRuntimeUnavailable,
    PasswordPromptUi,
    RemoteDesktopUi,
    SettingsUi,
    SidebarUi,
    SystemTest,
    TabsUi,
    unique_name,
    wait_for_banner,
)

pytestmark = pytest.mark.integration

#: The fixtures' native framebuffer size.
FB_SIZE = (VNC_FB_WIDTH, VNC_FB_HEIGHT)
#: Budget for a fresh session to connect and paint its first full frame. A whole
#: 1024x768 frame travels as JSON to a software-rendered webview on CI.
PAINT_TIMEOUT = 60.0
#: Budget for a container to come back and greet with its RFB version string.
SERVER_READY_TIMEOUT = 90.0
#: Max difference between the remote desktop size and the tab's canvas size for a
#: dynamic session to count as "following the tab" (servers may round odd sizes).
SIZE_SLACK = 2


class _VncSuite(
    RemoteDesktopUi, PasswordPromptUi, SettingsUi, SidebarUi, TabsUi, ConnectionsUi, SystemTest
):
    """Shared flow: enable graphical types, then open one VNC tab at a time."""

    # A live graphical connect ships whole frames over IPC while the webview
    # paints them; give bridge commands the live-connect budget (#2460).
    request_timeout = LIVE_CONNECT_REQUEST_TIMEOUT

    @staticmethod
    def vnc_port() -> int:
        """Port of the ``vnc_server_fixtures`` server: the container's published port,
        or the scripted server's where no container runtime exists (#7323)."""
        target = active_target()
        return target.port if target is not None else VNC_PORT

    @staticmethod
    def vnc_jpeg_port() -> int:
        """Port of the ``vnc_jpeg_server_fixtures`` server: the JPEG container's,
        or the scripted JPEG desktop's where no container runtime exists (#7323)."""
        target = active_target("jpeg")
        return target.port if target is not None else VNC_JPEG_PORT

    @staticmethod
    def vnc_server_control():
        """``stop()`` / ``start()`` for the ``vnc_server_fixtures`` server."""
        return active_target() or ContainerControl(VNC_CONTAINER_SUFFIX)

    def _answer_password_prompt(self, port: int) -> None:
        """Answer the VNC password prompt.

        The container servers ask for a password (VncAuth), so the prompt is
        raised and must be answered. The scripted servers offer security type
        None: the app may connect with no prompt, so wait for whichever comes
        first, the prompt or the session.
        """
        if not is_scripted_port(port):
            self.handle_password_prompt(VNC_PASSWORD)
            return
        first = self.wait(
            lambda: (
                "prompt"
                if self.password_prompt_open()
                else "session"
                if self.remote_desktop_session_id() is not None
                else None
            ),
            timeout=PAINT_TIMEOUT,
            what="the VNC password prompt or the session",
        )
        if first == "prompt":
            self.handle_password_prompt(VNC_PASSWORD)

    def open_vnc_tab(
        self,
        purpose: str,
        port: int,
        *,
        scale_mode: Optional[str] = None,
        resolution_mode: Optional[str] = None,
        tls_verify: Optional[str] = None,
        quality: Optional[str] = None,
        auto_reconnect: bool = True,
    ) -> str:
        """Create + connect a VNC connection and wait for its session to go live.

        Closes every open tab first, so this tab's canvas is the only
        ``remote-desktop-canvas`` in the DOM. Returns the connection name.
        """
        self.enable_experimental_features()
        self.close_all_tabs()
        name = unique_name(purpose)
        self.create_vnc_connection(
            name,
            host=VNC_HOST,
            port=port,
            scale_mode=scale_mode,
            resolution_mode=resolution_mode,
            tls_verify=tls_verify,
            quality=quality,
            auto_reconnect=auto_reconnect,
        )
        self._answer_password_prompt(port)
        self.wait(lambda: self.find_tab(name), what="the VNC tab to open")
        self.wait(
            lambda: self.remote_desktop_session_id() is not None,
            timeout=PAINT_TIMEOUT,
            what="the VNC session to open",
        )
        self.wait(lambda: self.driver.exists(self.CANVAS), what="the remote-desktop canvas")
        self.wait(
            lambda: self.remote_desktop_phase() == "active",
            timeout=PAINT_TIMEOUT,
            what="the VNC session to become active",
        )
        return name

    @staticmethod
    def resize_target(canvas: tuple[int, int]) -> tuple[int, int]:
        """A window size that really changes the tab's canvas.

        The default 1280x800 window leaves the tab a ~970px canvas next to the
        sidebar, so "grow to 1280x800" was a no-op there (#4017): shrink a wide
        canvas instead, and only grow a narrow one.
        """
        return (1000, 650) if canvas[0] > 800 else (1280, 800)

    def wait_for_pattern(self, *, scale_mode: str = "fit", what: str = "") -> None:
        """Wait for the four-quadrant pattern at the native 1024x768 size."""
        self.wait(
            lambda: self.remote_resolution() == FB_SIZE,
            timeout=PAINT_TIMEOUT,
            what="the 1024x768 remote framebuffer",
        )
        self.wait_for_quadrants(
            VNC_QUADRANT_COLORS,
            FB_SIZE,
            scale_mode,
            timeout=PAINT_TIMEOUT,
            what=what or "the canvas to show the VNC test pattern",
        )


@pytest.mark.usefixtures("vnc_server_fixtures")
class TestVncRender(_VncSuite):
    """VNC-UI-01: a VNC tab mounts its canvas and paints the server's pixels."""

    def test_opens_a_remote_desktop_tab_with_a_canvas(self):
        name = self.open_vnc_tab("vnc-render", self.vnc_port())
        tab = self.active_tab()
        assert tab is not None and name in (tab.get("title") or "")
        assert tab.get("contentType") == "remote-desktop"
        assert self.driver.exists(self.TAB)
        width, height = self.canvas_size()
        assert width > 0 and height > 0, "the canvas never got a drawing surface"

    def test_canvas_shows_the_server_colours(self):
        # Same app, same tab as the previous method (methods run in order).
        self.wait_for_pattern()

    def test_status_bar_reports_the_remote_resolution(self):
        text = self.wait(
            lambda: (
                self.driver.exists("status-bar-remote-desktop")
                # The resolution shows once a frame painted (#5626).
                and "×" in (self.driver.get_text("status-bar-remote-desktop") or "")
                and self.driver.get_text("status-bar-remote-desktop")
            ),
            what="the remote-desktop status-bar segment with the resolution",
        )
        assert f"{VNC_HOST}:{self.vnc_port()}" in text
        assert f"{VNC_FB_WIDTH}×{VNC_FB_HEIGHT}" in text


@pytest.mark.usefixtures("vnc_server_fixtures")
class TestVncResize(_VncSuite):
    """VNC-UI-02: resizing the window rescales the canvas; the pattern stays true.

    x11vnc keeps its 1024x768 desktop (it refuses ``SetDesktopSize``), so under
    the default **Fit to Tab** scaling a resize is purely local: the canvas
    follows the tab and the framebuffer is re-letterboxed into it.
    """

    def test_window_resize_rescales_the_canvas(self):
        self.open_vnc_tab("vnc-resize", self.vnc_port(), scale_mode="fit")
        self.wait_for_pattern(what="the pattern before the resize")
        before = self.canvas_size()

        target = self.resize_target(before)
        self.driver.resize_window(*target)
        after = self.wait(
            lambda: (lambda size: size if size != before else None)(self.canvas_size()),
            what=f"the canvas to follow the window resize to {target}",
        )
        assert after != before

        # The remote kept its size; the canvas re-letterboxed it.
        assert self.remote_resolution() == FB_SIZE
        self.wait_for_quadrants(
            VNC_QUADRANT_COLORS,
            FB_SIZE,
            "fit",
            what=f"the pattern after resizing the canvas {before} -> {after}",
        )


#: The JPEG fixture's gradient (see tests/docker/vnc-jpeg-server/make_pattern.py):
#: a 512x384 area at the top left, ``R = x*255//511, G = y*255//383, B = 160``,
#: on a grey (64, 64, 64) desktop; its server-side copy lands at (512, 384).
JPEG_GRADIENT_SIZE = (512, 384)
JPEG_COPY_TARGET = (512, 384)
JPEG_GREY = (64, 64, 64)
#: Per-channel tolerance for a JPEG-decoded pixel (lossy decode plus the canvas's
#: colour-management noise).
JPEG_TOLERANCE = 32


def jpeg_gradient(x: int, y: int) -> tuple[int, int, int]:
    """Expected RGB of the fixture's gradient at (``x``, ``y``) within it."""
    gw, gh = JPEG_GRADIENT_SIZE
    return (x * 255 // (gw - 1), y * 255 // (gh - 1), 160)


def jpeg_gradient_points() -> list[tuple[int, int]]:
    """Probe points well inside the gradient, away from its edges."""
    gw, gh = JPEG_GRADIENT_SIZE
    return [
        (int(gw * fx), int(gh * fy))
        for fx in (0.1, 0.3, 0.5, 0.7, 0.9)
        for fy in (0.15, 0.5, 0.85)
    ]


@pytest.mark.usefixtures("vnc_jpeg_server_fixtures")
class TestVncJpegPassThrough(_VncSuite):
    """VNC-UI-05: Tight JPEG rects reach the webview compressed (#4424 / #4821).

    With a JPEG quality level the fixture's gradient arrives as Tight JPEG; the
    backend passes the compressed bytes through and the canvas decodes them with
    ``createImageBitmap``. The canvas reports how many JPEG rects it painted
    (``data-jpeg-rects``) and whether it fell back to RGBA, so the test proves
    the pass-through path ran — and that its pixels are right: a wrong-pixel
    decode would not trip the fallback. The fixture also copies the gradient
    server-side (an RFB CopyRect, proven bit-exact against the backend's shadow by
    ``crates/core/tests/vnc_jpeg.rs`` VNC-18); the copy must show the gradient too.

    Off Linux the scripted server's JPEG desktop stands in (#7323): the same
    gradient, one Tight JPEG rectangle, then one CopyRect of it.
    """

    def _gradient_matches(self, origin: tuple[int, int]) -> bool:
        points = jpeg_gradient_points()
        fb_points = [(origin[0] + x + 0.5, origin[1] + y + 0.5) for x, y in points]
        pixels = self.sample_framebuffer(fb_points, FB_SIZE, "pixel")
        return all(
            color_matches(rgba, jpeg_gradient(x, y), tolerance=JPEG_TOLERANCE)
            for rgba, (x, y) in zip(pixels, points)
        )

    def _jpeg_rects_painted(self) -> int:
        return int(self.driver.get_attribute(self.CANVAS, "data-jpeg-rects") or 0)

    def test_jpeg_rects_are_decoded_in_the_webview(self):
        self.open_vnc_tab("vnc-jpeg", self.vnc_jpeg_port(), scale_mode="pixel", quality="high")
        self.wait(
            lambda: self.remote_resolution() == FB_SIZE,
            timeout=PAINT_TIMEOUT,
            what="the 1024x768 remote framebuffer",
        )
        self.wait(
            lambda: self._gradient_matches((0, 0)),
            timeout=PAINT_TIMEOUT,
            what="the JPEG-decoded gradient to match the reference",
        )
        assert self._jpeg_rects_painted() > 0, "no JPEG rect was painted from pass-through"
        assert self.driver.get_attribute(self.CANVAS, "data-jpeg-fallback") is None, (
            "the canvas fell back to RGBA: a JPEG rect failed to decode"
        )
        # The plain background is untouched by the JPEG path. A Windows nightly
        # sampled it right after the gradient matched and read it still
        # unpainted, [0, 0, 0, 0] (49838749892, #6353), so wait for the grey.
        # A JPEG bleed paints another colour there and still times out.
        last: list = []

        def grey_background() -> bool:
            last[:] = self.sample_framebuffer([(900.5, 100.5), (100.5, 600.5)], FB_SIZE, "pixel")
            return all(color_matches(rgba, JPEG_GREY) for rgba in last)

        try:
            self.wait(grey_background, timeout=PAINT_TIMEOUT, what="the grey background")
        except AssertionError as exc:
            raise AssertionError(f"{exc}; last samples: {last}") from None

    def test_copy_rect_over_the_jpeg_area_shows_the_gradient(self):
        # Same tab as the previous method. The container fills the target grey
        # and copies the gradient onto it every 4 s, the scripted server copies
        # it once after the first frame; wait for a copied state.
        self.wait(
            lambda: self._gradient_matches(JPEG_COPY_TARGET),
            timeout=PAINT_TIMEOUT,
            what="the server-side copy of the JPEG gradient to paint",
        )
        assert self.driver.get_attribute(self.CANVAS, "data-jpeg-fallback") is None


@pytest.mark.usefixtures("vnc_vencrypt_fixtures")
class TestVncDynamicResolution(_VncSuite):
    """VNC-UI-03: a dynamic session's remote desktop follows the tab (#3556).

    Match Window scaling with Resolution "Dynamic" sends the tab's size to the
    server as ``SetDesktopSize``; TigerVNC honours it, so the remote framebuffer
    (surfaced to the status bar via ``remoteDesktopResolutions``) converges on the
    canvas size — first on connect, then again after a window resize.
    """

    def _follows_canvas(self) -> Optional[tuple[int, int]]:
        remote = self.remote_resolution()
        canvas = self.canvas_size()
        if remote is None:
            return None
        if all(abs(r - c) <= SIZE_SLACK for r, c in zip(remote, canvas)):
            return remote
        return None

    def test_remote_desktop_follows_the_window(self):
        control = ContainerControl(VNC_VENCRYPT_CONTAINER_SUFFIX)
        try:
            self.open_vnc_tab(
                "vnc-dynamic",
                VNC_VENCRYPT_PORT,
                scale_mode="match",
                resolution_mode="dynamic",
                tls_verify="insecure",
            )
            first = self.wait(
                self._follows_canvas,
                timeout=PAINT_TIMEOUT,
                what="the remote desktop to adopt the tab's size",
            )

            canvas = self.canvas_size()
            target = self.resize_target(canvas)
            self.driver.resize_window(*target)
            self.wait(
                lambda: self.canvas_size() != canvas,
                what=f"the canvas to follow the window resize to {target}",
            )
            second = self.wait(
                lambda: (lambda size: size if size and size != first else None)(
                    self._follows_canvas()
                ),
                timeout=PAINT_TIMEOUT,
                what="the remote desktop to follow the resized tab",
            )
            assert second != first
            assert self.remote_desktop_phase() == "active"
        finally:
            # The dynamic session resized the shared Xvnc desktop; restart the
            # container so it serves its 1024x768 pattern again for anyone else
            # (crates/core/tests/vnc.rs VNC-06/07 assert that size).
            self.close_all_tabs()
            try:
                control.restart()
                wait_for_banner(VNC_HOST, VNC_VENCRYPT_PORT, b"RFB ", timeout=SERVER_READY_TIMEOUT)
            except (ContainerRuntimeUnavailable, ComposeFixtureFailed) as exc:
                print(f"[vnc] could not restore {control.container}: {exc}")


@pytest.mark.usefixtures("vnc_server_fixtures")
class TestVncReconnect(_VncSuite):
    """VNC-UI-04: a server outage shows the disconnect overlay; the session
    reconnects once the server is back and paints the pattern again."""

    def _restart_server_after_outage(self, control) -> None:
        control.start()
        wait_for_banner(VNC_HOST, self.vnc_port(), b"RFB ", timeout=SERVER_READY_TIMEOUT)

    def test_manual_reconnect_after_server_outage(self):
        control = self.vnc_server_control()
        # Auto-Reconnect off: the drop must rest on the manual Reconnect prompt.
        self.open_vnc_tab("vnc-manual-reconnect", self.vnc_port(), auto_reconnect=False)
        self.wait_for_pattern(what="the pattern before the outage")
        try:
            control.stop()
            self.wait(
                lambda: self.remote_desktop_phase() == "error",
                timeout=PAINT_TIMEOUT,
                what="the disconnected overlay after the server went away",
            )
            assert self.driver.exists(self.RECONNECT)
            overlay = self.driver.get_text(self.OVERLAY_ERROR)
            assert "Session ended" in overlay, overlay
            # No retry is running: the overlay stays put while the server is down.
            time.sleep(3)
            assert self.remote_desktop_phase() == "error"
        finally:
            self._restart_server_after_outage(control)

        self.driver.click(self.RECONNECT)
        self.wait(
            lambda: self.remote_desktop_phase() == "active",
            timeout=PAINT_TIMEOUT,
            what="the session to reconnect after clicking Reconnect",
        )
        self.wait_for_pattern(what="the pattern after the manual reconnect")

    def test_auto_reconnect_recovers_after_server_restart(self):
        control = self.vnc_server_control()
        self.open_vnc_tab("vnc-auto-reconnect", self.vnc_port())
        self.wait_for_pattern(what="the pattern before the outage")
        try:
            control.stop()
            # Auto-Reconnect is on by default: the drop shows the retry overlay.
            self.wait(
                lambda: self.remote_desktop_phase() == "reconnecting",
                timeout=PAINT_TIMEOUT,
                what="the reconnecting overlay after the server went away",
            )
        finally:
            self._restart_server_after_outage(control)

        # The retry budget (3 attempts, 1s doubling) may run out before the
        # container is back; the session then rests on the manual prompt, which
        # is the documented end of the auto path — reconnect from there.
        phase = self.wait(
            lambda: (lambda p: p if p in ("active", "error") else None)(
                self.remote_desktop_phase()
            ),
            timeout=PAINT_TIMEOUT,
            what="the auto-reconnect to finish",
        )
        if phase == "error":
            self.driver.click(self.RECONNECT)
            self.wait(
                lambda: self.remote_desktop_phase() == "active",
                timeout=PAINT_TIMEOUT,
                what="the session to reconnect after the retry budget ran out",
            )
        self.wait_for_pattern(what="the pattern after the server restart")
