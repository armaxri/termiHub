"""Pure helpers for the guided-manual suites that need real hosts or hardware (#919).

The guided-manual tests in ``tests/system/tests/test_real_hardware.py`` and the
``test_guided_*.py`` suites run only with an operator (``--manual`` + a TTY), so
their app-driving parts never run in CI. Everything they decide *before* the
app is touched lives here instead, as plain functions the machinery suite
(``tests/test_guided_helpers.py``) exercises on every PR:

- **Real-host specs.** The operator names a real remote host (a Windows notebook,
  a Raspberry Pi) through an environment variable such as
  ``TERMIHUB_REAL_AGENT_HOST=user@host:22``; :func:`parse_host_spec` turns it
  into a :class:`HostSpec` and rejects malformed values with a message that says
  what to fix.
- **Other termiHub instances.** The operator usually runs an installed termiHub
  next to the test instance (the maintainer runs Claude inside one). A step that
  would quit "termiHub" by name — AppleScript ``quit app "termiHub"``, a Dock
  Quit, a logout — would hit that installed app too. The harness never sends
  such a quit itself; :func:`other_termihub_pids` lets a test detect the other
  instance and skip the by-name step instead of risking it. It only *reads* the
  process list, by verified PID; it never signals anything.
"""

from __future__ import annotations

import os
import re
from dataclasses import dataclass
from typing import Callable, Iterable, Optional

#: A real remote host to deploy the agent to and open sessions on (any OS/arch).
REAL_AGENT_HOST_ENV = "TERMIHUB_REAL_AGENT_HOST"
#: How the harness authenticates to ``TERMIHUB_REAL_AGENT_HOST``: ``password``
#: (the default; the operator answers the prompt) or ``key`` (#7377).
REAL_AGENT_AUTH_ENV = "TERMIHUB_REAL_AGENT_AUTH"
#: The private key file for ``TERMIHUB_REAL_AGENT_HOST`` (``~/.ssh/id_ed25519``).
#: Setting it alone selects key auth; the app reads the file in place (#7377).
REAL_AGENT_KEY_ENV = "TERMIHUB_REAL_AGENT_KEY"
#: A real Windows host running the agent, with Docker Desktop (Linux containers).
WINDOWS_AGENT_HOST_ENV = "TERMIHUB_WINDOWS_AGENT_HOST"
#: A physical serial device path (``/dev/ttyUSB0``, ``/dev/cu.usbserial-…``, ``COM3``).
SERIAL_DEVICE_ENV = "TERMIHUB_SERIAL_DEVICE"
#: A physical serial device path on the agent host of ``TERMIHUB_REAL_AGENT_HOST``
#: (``/dev/ttyUSB0`` on a Raspberry Pi, ``COM3`` on a Windows notebook).
AGENT_SERIAL_DEVICE_ENV = "TERMIHUB_AGENT_SERIAL_DEVICE"
#: Set (``1``/``true``/``yes``/``on``) when the ``TERMIHUB_SERIAL_DEVICE``
#: adapter is looped DTR→DSR and RTS→CTS (#6770): the line-control test then
#: reads DSR and CTS back and asserts the DTR / RTS levels itself.
SERIAL_LOOPBACK_LINES_ENV = "TERMIHUB_SERIAL_LOOPBACK_LINES"
#: A real Windows RDP host (``user@host[:port]``; a domain user is ``DOMAIN\\user``).
RDP_HOST_ENV = "TERMIHUB_RDP_HOST"

_HOST_SPEC = re.compile(
    r"^(?P<user>[^@\s]+)@(?:\[(?P<v6>[0-9A-Fa-f:.]+)\]|(?P<host>[^:\s\[\]@]+))"
    r"(?::(?P<port>\d+))?$"
)


