"""Unit tests for the agent-setup throwaway binary (#6880).

The cancel-setup grade (MT-AGENT-29) uploads a stub "agent binary". Setup
refuses a local binary that is not an executable for the host
(``agent_setup_target.rs::check_local_binary``), so the stub must carry a
header the backend's readers (``remote_exec.rs``: ``elf_arch_of`` and
``detect_pe_machine``) accept. These tests read the stub the way those readers
do. They need no app.
"""

from __future__ import annotations

import pytest

from termihub_harness.executable_stub import (
    elf_header,
    executable_header,
    pe_header,
    write_executable_stub,
)

#: ``check_local_binary`` reads this many leading bytes.
HEADER_BYTES = 4096


def elf_machine(header: bytes) -> int | None:
    """``elf_arch_of``'s reading of the ``e_machine`` field (``None``: not ELF)."""
    if header[0:4] != b"\x7fELF" or len(header) < 20:
        return None
    order = "little" if header[5] == 1 else "big"
    return int.from_bytes(header[18:20], order)


def pe_machine(header: bytes) -> int | None:
    """``detect_pe_machine``'s reading of the COFF machine (``None``: not PE)."""
    if header[0:2] != b"MZ" or len(header) < 0x40:
        return None
    lfanew = int.from_bytes(header[0x3C:0x40], "little")
    if header[lfanew : lfanew + 4] != b"PE\0\0":
        return None
    return int.from_bytes(header[lfanew + 4 : lfanew + 6], "little")


@pytest.mark.parametrize(
    ("machine", "expected"),
    [("x86_64", 0x3E), ("amd64", 0x3E), ("aarch64", 0xB7), ("arm64", 0xB7)],
)
def test_elf_header_names_the_host_machine(machine, expected):
    header = elf_header(machine)
    assert elf_machine(header) == expected
    assert header[4] == 2  # 64-bit
    assert pe_machine(header) is None


@pytest.mark.parametrize(
    ("machine", "expected"),
    [("AMD64", 0x8664), ("x86_64", 0x8664), ("ARM64", 0xAA64), ("aarch64", 0xAA64)],
)
def test_pe_header_names_the_host_machine(machine, expected):
    header = pe_header(machine)
    assert pe_machine(header) == expected
    assert elf_machine(header) is None


def test_executable_header_picks_the_os_family():
    assert pe_machine(executable_header(windows=True, machine="AMD64")) == 0x8664
    assert elf_machine(executable_header(windows=False, machine="x86_64")) == 0x3E


@pytest.mark.parametrize("windows", [True, False])
def test_unknown_machine_is_refused(windows):
    with pytest.raises(ValueError, match="riscv64"):
        executable_header(windows=windows, machine="riscv64")


@pytest.mark.parametrize("windows", [True, False])
def test_stub_has_the_size_and_a_readable_header(tmp_path, windows):
    path = tmp_path / "termihub-agent"
    size = 3 * 1024 + 17  # not a multiple of the chunk: the tail is cut exactly
    write_executable_stub(path, size, windows=windows, machine="x86_64", chunk_bytes=1024)
    data = path.read_bytes()
    assert len(data) == size
    head = data[:HEADER_BYTES]
    if windows:
        assert pe_machine(head) == 0x8664
    else:
        assert elf_machine(head) == 0x3E


def test_stub_padding_is_random(tmp_path):
    path = tmp_path / "termihub-agent"
    write_executable_stub(path, 64 * 1024, windows=False, machine="x86_64")
    padding = path.read_bytes()[len(elf_header("x86_64")) :]
    # Incompressible padding: not one repeated byte (a zero-filled file
    # would let a compressing transport finish the upload before Cancel).
    assert len(set(padding)) > 200


def test_stub_smaller_than_its_header_is_refused(tmp_path):
    with pytest.raises(ValueError, match="smaller than"):
        write_executable_stub(tmp_path / "x", 10, windows=True, machine="AMD64")
