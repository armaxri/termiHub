"""Repeat system tests to reproduce a rare nightly flake (#6361, #6364).

**Why.** Some failures show up once in many nightlies: a Windows terminal that
loses a typed key (#6361), an SSH session into Git Bash that loses the first
key after a resize (#6364). The nightly runs each test once (plus two reruns
that hide an intermittent loss), so it cannot say how often such a test fails
or prove that a fix helped. This driver runs a selection many times against
one app build and counts every outcome. Nothing is retried: ``--reruns 0``
always, so every failure counts.

**How.** Each repeat is its own pytest session (``python -m pytest``), so every
repeat launches a fresh app, exactly as the nightly's class-scoped fixtures do,
and a crash or hang in one repeat cannot take the others down. The sessions
run under xdist (``-n 1`` by default) so the harness' hang guard arms. Each
session loads ``termihub_harness.stress_plugin`` (``-p``), which writes its
per-test outcomes, with exact node ids, to a JSON file.

Per repeat the driver keeps the failure bundles (``artifacts/``: screenshot,
terminal text, app log with the ``Sending input`` byte lines of #6365) of the
first ``--keep-failures`` failing repeats and deletes the rest, then rewrites
``stress-results.json`` (so a timed-out job still has its counts). A
background load (``--load``: ``none``, ``sftp-transfer``, ``cpu``; see
``termihub_harness.stress_load``) can run during all repeats.

The repeats share the Docker fixtures: each session runs with
``TERMIHUB_FIXTURES_NO_REAP=1`` (``termihub_harness.fixtures.NO_REAP_ENV``), so
its first bring-up does not remove what the CI job or an earlier repeat brought
up (#10031). Set it to ``0`` to keep the harness' pre-run reap.

Usage (from ``tests/system``)::

    uv run --frozen python -m termihub_harness.stress_repeat run \\
        --repeat 50 --out stress-out [--keep-failures 5] [--load none] \\
        [--workers 1] [--stop-at EPOCH] -- tests/test_x.py::TestX::test_y

    uv run --frozen python -m termihub_harness.stress_repeat summarize \\
        stress-out [more result dirs...] [--json merged.json] [--markdown out.md]

**Cargo mode (#7520).** ``--kind cargo --package P --test-target T
[--features F]`` repeats a Rust integration test instead: the driver builds
the test binary once (``cargo test --no-run``), then runs that binary N
times, each a fresh process, with the selection as the libtest filter (see
``termihub_harness.stress_cargo``). The counts, the summary, the merged JSON
and the kept failure bundles (``cargo-test.log``: the repeat's stdout and
stderr) have the same shape; node ids are ``<package>::<target>::<test>``::

    uv run --frozen python -m termihub_harness.stress_repeat run --kind cargo \\
        --package termihub-core --test-target plugin_runner_sandbox \\
        --features plugin --repeat 20 --out stress-out \\
        -- escape_attempts_fail_and_positive_controls_work

``run`` exits 0 when every repeat passed, 1 when any failed, crashed or hung,
2 on a usage error or when the selection ran no test, and 3 when the cargo
build failed. ``summarize`` merges
the results of several shards and writes the table (one row per test: passed,
failed, skipped, retyped, failure rate) to ``--markdown`` (for example
``$GITHUB_STEP_SUMMARY``) and the merged counts to ``--json``.
"""

from __future__ import annotations

import argparse
import json
import os
import shlex
import shutil
import subprocess
import sys
import tempfile
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence

from .stress_cargo import (
    CargoTarget,
    build_test_binary,
    parse_libtest_output,
    repeat_command,
)
from .fixtures import NO_REAP_ENV
from .stress_load import LOAD_PROFILES, Load, make_load
from .stress_plugin import REPORT_ENV

#: Overrides the failure-bundle root of a session (``artifacts.ARTIFACT_ROOT``).
ARTIFACT_ROOT_ENV = "TERMIHUB_ARTIFACT_ROOT"

#: The app log line of every ``send_input`` (#6365).
SEND_INPUT_MARK = "Sending input"

#: The results file in each output directory.
RESULTS_FILE = "stress-results.json"

#: The most repeats one run accepts; the workflow caps its input the same.
MAX_REPEAT = 200

SCHEMA = 1

TESTS_ROOT = Path(__file__).resolve().parents[1]


# ---------------------------------------------------------------------------
# Counting
# ---------------------------------------------------------------------------


