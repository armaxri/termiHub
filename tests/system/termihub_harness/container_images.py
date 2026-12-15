"""Public container images for system tests, and pulls that survive registry
rate limits (#7210).

Mirrors ``crates/core/src/test_images.rs`` for the Python harness: test images come
from the Amazon ECR Public mirror of the Docker library
(``public.ecr.aws/docker/library``), which has no Docker Hub anonymous pull
limit, and :func:`pull_with_retry` retries a rate-limited (429) or transient
(5xx, timeout, reset) pull with exponential backoff before giving up with a
message that names the registry and the rate limit. The pull and the sleep are
injectable, so the policy is unit-tested without a container runtime
(``tests/test_container_images.py``).
"""

from __future__ import annotations

import re
import subprocess
import sys
import time
from typing import Callable, Optional

#: Registry path serving the Docker library images without Hub's pull limit.
TEST_IMAGE_MIRROR = "public.ecr.aws/docker/library"
#: ``alpine:3`` (busybox userland) from :data:`TEST_IMAGE_MIRROR`.
ALPINE_3 = f"{TEST_IMAGE_MIRROR}/alpine:3"

RATE_LIMITED = "rate_limited"
TRANSIENT = "transient"
PERMANENT = "permanent"

_TRANSIENT_TEXT = (
    "internal server error",
    "bad gateway",
    "service unavailable",
    "gateway timeout",
    "timeout",
    "timed out",
    "connection reset",
    "connection refused",
    "unexpected eof",
)


def mirrored(image: str) -> str:
    """Route a Docker Hub library short name through :data:`TEST_IMAGE_MIRROR`.

    A reference that already names a registry or namespace is returned as is.
    """
    return image if "/" in image else f"{TEST_IMAGE_MIRROR}/{image}"


def registry_of(image: str) -> str:
    """The registry host ``image`` pulls from (``docker.io`` for Hub names)."""
    first, sep, _ = image.partition("/")
    if sep and ("." in first or ":" in first or first == "localhost"):
        return first
    return "docker.io"


def classify_pull_error(message: str) -> str:
    """Classify a pull error as :data:`RATE_LIMITED`, :data:`TRANSIENT` or
    :data:`PERMANENT` from its text."""
    lower = message.lower()
    tokens = set(re.split(r"[^a-z0-9]+", lower))
    if (
        "429" in tokens
        or "toomanyrequests" in lower
        or "too many requests" in lower
        or "rate limit" in lower
    ):
        return RATE_LIMITED
    if tokens & {"500", "502", "503", "504"} or any(t in lower for t in _TRANSIENT_TEXT):
        return TRANSIENT
    return PERMANENT


def backoff(attempt: int, initial: float = 5.0, maximum: float = 60.0) -> float:
    """Delay after failed attempt ``attempt`` (1-based): doubled per retry, capped."""
    return min(initial * (2 ** min(max(attempt - 1, 0), 16)), maximum)


def describe_pull_failure(image: str, kind: str, attempts: int, error: str) -> str:
    """The message reported when a pull is given up."""
    registry = registry_of(image)
    tries = "1 attempt" if attempts == 1 else f"{attempts} attempts"
    if kind == RATE_LIMITED:
        return (
            f"could not pull {image}: registry {registry} rate-limited the pull "
            f"(429 Too Many Requests) on all {tries} — an anonymous pull limit, not a "
            f"code failure; pull test images through {TEST_IMAGE_MIRROR} "
            f"(termihub_harness/container_images.py). Last error: {error}"
        )
    if kind == TRANSIENT:
        return (
            f"could not pull {image}: registry {registry} kept failing with a transient "
            f"error over {tries} (registry outage?). Last error: {error}"
        )
    return f"could not pull {image} from registry {registry} ({tries}; not retryable): {error}"


def pull_with_retry(
    image: str,
    pull: Callable[[], Optional[str]],
    *,
    attempts: int = 5,
    sleep: Callable[[float], None] = time.sleep,
) -> Optional[str]:
    """Run ``pull`` (``None`` on success, else the error text) with retries.

    Returns ``None`` on success, else :func:`describe_pull_failure`'s message.
    """
    attempt = 1
    while True:
        error = pull()
        if error is None:
            return None
        kind = classify_pull_error(error)
        if kind == PERMANENT or attempt >= max(attempts, 1):
            return describe_pull_failure(image, kind, attempt, error)
        delay = backoff(attempt)
        print(
            f"pull {image} failed (attempt {attempt}/{attempts}): {error}; retrying in {delay}s",
            file=sys.stderr,
        )
        sleep(delay)
        attempt += 1


def pull_image(runtime: str, image: str, *, timeout: float = 300) -> Optional[str]:
    """``<runtime> pull image`` with :func:`pull_with_retry`; ``None`` on success."""

    def once() -> Optional[str]:
        try:
            done = subprocess.run(
                [runtime, "pull", image], capture_output=True, text=True, timeout=timeout
            )
        except subprocess.TimeoutExpired:
            return f"{runtime} pull timed out after {timeout}s"
        if done.returncode == 0:
            return None
        return done.stderr.strip()[-300:] or f"{runtime} pull exited {done.returncode}"

    return pull_with_retry(image, once)
