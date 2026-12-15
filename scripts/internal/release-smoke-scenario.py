#!/usr/bin/env python3
"""Release install-smoke: a short real-input scenario on the shipped binary (#6152).

The other install-smoke steps launch the installed app and close it. This one
also USES it, with real OS input aimed at the PID it launched:

  1. launch the installed app with a scratch profile (HOME, XDG dirs, shell
     history and rc files all under --scratch) and wait for the frontend to
     reach the backend (the IPC marker in the app log);
  2. open a local terminal with the app's own "new-terminal" shortcut;
  3. type ``echo <nonce> > "<scratch>/marker.txt"`` into it, and read the file
     back: the nonce in the file proves the keys went through the webview, the
     terminal and a real shell. Then ``exit`` ends the shell, so the window
     holds no live session that would make closing it ask;
  4. open Settings with its "open-settings" shortcut, confirmed by the panel's
     ``[settings] settings view shown`` line in the app log;
  5. close the app the way a user does (WM_DELETE_WINDOW on X11, WM_CLOSE to the
     main window on Windows, the app menu's Quit through System Events on macOS)
     and require "termiHub exited cleanly";
  6. fail on any ``[csp] violation:`` line (the CSP reporter) and any line from
     the frontend's global error handlers (``[unhandled] ...``) the run logged.

The shipped binary has no test bridge, so nothing reads the DOM: every check is
a side effect a user could see (a file the shell wrote, a log line). Input goes
through tests/system/termihub_harness/os_input (#4935): xdotool on the Xvfb
display, SendInput on Windows, CGEventPostToPid on macOS. Global input (X11,
Windows) is refused outside a GitHub runner unless TERMIHUB_OS_INPUT_GLOBAL=1.

A host that cannot inject input at all (no display, no xdotool, no macOS
Accessibility grant) is reported with a ``::notice::`` naming the reason and the
scenario is skipped (exit 0), never silently; ``--require-input`` turns that
into a failure for runners that are set up for it.

Usage:
  release-smoke-scenario.py --exe PATH --scratch DIR [--out DIR] [--log PATH]
      [--close x11|wm-close|menu] [--require-input] [--prepare-only]

  --exe            the installed app executable
  --scratch        an empty directory for the scratch profile (created)
  --out            where the scenario log and a copy of the app log go
  --log            the app log, when the platform's log location does not
                   follow the scratch profile (Windows: %LOCALAPPDATA%)
  --close          how the app is closed (default: the platform's way)
  --require-input  fail instead of skipping when the host cannot inject input
  --prepare-only   build the scratch profile and print the plan, launch nothing

Exit status: 0 when the scenario passed (or was skipped with a notice), 1 when
a check failed, 2 on a usage error.
"""

from __future__ import annotations

import argparse
import importlib.util
import os
import re
import secrets
import signal
import subprocess
import sys
import time
from pathlib import Path
from types import ModuleType
from typing import Callable, Iterable, Iterator, Mapping, Optional

REPO = Path(__file__).resolve().parents[2]
OS_INPUT_DIR = REPO / "tests" / "system" / "termihub_harness" / "os_input"

BUNDLE_ID = "com.termihub.app"

# Log lines this scenario keys on, each emitted by the app: the frontend's first
# IPC call (commands/connection.rs), the run banner and clean-exit breadcrumb
# (lib.rs), the Settings panel's shown line (SettingsPanel.tsx), the CSP reporter
# (security/cspViolationReporter.ts) and the global error handlers
# (utils/globalErrorHandlers.ts, target "unhandled").
IPC_MARKER = "Loading connections and folders"
BANNER = "termiHub starting"
CLEAN_EXIT = "termiHub exited cleanly"
SETTINGS_SHOWN = "[settings] settings view shown"
CSP_VIOLATION = "[csp] violation:"
UNHANDLED = "[unhandled] "