@dataclass
class OutcomeTally:
    """How often one test passed, failed and skipped across the repeats."""

    passed: int = 0
    failed: int = 0
    skipped: int = 0
    #: Repeats in which the harness typed a lost line again (#6361).
    retyped: int = 0
    #: The first failures: ``{"iteration": n, "message": "..."}``.
    failures: List[Dict[str, Any]] = field(default_factory=list)

    def add(self, outcome: str, message: str, iteration: int, retyped: bool) -> None:
        if outcome == "failed":
            self.failed += 1
            if len(self.failures) < 20:
                self.failures.append({"iteration": iteration, "message": message})
        elif outcome == "skipped":
            self.skipped += 1
        else:
            self.passed += 1
        if retyped:
            self.retyped += 1

    def to_json(self) -> Dict[str, Any]:
        return {
            "passed": self.passed,
            "failed": self.failed,
            "skipped": self.skipped,
            "retyped": self.retyped,
            "failures": self.failures,
        }

    @classmethod
    def from_json(cls, data: Dict[str, Any]) -> "OutcomeTally":
        return cls(
            passed=int(data.get("passed", 0)),
            failed=int(data.get("failed", 0)),
            skipped=int(data.get("skipped", 0)),
            retyped=int(data.get("retyped", 0)),
            failures=list(data.get("failures", [])),
        )

    def merge(self, other: "OutcomeTally") -> None:
        self.passed += other.passed
        self.failed += other.failed
        self.skipped += other.skipped
        self.retyped += other.retyped
        self.failures = (self.failures + other.failures)[:20]


def classify_iteration(
    report: Optional[Dict[str, Any]], exit_code: Optional[int]
) -> str:
    """One word for a repeat: passed, failed, no-tests, crashed or hung.

    ``exit_code`` is ``None`` when the session was killed at its timeout.
    pytest exits 5 when it collected nothing.
    """
    if exit_code is None:
        return "hung"
    if report is None:
        return "no-tests" if exit_code == 5 else "crashed"
    tests = report.get("tests", {})
    if not tests:
        return "no-tests" if exit_code in (0, 5) else "crashed"
    if any(t.get("outcome") == "failed" for t in tests.values()):
        return "failed"
    if exit_code not in (0, 5):
        # Every test passed, yet the session failed: a guard at session end
        # (crash guard, JS error gate, a leaked app) or an internal error.
        return "failed"
    return "passed"


def send_input_lines(artifact_dir: Path, limit: int = 400) -> List[str]:
    """The ``Sending input`` lines of every app log in a repeat's bundles."""
    lines: List[str] = []
    if not artifact_dir.is_dir():
        return lines
    for log in sorted(artifact_dir.rglob("app.log")):
        try:
            text = log.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        hits = [line for line in text.splitlines() if SEND_INPUT_MARK in line]
        if hits:
            lines.append(f"== {log.relative_to(artifact_dir)}")
            lines.extend(hits)
        if len(lines) >= limit:
            break
    return lines[:limit]


# ---------------------------------------------------------------------------
# The run
# ---------------------------------------------------------------------------


def session_command(selection: Sequence[str], workers: int) -> List[str]:
    """One repeat's pytest session: no reruns, the outcome plugin loaded."""
    return [
        sys.executable,
        "-m",
        "pytest",
        "-p",
        "termihub_harness.stress_plugin",
        "-p",
        "no:cacheprovider",
        "--reruns",
        "0",
        "-n",
        str(workers),
        "--dist",
        "loadscope",
        "-r",
        "a",
        *selection,
    ]


@dataclass
class RunConfig:
    selection: List[str]
    repeat: int
    out: Path
    keep_failures: int = 5
    workers: int = 1
    load: str = "none"
    load_mib: int = 256
    stop_at: Optional[float] = None
    iteration_timeout: float = 1800.0
    label: str = ""
    #: Set for the cargo mode (#7520): the built test binary to repeat; then
    #: ``selection`` is the libtest filter.
    cargo: Optional[CargoTarget] = None

    @property
    def kind(self) -> str:
        return "cargo" if self.cargo is not None else "pytest"

    def display_selection(self) -> List[str]:
        """The selection as shown in the summary (the cargo command in cargo mode)."""
        if self.cargo is not None:
            return self.cargo.display(self.selection)
        return list(self.selection)


