"""Product run: tunnel and service rows offer Start / Stop and say their state (#5852, #8114).

The live grade is hand-triggered only (``scripts/internal/product-run.sh``;
deselected without ``--product-run``). The UI review of run
``20261123T215628Z`` found tunnel and service rows whose grey dot did not say
what it meant. Since #8114 a service row is the shared Connections row: its
accessible name says its state (Stopped, Running, Error), and its one run
control shows beside the "…" while the row is pointed at, as a connection's
Connect does. The other actions (Edit, Duplicate, Delete, …) are its menu's.

One fresh profile: an SSH connection that is never connected, a tunnel on it
saved without starting, and an HTTP service that is started and stopped from
its row.

The ``test_grade_*`` functions grade fixed inputs without an app and run in the
normal lane.
"""

from __future__ import annotations

import sys

import pytest

from termihub_harness import (
    ConnectionsUi,
    EmbeddedServicesUi,
    SidebarUi,
    SystemTest,
    unique_name,
)
from termihub_harness.product_run import ProductRunUi
from termihub_harness.product_run.row_controls import (
    ROW_ACTIONS_CLASS,
    row_control_problems,
    row_state,
)

HOVER = f"ui-btn connection-tree__connect {ROW_ACTIONS_CLASS}"


# ── app-free grade tests ──────────────────────────────────────────────────
def _grade(kind: str, state, controls: list[str], classes=None):
    return row_control_problems(
        kind,
        "row",
        state=state,
        run_labels=controls,
        run_classes=[HOVER] * len(controls) if classes is None else classes,
    )


def test_row_state_reads_the_accessible_name():
    assert row_state("Docs, Running", "Docs") == "Running"
    assert row_state("Docs", "Docs") is None
    assert row_state(None, "Docs") is None


def test_grade_stopped_tunnel_with_start_passes():
    assert _grade("tunnel", "Stopped", ["Start"]) == []
    assert _grade("tunnel", "Running", ["Stop"]) == []
    assert _grade("tunnel", "Error", ["Retry"]) == []


def test_grade_service_states_pass():
    assert _grade("server", "Stopped", ["Start"]) == []
    assert _grade("server", "Running", ["Stop"]) == []
    assert _grade("server", "Error", ["Retry"]) == []


def test_grade_control_shown_at_rest_fails():
    problems = _grade("tunnel", "Stopped", ["Start"], classes=["ui-btn"])
    assert problems == ["row: the run control shows at rest, not beside the …"]


def test_grade_missing_control_fails():
    problems = _grade("server", "Stopped", [])
    assert problems == ["row: expected one run control on the row, found []"]


def test_grade_wrong_control_for_state_fails():
    problems = _grade("tunnel", "Running", ["Start"])
    assert problems == ["row: a 'Running' row offers 'Start', not 'Stop'"]


def test_grade_stopping_offers_no_second_stop():
    assert _grade("tunnel", "Stopping", []) == []
    assert _grade("server", "Stopping", ["Stop"]) == [
        "row: a 'Stopping' row offers ['Stop'], not nothing"
    ]


def test_grade_giving_up_a_start_is_not_a_stop():
    # One deed, one word (#8501): a start that has not happened yet is "Don't start".
    assert _grade("server", "Starting", ["Don't start"]) == []
    assert _grade("server", "Waiting", ["Don't start"]) == []
    assert _grade("server", "Starting", ["Cancel start"]) != []
    assert _grade("server", "Waiting", ["Cancel waiting"]) != []
    assert _grade("server", "Starting", ["Stop"]) != []


def test_grade_not_reachable_stop_says_when():
    assert _grade("tunnel", "Offline", ["Stop when back"]) == []
    assert _grade("server", "Offline", ["Stop"]) == [
        "row: a 'Offline' row offers 'Stop', not 'Stop when back'"
    ]


def test_grade_unnamed_state_fails():
    assert _grade("tunnel", None, ["Start"]) == ["row: the row's name does not say its state"]


def test_grade_connection_words_on_a_tunnel_fail():
    problems = _grade("tunnel", "Disconnected", ["Start"])
    assert problems == ["row: the row says 'Disconnected', not a known state"]


