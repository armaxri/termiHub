"""Pure checks for the real-host agent walk (#6270).

``test_real_hardware.py::test_real_host_agent_deploy_shell_and_persistent_reattach``
deploys the agent to a real host (a Raspberry Pi, a Linux box, a Windows
notebook) and then *asserts* what the #470/#473 checklists used to ask a person
to look at: the deployed binary's architecture, that it is statically linked,
its ``--version``, a file-browser round trip and the monitoring numbers.

The test types commands into the agent shell and reads the terminal; everything
it decides from that text lives here, as plain functions the machinery suite
(``tests/test_real_host_helpers.py``) exercises on every PR. The app-driving
half only runs with an operator and a real host, so these are the part of it
that CI keeps honest.
"""

from __future__ import annotations

import re
from pathlib import Path
from typing import Iterable, Mapping, Optional

#: Where the app installs the agent on a POSIX host when ``agentPath`` is unset
#: (``POSIX_DEFAULT_INSTALL_PATH`` in ``app/src-tauri/src/terminal/agent_install.rs``,
#: relative to the SSH login's home).
POSIX_DEFAULT_AGENT_PATH = "~/.local/bin/termihub-agent"

#: ELF ``e_machine`` of each architecture the app ships a Linux agent for
#: (``agent_asset_suffix`` in ``crates/core/src/agent_release_asset.rs``).
ELF_MACHINES = {"x86_64": 62, "aarch64": 183, "armv7": 40}

#: ``uname -m`` (and Windows ``PROCESSOR_ARCHITECTURE``) spellings, by canonical arch.
_ARCH_ALIASES = {
    "x86_64": "x86_64",
    "amd64": "x86_64",
    "aarch64": "aarch64",
    "arm64": "aarch64",
    "armv7l": "armv7",
    "armv7": "armv7",
    "armhf": "armv7",
    "arm": "armv7",
}

#: The release asset the app deploys for a (host OS, canonical arch) pair.
_ASSET_SUFFIX = {
    ("linux", "x86_64"): "linux-x64",
    ("linux", "aarch64"): "linux-arm64",
    ("linux", "armv7"): "linux-armv7",
    ("darwin", "x86_64"): "macos-x64",
    ("darwin", "aarch64"): "macos-arm64",
    ("windows", "x86_64"): "windows-x64",
    ("windows", "aarch64"): "windows-arm64",
}


def canonical_arch(raw: str) -> Optional[str]:
    """``x86_64`` / ``aarch64`` / ``armv7`` for a ``uname -m`` value, else ``None``."""
    return _ARCH_ALIASES.get((raw or "").strip().lower())


def expected_agent_asset(host_os: str, raw_arch: str) -> Optional[str]:
    """The agent release asset suffix the app deploys to this host, or ``None``.

    ``host_os`` is ``uname -s`` (``Linux``, ``Darwin``) or ``Windows``; a
    MinGW/MSYS ``uname -s`` counts as Windows, as it does in the app.
    """
    os_key = (host_os or "").strip().lower()
    if os_key.startswith(("windows", "mingw", "msys", "cygwin")):
        os_key = "windows"
    arch = canonical_arch(raw_arch)
    return _ASSET_SUFFIX.get((os_key, arch)) if arch else None


def is_windows_agent(shells: Iterable[str]) -> bool:
    """Whether an agent's reported shells are Windows shells (PowerShell / cmd.exe)."""
    for shell in shells:
        base = re.split(r"[\\/]", (shell or "").strip().lower())[-1]
        if base.endswith(".exe"):
            base = base[: -len(".exe")]
        if base in ("powershell", "pwsh", "cmd"):
            return True
    return False


def output_between(text: str, begin: str, end: str) -> Optional[str]:
    """The lines printed between the last ``begin`` line and the ``end`` line after it.

    The markers are matched as *whole lines*, so the typed command line (prompt
    plus ``echo <marker>``) never counts as one. Returns ``None`` until both
    markers are on screen, so a caller can poll it.
    """
    lines = [ln.rstrip() for ln in (text or "").splitlines()]
    starts = [i for i, ln in enumerate(lines) if ln.strip() == begin]
    if not starts:
        return None
    start = starts[-1]
    for j in range(start + 1, len(lines)):
        if lines[j].strip() == end:
            return "\n".join(lines[start + 1 : j]).strip("\n")
    return None