# Timeouts (seconds). Generous: a hosted runner is slow to start a webview.
IPC_TIMEOUT = float(os.environ.get("SMOKE_IPC_TIMEOUT", "90"))
STEP_TIMEOUT = float(os.environ.get("SMOKE_STEP_TIMEOUT", "20"))
EXIT_TIMEOUT = float(os.environ.get("SMOKE_EXIT_TIMEOUT", "30"))
# The real-input part (terminal → read back → Settings → close) should fit here.
SCENARIO_BUDGET = 60.0


class ScenarioFailure(Exception):
    """A check of the scenario failed."""


# ── Pure helpers (unit-tested in tests/system/tests/test_release_smoke_scenario.py) ──


def platform_key(platform: str = sys.platform) -> str:
    if platform == "darwin":
        return "macos"
    if platform == "win32":
        return "windows"
    return "linux"


def default_close(platform: str = sys.platform) -> str:
    return {"linux": "x11", "windows": "wm-close", "macos": "menu"}[platform_key(platform)]


def primary_modifier(platform: str = sys.platform) -> str:
    """The app's CmdOrCtrl."""
    return "cmd" if platform_key(platform) == "macos" else "ctrl"


def shortcut(action: str, platform: str = sys.platform) -> str:
    """The default key combo of a keybinding action (app/src/services/keybindings.ts)."""
    mod = primary_modifier(platform)
    combos = {"new-terminal": f"{mod}+shift+`", "open-settings": f"{mod}+,"}
    return combos[action]


def scratch_env(
    scratch: Path, base: Mapping[str, str], platform: str = sys.platform
) -> dict[str, str]:
    """The app's environment with a scratch profile under ``scratch``.

    HOME and the XDG base directories move the app's config, data and log on
    Linux, and its log and data on macOS. Windows resolves %LOCALAPPDATA% through
    the known-folder API, not the environment, so there only the shell's HOME
    and history move (the runner's profile is thrown away with the VM).
    """
    home = scratch / "home"
    env = dict(base)
    env["HOME"] = str(home)
    env["HISTFILE"] = str(home / ".shell_history")
    if platform_key(platform) == "linux":
        for var, sub in (
            ("XDG_CONFIG_HOME", ".config"),
            ("XDG_DATA_HOME", ".local/share"),
            ("XDG_CACHE_HOME", ".cache"),
            ("XDG_STATE_HOME", ".local/state"),
        ):
            env[var] = str(home / sub)
    if platform_key(platform) == "macos":
        # zsh reads its rc files from ZDOTDIR (default HOME); a fresh HOME has
        # none, which zsh-newuser-install would answer with a menu that eats the
        # typed command. The empty .zshrc below prevents that.
        env["ZDOTDIR"] = str(home)
    return env


def prepare_scratch(scratch: Path, platform: str = sys.platform) -> None:
    """Create the scratch HOME with empty shell rc files (no prompts, no history)."""
    home = scratch / "home"
    home.mkdir(parents=True, exist_ok=True)
    for rc in (".bashrc", ".bash_profile", ".profile", ".zshrc", ".zshenv"):
        (home / rc).touch()
    if platform_key(platform) == "linux":
        for sub in (".config", ".local/share", ".cache", ".local/state"):
            (home / sub).mkdir(parents=True, exist_ok=True)


def default_log_path(env: Mapping[str, str], platform: str = sys.platform) -> Path:
    """Where the app writes termihub.log for this environment (utils/file_log.rs)."""
    key = platform_key(platform)
    if key == "macos":
        return Path(env["HOME"]) / "Library" / "Logs" / BUNDLE_ID / "termihub.log"
    if key == "windows":
        return Path(env["LOCALAPPDATA"]) / BUNDLE_ID / "logs" / "termihub.log"
    data = env.get("XDG_DATA_HOME") or str(Path(env["HOME"]) / ".local" / "share")
    return Path(data) / BUNDLE_ID / "logs" / "termihub.log"


def new_nonce() -> str:
    """Letters only, so no shell or cmd.exe parses any part of it as a redirect."""
    alphabet = "abcdefghijkmnpqrstuvwxyz"
    return "thub" + "".join(secrets.choice(alphabet) for _ in range(12))


def echo_command(nonce: str, marker: Path) -> str:
    """One line every default shell (bash, zsh, PowerShell, cmd) runs the same way."""
    return f'echo {nonce} > "{marker}"'


