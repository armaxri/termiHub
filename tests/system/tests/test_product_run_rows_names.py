"""Product run: list rows show names, not settings (#5757).

Hand-triggered only (``scripts/internal/product-run.sh``; deselected without
``--product-run``). The maintainer's rule (docs/copy-style.md -> "List rows:
names, not settings"): a sidebar or list row shows the name the user gave the
item, its short description when one is set, and only state markers that need
attention. Configuration and history (trigger, target, step previews, the last
run, tags) are in the row's tooltip, which is also the row's accessible
description.

One fresh profile with a saved local-shell connection, a macro with a
description and tags, an on-output-match workflow with a description and
tags, and a schedule left off. Each row's visible text must be its name,
description and markers only; the settings must be in its tooltip.

#5770 extends the grade to the other lists: a tunnel (its forwarding, SSH
connection and host), a service (its protocol, address and folder; both also
say their state and what they are for in plain words, #6028), a
workspace (its tab count) and a remote agent (its address), each with a
description. None of them is started or connected; the rows are graded at
rest.

#5769 adds a connection saved on a remote agent: the run's locally built agent
is deployed to the native sshd and connected, and a shell definition with a
description is saved on it; its row in the Remote Agents tree must show its
name and the description muted under it, and the search must find it by the
description.

#5789 adds the Network Tools monitor row (its name and description; the URL,
method and interval in the tooltip; "Stopped, last check failed" with a grey
dot once stopped after a failed check, #6215, #6249) and the Plugins sidebar row of a seeded fixture plugin
(its name and the plugin's own description; version, author and id in the
tooltip). The plugin is seeded
last: it restarts the app.
"""

from __future__ import annotations

import sys

import pytest

from termihub_harness import (
    AgentUi,
    ConnectionsUi,
    EmbeddedServicesUi,
    NetworkToolsUi,
    PasswordPromptUi,
    PluginsUi,
    SettingsUi,
    SidebarUi,
    SystemTest,
    TabsUi,
    TerminalUi,
    WorkflowUi,
    unique_name,
)
from termihub_harness.product_run import ProductRunUi
from termihub_harness.product_run.agent_deploy import AgentDeployUi, reap_agents_under
from termihub_harness.product_run.automation_schedules import schedule_row_problems
from termihub_harness.product_run.automation_steps import AutomationPhaseUi
from termihub_harness.product_run.editor_layout import TUNNEL_ACTIONS, measure_editor_footer
from termihub_harness.product_run.grades import row_leftover_text, tunnel_editor_primary_problems
from termihub_harness.product_run.ssh_steps import SshPhaseUi
from termihub_harness.ui.embedded_services import served_folder

#: The startup "Restore previous session?" prompt, and its ConfirmDialog test-id base.
SESSION_RESTORE = "session-restore-dialog"
SESSION_RESTORE_BASE = "session-restore"

pytestmark = [
    pytest.mark.product_run,
    pytest.mark.integration,
    pytest.mark.skipif(sys.platform.startswith("win"), reason="uses POSIX shell quoting"),
]


#: Save Current on the Workspaces toolbar (in its "…" menu when narrow, #4824).
WORKSPACE_SAVE_CURRENT = "workspace-save-current-btn"
WORKSPACE_OVERFLOW = "workspace-toolbar-overflow"
WORKSPACE_SAVE_DIALOG = "save-workspace-dialog"