def _unwrapped(text: str) -> str:
    """``text`` with terminal line wraps undone, for keyword searches.

    A long ``file`` line wraps at the terminal width, which can split a word
    across two rows; joining the rows without a separator puts it back.
    """
    return "".join(ln.strip() for ln in (text or "").splitlines())


def elf_machine(hex_dump: str) -> int:
    """``e_machine`` from ``od -An -tx1 -N20 <file>`` output (the first 20 bytes).

    Raises ``ValueError`` when the bytes are not an ELF header, which is what a
    Windows PE, a Mach-O or a truncated upload looks like.
    """
    tokens = re.findall(r"\b[0-9a-fA-F]{2}\b", hex_dump or "")
    data = [int(t, 16) for t in tokens]
    if len(data) < 20:
        raise ValueError(f"expected 20 header bytes, got {len(data)}: {hex_dump!r}")
    if data[:4] != [0x7F, 0x45, 0x4C, 0x46]:
        raise ValueError(f"not an ELF file (magic {bytes(data[:4])!r})")
    lo, hi = data[18], data[19]
    # EI_DATA (byte 5): 1 = little endian, 2 = big endian.
    return (hi << 8 | lo) if data[5] == 1 else (lo << 8 | hi)


def elf_arch_problem(uname_m: str, hex_dump: str) -> Optional[str]:
    """Why the deployed ELF binary does not match the host's ``uname -m``, or ``None``."""
    arch = canonical_arch(uname_m)
    if arch is None:
        return f"`uname -m` printed {uname_m.strip()!r}, which the app ships no agent for"
    try:
        machine = elf_machine(hex_dump)
    except ValueError as err:
        return f"the deployed agent is not a readable ELF binary: {err}"
    expected = ELF_MACHINES[arch]
    if machine != expected:
        return (
            f"the deployed agent is built for ELF machine {machine}, but the host is "
            f"{arch} (machine {expected})"
        )
    return None


def static_link_problem(ldd_output: str, file_output: str = "") -> Optional[str]:
    """Why the deployed Linux agent is not shown statically linked, or ``None``.

    ``ldd`` on a static binary prints "not a dynamic executable" (glibc) or
    "statically linked" (a static PIE); ``file`` prints "statically linked" or
    "static-pie linked". Either is enough. A dynamic marker in either output
    (``=>`` library lines, "dynamically linked", an interpreter) wins over a
    static one, and two outputs that say neither are a problem too: a check that
    cannot tell must not pass.
    """
    ldd = _unwrapped(ldd_output).lower()
    file_ = _unwrapped(file_output).lower()
    if "dynamically linked" in file_ or "interpreter" in file_ or "=>" in ldd:
        return (
            f"the deployed agent is dynamically linked (ldd: {ldd_output.strip()!r}, "
            f"file: {file_output.strip()!r})"
        )
    static_markers = ("not a dynamic executable", "statically linked", "static-pie linked")
    if any(m in ldd for m in static_markers) or any(m in file_ for m in static_markers):
        return None
    return (
        "neither ldd nor file shows the deployed agent as statically linked "
        f"(ldd: {ldd_output.strip()!r}, file: {file_output.strip()!r})"
    )


_VERSION_LINE = re.compile(
    r"termihub-agent\s+(?P<version>\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?)(?:\s+\(branch:[^)]*\))?"
)


def parse_agent_version(output: str) -> Optional[str]:
    """The version in ``termihub-agent --version`` output, or ``None``.

    The binary prints ``termihub-agent <version>`` and, for a branch build,
    `` (branch: <name>)`` after it (``crates/agent/src/main.rs``).
    """
    match = _VERSION_LINE.search(" ".join((output or "").split()))
    return match.group("version") if match else None


