"""Unit tests for the stress-repeat driver and its loads (#6361, #6364, #7520).

Machinery group (no app). The driver runs real throwaway pytest sessions here
(a passing, a flaky, a skipped and a "retyped" test in a temp file), so the
plugin wiring, the counting and the kept failure bundles are proven end to
end; the time budget, the loads and the summary use stand-ins.
"""

from __future__ import annotations

import json
import os
import stat
import sys
import textwrap
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

import pytest

from termihub_harness import fixtures as fx
from termihub_harness import stress_cargo as sc
from termihub_harness import stress_load as sl
from termihub_harness import stress_repeat as sr


# ---------------------------------------------------------------------------
# Real sessions
# ---------------------------------------------------------------------------

SUITE = """
import sys
from pathlib import Path

COUNTER = Path(__file__).with_name("counter.txt")


def test_steady():
    pass


def test_flaky():
    n = int(COUNTER.read_text()) + 1 if COUNTER.exists() else 1
    COUNTER.write_text(str(n))
    assert n % 2 == 0, f"lost a key in round {n}"


def test_skipped():
    import pytest

    pytest.skip("not on this runner")


def test_retyped():
    print("[#6361] 'X' from 'echo X': not shown after 8s, typing it again", file=sys.stderr)
"""


@pytest.fixture
def suite(tmp_path: Path) -> Path:
    path = tmp_path / "suite" / "test_suite.py"
    path.parent.mkdir()
    path.write_text(textwrap.dedent(SUITE), encoding="utf-8")
    return path


def _results(out: Path) -> Dict[str, Any]:
    return json.loads((out / sr.RESULTS_FILE).read_text(encoding="utf-8"))


def _by_name(results: Dict[str, Any]) -> Dict[str, Dict[str, Any]]:
    return {
        nodeid.rsplit("::", 1)[-1]: data for nodeid, data in results["tests"].items()
    }


def test_every_outcome_is_counted_and_only_the_first_failures_are_kept(
    suite: Path, tmp_path: Path
) -> None:
    out = tmp_path / "out"
    rc = sr.run(
        sr.RunConfig(selection=[str(suite)], repeat=4, out=out, keep_failures=1)
    )

    assert rc == 1
    results = _results(out)
    tests = _by_name(results)
    assert tests["test_steady"]["passed"] == 4
    assert (tests["test_flaky"]["passed"], tests["test_flaky"]["failed"]) == (2, 2)
    assert [f["iteration"] for f in tests["test_flaky"]["failures"]] == [1, 3]
    assert "lost a key in round 1" in tests["test_flaky"]["failures"][0]["message"]
    assert tests["test_skipped"]["skipped"] == 4
    assert (tests["test_retyped"]["passed"], tests["test_retyped"]["retyped"]) == (4, 4)
    assert [r["outcome"] for r in results["iterations"]] == ["failed", "passed"] * 2
    # Only the first failing repeat keeps its folder; passing ones never do.
    assert sorted(p.name for p in out.glob("repeat-*")) == ["repeat-001"]
    assert (out / "repeat-001" / "pytest.log").is_file()
    assert results["iterations_run"] == 4 and not results["stopped_early"]


def test_a_session_never_retries(suite: Path, tmp_path: Path) -> None:
    out = tmp_path / "out"
    sr.run(sr.RunConfig(selection=[str(suite), "-k", "flaky"], repeat=1, out=out))
    # The flaky test fails in round 1; a rerun would have made it pass.
    assert _by_name(_results(out))["test_flaky"]["failed"] == 1
    assert "--reruns" in sr.session_command(["x"], 1)
    assert (
        sr.session_command(["x"], 1)[sr.session_command(["x"], 1).index("--reruns") + 1]
        == "0"
    )


