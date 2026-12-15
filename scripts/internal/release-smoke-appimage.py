#!/usr/bin/env python3
"""Release install-smoke: a local shell of the real AppImage gets the host's environment (#7348).

An AppImage runs with a private environment: its runtime exports ``APPDIR``,
``APPIMAGE`` and ``ARGV0``, and ``AppRun`` with its GTK hook exports
``LD_LIBRARY_PATH``, ``PYTHONHOME``, ``PYTHONPATH``, ``GTK_*``,
``GIO_MODULE_DIR`` and more, all pointing into the image. termiHub needs them
for its own WebKitGTK; a shell it starts must not inherit them, or ``python3``
cannot start and host programs load the image's libraries (#7305). The fix is
unit-tested over a synthetic environment (crates/core/src/util/host_env.rs); this
proves it on the shipped ``.AppImage`` file:

  1. start the ``.AppImage`` FILE (not an extracted ``AppRun``) with a scratch
     profile. Hosted runners have no FUSE, so the image's own runtime is told
     to extract itself and run (``APPIMAGE_EXTRACT_AND_RUN=1``): it sets the
     same ``APPIMAGE``/``APPDIR``/``ARGV0`` as a mounted start, with ``APPDIR``
     under ``/tmp/appimage_extracted_…`` in place of ``/tmp/.mount_…``;
  2. read the app's own environment from ``/proc/<pid>/environ`` and require
     that it IS an AppImage's: ``APPIMAGE`` names the file, ``APPDIR`` is set
     and other variables point into it. Without this the check below would
     pass on a start that set nothing;
  3. open a local terminal with real keys (as release-smoke-scenario.py does)
     and run a probe script in its shell: ``env -0`` into a file, then
     ``python3 -c 1`` with its exit status into another;
  4. require that the shell has none of the image's variables (unless the host
     itself started the app with the same value), that no value names the
     image folder or an AppImage mount, and that ``python3`` exited 0;
  5. close the window and require a clean exit, with no CSP violation and no
     unhandled frontend error in the log.

Linux only. Everything but the launch is release-smoke-scenario.py's code,
loaded from the file next to this one.

Usage:
  release-smoke-appimage.py --appimage FILE --scratch DIR [--out DIR] [--require-input]

  --appimage       the .AppImage file
  --scratch        an empty directory for the scratch profile (created)
  --out            where the logs, the shell's environment and the app log go
  --require-input  fail instead of skipping when the host cannot inject input

Exit status: 0 when every check passed (or the host cannot inject input and
--require-input was not given), 1 when a check failed, 2 on a usage error.
"""

from __future__ import annotations

import argparse
import importlib.util
import os
import sys
from pathlib import Path
from typing import Iterable, Mapping, Optional

HERE = Path(__file__).resolve().parent


def _load_scenario():
    spec = importlib.util.spec_from_file_location(
        "release_smoke_scenario", HERE / "release-smoke-scenario.py"
    )
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


scenario = _load_scenario()

# What the AppImage runtime exports about itself (never a host variable).
RUNTIME_VARS = ("APPDIR", "APPIMAGE", "ARGV0", "OWD")
# What AppRun and its GTK hook point into the image. `GTK_*` is matched by its
# prefix. The list follows crates/core/src/util/host_env.rs's module docs.
IMAGE_VARS = (
    "LD_LIBRARY_PATH",
    "PYTHONHOME",
    "PYTHONPATH",
    "PERLLIB",
    "QT_PLUGIN_PATH",
    "GST_PLUGIN_SYSTEM_PATH",
    "GDK_PIXBUF_MODULE_FILE",
    "GIO_MODULE_DIR",
    "GI_TYPELIB_PATH",
    "GSETTINGS_SCHEMA_DIR",
)
# The folder name of a mounted AppImage (`/tmp/.mount_termiHabc123`).
MOUNT_MARK = "/.mount_"

# The runtime extracts the image and runs it (no FUSE on a hosted runner), and
# keeps the extracted folder: a second start of the same file reuses it.
RUNTIME_ENV = {"APPIMAGE_EXTRACT_AND_RUN": "1", "NO_CLEANUP": "1"}


# ── Pure helpers (unit-tested in tests/system/tests/test_release_smoke_appimage.py) ──


def parse_env0(raw: bytes) -> dict[str, str]:
    """The variables of an ``env -0`` dump or a ``/proc/<pid>/environ`` file."""
    env: dict[str, str] = {}
    for entry in raw.split(b"\0"):
        name, sep, value = entry.partition(b"=")
        if sep and name:
            env[name.decode("utf-8", "replace")] = value.decode("utf-8", "replace")
    return env


def is_image_name(name: str) -> bool:
    """Whether ``name`` is a variable an AppImage sets for itself."""
    return name in RUNTIME_VARS or name in IMAGE_VARS or name.startswith("GTK_")


def names_image(value: str, appdir: str) -> bool:
    """Whether ``value`` names the image folder ``appdir`` or an AppImage mount."""
    return bool(appdir and appdir.rstrip("/") in value) or MOUNT_MARK in value


