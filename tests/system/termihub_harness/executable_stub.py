"""A throwaway "agent binary" the setup's binary check accepts (#6880).

Agent setup refuses a local binary that is not an executable for the host
(``app/src-tauri/src/terminal/agent_setup_target.rs::check_local_binary``, #6659):
an ELF of the host's architecture on a Linux host, a PE image of the host's
machine type on a Windows host. A macOS host is not checked.

A test that only needs the upload to run (MT-AGENT-29 cancels it half-way)
writes a valid header for the host followed by random, incompressible padding.
The headers mirror the ``elf()`` / ``pe()`` builders of that module's tests:
just enough for the check, never meant to run.
"""

from __future__ import annotations

import os
import platform
import sys
from pathlib import Path

#: ELF ``e_machine`` per ``uname -m`` / ``platform.machine()`` spelling.
ELF_MACHINES: dict[str, int] = {
    "x86_64": 0x3E,
    "amd64": 0x3E,
    "aarch64": 0xB7,
    "arm64": 0xB7,
}

#: PE/COFF machine type per ``%PROCESSOR_ARCHITECTURE%`` / ``uname -m`` spelling.
PE_MACHINES: dict[str, int] = {
    "x86_64": 0x8664,
    "amd64": 0x8664,
    "aarch64": 0xAA64,
    "arm64": 0xAA64,
}

#: Where the ``PE\0\0`` signature sits (the ``MZ`` stub's ``e_lfanew``).
PE_SIGNATURE_OFFSET = 0x80


def _lookup(table: dict[str, int], machine: str, kind: str) -> int:
    try:
        return table[machine.strip().lower()]
    except KeyError:
        raise ValueError(f"no {kind} machine type known for {machine!r}") from None


def elf_header(machine: str) -> bytes:
    """A 64-bit little-endian ELF header (executable) for ``machine``."""
    h = bytearray(64)
    h[0:4] = b"\x7fELF"
    h[4] = 2  # ELFCLASS64
    h[5] = 1  # ELFDATA2LSB
    h[6] = 1  # EV_CURRENT
    h[16:18] = (2).to_bytes(2, "little")  # ET_EXEC
    h[18:20] = _lookup(ELF_MACHINES, machine, "ELF").to_bytes(2, "little")
    h[20:24] = (1).to_bytes(4, "little")  # e_version
    return bytes(h)


def pe_header(machine: str) -> bytes:
    """A minimal ``MZ`` stub + ``PE\\0\\0`` signature for ``machine``."""
    h = bytearray(0x100)
    h[0:2] = b"MZ"
    h[0x3C:0x40] = PE_SIGNATURE_OFFSET.to_bytes(4, "little")
    h[PE_SIGNATURE_OFFSET : PE_SIGNATURE_OFFSET + 4] = b"PE\0\0"
    machine_at = PE_SIGNATURE_OFFSET + 4
    h[machine_at : machine_at + 2] = _lookup(PE_MACHINES, machine, "PE").to_bytes(2, "little")
    return bytes(h)


def executable_header(*, windows: bool, machine: str) -> bytes:
    """The header a host of this OS family and ``machine`` accepts."""
    return pe_header(machine) if windows else elf_header(machine)


def write_executable_stub(
    path: Path,
    size: int,
    *,
    windows: bool,
    machine: str,
    chunk_bytes: int = 1024 * 1024,
) -> None:
    """Write ``size`` bytes to ``path``: a host header, then random padding.

    The padding is random so a compressing transport cannot shrink the upload.
    """
    header = executable_header(windows=windows, machine=machine)
    if size < len(header):
        raise ValueError(f"size {size} is smaller than the {len(header)}-byte header")
    chunk = os.urandom(chunk_bytes)
    with path.open("wb") as fh:
        fh.write(header)
        remaining = size - len(header)
        while remaining > 0:
            n = min(remaining, len(chunk))
            fh.write(chunk[:n])
            remaining -= n


def write_host_executable_stub(path: Path, size: int) -> None:
    """:func:`write_executable_stub` for the machine the suite runs on.

    The SSH host the system tests set up agents on runs on this machine: the
    password container on Linux (same architecture as the runner), the native
    sshd on macOS and Windows.
    """
    write_executable_stub(
        path, size, windows=sys.platform == "win32", machine=platform.machine()
    )
