"""The cargo-test mode of the stress-repeat driver (#7520).

``termihub_harness.stress_repeat`` repeats pytest system tests by default.
Some rare flakes live in Rust integration tests instead, for example the macOS
plugin sandbox probe of #6122
(``crates/core/tests/plugin_runner_sandbox.rs::escape_attempts_fail_and_positive_controls_work``).
For those the driver builds the test binary ONCE (``cargo test --no-run``) and
then runs that binary N times, each repeat a fresh process, with no retries.

This module holds the cargo-specific parts:

* :func:`build_command` / :func:`build_test_binary`: the one build, and the
  path of the test executable cargo reports (``--message-format=json``);
* :func:`repeat_command`: one repeat's command line (the binary plus the
  libtest filter);
* :func:`parse_libtest_output`: folds a repeat's libtest output into the same
  per-test report the pytest plugin writes (``{"tests": {nodeid: {...}}}``),
  so the counting, the summary table, the merged JSON and the failure bundles
  are the same for both modes.

Node ids are ``<package>::<test target>::<test name>``.
"""

from __future__ import annotations

import json
import re
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Dict, Iterable, List, Optional, Sequence

#: The repository root (``tests/system/termihub_harness`` is three levels down).
REPO_ROOT = Path(__file__).resolve().parents[3]

#: Allowed characters of a package, test target or feature name.
_NAME = re.compile(r"^[A-Za-z0-9_][A-Za-z0-9_.-]*$")

#: libtest's result line: ``test name ... ok`` / ``FAILED`` / ``ignored``.
_RESULT = re.compile(r"test (\S+) \.\.\. (ok|FAILED|ignored)\b", re.MULTILINE)

#: The heading of one failed test's captured output.
_SECTION = re.compile(r"^---- (\S+) std(?:out|err) ----$", re.MULTILINE)

#: A panic line: ``thread 'x' panicked at file:line:col:`` (message on the next
#: line, Rust 1.73+) or ``... panicked at 'message', file:line:col`` (older).
#: Newer toolchains print the OS thread id after the name,
#: ``thread 'x' (35526) panicked at ...``; without the optional group every
#: such failure read "no panic message" (#6122, stress run 49192848356).
_PANIC = re.compile(r"thread '[^']*'(?: \(\d+\))? panicked at (.*)$", re.MULTILINE)


@dataclass
class CargoTarget:
    """One Rust integration test target to repeat."""

    package: str
    test_target: str
    features: str = ""
    #: The built test executable; set by :func:`build_test_binary`.
    binary: Optional[Path] = None
    #: Where the binary runs: the package's folder, as ``cargo test`` does.
    cwd: Optional[Path] = None

    def validate(self) -> None:
        for what, value in (
            ("package", self.package),
            ("test target", self.test_target),
        ):
            if not _NAME.match(value or ""):
                raise ValueError(f"invalid {what}: {value!r}")
        for feature in self.feature_list():
            if not _NAME.match(feature.split("/")[-1]):
                raise ValueError(f"invalid feature: {feature!r}")

    def feature_list(self) -> List[str]:
        return [f for f in re.split(r"[,\s]+", self.features or "") if f]

    def node_prefix(self) -> str:
        return f"{self.package}::{self.test_target}"

    def display(self, filters: Sequence[str]) -> List[str]:
        """The equivalent ``cargo test`` command, for the summary."""
        cmd = ["cargo", "test", "-p", self.package, "--test", self.test_target]
        if self.feature_list():
            cmd += ["--features", ",".join(self.feature_list())]
        return cmd + ["--", *filters]


def build_command(target: CargoTarget) -> List[str]:
    """The one build: compile the test binary, report its path as JSON."""
    cmd = [
        "cargo",
        "test",
        "-p",
        target.package,
        "--test",
        target.test_target,
        "--no-run",
        "--message-format=json-render-diagnostics",
    ]
    if target.feature_list():
        cmd += ["--features", ",".join(target.feature_list())]
    return cmd


