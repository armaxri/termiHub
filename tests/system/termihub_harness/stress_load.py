"""Background loads for the stress-repeat driver (#6361, #6364).

A load runs from :meth:`Load.start` to :meth:`Load.stop`, around all repeats of
``termihub_harness.stress_repeat``:

* ``none``: nothing.
* ``sftp-transfer``: uploads a large file over SFTP to the native sshd fixture
  (``TERMIHUB_NATIVE_SSHD_*``) again and again, with the platform's OpenSSH
  ``sftp`` client (Windows' own ``System32\\OpenSSH\\sftp.exe`` on Windows).
  Nightly 47037918720 lost a typed key while a transfer ran.
* ``cpu``: busy-loop processes on half the cores.

:meth:`Load.describe` says what the load did; a ``sftp-transfer`` that never
completed one upload reports ``effective: false``, so a run that was meant to
be loaded but was not cannot pass for one.
"""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, List, Optional

LOAD_PROFILES = ("none", "sftp-transfer", "cpu")


class Load:
    """A background load that runs from :meth:`start` to :meth:`stop`."""

    profile = "none"

    def start(self) -> None:
        """Start the load."""

    def stop(self) -> None:
        """Stop the load."""

    def describe(self) -> Dict[str, Any]:
        return {
            "profile": self.profile,
            "effective": True,
            "detail": "no background load",
        }