def test_a_selection_that_runs_nothing_stops_the_run(tmp_path: Path) -> None:
    empty = tmp_path / "test_empty.py"
    empty.write_text("", encoding="utf-8")
    rc = sr.run(sr.RunConfig(selection=[str(empty)], repeat=5, out=tmp_path / "out"))
    assert rc == 2
    assert _results(tmp_path / "out")["iterations_run"] == 1


# ---------------------------------------------------------------------------
# Stand-in sessions
# ---------------------------------------------------------------------------


def _fake_runner(outcomes: List[str], app_log: str = "") -> Any:
    """A session stand-in: writes the next outcome for one test, and a bundle."""
    calls = iter(outcomes)

    def runner(
        cmd: List[str], env: Dict[str, str], log: Path, timeout: float
    ) -> Optional[int]:
        outcome = next(calls)
        log.write_text("session log\n", encoding="utf-8")
        if outcome == "hung":
            return None
        if app_log and outcome == "failed":
            bundle = Path(env[sr.ARTIFACT_ROOT_ENV]) / "tests_test_x.py__test_y"
            bundle.mkdir(parents=True)
            (bundle / "app.log").write_text(app_log, encoding="utf-8")
        sr._write_json(
            Path(env[sr.REPORT_ENV]),
            {
                "tests": {
                    "tests/test_x.py::test_y": {"outcome": outcome, "message": "boom"}
                }
            },
        )
        return 1 if outcome == "failed" else 0

    return runner


def test_a_kept_failure_gets_its_send_input_lines(tmp_path: Path) -> None:
    log = (
        "INFO boot\n"
        'DEBUG termihub::commands::session: Sending input session_id="a" len=9 bytes=echo X\\r\n'
        "INFO other\n"
    )
    out = tmp_path / "out"
    rc = sr.run(
        sr.RunConfig(selection=["x"], repeat=2, out=out),
        runner=_fake_runner(["passed", "failed"], app_log=log),
    )
    assert rc == 1
    text = (out / "repeat-002" / "send-input.txt").read_text(encoding="utf-8")
    assert "bytes=echo X\\r" in text and "INFO other" not in text
    assert not (out / "repeat-001").exists()


def test_every_session_shares_the_fixtures_without_reaping(tmp_path: Path) -> None:
    """#10031: a fresh session's reap removed the shard's fixtures, and two
    xdist workers reaping at once raced on the fixed container names."""
    seen: List[Optional[str]] = []
    inner = _fake_runner(["passed", "passed"])

    def runner(
        cmd: List[str], env: Dict[str, str], log: Path, timeout: float
    ) -> Optional[int]:
        seen.append(env.get(fx.NO_REAP_ENV))
        return inner(cmd, env, log, timeout)

    rc = sr.run(
        sr.RunConfig(selection=["x"], repeat=2, out=tmp_path / "out"), runner=runner
    )
    assert rc == 0
    assert seen == ["1", "1"]


def test_a_hung_session_counts_as_a_failed_repeat(tmp_path: Path) -> None:
    out = tmp_path / "out"
    rc = sr.run(
        sr.RunConfig(selection=["x"], repeat=2, out=out),
        runner=_fake_runner(["hung", "passed"]),
    )
    assert rc == 1
    assert [r["outcome"] for r in _results(out)["iterations"]] == ["hung", "passed"]


def test_the_run_stops_before_a_repeat_that_would_overrun_the_budget(
    tmp_path: Path,
) -> None:
    out = tmp_path / "out"
    rc = sr.run(
        sr.RunConfig(selection=["x"], repeat=50, out=out, stop_at=time.time()),
        runner=_fake_runner(["passed"] * 50),
    )
    results = _results(out)
    assert rc == 0
    assert results["iterations_run"] == 1 and results["stopped_early"]