def find_test_executable(
    messages: Iterable[str], test_target: str
) -> Optional[Dict[str, Any]]:
    """The ``compiler-artifact`` message of the test target's executable."""
    found = None
    for line in messages:
        line = line.strip()
        if not line.startswith("{"):
            continue
        try:
            msg = json.loads(line)
        except ValueError:
            continue
        if msg.get("reason") != "compiler-artifact" or not msg.get("executable"):
            continue
        target = msg.get("target", {})
        if target.get("name") == test_target and "test" in target.get("kind", []):
            found = msg
    return found


def build_test_binary(
    target: CargoTarget,
    runner: Optional[Callable[[List[str], Path], subprocess.CompletedProcess]] = None,
) -> CargoTarget:
    """Build the test binary once; fill in ``binary`` and ``cwd``.

    Raises ``RuntimeError`` when the build fails or reports no executable.
    """
    target.validate()
    cmd = build_command(target)
    print(f"[stress] building once: {' '.join(cmd)}", flush=True)
    run = runner or _run_build
    proc = run(cmd, REPO_ROOT)
    if proc.returncode != 0:
        raise RuntimeError(f"the build failed (exit {proc.returncode})")
    msg = find_test_executable(str(proc.stdout or "").splitlines(), target.test_target)
    if msg is None:
        raise RuntimeError(
            f"cargo built no test executable named {target.test_target!r} "
            f"in package {target.package!r}"
        )
    target.binary = Path(msg["executable"])
    manifest = msg.get("manifest_path")
    target.cwd = Path(manifest).parent if manifest else REPO_ROOT
    print(f"[stress] test binary: {target.binary}", flush=True)
    return target


def _run_build(cmd: List[str], cwd: Path) -> subprocess.CompletedProcess:
    # stdout carries the JSON messages; stderr (progress, diagnostics) goes to
    # the job log as it comes.
    return subprocess.run(cmd, cwd=str(cwd), stdout=subprocess.PIPE, text=True)


def repeat_command(target: CargoTarget, filters: Sequence[str]) -> List[str]:
    """One repeat: the built binary, the libtest filter, nothing retried."""
    if target.binary is None:
        raise ValueError("the test binary is not built yet")
    return [str(target.binary), *filters]


def parse_libtest_output(text: str, node_prefix: str) -> Dict[str, Any]:
    """Fold a repeat's libtest output into the pytest plugin's report shape."""
    tests: Dict[str, Dict[str, Any]] = {}
    for match in _RESULT.finditer(text):
        name, word = match.group(1), match.group(2)
        outcome = {"ok": "passed", "FAILED": "failed", "ignored": "skipped"}[word]
        tests[f"{node_prefix}::{name}"] = {
            "outcome": outcome,
            "message": "",
            "retyped": False,
        }
    # A failed test's result line can be lost in interleaved output; the
    # closing "failures:" list still names it.
    tail = text.rsplit("\nfailures:\n", 1)
    if len(tail) == 2 and "test result:" in tail[1]:
        for line in tail[1].splitlines():
            name = line.strip()
            if line.startswith("    ") and name and " " not in name:
                tests.setdefault(
                    f"{node_prefix}::{name}",
                    {"outcome": "failed", "message": "", "retyped": False},
                )["outcome"] = "failed"
    for name, message in failure_messages(text).items():
        entry = tests.get(f"{node_prefix}::{name}")
        if entry is not None and entry["outcome"] == "failed":
            entry["message"] = message
    for entry in tests.values():
        if entry["outcome"] == "failed" and not entry["message"]:
            entry["message"] = "failed (no panic message in the output)"
    return {"tests": tests}


def failure_messages(text: str) -> Dict[str, str]:
    """The first panic line of every failed test's captured output."""
    messages: Dict[str, str] = {}
    sections = list(_SECTION.finditer(text))
    for i, section in enumerate(sections):
        end = sections[i + 1].start() if i + 1 < len(sections) else len(text)
        body = text[section.end() : end]
        panic = _PANIC.search(body)
        if panic is None:
            continue
        where = panic.group(1).strip()
        rest = body[panic.end() :].lstrip("\n").splitlines()
        detail = rest[0].strip() if rest and where.endswith(":") else ""
        message = f"panicked at {where} {detail}".strip()
        messages.setdefault(section.group(1), message[:300])
    return messages
