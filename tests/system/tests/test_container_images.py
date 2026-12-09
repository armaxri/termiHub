"""Machinery tests for the test-image mirror and retried pulls (#7210).

No container runtime: the pull and the sleep are fakes, so the retry policy,
the error classification and the reported message are checked directly.
"""

from __future__ import annotations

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
