"""Operator-interaction helpers for guided-manual tests (issue #914).

``ManualUi`` is the bridge between the automatable harness setup and the
irreducibly-manual step. A guided test launches the app and builds its state
through the usual ``*Ui`` mixins, then calls :meth:`manual_step` /
:meth:`manual_confirm` / :meth:`manual_observe` for the human part. Each prompt
goes to the console, the operator answers pass/fail/skip, and the interaction is
recorded into the session report (written by ``conftest`` at the end).

The skip-by-default policy lives in ``conftest`` (collection adds a skip marker
unless ``--manual`` + a TTY are present), so by the time a helper here runs the
session is interactive. The helpers still degrade gracefully — a missing report
collector just means "don't record", and :meth:`manual_observe` only attaches a
screenshot once the bridge gains the verb from #900.
"""

from __future__ import annotations

import datetime
from typing import ClassVar, Optional

import pytest

from ..manual import ManualPrompter, ManualRecord, ManualResult, ManualSession
from .base import HarnessMixin


def _session_prompter(nodeid: str):
    """The progress-page prompter in a hands-on product-run session (#7639), else ``None``.

    Imported lazily: a normal guided run never loads the product-run package.
    """
    from ..product_run.recorder import recorder_from_env, unattended
    from ..product_run.session import PagePrompter, session_from_env

    recorder = recorder_from_env()
    if session_from_env() is None or recorder is None:
        return None
    from ..product_run.config import load_inputs
    from ..product_run.ui import HUMAN_TIMEOUT, notify_operator

    def start() -> None:
        recorder.start(run_id=recorder.run_dir.name, inputs=load_inputs().summary(), profile={})

    return PagePrompter(
        recorder,
        nodeid,
        timeout=HUMAN_TIMEOUT,
        unattended=unattended(),
        notify=notify_operator,
        start=start,
    )


class ManualUi(HarnessMixin):
    """Console prompts for the human step of a guided-manual test."""

    _manual_prompter: ClassVar[ManualPrompter]
    _manual_session: ClassVar[Optional[ManualSession]]
    _manual_nodeid: str

    @pytest.fixture(autouse=True)
    def _manual_ui(self, request: pytest.FixtureRequest):
        """Bind the prompter, the session collector, and this test's node id.

        Autouse on the mixin, so any suite that opts into ``ManualUi`` gets the
        helpers wired without per-test boilerplate. The collector is shared
        across the run via ``config`` (set in ``conftest.pytest_configure``); if
        it is absent (e.g. an isolated unit test of the mixin) recording is a
        no-op.
        """
        self._manual_prompter = _session_prompter(request.node.nodeid) or ManualPrompter()
        self._manual_session = getattr(request.config, "_manual_session", None)
        self._manual_nodeid = request.node.nodeid
        yield

    # ── Operator verbs ───────────────────────────────────────────────────────
    def manual_step(self, instruction: str, expected: str) -> None:
        """Ask the operator to perform a step and confirm the expected result.

        Prints the instruction + expected result, waits for the operator to act,
        then records pass/fail/skip. A *fail* raises ``AssertionError`` (the test
        fails); a *skip* raises ``pytest.skip``.
        """
        result = self._manual_prompter.step(instruction, expected)
        self._record("step", instruction, expected, result)
        self._enforce(result, instruction)

    def manual_step_optional(self, instruction: str, expected: str, *, skip_reason: str) -> bool:
        """Like :meth:`manual_step`, but a *skip* lets the test go on (#7378).

        For a step the operator may not be able to do (it needs a second
        device, say) while the steps after it still can run. Returns ``True``
        when the operator passed it; on a *skip* the operator may type why
        (Enter keeps ``skip_reason``), the step is recorded as skipped with a
        ``not tested: <reason>`` note, and it returns ``False`` so the test can
        adapt its next instruction. A *fail* still raises ``AssertionError``.
        """
        result = self._manual_prompter.step(instruction, expected)
        if result.status == "skip":
            why = self._manual_prompter.reason("why not tested?", skip_reason)
            result = ManualResult("skip", f"not tested: {why}")
        self._record("step", instruction, expected, result)
        if result.status == "skip":
            return False
        self._enforce(result, instruction)
        return True

    def manual_confirm(self, question: str) -> bool:
        """Ask a yes/no question and return the answer (also recorded)."""
        answer = self._manual_prompter.confirm(question)
        result = ManualResult("pass" if answer else "fail")
        self._record("confirm", question, "operator answers yes", result)
        return answer

    def manual_observe(
        self,
        instruction: str,
        expected: str,
        *,
        label: Optional[str] = None,
        screenshot: bool = False,
        evidence: Optional[str] = None,
    ) -> None:
        """Confirm a result the harness already produced — no operator action.

        Use this (not :meth:`manual_step`) whenever the harness performed the
        work and the operator only *looks* — e.g. "termiHub issued Open in
        VS Code; confirm it opened". The prompt is framed as an observation
        ("Look at the result…") rather than an action.

        ``screenshot`` is **opt-in and off by default**: observe steps almost
        always run right after the app hands off to an external app, which on
        macOS leaves termiHub's window occluded — and the bridge snapshot verb
        (#900) then blocks until it times out (~10 s), stalling the operator for
        no benefit. Pass ``screenshot=True`` only where a capture is both
        reliable and worth the wait; it saves a PNG under the artifacts dir and
        references its path (never the raw data URL).

        ``evidence`` is the path of an image the harness already saved — e.g.
        a native window capture or contact sheet (#4937), which shows the GPU
        canvas the DOM screenshot cannot. It is shown and recorded in place of
        a bridge screenshot.
        """
        shot = evidence or (self._capture_screenshot(label) if screenshot else None)
        result = self._manual_prompter.step(instruction, expected, screenshot=shot)
        self._record("observe", instruction, expected, result, screenshot=shot)
        self._enforce(result, instruction)

    # ── Internals ────────────────────────────────────────────────────────────
    def _capture_screenshot(self, label: Optional[str]) -> Optional[str]:
        """Persist a bridge screenshot for this observation; return its file path.

        Delegates to :func:`artifacts.save_manual_screenshot`, which writes a PNG
        under the per-test artifacts dir and returns its path — never the raw
        ``data:image/png;base64,…`` URL the bridge produces (#900), which would
        flood the operator console and the report. Returns ``None`` when the
        bridge has no screenshot verb (older app) or capture fails.
        """
        from ..artifacts import save_manual_screenshot

        path = save_manual_screenshot(self.driver, self._manual_nodeid, label=label)
        return str(path) if path is not None else None

    def _record(
        self,
        kind: str,
        instruction: str,
        expected: str,
        result: ManualResult,
        *,
        screenshot: Optional[str] = None,
    ) -> None:
        if self._manual_session is None:
            return
        self._manual_session.add(
            ManualRecord(
                nodeid=self._manual_nodeid,
                kind=kind,
                instruction=instruction,
                expected=expected,
                status=result.status,
                note=result.note,
                timestamp=datetime.datetime.now(datetime.timezone.utc).isoformat(),
                screenshot=screenshot,
            )
        )

    @staticmethod
    def _enforce(result: ManualResult, instruction: str) -> None:
        if result.status == "skip":
            pytest.skip(f"operator skipped: {instruction}")
        if result.status == "fail":
            suffix = f" — {result.note}" if result.note else ""
            raise AssertionError(f"operator marked FAIL: {instruction}{suffix}")
