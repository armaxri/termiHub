"""Portable-mode staging for the orchestrator (#3691, MT-PORT-01/02).

The harness normally launches the built app with ``TERMIHUB_CONFIG_DIR`` set.
That variable overrides portable mode, so a normal launch can never prove that
portable mode works. A *portable* launch instead:

1. copies the built app into a fresh temp **portable root**: on macOS the whole
   ``termiHub.app`` bundle (the marker sits next to the bundle), elsewhere the
   bare executable plus the files a Windows build ships beside it
   (:data:`BESIDE_EXE`);
2. adds the portable trigger next to it: an empty ``portable.marker`` file
   (:data:`MARKER`) or a ``data/`` directory (:data:`DATA_DIR`);
3. launches it **without** ``TERMIHUB_CONFIG_DIR``, so the app itself must find
   ``<root>/data/``.

To check that "nothing goes to the system profile", :func:`profile_config_dir`
names the installed-mode config directory and :func:`snapshot` /
:func:`changed_paths` diff it around a run. On Linux the profile is redirected
into a throwaway ``XDG_CONFIG_HOME`` / ``XDG_DATA_HOME`` / ``XDG_CACHE_HOME`` (see
:func:`profile_env`), so a broken detection rule can never touch the real
profile. On macOS and Windows the real profile directory is snapshotted instead.
Redirecting ``HOME`` on macOS would also move the WKWebView and keychain state.
Windows resolves the profile through the Known Folder API, which ignores
environment variables.

For the full host-profile check (#5766), :func:`profile_roots` names every
per-user folder an installed termiHub writes into and :func:`profile_footprint`
lists only the termiHub entries in them, read-only.

Everything here is pure path / file work, so it is unit-tested in the normal
(non-integration) lane by ``tests/test_portable_staging.py``.
"""

from __future__ import annotations

import os
import platform
import shutil
from pathlib import Path
from typing import Mapping, Optional, Sequence

#: Flavor: activate portable mode with an empty ``portable.marker`` file.
MARKER = "marker"
#: Flavor: activate portable mode with a bare ``data/`` directory.
DATA_DIR = "data"
#: Every supported flavor.
FLAVORS = (MARKER, DATA_DIR)

#: The marker file the app looks for next to the executable / ``.app`` bundle.
MARKER_FILE = "portable.marker"
#: The portable data directory name (mirrors ``utils/portable.rs``).
DATA_DIR_NAME = "data"
#: The bundle id the installed-mode config directory is named after.
APP_IDENTIFIER = "com.termihub.app"
#: The OS lock file the app keeps inside ``data/`` while it runs (#3100).
LOCK_FILE_NAME = ".termihub.lock"
#: Portable subdirectory for the web view's data on Windows and Linux (#5764,
#: mirrors ``utils/app_dirs.rs``).
WEBVIEW_SUBDIR = "webview"
#: Portable subdirectory for temporary files, emptied at start and exit (#5764).
TEMP_SUBDIR = "tmp"
#: Files a Windows build ships next to the executable that a portable copy
#: needs too: the sideloaded ConPTY host portable-pty loads from the exe's
#: directory (#4121). Copied when present; without them the app falls back to
#: the inbox ConPTY.
BESIDE_EXE = ("conpty.dll", "OpenConsole.exe")


def app_bundle_of(binary: Path) -> Optional[Path]:
    """The ``*.app`` bundle that contains ``binary``, or ``None``.

    A macOS bundle executable lives at ``X.app/Contents/MacOS/<name>``.
    """
    macos_dir = binary.parent
    contents = macos_dir.parent
    bundle = contents.parent
    if macos_dir.name == "MacOS" and contents.name == "Contents" and bundle.suffix == ".app":
        return bundle
    return None


def _link_or_copy(src: str, dst: str) -> str:
    """Hard-link ``src`` to ``dst`` (instant), falling back to a real copy.

    On Linux and Windows a hard link keeps ``dst`` as the process's
    ``current_exe`` path, which is all portable detection needs. Cross-device or
    unsupported links fall back to :func:`shutil.copy2`.

    macOS always copies: it resolves ``current_exe`` of a hard-linked binary
    through the shared vnode, so the process can report a *sibling* link's path
    (e.g. the original build) and portable detection looks in the wrong place.
    A copy is its own file, so its path is reliable.
    """
    if platform.system() == "Darwin":
        shutil.copy2(src, dst)
        return dst
    try:
        os.link(src, dst)
    except OSError:
        shutil.copy2(src, dst)
    return dst


