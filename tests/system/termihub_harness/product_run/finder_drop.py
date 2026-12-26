"""Real Finder file drag onto a split pane on the Retina display (#5093).

``tests/test_product_run_finder_drop.py`` drags a scratch file out of a real
Finder window onto the right pane of a two-pane split, just right of the
divider, with the test window on a scale-2 display. The drag is real CGEvents
(mouse down, dragged, up at the HID tap, :mod:`termihub_harness.os_input`), so
it goes through AppKit's own point conversion, which the synthesised Tauri
drag-drop events of ``test_product_run_second_display.py`` skip.

This module holds the pure decisions (unit-tested in
``tests/test_product_run_finder_drop_helpers.py``) and the Finder plumbing:

- :func:`responsible_app` names the app macOS asks Accessibility permission
  for: the app bundle the harness runs inside (Terminal, iTerm, VS Code ...).
- :func:`pick_item` chooses the Finder element of the scratch file among the
  Accessibility nodes whose name matches, whatever the folder's view is.
- :class:`FinderReveal` opens the scratch folder with ``open -R`` (no Apple
  events, so no Automation permission), finds its window through the
  Accessibility API on Finder's PID, places it beside the test window, finds
  the file's icon or row on screen and closes the window again.

Finder is only ever addressed by its PID (``com.apple.finder``); the installed
termiHub is never named, looked up or touched.
"""

from __future__ import annotations

import subprocess
import sys
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterable, Optional, Sequence

from ..window_layout import Monitor

#: Finder's bundle id: how the step finds Finder's PID (never termiHub's).
FINDER_BUNDLE_ID = "com.apple.finder"
#: Size of the Finder window placed beside the test window (points; Finder keeps
#: a window with its sidebar about 517 wide at least).
FINDER_SIZE = (520, 320)
#: A monitor at this scale (within :data:`SCALE_TOLERANCE`) is a Retina display.
RETINA_SCALE = 2.0
SCALE_TOLERANCE = 0.05
#: How far down the Accessibility tree of a Finder window the item search goes.
AX_MAX_DEPTH = 14
#: Upper bound of Accessibility nodes visited per search (a guard, not a limit
#: a scratch folder with one file comes near).
AX_MAX_NODES = 5000
#: Containers that hold Finder's file items in its four views.
ITEM_CONTAINERS = ("AXOutline", "AXList", "AXBrowser", "AXTable", "AXCollection")
#: Element roles in order of preference for pressing a file item.
ROLE_RANK = ("AXImage", "AXTextField", "AXStaticText", "AXCell", "AXRow")
#: Text attributes a Finder element may carry the file name in.
NAME_ATTRIBUTES = ("AXFilename", "AXTitle", "AXValue", "AXDescription")

Frame = tuple[float, float, float, float]


# ── Pure decisions ────────────────────────────────────────────────────────────
def retina_monitor(monitors: Sequence[Monitor]) -> Optional[Monitor]:
    """The widest monitor at scale 2, or ``None`` when no Retina display is connected."""
    retina = [m for m in monitors if abs(m.scale - RETINA_SCALE) <= SCALE_TOLERANCE]
    return max(retina, key=lambda m: m.work_area.width * m.work_area.height, default=None)


def app_bundle_of(executable: str) -> Optional[str]:
    """The outermost ``.app`` bundle an executable path lies in, else ``None``.

    ``/Applications/Visual Studio Code.app/Contents/Frameworks/Code Helper.app/
    Contents/MacOS/Code Helper`` → ``/Applications/Visual Studio Code.app``:
    macOS attributes a helper's permissions to the app it belongs to.
    """
    marker = ".app/"
    index = executable.find(marker)
    if index < 0:
        return executable if executable.endswith(".app") else None
    return executable[: index + len(".app")]


def responsible_app(executables: Iterable[str]) -> Optional[str]:
    """The app bundle macOS asks Accessibility permission for, or ``None``.

    ``executables`` is the harness process's ancestry, itself first: the
    nearest ancestor inside an app bundle (the terminal or editor the run was
    started from) is the "responsible" process TCC checks for posted events.
    A bundle inside a framework is passed over: Homebrew's and python.org's
    interpreter runs as ``Python.framework/.../Python.app``, which is not
    the app macOS asks about.
    """
    for executable in executables:
        if ".framework/" in (executable or ""):
            continue
        bundle = app_bundle_of(executable or "")
        if bundle:
            return bundle
    return None