@dataclass(frozen=True)
class HostSpec:
    """A ``user@host[:port]`` target named by the operator."""

    user: str
    host: str
    port: int = 22

    def __str__(self) -> str:
        host = f"[{self.host}]" if ":" in self.host else self.host
        return f"{self.user}@{host}:{self.port}"


def parse_host_spec(spec: str, *, default_port: int = 22) -> HostSpec:
    """Parse ``user@host``, ``user@host:port`` or ``user@[v6addr]:port``.

    Raises ``ValueError`` naming the expected shape when ``spec`` does not match
    or the port is outside 1..65535, so a typo in the operator's environment
    fails with a fix-it message instead of a confusing connect error.
    """
    match = _HOST_SPEC.match(spec.strip())
    if not match:
        raise ValueError(
            f"expected user@host[:port] (IPv6 as user@[addr]:port), got {spec!r}"
        )
    port = int(match.group("port")) if match.group("port") else default_port
    if not 1 <= port <= 65535:
        raise ValueError(f"port must be 1..65535, got {port} in {spec!r}")
    host = match.group("v6") or match.group("host")
    return HostSpec(user=match.group("user"), host=host, port=port)


def host_from_env(
    var: str, *, environ: Optional[dict] = None, default_port: int = 22
) -> Optional[HostSpec]:
    """The :class:`HostSpec` named by ``var``, or ``None`` when it is unset/blank."""
    value = (os.environ if environ is None else environ).get(var, "").strip()
    return parse_host_spec(value, default_port=default_port) if value else None


#: The default keys ``TERMIHUB_REAL_AGENT_AUTH=key`` tries, in ``ssh``'s order,
#: when ``TERMIHUB_REAL_AGENT_KEY`` is unset.
DEFAULT_AGENT_KEY_NAMES = ("id_ed25519", "id_ecdsa", "id_rsa")


@dataclass(frozen=True)
class AgentAuth:
    """How a guided test saves its real-host agent: ``password`` or ``key``."""

    method: str = "password"
    key_path: Optional[str] = None

    def __str__(self) -> str:
        return f"key {self.key_path}" if self.method == "key" else "password"


def agent_auth_from_env(
    *,
    environ: Optional[dict] = None,
    home: Optional[str] = None,
    exists: Callable[[str], bool] = os.path.isfile,
) -> AgentAuth:
    """The auth for ``TERMIHUB_REAL_AGENT_HOST`` named by the environment (#7377).

    - Neither variable set: password auth, the operator answers the prompt.
    - ``TERMIHUB_REAL_AGENT_KEY=<path>``: key auth with that file (``~`` expands).
    - ``TERMIHUB_REAL_AGENT_AUTH=key`` without a key path: key auth with the
      first of ``~/.ssh/id_ed25519``, ``id_ecdsa``, ``id_rsa`` that exists.
    - ``TERMIHUB_REAL_AGENT_AUTH=password``: password auth, even with a key set.

    Raises ``ValueError`` with a fix-it message for an unknown method, a key
    file that does not exist, or ``key`` with no key to find, so a typo fails
    before the app is launched rather than as a confusing connect error. Only
    checks the file exists; the app reads it in place. ``home`` and ``exists``
    are injectable so the rules are unit-tested without a real ``~/.ssh``.
    """
    env = os.environ if environ is None else environ
    method = env.get(REAL_AGENT_AUTH_ENV, "").strip().lower()
    key = env.get(REAL_AGENT_KEY_ENV, "").strip()
    if method not in ("", "password", "key"):
        raise ValueError(
            f"{REAL_AGENT_AUTH_ENV} must be 'password' or 'key', got "
            f"{env.get(REAL_AGENT_AUTH_ENV)!r}"
        )
    if method == "password" or (not method and not key):
        return AgentAuth("password")
    base = home if home is not None else os.path.expanduser("~")
    if key:
        path = key
        if key.startswith(("~/", "~\\")):
            path = os.path.join(base, key[2:])
        if not exists(path):
            raise ValueError(f"{REAL_AGENT_KEY_ENV} names no file: {path!r}")
        return AgentAuth("key", path)
    for name in DEFAULT_AGENT_KEY_NAMES:
        path = os.path.join(base, ".ssh", name)
        if exists(path):
            return AgentAuth("key", path)
    raise ValueError(
        f"{REAL_AGENT_AUTH_ENV}=key found no default key in {os.path.join(base, '.ssh')} "
        f"({', '.join(DEFAULT_AGENT_KEY_NAMES)}); set {REAL_AGENT_KEY_ENV}=<path>"
    )