# ── live grade ────────────────────────────────────────────────────────────
@pytest.mark.product_run
@pytest.mark.integration
@pytest.mark.skipif(sys.platform.startswith("win"), reason="uses POSIX paths")
class TestProductRunTunnelServiceControls(
    ProductRunUi, EmbeddedServicesUi, SidebarUi, ConnectionsUi, SystemTest
):
    phase = "Tunnel and service run controls"
    request_timeout = 90.0

    tag = unique_name("pr").split("-")[-1]
    ids: dict[str, str] = {}

    def _grade_row(self, kind: str, item_id: str, name: str) -> str:
        """Grade one row pointed at; return the state its name says."""
        row = f"{kind}-item-{item_id}"
        state = row_state(self.driver.get_attribute(row, "aria-label"), name)
        self.driver.force_hover(row)
        try:
            buttons = self.driver.measure_element(f"{kind}-row-{item_id}", "buttons").get(
                "items", []
            )
        finally:
            self.driver.force_hover(None)
        # A running service's Copy address (#8416) is a second action, not a run control.
        others = {row, f"{kind}-more-{item_id}", f"{kind}-copy-address-{item_id}"}
        run = [b for b in buttons if b.get("visible") and b.get("testId") not in others]
        labels = [b.get("label") for b in run]
        classes = [self.driver.get_attribute(b["testId"], "class") for b in run if b.get("testId")]
        self.evidence(f"{kind} {item_id}: state {state!r}; run controls {labels}")
        problems = row_control_problems(
            kind, f"{kind} row", state=state, run_labels=labels, run_classes=classes
        )
        assert not problems, problems
        return state or ""

    def test_10_tunnel_row(self):
        t = self.tag
        with self.step(
            "row-controls.tunnel",
            "A stopped tunnel row says Stopped and offers Start beside its … on hover",
            expect="the Services sidebar: 'Controls tunnel …' on one line with its icon and "
            "its name, no mark; pointed at, a Play (Start) button and the … show on the "
            "right (#5852, #8114)",
        ):
            ssh = f"pr-ctl-ssh-{t}"
            self.switch_to_connections_sidebar()
            self.create_ssh_connection(
                ssh, host="127.0.0.1", port=22, username="controls", connect=False
            )
            self.wait(lambda: self.find_connection(ssh) is not None, what="the SSH connection")
            name = f"Controls tunnel {t}"
            self.open_services_sidebar()
            self.choose_new_service("tunnel-local")
            self.wait(lambda: self.driver.exists("tunnel-editor-name"), what="the tunnel editor")
            self.driver.type("tunnel-editor-name", name)
            self.wait(
                lambda: self._try_select("tunnel-editor-ssh-connection", ssh),
                what="the SSH connection option",
            )
            self.driver.type("tunnel-editor-local-port", str(self.free_port()))
            self.driver.type("tunnel-editor-remote-host", "db.internal")
            self.driver.type("tunnel-editor-remote-port", "5432")
            self.driver.click("tunnel-editor-save")
            tunnel = self.wait(
                lambda: next(
                    (x for x in self.driver.get_state("tunnels") or [] if x.get("name") == name),
                    None,
                ),
                what="the tunnel to save",
            )
            self.ids["tunnel"] = tunnel["id"]
            self.open_services_sidebar()
            row = f"tunnel-item-{tunnel['id']}"
            self.wait(lambda: self.driver.exists(row), what="the tunnel row")
            assert self._grade_row("tunnel", tunnel["id"], name) == "Stopped"
            self.shot(label="tunnel")

    def test_20_service_row_start_stop(self):
        t = self.tag
        with self.step(
            "row-controls.service",
            "A service row starts and stops from its run control; it says Stopped, then Running",
            expect="the Services sidebar: 'Controls service …' on one line with a green dot "
            "after its name; pointed at, a Stop (filled square) button and the … show on "
            "the right (#5852, #8114)",
        ):
            name = f"Controls service {t}"
            server = self.create_server(name, proto="http", port=self.free_port())
            sid = server["id"]
            self.ids["server"] = sid
            self.wait(lambda: self.driver.exists(f"server-item-{sid}"), what="the service row")
            assert self._grade_row("server", sid, name) == "Stopped"
            self.start_server(sid)
            self.wait(
                lambda: self.driver.get_attribute(f"server-item-{sid}", "aria-label")
                == f"{name}, Running",
                what="the row to say Running",
            )
            assert self._grade_row("server", sid, name) == "Running"
            self.shot(label="service-running")
            self.stop_server(sid)
            self.wait(
                lambda: self.driver.get_attribute(f"server-item-{sid}", "aria-label")
                == f"{name}, Stopped",
                what="the row to say Stopped",
            )
            assert self._grade_row("server", sid, name) == "Stopped"
