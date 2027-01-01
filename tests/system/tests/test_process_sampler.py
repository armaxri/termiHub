"""Unit tests for the PID-based memory sampler (#4931). No app needed."""

from __future__ import annotations

import os
import re
import subprocess
import sys
import time

import pytest

from termihub_harness.process_sampler import (
    MemorySample,
    ProcessTreeSampler,
    attribute_webkit_services,
    describe_process_tree,
    graded_flood_growth,
    mib,
    percentile,
    responsible_pid,
    rss_by_name,
    windowed_growth,
)


def _series(values: list[int], step: float = 0.5) -> list[MemorySample]:
    return [MemorySample(at=i * step, rss=v) for i, v in enumerate(values)]


def test_percentile_nearest_rank():
    assert percentile([], 95) == 0.0
    assert percentile([3.0], 95) == 3.0
    values = [float(v) for v in range(1, 21)]
    assert percentile(values, 50) == 10.0
    assert percentile(values, 95) == 19.0
    assert percentile(values, 100) == 20.0


def test_windowed_growth_compares_head_and_tail_medians():
    # 0..10 s at 0.5 s: flat 100, one spike, then a step to 150 at the end.
    values = [100] * 10 + [900] + [100] * 5 + [150] * 5
    start, end, growth = windowed_growth(_series(values), window=2.0)
    assert (start, end, growth) == (100, 150, 50)


def test_windowed_growth_ignores_a_single_spike():
    values = [100] * 20 + [100]
    values[19] = 5000
    assert windowed_growth(_series(values), window=2.0)[2] == 0


def test_windowed_growth_needs_enough_span():
    with pytest.raises(ValueError):
        windowed_growth(_series([1, 2, 3]), window=2.0)
    with pytest.raises(ValueError):
        windowed_growth([], window=1.0)


MIB = 1024 * 1024


def _grade(warmup_start, warmup_end, graded_start, graded_end):
    baseline, growth = graded_flood_growth(
        warmup_start=warmup_start * MIB,
        warmup_end=warmup_end * MIB,
        graded_start=graded_start * MIB,
        graded_end=graded_end * MIB,
    )
    return mib(baseline), mib(growth)


#: The macOS bound the flood test grades against (MAX_FLOOD_GROWTH_MIB).
MACOS_BOUND_MIB = 600.0


def test_graded_flood_growth_tolerates_a_shrinking_warmup():
    # Nightly 52968742709 (#10028): the warm-up fell 741 -> 563 MiB, the graded
    # flood refilled 531 -> 1213 MiB. Only 472 MiB is above the warm-up start.
    baseline, growth = _grade(741, 563, 531, 1213)
    assert (baseline, growth) == (741.0, 472.0)
    assert growth <= MACOS_BOUND_MIB


def test_graded_flood_growth_is_plain_growth_after_a_normal_warmup():
    # The warm-up fills the high-water mark; the graded flood adds little.
    assert _grade(500, 1100, 1090, 1170) == (1100.0, 70.0)


def test_graded_flood_growth_still_fails_a_per_flood_leak():
    # A leak adds ~650 MiB on every flood: the warm-up grows, so its end is the
    # baseline, and the graded flood adds the full leak on top.
    baseline, growth = _grade(500, 1150, 1150, 1800)
    assert (baseline, growth) == (1150.0, 650.0)
    assert growth > MACOS_BOUND_MIB


def test_graded_flood_growth_fails_a_leak_after_a_shrinking_warmup():
    # Even after a warm-up that shrank, growth far past the warm-up start fails.
    _, growth = _grade(741, 563, 531, 1400)
    assert growth > MACOS_BOUND_MIB


def test_mib():
    assert mib(3 * 1024 * 1024) == 3.0


def test_rss_by_name_sums_same_named_processes_largest_first():
    one = 1024 * 1024
    sample = MemorySample(
        at=0.0,
        rss=7 * one,
        processes={
            1: "termihub",
            2: "com.apple.WebKit.WebContent",
            3: "com.apple.WebKit.WebContent",
        },
        rss_by_pid={1: one, 2: 2 * one, 3: 3 * one, 4: one},
    )
    by_name = rss_by_name(sample)
    assert by_name == {"com.apple.WebKit.WebContent": 5.0, "4": 1.0, "termihub": 1.0}
    assert list(by_name) == ["com.apple.WebKit.WebContent", "4", "termihub"]


def test_attribution_takes_services_the_app_is_responsible_for():
    owners = {10: 99, 11: 10, 12: 99, 13: 77, 14: 99}
    candidates = [
        (11, "com.apple.WebKit.WebContent", 50.0),  # app responsible
        (12, "com.apple.WebKit.GPU", 120.0),  # shared owner, started after the app
        (13, "com.apple.WebKit.WebContent", 120.0),  # someone else's
        (14, "com.apple.WebKit.Networking", 10.0),  # shared owner, older than the app
        (15, "Safari", 120.0),  # not a WebKit service
    ]
    owned = attribute_webkit_services(10, 100.0, candidates, owners.get)
    assert owned == [11, 12]


def test_attribution_without_a_foreign_responsible_owner_takes_only_direct():
    # The app is its own responsible process (a bundled app): only direct hits.
    owners = {10: 10, 11: 10, 12: 99}
    candidates = [(11, "com.apple.WebKit.WebContent", 1.0), (12, "com.apple.WebKit.GPU", 200.0)]
    assert attribute_webkit_services(10, 100.0, candidates, owners.get) == [11]


