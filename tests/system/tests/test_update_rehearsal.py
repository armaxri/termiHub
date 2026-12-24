"""The in-app update, rehearsed end to end on a loopback feed (#6275).

Run only by ``.github/workflows/update-rehearsal.yml`` (deselected without
``--update-rehearsal``). ``scripts/internal/update-rehearsal.sh`` prepares
everything before pytest starts:

* a **throw-away** updater key (never the real one, never a secret);
* two test builds of the app, ``N`` and ``N+1``, both trusting that key and
  checking ``http://127.0.0.1:<port>/latest.json`` (a ``--config`` fragment,
  merged into these test builds only);
* the feed: ``N+1`` signed with the key, its ``latest.json`` written by the real
  ``updater-manifest.mjs``, and ``latest-tampered.json`` whose signature belongs
  to another bundle;
* ``N`` installed as ``TERMIHUB_TEST_APP_BINARY``: the Linux AppImage, the
  executable of the ad hoc signed macOS ``.app`` in a scratch folder (#6285), or
  the ``termihub.exe`` N's MSI installed per machine under Program Files (#6298).

This suite serves that feed on the fixed port and the GitHub release that
announces ``N+1`` through ``TERMIHUB_TEST_HTTP_BASE``, then drives the real UI:
Settings > Updates > Check for updates > Download and install > Restart to update.

1. The tampered manifest is refused: the in-place failure notice says the
   signature was refused (its ``data-kind``, never its wording), no restart and
   no second download offered, the installed bundle byte-for-byte unchanged and
   the app still on ``N``.
2. After a restart (the refusal holds for the rest of that session, #6898), the
   signed manifest installs in place: the app restarts itself on ``N+1``
   from the same path, with the same profile. On macOS the updater swaps the
   whole ``.app`` (the path the harness launched now holds N+1's executable,
   the bundle's Info.plist says N+1 and nothing quarantined it). On Windows the
   app starts N+1's MSI and exits, and the Windows Installer starts the app
   again. It does not pass the environment on: the test build carries its
   ``TERMIHUB_*`` variables as ``--termihub-env=`` arguments (a test-bridge-only
   seam, #6298), and the harness finds the restarted app by them.
"""

from __future__ import annotations

import hashlib
import json
import os
import plistlib
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler
from pathlib import Path

import pytest

from termihub_harness import LocalThreadingHTTPServer, SettingsUi, SystemTest

pytestmark = [pytest.mark.update_rehearsal, pytest.mark.integration]

STABLE_PATH = "/api.github.com/repos/armaxri/termiHub/releases/latest"
GOOD_MANIFEST = "latest.json"
TAMPERED_MANIFEST = "latest-tampered.json"
#: The ``AppUpdateErrorKind`` of a refused signature
#: (``app/src/components/UpdateNotification/appUpdateError.ts``), read from the
#: ``data-kind`` of Settings > Updates' ``update-install-error`` notice.
REFUSED_SIGNATURE = "signature"
#: Downloading and verifying a debug AppImage on a busy runner.
DOWNLOAD_TIMEOUT = 180.0
#: The restart replaces the file, then the AppImage runtime unpacks the new one;
#: on Windows a passive msiexec upgrade runs in between.
RESTART_TIMEOUT = 180.0
_ENV = (
    "TERMIHUB_UPDATE_REHEARSAL_FEED",
    "TERMIHUB_UPDATE_REHEARSAL_PORT",
    "TERMIHUB_UPDATE_REHEARSAL_FROM",
    "TERMIHUB_UPDATE_REHEARSAL_TO",
    "TERMIHUB_UPDATE_REHEARSAL_ASSET",
    "TERMIHUB_UPDATE_REHEARSAL_EXPECTED_SHA256",
)


def _rehearsal() -> dict[str, str]:
    """The prepared rehearsal; a missing piece fails (never skips) the run."""
    missing = [name for name in _ENV if not os.environ.get(name)]
    if missing:
        pytest.fail(
            "the update rehearsal is not prepared (run scripts/internal/update-rehearsal.sh "
            f"stage): {', '.join(missing)} unset",
            pytrace=False,
        )
    return {name: os.environ[name] for name in _ENV}