def not_an_appimage_start(app_env: Mapping[str, str], appimage: Path) -> Optional[str]:
    """Why ``app_env`` is not the environment of an app started from ``appimage``.

    ``None`` when it is: ``APPIMAGE`` names the file, ``APPDIR`` is set and at
    least one other variable points into it (so there is something a shell
    could inherit).
    """
    appdir = app_env.get("APPDIR", "")
    if not appdir:
        return "the app has no APPDIR: it did not start as an AppImage"
    got = app_env.get("APPIMAGE", "")
    if not got or Path(got).resolve() != appimage.resolve():
        return f"the app's APPIMAGE is {got!r}, not the file {str(appimage)!r}"
    pointing = [n for n, v in app_env.items() if n != "APPDIR" and names_image(v, appdir)]
    if not pointing:
        return "no variable of the app points into its APPDIR: nothing a shell could inherit"
    return None


def image_leaks(
    shell_env: Mapping[str, str], host_env: Mapping[str, str], appdir: str
) -> list[str]:
    """What a shell with ``shell_env`` inherited from the image, one line each.

    ``host_env`` is what the app was started with. A variable of the image's
    names is fine when the host itself set it to the same value: the app gives
    the host's value back. A value naming the image is never fine.
    """
    leaks = []
    for name in sorted(shell_env):
        value = shell_env[name]
        if names_image(value, appdir):
            leaks.append(f"{name} names the image: {value}")
        elif is_image_name(name) and host_env.get(name) != value:
            leaks.append(f"{name} is set by the image, not the host: {value}")
    return leaks


def probe_script(out: Path) -> str:
    """The script the shell runs: its environment, then whether python3 starts."""
    return (
        "#!/bin/sh\n"
        f'env -0 > "{out / "shell-env.bin"}"\n'
        f'python3 -c 1 > "{out / "python.log"}" 2>&1\n'
        f'echo $? > "{out / "python-exit.txt"}"\n'
        f'echo done > "{out / "probe-done.txt"}"\n'
    )


def read_app_env(pid: int) -> dict[str, str]:
    """The environment the process ``pid`` was started with (Linux)."""
    return parse_env0(Path(f"/proc/{pid}/environ").read_bytes())


# ── The scenario ─────────────────────────────────────────────────────────────


class AppImageScenario(scenario.Scenario):
    label = "AppImage host-environment smoke"

    def __init__(self, args: argparse.Namespace, os_input) -> None:
        super().__init__(args, os_input)
        self.appimage = Path(args.exe).resolve()
        self.host_env = dict(self.env)
        self.env.update(RUNTIME_ENV)
        self.host_env.update(RUNTIME_ENV)
        self.appdir = ""
        self.probe = self.scratch / "probe.sh"

    def after_launch(self) -> None:
        try:
            app_env = read_app_env(self.pid)
        except OSError as exc:
            raise scenario.ScenarioFailure(
                f"cannot read the app's environment (pid {self.pid}): {exc}"
            ) from exc
        why = not_an_appimage_start(app_env, self.appimage)
        if why:
            raise scenario.ScenarioFailure(why)
        self.appdir = app_env["APPDIR"]
        count = sum(1 for n, v in app_env.items() if is_image_name(n) or names_image(v, self.appdir))
        self.ok(
            f"the app runs from {self.appimage.name} (APPDIR {self.appdir}) "
            f"with {count} variable(s) of the image"
        )

    def in_terminal(self, osi) -> None:
        self.out.mkdir(parents=True, exist_ok=True)
        self.probe.write_text(probe_script(self.out), encoding="utf-8")
        done = self.out / "probe-done.txt"
        osi.type_text(f'sh "{self.probe}"\n')
        scenario.wait_for(
            done.exists, scenario.STEP_TIMEOUT, "the shell's environment probe", self.alive
        )
        shell_env = parse_env0((self.out / "shell-env.bin").read_bytes())
        if "PATH" not in shell_env:
            raise scenario.ScenarioFailure("the shell's environment dump holds no PATH")
        (self.out / "shell-env.txt").write_text(
            "".join(f"{n}={shell_env[n]}\n" for n in sorted(shell_env)), encoding="utf-8"
        )
        leaks = image_leaks(shell_env, self.host_env, self.appdir)
        if leaks:
            raise scenario.ScenarioFailure(
                "the local shell inherited the AppImage's environment: " + "; ".join(leaks)
            )
        self.ok(f"the shell's {len(shell_env)} variables hold nothing of the image")
        code = (self.out / "python-exit.txt").read_text(encoding="utf-8").strip()
        if code != "0":
            log = (self.out / "python.log").read_text(encoding="utf-8", errors="replace")
            raise scenario.ScenarioFailure(
                f"python3 -c 1 exited {code} in the local shell: {log.strip()[:400]}"
            )
        self.ok("python3 starts in the local shell")


def parse_args(argv: Iterable[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description=__doc__.split("\n\n", 1)[0], formatter_class=argparse.RawTextHelpFormatter
    )
    parser.add_argument("--appimage", required=True)
    parser.add_argument("--scratch", required=True)
    parser.add_argument("--out", default="appimage-env")
    parser.add_argument("--require-input", action="store_true")
    args = parser.parse_args(list(argv))
    # What release-smoke-scenario.py's main() and Scenario read.
    args.exe = args.appimage
    args.log = ""
    args.close = "x11"
    args.prepare_only = False
    return args


def main(argv: Optional[Iterable[str]] = None) -> int:
    if not sys.platform.startswith("linux"):
        print("error: an AppImage runs on Linux only", file=sys.stderr)
        return 2
    return scenario.main(
        sys.argv[1:] if argv is None else argv, scenario_cls=AppImageScenario, parse=parse_args
    )


if __name__ == "__main__":
    sys.exit(main())