@pytest.mark.parametrize(
    ("report", "exit_code", "expected"),
    [
        (None, None, "hung"),
        (None, 5, "no-tests"),
        (None, 1, "crashed"),
        ({"tests": {}}, 5, "no-tests"),
        ({"tests": {}}, 3, "crashed"),
        ({"tests": {"a": {"outcome": "failed"}}}, 1, "failed"),
        ({"tests": {"a": {"outcome": "passed"}}}, 0, "passed"),
        ({"tests": {"a": {"outcome": "skipped"}}}, 0, "passed"),
        # Every test passed, yet a session-end guard failed the session.
        ({"tests": {"a": {"outcome": "passed"}}}, 1, "failed"),
    ],
)
def test_classify_iteration(
    report: Any, exit_code: Optional[int], expected: str
) -> None:
    assert sr.classify_iteration(report, exit_code) == expected


def test_the_selection_is_split_like_a_shell_and_never_retries() -> None:
    assert sr.parse_selection("tests/a.py::T::t -k 'x and not y'") == [
        "tests/a.py::T::t",
        "-k",
        "x and not y",
    ]
    for bad in ("", "tests/a.py --reruns 2", "--reruns=1", "--lf"):
        with pytest.raises(ValueError):
            sr.parse_selection(bad)


def test_repeat_is_capped() -> None:
    with pytest.raises(SystemExit):
        sr.main(["run", "--repeat", str(sr.MAX_REPEAT + 1), "--out", "x", "--", "t"])


# ---------------------------------------------------------------------------
# Summary
# ---------------------------------------------------------------------------


def _shard(
    label: str, passed: int, failed: int, effective: bool = True
) -> Dict[str, Any]:
    return {
        "label": label,
        "selection": ["tests/test_x.py::test_y"],
        "repeat": passed + failed,
        "iterations_run": passed + failed,
        "stopped_early": False,
        "load": {
            "profile": "sftp-transfer",
            "effective": effective,
            "detail": "3 upload(s)",
        },
        "iterations": [{"outcome": "passed"}] * passed
        + [{"outcome": "failed"}] * failed,
        "tests": {
            "tests/test_x.py::test_y": {
                "passed": passed,
                "failed": failed,
                "skipped": 0,
                "retyped": 1,
                "failures": [{"iteration": 2, "message": "a | b"}] * failed,
            }
        },
    }


def test_shards_merge_into_one_row_per_test() -> None:
    merged = sr.merge_results(
        [_shard("shard 1", 24, 1), _shard("shard 2", 25, 0, False)]
    )
    row = merged["tests"]["tests/test_x.py::test_y"]
    assert (row["passed"], row["failed"], row["retyped"]) == (49, 1, 2)
    assert merged["iterations_run"] == 50 and merged["iteration_outcomes"] == {
        "failed": 1,
        "passed": 49,
    }
    md = sr.render_markdown(merged)
    assert "| `tests/test_x.py::test_y` | 49 | 1 | 0 | 2 | 2.0 % |" in md
    assert "shard 2: `sftp-transfer` **(not effective)**" in md
    assert "repeat 2: `tests/test_x.py::test_y`: a \\| b" in md


def test_summarize_writes_the_json_and_appends_the_markdown(tmp_path: Path) -> None:
    for n in (1, 2):
        sr._write_json(
            tmp_path / f"shard-{n}" / sr.RESULTS_FILE, _shard(f"shard {n}", 5, 0)
        )
    summary = tmp_path / "summary.md"
    summary.write_text("earlier\n", encoding="utf-8")
    rc = sr.main(
        [
            "summarize",
            str(tmp_path),
            "--json",
            str(tmp_path / "m.json"),
            "--markdown",
            str(summary),
        ]
    )
    assert rc == 0
    assert json.loads((tmp_path / "m.json").read_text())["shards"] == 2
    text = summary.read_text(encoding="utf-8")
    assert text.startswith("earlier\n") and "| 10 | 0 | 0 | 2 | 0.0 % |" in text


def test_summarize_without_results_fails(tmp_path: Path) -> None:
    assert sr.main(["summarize", str(tmp_path)]) == 2