class TestProductRunRowsNames(
    ProductRunUi,
    AgentDeployUi,
    SshPhaseUi,
    AutomationPhaseUi,
    EmbeddedServicesUi,
    NetworkToolsUi,
    PluginsUi,
    AgentUi,
    WorkflowUi,
    SettingsUi,
    TerminalUi,
    TabsUi,
    SidebarUi,
    ConnectionsUi,
    PasswordPromptUi,
    SystemTest,
):
    phase = "Rows show names"
    request_timeout = 90.0

    tag = unique_name("pr").split("-")[-1]
    ids: dict[str, str] = {}

    def _grade_row(self, row: str, allowed: list[str], settings: list[str]) -> None:
        """The row shows only ``allowed`` text; each of ``settings`` is in its tooltip."""
        text = self.row_text(row)
        tip = self.row_tooltip(row)
        self.evidence(f"{row}: row {text!r}; tooltip {tip!r}")
        left = row_leftover_text(text, allowed)
        assert left == "", f"{row} shows settings text on the row: {left!r}"
        for setting in settings:
            assert setting not in text, f"{row}: {setting!r} is on the row"
            assert setting in tip, f"{row}: {setting!r} is not in the tooltip {tip!r}"

    # ── fixtures ─────────────────────────────────────────────────────────────
    def test_00_items(self):
        t = self.tag
        with self.step(
            "rows-names.items",
            "A saved connection, a macro, a triggered workflow and a schedule, each named",
            expect="the Automations sidebar listing 'Answer rows' (description 'Replies on "
            "match'), with an Armed marker",
        ):
            # For the remote-agent row later in this class.
            self.enable_experimental_features()
            local = f"pr-rows-local-{t}"
            self.switch_to_connections_sidebar()
            self.create_local_connection(local, description="Scratch shell")
            self.ids["conn_name"] = local
            self.ids["conn"] = self.require_connection(local)["id"]

            self.ids["macro"] = self.create_macro(
                f"Rows macro {t}", [f"echo PR_ROWS_MACRO_{t}\\r"]
            )
            self.edit_automation(self.ids["macro"])
            self.driver.type("automation-editor-description", "Checks the release")
            self.set_tags("ops")
            self.save_editor()
            self.wait(
                lambda: (self.macro(self.ids["macro"]) or {}).get("description")
                == "Checks the release",
                what="the macro description to save",
            )

            self.author_workflow(f"Answer rows {t}", [
                ("send-command", {"step-command": f"echo PR_ROWS_ANSWER_{t}"}),
            ])
            self.driver.type("automation-editor-description", "Replies on match")
            self.set_tags("deploy")
            self.set_output_match_trigger(self.ids["conn"], f"PR_ROWS_FIRE_{t}")
            self.save_workflow()
            self.ids["workflow"] = self.workflow_id(f"Answer rows {t}")

            self.ids["schedule"] = self.schedule_automation(
                self.ids["macro"], f"Rows schedule {t}", self.ids["conn"],
                description="Smoke-tests the build",
            )
            self.show_automations()

    # ── rows ─────────────────────────────────────────────────────────────────
    def test_10_connection_row(self):
        with self.step(
            "rows-names.connection",
            "A connection row shows its name and description: no host, user, port or type text",
            expect="the Connections sidebar: the 'pr-rows-local-…' row shows its icon, its "
            "name and 'Scratch shell' muted under it, nothing else (#5757)",
        ):
            self.require("rows-names.items")
            self.switch_to_connections_sidebar()
            row = f"connection-item-{self.ids['conn']}"
            text = self.row_text(row)
            self.evidence(f"connection row {text!r}")
            left = row_leftover_text(text, [self.ids["conn_name"], "Scratch shell"])
            assert left == "", f"the connection row shows more than its name: {left!r}"
            desc = self.driver.get_text(f"connection-description-{self.ids['conn']}").strip()
            assert desc == "Scratch shell", f"the connection description reads {desc!r}"  # unbound: the description this step typed
            self.switch_to_connections_sidebar()
            self.driver.type("connection-filter-input", "scratch")
            self.wait(lambda: self.driver.exists(row), what="the row found by its description")
            self.driver.type("connection-filter-input", "")
            self.shot(label="connection")

    def test_20_macro_row(self):
        t = self.tag
        with self.step(
            "rows-names.macro",
            "A macro row shows its name and description; what it types and its tags are in "
            "the tooltip",
            expect="the Automations sidebar: 'Rows macro …' with 'Checks the release' muted under "
            "it and the Play button; no 'echo …' preview and no tag chips on the row (#5757)",
        ):
            self.require("rows-names.items")
            self.show_automations()
            mid = self.ids["macro"]
            self._grade_row(
                f"automation-item-{mid}",
                [f"Rows macro {t}", "Checks the release"],
                [f"echo PR_ROWS_MACRO_{t}", "Tags: ops"],
            )
            assert self.driver.exists(f"automation-description-{mid}"), "no description line"
            self.shot(label="macro")

    def test_30_workflow_row(self):
        t = self.tag
        with self.step(
            "rows-names.workflow",
            "A workflow row shows its name, description and its triggers in words; its "
            "target and the tags are in the tooltip",
            expect="the Automations sidebar: 'Answer rows …' with 'Replies on match' muted under "
            "it and a bolt with 'Matching output in …' and its switch; no 'Triggers on' "
            "label on the line (screen readers and the tooltip keep it); no tag "
            "chips on the row (#5757, #6327)",
        ):
            self.require("rows-names.items")
            self.show_automations()
            wid = self.ids["workflow"]
            marker = self.driver.get_text(f"automation-armed-{wid}").strip()
            assert marker.startswith("Triggers on · Matching output in "), f"it reads {marker!r}"
            # The bolt says "Triggers on"; the label is not drawn (#6327, rows-2).
            head = self.driver.measure_element(f"automation-armed-head-{wid}")["rect"]
            assert head["width"] <= 1, f"the 'Triggers on' label is drawn: {head}"
            # The trigger marker names the terminal it listens to (it is the
            # "Triggers on · Matching output in …" line itself), so the name is on
            # the row by design; the tooltip still carries it.
            self._grade_row(
                f"automation-item-{wid}",
                [f"Answer rows {t}", "Replies on match", marker],
                ["On output match", "Tags: deploy"],
            )
            tip = self.row_tooltip(f"automation-item-{wid}")
            assert self.ids["conn_name"] in tip, f"the terminal is not in the tooltip {tip!r}"
            self.shot(label="workflow")

    def test_40_schedule_row(self):
        t = self.tag
        with self.step(
            "rows-names.schedule",
            "A schedule row shows its name and description, and answers when, what and where",
            expect="Automations ▸ Schedules: 'Rows schedule …' in full beside only Edit and "
            "More, 'Smoke-tests the build' muted under the name, 'Off until you switch it on · "
            "Every minute' with the switch at that line's end, and 'Rows macro … on "
            "pr-rows-local-…' on one line, a long connection name cut in its middle; nothing "
            "else is cut (#5757, the schedule exception of #6024, #6327)",
        ):
            self.require("rows-names.items")
            # The one schedules list since #5860.
            self.open_automation_schedules()
            sid = self.ids["schedule"]
            row = f"schedule-item-{sid}"
            self.wait(lambda: self.driver.exists(row), what="the schedule row")
            texts = self.schedule_row_texts(sid)
            problems = schedule_row_problems(
                texts,
                self.schedule(sid) or {},
                automation_name=(self.macro(self.ids["macro"]) or {}).get("name", ""),
                targets=self.ids["conn_name"],
            )
            self.evidence(f"row {texts}")
            text = self.row_text(row)
            shown = [f"Rows schedule {t}", "Smoke-tests the build", "·", *texts.values()]
            left = row_leftover_text(text, shown)
            self.shot(label="schedule")
            assert not problems, problems
            assert left == "", f"{row} shows something else: {left!r}"

    def test_50_tunnel_row(self):
        t = self.tag
        with self.step(
            "rows-names.tunnel",
            "A tunnel row shows its name and description; the forwarding, SSH connection and "
            "host are in the tooltip",
            expect="the Tunnels sidebar: 'Rows tunnel …' with a grey dot and 'Reaches the DB' "
            "muted under the name; no "
            "'Local' badge, no '127.0.0.1:…' mapping, no 'via …' and no 'this computer' on "
            "the row (#5770); 'Stopped' on its own line; the running count once (#6320)",
        ):
            self.require("rows-names.items")
            ssh = f"pr-rows-ssh-{t}"
            self.switch_to_connections_sidebar()
            self.create_ssh_connection(
                ssh, host="127.0.0.1", port=22, username="rows", connect=False
            )
            self.wait(lambda: self.find_connection(ssh) is not None, what="the SSH connection")
            name = f"Rows tunnel {t}"
            self.open_services_sidebar()
            self.choose_new_service("tunnel-local")
            self.wait(lambda: self.driver.exists("tunnel-editor-name"), what="the tunnel editor")
            self.driver.type("tunnel-editor-name", name)
            self.driver.type("tunnel-editor-description", "Reaches the DB")
            self.wait(
                lambda: self._try_select("tunnel-editor-ssh-connection", ssh),
                what="the SSH connection option",
            )
            self.driver.type("tunnel-editor-local-port", "18577")
            self.driver.type("tunnel-editor-remote-host", "db.internal")
            self.driver.type("tunnel-editor-remote-port", "5432")
            # #5810: a new tunnel's primary is Save and start, right-most.
            footer = measure_editor_footer(self.driver, TUNNEL_ACTIONS)
            self.evidence(f"tunnel footer {[(b['testId'], b['primary']) for b in footer]}")
            problems = tunnel_editor_primary_problems(footer, editing=False)
            assert not problems, problems
            self.driver.click("tunnel-editor-save")
            tunnel = self.wait(
                lambda: next(
                    (x for x in self.driver.get_state("tunnels") or [] if x.get("name") == name),
                    None,
                ),
                what="the tunnel to save",
            )
            self.open_services_sidebar()
            self._grade_row(
                f"tunnel-item-{tunnel['id']}",
                [
                    name,
                    # What it is for in the user's words on its own line, and its
                    # state on the next (#6063, #6320).
                    "Reaches the DB",
                    "Stopped",
                ],
                [
                    "Local (ssh -L) · localhost:18577 → db.internal:5432",
                    "Use something on the SSH server's side as if it ran here.",
                    f"Via {ssh}",
                    "Runs on this computer",
                ],
            )
            desc = self.driver.get_text(f"tunnel-description-{tunnel['id']}").strip()
            assert desc == "Reaches the DB", f"the tunnel description reads {desc!r}"  # unbound: the description this step typed
            # How many run is said once, not by the counts and the group line;
            # with one group there are no counts above it (#6320).
            counts = (
                self.driver.get_text("services-counts").strip()
                if self.driver.exists("services-counts")
                else ""
            )
            group = self.driver.get_text("service-group-tunnels").strip()
            self.evidence(f"counts {counts!r}; group {group!r}")
            assert not counts or counts not in group, f"the running count is said twice: {group!r}"
            self.shot(label="tunnel")

    def test_60_service_row(self):
        t = self.tag
        with self.step(
            "rows-names.service",
            "A file server's row shows its name, its protocol and its description; the address "
            "and folder are in the tooltip, and Run on is in the editor",
            expect="the Services sidebar: 'Rows service …' with a grey dot and 'HTTP' at its "
            "end, 'Lab firmware' muted under the name and 'Stopped' under it; no "
            "':port → folder' line and no 'Run on' selector on the row "
            "(#5770, #6063)",
        ):
            self.require("rows-names.items")
            name = f"Rows service {t}"
            port = self.free_port()
            # The folder the tooltip names: the app shows it resolved (on macOS
            # the temp dir is under /private/var).
            root = str(served_folder().resolve())
            server = self.create_server(
                name, proto="http", root=root, port=port, description="Lab firmware"
            )
            row = f"server-item-{server['id']}"
            self.wait(lambda: self.driver.exists(row), what="the service row")
            self._grade_row(
                row,
                [name, "HTTP", "Lab firmware", "Stopped"],
                [
                    f"HTTP · http://localhost:{port}",
                    "Share a folder that others open in a web browser.",
                    f"Serves {root}",
                ],
            )
            assert not self.driver.exists(f"server-runloc-{server['id']}"), (
                "the Run on selector is still on the row"
            )
            self.shot(label="service")

    def test_70_workspace_row(self):
        t = self.tag
        with self.step(
            "rows-names.workspace",
            "A workspace row shows its name and description; the tab count is in the tooltip",
            expect="the Workspaces sidebar: 'Rows workspace …' with 'Morning layout' muted "
            "under it and the 'Active' marker (#6523), nothing else (#5770)",
        ):
            self.require("rows-names.items")
            self.switch_to_connections_sidebar()
            self.connect_connection(self.ids["conn_name"])
            name = f"Rows workspace {t}"
            self._ensure_sidebar("workspaces", "activity-bar-workspaces")
            self.invoke_toolbar_action(WORKSPACE_SAVE_CURRENT, overflow=WORKSPACE_OVERFLOW)
            self.wait(
                lambda: self.driver.exists(WORKSPACE_SAVE_DIALOG), what="the save dialog"
            )
            self.driver.type("save-workspace-name", name)
            self.driver.type("save-workspace-description", "Morning layout")
            self.driver.click("save-workspace-confirm")
            ws = self.wait(
                lambda: next(
                    (
                        w
                        for w in self.driver.get_state("workspaces") or []
                        if w.get("name") == name
                    ),
                    None,
                ),
                what="the workspace to save",
            )
            # Just saved from the current layout, it is the active workspace:
            # its row carries the "Active" marker (#6523), a state, not a setting.
            self._grade_row(
                f"workspace-item-{ws['id']}", [name, "Morning layout", "Active"], ["Opens"]
            )
            desc = self.driver.get_text(f"workspace-description-{ws['id']}").strip()
            assert desc == "Morning layout", f"the workspace description reads {desc!r}"  # unbound: the description this step typed
            self.shot(label="workspace")

    def test_80_agent_row(self):
        t = self.tag
        with self.step(
            "rows-names.agent",
            "A remote agent row shows its name, description, state dot and Connect; its "
            "address is in the tooltip",
            expect="the Connections sidebar, Remote Agents: 'Rows agent …' with a grey dot, "
            "its name, Connect and 'Lab bench' muted under it; no 'rows@127.0.0.1:22' and no "
            "version on the row (#5770)",
        ):
            self.require("rows-names.items")
            name = f"Rows agent {t}"
            agent = self.create_remote_agent(
                name, host="127.0.0.1", port=22, username="rows", description="Lab bench"
            )
            header = self.agent_header_testid(agent["id"])
            self.wait(lambda: self.driver.exists(header), what="the agent header")
            text = self.row_text(header)
            # The shared tooltip since #6466 (no native `title`); its details
            # are the header's accessible description.
            tip = self.row_tooltip(header)
            self.evidence(f"agent header {text!r}; tooltip {tip!r}")
            left = row_leftover_text(text, [name, "Connect", "Lab bench"])
            assert left == "", f"the agent row shows settings text: {left!r}"
            assert "rows@127.0.0.1:22" in tip, f"the address is not in the tooltip {tip!r}"  # unbound: the address of this step's connection
            desc = self.driver.get_text(f"agent-description-{agent['id']}").strip()
            assert desc == "Lab bench", f"the agent description reads {desc!r}"
            self.shot(label="agent")

    @pytest.fixture
    def _reap_agent(self, request):
        native = self.hosts.native
        if native is not None and native.session_home:
            request.config.add_cleanup(
                lambda: reap_agents_under(native.session_home / "rows-names-agent")
            )
        yield

    def test_85_agent_definition_row(self, _reap_agent):
        t = self.tag
        with self.step(
            "rows-names.agent-definition",
            "A connection saved on a remote agent shows its name and description; the "
            "search finds it by the description",
            expect="the Connections sidebar, Remote Agents: under the connected 'Rows live "
            "agent …', the 'Bench shell …' row with 'Lab bench console' muted under it, "
            "nothing else (#5769); one filter above both sections, no 'No connections match' "
            "while it shows a match, and the agent's name in full (#6249)",
        ):
            self.require("rows-names.items")
            agent = self.deploy_and_connect_agent(
                f"Rows live agent {t}", install_dir="rows-names-agent"
            )
            caps = agent.get("capabilities") or {}
            assert caps.get("connectionDescription"), (
                f"the deployed agent does not advertise connectionDescription: {caps}"
            )
            name = f"Bench shell {t}"
            definition = self.create_agent_definition(
                agent["name"], name, description="Lab bench console"
            )
            self.evidence(f"definition {definition['id']}: {definition.get('description')!r}")
            assert definition.get("description") == "Lab bench console", (
                f"the agent stored {definition.get('description')!r}"
            )
            row = f"agent-definition-{definition['id']}"
            self.wait(lambda: self.driver.exists(row), what="the agent definition row")
            text = self.row_text(row)
            self.evidence(f"agent definition row {text!r}")
            left = row_leftover_text(text, [name, "Lab bench console"])
            assert left == "", f"the agent definition row shows more: {left!r}"
            desc = self.driver.get_text(f"agent-definition-description-{definition['id']}")
            assert desc.strip() == "Lab bench console", f"the description reads {desc!r}"
            # The connected agent's + and … show on hover only: at rest its
            # name has the whole row.
            box = self.driver.measure_element(f"agent-name-{agent['id']}")
            self.evidence(f"agent name {box.get('clientWidth')}px of {box.get('scrollWidth')}px")
            assert (box.get("scrollWidth") or 0) <= (box.get("clientWidth") or 0) + 1, (
                f"the agent's name is cut: {box}"
            )
            self.driver.type("connection-filter-input", "bench console")
            self.wait(lambda: self.driver.exists(row), what="the row found by its description")
            # One filter for saved and agent connections: no "No connections
            # match" above a match.
            assert not self.driver.exists("connections-filter-empty"), (
                "the filter says nothing matches above the agent's match"
            )
            self.shot(label="agent-definition")
            self.driver.type("connection-filter-input", "")

    def test_90_monitor_row(self):
        t = self.tag
        with self.step(
            "rows-names.monitor",
            "Save and start on a new monitor folds the form and shows it; a monitor row shows "
            "its name, its description muted under it and, stopped after its check failed, 'Stopped, last check failed' on a line of its own with why it "
            "failed, Edit… and Start; the URL, method and interval are in the tooltip",
            expect="Save and start folds the form behind 'New monitor' with 'Saved and started "
            "“Rows monitor …”' beside it and the new monitor's checks in view, as after an "
            "edit; the Network Tools sidebar: 'Rows monitor …' with a grey dot, 'Shop health' "
            "muted under it, 'Stopped, last check failed' on its own line below and under it "
            "the reason ('Connection refused …') with an 'Edit…' button and a 'Start' link, as "
            "a failed Services row; the page titled 'HTTP monitor' shows its checks by its "
            "name with Edit, Start and Delete on that header and no second list of monitors; "
            "its summary shows only the counts ('Checks: 1 · Success: 0 · Loss: 100.0%'); no "
            "'127.0.0.1:…' URL, no status code, latency or 'checked … ago' on the row; the "
            "chart says 'No successful checks yet'; Edit… on the row titles the form 'Edit "
            "Rows monitor …', and Save renames its row in place, still stopped, folds the form "
            "behind 'New monitor' and keeps the renamed monitor's checks in view (#5789, "
            "#6215, #6249, #6327, #6341, #6343, #7955, #7999)",
        ):
            self.require("rows-names.items")
            name = f"Rows monitor {t}"
            url = f"http://127.0.0.1:{self.free_port()}/health"
            self.start_http_monitor(
                url, allow_private_network=True, name=name, description="Shop health"
            )
            self.wait(lambda: self.driver.exists("http-monitor-stop"), what="the monitor to start")
            # Saved, the page ends as after an edit (#7955, #7999): the form folds
            # behind New monitor, says what was saved and shows the new monitor.
            self.wait(
                lambda: not self.driver.exists("http-monitor-editor"), what="the form to fold"
            )
            assert self.driver.exists("http-monitor-new"), "New monitor is not behind its button"
            said = self.driver.get_text("http-monitor-saved") or ""
            assert f"Saved and started “{name}”" in said, f"the save line reads {said!r}"
            self.wait(
                lambda: name in (self.driver.get_text("http-monitor-displayed-title") or ""),
                what="the new monitor's checks in view",
            )

            def find(pred):
                return next(
                    (
                        m
                        for m in self.driver.get_state("httpMonitors") or []
                        if (m.get("config") or {}).get("name") == name and pred(m)
                    ),
                    None,
                )

            # Its first check, to a closed port, fails; then the user stops it.
            self.wait(
                lambda: find(lambda m: m.get("lastResult")), what="the monitor's first check"
            )
            self.stop_http_monitor()
            self.open_network_tools_sidebar()
            monitor = self.wait(
                lambda: find(lambda m: not m.get("running")),
                what="the stopped monitor in the store",
            )
            assert not monitor["lastResult"]["ok"], f"the check to a closed port passed: {monitor}"
            mid = monitor["config"]["id"]
            row = f"monitor-row-{mid}"
            self.wait(
                lambda: self.driver.exists(f"monitor-marker-{mid}"), what="the row's marker"
            )
            marker = self.driver.get_text(f"monitor-marker-{mid}").strip()
            assert marker == "Stopped, last check failed", f"the marker reads {marker!r}"
            # Why it failed, with Edit… and Start, as a failed Services row (#7955).
            failure = (monitor["lastResult"].get("error") or "").strip()
            reason = self.driver.get_text(f"monitor-reason-{mid}") or ""
            assert failure and failure in reason, f"the row's reason reads {reason!r}"
            edit_step = self.driver.get_text(f"monitor-step-edit-{mid}").strip()
            start_step = self.driver.get_text(f"monitor-step-start-{mid}").strip()
            assert (edit_step, start_step) == ("Edit…", "Start"), (edit_step, start_step)
            # Every monitor row says where it runs (monitors on agents, #6052).
            self._grade_row(
                row,
                [name, "Shop health", "This computer", marker, failure, edit_step, start_step],
                [
                    url,
                    "Stopped. It checks again once you start it.",
                    "GET every 30s · expects 200",
                ],
            )
            desc = self.driver.get_text(f"monitor-description-{mid}").strip()
            assert desc == "Shop health", f"the monitor description reads {desc!r}"
            # The description on its own line under the name, the state below it (#6327).
            meta = self.driver.get_text(f"monitor-meta-{mid}")
            assert "Shop health" not in meta, f"the description reads into the state: {meta!r}"
            desc_box = self.driver.measure_element(f"monitor-description-{mid}")["rect"]
            meta_box = self.driver.measure_element(f"monitor-meta-{mid}")["rect"]
            assert meta_box["y"] >= desc_box["y"] + desc_box["height"] - 1, (
                f"the state {meta_box} is not under the description {desc_box}"
            )
            # The page: sentence-case title, the open monitor by its name with its
            # actions on its header, and no second list of monitors (#7955).
            self.open_http_monitor_entry(mid)
            page = self.driver.get_text("http-monitor-title").strip()
            shown = self.driver.get_text("http-monitor-displayed-title").strip()
            actions = self.driver.get_text("http-monitor-actions") or ""
            self.evidence(f"page {page!r}; open {shown!r}; actions {actions!r}")
            assert page == "HTTP monitor", f"the page title reads {page!r}"
            assert name in shown, f"the page shows the monitor as {shown!r}"
            assert self.driver.get_text("http-monitor-resume").strip() == "Start"
            assert not self.driver.exists("http-monitor-stop"), "a stopped one offers Stop"
            assert self.driver.exists("http-monitor-edit") and self.driver.exists(
                "http-monitor-delete"
            ), f"the header's actions read {actions!r}"
            assert not self.driver.exists("monitor-show-" + mid), "the page lists it again"
            # The summary says counts; the reason is the check row's (#6327, rows-4).
            if self.driver.exists("http-monitor-stats"):
                stats = self.driver.get_text("http-monitor-stats")
                assert "refused" not in stats.lower(), f"the summary repeats it: {stats!r}"
            self.open_network_tools_sidebar()
            self.shot(label="monitor")

            # Edited in place (#6343): Edit… on its row's reason line loads it into
            # the form, Save keeps it stopped, and its row shows the new name under
            # the same id.
            self.driver.click(f"monitor-step-edit-{mid}")
            self.wait(
                lambda: self.driver.exists("http-monitor-form-title"), what="the edit form"
            )
            heading = self.driver.get_text("http-monitor-form-title").strip()
            assert heading == f"Edit {name}", f"the form is titled {heading!r}"
            assert self.driver.get_value("http-monitor-name") == name
            renamed = f"{name} renamed"
            self.driver.type("http-monitor-name", renamed)
            self.driver.click("http-monitor-save")
            edited = self.wait(
                lambda: next(
                    (
                        m
                        for m in self.driver.get_state("httpMonitors") or []
                        if (m.get("config") or {}).get("name") == renamed
                    ),
                    None,
                ),
                what="the renamed monitor in the store",
            )
            assert edited["config"]["id"] == mid, f"the edit made a new monitor: {edited}"
            assert not edited["running"], f"Save started it: {edited}"
            # Saved, the form folds behind New monitor and the edited monitor
            # stays in view, not a blank form whose Save and start adds one (#7955).
            self.wait(
                lambda: not self.driver.exists("http-monitor-editor"), what="the form to fold"
            )
            assert self.driver.exists("http-monitor-new"), "New monitor is not behind its button"
            self.wait(
                lambda: renamed in (self.driver.get_text("http-monitor-displayed-title") or ""),
                what="the renamed monitor's checks in view",
            )
            self.open_network_tools_sidebar()
            self.wait(
                lambda: (self.driver.get_text(f"monitor-url-{mid}") or "").strip() == renamed,
                what="the row to show the new name",
            )
            self.shot(label="monitor-edited")

    def test_95_plugin_row(self):
        with self.step(
            "rows-names.plugin",
            "A plugin row shows its name and the plugin's own description; its version, "
            "author and id are in the tooltip",
            expect="the Plugins sidebar: 'Sandbox Probe' with its 'Fixture plugin: …' "
            "description muted under it; no 'v1.0.0' on the row (#5789)",
        ):
            self.require("rows-names.items")
            # Seeding restarts the app: with tabs open it relaunches into
            # "Restore previous session?", whose overlay covers the activity bar.
            self.close_all_tabs()
            self.seed_sandbox_plugin()
            self.wait(
                lambda: self.sandbox_plugin_state() is not None, what="the seeded plugin"
            )
            if self.driver.exists(SESSION_RESTORE):
                self.driver.click(f"{SESSION_RESTORE_BASE}-cancel")  # Start fresh
                self.wait(
                    lambda: not self.driver.exists(SESSION_RESTORE),
                    what="the restore prompt to close",
                )
            self._ensure_sidebar("plugins", "activity-bar-plugins")
            pid = self.SANDBOX_PLUGIN_ID
            row = f"plugin-row-{pid}"
            self.wait(lambda: self.driver.exists(row), what="the plugin row")
            allowed = ["Sandbox Probe", self.driver.get_text(f"plugin-description-{pid}").strip()]
            if self.driver.exists(f"plugin-marker-{pid}"):
                allowed.append(self.driver.get_text(f"plugin-marker-{pid}").strip())
            self._grade_row(
                row, allowed, ["Version 1.0.0", "By termiHub system tests", f"ID {pid}"]
            )
            assert allowed[1].startswith("Fixture plugin"), f"the description reads {allowed[1]!r}"
            self.shot(label="plugin")