def _sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def app_bundle_of(binary: Path) -> Path | None:
    """The ``.app`` that holds ``binary`` (``X.app/Contents/MacOS/bin``), else ``None``."""
    parents = binary.parents
    if len(parents) >= 3 and parents[0].name == "MacOS" and parents[1].name == "Contents":
        if parents[2].suffix == ".app":
            return parents[2]
    return None


def bundle_version(app: Path) -> str:
    """``CFBundleShortVersionString`` of the ``.app`` at ``app``."""
    with open(app / "Contents" / "Info.plist", "rb") as handle:
        return str(plistlib.load(handle)["CFBundleShortVersionString"])


def quarantined(app: Path) -> bool:
    """Whether the ``.app`` at ``app`` carries ``com.apple.quarantine`` (macOS)."""
    probe = subprocess.run(
        ["xattr", "-p", "com.apple.quarantine", str(app)],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        check=False,
    )
    return probe.returncode == 0


class _Feed:
    """The loopback release feed: the GitHub release, latest.json and the bundle."""

    def __init__(self, cfg: dict[str, str]) -> None:
        self.dir = Path(cfg["TERMIHUB_UPDATE_REHEARSAL_FEED"])
        self.to = cfg["TERMIHUB_UPDATE_REHEARSAL_TO"]
        self.asset = cfg["TERMIHUB_UPDATE_REHEARSAL_ASSET"]
        #: Which manifest ``/latest.json`` serves right now.
        self.manifest = TAMPERED_MANIFEST
        self.paths: list[str] = []
        release = {
            "tag_name": f"v{self.to}",
            "prerelease": False,
            "body": "Update rehearsal (#6275)",
            "html_url": f"https://github.com/armaxri/termiHub/releases/tag/v{self.to}",
        }
        feed = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self) -> None:  # noqa: N802 - http.server API
                feed.paths.append(self.path)
                body, kind = feed.answer(self.path, release)
                self.send_response(200 if body is not None else 404)
                body = body if body is not None else b'{"message": "Not Found"}'
                self.send_header("Content-Type", kind)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *args) -> None:
                pass

        port = int(cfg["TERMIHUB_UPDATE_REHEARSAL_PORT"])
        # The builds have this port compiled into their updater endpoint.
        self._server = LocalThreadingHTTPServer(("127.0.0.1", port), Handler)
        self.base = f"http://127.0.0.1:{port}"
        threading.Thread(target=self._server.serve_forever, daemon=True).start()

    def answer(self, path: str, release: dict) -> tuple[bytes | None, str]:
        """The body and content type for ``path``, or ``(None, …)`` for a 404."""
        if path == STABLE_PATH:
            return json.dumps(release).encode(), "application/json"
        if path == "/latest.json":
            return (self.dir / self.manifest).read_bytes(), "application/json"
        if path == f"/download/v{self.to}/{self.asset}":
            return (self.dir / self.asset).read_bytes(), "application/octet-stream"
        return None, "application/json"

    def close(self) -> None:
        self._server.shutdown()
        self._server.server_close()