def stage_portable_app(binary: Path, root: Path, flavor: str) -> Path:
    """Stage ``binary`` into ``root`` as a portable install; return the new binary.

    On macOS the enclosing ``.app`` bundle is copied (the trigger must sit next
    to the bundle, not inside it). Elsewhere the executable is copied, with any
    :data:`BESIDE_EXE` companions found next to it. Then
    the ``flavor`` trigger is created in ``root``.
    """
    if flavor not in FLAVORS:
        raise ValueError(f"unknown portable flavor {flavor!r}; expected one of {FLAVORS}")
    root.mkdir(parents=True, exist_ok=True)
    bundle = app_bundle_of(binary)
    if bundle is not None:
        staged_bundle = root / bundle.name
        shutil.copytree(bundle, staged_bundle, symlinks=True, copy_function=_link_or_copy)
        staged = staged_bundle / binary.relative_to(bundle)
    else:
        staged = root / binary.name
        _link_or_copy(str(binary), str(staged))
        for name in BESIDE_EXE:
            companion = binary.parent / name
            if companion.is_file():
                _link_or_copy(str(companion), str(root / name))
    if flavor == MARKER:
        (root / MARKER_FILE).write_bytes(b"")
    else:
        (root / DATA_DIR_NAME).mkdir(exist_ok=True)
    return staged


def data_dir(root: Path) -> Path:
    """The portable data directory the app uses for a portable ``root``."""
    return root / DATA_DIR_NAME


def profile_env(home: Path, system: Optional[str] = None) -> dict[str, str]:
    """Environment overrides that move the installed-mode profile under ``home``.

    Only applied on Linux, where ``dirs`` honors the XDG variables and WebKitGTK
    is unaffected. macOS and Windows get no overrides (see the module docs).
    """
    if (system or platform.system()) != "Linux":
        return {}
    return {
        "XDG_CONFIG_HOME": str(home / ".config"),
        "XDG_DATA_HOME": str(home / ".local" / "share"),
        # Caches too (#5766): ``dirs::cache_dir()`` and Tauri's cache dir.
        "XDG_CACHE_HOME": str(home / ".cache"),
    }


def profile_config_dir(
    env: Mapping[str, str], system: Optional[str] = None
) -> Optional[Path]:
    """The installed-mode config directory for a launch with environment ``env``.

    Mirrors ``dirs::config_dir()`` joined with :data:`APP_IDENTIFIER`, which is
    where Tauri's ``app_config_dir()`` points. Returns ``None`` if the base
    directory cannot be determined.
    """
    system = system or platform.system()
    if system == "Darwin":
        home = env.get("HOME")
        base = Path(home) / "Library" / "Application Support" if home else None
    elif system == "Windows":
        appdata = env.get("APPDATA")
        base = Path(appdata) if appdata else None
    else:
        xdg = env.get("XDG_CONFIG_HOME")
        home = env.get("HOME")
        base = Path(xdg) if xdg else (Path(home) / ".config" if home else None)
    return base / APP_IDENTIFIER if base is not None else None


def snapshot(directory: Optional[Path]) -> dict[str, tuple[int, int]]:
    """``{relative path: (size, mtime_ns)}`` for every file under ``directory``.

    A missing directory (the common case on a fresh CI runner) snapshots empty.
    """
    if directory is None or not directory.is_dir():
        return {}
    files: dict[str, tuple[int, int]] = {}
    for path in directory.rglob("*"):
        try:
            if path.is_file():
                stat = path.stat()
                files[str(path.relative_to(directory))] = (stat.st_size, stat.st_mtime_ns)
        except OSError:
            continue
    return files


def changed_paths(
    before: Mapping[str, tuple[int, int]], after: Mapping[str, tuple[int, int]]
) -> list[str]:
    """Paths that were created or modified between two :func:`snapshot` calls."""
    return sorted(path for path, stamp in after.items() if before.get(path) != stamp)


# ── Host-profile footprint (#5766) ───────────────────────────────────────────
#: Entry names an installed termiHub uses directly under a per-user profile
#: folder: the bundle id (Tauri's dirs) and ``termihub`` (the agent binary
#: cache under ``dirs::cache_dir()``). Compared case-insensitively.
PROFILE_ENTRY_NAMES = (APP_IDENTIFIER, "termihub")

#: What macOS itself may keep for any app under ``~/Library``, relative to
#: ``HOME``: AppKit's defaults and saved window state. docs/privacy.md lists
#: these as unavoidable for a portable copy, so they are reported, not failed.
UNAVOIDABLE_PROFILE_PATHS: dict[str, tuple[str, ...]] = {
    "Darwin": (
        f"Library/Preferences/{APP_IDENTIFIER}.plist",
        f"Library/Saved Application State/{APP_IDENTIFIER}.savedState",
    ),
}