def missing_env_reason(var: str, example: str, purpose: str) -> str:
    """The skip reason for a guided test whose real host/device is not named."""
    return f"set {var}={example} to run this guided test ({purpose})"


def serial_loopback_lines(*, environ: Optional[dict] = None) -> bool:
    """Whether ``TERMIHUB_SERIAL_LOOPBACK_LINES`` says the adapter is looped."""
    value = (os.environ if environ is None else environ).get(SERIAL_LOOPBACK_LINES_ENV, "")
    return value.strip().lower() in ("1", "true", "yes", "on")


def serial_input_lines_problem(
    inputs: Optional[dict], *, dtr: bool, rts: bool
) -> Optional[str]:
    """Why the input lines read on a looped adapter do not match DTR / RTS.

    On an adapter wired DTR→DSR and RTS→CTS, DSR reads the DTR level and CTS
    the RTS level (#6770). ``inputs`` is what the bridge's
    ``read_serial_input_lines`` returned. ``None`` when they match.
    """
    if not isinstance(inputs, dict):
        return f"no input lines were read (got {inputs!r}); is this a direct serial session?"
    wrong = [
        f"{name.upper()} is {'on' if inputs.get(name) else 'off'}, "
        f"expected {'on' if want else 'off'} (it follows {source})"
        for name, want, source in (("dsr", dtr, "DTR"), ("cts", rts, "RTS"))
        if inputs.get(name) is not want
    ]
    return "; ".join(wrong) or None


# ── Other termiHub instances (never quit by name) ────────────────────────────
_AGENT_SUFFIXES = ("-agent", "_agent", "-plugin-runner", "-rdp-sidecar")


def is_termihub_app_name(name: str) -> bool:
    """Whether a process name is the termiHub desktop app (not its agent/helpers)."""
    base = os.path.basename(name or "").lower()
    if base.endswith(".exe"):
        base = base[: -len(".exe")]
    if not base.startswith("termihub"):
        return False
    return not any(base.endswith(suffix) for suffix in _AGENT_SUFFIXES)


def other_termihub_pids(
    processes: Iterable[tuple[int, str]], own_pids: Iterable[int]
) -> list[int]:
    """PIDs of termiHub app processes that are *not* the test instance.

    ``processes`` is ``(pid, name)`` pairs (as ``psutil.process_iter`` yields);
    ``own_pids`` is the test instance's PID plus its children. Pure, so the
    matching rules are unit-tested without a process table.
    """
    own = set(own_pids)
    return sorted(
        pid for pid, name in processes if pid not in own and is_termihub_app_name(name)
    )


def running_other_termihub_pids(own_pids: Iterable[int]) -> list[int]:
    """Read the live process table and return the other termiHub app PIDs."""
    import psutil

    rows: list[tuple[int, str]] = []
    for proc in psutil.process_iter(["pid", "name"]):
        info = proc.info
        rows.append((int(info.get("pid") or 0), str(info.get("name") or "")))
    return other_termihub_pids(rows, own_pids)


# ── MT-RUST-01/02: ignored Rust live smokes walked by an operator (#5415) ───
#: The ignored core test MT-RUST-01 runs (``#[ignore = "…; manual: MT-RUST-01"]``).
PODMAN_MACHINE_SMOKE_TEST = (
    "backends::docker::tests::connect_to_runtime_reaches_macos_podman_machine"
)
#: The ignored core test MT-RUST-02 runs (``#[ignore = "…; manual: MT-RUST-02"]``).
SERIAL_USB_IDENTITY_TEST = "session::serial_reconnect::tests::list_serial_ports_with_usb_identity"