# ---------------------------------------------------------------------------
# Loads
# ---------------------------------------------------------------------------

FIXTURE_ENV = {
    "TERMIHUB_NATIVE_SSHD_PORT": "2222",
    "TERMIHUB_NATIVE_SSHD_USER": "tester",
    "TERMIHUB_NATIVE_SSHD_KEY": "/k/id",
}


def test_the_sftp_target_comes_from_the_native_sshd_env() -> None:
    target = sl.SftpTarget.from_env(FIXTURE_ENV)
    assert target == sl.SftpTarget("127.0.0.1", 2222, "tester", "/k/id")
    assert sl.SftpTarget.from_env({}) is None
    assert target is not None and target.remote_path == sl.SFTP_REMOTE_NAME
    scratch = sl.SftpTarget.from_env(
        {**FIXTURE_ENV, "TERMIHUB_NATIVE_SSHD_HOME": "/s/home/"}
    )
    assert (
        scratch is not None and scratch.remote_path == f"/s/home/{sl.SFTP_REMOTE_NAME}"
    )


def test_the_sftp_command_reads_nothing_of_the_users_ssh_dir(tmp_path: Path) -> None:
    target = sl.SftpTarget("127.0.0.1", 2222, "tester", "/k/id")
    cmd = sl.sftp_command("sftp", target, tmp_path)
    assert cmd[cmd.index("-F") + 1] == str(tmp_path / "ssh_config")
    assert f"UserKnownHostsFile={tmp_path / 'known_hosts'}" in cmd
    assert "BatchMode=yes" in cmd and cmd[-1] == "tester@127.0.0.1"
    assert (
        cmd[cmd.index("-P") + 1] == "2222" and cmd[cmd.index("-b") + 1] == "batch.txt"
    )


def test_an_sftp_load_without_a_fixture_says_so_and_is_not_effective(
    tmp_path: Path,
) -> None:
    load = sl.SftpTransferLoad(tmp_path, size_mib=1, target=None, client="sftp")
    load.target = None
    load.start()
    load.stop()
    described = load.describe()
    assert described["effective"] is False
    assert "no native sshd fixture" in described["detail"]


@pytest.mark.skipif(
    sys.platform == "win32", reason="the stand-in client is a POSIX script"
)
def test_an_sftp_load_uploads_until_stopped(tmp_path: Path) -> None:
    client = tmp_path / "fake-sftp"
    calls = tmp_path / "calls.txt"
    client.write_text(
        "#!/bin/sh\n"
        f'echo "$@" >> "{calls}"\n'
        'while [ $# -gt 0 ]; do [ "$1" = -b ] && cat "$2" >> "'
        f'{calls}"; shift; done\n'
        "sleep 0.05\n",
        encoding="utf-8",
    )
    client.chmod(client.stat().st_mode | stat.S_IXUSR)
    target = sl.SftpTarget("127.0.0.1", 2222, "tester", "/k/id")
    load = sl.SftpTransferLoad(
        tmp_path / "load", size_mib=1, target=target, client=str(client)
    )
    load.start()
    assert (tmp_path / "load" / "load.bin").stat().st_size == 1024 * 1024
    deadline = time.time() + 10
    while load.uploads < 2 and time.time() < deadline:
        time.sleep(0.02)
    load.stop()
    assert load.uploads >= 2
    assert load.describe()["effective"] is True
    logged = calls.read_text(encoding="utf-8")
    assert f"put load.bin {sl.SFTP_REMOTE_NAME}" in logged
    # The upload is removed again at the end.
    assert f"-rm {sl.SFTP_REMOTE_NAME}" in logged
    assert not (tmp_path / "load" / "load.bin").exists()


def test_a_cpu_load_starts_and_stops_its_processes() -> None:
    load = sl.CpuLoad(processes=1)
    load.start()
    try:
        assert len(load._procs) == 1 and load._procs[0].poll() is None
    finally:
        procs = list(load._procs)
        load.stop()
    assert all(p.poll() is not None for p in procs)
    assert load.describe()["detail"] == "1 busy-loop process(es)"


