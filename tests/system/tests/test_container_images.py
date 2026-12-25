"""Machinery tests for the test-image mirror, retried pulls (#7210) and the
ordered mirror fallback (#8819).

No container runtime: the pull and the sleep are fakes, so the retry policy,
the error classification and the reported message are checked directly.
"""

from __future__ import annotations

import re
import subprocess
from pathlib import Path

import pytest

from termihub_harness import container_images as ci

HUB_429 = (
    "Error response from daemon: toomanyrequests: You have reached your "
    "unauthenticated pull rate limit. https://www.docker.com/increase-rate-limit"
)


def _pulls(*results):
    calls = []
    queue = list(results)

    def pull():
        calls.append(1)
        return queue.pop(0) if queue else None

    return pull, calls


def test_alpine_comes_from_the_ecr_public_mirror():
    assert ci.ALPINE_3 == "public.ecr.aws/docker/library/alpine:3"
    assert ci.mirrored("alpine:3") == ci.ALPINE_3
    assert ci.mirrored("gcr.io/distroless/static") == "gcr.io/distroless/static"
    assert ci.registry_of(ci.ALPINE_3) == "public.ecr.aws"
    assert ci.registry_of("alpine:3") == "docker.io"


@pytest.mark.parametrize(
    ("message", "kind"),
    [
        (HUB_429, ci.RATE_LIMITED),
        ("429 Too Many Requests", ci.RATE_LIMITED),
        ("received unexpected HTTP status: 503 Service Unavailable", ci.TRANSIENT),
        ("net/http: TLS handshake timeout", ci.TRANSIENT),
        ("manifest unknown", ci.PERMANENT),
        ("repository sha256:a4290b5000c does not exist", ci.PERMANENT),
    ],
)
def test_classify_pull_error(message, kind):
    assert ci.classify_pull_error(message) == kind


def test_backoff_doubles_and_caps():
    assert [ci.backoff(n) for n in range(1, 7)] == [5, 10, 20, 40, 60, 60]


def test_retry_recovers_after_a_throttle():
    pull, calls = _pulls(HUB_429, HUB_429, None)
    slept = []
    assert ci.pull_with_retry(ci.ALPINE_3, pull, sleep=slept.append) is None
    assert len(calls) == 3
    assert slept == [5, 10]


def test_retry_reports_the_registry_and_rate_limit_after_the_last_attempt():
    pull, calls = _pulls(*[HUB_429] * 5)
    slept = []
    msg = ci.pull_with_retry("alpine:3", pull, attempts=3, sleep=slept.append)
    assert len(calls) == 3 and len(slept) == 2
    assert "registry docker.io rate-limited" in msg
    assert "429 Too Many Requests" in msg
    assert "3 attempts" in msg
    assert "toomanyrequests" in msg


def test_permanent_error_is_not_retried():
    pull, calls = _pulls("manifest unknown")
    slept = []
    msg = ci.pull_with_retry(ci.ALPINE_3, pull, sleep=slept.append)
    assert len(calls) == 1 and slept == []
    assert "not retryable" in msg


# --- Ordered mirror fallback (#8819, the harness twin of #8809) ---------------

ECR_DATA_LIMIT = (
    "Error response from daemon: received unexpected HTTP status: "
    "500: error from registry: Data limit exceeded"
)
REPO_ROOT = Path(__file__).resolve().parents[3]


def _rust_library_mirrors() -> list[str]:
    source = (REPO_ROOT / "crates/core/src/test_images.rs").read_text()
    body = re.search(r"pub const LIBRARY_MIRRORS: \[&str; \d+\] = \[(.*?)\];", source, re.S)
    assert body, "LIBRARY_MIRRORS not found in crates/core/src/test_images.rs"
    rust_mirror = re.search(r'pub const TEST_IMAGE_MIRROR: &str = "([^"]+)";', source)
    assert rust_mirror, "TEST_IMAGE_MIRROR not found in crates/core/src/test_images.rs"
    consts = {"TEST_IMAGE_MIRROR": rust_mirror.group(1)}
    items = [item.strip() for item in body.group(1).split(",") if item.strip()]
    return [consts[i] if i in consts else i.strip('"') for i in items]


def _shell_library_mirrors() -> list[str]:
    script = (REPO_ROOT / "scripts/internal/registry-mirror.sh").read_text()
    line = re.search(r"^LIBRARY_MIRRORS=\((.*)\)$", script, re.M)
    assert line, "LIBRARY_MIRRORS not found in scripts/internal/registry-mirror.sh"
    return re.findall(r'"([^"]+)"', line.group(1))


def test_mirror_list_is_the_rust_and_ci_list():
    assert list(ci.LIBRARY_MIRRORS) == [
        "public.ecr.aws/docker/library",
        "mirror.gcr.io/library",
        "docker.io/library",
    ]
    assert list(ci.LIBRARY_MIRRORS) == _rust_library_mirrors()
    assert list(ci.LIBRARY_MIRRORS) == _shell_library_mirrors()


def test_harness_images_are_listed_test_images():
    listed = [
        line.split("#", 1)[0].strip()
        for line in (REPO_ROOT / ".github/test-images.txt").read_text().splitlines()
    ]
    assert ci.ALPINE_3 in [line for line in listed if line]