def is_termihub_entry(name: str) -> bool:
    """True if a profile entry named ``name`` belongs to termiHub.

    Matches :data:`PROFILE_ENTRY_NAMES` and anything named after the bundle id
    plus a suffix (``com.termihub.app.plist``, ``com.termihub.app.savedState``).
    """
    folded = name.casefold()
    return folded in PROFILE_ENTRY_NAMES or folded.startswith(f"{APP_IDENTIFIER}.")


def profile_roots(env: Mapping[str, str], system: Optional[str] = None) -> list[Path]:
    """The per-user folders an installed termiHub (or its web view) writes into.

    For a launch with environment ``env``: on Linux the XDG config, data, cache
    and state homes (falling back to ``~/.config`` and friends), on Windows
    ``%APPDATA%`` and ``%LOCALAPPDATA%``, on macOS the ``~/Library`` folders
    that hold app support, caches, logs, WebKit data and per-app OS state.
    Folders whose base cannot be determined are left out.
    """
    system = system or platform.system()
    home = env.get("HOME")
    roots: list[Optional[Path]]
    if system == "Darwin":
        library = Path(home) / "Library" if home else None
        names = (
            "Application Support",
            "Caches",
            "Logs",
            "WebKit",
            "HTTPStorages",
            "Preferences",
            "Saved Application State",
        )
        roots = [library / name if library else None for name in names]
    elif system == "Windows":
        roots = [Path(env[k]) if env.get(k) else None for k in ("APPDATA", "LOCALAPPDATA")]
    else:
        defaults = (
            ("XDG_CONFIG_HOME", (".config",)),
            ("XDG_DATA_HOME", (".local", "share")),
            ("XDG_CACHE_HOME", (".cache",)),
            ("XDG_STATE_HOME", (".local", "state")),
        )
        roots = []
        for var, fallback in defaults:
            if env.get(var):
                roots.append(Path(env[var]))
            elif home:
                roots.append(Path(home).joinpath(*fallback))
            else:
                roots.append(None)
    unique: list[Path] = []
    for root in roots:
        if root is not None and root not in unique:
            unique.append(root)
    return unique


#: Stamp :func:`profile_footprint` gives a directory (only its existence counts).
DIR_STAMP = (-1, 0)


def profile_footprint(roots: Sequence[Path]) -> dict[str, tuple[int, int]]:
    """``{absolute path: (size, mtime_ns)}`` of every termiHub entry in ``roots``.

    Only entries directly inside a root whose name passes
    :func:`is_termihub_entry` are walked, so the rest of the profile (other
    apps' data) is never read. A directory is listed with :data:`DIR_STAMP`, so a
    new, empty ``com.termihub.app`` folder counts as a change too. Read-only:
    nothing is created, changed or deleted, and symlinks are not followed.
    """
    files: dict[str, tuple[int, int]] = {}
    for root in roots:
        try:
            entries = list(os.scandir(root))
        except OSError:
            continue
        for entry in entries:
            if is_termihub_entry(entry.name):
                _record_entry(entry, files)
    return files


def _record_entry(entry: os.DirEntry, files: dict[str, tuple[int, int]]) -> None:
    """Add ``entry`` (and, for a directory, everything below it) to ``files``."""
    try:
        if entry.is_dir(follow_symlinks=False):
            files[entry.path] = DIR_STAMP
            for child in os.scandir(entry.path):
                _record_entry(child, files)
        else:
            stat = entry.stat(follow_symlinks=False)
            files[entry.path] = (stat.st_size, stat.st_mtime_ns)
    except OSError:
        return


def split_unavoidable(
    paths: Sequence[str], home: Optional[str], system: Optional[str] = None
) -> tuple[list[str], list[str]]:
    """Split changed profile ``paths`` into (violations, unavoidable).

    A path is unavoidable if it is, or lies below, one of the
    :data:`UNAVOIDABLE_PROFILE_PATHS` of ``system`` under ``home``.
    """
    allowed = UNAVOIDABLE_PROFILE_PATHS.get(system or platform.system(), ())
    bases = [Path(home, rel) for rel in allowed] if home else []
    violations: list[str] = []
    unavoidable: list[str] = []
    for path in paths:
        candidate = Path(path)
        if any(candidate == base or base in candidate.parents for base in bases):
            unavoidable.append(path)
        else:
            violations.append(path)
    return violations, unavoidable
