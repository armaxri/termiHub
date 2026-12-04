"""Backend-independent core of OS-level input injection (#4935).

**Safety contract.** The maintainer runs an installed termiHub on the same
machine as the test instance, and Claude often runs *inside* it. So:

- A target is only ever a **PID** the harness launched (the test instance, or a
  helper window it spawned). A name (``"termiHub"``, a bundle id, a window
  title) is refused with :class:`ByNameTargetRefused` before anything runs.
- Input that the OS routes **by PID** (macOS ``CGEventPostToPid``) needs nothing
  more. Input that goes to *whatever has focus* (XTEST on X11, ``SendInput`` on
  Windows, a global ``CGEventPost`` pointer event on macOS) is **global**: it is
  refused unless the harness runs on a GitHub runner or the operator opted in
  with :data:`GLOBAL_OPT_IN_ENV`, and every single global event is preceded by
  a check that the frontmost window belongs to the intended PID.
"""

from __future__ import annotations

import os
import time
from dataclasses import dataclass
from typing import Callable, Iterable, Mapping, Optional, Sequence

#: Opt-in for global (non-PID) injection outside a GitHub runner.
GLOBAL_OPT_IN_ENV = "TERMIHUB_OS_INPUT_GLOBAL"

#: The portable modifier names a key combo may use.
MODIFIERS = frozenset({"ctrl", "shift", "alt", "altgr", "cmd", "super"})


class ByNameTargetRefused(ValueError):
    """A by-name target (app name, bundle id, title) was passed instead of a PID."""


class EnvironmentRefusal(Exception):
    """Marks a failure of the *environment*, the same for every OS-input test (#6148).

    Global input not allowed here, another termiHub alive, or a host that cannot
    inject at all. The first one ends the OS-input session with one message
    (:mod:`termihub_harness.os_input.session`). A per-test miss — a calibration
    that found no window, a foreign window in front at one moment — is not one.
    """


class GlobalInjectionRefused(RuntimeError):
    """Global injection without a GitHub runner / opt-in, or into the wrong window."""


class InjectionNotAllowed(GlobalInjectionRefused, EnvironmentRefusal):
    """Global injection on a host that is neither a GitHub runner nor opted in."""


class ForeignAppAlive(GlobalInjectionRefused, EnvironmentRefusal):
    """Another termiHub process is alive while an OS-input grade wants the desktop.

    Raised by :meth:`OsInput.require_exclusive_desktop` (#5467): every test app
    is pinned always-on-top at the same spot (#957), so a second termiHub — an
    app an earlier test or session leaked, or a parallel worker's — sits over
    the test instance and takes its global input. The message names each PID.
    """


class OsInputUnavailable(RuntimeError):
    """This host cannot inject OS input (missing tool, permission, display)."""


class HostUnavailable(OsInputUnavailable, EnvironmentRefusal):
    """The host cannot inject at all: a tool, a permission or the display is missing,
    or the session is shared with other workers. Not a per-test miss (#6148)."""


def require_pid(target: object) -> int:
    """Return ``target`` as a PID, refusing anything that is not one.

    A string — ``"termiHub"``, ``"com.armaxri.termihub"``, even ``"1234"`` — is a
    by-name target and is refused: PIDs come from the harness as ints.
    """
    if isinstance(target, bool) or not isinstance(target, int):
        if isinstance(target, str):
            raise ByNameTargetRefused(
                f"refusing by-name input target {target!r}: OS input is only ever "
                "aimed at a PID the harness launched"
            )
        raise ByNameTargetRefused(f"OS input target must be a PID (int), got {target!r}")
    if target <= 0:
        raise ByNameTargetRefused(f"OS input target must be a positive PID, got {target}")
    return target


def global_injection_allowed(env: Optional[Mapping[str, str]] = None) -> bool:
    """Whether global (focus-routed) injection may run on this host."""
    env = os.environ if env is None else env
    return env.get("GITHUB_ACTIONS") == "true" or env.get(GLOBAL_OPT_IN_ENV) == "1"