def accessibility_reason(bundle: Optional[str], python: str) -> str:
    """The *not tested* reason when the harness may not post events."""
    if bundle:
        name = Path(bundle).stem
        who = f"{name} ({bundle}), the app this run was started from"
    else:
        who = f"the Python running the harness ({python})"
    return (
        f"not tested: needs Accessibility permission for {who}; allow it in System "
        "Settings > Privacy & Security > Accessibility and restart it"
    )


@dataclass(frozen=True)
class AxNode:
    """One Accessibility element of a Finder window, as :func:`pick_item` sees it."""

    role: str
    names: tuple[str, ...]
    frame: Optional[Frame]
    #: Roles of the element's ancestors, window first.
    path: tuple[str, ...] = ()


def name_matches(names: Iterable[str], file_name: str) -> bool:
    """Whether an element names ``file_name`` (with or without its extension).

    Finder hides a known extension unless "Show all filename extensions" is on.
    """
    stem = Path(file_name).stem
    wanted = {file_name, stem} if stem else {file_name}
    return any(str(n).strip() in wanted for n in names if n)


def _inside(frame: Frame, window: Frame) -> bool:
    x, y, w, h = frame
    wx, wy, ww, wh = window
    return w > 0 and h > 0 and wx <= x and wy <= y and x + w <= wx + ww and y + h <= wy + wh


def _point_inside(point: tuple[float, float], window: Frame) -> bool:
    px, py = point
    wx, wy, ww, wh = window
    return wx <= px <= wx + ww and wy <= py <= wy + wh


def _pressable(node: AxNode, window: Frame) -> bool:
    """Whether ``node`` can be pressed in ``window``: laid out inside it, or (a
    name beside its icon) clipped by the window edge with the icon inside.

    In column view on macOS 27 the file's column is scrolled to the window's
    right edge, so its name runs past it while its icon is in view (#8121).
    """
    if node.frame is None or node.frame[2] <= 0 or node.frame[3] <= 0:
        return False
    if _inside(node.frame, window):
        return True
    return _beside_icon(node) and _point_inside(press_point(node), window)


def pick_item(nodes: Iterable[AxNode], file_name: str, window: Frame) -> Optional[AxNode]:
    """The element to press to drag ``file_name`` out of a Finder window.

    Among the elements naming the file and laid out inside the window, one in
    a file-item container (list, outline, column browser, icon collection)
    wins over one outside it (the window title, a preview pane), then the icon
    over the name field over a cell or row. A list row's or column entry's
    name clipped by the window edge still counts while its icon is in the
    window (:func:`_pressable`). ``None`` when nothing matches.
    """
    candidates = [
        n
        for n in nodes
        if n.frame is not None and _pressable(n, window) and name_matches(n.names, file_name)
    ]

    def rank(node: AxNode) -> tuple[int, int]:
        contained = any(role in ITEM_CONTAINERS for role in node.path)
        role = ROLE_RANK.index(node.role) if node.role in ROLE_RANK else len(ROLE_RANK)
        return (0 if contained else 1, role)

    return min(candidates, key=rank, default=None)


def item_containers(nodes: Iterable[AxNode]) -> list[str]:
    """The file-item containers (:data:`ITEM_CONTAINERS`) the nodes lie in, sorted.

    ``AXOutline`` means list view; icon view shows ``AXList`` / ``AXCollection``.
    """
    return sorted({role for n in nodes for role in n.path if role in ITEM_CONTAINERS})


def shows_as_row(nodes: Iterable[AxNode], file_name: str) -> bool:
    """Whether the file shows as a list-view row (an element naming it in an ``AXOutline``).

    The sidebar is an ``AXOutline`` too, so the outline alone does not say list view.
    """
    return any("AXOutline" in n.path and name_matches(n.names, file_name) for n in nodes)


