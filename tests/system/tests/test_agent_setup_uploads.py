"""Unit tests for the agent setup's partial-upload lookup (#5449).

``test_remote_agent.py::test_cancel_setup_leaves_no_partial_upload`` asserts a
cancelled setup rolls its upload back. The upload's location depends on the
host: a fresh ``upload.XXXXXX`` dir in the agent's config dir on POSIX (#4287),
``termihub-agent-upload.exe`` in the profile on Windows. These tests run the
lookup scripts in a local ``sh`` against a scratch home, so they never touch
a real one.
"""

from __future__ import annotations

import os
import platform
import subprocess
from pathlib import Path

from termihub_harness import fixtures, native_ssh
from termihub_harness.native_ssh import (
    POSIX_SETUP_UPLOADS_SCRIPT,
    WINDOWS_SETUP_UPLOAD_NAME,
    WINDOWS_SETUP_UPLOADS_SCRIPT,
    NativeSshServerControl,
    NativeSshTarget,
    setup_upload_paths,
)

KEYED = NativeSshTarget(port=22400, username="u", password="p", state_dir="/s", key="/k")


def _scratch_env(home: Path, **extra: str) -> dict[str, str]:
    """A minimal env with a scratch ``HOME`` and no XDG dirs of the caller."""
    env = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "HOME": str(home)}
    env.update(extra)
    return env


def _run_sh(script: str, *args: str, env: dict[str, str], cwd: Path | None = None) -> str:
    result = subprocess.run(
        ["sh", "-c", script, "sh", *args],
        capture_output=True,
        text=True,
        env=env,
        cwd=cwd,
        check=True,
        timeout=30,
    )
    return result.stdout


def _seed_upload(config: Path, suffix: str, *, binary: bool) -> Path:
    upload = config / "termihub-agent" / "updates" / f"upload.{suffix}"
    upload.mkdir(parents=True)
    (upload / "setup.sh").write_text("true\n", encoding="utf-8")
    target = upload / "termihub-agent"
    if binary:
        target.write_bytes(b"partial")
    return target


def test_posix_script_lists_only_left_over_agent_uploads(tmp_path):
    config = tmp_path / "config"
    left = _seed_upload(config, "aaaaaa", binary=True)
    _seed_upload(config, "bbbbbb", binary=False)  # rolled back: the dir stays
    out = _run_sh(POSIX_SETUP_UPLOADS_SCRIPT, str(config), env=_scratch_env(tmp_path))
    assert setup_upload_paths(out) == {str(left)}


def test_posix_script_prints_nothing_without_uploads(tmp_path):
    out = _run_sh(POSIX_SETUP_UPLOADS_SCRIPT, str(tmp_path / "none"), env=_scratch_env(tmp_path))
    assert out == ""


def test_posix_script_follows_xdg_config_home_like_the_agent(tmp_path):
    xdg = tmp_path / "xdg"
    left = _seed_upload(xdg, "cccccc", binary=True)
    out = _run_sh(POSIX_SETUP_UPLOADS_SCRIPT, env=_scratch_env(tmp_path, XDG_CONFIG_HOME=str(xdg)))
    assert setup_upload_paths(out) == {str(left)}


def test_posix_script_falls_back_to_the_platform_config_dir(tmp_path):
    base = (
        tmp_path / "Library" / "Application Support"
        if platform.system() == "Darwin"
        else tmp_path / ".config"
    )
    left = _seed_upload(base, "dddddd", binary=True)
    out = _run_sh(POSIX_SETUP_UPLOADS_SCRIPT, env=_scratch_env(tmp_path))
    assert setup_upload_paths(out) == {str(left)}


def test_windows_script_finds_the_profile_upload(tmp_path):
    # Git Bash's `cygpath -m` turns the MSYS path into `C:/…`; a stub echoes it.
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    stub = bin_dir / "cygpath"
    stub.write_text('#!/bin/sh\nprintf "%s\\n" "$2"\n', encoding="utf-8")
    stub.chmod(0o755)
    profile = tmp_path / "profile"
    profile.mkdir()
    env = _scratch_env(tmp_path, PATH=f"{bin_dir}:{os.environ.get('PATH', '/usr/bin:/bin')}")

    assert _run_sh(WINDOWS_SETUP_UPLOADS_SCRIPT, env=env, cwd=profile) == ""
    (profile / WINDOWS_SETUP_UPLOAD_NAME).write_bytes(b"partial")
    out = _run_sh(WINDOWS_SETUP_UPLOADS_SCRIPT, env=env, cwd=profile)
    assert setup_upload_paths(out) == {f"{profile.resolve()}/{WINDOWS_SETUP_UPLOAD_NAME}"}


def test_setup_upload_paths_ignores_blank_lines():
    assert setup_upload_paths("\n/a/b\r\n\n /c \n") == {"/a/b", "/c"}


def test_native_twin_picks_the_script_per_host(monkeypatch):
    scripts = []

    def fake_run(self, script, *args, **_kw):
        scripts.append(script)
        return "/x/termihub-agent\n"

    monkeypatch.setattr(NativeSshServerControl, "_run", fake_run)
    assert NativeSshServerControl(KEYED, platform="darwin").agent_setup_uploads() == {
        "/x/termihub-agent"
    }
    NativeSshServerControl(KEYED, platform="win32").agent_setup_uploads()
    assert scripts == [POSIX_SETUP_UPLOADS_SCRIPT, WINDOWS_SETUP_UPLOADS_SCRIPT]


def test_docker_twin_scans_the_container_users_config(monkeypatch):
    monkeypatch.setattr(fixtures, "container_runtime", lambda: None)
    control = fixtures.SshServerControl()
    calls = []

    def fake_exec(argv, **_kw):
        calls.append(list(argv))
        return ""

    monkeypatch.setattr(control, "_exec", fake_exec)
    assert control.agent_setup_uploads() == set()
    assert calls == [
        [
            "sh",
            "-c",
            native_ssh.POSIX_SETUP_UPLOADS_SCRIPT,
            "sh",
            f"{fixtures.CONTAINER_SSH_HOME}/.config",
        ]
    ]