def test_make_load_knows_every_profile(tmp_path: Path) -> None:
    for profile in sl.LOAD_PROFILES:
        assert sl.make_load(profile, tmp_path, 1).profile == profile
    with pytest.raises(ValueError):
        sl.make_load("disk", tmp_path, 1)


def test_the_driver_is_loaded_as_a_plugin_by_its_own_module_name() -> None:
    # pytest_command names the module the plugin hooks live in.
    cmd = sr.session_command(["t"], 2)
    assert cmd[cmd.index("-p") + 1] == "termihub_harness.stress_plugin"
    assert cmd[cmd.index("-n") + 1] == "2"
    assert os.path.basename(cmd[0]).startswith("python") or cmd[0] == sys.executable


# ---------------------------------------------------------------------------
# Cargo mode (#7520)
# ---------------------------------------------------------------------------

PREFIX = "termihub-core::plugin_runner_sandbox"

LIBTEST_FAILED = """
running 3 tests
test steady ... ok
test probe ... FAILED
test slow ... ignored, needs a display

failures:

---- probe stdout ----
probe output
thread 'probe' panicked at crates/core/tests/plugin_runner_sandbox.rs:900:5:
NETECHO_IO: read 2/4 hit end of stream
note: run with `RUST_BACKTRACE=1` environment variable to display a backtrace


failures:
    probe

test result: FAILED. 1 passed; 1 failed; 1 ignored; 0 measured; 0 filtered out
"""


def test_libtest_output_folds_into_the_plugin_report_shape() -> None:
    tests = sc.parse_libtest_output(LIBTEST_FAILED, PREFIX)["tests"]
    assert tests[f"{PREFIX}::steady"]["outcome"] == "passed"
    assert tests[f"{PREFIX}::slow"]["outcome"] == "skipped"
    probe = tests[f"{PREFIX}::probe"]
    assert probe["outcome"] == "failed"
    assert probe["message"] == (
        "panicked at crates/core/tests/plugin_runner_sandbox.rs:900:5: "
        "NETECHO_IO: read 2/4 hit end of stream"
    )


def test_a_lost_result_line_is_recovered_from_the_failures_list() -> None:
    text = LIBTEST_FAILED.replace("test probe ... FAILED\n", "")
    assert sc.parse_libtest_output(text, PREFIX)["tests"][f"{PREFIX}::probe"][
        "outcome"
    ] == ("failed")


def test_an_old_style_panic_message_is_kept() -> None:
    text = (
        "test t ... FAILED\n\nfailures:\n\n---- t stdout ----\n"
        "thread 't' panicked at 'boom', src/x.rs:1:2\n"
    )
    entry = sc.parse_libtest_output(text, "p::t")["tests"]["p::t::t"]
    assert entry["message"] == "panicked at 'boom', src/x.rs:1:2"


def test_a_panic_line_with_a_thread_id_is_parsed() -> None:
    # Rust 1.98 prints the OS thread id: the #6122 stress failure read
    # "no panic message" because the pattern did not allow for it.
    text = (
        "test escape ... FAILED\n\nfailures:\n\n---- escape stdout ----\n\n"
        "thread 'escape' (35526) panicked at crates/core/tests/plugin_fixture/mod.rs:142:13:\n"
        "building the fixture plugin failed (variant Escape)\n"
        "stack backtrace:\n"
    )
    entry = sc.parse_libtest_output(text, "p::t")["tests"]["p::t::escape"]
    assert entry["message"] == (
        "panicked at crates/core/tests/plugin_fixture/mod.rs:142:13: "
        "building the fixture plugin failed (variant Escape)"
    )