def describe_miss(nodes: Sequence[AxNode], file_name: str, window: Frame, limit: int = 8) -> str:
    """Why :func:`pick_item` found nothing, for the step's failure message (#8121).

    Names the containers seen (so which view Finder showed) and either where the
    elements naming the file lie (no frame, or outside the window: an icon
    Finder kept off the shrunk window) or, when none names it, a few names seen.
    """
    containers = ", ".join(item_containers(nodes)) or "none"
    head = f"{len(nodes)} named elements, item containers: {containers}"
    matches = [n for n in nodes if name_matches(n.names, file_name)]
    if not matches:
        seen = list(dict.fromkeys(name for n in nodes for name in n.names))[:limit]
        return f"{head}; none names {file_name!r} (names seen: {seen})"

    def where(node: AxNode) -> str:
        if node.frame is None:
            return "no frame"
        return "inside" if _inside(node.frame, window) else f"outside the window {window}"

    found = "; ".join(
        f"{n.role} in {'/'.join(n.path[-3:])} at {n.frame} ({where(n)})" for n in matches[:limit]
    )
    return f"{head}; naming it: {found}"


#: Points left of a list row's (or column entry's) name where its file icon sits.
ROW_ICON_OFFSET = 11


def _beside_icon(item: AxNode) -> bool:
    """Whether ``item`` is a file name drawn right of its small icon: a list-view
    row (``AXRow``) or a column-view entry (``AXBrowser``). In icon view the
    name sits below the icon instead."""
    if item.role not in ("AXTextField", "AXStaticText"):
        return False
    column_entry = "AXBrowser" in item.path and item.path[-2:] == ("AXList", "AXGroup")
    return "AXRow" in item.path or column_entry


def press_point(item: AxNode) -> tuple[float, float]:
    """Where to press to drag ``item`` without starting a rename.

    A press on the name of a selected Finder row starts editing it (the real
    run on 2026-12-14 left the name in rename mode and no drag began), so in
    list and column view the press goes on the entry's icon, just left of
    the name.
    """
    x, y, w, h = item.frame or (0.0, 0.0, 0.0, 0.0)
    if _beside_icon(item):
        return x - ROW_ICON_OFFSET, y + h / 2
    return frame_center((x, y, w, h))


def activation_point(item: AxNode, window: Frame) -> tuple[float, float]:
    """An empty spot of the Finder list below ``item``: a click there makes Finder
    active without selecting the file (a selected name would go into rename)."""
    x, y, w, h = item.frame or (0.0, 0.0, 0.0, 0.0)
    wx, wy, ww, wh = window
    return x + w / 2, min(y + h + 60, wy + wh - 30)


def frame_center(frame: Frame) -> tuple[float, float]:
    x, y, w, h = frame
    return x + w / 2, y + h / 2


def display_containing(displays: Sequence[Frame], point: tuple[float, float]) -> Optional[Frame]:
    """The display whose bounds hold ``point`` (global points, top-left origin)."""
    px, py = point
    for frame in displays:
        x, y, w, h = frame
        if x <= px < x + w and y <= py < y + h:
            return frame
    return None


def slot_beside(
    display: Frame, window: Frame, size: tuple[int, int], margin: int = 20
) -> tuple[int, int]:
    """Top-left of a ``size`` box on ``display`` that does not overlap ``window``.

    Right of, below, left of and above the window, in that order; all in
    global points. Raises :class:`ValueError` when none fits.
    """
    dx, dy, dw, dh = display
    wx, wy, ww, wh = (v - o for v, o in zip(window, (dx, dy, 0, 0)))
    w, h = size
    top = max(0, min(wy, dh - h))
    left = max(0, min(wx, dw - w))
    for x, y in (
        (wx + ww + margin, top),
        (left, wy + wh + margin),
        (wx - margin - w, top),
        (left, wy - margin - h),
    ):
        if x >= 0 and y >= 0 and x + w <= dw and y + h <= dh:
            return int(dx + x), int(dy + y)
    raise ValueError(f"no {w}x{h} space beside the window {window} on the display {display}")


