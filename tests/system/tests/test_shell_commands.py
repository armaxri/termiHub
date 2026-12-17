"""Unit tests for the cross-platform shell-command builder (#886).

Machinery group (no app): ``ShellCommands`` is a pure string builder, so both the
POSIX and the PowerShell branches are asserted here on any host (no build, no
Windows needed). The **POSIX** output is pinned to the exact commands the suites
used before #886, so a Linux/macOS run is provably unchanged; the **PowerShell**
output is asserted for shape and is exercised for real on Windows CI (#804).
"""

from __future__ import annotations

import os
import shutil
import subprocess

import pytest

from termihub_harness.shell import ShellCommands, is_absolute_path

POSIX = ShellCommands(windows=False)
WINDOWS = ShellCommands(windows=True)

# The exact multi-line body the editor suite authors (real newlines in Python).
EDITOR_BODY = "line one\nline two\nline three\n"


# ── POSIX: byte-for-byte the pre-#886 commands ──────────────────────────────────
def test_posix_write_text_uses_printf_with_escaped_newlines():
    assert POSIX.write_text("f.ts", EDITOR_BODY) == (
        "printf 'line one\\nline two\\nline three\\n' > \"$HOME/f.ts\""
    )


def test_posix_write_empty_and_bytes():
    assert POSIX.write_empty("f.ts") == "printf '' > \"$HOME/f.ts\""
    assert POSIX.write_bytes("f.bin", b"\xff\xfe\x00\x01") == (
        "printf '\\xff\\xfe\\x00\\x01' > \"$HOME/f.bin\""
    )


def test_posix_touch_mkdir_remove():
    assert POSIX.touch("a.txt") == 'touch "$HOME/a.txt"'
    assert POSIX.touch("dir/inner.txt") == 'touch "$HOME/dir/inner.txt"'
    assert POSIX.mkdir("dir") == 'mkdir -p "$HOME/dir"'
    assert POSIX.remove("a.txt") == 'rm -f "$HOME/a.txt"'
    assert POSIX.remove_tree("dir") == 'rm -rf "$HOME/dir"'


def test_posix_remove_glob_matches_legacy_quoting():
    # The editor cleanup quoted $HOME separately so the glob stays unquoted.
    assert POSIX.remove_glob("e2e_ed_*") == 'rm -f "$HOME"/e2e_ed_*'


# ── Windows: PowerShell equivalents ─────────────────────────────────────────────
def test_windows_write_text_uses_writealltext_with_backtick_newlines():
    assert WINDOWS.write_text("f.ts", EDITOR_BODY) == (
        '[System.IO.File]::WriteAllText("$HOME\\f.ts", "line one`nline two`nline three`n")'
    )


def test_windows_write_empty_and_bytes():
    assert WINDOWS.write_empty("f.ts") == '[System.IO.File]::WriteAllText("$HOME\\f.ts", "")'
    assert WINDOWS.write_bytes("f.bin", b"\xff\xfe\x00\x01") == (
        '[System.IO.File]::WriteAllBytes("$HOME\\f.bin", [byte[]](0xff,0xfe,0x00,0x01))'
    )


def test_windows_paths_convert_separators_and_use_powershell_cmdlets():
    assert WINDOWS.touch("dir/inner.txt") == (
        'New-Item -ItemType File -Force -Path "$HOME\\dir\\inner.txt" | Out-Null'
    )
    assert WINDOWS.mkdir("dir") == (
        'New-Item -ItemType Directory -Force -Path "$HOME\\dir" | Out-Null'
    )
    assert WINDOWS.remove("a.txt") == (
        'Remove-Item -Force -ErrorAction SilentlyContinue "$HOME\\a.txt"'
    )
    assert WINDOWS.remove_tree("dir") == (
        'Remove-Item -Recurse -Force -ErrorAction SilentlyContinue "$HOME\\dir"'
    )
    assert WINDOWS.remove_glob("e2e_ed_*") == (
        'Remove-Item -Force -ErrorAction SilentlyContinue "$HOME\\e2e_ed_*"'
    )


def test_windows_text_escaping_protects_powershell_metacharacters():
    # ``$``, ``"`` and backtick must be backtick-escaped inside the double-quoted
    # PowerShell string so they are written literally, not interpolated.
    assert WINDOWS.write_text("x", 'a$b"c`d') == (
        '[System.IO.File]::WriteAllText("$HOME\\x", "a`$b`"c``d")'
    )


def test_for_host_selects_branch_by_platform(monkeypatch):
    import termihub_harness.shell as shell_mod

    monkeypatch.setattr(shell_mod.sys, "platform", "win32")
    assert ShellCommands.for_host().write_empty("f") == WINDOWS.write_empty("f")
    monkeypatch.setattr(shell_mod.sys, "platform", "darwin")
    assert ShellCommands.for_host().write_empty("f") == POSIX.write_empty("f")