def test_pull_sources_walks_the_mirrors_for_library_images():
    expected = [
        "public.ecr.aws/docker/library/alpine:3",
        "mirror.gcr.io/library/alpine:3",
        "docker.io/library/alpine:3",
    ]
    assert ci.pull_sources(ci.ALPINE_3) == expected
    assert ci.pull_sources("alpine:3") == expected
    assert ci.pull_sources("ghcr.io/org/tool:1") == ["ghcr.io/org/tool:1"]
    assert ci.pull_sources(f"{ci.TEST_IMAGE_MIRROR}/ns/img:1") == [
        f"{ci.TEST_IMAGE_MIRROR}/ns/img:1"
    ]


@pytest.mark.parametrize(
    "message",
    [ECR_DATA_LIMIT, "toomanyrequests: quota exceeded for this account"],
)
def test_data_limit_is_its_own_kind(message):
    assert ci.classify_pull_error(message) == ci.QUOTA_EXHAUSTED


class FakeRunner:
    """Stands in for :func:`subprocess.run`: answers each ``pull <ref>`` from a
    per-reference script of stderr texts (``None`` = success) and records every
    command."""

    def __init__(self, pulls: dict[str, list], tag_error: str | None = None):
        self.pulls = {ref: list(results) for ref, results in pulls.items()}
        self.tag_error = tag_error
        self.calls: list[list[str]] = []

    def __call__(self, args, **kwargs):
        self.calls.append(list(args))
        verb = args[1]
        if verb == "pull":
            queue = self.pulls.get(args[2], [])
            error = queue.pop(0) if queue else "manifest unknown"
        else:
            error = self.tag_error
        return subprocess.CompletedProcess(args, 1 if error else 0, "", error or "")

    def pulled(self) -> list[str]:
        return [call[2] for call in self.calls if call[1] == "pull"]

    def tags(self) -> list[list[str]]:
        return [call[1:] for call in self.calls if call[1] == "tag"]


def test_data_limited_ecr_falls_over_to_mirror_gcr_and_is_retagged():
    run = FakeRunner(
        {
            "public.ecr.aws/docker/library/alpine:3": [ECR_DATA_LIMIT],
            "mirror.gcr.io/library/alpine:3": [None],
        }
    )
    slept: list[float] = []
    assert ci.pull_image("docker", ci.ALPINE_3, run=run, sleep=slept.append) is None
    # One ECR attempt (a quota error is not retried there), no wait, then gcr.
    assert run.pulled() == [
        "public.ecr.aws/docker/library/alpine:3",
        "mirror.gcr.io/library/alpine:3",
    ]
    assert slept == []
    assert run.tags() == [["tag", "mirror.gcr.io/library/alpine:3", ci.ALPINE_3]]
    assert all(call[0] == "docker" for call in run.calls)


def test_first_source_success_needs_no_tag():
    run = FakeRunner({ci.ALPINE_3: [None]})
    assert ci.pull_image("podman", ci.ALPINE_3, run=run, sleep=lambda _: None) is None
    assert run.pulled() == [ci.ALPINE_3]
    assert run.tags() == []


def test_transient_source_is_retried_before_moving_on():
    run = FakeRunner(
        {
            ci.ALPINE_3: ["503 Service Unavailable"] * 3,
            "mirror.gcr.io/library/alpine:3": [None],
        }
    )
    slept: list[float] = []
    assert ci.pull_image("docker", ci.ALPINE_3, run=run, sleep=slept.append) is None
    assert run.pulled() == [ci.ALPINE_3] * 3 + ["mirror.gcr.io/library/alpine:3"]
    assert slept == [2, 4]


def test_every_source_failing_gives_one_message_naming_each_registry():
    run = FakeRunner(
        {
            ci.ALPINE_3: [ECR_DATA_LIMIT],
            "mirror.gcr.io/library/alpine:3": ["manifest unknown"],
            "docker.io/library/alpine:3": [HUB_429] * 3,
        }
    )
    msg = ci.pull_image("docker", ci.ALPINE_3, run=run, sleep=lambda _: None)
    assert msg is not None
    lines = msg.splitlines()
    assert lines[0].startswith(f"could not pull {ci.ALPINE_3} from any of its 3 source(s)")
    assert "registry-side failure" in lines[0]
    assert lines[1].startswith("  - public.ecr.aws/docker/library/alpine:3: ")
    assert "data/quota limit" in lines[1] and "Data limit exceeded" in lines[1]
    assert lines[2].startswith("  - mirror.gcr.io/library/alpine:3: ")
    assert "manifest unknown" in lines[2]
    assert lines[3].startswith("  - docker.io/library/alpine:3: ")
    assert "rate-limited" in lines[3]
    assert run.tags() == []


def test_a_failed_retag_is_reported():
    run = FakeRunner(
        {ci.ALPINE_3: [ECR_DATA_LIMIT], "mirror.gcr.io/library/alpine:3": [None]},
        tag_error="Error: no such image",
    )
    msg = ci.pull_image("docker", ci.ALPINE_3, run=run, sleep=lambda _: None)
    assert msg is not None and "could not tag it" in msg and "no such image" in msg


def test_a_hung_pull_counts_as_a_timeout():
    def run(args, **kwargs):
        raise subprocess.TimeoutExpired(args, kwargs["timeout"])

    msg = ci.pull_image("docker", ci.ALPINE_3, timeout=7, run=run, sleep=lambda _: None)
    assert msg is not None
    assert msg.count("docker pull timed out after 7s") == 3