def app_width_for(display: Frame, finder_width: int, margin: int = 20) -> int:
    """How wide the test window may be so a Finder window still fits beside it."""
    return int(min(900, display[2] - finder_width - 3 * margin))


def cleanup_action(new_window: bool, front_title: Optional[str], folder: str) -> str:
    """How to put Finder back: ``close-window``, ``close-tab`` or ``none``.

    A window ``open -R`` opened is closed. When Finder opened the folder as a
    tab of a window the user had open (tabs preferred), only the tab is
    closed (Cmd+W), and only while it is still the front one: closing the
    whole window would close the user's other tabs.
    """
    if new_window:
        return "close-window"
    if front_title == folder:
        return "close-tab"
    return "none"


def environment_reason(exc: BaseException) -> Optional[str]:
    """The *not tested* reason when ``exc`` says the OS would not take real input.

    Real pointer input that the OS refuses or does not deliver is a property of
    the machine, not of the app: global input not allowed, another termiHub
    alive, an Accessibility permission that does not reach the posting
    process, a frontmost app the harness cannot read, or a calibration move
    that never arrived (#5093). Those are recorded *not tested*; anything
    else (an assertion about the drop itself) stays a failure.
    """
    from ..os_input import GlobalInjectionRefused, OsInputUnavailable  # noqa: PLC0415

    if not isinstance(exc, (OsInputUnavailable, GlobalInjectionRefused)):
        return None
    first = (str(exc).strip().splitlines() or [type(exc).__name__])[0]
    return f"not tested: the OS did not take the real pointer here: {first}"


def quote_path(path: str) -> str:
    """Mirror of ``app/src/utils/quotePath.ts`` for a POSIX path (as a drop inserts it)."""
    return "'" + path.replace("'", "'\\''") + "'"


# ── Process ancestry and Accessibility ────────────────────────────────────────
def ancestry_executables(pid: Optional[int] = None) -> list[str]:
    """Executable paths of ``pid`` (default: this process) and its ancestors."""
    import psutil  # noqa: PLC0415 — harness dependency, kept off the import path

    out: list[str] = []
    try:
        proc: Optional[Any] = psutil.Process(pid)
    except psutil.Error:
        return out
    while proc is not None and len(out) < 64:
        try:
            out.append(proc.exe() or proc.name())
        except psutil.Error:
            try:
                out.append(proc.name())
            except psutil.Error:
                pass
        try:
            proc = proc.parent()
        except psutil.Error:
            break
    return out


def accessibility_blocker() -> Optional[str]:
    """``None`` when this process may post events, else the *not tested* reason."""
    try:
        from ApplicationServices import AXIsProcessTrusted  # noqa: PLC0415
    except ImportError:
        return "not tested: pyobjc (ApplicationServices) is missing from the harness environment"
    if AXIsProcessTrusted():
        return None
    return accessibility_reason(responsible_app(ancestry_executables()), sys.executable)


def finder_pid() -> Optional[int]:
    """Finder's PID, looked up by its bundle id."""
    from AppKit import NSRunningApplication  # noqa: PLC0415

    apps = NSRunningApplication.runningApplicationsWithBundleIdentifier_(FINDER_BUNDLE_ID)
    pids = [int(app.processIdentifier()) for app in (apps or []) if app.processIdentifier() > 0]
    return pids[0] if pids else None


def display_frames() -> list[Frame]:
    """Every active display's bounds in global points (top-left origin)."""
    import Quartz  # noqa: PLC0415

    err, ids, count = Quartz.CGGetActiveDisplayList(16, None, None)
    if err:
        return []
    frames = []
    for display in list(ids)[:count]:
        b = Quartz.CGDisplayBounds(display)
        frames.append((b.origin.x, b.origin.y, b.size.width, b.size.height))
    return frames


def _ax(element: Any, attribute: str) -> Any:
    from ApplicationServices import AXUIElementCopyAttributeValue  # noqa: PLC0415

    err, value = AXUIElementCopyAttributeValue(element, attribute, None)
    return None if err else value


