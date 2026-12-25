"""Public container images for system tests, and pulls that survive registry
rate limits (#7210) and data limits (#8819).

Mirrors ``crates/core/src/test_images.rs`` for the Python harness: test images come
from the Amazon ECR Public mirror of the Docker library
(``public.ecr.aws/docker/library``), which has no Docker Hub anonymous pull
limit, and :func:`pull_with_retry` retries a rate-limited (429) or transient
(5xx, timeout, reset) pull with exponential backoff before giving up with a
message that names the registry and the rate limit.

ECR Public does have a data limit (``500: Data limit exceeded``), so
:func:`pull_image` walks :data:`LIBRARY_MIRRORS` in order — ECR Public,
``mirror.gcr.io``, Docker Hub — like the Rust helpers and
``scripts/internal/registry-mirror.sh test-images`` (#8809). A quota error moves
on to the next source at once, a mirror's copy is re-tagged as the requested
reference, and when every source fails one message lists each registry and its
error. The list is the Rust ``LIBRARY_MIRRORS`` constant; a unit test keeps this
copy and the shell script's equal to it. The runner and the sleep are injectable,
so the policy is unit-tested without a container runtime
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

#: Registry paths that serve the Docker library images, in the order a pull
#: tries them (#8809, #8819). Must equal ``LIBRARY_MIRRORS`` in
#: ``crates/core/src/test_images.rs`` and in ``scripts/internal/registry-mirror.sh``
#: (``tests/test_container_images.py`` checks both).
LIBRARY_MIRRORS = (TEST_IMAGE_MIRROR, "mirror.gcr.io/library", "docker.io/library")

RATE_LIMITED = "rate_limited"
#: The registry refuses to serve more data for now (ECR Public's ``Data limit
#: exceeded``). Retrying the same registry cannot help; the next mirror can.
QUOTA_EXHAUSTED = "quota_exhausted"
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


def pull_sources(image: str) -> list[str]:
    """The references to pull, in order, for ``image``.

    A Docker library image — a short name (``alpine:3``) or one directly under
    :data:`TEST_IMAGE_MIRROR` — is tried on every registry in
    :data:`LIBRARY_MIRRORS`; any other reference has only itself to try.
    """
    if "/" not in image:
        name: Optional[str] = image
    else:
        prefix = f"{TEST_IMAGE_MIRROR}/"
        rest = image[len(prefix) :] if image.startswith(prefix) else ""
        name = rest if rest and "/" not in rest else None
    if name is None:
        return [image]
    return [f"{mirror}/{name}" for mirror in LIBRARY_MIRRORS]


def registry_of(image: str) -> str:
    """The registry host ``image`` pulls from (``docker.io`` for Hub names)."""
    first, sep, _ = image.partition("/")
    if sep and ("." in first or ":" in first or first == "localhost"):
        return first
    return "docker.io"


def classify_pull_error(message: str) -> str:
    """Classify a pull error as :data:`QUOTA_EXHAUSTED`, :data:`RATE_LIMITED`,
    :data:`TRANSIENT` or :data:`PERMANENT` from its text."""
    lower = message.lower()
    tokens = set(re.split(r"[^a-z0-9]+", lower))
    # Checked before the codes: ECR wraps its quota error in a 500.
    if "data limit exceeded" in lower or "quota exceeded" in lower:
        return QUOTA_EXHAUSTED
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
    if kind == QUOTA_EXHAUSTED:
        return (
            f"could not pull {image}: registry {registry} refused the pull with a data/quota "
            f"limit ({tries}; not retryable on this registry). Last error: {error}"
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
    initial: float = 5.0,
    maximum: float = 60.0,
) -> Optional[str]:
    """Run ``pull`` (``None`` on success, else the error text) with retries.

    A permanent or quota error gives up at once. Returns ``None`` on success,
    else :func:`describe_pull_failure`'s message.
    """
    attempt = 1
    while True:
        error = pull()
        if error is None:
            return None
        kind = classify_pull_error(error)
        if kind in (PERMANENT, QUOTA_EXHAUSTED) or attempt >= max(attempts, 1):
            return describe_pull_failure(image, kind, attempt, error)
        delay = backoff(attempt, initial, maximum)
        print(
            f"pull {image} failed (attempt {attempt}/{attempts}): {error}; retrying in {delay}s",
            file=sys.stderr,
        )
        sleep(delay)
        attempt += 1


#: Retry policy for one source of a mirror walk: three attempts waiting 2 s and
#: 4 s, the same as the Rust ``PullPolicy::per_source``, so a dead registry set
#: fails within minutes, not after 15 retries.
PER_SOURCE_ATTEMPTS = 3
PER_SOURCE_INITIAL_BACKOFF = 2.0
PER_SOURCE_MAX_BACKOFF = 8.0


def describe_mirror_failure(image: str, failures: list[tuple[str, str]]) -> str:
    """The message reported when every source of a mirror walk failed: the image,
    then each source tried, in order, and why it failed."""
    lines = [
        f"could not pull {image} from any of its {len(failures)} source(s) — a "
        "registry-side failure, not a code failure "
        "(termihub_harness/container_images.py, LIBRARY_MIRRORS):"
    ]
    lines += [f"  - {source}: {reason}" for source, reason in failures]
    return "\n".join(lines)


def pull_from_mirrors(
    image: str,
    pull: Callable[[str], Optional[str]],
    *,
    sleep: Callable[[float], None] = time.sleep,
) -> tuple[Optional[str], Optional[str]]:
    """Pull ``image`` from the first of its :func:`pull_sources` that works.

    ``pull(source)`` returns ``None`` on success, else the error text. Each
    source is retried with the per-source policy; any failure of one source moves
    on to the next. Returns ``(source, None)`` with the reference that was pulled,
    or ``(None, message)`` with :func:`describe_mirror_failure`'s message.
    """
    failures: list[tuple[str, str]] = []
    for source in pull_sources(image):
        reason = pull_with_retry(
            source,
            lambda source=source: pull(source),
            attempts=PER_SOURCE_ATTEMPTS,
            sleep=sleep,
            initial=PER_SOURCE_INITIAL_BACKOFF,
            maximum=PER_SOURCE_MAX_BACKOFF,
        )
        if reason is None:
            return source, None
        print(
            f"pull {image}: source {source} failed, trying the next one: {reason}",
            file=sys.stderr,
        )
        failures.append((source, reason))
    return None, describe_mirror_failure(image, failures)


#: Runs one runtime command; :func:`subprocess.run`'s signature.
Runner = Callable[..., "subprocess.CompletedProcess[str]"]


def pull_image(
    runtime: str,
    image: str,
    *,
    timeout: float = 120,
    run: Runner = subprocess.run,
    sleep: Callable[[float], None] = time.sleep,
) -> Optional[str]:
    """Make ``image`` present for ``runtime`` (``docker`` or ``podman``).

    Pulls it through :func:`pull_from_mirrors` and, when a mirror served it,
    tags that copy as ``image`` so callers use the reference they asked for.
    ``timeout`` bounds each pull attempt. Returns ``None`` on success, else the
    message naming every registry tried and its error.
    """

    def command(args: list[str], what: str) -> Optional[str]:
        try:
            done = run([runtime, *args], capture_output=True, text=True, timeout=timeout)
        except subprocess.TimeoutExpired:
            return f"{runtime} {what} timed out after {timeout}s"
        if done.returncode == 0:
            return None
        return (done.stderr or "").strip()[-300:] or f"{runtime} {what} exited {done.returncode}"

    source, failure = pull_from_mirrors(
        image, lambda ref: command(["pull", ref], "pull"), sleep=sleep
    )
    if source is None:
        return failure
    if source != image:
        error = command(["tag", source, image], "tag")
        if error is not None:
            return f"pulled {image} from {source} but could not tag it as {image}: {error}"
    return None