def agent_version_problem(output: str, expected: str, reported: Optional[str] = None) -> Optional[str]:
    """Why the deployed binary's ``--version`` is not the build under test, or ``None``.

    ``expected`` is the agent crate's version in this checkout (the build the
    app bundles); ``reported`` is the ``agentVersion`` the connected agent sent
    in its capabilities, which must agree too.
    """
    version = parse_agent_version(output)
    if version is None:
        return f"`--version` printed no 'termihub-agent <version>' line: {output.strip()!r}"
    if version != expected:
        return f"the deployed agent is version {version}, the build under test is {expected}"
    if reported is not None and reported != version:
        return f"the connected agent reported version {reported}, the binary says {version}"
    return None


def workspace_agent_version(repo_root: Path) -> str:
    """The ``version`` of the agent crate (``crates/agent/Cargo.toml``) in ``repo_root``."""
    text = (repo_root / "crates" / "agent" / "Cargo.toml").read_text(encoding="utf-8")
    in_package = False
    for line in text.splitlines():
        stripped = line.strip()
        if stripped.startswith("["):
            in_package = stripped == "[package]"
            continue
        match = re.match(r'version\s*=\s*"([^"]+)"', stripped)
        if in_package and match:
            return match.group(1)
    raise ValueError(f"no [package] version in {repo_root / 'crates' / 'agent' / 'Cargo.toml'}")


def _number(stats: Mapping[str, object], key: str) -> Optional[float]:
    value = stats.get(key)
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return float(value)


def monitoring_stats_problems(stats: Mapping[str, object]) -> list[str]:
    """What is missing or implausible in a monitoring sample (``SystemStats``).

    CPU, memory and disk must be present with percentages in 0..100 and
    non-zero totals. A metric the sample lists in ``unavailableMetrics`` counts
    as missing: a real host's ``/proc`` supplies all three.
    """
    problems: list[str] = []
    unavailable = stats.get("unavailableMetrics") or []
    if isinstance(unavailable, list):
        for metric in ("cpu", "memory", "disk"):
            if metric in unavailable:
                problems.append(f"{metric} is listed as unavailable")
    for key in ("cpuUsagePercent", "memoryUsedPercent", "diskUsedPercent"):
        value = _number(stats, key)
        if value is None:
            problems.append(f"{key} is missing")
        elif not 0.0 <= value <= 100.0:
            problems.append(f"{key} is {value}, outside 0..100")
    for key in ("memoryTotalKb", "diskTotalKb"):
        value = _number(stats, key)
        if value is None:
            problems.append(f"{key} is missing")
        elif value <= 0:
            problems.append(f"{key} is {value}, not a real total")
    total, available = _number(stats, "memoryTotalKb"), _number(stats, "memoryAvailableKb")
    if total and available is not None and not 0 <= available <= total:
        problems.append(f"memoryAvailableKb {available} is outside 0..memoryTotalKb {total}")
    total, used = _number(stats, "diskTotalKb"), _number(stats, "diskUsedKb")
    if total and used is not None and not 0 <= used <= total:
        problems.append(f"diskUsedKb {used} is outside 0..diskTotalKb {total}")
    return problems


_CHIP = re.compile(r"^\s*(?P<label>[A-Za-z]+)\s+(?P<value>\d+(?:\.\d+)?)\s*%\s*$")


def monitoring_chip_problems(chips: Mapping[str, str]) -> list[str]:
    """What is wrong with the status-bar chips (``CPU 12%``, ``Mem 40%``, ``Disk 55%``)."""
    problems: list[str] = []
    for key, label in (("cpu", "CPU"), ("mem", "Mem"), ("disk", "Disk")):
        text = (chips.get(key) or "").strip()
        match = _CHIP.match(text)
        if not match or match.group("label") != label:
            problems.append(f"the {label} chip reads {text!r}, not '{label} <n>%'")
            continue
        value = float(match.group("value"))
        if not 0.0 <= value <= 100.0:
            problems.append(f"the {label} chip reads {value}%, outside 0..100")
    return problems