def ax_frame(element: Any) -> Optional[Frame]:
    """``(x, y, width, height)`` of an Accessibility element, global points."""
    from ApplicationServices import (  # noqa: PLC0415
        AXValueGetValue,
        kAXValueCGPointType,
        kAXValueCGSizeType,
    )

    pos, size = _ax(element, "AXPosition"), _ax(element, "AXSize")
    if pos is None or size is None:
        return None
    ok, point = AXValueGetValue(pos, kAXValueCGPointType, None)
    ok2, extent = AXValueGetValue(size, kAXValueCGSizeType, None)
    if not (ok and ok2):
        return None
    return (float(point.x), float(point.y), float(extent.width), float(extent.height))


def ax_nodes(root: Any) -> list[AxNode]:
    """Every named element below ``root`` (breadth first, bounded)."""
    nodes: list[AxNode] = []
    queue: list[tuple[Any, tuple[str, ...]]] = [(root, ())]
    seen = 0
    while queue and seen < AX_MAX_NODES:
        element, path = queue.pop(0)
        seen += 1
        role = str(_ax(element, "AXRole") or "")
        names = tuple(
            str(v) for v in (_ax(element, a) for a in NAME_ATTRIBUTES) if isinstance(v, str) and v
        )
        if names:
            nodes.append(AxNode(role, names, ax_frame(element), path))
        if len(path) < AX_MAX_DEPTH:
            for child in _ax(element, "AXChildren") or []:
                queue.append((child, (*path, role)))
    return nodes