def _ignored_core_test_command(feature: str, test: str) -> list[str]:
    """``cargo test`` running exactly one ignored ``termihub-core`` lib test."""
    return [
        "cargo",
        "test",
        "-p",
        "termihub-core",
        "--features",
        feature,
        "--lib",
        "--",
        "--ignored",
        "--exact",
        "--nocapture",
        test,
    ]


def podman_machine_smoke_command() -> list[str]:
    """The cargo invocation docs/testing/rust.md gives for MT-RUST-01, run from the repo root."""
    return _ignored_core_test_command("docker", PODMAN_MACHINE_SMOKE_TEST)


def serial_usb_identity_command() -> list[str]:
    """The cargo invocation docs/testing/rust.md gives for MT-RUST-02, run from the repo root.

    The test only enumerates the serial ports and reads their USB identity; it
    never opens a port.
    """
    return _ignored_core_test_command("serial", SERIAL_USB_IDENTITY_TEST)


_ONE_PASSED = re.compile(r"test result: ok\. 1 passed\b")


def running_podman_machines(list_json: str) -> list[str]:
    """Names of the running machines in ``podman machine list --format json`` output.

    Podman prints a JSON array of objects with ``Name`` and ``Running``; blank
    output (no machine at all) or a non-array is treated as "none running".
    Raises ``ValueError`` on output that is not JSON, so a changed Podman CLI
    fails loudly instead of reading as "no machine".
    """
    import json

    text = (list_json or "").strip()
    if not text:
        return []
    try:
        rows = json.loads(text)
    except json.JSONDecodeError as err:
        raise ValueError(f"`podman machine list --format json` printed no JSON: {err}") from err
    if not isinstance(rows, list):
        return []
    return [
        str(row.get("Name", ""))
        for row in rows
        if isinstance(row, dict) and row.get("Running") is True
    ]


def podman_machine_smoke_problem(output: str) -> Optional[str]:
    """Why MT-RUST-01's cargo output is not a pass, or ``None`` when it is.

    A pass runs exactly the one test (``test result: ok. 1 passed`` — a renamed
    test would filter to ``0 passed``) and prints the machine's ``-api.sock``
    socket, which shows the run reached the Podman machine rather than some
    other socket.
    """
    if not _ONE_PASSED.search(output):
        return "cargo did not report `test result: ok. 1 passed`"
    if not re.search(r"resolved socket \S*-api\.sock", output):
        return "the output does not name the Podman machine's `-api.sock` socket"
    return None


#: A port line of ``list_serial_ports_with_usb_identity`` that carries an identity:
#: ``/dev/cu.usbserial-1: USB 0403:6001 (serial A1)``.
_USB_IDENTITY_LINE = re.compile(r"^(?P<port>\S+): USB [0-9A-Fa-f]+:[0-9A-Fa-f]+\b", re.MULTILINE)


def serial_ports_with_usb_identity(output: str) -> list[str]:
    """The ports MT-RUST-02's output lists with a USB identity."""
    return [m.group("port") for m in _USB_IDENTITY_LINE.finditer(output)]


def serial_usb_identity_problem(output: str) -> Optional[str]:
    """Why MT-RUST-02's cargo output is not a pass, or ``None`` when it is.

    A pass runs exactly the one test and lists at least one port with its USB
    identity (a ``no USB identity`` line alone means the reader missed the
    plugged-in adapter).
    """
    if not _ONE_PASSED.search(output):
        return "cargo did not report `test result: ok. 1 passed`"
    if not serial_ports_with_usb_identity(output):
        return "no serial port was listed with a USB identity (only `no USB identity`)"
    return None
