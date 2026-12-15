"""Unit tests for the real-host agent walk's pure checks (#6270).

``test_real_hardware.py`` only runs with an operator and a real host, so the
decisions it makes from the agent shell's output are tested here, on every PR.
"""

from __future__ import annotations

from pathlib import Path

import pytest

from termihub_harness.real_host import (
    ELF_MACHINES,
    agent_version_problem,
    canonical_arch,
    elf_arch_problem,
    elf_machine,
    expected_agent_asset,
    is_windows_agent,
    monitoring_chip_problems,
    monitoring_stats_problems,
    output_between,
    parse_agent_version,
    static_link_problem,
    workspace_agent_version,
)

REPO_ROOT = Path(__file__).resolve().parents[3]


def _elf_header(machine: int, *, little_endian: bool = True) -> str:
    """``od -An -tx1 -N20`` output for an ELF header with ``e_machine``."""
    data = [0x7F, 0x45, 0x4C, 0x46, 2, 1 if little_endian else 2, 1, 0] + [0] * 8
    data += [2, 0]  # e_type
    data += [machine & 0xFF, machine >> 8] if little_endian else [machine >> 8, machine & 0xFF]
    hexes = [f"{b:02x}" for b in data]
    return " " + " ".join(hexes[:16]) + "\n " + " ".join(hexes[16:]) + "\n"


class TestArch:
    @pytest.mark.parametrize(
        "raw, arch",
        [("aarch64", "aarch64"), ("arm64", "aarch64"), ("x86_64\n", "x86_64"),
         ("AMD64", "x86_64"), ("armv7l", "armv7"), ("mips", None), ("", None)],
    )
    def test_canonical_arch(self, raw, arch):
        assert canonical_arch(raw) == arch

    @pytest.mark.parametrize(
        "os_name, raw, asset",
        [("Linux", "aarch64", "linux-arm64"), ("Linux", "x86_64", "linux-x64"),
         ("Linux", "armv7l", "linux-armv7"), ("Darwin", "arm64", "macos-arm64"),
         ("Windows", "AMD64", "windows-x64"), ("MINGW64_NT-10.0", "ARM64", "windows-arm64"),
         ("Darwin", "armv7l", None), ("Linux", "riscv64", None)],
    )
    def test_expected_agent_asset_mirrors_the_app(self, os_name, raw, asset):
        assert expected_agent_asset(os_name, raw) == asset

    @pytest.mark.parametrize(
        "shells, windows",
        [(["/bin/bash", "/bin/sh"], False), (["powershell"], True),
         ([r"C:\Windows\System32\cmd.exe"], True), (["pwsh.exe", "bash"], True), ([], False)],
    )
    def test_is_windows_agent(self, shells, windows):
        assert is_windows_agent(shells) is windows


class TestElf:
    @pytest.mark.parametrize("arch", sorted(ELF_MACHINES))
    def test_machine_round_trips(self, arch):
        assert elf_machine(_elf_header(ELF_MACHINES[arch])) == ELF_MACHINES[arch]

    def test_big_endian_header(self):
        assert elf_machine(_elf_header(183, little_endian=False)) == 183

    def test_not_elf_raises(self):
        pe = " 4d 5a 90 00 03 00 00 00 04 00 00 00 ff ff 00 00\n b8 00 00 00\n"
        with pytest.raises(ValueError, match="not an ELF"):
            elf_machine(pe)

    def test_short_dump_raises(self):
        with pytest.raises(ValueError, match="20 header bytes"):
            elf_machine(" 7f 45 4c 46\n")

    def test_matching_arch_passes(self):
        assert elf_arch_problem("aarch64", _elf_header(183)) is None
        assert elf_arch_problem("armv7l", _elf_header(40)) is None

    def test_wrong_arch_is_named(self):
        problem = elf_arch_problem("aarch64", _elf_header(62))
        assert problem and "machine 62" in problem and "aarch64" in problem

    def test_unknown_host_arch_is_a_problem(self):
        assert "ships no agent" in elf_arch_problem("mips", _elf_header(8))

    def test_unreadable_binary_is_a_problem(self):
        assert "not a readable ELF" in elf_arch_problem("x86_64", "od: cannot open")


class TestStaticLink:
    def test_glibc_ldd_on_static_binary(self):
        assert static_link_problem("\tnot a dynamic executable") is None

    def test_static_pie(self):
        assert static_link_problem("\tstatically linked") is None
        assert static_link_problem("", "ELF 64-bit LSB pie executable, ARM aarch64, "
                                       "static-pie linked, stripped") is None

    def test_file_wrapped_across_rows(self):
        # `file` wraps at the terminal width, splitting the word across two rows.
        out = "ELF 64-bit LSB executable, ARM aarch64, version 1 (SYSV), stat\nically linked"
        assert static_link_problem("ldd: command not found", out) is None

    def test_dynamic_ldd_fails(self):
        ldd = "\tlinux-vdso.so.1 (0x0000)\n\tlibc.so.6 => /lib/aarch64-linux-gnu/libc.so.6"
        assert "dynamically linked" in static_link_problem(ldd)

    def test_dynamic_file_wins_over_ldd(self):
        out = "ELF 64-bit LSB pie executable, dynamically linked, interpreter /lib/ld-linux"
        assert "dynamically linked" in static_link_problem("statically linked", out)

    def test_no_verdict_is_a_problem(self):
        assert "neither ldd nor file" in static_link_problem(
            "sh: ldd: not found", "sh: file: not found"
        )