def parse_combo(combo: str) -> tuple[list[str], str]:
    """Split ``"ctrl+shift+c"`` into ``(["ctrl", "shift"], "c")``.

    Modifiers are the portable names in :data:`MODIFIERS`; the last part is the
    key (a character, or a name like ``enter``, ``escape``, ``caps_lock``).
    ``"+"`` alone, or as the key (``"shift++"``), means the plus key.
    """
    if not combo:
        raise ValueError("empty key combo")
    if combo == "+":
        return [], "+"
    if combo.endswith("++"):
        head, key = combo[:-2], "+"
        parts = [p for p in head.split("+") if p] if head else []
    else:
        *parts, key = combo.split("+")
    mods = [p.lower() for p in parts]
    unknown = [m for m in mods if m not in MODIFIERS]
    if unknown:
        raise ValueError(f"unknown modifier(s) {unknown} in {combo!r}")
    if not key:
        raise ValueError(f"no key in combo {combo!r}")
    return mods, key if len(key) == 1 else key.lower()


@dataclass(frozen=True)
class OsWindow:
    """A top-level window, in the OS's global screen coordinates."""

    handle: int
    pid: int
    x: int
    y: int
    width: int
    height: int
    title: str = ""

    @property
    def center(self) -> tuple[int, int]:
        return self.x + self.width // 2, self.y + self.height // 2

    def contains(self, x: float, y: float) -> bool:
        return self.x <= x < self.x + self.width and self.y <= y < self.y + self.height