def run(config: RunConfig, runner: Any = None) -> int:
    """Run the repeats; return the exit code (see the module doc)."""
    runner = runner or _run_session
    config.out.mkdir(parents=True, exist_ok=True)
    tallies: Dict[str, OutcomeTally] = {}
    iterations: List[Dict[str, Any]] = []
    kept = 0
    load = make_load(config.load, config.out / "load", config.load_mib)
    started = time.time()
    stopped_early = False
    load.start()
    try:
        for n in range(1, config.repeat + 1):
            if config.stop_at is not None and iterations:
                average = (time.time() - started) / len(iterations)
                if time.time() + average > config.stop_at:
                    stopped_early = True
                    print(
                        f"[stress] stopping after {len(iterations)} repeat(s): the next one "
                        "would end after the time budget",
                        flush=True,
                    )
                    break
            record = _one_iteration(
                config, n, runner, tallies, keep=kept < config.keep_failures
            )
            kept += 1 if record["kept"] else 0
            iterations.append(record)
            _write_results(config, tallies, iterations, load, stopped_early)
            print(
                f"[stress] repeat {n}/{config.repeat}: {record['outcome']} "
                f"({record['seconds']:.0f} s)",
                flush=True,
            )
            if n == 1 and record["outcome"] == "no-tests":
                print(
                    "[stress] the selection ran no test; check the `tests` input",
                    flush=True,
                )
                return 2
    finally:
        load.stop()
        _write_results(config, tallies, iterations, load, stopped_early)
    bad = [r for r in iterations if r["outcome"] != "passed"]
    return 1 if bad else 0


def _run_session(
    cmd: List[str],
    env: Dict[str, str],
    log: Path,
    timeout: float,
    cwd: Optional[Path] = None,
) -> Optional[int]:
    with open(log, "w", encoding="utf-8", errors="replace") as out:
        proc = subprocess.Popen(
            cmd,
            cwd=str(cwd or TESTS_ROOT),
            env=env,
            stdout=out,
            stderr=subprocess.STDOUT,
        )
        try:
            return proc.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait(timeout=30)
            return None


def _one_iteration(
    config: RunConfig,
    n: int,
    runner: Any,
    tallies: Dict[str, OutcomeTally],
    keep: bool,
) -> Dict[str, Any]:
    folder = config.out / f"repeat-{n:03d}"
    if folder.exists():
        shutil.rmtree(folder)
    folder.mkdir(parents=True)
    report_path = folder / "outcomes.json"
    env = dict(os.environ)
    env[REPORT_ENV] = str(report_path)
    env[ARTIFACT_ROOT_ENV] = str(folder / "artifacts")
    begin = time.time()
    if config.cargo is not None:
        log = folder / "cargo-test.log"
        env.setdefault("RUST_BACKTRACE", "1")
        exit_code = runner(
            repeat_command(config.cargo, config.selection),
            env,
            log,
            config.iteration_timeout,
            cwd=config.cargo.cwd,
        )
        report = _cargo_report(log, config.cargo, report_path)
    else:
        # The repeats share the Docker fixtures (brought up once per shard by
        # the workflow, or by the first repeat): no session reaps them (#10031).
        env.setdefault(NO_REAP_ENV, "1")
        exit_code = runner(
            session_command(config.selection, config.workers),
            env,
            folder / "pytest.log",
            config.iteration_timeout,
        )
        report = _read_json(report_path)
    seconds = time.time() - begin
    outcome = classify_iteration(report, exit_code)
    for nodeid, entry in (report or {}).get("tests", {}).items():
        tallies.setdefault(nodeid, OutcomeTally()).add(
            entry.get("outcome", "passed"),
            entry.get("message", ""),
            n,
            bool(entry.get("retyped")),
        )
    kept = outcome not in ("passed", "no-tests") and keep
    if kept:
        lines = send_input_lines(folder / "artifacts")
        if lines:
            (folder / "send-input.txt").write_text(
                "\n".join(lines) + "\n", encoding="utf-8"
            )
    else:
        shutil.rmtree(folder, ignore_errors=True)
    return {
        "iteration": n,
        "outcome": outcome,
        "exit_code": exit_code,
        "seconds": round(seconds, 1),
        "kept": kept,
    }


def _cargo_report(
    log: Path, cargo: CargoTarget, report_path: Path
) -> Optional[Dict[str, Any]]:
    """Parse a cargo repeat's libtest output into the plugin's report shape."""
    try:
        text = log.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return None
    report = parse_libtest_output(text, cargo.node_prefix())
    if not report["tests"] and "running 0 tests" not in text:
        # No result line and no "ran nothing": the binary crashed or was killed.
        return None
    _write_json(report_path, report)
    return report