def read_marker(path: Path) -> Optional[str]:
    """The marker file's text, stripped, whatever the shell's encoding; ``None`` if absent.

    Windows PowerShell 5.1 redirects as UTF-16LE with a BOM; cmd.exe keeps the
    space before ``>``; every shell may end the line with CRLF.
    """
    try:
        raw = path.read_bytes()
    except OSError:
        return None
    if raw.startswith((b"\xff\xfe", b"\xfe\xff")):
        text = raw.decode("utf-16")
    elif raw.startswith(b"\xef\xbb\xbf"):
        text = raw[3:].decode("utf-8", errors="replace")
    elif len(raw) >= 2 and raw[1:2] == b"\x00":
        text = raw.decode("utf-16-le", errors="replace")
    else:
        text = raw.decode("utf-8", errors="replace")
    return text.strip().strip("\x00").strip()


def banner_pid(text: str) -> Optional[int]:
    """The pid of the first startup banner in ``text``."""
    for line in text.splitlines():
        if BANNER in line:
            match = re.search(r"\bpid=(\d+)", line)
            if match:
                return int(match.group(1))
    return None


def error_lines(text: str) -> list[str]:
    """Every CSP violation and unhandled frontend error line in ``text``."""
    return [line for line in text.splitlines() if CSP_VIOLATION in line or UNHANDLED in line]


# ── The app log ──────────────────────────────────────────────────────────────


class AppLog:
    """The app log from the byte offset it had when the scenario started."""

    def __init__(self, path: Path) -> None:
        self.path = path
        self.offset = path.stat().st_size if path.exists() else 0

    def text(self) -> str:
        try:
            with self.path.open("rb") as handle:
                handle.seek(self.offset)
                return handle.read().decode("utf-8", errors="replace")
        except OSError:
            return ""


def wait_for(
    predicate: Callable[[], object], timeout: float, what: str, alive: Callable[[], bool]
) -> object:
    deadline = time.monotonic() + timeout
    while True:
        value = predicate()
        if value:
            return value
        if not alive():
            value = predicate()
            if value:
                return value
            raise ScenarioFailure(f"the app exited while waiting for {what}")
        if time.monotonic() >= deadline:
            raise ScenarioFailure(f"no {what} within {timeout:.0f}s")
        time.sleep(0.25)


# ── OS input ─────────────────────────────────────────────────────────────────


def load_os_input() -> ModuleType:
    """The harness' os_input package, loaded on its own.

    Importing ``termihub_harness`` would pull in the bridge and its test
    dependencies; os_input needs none of them (only pyobjc on macOS).
    """
    spec = importlib.util.spec_from_file_location(
        "os_input", OS_INPUT_DIR / "__init__.py", submodule_search_locations=[str(OS_INPUT_DIR)]
    )
    if spec is None or spec.loader is None:
        raise RuntimeError(f"cannot load {OS_INPUT_DIR}")
    module = importlib.util.module_from_spec(spec)
    sys.modules["os_input"] = module
    spec.loader.exec_module(module)
    return module


def walk_windows(root) -> Iterator:
    """Every window under ``root``, depth first (``root`` itself excluded).

    A window manager reparents each client window into a frame of its own, so
    the app's windows are grandchildren of the root, not children: the
    scenario runs openbox (focus needs one), and a root-children-only search
    found only GTK's unmapped helper window, never the main window (#6303).
    """
    stack = list(reversed(root.query_tree().children))
    while stack:
        win = stack.pop()
        yield win
        try:
            children = win.query_tree().children
        except Exception:  # noqa: BLE001 — Xlib's BadWindow: destroyed during the walk
            continue
        stack.extend(reversed(children))


