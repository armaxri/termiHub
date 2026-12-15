"""Per-device hands-on session preset of the product run (#7639).

``scripts/internal/product-run.sh --session mac|windows|pi`` runs only what needs
a person or a device on one progress page, so each maintainer session takes
about 30 minutes instead of a full run:

* product-run tests tagged ``@pytest.mark.hands_on(<session>, ...)``: the human
  steps (OS security sheets, Touch ID, typing a real host's password) and the
  hardware steps (physical serial adapter, Raspberry Pi, real RDP/VNC hosts, a
  second display), plus the steps they ``require``;
* the guided-manual tests (``@pytest.mark.manual``) for the session's platform.
  A guided test tagged ``hands_on`` runs only in the sessions it names.

The runner exports :data:`SESSION_ENV`; ``conftest`` deselects everything else
(:func:`session_selects`) and lets the guided tests run without a TTY, because
their prompts go to the progress page through :class:`PagePrompter` instead of
the console. Everything here is pure or works on an injectable
:class:`~.recorder.Recorder`, so the normal lane unit-tests it
(``tests/test_product_run_session.py``).
"""

from __future__ import annotations

import os
from typing import Any, Callable, Optional, Sequence

from .recorder import Recorder, safe_step_id

#: Environment variable the runner sets to the session name.
SESSION_ENV = "TERMIHUB_PRODUCT_RUN_SESSION"
#: The marker that puts a product-run test (or a guided test) into sessions.
HANDS_ON_MARKER = "hands_on"
#: Session name -> the guided-manual platform it selects (``None``: only tagged tests).
SESSION_PLATFORMS: dict[str, Optional[str]] = {"mac": "macos", "windows": "windows", "pi": None}
#: Session name -> the host platforms it can run on.
SESSION_HOSTS: dict[str, tuple[str, ...]] = {
    "mac": ("macos",),
    "windows": ("windows",),
    "pi": ("macos", "linux"),
}
#: The phase guided-manual prompts are listed under on the page.
GUIDED_PHASE = "Guided manual"


def parse_session(name: str) -> str:
    """Return the session name, or raise ``ValueError`` naming the valid ones."""
    session = (name or "").strip().lower()
    if session not in SESSION_PLATFORMS:
        raise ValueError(
            f"unknown hands-on session {name!r}: use one of {', '.join(SESSION_PLATFORMS)}"
        )
    return session


def session_from_env(environ: Optional[dict[str, str]] = None) -> Optional[str]:
    """The session the runner asked for, or ``None`` for a normal run."""
    value = (environ if environ is not None else os.environ).get(SESSION_ENV, "").strip()
    return parse_session(value) if value else None


def session_host_problem(session: str, platform: str) -> Optional[str]:
    """Why ``session`` cannot run on this ``platform`` (``macos``/``windows``/...), or ``None``."""
    hosts = SESSION_HOSTS[session]
    if platform in hosts:
        return None
    return (
        f"the {session} hands-on session runs on {' or '.join(hosts)}, "
        f"not on {platform}: start it on that machine"
    )


def session_selects(
    session: str,
    *,
    product_run: bool,
    manual: bool,
    hands_on: Optional[Sequence[str]],
    manual_platforms: Optional[Sequence[str]] = None,
) -> bool:
    """Whether a test belongs to ``session``.

    ``hands_on`` is the closest ``hands_on`` marker's sessions (``None`` when the
    test has none). A tag always decides; an untagged product-run test is
    automated and never part of a session; an untagged guided-manual test joins
    the session whose platform its ``manual(platforms=...)`` lists (none or
    ``"all"`` = every platform). Anything else is not a hands-on test.
    """
    if hands_on is not None:
        return session in hands_on
    if product_run or not manual:
        return False
    platform = SESSION_PLATFORMS[session]
    if platform is None:
        return False
    return not manual_platforms or "all" in manual_platforms or platform in manual_platforms


def marker_sessions(args: Sequence[Any]) -> tuple[str, ...]:
    """Validate a ``hands_on`` marker's positional sessions (raises ``ValueError``)."""
    if not args:
        raise ValueError("@pytest.mark.hands_on needs at least one session name")
    return tuple(parse_session(str(arg)) for arg in args)


class PagePrompter:
    """A :class:`~termihub_harness.manual.ManualPrompter` that asks on the progress page.

    In a hands-on session the guided-manual tests' prompts become human steps on
    the run's page (Done / It did not work / Skip), one step per prompt under the
    :data:`GUIDED_PHASE` phase, graded by the human. No TTY is needed.
    ``timeout`` without an answer, or an unattended run, counts as *skip*.
    """

    def __init__(
        self,
        recorder: Recorder,
        nodeid: str,
        *,
        timeout: float,
        unattended: bool = False,
        notify: Optional[Callable[[str, str], None]] = None,
        start: Optional[Callable[[], None]] = None,
    ) -> None:
        self._recorder = recorder
        self._nodeid = nodeid
        self._timeout = timeout
        self._unattended = unattended
        self._notify = notify
        self._start = start
        self._count = 0
        self._last_note: Optional[str] = None

    def step_id(self, n: int) -> str:
        """The page step id of this test's ``n``-th prompt."""
        test = self._nodeid.split("::", 1)[-1].replace("::", ".")
        return f"manual.{safe_step_id(test)}.{n}"

    def _ask(self, instruction: str, expected: str, screenshot: Optional[str]) -> tuple[str, str]:
        """Show one prompt; returns ``(result, note)`` with result done/failed/skip."""
        rec = self._recorder
        if not rec.status_path.is_file() and self._start is not None:
            self._start()
        self._count += 1
        step_id = self.step_id(self._count)
        rec.begin(step_id, instruction, phase=GUIDED_PHASE, expect=expected, node=self._nodeid)
        if screenshot:
            rec.evidence(step_id, f"screenshot: {screenshot}")
        if self._unattended:
            rec.end(step_id, "not-tested", reason="needs a human; unattended run")
            return "skip", "unattended run"
        token = rec.request_human(step_id, instruction, expected)
        if self._notify is not None:
            self._notify("termiHub hands-on session: your turn", instruction)
        answer = rec.wait_human(token, timeout=self._timeout)
        if answer is None:
            note = f"no answer within {self._timeout:.0f}s"
            rec.end(step_id, "not-tested", reason=note)
            return "skip", note
        result = str(answer.get("result", "done"))
        note = str(answer.get("note") or "").strip()
        rec.evidence(step_id, f"operator: {result}" + (f" ({note})" if note else ""))
        if result == "failed":
            rec.end(step_id, "fail", reason=note or "the operator reported it did not work",
                    graded_by="human")
        elif result == "skip":
            rec.end(step_id, "not-tested", reason=note or "the operator skipped it",
                    graded_by="human")
        else:
            result = "done"
            rec.end(step_id, "pass", graded_by="human")
        return result, note

    # -- the ManualPrompter interface -----------------------------------------
    def step(self, instruction: str, expected: str, *, screenshot: Optional[str] = None):
        from ..manual import ManualResult

        result, note = self._ask(instruction, expected, screenshot)
        self._last_note = note or None
        if result == "done":
            return ManualResult("pass")
        if result == "skip":
            return ManualResult("skip", note or None)
        return ManualResult("fail", note or None)

    def confirm(self, question: str) -> bool:
        """Done = yes; It did not work, Skip or no answer = no."""
        result, note = self._ask(question, "Done = yes, It did not work = no", None)
        self._last_note = note or None
        return result == "done"

    def reason(self, question: str, default: str) -> str:
        """The note typed with the last answer (the page asks for one), else ``default``."""
        return self._last_note or default