def _write_results(
    config: RunConfig,
    tallies: Dict[str, OutcomeTally],
    iterations: List[Dict[str, Any]],
    load: Load,
    stopped_early: bool,
) -> None:
    _write_json(
        config.out / RESULTS_FILE,
        {
            "schema": SCHEMA,
            "label": config.label,
            "kind": config.kind,
            "selection": config.display_selection(),
            "repeat": config.repeat,
            "workers": config.workers,
            "iterations_run": len(iterations),
            "stopped_early": stopped_early,
            "load": load.describe(),
            "tests": {nodeid: t.to_json() for nodeid, t in sorted(tallies.items())},
            "iterations": iterations,
        },
    )


# ---------------------------------------------------------------------------
# Summary
# ---------------------------------------------------------------------------


def merge_results(results: Sequence[Dict[str, Any]]) -> Dict[str, Any]:
    """Merge the results of several shards into one."""
    tallies: Dict[str, OutcomeTally] = {}
    iterations = 0
    repeat = 0
    outcomes: Dict[str, int] = {}
    loads = []
    stopped = False
    for result in results:
        iterations += int(result.get("iterations_run", 0))
        repeat += int(result.get("repeat", 0))
        stopped = stopped or bool(result.get("stopped_early"))
        loads.append({"label": result.get("label", ""), **result.get("load", {})})
        for record in result.get("iterations", []):
            outcomes[record.get("outcome", "?")] = (
                outcomes.get(record.get("outcome", "?"), 0) + 1
            )
        for nodeid, data in result.get("tests", {}).items():
            tallies.setdefault(nodeid, OutcomeTally()).merge(
                OutcomeTally.from_json(data)
            )
    return {
        "schema": SCHEMA,
        "shards": len(results),
        "kind": results[0].get("kind", "pytest") if results else "pytest",
        "selection": results[0].get("selection", []) if results else [],
        "repeat": repeat,
        "iterations_run": iterations,
        "stopped_early": stopped,
        "iteration_outcomes": outcomes,
        "loads": loads,
        "tests": {nodeid: t.to_json() for nodeid, t in sorted(tallies.items())},
    }


def render_markdown(merged: Dict[str, Any], title: str = "Stress repeat") -> str:
    """The job summary: one row per test, then the load and the first failures."""
    lines = [f"## {title}", ""]
    selection = " ".join(shlex.quote(s) for s in merged.get("selection", []))
    lines.append(
        f"{merged.get('iterations_run', 0)} of {merged.get('repeat', 0)} repeat(s) ran "
        f"over {merged.get('shards', 1)} shard(s); no reruns. Selection: `{selection}`"
    )
    if merged.get("stopped_early"):
        lines.append("")
        lines.append(
            "**Stopped early:** the time budget ran out before every repeat ran."
        )
    outcomes = merged.get("iteration_outcomes", {})
    if outcomes:
        lines.append("")
        lines.append(
            "Repeats: " + ", ".join(f"{k} {v}" for k, v in sorted(outcomes.items()))
        )
    lines += [
        "",
        "| Test | Passed | Failed | Skipped | Retyped (#6361) | Failure rate |",
        "| --- | ---: | ---: | ---: | ---: | ---: |",
    ]
    tests = merged.get("tests", {})
    for nodeid, data in tests.items():
        ran = int(data.get("passed", 0)) + int(data.get("failed", 0))
        rate = f"{100.0 * int(data.get('failed', 0)) / ran:.1f} %" if ran else "n/a"
        lines.append(
            f"| `{nodeid}` | {data.get('passed', 0)} | {data.get('failed', 0)} | "
            f"{data.get('skipped', 0)} | {data.get('retyped', 0)} | {rate} |"
        )
    if not tests:
        lines.append("| (no test reported an outcome) | | | | | |")
    lines += ["", "**Background load:**", ""]
    for load in merged.get("loads", []):
        mark = "" if load.get("effective", True) else " **(not effective)**"
        label = f"{load.get('label')}: " if load.get("label") else ""
        lines.append(
            f"- {label}`{load.get('profile', '?')}`{mark}: {load.get('detail', '')}"
        )
    failures = [
        (nodeid, f) for nodeid, data in tests.items() for f in data.get("failures", [])
    ]
    if failures:
        lines += [
            "",
            "**First failures** (bundles of the first kept repeats are in the artifact):",
            "",
        ]
        for nodeid, failure in failures[:20]:
            message = str(failure.get("message", "")).replace("|", "\\|")
            lines.append(f"- repeat {failure.get('iteration')}: `{nodeid}`: {message}")
    return "\n".join(lines) + "\n"