def test_the_build_compiles_once_and_finds_the_test_executable() -> None:
    target = sc.CargoTarget("termihub-core", "plugin_runner_sandbox", "plugin")
    cmd = sc.build_command(target)
    assert cmd[:2] == ["cargo", "test"] and "--no-run" in cmd
    assert cmd[cmd.index("--features") + 1] == "plugin"
    assert cmd[cmd.index("--test") + 1] == "plugin_runner_sandbox"
    lib = {
        "reason": "compiler-artifact",
        "target": {"name": "termihub_core", "kind": ["lib"]},
        "executable": None,
    }
    other = {
        "reason": "compiler-artifact",
        "target": {"name": "other", "kind": ["test"]},
        "executable": "/t/other-1",
    }
    exe = {
        "reason": "compiler-artifact",
        "target": {"name": "plugin_runner_sandbox", "kind": ["test"]},
        "executable": "/t/plugin_runner_sandbox-abc",
        "manifest_path": "/repo/core/Cargo.toml",
    }
    stdout = "\n".join(
        [json.dumps(lib), "not json", json.dumps(other), json.dumps(exe)]
    )
    calls: List[List[str]] = []

    def fake_build(cmd: List[str], cwd: Path) -> Any:
        calls.append(cmd)
        return sc.subprocess.CompletedProcess(cmd, 0, stdout=stdout)

    sc.build_test_binary(target, runner=fake_build)
    assert len(calls) == 1
    assert target.binary == Path("/t/plugin_runner_sandbox-abc")
    assert target.cwd == Path("/repo/core")


@pytest.mark.parametrize(
    ("code", "stdout"), [(101, ""), (0, json.dumps({"reason": "build-finished"}))]
)
def test_a_failed_build_or_missing_executable_is_an_error(
    code: int, stdout: str
) -> None:
    def fake_build(cmd: List[str], cwd: Path) -> Any:
        return sc.subprocess.CompletedProcess(cmd, code, stdout=stdout)

    with pytest.raises(RuntimeError):
        sc.build_test_binary(sc.CargoTarget("p", "t"), runner=fake_build)


def test_cargo_names_are_validated() -> None:
    sc.CargoTarget("termihub-core", "plugin_runner_sandbox", "plugin, a/b").validate()
    for bad in (
        sc.CargoTarget("", "t"),
        sc.CargoTarget("p", "t; rm -rf /"),
        sc.CargoTarget("p", "t", "--all-features"),
    ):
        with pytest.raises(ValueError):
            bad.validate()


# A stand-in test binary: prints libtest output; fails every second process
# (a counter file in its working directory), so each repeat must be a fresh
# process for the counts to come out right.
FAKE_BINARY = """
import sys
from pathlib import Path

counter = Path("counter.txt")
n = int(counter.read_text()) + 1 if counter.exists() else 1
counter.write_text(str(n))
mode = sys.argv[1]
if mode == "none":
    print("running 0 tests")
    print("test result: ok. 0 passed; 0 failed")
    sys.exit(0)
if mode == "crash":
    print("running 1 test", flush=True)
    sys.exit(134)
print("running 1 test")
if n % 2:
    print("test escape ... FAILED")
    print()
    print("failures:")
    print()
    print("---- escape stdout ----")
    print(f"thread 'escape' panicked at crates/core/tests/x.rs:1:1:")
    print(f"NETECHO_IO in round {n}")
    print()
    print("failures:")
    print("    escape")
    print()
    print("test result: FAILED. 0 passed; 1 failed")
    sys.exit(101)
print("test escape ... ok")
print("test result: ok. 1 passed; 0 failed")
"""


def _cargo_config(tmp_path: Path, mode: str, repeat: int, **kw: Any) -> Any:
    script = tmp_path / "fake_binary.py"
    script.write_text(textwrap.dedent(FAKE_BINARY), encoding="utf-8")
    work = tmp_path / "pkg"
    work.mkdir(exist_ok=True)
    target = sc.CargoTarget(
        "termihub-core", "plugin_runner_sandbox", "plugin", binary=Path(sys.executable)
    )
    target.cwd = work
    return sr.RunConfig(
        selection=[str(script), mode],
        repeat=repeat,
        out=tmp_path / "out",
        cargo=target,
        **kw,
    )