class TestVersion:
    @pytest.mark.parametrize(
        "out, version",
        [("termihub-agent 0.1.0", "0.1.0"),
         ("termihub-agent 0.1.0 (branch: develop)\n", "0.1.0"),
         ("termihub-agent 1.2.3-dev", "1.2.3-dev"),
         ("sh: termihub-agent: not found", None), ("", None)],
    )
    def test_parse(self, out, version):
        assert parse_agent_version(out) == version

    def test_matching_version_passes(self):
        assert agent_version_problem("termihub-agent 0.1.0", "0.1.0", "0.1.0") is None

    def test_old_binary_is_named(self):
        problem = agent_version_problem("termihub-agent 0.0.9", "0.1.0")
        assert problem and "0.0.9" in problem and "0.1.0" in problem

    def test_reported_version_must_agree(self):
        assert "reported version 0.0.9" in agent_version_problem(
            "termihub-agent 0.1.0", "0.1.0", "0.0.9"
        )

    def test_no_version_line(self):
        assert "no 'termihub-agent" in agent_version_problem("Permission denied", "0.1.0")

    def test_workspace_version_reads_the_agent_crate(self):
        version = workspace_agent_version(REPO_ROOT)
        assert parse_agent_version(f"termihub-agent {version}") == version

    def test_workspace_version_skips_dependency_versions(self, tmp_path):
        (tmp_path / "crates" / "agent").mkdir(parents=True)
        (tmp_path / "crates" / "agent" / "Cargo.toml").write_text(
            '[dependencies]\nversion = "9.9.9"\n[package]\nname = "a"\nversion = "1.2.3"\n'
        )
        assert workspace_agent_version(tmp_path) == "1.2.3"


class TestOutputBetween:
    def test_reads_between_whole_line_markers(self):
        text = (
            "pi@raspberrypi:~ $ echo RH_B; uname -m; echo RH_E\n"
            "RH_B\naarch64\nRH_E\npi@raspberrypi:~ $ "
        )
        assert output_between(text, "RH_B", "RH_E") == "aarch64"

    def test_none_until_end_marker_shows(self):
        assert output_between("$ echo RH_B; sleep 1\nRH_B\nfoo\n", "RH_B", "RH_E") is None
        assert output_between("$ echo RH_B\n", "RH_B", "RH_E") is None

    def test_last_begin_wins(self):
        text = "RH_B\nold\nRH_E\nRH_B\nnew\nmore\nRH_E\n"
        assert output_between(text, "RH_B", "RH_E") == "new\nmore"


class TestMonitoring:
    GOOD = {
        "cpuUsagePercent": 3.5,
        "memoryTotalKb": 3_900_000,
        "memoryAvailableKb": 2_000_000,
        "memoryUsedPercent": 48.7,
        "diskTotalKb": 30_000_000,
        "diskUsedKb": 9_000_000,
        "diskUsedPercent": 30.0,
    }

    def test_plausible_sample_passes(self):
        assert monitoring_stats_problems(self.GOOD) == []

    def test_missing_and_out_of_range(self):
        stats = dict(self.GOOD, cpuUsagePercent=140.0, diskTotalKb=0)
        del stats["memoryUsedPercent"]
        problems = monitoring_stats_problems(stats)
        assert any("cpuUsagePercent is 140.0" in p for p in problems)
        assert any("memoryUsedPercent is missing" in p for p in problems)
        assert any("diskTotalKb is 0.0" in p for p in problems)

    def test_unavailable_metric_counts_as_missing(self):
        stats = dict(self.GOOD, unavailableMetrics=["disk"])
        assert monitoring_stats_problems(stats) == ["disk is listed as unavailable"]

    def test_used_above_total(self):
        stats = dict(self.GOOD, diskUsedKb=40_000_000)
        assert any("diskUsedKb" in p for p in monitoring_stats_problems(stats))

    def test_bool_is_not_a_number(self):
        stats = dict(self.GOOD, cpuUsagePercent=True)
        assert "cpuUsagePercent is missing" in monitoring_stats_problems(stats)

    def test_chips(self):
        assert monitoring_chip_problems({"cpu": "CPU 3%", "mem": "Mem 49%", "disk": "Disk 30%"}) == []
        problems = monitoring_chip_problems({"cpu": "CPU —", "mem": "Mem 49%"})
        assert len(problems) == 2
        assert "CPU" in problems[0] and "Disk" in problems[1]