class CpuLoad(Load):
    """Busy-loop processes on half the cores (at least one)."""

    profile = "cpu"

    def __init__(self, processes: Optional[int] = None) -> None:
        self.count = processes or max(1, (os.cpu_count() or 2) // 2)
        self._procs: List[subprocess.Popen] = []

    def start(self) -> None:
        for _ in range(self.count):
            self._procs.append(
                subprocess.Popen(
                    [sys.executable, "-c", "while True: pass"],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                )
            )

    def stop(self) -> None:
        for proc in self._procs:
            _stop_process(proc)
        self._procs = []

    def describe(self) -> Dict[str, Any]:
        return {
            "profile": self.profile,
            "effective": True,
            "detail": f"{self.count} busy-loop process(es)",
        }


def sftp_client() -> Optional[str]:
    """The OpenSSH ``sftp`` client: Windows' own on Windows, else the PATH's."""
    if sys.platform == "win32":
        root = os.environ.get("SystemRoot", r"C:\Windows")
        native = Path(root) / "System32" / "OpenSSH" / "sftp.exe"
        if native.is_file():
            return str(native)
    return shutil.which("sftp")


@dataclass
class SftpTarget:
    """Where the SFTP load uploads to: the native sshd fixture."""

    host: str
    port: int
    user: str
    key: str
    #: The fixture's scratch home (``TERMIHUB_NATIVE_SSHD_HOME``), if any:
    #: the upload goes there, so a local run never writes into the real home.
    home: str = ""

    @property
    def remote_path(self) -> str:
        """Where the upload goes: the scratch home, else the login home."""
        home = self.home.rstrip("/\\")
        return f"{home}/{SFTP_REMOTE_NAME}" if home else SFTP_REMOTE_NAME

    @classmethod
    def from_env(cls, env: Optional[Dict[str, str]] = None) -> Optional["SftpTarget"]:
        env = dict(os.environ if env is None else env)
        port = env.get("TERMIHUB_NATIVE_SSHD_PORT", "").strip()
        user = env.get("TERMIHUB_NATIVE_SSHD_USER", "").strip()
        key = env.get("TERMIHUB_NATIVE_SSHD_KEY", "").strip()
        if not (port.isdigit() and user and key):
            return None
        home = env.get("TERMIHUB_NATIVE_SSHD_HOME", "").strip()
        return cls(host="127.0.0.1", port=int(port), user=user, key=key, home=home)


#: The remote name of the uploaded file (see :attr:`SftpTarget.remote_path`).
SFTP_REMOTE_NAME = "termihub-stress-load.bin"


def sftp_command(
    client: str, target: SftpTarget, workdir: Path, batch: str = "batch.txt"
) -> List[str]:
    """The ``sftp`` command for one batch upload; it reads ``batch.txt``.

    ``-F`` names an empty config and the known-hosts file is a scratch one, so
    nothing of the user's own ``~/.ssh`` is read or written.
    """
    return [
        client,
        "-F",
        str(workdir / "ssh_config"),
        "-b",
        batch,
        "-P",
        str(target.port),
        "-i",
        target.key,
        "-o",
        "BatchMode=yes",
        "-o",
        "IdentitiesOnly=yes",
        "-o",
        "StrictHostKeyChecking=no",
        "-o",
        f"UserKnownHostsFile={workdir / 'known_hosts'}",
        "-o",
        "LogLevel=ERROR",
        f"{target.user}@{target.host}",
    ]


class SftpTransferLoad(Load):
    """Upload a large file over SFTP to the native sshd, over and over."""

    profile = "sftp-transfer"

    def __init__(
        self,
        workdir: Path,
        size_mib: int = 256,
        target: Optional[SftpTarget] = None,
        client: Optional[str] = None,
    ) -> None:
        self.workdir = workdir
        self.size_mib = size_mib
        self.target = target if target is not None else SftpTarget.from_env()
        self.client = client if client is not None else sftp_client()
        self.uploads = 0
        self.errors = 0
        self.first_error = ""
        self._stop = threading.Event()
        self._thread: Optional[threading.Thread] = None
        self._proc: Optional[subprocess.Popen] = None
        self._lock = threading.Lock()

    def problem(self) -> Optional[str]:
        """Why the load cannot run, or ``None``."""
        if self.target is None:
            return "no native sshd fixture (TERMIHUB_NATIVE_SSHD_PORT/USER/KEY unset)"
        if not self.client:
            return "no OpenSSH sftp client found"
        return None

    def start(self) -> None:
        problem = self.problem()
        if problem:
            self.first_error = problem
            print(f"[stress] sftp-transfer load NOT running: {problem}", flush=True)
            return
        self.workdir.mkdir(parents=True, exist_ok=True)
        (self.workdir / "ssh_config").write_text("", encoding="utf-8")
        (self.workdir / "batch.txt").write_text(
            f"put load.bin {self.target.remote_path}\n", encoding="utf-8"
        )
        chunk = os.urandom(1024 * 1024)
        with open(self.workdir / "load.bin", "wb") as out:
            for _ in range(self.size_mib):
                out.write(chunk)
        self._thread = threading.Thread(
            target=self._loop, name="sftp-load", daemon=True
        )
        self._thread.start()

    def _loop(self) -> None:
        assert self.target is not None and self.client is not None
        cmd = sftp_command(self.client, self.target, self.workdir)
        while not self._stop.is_set():
            with self._lock:
                if self._stop.is_set():
                    return
                self._proc = subprocess.Popen(
                    cmd,
                    cwd=str(self.workdir),
                    stdin=subprocess.DEVNULL,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.STDOUT,
                )
            out, _ = self._proc.communicate()
            if self._stop.is_set():
                return
            if self._proc.returncode == 0:
                self.uploads += 1
            else:
                self.errors += 1
                if not self.first_error:
                    text = out.decode("utf-8", "replace").strip()
                    self.first_error = (
                        f"sftp exited {self._proc.returncode}: {text[-500:]}"
                    )
                    print(
                        f"[stress] sftp-transfer upload failed: {self.first_error}",
                        flush=True,
                    )
                # Do not spin on a host that refuses: back off a little.
                self._stop.wait(5.0)

    def stop(self) -> None:
        self._stop.set()
        with self._lock:
            if self._proc is not None:
                _stop_process(self._proc)
        if self._thread is not None:
            self._thread.join(timeout=30)
        self._remove_remote()
        try:
            (self.workdir / "load.bin").unlink()
        except OSError:
            pass

    def _remove_remote(self) -> None:
        """Delete the uploaded file again (best effort)."""
        if self.problem() or not (self.workdir / "batch.txt").exists():
            return
        assert self.target is not None and self.client is not None
        (self.workdir / "batch-rm.txt").write_text(
            f"-rm {self.target.remote_path}\n", encoding="utf-8"
        )
        try:
            subprocess.run(
                sftp_command(self.client, self.target, self.workdir, "batch-rm.txt"),
                cwd=str(self.workdir),
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=60,
                check=False,
            )
        except (OSError, subprocess.TimeoutExpired):
            pass

    def describe(self) -> Dict[str, Any]:
        detail = (
            f"{self.uploads} upload(s) of {self.size_mib} MiB to "
            f"{self.target.host}:{self.target.port} completed, {self.errors} failed"
            if self.target is not None
            else "not running"
        )
        if self.first_error:
            detail += f"; first error: {self.first_error}"
        # A load that never completed one upload did not load the run.
        return {
            "profile": self.profile,
            "effective": self.uploads > 0,
            "detail": detail,
        }


def make_load(profile: str, workdir: Path, size_mib: int) -> Load:
    if profile == "sftp-transfer":
        return SftpTransferLoad(workdir, size_mib=size_mib)
    if profile == "cpu":
        return CpuLoad()
    if profile == "none":
        return Load()
    raise ValueError(
        f"unknown load profile {profile!r} (expected one of {LOAD_PROFILES})"
    )


def _stop_process(proc: subprocess.Popen) -> None:
    if proc.poll() is not None:
        return
    proc.terminate()
    try:
        proc.wait(timeout=10)
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.wait(timeout=10)