def x11_delete_windows(pid: int) -> int:
    """Send WM_DELETE_WINDOW to every X11 client window of ``pid`` (python3-xlib).

    The windows are searched in the whole tree (see ``walk_windows``), not only
    among the root's children.
    """
    from Xlib import X, display, error, protocol  # noqa: PLC0415 — Linux-only dependency

    d = display.Display()
    root = d.screen().root
    net_wm_pid = d.intern_atom("_NET_WM_PID")
    wm_protocols = d.intern_atom("WM_PROTOCOLS")
    wm_delete = d.intern_atom("WM_DELETE_WINDOW")
    sent = 0
    for win in walk_windows(root):
        try:
            prop = win.get_full_property(net_wm_pid, X.AnyPropertyType)
            if not prop or int(prop.value[0]) != pid:
                continue
            if wm_delete not in (win.get_wm_protocols() or []):
                continue
        except error.BadWindow:
            continue  # destroyed while the tree was walked
        event = protocol.event.ClientMessage(
            window=win, client_type=wm_protocols, data=(32, [wm_delete, X.CurrentTime, 0, 0, 0])
        )
        win.send_event(event, event_mask=X.NoEventMask)
        sent += 1
    d.flush()
    d.close()
    return sent


def main_window(windows: Iterable):
    """The app's main window among the visible top-level ``windows`` of its PID.

    A user closes termiHub from its main window's title bar, so that window is
    the only one the Windows close may reach. The others are not the user's to
    close: the windowing library's event-target window is "visible" (a 0x0
    layered pop-up, kept visible so it receives WM_PAINT), and WM_CLOSE to it
    destroys it. Every message the app posts to its own event loop goes through
    that window, so the main window's close then failed half way with "failed
    to send message to the webview" and the app never exited (#6337). The main
    window is the largest one; ``None`` when there is no window with an area.
    """
    sized = [w for w in windows if w.width > 0 and w.height > 0]
    return max(sized, key=lambda w: w.width * w.height, default=None)


def win_post_close(hwnd: int) -> None:
    """Post WM_CLOSE to one window, as its title bar's close button does."""
    import ctypes  # noqa: PLC0415
    from ctypes import wintypes  # noqa: PLC0415

    user32 = ctypes.WinDLL("user32", use_last_error=True)
    if not user32.PostMessageW(wintypes.HWND(hwnd), 0x0010, 0, 0):  # WM_CLOSE
        raise ScenarioFailure(f"PostMessage(WM_CLOSE) to window {hwnd} failed")


def mac_menu_quit(pid: int) -> str:
    """Click the app menu's "Quit ..." item of ``pid`` through System Events."""
    script = """
on run argv
  set targetPid to (item 1 of argv) as integer
  tell application "System Events"
    set targetProc to first application process whose unix id is targetPid
    set frontmost of targetProc to true
    tell targetProc
      set appMenu to menu 1 of menu bar item 2 of menu bar 1
      set quitItem to first menu item of appMenu whose name starts with "Quit"
      set itemName to name of quitItem
      click quitItem
    end tell
  end tell
  return itemName
end run"""
    result = subprocess.run(
        ["osascript", "-e", script, str(pid)], capture_output=True, text=True, timeout=30
    )
    if result.returncode != 0:
        raise ScenarioFailure(f"System Events could not click Quit: {result.stderr.strip()}")
    return result.stdout.strip()


# ── The scenario ─────────────────────────────────────────────────────────────