class OsInput:
    """Inject real OS input into windows owned by an allowed set of PIDs.

    Subclasses implement the ``_``-prefixed primitives per OS; this class owns
    the safety checks. ``is_global`` says whether the backend's *key* events go
    to the focused window (True) or are routed by PID (False); pointer events
    are always global.
    """

    is_global = True
    #: OS screen units per CSS pixel are ``devicePixelRatio`` (X11, Win32), or 1
    #: (macOS points).
    scale_is_device_pixel_ratio = True

    def __init__(self, pid: int, *, env: Optional[Mapping[str, str]] = None) -> None:
        self.pid = require_pid(pid)
        self._allowed = {self.pid}
        #: 1 for a single click, 2 for the second press of a double-click, ...
        self.click_state = 1
        self._env = env

    # ── PID bookkeeping ──────────────────────────────────────────────────────
    def allow_pid(self, pid: int) -> None:
        """Also allow input into ``pid`` (a helper window the harness spawned)."""
        self._allowed.add(require_pid(pid))

    def retarget(self, pid: int) -> None:
        """Follow the test instance to a new PID after a harness relaunch."""
        self._allowed.discard(self.pid)
        self.pid = require_pid(pid)
        self._allowed.add(self.pid)

    def _check_target(self, pid: Optional[int]) -> int:
        target = self.pid if pid is None else require_pid(pid)
        if target not in self._allowed:
            raise GlobalInjectionRefused(
                f"PID {target} is not the test instance or a harness helper "
                f"(allowed: {sorted(self._allowed)})"
            )
        return target

    def _require_global(self, target: int, *, any_allowed: bool = False) -> None:
        if not global_injection_allowed(self._env):
            raise InjectionNotAllowed(
                "global OS input is refused outside a GitHub runner; set "
                f"{GLOBAL_OPT_IN_ENV}=1 to opt in on a machine with nothing else "
                "on the display"
            )
        front = self.frontmost_pid()
        ok = front in self._allowed if any_allowed else front == target
        if not ok:
            frontmost = self._describe_frontmost()
            owner = self._describe_app_pid(front)
            # Every window, front to back: whose window lay where (#6329).
            desktop = self._describe_desktop()
            raise GlobalInjectionRefused(
                f"frontmost window belongs to PID {front}, not the intended PID "
                f"{target}; refusing to inject"
                + (f" (frontmost: {frontmost})" if frontmost else "")
                + (f" (foreign termiHub app: {owner})" if owner else "")
                + (f"\n{desktop}" if desktop else "")
            )

    # ── Desktop exclusivity (#5467) ──────────────────────────────────────────
    def require_exclusive_desktop(self, timeout: Optional[float] = None) -> None:
        """Refuse to start unless no foreign termiHub process is alive.

        Waits up to ``timeout`` (default
        :data:`~termihub_harness.app_leaks.FOREIGN_EXIT_WAIT`) for an app the
        previous test stopped to finish exiting, then raises
        :class:`ForeignAppAlive` naming every termiHub PID that is neither
        allowed here nor a live instance of this pytest process.

        A test app that a *finished* session of this checkout provably left
        behind is ended first (#6046): it is reported by one test of its own,
        ``test_os_input_desktop.py``, instead of failing every grade. Any other
        foreign process is only named, never signalled or sent input.
        """
        self._end_own_leaks()
        foreign = self._foreign_apps(timeout)
        if foreign:
            raise ForeignAppAlive(
                "the OS-input grades need the desktop to themselves, but another "
                f"termiHub process is alive (test instance PID {self.pid}, allowed "
                f"{sorted(self._allowed)}); refusing to inject (#5467):\n"
                + "\n".join(f"  foreign app: {line}" for line in foreign)
            )

    def _end_own_leaks(self) -> None:
        from .. import app_leaks  # noqa: PLC0415

        for line in app_leaks.end_leaks_of_gone_sessions(self._allowed):
            print(f"[termihub-harness] ended an app a finished session left behind: {line}")

    def _foreign_apps(self, timeout: Optional[float]) -> list[str]:
        """Descriptions of the foreign app processes still alive after ``timeout``."""
        from .. import app_leaks  # noqa: PLC0415 — keeps psutil off the import path

        wait = app_leaks.FOREIGN_EXIT_WAIT if timeout is None else timeout
        return app_leaks.wait_for_foreign_apps(self._allowed, wait)

    @staticmethod
    def _describe_app_pid(pid: Optional[int]) -> str:
        """Who launched ``pid`` when it is a termiHub app (diagnostics; else empty)."""
        if pid is None:
            return ""
        from .. import app_leaks  # noqa: PLC0415

        return app_leaks.describe_app_pid(pid)

    # ── Public API ───────────────────────────────────────────────────────────
    def windows(self, pid: Optional[int] = None) -> list[OsWindow]:
        """The visible top-level windows of ``pid`` (default: the test instance)."""
        return self._windows(self._check_target(pid))

    def frontmost_pid(self) -> Optional[int]:
        """PID owning the frontmost (focused) top-level window, if any."""
        return self._frontmost_pid()

    def screen_size(self) -> tuple[int, int]:
        """Width and height of the primary screen, in OS screen units."""
        return self._screen_size()

    def frontmost_window(self) -> Optional[int]:
        """Handle of the focused top-level window, or ``None`` if unknowable."""
        return self._frontmost_window()

    def dialog_windows(self, baseline: Iterable[int], pid: Optional[int] = None) -> list[OsWindow]:
        """Windows of ``pid`` that are not in ``baseline`` (handles seen before).

        A native dialog the app opened (GTK file chooser, Windows common file
        dialog) is a top-level window of the app's own PID, so it is found by
        that owner PID, never by its title or class.
        """
        known = set(baseline)
        return [w for w in self.windows(pid) if w.handle not in known]

    def native_dialog_open(self, baseline: Iterable[int], pid: Optional[int] = None) -> bool:
        """Whether ``pid`` shows a native dialog (a window not in ``baseline``).

        The macOS backend also counts a sheet attached to one of its windows.
        """
        return bool(self.dialog_windows(baseline, pid))

    def dialog_key(self, combo: str) -> None:
        """Press ``combo`` into a native dialog of the test instance.

        The same as :meth:`key` where keys go to the focused window anyway
        (X11, Windows); the macOS backend posts it at the HID tap instead.
        """
        self.key(combo)

    def dialog_type(self, text: str) -> None:
        """Type ``text`` into a native dialog of the test instance (see :meth:`dialog_key`)."""
        self.type_text(text)

    def describe_focus(self) -> str:
        """The focused UI element of the frontmost app (diagnostics; may be empty)."""
        return ""

    def describe_point(self, x: float, y: float) -> str:
        """What the OS would deliver a pointer event at ``(x, y)`` to (diagnostics).

        Read-only. Empty when the backend cannot tell.
        """
        return self._describe_point(int(round(x)), int(round(y)))

    def owner_at(self, x: float, y: float) -> Optional[int]:
        """The PID of the window a pointer event at ``(x, y)`` reaches (#6143).

        ``0`` when no window is there, ``None`` when the backend cannot tell
        (then nothing is ruled out). Read-only, and never raises.
        """
        try:
            return self._owner_at(int(round(x)), int(round(y)))
        except Exception:  # noqa: BLE001 — a lookup must never fail the input
            return None

    def covered_at(self, x: float, y: float) -> bool:
        """Whether a pointer event at ``(x, y)`` would reach a window of another app.

        A system alert pinned above the test window (UserNotificationCenter on
        the macOS runners, #6143) takes every event there. Unknown is not covered.
        """
        owner = self.owner_at(x, y)
        return owner is not None and owner not in self._allowed

    def require_uncovered(self, x: float, y: float, what: str) -> None:
        """Refuse a click that must land at exactly ``(x, y)`` under another app's window.

        A grade aimed at one spot (a word in a terminal row) cannot step aside
        like :meth:`ScreenMapper.exposed_point`. A system alert over it took
        the double-click, so nothing was selected and the copy grades read a
        stale clipboard (#6367): name the cover instead. Sends no input.
        """
        if self.covered_at(x, y):
            under = self.describe_point(x, y) or "?"
            raise GlobalInjectionRefused(
                f"{what} at ({x:.0f}, {y:.0f}) lies under a window of another app "
                f"({under}); a click there would reach that window, not the test instance"
            )

    def describe_desktop(self) -> str:
        """Every visible top-level window and the input state (diagnostics).

        Read-only: lists windows of *any* process, so a failure can show what
        covered or took the test instance's input. Empty when unsupported.
        """
        return self._describe_desktop()

    def activate(
        self, pid: Optional[int] = None, *, window: Optional[OsWindow] = None, timeout: float = 10.0
    ) -> None:
        """Bring ``window`` (or ``pid``'s first window) to the front and wait for it."""
        target = self._check_target(window.pid if window is not None else pid)
        exact = window is not None
        if window is None:
            found = self._wait(lambda: self._windows(target), timeout, f"a window of PID {target}")
            window = found[0]
        self._activate(window)
        self._wait(lambda: self._frontmost_pid() == target, timeout, f"PID {target} frontmost")
        chosen = window
        if exact and self._frontmost_window() is not None:
            # Several windows of one PID (multi-window): the PID alone does not
            # prove which of them took the focus. Best effort — a caller that
            # needs proof (calibration) checks where the pointer lands.
            try:
                self._wait(
                    lambda: self._frontmost_window() == chosen.handle,
                    min(timeout, 2.0),
                    f"window {chosen.handle} frontmost",
                )
            except OsInputUnavailable:
                pass
        self._settle()

    def key(self, combo: str, *, pid: Optional[int] = None) -> None:
        """Press and release ``combo`` (``"ctrl+shift+c"``, ``"cmd+q"``, ``"enter"``)."""
        target = self._before_key(pid)
        mods, key = parse_combo(combo)
        self._key(target, mods, key)

    def key_down(self, key: str, *, pid: Optional[int] = None) -> None:
        self._key_state(self._before_key(pid), key, True)

    def key_up(self, key: str, *, pid: Optional[int] = None) -> None:
        self._key_state(self._before_key(pid), key, False)

    def type_text(self, text: str, *, pid: Optional[int] = None) -> None:
        """Type ``text`` (ASCII; ``\\n`` presses Enter) as real key events."""
        target = self._before_key(pid)
        self._type(target, text)

    def pointer_move(self, x: float, y: float, *, pid: Optional[int] = None) -> None:
        """Move the OS pointer to global screen ``(x, y)``."""
        self._pointer_move(self._before_pointer(pid), int(round(x)), int(round(y)))

    def pointer_button(self, down: bool, *, button: str = "left", pid: Optional[int] = None) -> None:
        self._pointer_button(self._before_pointer(pid), button, down)

    def click(
        self, x: float, y: float, *, button: str = "left", count: int = 1, pid: Optional[int] = None
    ) -> None:
        """Move to ``(x, y)`` and click ``count`` times with ``button``."""
        self.pointer_move(x, y, pid=pid)
        try:
            for index in range(1, count + 1):
                # macOS counts multi-clicks from a field on the event itself.
                self.click_state = index
                self.pointer_button(True, button=button, pid=pid)
                try:
                    self.pointer_button(False, button=button, pid=pid)
                except GlobalInjectionRefused:
                    # The press made another window frontmost (it lay over the
                    # point): still release, or the held button turns every
                    # later pointer move into a drag and the rest of the
                    # session misses its calibration (#5086). Then fail.
                    self._pointer_button(self._check_target(pid), button, False)
                    raise
                time.sleep(0.05)
        finally:
            self.click_state = 1

    def drag(
        self,
        start: tuple[float, float],
        end: tuple[float, float],
        *,
        steps: int = 20,
        pid: Optional[int] = None,
        hold: float = 0.15,
    ) -> None:
        """Press at ``start``, move in ``steps`` to ``end`` and release there."""
        self.pointer_move(*start, pid=pid)
        self.pointer_button(True, pid=pid)
        time.sleep(hold)
        try:
            for point in drag_path(start, end, steps):
                self.pointer_move(*point, pid=pid)
                time.sleep(0.02)
            time.sleep(hold)
        finally:
            # Always release, even if a frontmost check refused a move: a held
            # button would otherwise outlive the test.
            self._pointer_button(self._check_target(pid), "left", False)

    # ── Safety plumbing ──────────────────────────────────────────────────────
    def _before_key(self, pid: Optional[int]) -> int:
        target = self._check_target(pid)
        if self.is_global:
            self._require_global(target)
        return target

    def _before_pointer(self, pid: Optional[int]) -> int:
        # A pointer event lands wherever it is aimed, not on the focused window
        # (a click into an inactive window is a grade of its own), so it only
        # needs a harness-owned window frontmost — the test instance or a helper.
        target = self._check_target(pid)
        self._require_global(target, any_allowed=True)
        return target

    @staticmethod
    def _wait(predicate: Callable[[], object], timeout: float, what: str):
        deadline = time.monotonic() + timeout
        while True:
            value = predicate()
            if value:
                return value
            if time.monotonic() >= deadline:
                raise OsInputUnavailable(f"timed out after {timeout}s waiting for {what}")
            time.sleep(0.1)

    @staticmethod
    def _settle() -> None:
        time.sleep(0.2)

    # ── Per-OS primitives ────────────────────────────────────────────────────
    def _windows(self, pid: int) -> list[OsWindow]:
        raise NotImplementedError

    def _frontmost_pid(self) -> Optional[int]:
        raise NotImplementedError

    def _screen_size(self) -> tuple[int, int]:
        raise NotImplementedError

    def _frontmost_window(self) -> Optional[int]:
        """Handle of the focused top-level window, or ``None`` if unknowable."""
        return None

    def _describe_point(self, x: int, y: int) -> str:
        return ""

    def _owner_at(self, x: int, y: int) -> Optional[int]:
        """See :meth:`owner_at`; ``None`` where the backend cannot tell."""
        return None

    def _describe_frontmost(self) -> str:
        """The frontmost window, for a refusal message (empty when unknown)."""
        return ""

    def _describe_desktop(self) -> str:
        return ""

    def _activate(self, window: OsWindow) -> None:
        raise NotImplementedError

    def _key(self, pid: int, mods: Sequence[str], key: str) -> None:
        raise NotImplementedError

    def _key_state(self, pid: int, key: str, down: bool) -> None:
        raise NotImplementedError

    def _type(self, pid: int, text: str) -> None:
        raise NotImplementedError

    def _pointer_move(self, pid: int, x: int, y: int) -> None:
        raise NotImplementedError

    def _pointer_button(self, pid: int, button: str, down: bool) -> None:
        raise NotImplementedError


def drag_path(
    start: tuple[float, float], end: tuple[float, float], steps: int
) -> Iterable[tuple[int, int]]:
    """Integer points from just after ``start`` to ``end`` in ``steps`` moves."""
    steps = max(1, steps)
    (x0, y0), (x1, y1) = start, end
    for i in range(1, steps + 1):
        t = i / steps
        yield int(round(x0 + (x1 - x0) * t)), int(round(y0 + (y1 - y0) * t))