def test_responsible_pid_reads_the_real_api_on_macos_only():
    if sys.platform == "darwin":
        assert responsible_pid(os.getpid()) is not None
    else:
        assert responsible_pid(os.getpid()) is None


def test_sampler_sums_a_real_process_tree():
    child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"])
    try:
        sampler = ProcessTreeSampler(os.getpid())
        sample = sampler.sample()
        assert child.pid in sample.processes
        assert os.getpid() in sample.processes
        assert sample.rss > 0
        assert sample.rss == sum(sample.rss_by_pid.values())
        assert set(sample.rss_by_pid) == set(sample.processes)
    finally:
        child.kill()
        child.wait()


def test_a_process_tree_is_described_with_its_children_and_cpu_use():
    child = subprocess.Popen([sys.executable, "-c", "while True: pass"])
    try:
        text = describe_process_tree(os.getpid(), interval=0.5)
    finally:
        child.kill()
        child.wait()
    lines = text.splitlines()
    assert lines[0].startswith("  host: ")
    assert any(line.startswith(f"  {os.getpid()} ") for line in lines)
    (busy,) = [line for line in lines if line.startswith(f"  {child.pid} ")]
    assert f"(parent {os.getpid()})" in busy
    assert float(re.search(r"CPU (\d+)% now", busy).group(1)) > 0


def test_describing_a_process_that_is_gone_does_not_raise():
    child = subprocess.Popen([sys.executable, "-c", "pass"])
    child.wait()
    assert "not readable" in describe_process_tree(child.pid, interval=0)


# ── MT-LOCAL-32 flood rounds (#6353) ──────────────────────────────────────────


class _FloodDriver:
    """A terminal whose output tap is already truncated, as after a first flood."""

    def __init__(self) -> None:
        self.written = 10**6
        self.flooding = False
        self.typed: list[str] = []
        self.events: list[str] = []

    def read_terminal_output(self, tab_id: str) -> dict:
        if self.flooding:
            self.written += 20_000
        return {
            "written": self.written,
            "truncated": True,
            "writes": 1,
            "msSinceLastWrite": 0.0 if self.flooding else 1500.0,
        }

    def exists(self, testid: str) -> bool:
        return True

    def terminal_input(self, text: str, tab_id: str) -> None:
        self.typed.append(text)
        if text == "\x03":
            self.flooding = False
            self.events.append("ctrl-c")


class _FakeSampler:
    def __init__(self) -> None:
        self.reads = 0

    def sample(self) -> MemorySample:
        self.reads += 1
        return MemorySample(at=time.monotonic(), rss=100 + self.reads)


def _flood_suite(monkeypatch, driver: _FloodDriver):
    import test_output_flash_and_flood as flood

    monkeypatch.setattr(flood, "GROWTH_WINDOW", 0.05)
    monkeypatch.setattr(flood, "SAMPLE_INTERVAL", 0.01)
    suite = object.__new__(flood.TestOutputFlood)
    suite.driver = driver

    def wait(predicate, *, timeout=5.0, what=""):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            result = predicate()
            if result:
                return result
            time.sleep(0.005)
        raise AssertionError(f"timed out waiting for {what}")

    def run_command(command: str) -> None:
        driver.events.append(f"run {command}")
        driver.flooding = command == "yes"

    def wait_for_output(needle: str, *, tab_id: str, timeout: float) -> None:
        echoed = driver.typed[-1]
        assert needle not in echoed, "the typed command line must not match the needle"
        assert needle in echoed.replace("''", ""), "the shell's output must match it"
        driver.events.append(f"output {needle}")

    suite.wait = wait
    suite.run_command = run_command
    suite.wait_for_output = wait_for_output
    return suite


def test_a_second_flood_waits_for_new_output_although_the_tap_is_truncated(monkeypatch):
    driver = _FloodDriver()
    suite = _flood_suite(monkeypatch, driver)
    sampler = _FakeSampler()
    first = suite._flood("tab", sampler, 0.3, "WARMUP-STOPPED")
    second = suite._flood("tab", sampler, 0.3, "FLOOD-STOPPED")
    assert driver.events == [
        "run yes",
        "ctrl-c",
        "output WARMUP-STOPPED",
        "run yes",
        "ctrl-c",
        "output FLOOD-STOPPED",
    ]
    for round_ in (first, second):
        assert round_["written"] > 0
        assert round_["growth"] > 0  # the fake RSS rises on every sample
        assert round_["end"] - round_["start"] == round_["growth"]
    # The graded round's samples are its own, not the warm-up's.
    assert second["samples"][0].at > first["samples"][-1].at


def test_a_flood_that_never_starts_times_out_instead_of_sampling_old_output(monkeypatch):
    driver = _FloodDriver()
    suite = _flood_suite(monkeypatch, driver)
    suite.run_command = lambda command: None  # the typed `yes` never runs
    real_wait = suite.wait
    suite.wait = lambda predicate, *, timeout=5.0, what="": real_wait(
        predicate, timeout=0.1, what=what
    )
    with pytest.raises(AssertionError, match="the flood to start"):
        suite._flood("tab", _FakeSampler(), 0.3, "FLOOD-STOPPED")