class Scenario:
    # Names the scenario in its error annotations.
    label = "real-input scenario"

    def __init__(self, args: argparse.Namespace, os_input: ModuleType) -> None:
        self.args = args
        self.osi_mod = os_input
        self.scratch = Path(args.scratch).resolve()
        self.out = Path(args.out).resolve()
        self.env = scratch_env(self.scratch, os.environ)
        self.log = AppLog(Path(args.log) if args.log else default_log_path(self.env))
        self.marker = self.scratch / "marker.txt"
        self.nonce = new_nonce()
        self.proc: Optional[subprocess.Popen] = None
        self.osi = None
        self.pid = 0
        self.passed: list[str] = []

    def alive(self) -> bool:
        return self.proc is not None and self.proc.poll() is None

    def ok(self, what: str) -> None:
        print(f"  PASS: {what}", flush=True)
        self.passed.append(what)

    def run(self) -> None:
        self.out.mkdir(parents=True, exist_ok=True)
        launch_log = (self.out / "scenario-launch.log").open("wb")
        print(f"launching {self.args.exe} (log {self.log.path}, from byte {self.log.offset})")
        self.proc = subprocess.Popen(
            [self.args.exe],
            env=self.env,
            cwd=str(self.scratch),
            stdout=launch_log,
            stderr=subprocess.STDOUT,
        )
        wait_for(lambda: IPC_MARKER in self.log.text(), IPC_TIMEOUT, "frontend IPC", self.alive)
        self.ok("the frontend reached the backend")
        self.pid = banner_pid(self.log.text()) or self.proc.pid
        osi = self.osi = self.osi_mod.for_pid(self.pid)
        if self.pid != self.proc.pid:
            osi.allow_pid(self.proc.pid)
        self.after_launch()
        windows = wait_for(lambda: osi.windows(), STEP_TIMEOUT, "app window", self.alive)
        # Let the first render settle: the shortcut handler is installed by React.
        time.sleep(3)
        started = time.monotonic()
        osi.activate(window=windows[0])

        print(f"\n--- local terminal: {shortcut('new-terminal')} ---")
        osi.key(shortcut("new-terminal"))
        time.sleep(3)  # the shell starts and prints its prompt
        command = echo_command(self.nonce, self.marker)
        osi.type_text(command + "\n")
        if not self._marker_written(STEP_TIMEOUT):
            # The new terminal may not hold the keyboard focus yet: click into the
            # terminal area (right of the sidebar) and type the command again.
            print("  no marker yet; clicking into the terminal area and typing again")
            window = osi.windows()[0]
            osi.activate(window=window)
            osi.click(window.x + int(window.width * 0.65), window.y + int(window.height * 0.55))
            osi.type_text(command + "\n")
            if not self._marker_written(STEP_TIMEOUT):
                raise ScenarioFailure(
                    f"the terminal never wrote {self.marker} (typed: {command!r}; "
                    f"file holds: {read_marker(self.marker)!r})"
                )
        self.ok(f"typed into a real shell and read back {self.nonce!r} from {self.marker.name}")
        self.in_terminal(osi)
        osi.type_text("exit\n")
        time.sleep(2)

        print(f"\n--- Settings: {shortcut('open-settings')} ---")
        osi.activate(window=osi.windows()[0])
        osi.key(shortcut("open-settings"))
        wait_for(
            lambda: SETTINGS_SHOWN in self.log.text(), STEP_TIMEOUT, "Settings view", self.alive
        )
        self.ok("Settings opened from its shortcut")

        print(f"\n--- close ({self.args.close}) ---")
        self._close()
        wait_for(lambda: not self.alive(), EXIT_TIMEOUT, "app exit after the close", lambda: True)
        wait_for(lambda: CLEAN_EXIT in self.log.text(), 5, f"'{CLEAN_EXIT}'", lambda: True)
        self.ok("the app quit cleanly")
        elapsed = time.monotonic() - started
        note = "" if elapsed <= SCENARIO_BUDGET else f" (over the {SCENARIO_BUDGET:.0f}s budget)"
        print(f"  real-input part took {elapsed:.1f}s{note}")

    def after_launch(self) -> None:
        """Hook: the app is up and ``self.pid`` is known. Nothing by default."""

    def in_terminal(self, osi) -> None:
        """Hook: the local terminal holds the focus and runs a real shell.

        A scenario built on this one (release-smoke-appimage.py) types its own
        commands here, before the shell is ended. Nothing by default.
        """

    def _marker_written(self, timeout: float) -> bool:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if read_marker(self.marker) == self.nonce:
                return True
            if not self.alive():
                return False
            time.sleep(0.25)
        return False

    def _close(self) -> None:
        how = self.args.close
        if how == "x11":
            sent = x11_delete_windows(self.pid)
            if not sent:
                raise ScenarioFailure(f"PID {self.pid} has no X11 window to close")
            print(f"  sent WM_DELETE_WINDOW to {sent} window(s)")
        elif how == "wm-close":
            windows = self.osi.windows() if self.osi is not None else []
            target = main_window(windows)
            if target is None:
                raise ScenarioFailure(f"PID {self.pid} has no window to close")
            win_post_close(target.handle)
            print(
                f"  posted WM_CLOSE to the main window {target.handle} "
                f"({target.width}x{target.height}; {len(windows)} window(s) of the PID)"
            )
        else:
            print(f"  clicked {mac_menu_quit(self.pid)!r}")

    def check_log(self) -> list[str]:
        found = error_lines(self.log.text())
        if not found:
            self.ok("the log holds no CSP violation and no unhandled frontend error")
        return found

    def stop(self) -> None:
        if self.alive():
            assert self.proc is not None
            if self.pid and self.pid != self.proc.pid:
                # The launched process is a launcher that waits for the app (an
                # AppImage's runtime): killing only the launcher would leave
                # the app running. While the launcher lives, the pid is the app's.
                try:
                    os.kill(self.pid, signal.SIGKILL)
                except OSError:
                    pass
            self.proc.kill()
            self.proc.wait(timeout=15)
        try:
            (self.out / "app.log").write_text(self.log.text(), encoding="utf-8")
        except OSError:
            pass