class TestInAppUpdateRehearsal(SettingsUi, SystemTest):
    feed: _Feed
    cfg: dict[str, str]

    @classmethod
    def extra_app_env(cls, request: pytest.FixtureRequest) -> dict[str, str]:
        cls.cfg = _rehearsal()
        cls.feed = _Feed(cls.cfg)
        request.addfinalizer(cls.feed.close)
        env = {"TERMIHUB_TEST_HTTP_BASE": cls.feed.base}
        if sys.platform.startswith("linux"):
            # CI runners have no FUSE: the AppImage runtime unpacks itself and
            # still sets APPIMAGE, which is the file the update replaces.
            env["APPIMAGE_EXTRACT_AND_RUN"] = "1"
        return env

    # ── helpers ──────────────────────────────────────────────────────────────
    def _current_version(self) -> str:
        self.open_settings_category("updates")
        self.wait(lambda: self.driver.exists("update-current-version"), what="the version row")
        self.wait(
            lambda: self.driver.get_text("update-current-version").strip() not in ("", "—"),
            what="the running version",
        )
        return self.driver.get_text("update-current-version").strip()

    def _check_now_offers_the_update(self) -> None:
        to = f"v{self.cfg['TERMIHUB_UPDATE_REHEARSAL_TO']}"
        self.open_settings_category("updates")
        self.wait(lambda: self.driver.exists("update-check-now"), what="the Check for updates button")
        self.driver.click("update-check-now")
        self.wait(
            lambda: self.driver.exists("update-latest-version")
            and self.driver.get_text("update-latest-version").strip() == to,
            timeout=30,
            what=f"the check to offer {to}",
        )
        self.wait(
            lambda: self.driver.exists("update-install-download"),
            what="'Download and install' (this install must update in place)",
        )

    def _install_failure_kind(self) -> str | None:
        """The ``AppUpdateErrorKind`` of the in-place install failure, else ``None``."""
        if not self.driver.exists("update-install-error"):
            return None
        return self.driver.get_attribute("update-install-error", "data-kind")

    def _toasts(self) -> str:
        return self.driver.get_text("toast-region") if self.driver.exists("toast-region") else ""

    # ── grades ───────────────────────────────────────────────────────────────
    def test_1_a_tampered_manifest_is_refused_and_nothing_is_installed(self):
        installed = self.app.binary
        before = _sha256(installed)
        start = f"v{self.cfg['TERMIHUB_UPDATE_REHEARSAL_FROM']}"
        assert self._current_version() == start

        self.feed.manifest = TAMPERED_MANIFEST
        self._check_now_offers_the_update()
        self.driver.click("update-install-download")
        # Bound to the failure's kind, not its wording (#7308): the notice
        # Settings keeps in place says *why* it failed, and only "signature"
        # is a refusal of the tampered file (a dropped download is "network").
        self.wait(
            lambda: self._install_failure_kind() is not None,
            timeout=DOWNLOAD_TIMEOUT,
            what="the refusal of the tampered manifest (update-install-error)",
        )
        kind = self._install_failure_kind()
        assert kind == REFUSED_SIGNATURE, (
            f"the tampered manifest failed as {kind!r}, not as a refused signature"
        )
        assert "/latest.json" in self.feed.paths, f"the app never read the feed: {self.feed.paths}"
        assert not self.driver.exists("update-install-restart"), "a tampered update was offered"
        # The refused file is never offered again for this version (#6898).
        assert not self.driver.exists("update-install-download"), (
            "'Download and install' is still offered for the refused version"
        )
        assert self.app.is_running(), "the app went away after refusing the update"
        assert _sha256(installed) == before, f"{installed} changed"
        assert self._current_version() == start

    def test_2_the_signed_update_installs_in_place_and_restarts(self):
        installed = self.app.binary
        to = self.cfg["TERMIHUB_UPDATE_REHEARSAL_TO"]
        profile_before = sorted(p.name for p in self.config_dir.iterdir())
        assert self.persisted_settings()["updates"]["autoCheck"] is False

        # Test 1 refused this very version, and the app then never offers
        # "Download and install" for it again in that session (#6898). A
        # restart is the user's way back to a fresh attempt, still on N.
        self.restart_app()
        assert self._current_version() == f"v{self.cfg['TERMIHUB_UPDATE_REHEARSAL_FROM']}"
        assert not self.driver.exists("update-install-error"), "the refusal outlived the restart"

        self.feed.manifest = GOOD_MANIFEST
        self._check_now_offers_the_update()
        self.driver.click("update-install-download")
        self.wait(
            lambda: self.driver.exists("update-install-restart"),
            timeout=DOWNLOAD_TIMEOUT,
            what=f"v{to} downloaded and verified ({self._toasts()!r})",
        )
        self.driver.click("update-install-restart")
        self.adopt_app_self_restart(timeout=RESTART_TIMEOUT)

        assert self._current_version() == f"v{to}"
        assert _sha256(installed) == self.cfg["TERMIHUB_UPDATE_REHEARSAL_EXPECTED_SHA256"], (
            f"{installed} was not replaced in place by the signed bundle"
        )
        app = app_bundle_of(installed)
        if app is not None:
            # The updater swapped the whole bundle at the launched path; the
            # restart came back from it without Gatekeeper ever being asked,
            # because the app's own download is never quarantined.
            assert bundle_version(app) == to, f"{app} still holds another version"
            assert not quarantined(app), f"{app} was quarantined by the update"
        # Same profile: the restart kept TERMIHUB_CONFIG_DIR and lost nothing.
        profile_after = {p.name for p in self.config_dir.iterdir()}
        assert set(profile_before) <= profile_after, (
            f"profile entries lost across the update: {set(profile_before) - profile_after}"
        )
        assert self.persisted_settings()["updates"]["autoCheck"] is False