def test_cargo_repeats_run_the_binary_as_fresh_processes_and_count(
    tmp_path: Path,
) -> None:
    config = _cargo_config(tmp_path, "flaky", 4, keep_failures=1)
    rc = sr.run(config)

    assert rc == 1
    results = _results(config.out)
    assert results["kind"] == "cargo"
    assert results["selection"][:6] == [
        "cargo",
        "test",
        "-p",
        "termihub-core",
        "--test",
        "plugin_runner_sandbox",
    ]
    row = results["tests"][f"{PREFIX}::escape"]
    assert (row["passed"], row["failed"]) == (2, 2)
    assert [f["iteration"] for f in row["failures"]] == [1, 3]
    assert "NETECHO_IO in round 1" in row["failures"][0]["message"]
    assert [r["outcome"] for r in results["iterations"]] == ["failed", "passed"] * 2
    # The first failing repeat keeps its stdout/stderr; nothing else is kept.
    assert sorted(p.name for p in config.out.glob("repeat-*")) == ["repeat-001"]
    log = (config.out / "repeat-001" / "cargo-test.log").read_text(encoding="utf-8")
    assert "NETECHO_IO in round 1" in log
    md = sr.render_markdown(sr.merge_results([results]))
    assert f"| `{PREFIX}::escape` | 2 | 2 | 0 | 0 | 50.0 % |" in md


def test_a_cargo_filter_that_matches_nothing_stops_the_run(tmp_path: Path) -> None:
    config = _cargo_config(tmp_path, "none", 5)
    assert sr.run(config) == 2
    assert _results(config.out)["iterations_run"] == 1


def test_a_crashed_test_binary_counts_as_a_crashed_repeat(tmp_path: Path) -> None:
    config = _cargo_config(tmp_path, "crash", 2)
    assert sr.run(config) == 1
    outcomes = [r["outcome"] for r in _results(config.out)["iterations"]]
    assert outcomes == ["crashed", "crashed"]
    assert (config.out / "repeat-001" / "cargo-test.log").is_file()


def test_cargo_mode_builds_once_before_the_repeats(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    built: List[sc.CargoTarget] = []
    ran: List[sr.RunConfig] = []
    monkeypatch.setattr(sr, "build_test_binary", lambda t: built.append(t) or t)
    monkeypatch.setattr(sr, "run", lambda config: ran.append(config) or 0)
    argv = ["run", "--kind", "cargo", "--package", "termihub-core"]
    argv += ["--test-target", "plugin_runner_sandbox", "--features", "plugin"]
    argv += ["--repeat", "3", "--out", str(tmp_path), "--tests", "escape_attempts"]
    assert sr.main(argv) == 0
    assert len(built) == 1 and built[0].features == "plugin"
    assert ran[0].cargo is built[0] and ran[0].selection == ["escape_attempts"]


def test_a_failed_cargo_build_exits_3(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def broken(target: sc.CargoTarget) -> sc.CargoTarget:
        raise RuntimeError("the build failed (exit 101)")

    monkeypatch.setattr(sr, "build_test_binary", broken)
    argv = ["run", "--kind", "cargo", "--package", "p", "--test-target", "t"]
    assert sr.main(argv + ["--repeat", "1", "--out", str(tmp_path), "--", "x"]) == 3


def test_cargo_mode_needs_a_package_and_a_test_target(tmp_path: Path) -> None:
    with pytest.raises(SystemExit):
        sr.main(
            [
                "run",
                "--kind",
                "cargo",
                "--repeat",
                "1",
                "--out",
                str(tmp_path),
                "--",
                "x",
            ]
        )