def parse_args(argv: Iterable[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description=__doc__.split("\n\n", 1)[0], formatter_class=argparse.RawTextHelpFormatter
    )
    parser.add_argument("--exe", required=True)
    parser.add_argument("--scratch", required=True)
    parser.add_argument("--out", default="scenario")
    parser.add_argument("--log", default="")
    parser.add_argument("--close", choices=("x11", "wm-close", "menu"), default=default_close())
    parser.add_argument("--require-input", action="store_true")
    parser.add_argument("--prepare-only", action="store_true")
    return parser.parse_args(list(argv))


def main(
    argv: Optional[Iterable[str]] = None,
    scenario_cls: Optional[type] = None,
    parse: Optional[Callable[[Iterable[str]], argparse.Namespace]] = None,
) -> int:
    """Run the scenario. ``scenario_cls`` and ``parse`` let a script built on
    this one (release-smoke-appimage.py) run its own subclass and options."""
    scenario_cls = scenario_cls or Scenario
    label = scenario_cls.label
    try:
        args = (parse or parse_args)(sys.argv[1:] if argv is None else argv)
    except SystemExit as exc:
        return int(exc.code or 0) and 2
    exe = Path(args.exe)
    if not (exe.is_file() and os.access(exe, os.X_OK)):
        print(f"error: --exe '{exe}' is not an executable file", file=sys.stderr)
        return 2
    scratch = Path(args.scratch).resolve()
    prepare_scratch(scratch)
    env = scratch_env(scratch, os.environ)
    log = Path(args.log) if args.log else default_log_path(env)
    print(f"scratch profile: {scratch / 'home'}")
    print(f"app log: {log}")
    print(f"close: {args.close}; shortcuts: {shortcut('new-terminal')}, {shortcut('open-settings')}")
    if args.prepare_only:
        print("prepare only: nothing launched")
        return 0

    os_input = load_os_input()
    reason = os_input.unavailable_reason()
    if reason is not None:
        if args.require_input:
            print(f"::error::{label} cannot run here: {reason}")
            return 1
        print(f"::notice::{label} skipped on this runner: {reason}")
        return 0
    if sys.platform.startswith("linux"):
        # Focus and activation are window-manager jobs; a bare Xvfb has none.
        from os_input.linux import XWindowManager  # noqa: PLC0415

        wm: Optional[object] = XWindowManager().start()
    else:
        wm = None

    scenario = scenario_cls(args, os_input)
    failure = ""
    try:
        scenario.run()
    except (ScenarioFailure, os_input.OsInputUnavailable, os_input.GlobalInjectionRefused) as exc:
        failure = str(exc)
    finally:
        scenario.stop()
        if wm is not None:
            wm.stop()  # type: ignore[attr-defined]
    errors = scenario.check_log()
    for line in errors:
        print(f"::error::{label}: the app logged: {line.strip()}")
    if failure:
        print(f"::error::{label}: {failure}")
    print(f"\n{len(scenario.passed)} check(s) passed")
    return 1 if failure or errors else 0


if __name__ == "__main__":
    sys.exit(main())