# ── directory / cwd builders (#902) ─────────────────────────────────────────────
def test_posix_pwd_and_dir_helpers():
    assert POSIX.home_pwd_marker("OK") == '[ "$(pwd)" = "$HOME" ] && echo \'O\'\'K\''
    assert POSIX.starting_dir() == "/tmp"
    assert POSIX.starting_dir_pwd_marker("OK") == (
        '{ [ "$(pwd)" = /tmp ] || [ "$(pwd)" = /private/tmp ]; } && echo \'O\'\'K\''
    )
    assert POSIX.home_start_values() == ["~", "${env:HOME}"]
    assert POSIX.scratch_dirs() == [("/tmp", "tmp"), ("/etc", "etc")]


def test_windows_pwd_and_dir_helpers():
    assert WINDOWS.home_pwd_marker("OK") == (
        'if ((Get-Location).Path -eq $HOME) { ("O" + "K") }'
    )
    assert WINDOWS.starting_dir() == "C:\\Windows"
    assert WINDOWS.starting_dir_pwd_marker("OK") == (
        'if ((Get-Location).Path -eq "C:\\Windows") { ("O" + "K") }'
    )
    assert WINDOWS.home_start_values() == ["~", "${env:USERPROFILE}"]
    assert WINDOWS.scratch_dirs() == [("$env:TEMP", "Temp"), ("$env:WINDIR", "Windows")]


# ── output markers (#6912) ──────────────────────────────────────────────────────
def test_echo_marker_never_spells_the_marker_in_the_command():
    assert POSIX.echo_marker("EDIT_DIR_OK") == "echo 'EDIT_''DIR_OK'"
    assert WINDOWS.echo_marker("EDIT_DIR_OK") == '("EDIT_" + "DIR_OK")'
    for builder in (POSIX, WINDOWS):
        for marker in ("OK", "NEW_TAB_HOME_OK", "basics-echo-marker"):
            assert marker not in builder.echo_marker(marker)
            assert marker not in builder.home_pwd_marker(marker)
            assert marker not in builder.starting_dir_pwd_marker(marker)


def test_echo_marker_rejects_markers_it_cannot_split_safely():
    for bad in ("", "X", "it's", 'a"b', "a$b", "a`b"):
        for builder in (POSIX, WINDOWS):
            with pytest.raises(ValueError):
                builder.echo_marker(bad)


def test_portable_echo_marker_joins_an_empty_quote_in_both_dialects():
    assert ShellCommands.portable_echo_marker("tunnel-echo") == "echo tunne''l-echo"
    for marker in ("OK", "sys-tunnel-echo-1a2b3c4d"):
        assert marker not in ShellCommands.portable_echo_marker(marker)
    for bad in ("", "X", "a b", "a'b", "a$b", "a;b", "a(b"):
        with pytest.raises(ValueError):
            ShellCommands.portable_echo_marker(bad)


def test_then_echo_marker_sequences_the_marker_after_the_command():
    loop = "for i in $(seq 1 3); do echo x; done"
    assert POSIX.then_echo_marker(loop, "lines-done") == f"{loop}; echo 'lines''-done'"
    ps = "1..3 | ForEach-Object { 'x' }"
    assert WINDOWS.then_echo_marker(ps, "lines-done") == f'{ps}; ("lines" + "-done")'
    for builder, command in ((POSIX, loop), (WINDOWS, ps)):
        assert "lines-done" not in builder.then_echo_marker(command, "lines-done")


@pytest.mark.skipif(shutil.which("bash") is None, reason="needs a POSIX bash")
def test_then_echo_marker_prints_the_marker_only_after_the_last_line(tmp_path):
    # #6353: MT-UI-51 waited on the first run of x's and graded the scrollbar
    # while its loop was still printing. The marker it waits on now is the last
    # thing the shell prints, after every line of the loop.
    loop = "for i in $(seq 1 120); do printf 'x%.0s' $(seq 1 40); echo; done"
    command = POSIX.then_echo_marker(loop, "long-lines-done")
    env = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "HOME": str(tmp_path)}
    out = subprocess.run(
        ["bash", "--noprofile", "--norc", "-c", command],
        env=env,
        capture_output=True,
        text=True,
        check=True,
        timeout=60,
    ).stdout.splitlines()
    assert out[-1] == "long-lines-done"
    assert out[:-1] == ["x" * 40] * 120


def test_cmd_echo_marker_carets_the_marker_apart():
    assert ShellCommands.cmd_echo_marker("WIN_CMD_MARKER") == "echo WIN_CMD^_MARKER"
    for marker in ("OK", "WIN_CMD_MARKER"):
        assert marker not in ShellCommands.cmd_echo_marker(marker)
    for bad in ("", "X", "a^b", "a&b", "a%b", "a b", 'a"b'):
        with pytest.raises(ValueError):
            ShellCommands.cmd_echo_marker(bad)


def test_scratch_dirs_are_two_distinct_directories():
    for builder in (POSIX, WINDOWS):
        dirs = builder.scratch_dirs()
        assert len(dirs) == 2
        assert dirs[0][0] != dirs[1][0] and dirs[0][1] != dirs[1][1]


def test_is_absolute_path_accepts_posix_windows_and_unc():
    assert is_absolute_path("/tmp")
    assert is_absolute_path("/Users/arne")
    assert is_absolute_path("C:\\Windows")
    assert is_absolute_path("C:/Windows")
    assert is_absolute_path("\\\\server\\share")
    assert not is_absolute_path("relative/path")
    assert not is_absolute_path("tmp")
    assert not is_absolute_path("")