# ---------------------------------------------------------------------------
# Files and CLI
# ---------------------------------------------------------------------------


def _write_json(path: Path, data: Dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=str(path.parent), prefix=".tmp-", suffix=".json")
    with os.fdopen(fd, "w", encoding="utf-8") as out:
        json.dump(data, out, indent=2, sort_keys=True)
    os.replace(tmp, path)


def _read_json(path: Path) -> Optional[Dict[str, Any]]:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def parse_selection(text: str) -> List[str]:
    """Split the workflow's ``tests`` input into pytest arguments.

    Node ids separated by spaces, or a ``-k`` / ``-m`` expression; quoting as
    in a shell. Options that would retry a failure are refused, so every
    failure counts.
    """
    args = shlex.split(text)
    for arg in args:
        if arg.split("=")[0] in ("--reruns", "--reruns-delay", "--lf", "--last-failed"):
            raise ValueError(f"{arg!r} is not allowed: a stress run never retries")
    if not args:
        raise ValueError("the selection is empty")
    return args


def _repeat(text: str) -> int:
    value = int(text)
    if not 1 <= value <= MAX_REPEAT:
        raise argparse.ArgumentTypeError(f"repeat must be 1..{MAX_REPEAT}, got {value}")
    return value


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m termihub_harness.stress_repeat")
    sub = parser.add_subparsers(dest="command", required=True)

    run_p = sub.add_parser("run", help="run the selection N times")
    run_p.add_argument("--repeat", type=_repeat, required=True)
    run_p.add_argument("--out", type=Path, required=True)
    run_p.add_argument("--keep-failures", type=int, default=5)
    run_p.add_argument("--workers", type=int, default=1, choices=(1, 2))
    run_p.add_argument("--load", choices=LOAD_PROFILES, default="none")
    run_p.add_argument("--load-mib", type=int, default=256)
    run_p.add_argument("--stop-at", type=float, default=None, help="epoch seconds")
    run_p.add_argument("--iteration-timeout", type=float, default=1800.0)
    run_p.add_argument("--label", default="")
    run_p.add_argument("--kind", choices=("pytest", "cargo"), default="pytest")
    run_p.add_argument("--package", default="", help="cargo mode: the package (-p)")
    run_p.add_argument(
        "--test-target", default="", help="cargo mode: the integration test (--test)"
    )
    run_p.add_argument("--features", default="", help="cargo mode: cargo features")
    run_p.add_argument(
        "--tests",
        default=None,
        help="the selection as one string (the workflow input); else the args after --",
    )
    run_p.add_argument("selection", nargs="*")

    sum_p = sub.add_parser("summarize", help="merge result dirs and render the summary")
    sum_p.add_argument("dirs", nargs="+", type=Path)
    sum_p.add_argument("--json", type=Path, default=None)
    sum_p.add_argument("--markdown", type=Path, default=None)
    sum_p.add_argument("--title", default="Stress repeat")

    args = parser.parse_args(argv)
    if args.command == "run":
        try:
            selection = (
                parse_selection(args.tests) if args.tests else list(args.selection)
            )
            if not selection:
                raise ValueError("the selection is empty")
            if args.tests is None:
                parse_selection(shlex.join(selection))
            cargo = None
            if args.kind == "cargo":
                cargo = CargoTarget(args.package, args.test_target, args.features)
                cargo.validate()
        except ValueError as exc:
            parser.error(str(exc))
        if cargo is not None:
            try:
                build_test_binary(cargo)
            except RuntimeError as exc:
                print(f"[stress] {exc}", flush=True)
                return 3
        return run(
            RunConfig(
                selection=selection,
                repeat=args.repeat,
                out=args.out.resolve(),
                keep_failures=args.keep_failures,
                workers=args.workers,
                load=args.load,
                load_mib=args.load_mib,
                stop_at=args.stop_at,
                iteration_timeout=args.iteration_timeout,
                label=args.label,
                cargo=cargo,
            )
        )

    results = []
    for folder in args.dirs:
        for path in sorted(folder.rglob(RESULTS_FILE)) if folder.is_dir() else [folder]:
            data = _read_json(path)
            if data is not None:
                results.append(data)
    merged = merge_results(results)
    markdown = render_markdown(merged, args.title)
    if args.json:
        _write_json(args.json, merged)
    if args.markdown:
        with open(args.markdown, "a", encoding="utf-8") as out:
            out.write(markdown)
    else:
        print(markdown)
    return 0 if results else 2


if __name__ == "__main__":
    sys.exit(main())