# ── Finder window ─────────────────────────────────────────────────────────────
class FinderReveal:
    """A Finder window showing ``file`` (``open -R``), found and closed by Finder's PID.

    Use as a context manager; :meth:`place` moves the window and
    :meth:`item_frame` finds the file on screen. The window is closed on exit
    (see :func:`cleanup_action`), and every step is noted in :attr:`notes`.
    """

    def __init__(self, file: Path, *, timeout: float = 15.0) -> None:
        self.file = file
        self.folder = file.parent.name
        self.timeout = timeout
        self.pid: Optional[int] = None
        self.window: Any = None
        self.new_window = False
        self.notes: list[str] = []

    # -- lifecycle ----------------------------------------------------------
    def __enter__(self) -> "FinderReveal":
        self.pid = finder_pid()
        if self.pid is None:
            raise RuntimeError("Finder is not running")
        before = len(self._windows())
        subprocess.run(["open", "-R", str(self.file)], check=True, timeout=15)
        deadline = time.monotonic() + self.timeout
        while self.window is None and time.monotonic() < deadline:
            time.sleep(0.25)
            self.window = self._ours()
        if self.window is None:
            raise RuntimeError(
                f"Finder (PID {self.pid}) showed no window titled {self.folder!r} "
                f"after `open -R` within {self.timeout:.0f}s"
            )
        self.new_window = len(self._windows()) > before
        self.notes.append(
            f"Finder PID {self.pid}: {'a new window' if self.new_window else 'a tab of an open window'}"
            f" titled {self.folder!r}"
        )
        return self

    def __exit__(self, *exc: object) -> None:
        try:
            self.close()
        except Exception as error:  # noqa: BLE001 — cleanup never masks the step
            self.notes.append(f"closing the Finder window failed: {error}")

    def close(self) -> None:
        if self.pid is None or self.window is None:
            return
        front = self._ours()
        title = self.folder if front is not None else None
        action = cleanup_action(self.new_window, title, self.folder)
        if action == "close-window" and front is not None:
            from ApplicationServices import AXUIElementPerformAction  # noqa: PLC0415

            button = _ax(front, "AXCloseButton")
            if button is not None:
                AXUIElementPerformAction(button, "AXPress")
        elif action == "close-tab":
            self._cmd_w()
        self.notes.append(f"Finder cleanup: {action}")
        deadline = time.monotonic() + 5.0
        while action != "none" and self._ours() is not None and time.monotonic() < deadline:
            time.sleep(0.2)
        if self._ours() is not None and action != "none":
            self.notes.append(f"the Finder window {self.folder!r} is still open")
        self.window = None

    # -- geometry -----------------------------------------------------------
    def frame(self) -> Optional[Frame]:
        return ax_frame(self.window) if self.window is not None else None

    def place(self, x: int, y: int, size: tuple[int, int] = FINDER_SIZE) -> Optional[Frame]:
        """Move and size the window (Accessibility); returns its frame afterwards."""
        import Quartz  # noqa: PLC0415
        from ApplicationServices import (  # noqa: PLC0415
            AXUIElementSetAttributeValue,
            AXValueCreate,
            kAXValueCGPointType,
            kAXValueCGSizeType,
        )

        AXUIElementSetAttributeValue(
            self.window, "AXSize", AXValueCreate(kAXValueCGSizeType, Quartz.CGSize(*size))
        )
        AXUIElementSetAttributeValue(
            self.window, "AXPosition", AXValueCreate(kAXValueCGPointType, Quartz.CGPoint(x, y))
        )
        time.sleep(0.5)
        return self.frame()

    def item(self) -> Optional[AxNode]:
        """The file's icon / row in the window, or ``None`` while it is not laid out."""
        frame = self.frame()
        if frame is None:
            return None
        return pick_item(ax_nodes(self.window), self.file.name, frame)

    def wait_item(self, timeout: float = 10.0) -> AxNode:
        deadline = time.monotonic() + timeout
        while True:
            found = self.item()
            if found is not None:
                return found
            if time.monotonic() >= deadline:
                frame = self.frame()
                why = (
                    describe_miss(ax_nodes(self.window), self.file.name, frame)
                    if frame is not None
                    else "the window has no frame"
                )
                raise RuntimeError(
                    f"no element naming {self.file.name!r} in the Finder window "
                    f"{self.folder!r}: {why}"
                )
            time.sleep(0.3)

    # -- internals ----------------------------------------------------------
    def _windows(self) -> list[Any]:
        from ApplicationServices import AXUIElementCreateApplication  # noqa: PLC0415

        app = AXUIElementCreateApplication(self.pid)
        return list(_ax(app, "AXWindows") or [])

    def _ours(self) -> Any:
        for window in self._windows():
            if str(_ax(window, "AXTitle") or "") == self.folder:
                return window
        return None

    def _cmd_w(self) -> None:
        """Cmd+W to Finder's PID only (closes its front tab)."""
        self._cmd_key("w")

    def list_view(self, attempts: int = 2, timeout: float = 2.0) -> None:
        """Show the folder as a list (Cmd+2 to Finder's PID), and check it did.

        In icon view Finder keeps where it put the icon in the window it
        opened; shrunk beside the test window, the icon fell outside it and no
        item was found (#5093). In list view the file is the first row.

        Cmd+2 acts on Finder's main window, which is not ours once the user has
        a Finder window of their own open (#8121): ours is raised and made main
        first, and the switch is confirmed by :func:`shows_as_row`.
        """
        for attempt in range(1, attempts + 1):
            self._make_main()
            self._cmd_key("2")
            deadline = time.monotonic() + timeout
            while time.monotonic() < deadline:
                time.sleep(0.25)
                if shows_as_row(ax_nodes(self.window), self.file.name):
                    self.notes.append(f"Finder list view after {attempt} Cmd+2")
                    return
        self.notes.append(f"the Finder window stayed out of list view after {attempts} Cmd+2")

    def _make_main(self) -> None:
        """Raise our window and make it Finder's main window (Accessibility)."""
        from ApplicationServices import (  # noqa: PLC0415
            AXUIElementPerformAction,
            AXUIElementSetAttributeValue,
        )

        AXUIElementPerformAction(self.window, "AXRaise")
        AXUIElementSetAttributeValue(self.window, "AXMain", True)

    def _cmd_key(self, key: str) -> None:
        import Quartz  # noqa: PLC0415

        from ..os_input.keymap import mac_keycode  # noqa: PLC0415
        from ..os_input.macos import FLAGS  # noqa: PLC0415

        for down in (True, False):
            event = Quartz.CGEventCreateKeyboardEvent(None, mac_keycode(key), down)
            Quartz.CGEventSetFlags(event, FLAGS["cmd"])
            Quartz.CGEventPostToPid(self.pid, event)
            time.sleep(0.05)
