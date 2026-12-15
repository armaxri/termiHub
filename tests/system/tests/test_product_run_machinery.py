"""The product run's machinery without an app (#5518): input, record, page server.

Runs in the normal (per-PR) lane; the product run itself is hand-triggered.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

import psutil
import pytest

from termihub_harness.colors import parse_color
from termihub_harness.product_run import InputError, Recorder, load_inputs, parse_inputs
from termihub_harness.product_run.agent_deploy import (
    _executable_of,
    agent_binary,
    agent_file_name,
    agent_state_dir,
    reset_host_agent,
)
from termihub_harness.product_run.hosts import (
    ComposeHosts,
    HostUnavailable,
    NativeSshd,
    RunHosts,
    native_sshd_up,
    parse_exports,
    provisioned_exports,
    target_from_exports,
)
from termihub_harness.product_run.grades import (
    is_sentence_case,
    leading_name,
    mix_with_transparent,
    name_pieces,
    row_leftover_text,
    same_text,
)
from termihub_harness.product_run.recorder import (
    AGENT_TAG_ENV,
    PAGE_TEMPLATE,
    agent_download_tag,
    safe_step_id,
)
from termihub_harness.product_run.server import answer_human, make_server
from termihub_harness.product_run.ui import profile_env, run_dev_name

REPO_ROOT = Path(__file__).resolve().parents[3]


# ── setup input ──────────────────────────────────────────────────────────────
def test_no_file_means_every_input_is_missing(tmp_path):
    inputs = load_inputs(tmp_path / "absent.json")
    assert inputs.get("serial") is None
    assert "serial.device" in inputs.missing("serial")


def test_a_complete_section_is_usable_and_an_incomplete_one_is_missing():
    inputs = parse_inputs(
        {"raspberry_pi": {"host": "pi.local", "user": ""}, "serial": {"device": "/dev/cu.x"}}
    )
    assert inputs.get("serial") == {"device": "/dev/cu.x"}
    assert inputs.missing("serial") is None
    assert inputs.get("raspberry_pi") is None  # user is empty
    assert "raspberry_pi.host, raspberry_pi.user" in inputs.missing("raspberry_pi")


@pytest.mark.parametrize(
    "doc, message",
    [
        ({"printer": {}}, "unknown section"),
        ({"rdp": {"host": "h", "password": "x"}}, "secrets do not belong"),
        ({"vnc": {"host": "h", "colour": 1}}, "unknown key"),
        ([], "JSON object"),
    ],
)
def test_bad_input_is_refused(doc, message):
    with pytest.raises(InputError, match=message):
        parse_inputs(doc)


def test_the_committed_example_parses():
    example = REPO_ROOT / ".config" / "product-run.local.json.example"
    inputs = load_inputs(example)
    assert set(inputs.summary()["configured"]) == {"raspberry_pi", "serial", "rdp", "vnc"}


# ── profile isolation ────────────────────────────────────────────────────────
def test_profile_env_redirects_every_shell_location(tmp_path):
    env = profile_env(tmp_path, "product-run-x")
    for key in ("HOME", "ZDOTDIR", "HISTFILE", "XDG_CONFIG_HOME", "XDG_DATA_HOME"):
        assert env[key].startswith(str(tmp_path)), key
    assert env["TERMIHUB_DEV_NAME"] == "product-run-x"


def test_dev_name_fits_the_keychain_namespace_cap(tmp_path, monkeypatch):
    monkeypatch.delenv("TERMIHUB_PRODUCT_RUN_DEV_NAME", raising=False)
    name = run_dev_name(tmp_path / "20261113T101500Z")
    assert name == "product-run-20261113T101500Z" and len(name) <= 32


# ── live record ──────────────────────────────────────────────────────────────
def _recorder(tmp_path) -> Recorder:
    rec = Recorder(tmp_path / "run", clock=lambda: "2026-11-13T00:00:00Z")
    rec.start(run_id="run", inputs={}, profile={"dev_name": "product-run-run"})
    return rec


def test_steps_are_recorded_with_status_summary_and_js_mirror(tmp_path):
    rec = _recorder(tmp_path)
    rec.begin("a.one", "One", phase="p", expect="a dialog")
    rec.evidence("a.one", "measured 4.9:1")
    rec.end("a.one", "pass")
    rec.not_tested("a.two", "Two", phase="p", reason="no serial.device")
    doc = rec.load()
    assert [s["status"] for s in doc["steps"]] == ["pass", "not-tested"]
    assert doc["steps"][0]["evidence"] == ["measured 4.9:1"]
    assert doc["summary"]["pass"] == 1 and doc["summary"]["not-tested"] == 1
    js = (rec.run_dir / "status.js").read_text(encoding="utf-8")
    assert js.startswith("window.__productRun(") and '"a.two"' in js
    assert (rec.run_dir / "index.html").read_text(encoding="utf-8") == PAGE_TEMPLATE.read_text(
        encoding="utf-8"
    )


def test_finish_closes_open_steps_and_writes_results(tmp_path):
    rec = _recorder(tmp_path)
    rec.begin("a", "A", phase="p")
    doc = rec.finish(exit_status=1)
    assert doc["state"] == "finished" and doc["steps"][0]["status"] == "not-tested"
    results = json.loads((rec.run_dir / "results.json").read_text(encoding="utf-8"))
    assert results["exit_status"] == 1


def test_a_final_status_is_required(tmp_path):
    rec = _recorder(tmp_path)
    rec.begin("a", "A", phase="p")
    with pytest.raises(ValueError):
        rec.end("a", "running")


def test_screenshots_never_overwrite_and_land_in_the_manifest(tmp_path):
    rec = _recorder(tmp_path)
    rec.begin("checklist/banner", "Banner", phase="p", expect="the banner")
    first = rec.shot_path("checklist/banner")
    first.write_bytes(b"png")
    second = rec.shot_path("checklist/banner")
    assert first.name == "checklist-banner.png" and second.name == "checklist-banner-2.png"
    rec.add_screenshot("checklist/banner", first, {"theme": "dark", "source": "window"})
    manifest = json.loads((rec.shots_dir / "manifest.json").read_text(encoding="utf-8"))
    shot = manifest["shots"][0]
    assert shot["file"] == "shots/checklist-banner.png" and shot["expect"] == "the banner"
    assert rec.load()["steps"][0]["screenshots"] == ["shots/checklist-banner.png"]
    assert safe_step_id("../x") == "x"


def test_a_human_answer_file_ends_the_wait(tmp_path):
    rec = _recorder(tmp_path)
    rec.begin("h", "Human", phase="p")
    token = rec.request_human("h", "click Allow", "the dialog closes")
    assert rec.load()["human"]["token"] == token and rec.step_status("h") == "human"
    (rec.human_dir / f"{token}.json").write_text('{"result": "done"}', encoding="utf-8")
    assert rec.wait_human(token, timeout=2, poll=0.05) == {"result": "done"}
    assert rec.load()["human"] is None


def test_an_unanswered_human_step_times_out(tmp_path):
    rec = _recorder(tmp_path)
    rec.begin("h", "Human", phase="p")
    token = rec.request_human("h", "unplug", "it reconnects")
    assert rec.wait_human(token, timeout=0.2, poll=0.05) is None


# ── page server ──────────────────────────────────────────────────────────────
def test_only_the_open_prompt_can_be_answered(tmp_path):
    rec = _recorder(tmp_path)
    rec.begin("h", "Human", phase="p")
    token = rec.request_human("h", "click Allow", "closed")
    assert answer_human(rec.run_dir, {"token": "stale", "result": "done"})[0] == 409
    assert answer_human(rec.run_dir, {"token": token, "result": "maybe"})[0] == 400
    assert answer_human(rec.run_dir, {"token": token, "result": "failed", "note": "no"})[0] == 200
    answer = json.loads((rec.human_dir / f"{token}.json").read_text(encoding="utf-8"))
    assert answer == {"result": "failed", "note": "no"}


def test_server_serves_the_page_and_records_done(tmp_path):
    rec = _recorder(tmp_path)
    rec.begin("h", "Human", phase="p")
    token = rec.request_human("h", "click Allow", "closed")
    server = make_server(rec.run_dir)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    base = f"http://127.0.0.1:{server.server_address[1]}/"
    try:
        with urllib.request.urlopen(base + "index.html", timeout=5) as resp:
            assert b"status.js" in resp.read()
        request = urllib.request.Request(
            base + "api/human",
            data=json.dumps({"token": token, "result": "done"}).encode(),
            headers={"Content-Type": "application/json"},
        )
        with urllib.request.urlopen(request, timeout=5) as resp:
            assert json.loads(resp.read())["ok"] is True
        with pytest.raises(urllib.error.HTTPError):
            urllib.request.urlopen(base + "api/other", data=b"{}", timeout=5)
    finally:
        server.shutdown()
        server.server_close()
    assert rec.wait_human(token, timeout=1, poll=0.05) == {"result": "done", "note": ""}


# ── grades ───────────────────────────────────────────────────────────────────
def test_sentence_case_rule():
    assert is_sentence_case("Backup & restore") and is_sentence_case("X server")
    assert is_sentence_case("Right-click behavior")
    assert not is_sentence_case("Backup & Restore") and not is_sentence_case("font family")


def test_row_leftover_text_is_what_a_row_shows_beyond_name_description_markers():
    # A clean row: name, description and an attention marker only (#5757).
    assert row_leftover_text("Deploy  Ships it\nArmed", ["Deploy", "Ships it", "Armed"]) == ""
    # Settings text on the row is left over.
    left = row_leftover_text("Deploy On connect · prod", ["Deploy"])
    assert left == "On connect · prod"
    # Each piece is removed once: a name repeated in the settings line still shows.
    assert row_leftover_text("Every minute Every minute", ["Every minute"]) == "Every minute"
    assert row_leftover_text("Deploy", ["Deploy", ""]) == ""


def test_leading_name_joins_a_cut_name_head_and_tail():
    # #6461: a sibling-aware cut renders "Nightly cleanup" + "72c59ff5".
    texts = ["Nightly cleanup", "72c59ff5", "3 steps"]
    assert same_text(leading_name(texts, "Nightly cleanup 72c59ff5"), "Nightly cleanup 72c59ff5")
    # The old first-text-only read saw just the head.
    assert not same_text(texts[0], "Nightly cleanup 72c59ff5")
    # An uncut name is one piece.
    assert leading_name(["Deploy notes", "types into zsh"], "Deploy notes") == "Deploy notes"
    # The palette's verb is skipped only when asked.
    assert same_text(leading_name(["Run", "Deploy notes"], "Deploy notes", verbs=("Run",)),
                     "Deploy notes")
    assert not same_text(leading_name(["Run", "Deploy notes"], "Deploy notes"), "Deploy notes")
    # A row leading with something else still fails.
    assert not same_text(leading_name(["3 steps", "Deploy notes"], "Deploy notes"), "Deploy notes")


def test_name_pieces_finds_a_middle_cut_name_among_the_row_texts():
    # #6584: "1-a-rather-l…" + "bar-check", each holding its part of the full name.
    name = "1-a-rather-long-folder-name-for-the-path-bar-check"
    items = [{"text": "pr"}, {"text": "1-a-rather-long-folder-name-for-the-path-"},
             {"text": "bar-check"}, {"text": "Dec 7"}]
    assert name_pieces(items, name) == items[1:3]
    assert name_pieces([{"text": name}], name) == [{"text": name}]
    assert name_pieces([{"text": "1-a-rather-l"}, {"text": "bar-check"}], name) == []
    assert name_pieces([], name) == []


def test_color_mix_with_transparent_is_the_colour_at_that_alpha():
    tint = mix_with_transparent("color-mix(in srgb, #227bba 10%, transparent)")
    base = parse_color("#227bba")
    assert (tint.r, tint.g, tint.b) == (base.r, base.g, base.b) and abs(tint.a - 0.1) < 1e-9
    assert mix_with_transparent("#ffffff") == parse_color("#ffffff")


# ── SSH hosts (#5535) ────────────────────────────────────────────────────────
_FIXTURE_OUT = """native-sshd: sshd listening on 127.0.0.1:22400 (pid 1, state /s)
export TERMIHUB_NATIVE_SSHD='1'
export TERMIHUB_NATIVE_SSHD_PORT='22400'
export TERMIHUB_NATIVE_SSHD_USER='arne'
export TERMIHUB_NATIVE_SSHD_KEY='/s/client key'
export TERMIHUB_NATIVE_SSHD_DIR='/s'
export TERMIHUB_NATIVE_SSHD_HOME='/s/home'
export TERMIHUB_NATIVE_SSHD_JUMP_PORT='22401'
"""


def test_fixture_exports_parse_into_a_target_without_password():
    exports = parse_exports(_FIXTURE_OUT)
    assert exports["TERMIHUB_NATIVE_SSHD_KEY"] == "/s/client key"  # shell-unquoted
    assert "native-sshd:" not in "".join(exports)  # log lines ignored
    target = target_from_exports(exports)
    assert (target.port, target.username, target.jump_port) == (22400, "arne", 22401)
    assert target.password == "" and target.key == "/s/client key"
    native = NativeSshd(target=target, exports=exports)
    assert native.session_home == Path("/s/home")
    assert native.client_key == Path("/s/client key")


def test_the_session_home_trusts_the_run_sshd_for_an_agent(tmp_path):
    # An agent on the run's host checks SSH keys against its own known_hosts
    # only (#1969): a tunnel it hosts to this sshd needs its key there.
    pub = tmp_path / "host.pub"
    pub.write_text("ssh-ed25519 AAAAKEY host@fixture\n", encoding="utf-8")
    home = tmp_path / "home"
    exports = parse_exports(_FIXTURE_OUT)
    exports["TERMIHUB_NATIVE_SSHD_HOME"] = str(home)
    exports["TERMIHUB_NATIVE_SSHD_HOST_PUBKEY"] = str(pub)
    native = NativeSshd(target=target_from_exports(exports), exports=exports)
    path = native.trust_in_session_home("127.0.0.1")
    assert path == home / ".ssh" / "known_hosts"
    assert path.read_text(encoding="utf-8") == "[127.0.0.1]:22400 ssh-ed25519 AAAAKEY\n"
    native.trust_in_session_home("127.0.0.1")  # idempotent
    assert path.read_text(encoding="utf-8").count("[127.0.0.1]:22400") == 1


def test_the_agent_state_dir_is_where_the_fixture_points_xdg_config_home():
    # The reset between agent phases (#7035) removes this dir: it must be the
    # one the fixture's SetEnv gives every session's agent.
    script = (REPO_ROOT / "scripts" / "internal" / "native-sshd-fixture.sh").read_text(
        encoding="utf-8"
    )
    assert '"XDG_CONFIG_HOME=%s"' in script and '"$h" "$h/.config"' in script
    assert agent_state_dir(Path("/s/home")) == Path("/s/home/.config/termihub-agent")


# ── A fixture the CI job provisioned (#7651) ─────────────────────────────────
_PROVISIONED_ENV = {
    "TERMIHUB_NATIVE_SSHD": "1",
    "TERMIHUB_NATIVE_SSHD_PORT": "22400",
    "TERMIHUB_NATIVE_SSHD_USER": "termihubssh",
    "TERMIHUB_NATIVE_SSHD_KEY": "C:/ProgramData/termihub-native-sshd/client_ed25519",
    "TERMIHUB_NATIVE_SSHD_HOST_PUBKEY": "C:/ProgramData/termihub-native-sshd/host.pub",
    "TERMIHUB_NATIVE_SSHD_DIR": "C:/ProgramData/termihub-native-sshd",
    "TERMIHUB_NATIVE_SSHD_HOME": "C:/Users/termihubssh",
    "TERMIHUB_NATIVE_SSHD_JUMP_PORT": "22401",
    "PATH": "/usr/bin",
}


def _refuse_fixture_calls(monkeypatch):
    """Fail the test if the run would start or stop a fixture itself."""
    import termihub_harness.product_run.hosts as hosts_mod

    def boom(*args, **kwargs):
        raise AssertionError(f"the run ran the fixture itself: {args}")

    monkeypatch.setattr(hosts_mod, "_fixture", boom)


@pytest.mark.parametrize("platform", ["win32", "darwin", "linux"])
def test_a_provisioned_fixture_is_used_as_it_is_on_every_platform(tmp_path, monkeypatch, platform):
    # The Windows product run's job brings the fixture up (elevated, with its
    # test user) and exports it: the run uses it, jump host included, and
    # starts nothing of its own.
    _refuse_fixture_calls(monkeypatch)
    native = native_sshd_up(tmp_path / "sshd", env=_PROVISIONED_ENV, platform=platform)
    assert native.provisioned
    assert (native.target.port, native.target.username) == (22400, "termihubssh")
    assert native.target.jump_port == 22401
    assert native.client_key == Path(_PROVISIONED_ENV["TERMIHUB_NATIVE_SSHD_KEY"])
    assert native.session_home == Path("C:/Users/termihubssh")
    assert "PATH" not in native.exports


def test_without_a_provisioned_fixture_windows_is_refused_with_the_reason(tmp_path, monkeypatch):
    _refuse_fixture_calls(monkeypatch)
    for env in ({}, {**_PROVISIONED_ENV, "TERMIHUB_NATIVE_SSHD": ""}):
        with pytest.raises(HostUnavailable, match="elevated shell and a local test user"):
            native_sshd_up(tmp_path / "sshd", env=env, platform="win32")


def test_without_a_provisioned_fixture_posix_starts_its_own(tmp_path, monkeypatch):
    import termihub_harness.product_run.hosts as hosts_mod

    calls = []

    def fake_fixture(action, state_dir, *extra):
        calls.append((action, state_dir, extra))
        return _FIXTURE_OUT

    monkeypatch.setattr(hosts_mod, "_fixture", fake_fixture)
    native = native_sshd_up(tmp_path / "sshd", env={}, platform="darwin")
    assert not native.provisioned
    assert calls == [("up", tmp_path / "sshd", ("--jump-host", "--scratch-home"))]


def test_a_flagged_but_incomplete_provisioned_fixture_names_what_is_missing():
    env = {k: v for k, v in _PROVISIONED_ENV.items() if k != "TERMIHUB_NATIVE_SSHD_KEY"}
    with pytest.raises(HostUnavailable, match="TERMIHUB_NATIVE_SSHD_KEY"):
        provisioned_exports(env)
    assert provisioned_exports({"TERMIHUB_NATIVE_SSHD_PORT": "22400"}) is None


def test_the_run_leaves_a_provisioned_fixture_to_the_job(tmp_path, monkeypatch):
    import termihub_harness.product_run.hosts as hosts_mod

    downs = []
    monkeypatch.setattr(hosts_mod, "native_sshd_down", lambda state_dir: downs.append(state_dir))
    exports = dict(_PROVISIONED_ENV)
    provisioned = NativeSshd(target=target_from_exports(exports), exports=exports, provisioned=True)
    RunHosts(native=provisioned).close(tmp_path / "sshd")
    assert downs == []
    own = NativeSshd(target=target_from_exports(exports), exports=exports)
    RunHosts(native=own).close(tmp_path / "sshd")
    assert downs == [tmp_path / "sshd"]


@pytest.mark.parametrize(
    ("platform", "name"), [("win32", "termihub-agent.exe"), ("linux", "termihub-agent")]
)
def test_the_agent_build_is_found_by_its_platform_file_name(tmp_path, platform, name):
    assert agent_file_name(platform) == name
    assert agent_binary(tmp_path, platform) is None
    built = tmp_path / "target" / "release" / name
    built.parent.mkdir(parents=True)
    built.write_bytes(b"agent")
    (tmp_path / "target" / "release" / "other-name").write_bytes(b"x")
    assert agent_binary(tmp_path, platform) == built


@pytest.mark.skipif(sys.platform.startswith("win"), reason="the run's sshd is POSIX-only")
def test_reset_host_agent_stops_only_this_homes_agents_and_drops_their_state(tmp_path):
    # Agent phases share one session home (#7035): the reset between them stops
    # every process run from under it and forgets the sessions in state.json,
    # and leaves processes outside the home and other config alone.
    home = tmp_path / "home"
    inside = home / "phase-a" / "termihub-agent"
    outside = tmp_path / "elsewhere" / "termihub-agent"
    for path in (inside, outside):
        path.parent.mkdir(parents=True)
        # A copied bash stands in for the agent: one native process with no
        # children that blocks on stdin, and it does not care what it is called
        # (a multicall coreutils `sleep`, uutils on Linux runners, refuses to run
        # as "termihub-agent").
        shutil.copy(shutil.which("bash"), path)
        if sys.platform == "darwin":
            # A copied system binary keeps Apple's signature and is killed at exec.
            subprocess.run(["codesign", "--force", "-s", "-", str(path)],
                           check=True, capture_output=True)
    state = agent_state_dir(home)
    state.mkdir(parents=True)
    (state / "state.json").write_text('{"sessions": {"s": {}}}', encoding="utf-8")
    other = home / ".config" / "other-tool"
    other.mkdir(parents=True)
    # `read` is a builtin, so the process stays the copied bash until stdin closes.
    procs = [
        subprocess.Popen([str(p), "-c", "read -r _"], stdin=subprocess.PIPE)
        for p in (inside, outside)
    ]
    try:
        # psutil reads the exe only once the exec has happened.
        deadline = time.monotonic() + 10.0
        while time.monotonic() < deadline:
            try:
                exe = psutil.Process(procs[0].pid).exe()
                if os.path.realpath(exe) == os.path.realpath(inside):
                    break
            except (psutil.Error, OSError):
                pass
            assert procs[0].poll() is None, "the copied bash exited at start"
            time.sleep(0.05)
        stopped = reset_host_agent(home)
        assert procs[0].pid in stopped and procs[1].pid not in stopped
        assert procs[0].wait(timeout=10) is not None
        assert procs[1].poll() is None
        assert not state.exists() and other.is_dir()
        assert reset_host_agent(home) == []  # idempotent on an empty host
    finally:
        for proc in procs:
            if proc.poll() is None:
                proc.kill()
                proc.wait(timeout=10)
            proc.stdin.close()


def test_fixture_exports_missing_the_port_are_refused():
    with pytest.raises(HostUnavailable, match="TERMIHUB_NATIVE_SSHD_PORT"):
        target_from_exports({"TERMIHUB_NATIVE_SSHD_USER": "u", "TERMIHUB_NATIVE_SSHD_DIR": "/s"})


def test_a_docker_host_that_is_not_up_is_missing_with_its_reason():
    hosts = ComposeHosts(up={"ssh-password"}, reasons={"ssh-mfa": "no container runtime"})
    assert hosts.missing("ssh-password") is None
    assert hosts.missing("ssh-mfa") == "no container runtime"
    assert "ssh-other" in hosts.missing("ssh-other")


def test_without_a_private_agent_the_app_never_gets_the_users_agent():
    env = RunHosts().app_env()
    assert set(env) == {"SSH_AUTH_SOCK"}
    assert env["SSH_AUTH_SOCK"].startswith("/nonexistent/")


# ── setup hints and human-step plumbing (#5608) ──────────────────────────────
def test_a_setup_hint_is_listed_once_per_key(tmp_path):
    rec = _recorder(tmp_path)
    rec.add_hint("docker", "start Docker")
    rec.add_hint("docker", "start Docker")
    assert rec.load()["hints"] == {"docker": "start Docker"}
    assert "renderHints" in PAGE_TEMPLATE.read_text(encoding="utf-8")


def test_no_container_runtime_becomes_a_setup_hint_checked_once(tmp_path, monkeypatch):
    from termihub_harness.product_run import ui

    monkeypatch.setattr(ui, "_SETUP_HINTS_DONE", False)
    rec = _recorder(tmp_path)
    calls = []

    def no_runtime():
        calls.append(1)
        return None

    ui.record_setup_hints(rec, runtime=no_runtime)
    ui.record_setup_hints(rec, runtime=no_runtime)
    assert calls == [1]
    assert rec.load()["hints"]["docker"] == ui.DOCKER_HINT


def test_a_running_container_runtime_gives_no_hint(tmp_path, monkeypatch):
    from termihub_harness.product_run import ui

    monkeypatch.setattr(ui, "_SETUP_HINTS_DONE", False)
    rec = _recorder(tmp_path)
    ui.record_setup_hints(rec, runtime=lambda: "docker")
    assert "hints" not in rec.load()


@pytest.mark.parametrize(
    ("agent_pids", "window_owners", "expected"),
    [
        ("", {10, 11}, False),  # no SecurityAgent process at all
        ("4242\n", {10, 11}, False),  # SecurityAgent idles without a window
        ("4242\n", {10, 4242}, True),  # its prompt is on screen
    ],
)
def test_a_keychain_prompt_counts_only_when_its_window_is_on_screen(
    monkeypatch, agent_pids, window_owners, expected
):
    import subprocess

    from termihub_harness.product_run import creds_steps

    def fake_run(argv, **_kw):
        out = agent_pids if argv[-1] == "SecurityAgent" else ""
        return subprocess.CompletedProcess(argv, 0, stdout=out, stderr="")

    monkeypatch.setattr(creds_steps.sys, "platform", "darwin")
    monkeypatch.setattr(creds_steps.subprocess, "run", fake_run)
    monkeypatch.setattr(creds_steps, "macos_window_owner_pids", lambda: window_owners)
    assert creds_steps.keychain_prompt_on_screen() is expected


@pytest.mark.skipif(os.name == "nt", reason="the keychain link is macOS-only (uses pwd)")
def test_the_macos_profile_home_links_only_the_keychains_folder(tmp_path, monkeypatch):
    from termihub_harness.product_run import ui

    account = tmp_path / "account"
    (account / "Library" / "Keychains").mkdir(parents=True)
    (account / "Library" / "Preferences").mkdir()
    monkeypatch.setattr(ui.sys, "platform", "darwin")
    home = ui.make_profile_home(tmp_path / "home", account_home=account)
    link = home / "Library" / "Keychains"
    assert link.is_symlink() and link.resolve() == (account / "Library" / "Keychains").resolve()
    assert not (home / "Library" / "Preferences").exists()
    ui.make_profile_home(home, account_home=account)  # idempotent


def test_reset_reads_a_replaced_or_unreadable_executable():
    # A redeployed agent's exe reads "<path> (deleted)" on Linux; an unreadable
    # exe falls back to an absolute argv[0], never a bare name (#7035).
    assert _executable_of({"exe": "/h/a/termihub-agent (deleted)"}) == "/h/a/termihub-agent"
    assert _executable_of({"exe": None, "cmdline": ["/h/a/termihub-agent", "--x"]}) == (
        "/h/a/termihub-agent"
    )
    assert _executable_of({"exe": "", "cmdline": ["termihub-agent"]}) == ""
    assert _executable_of({"exe": None, "cmdline": None}) == ""


def test_the_report_names_the_remote_agent_tag(monkeypatch):
    # The run report shows which remote agent the test app deploys (#7447).
    monkeypatch.setenv(AGENT_TAG_ENV, " dev-develop-latest ")
    assert agent_download_tag() == "dev-develop-latest"
    monkeypatch.setenv(AGENT_TAG_ENV, "")
    assert agent_download_tag() == "unknown"
    monkeypatch.delenv(AGENT_TAG_ENV)
    assert agent_download_tag() == "unknown"
    assert "agent_download_tag" in PAGE_TEMPLATE.read_text(encoding="utf-8")
